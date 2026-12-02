/**
 * The periodic standby batch, run only while the experiment `switchable_leader` is on, on
 * the leader, with `standby.dir` set in config.yaml: a folder on this machine, or one on the
 * host `standby.host` names (remote-transport.ts; the walnut program there is `standby.walnut`).
 *
 * Off (the default), nothing runs: no timer, no write gate, no file written. This supervisor
 * reads the setting at start and at every `config:changed` (as topics-runtime.ts does) and
 * starts or stops the loop. While on, it opens the write gate (src/utils/write-gate.ts), takes
 * a batch every `standby.interval_seconds` (30), retries a void one soon after (a void batch
 * only means something changed at the wrong instant), runs a verify pass after each batch,
 * and sends to Walnut Health (never to the person): a drift report, once; a standby that
 * fell more than five minutes behind, once per episode. Behind is told while a batch still runs
 * (a first batch over a slow link sends for hours), with how far it got; a batch that lands late
 * is progress, never a new "behind", and only a batch that lands fresh ends the episode.
 */
import fs from 'node:fs'
import path from 'node:path'
import { log } from '../../logging/index.js'
import { setWriteGateEnabled } from '../../utils/write-gate.js'
import { snapshotTo, standbyStatus, takeBatch, verifyStandby, type BatchOutcome, type BatchStats, type DriftReport } from './index.js'
import { RemoteStandbyTarget, type DaemonLink } from './remote-transport.js'
import type { CarrySource } from './scan.js'
import { carryOrgTargetDir, carryTargetDir } from './target-files.js'
import { CopyStateKeeper, type CopyProgressBytes, type CopyState } from './copy-state.js'

const SUBSCRIBER = 'standby-runner'
const BEHIND_MS = 5 * 60_000
const RETRY_MS = 2_000
const RETRIES = 3

export interface StandbySettings {
  on: boolean
  /**
   * The batches are off because the experiment is: this server is the leader (not a trial, not a standby) with
   * switchable_leader off. Batches that ran here then take one last one (StandbyRunner.lastBatch).
   */
  offByExperiment?: boolean
  home: string
  dir?: string
  /** The host the target folder is on (a host Walnut knows); none: this machine. */
  host?: string
  /** The walnut program on that host, as a program and its arguments. */
  walnut?: string[]
  intervalSeconds: number
}

export interface StandbyRunnerDeps {
  settings(): Promise<StandbySettings>
  /** Walnut Health (no needsYou): the server's publishErrorNotification. */
  notify(n: { title: string; body: string; dedupScope: string; recoveryKey?: string }): Promise<boolean>
  /** The standby caught up after it was reported behind. */
  onRecovered?(): void
  /** The link to a standby host's daemon (default: Walnut's own, src/core/hosts/link.ts). */
  connect?(host: string): Promise<DaemonLink>
  /** How long a dropped link to a standby host is waited for (default 2 min; tests shorten it). */
  linkWaitMs?: number
  /** How old the standby's batch may get before it is told behind (default 5 min; tests shorten it). */
  behindMs?: number
  /** After each complete batch (`takenAt`: its moment): the leader switch's cleanup (default: afterSwitchCleanup). */
  afterBatch?(home: string, takenAt: string): Promise<void>
  /**
   * Why this server sends no batch now, or null (default: always sends). The leader switch's automatic takeover: a
   * server whose write permission ran out while another machine may be taking over with this copy sends none into it
   * (core/leader/switch/boot.ts batchRefusal), so a leader back from a sleep never writes into a copy being promoted.
   */
  mayBatch?(): string | null
  /**
   * A second place whose batches ride each complete batch of the home, into `<dir>/carry` (default: the engine records
   * of the sessions in the data home, core/leader/switch/session-carry.ts carrySource), or null for none now. Its
   * failure is only logged: the leader switch's final batch takes it again, and fails the switch stop if it cannot.
   */
  carry?(home: string): Promise<CarrySource | null>
  /**
   * A third place, into `<dir>/carry-org` (default: the engine records of the org nodes on this machine's own daemon,
   * session-carry.ts orgCarrySource), after the carry. Its failure is only logged; no switch step reads it.
   */
  carryOrg?(home: string): Promise<CarrySource | null>
}

/** The carries beside the copy, by their folder in the standby folder. */
type CarryName = 'carry' | 'carry-org'
const CARRY_DIR: Record<CarryName, (dir: string) => string> = { carry: carryTargetDir, 'carry-org': carryOrgTargetDir }

/** Where the batches go: a folder here, or one on a standby host. */
interface StandbySite {
  /** For messages: the folder, with its host in front when it is elsewhere. */
  label: string
  batch(): Promise<BatchOutcome>
  /** A verify pass after a batch; each drift report not yet handed on goes to `report` once. */
  verify(out: BatchOutcome | null, report: (r: DriftReport) => Promise<boolean>): Promise<void>
  current(): Promise<{ batch: number; takenAt: string } | null>
  /** The site's host stayed out of reach through the last call (a remote site only). */
  unreachable?(): boolean
  /** Stop sending there (a remote site's queue of chunks): the runner stopped or its settings changed. */
  close?(): void
  /** What the site was last seen to hold, without asking it (undefined: not seen yet). A site without it is read. */
  seen?(): { batch: number; takenAt: string } | null | undefined
  /** How far the batch under way got (its chunks sent, its apply), or null. */
  progress?(): string | null
  /** The same in bytes (copy-state.ts), or null. */
  progressBytes?(): CopyProgressBytes | null
  /** One batch of a carry source into the site's carry target of that name. */
  carry(src: CarrySource, name: CarryName): Promise<BatchOutcome>
}

function localSite(home: string, dir: string): StandbySite {
  return {
    label: dir,
    batch: () => snapshotTo(home, dir),
    verify: async (_out, report) => { await verifyStandby(dir, { report }) },
    current: async () => {
      const s = await standbyStatus(dir)
      return s.batch !== null && s.takenAt ? { batch: s.batch, takenAt: s.takenAt } : null
    },
    carry: (src, name) => snapshotTo(src.root, CARRY_DIR[name](dir), { place: src.place, stagingDir: src.stagingDir }),
  }
}

function remoteSite(home: string, host: string, dir: string, walnut: string[] | undefined, connect: (host: string) => Promise<DaemonLink>, linkWaitMs?: number): StandbySite {
  // Chunks wait to go in the home's rebuildable scratch (remote-spool.ts), never in memory.
  const target = new RemoteStandbyTarget({ connect: () => connect(host), dir, walnut, spoolDir: path.join(home, 'tmp', 'standby-spool'), ...(linkWaitMs ? { linkWaitMs } : {}) })
  const carryTargets = new Map<CarryName, RemoteStandbyTarget>()
  return {
    label: `${host}:${dir}`,
    // The home's own scratch (tmp/ is rebuildable): staging never reaches the copy.
    batch: () => takeBatch({ home, transport: target, stagingDir: path.join(home, 'tmp', 'standby-staging') }),
    verify: async (out, report) => {
      // A batch that applied ran its verify pass there already.
      const pending = out?.ok && target.lastApply?.pending ? target.lastApply.pending : (await target.verify()).pending
      for (const r of pending) if (await report(r).catch(() => false)) await target.markReported(r.at)
    },
    current: async () => (await target.state()).current,
    unreachable: () => target.unreachable,
    close: () => { target.close(); for (const t of carryTargets.values()) t.close() },
    carry: (src, name) => {
      let t = carryTargets.get(name)
      if (!t) {
        t = new RemoteStandbyTarget({ connect: () => connect(host), dir: CARRY_DIR[name](dir), walnut, spoolDir: path.join(home, 'tmp', `standby-${name}-spool`), ...(linkWaitMs ? { linkWaitMs } : {}) })
        carryTargets.set(name, t)
      }
      return takeBatch({ home: src.root, place: src.place, transport: t, stagingDir: src.stagingDir })
    },
    seen: () => target.seen,
    progress: () => target.progress(),
    progressBytes: () => target.progressBytes(),
  }
}

const defaultConnect = async (host: string): Promise<DaemonLink> => (await import('../hosts/link.js')).link(host)

export async function defaultStandbyDeps(): Promise<StandbyRunnerDeps> {
  return {
    async settings() {
      const [{ getConfig }, { experimentalEnabled }, { bootPolicy }, { WALNUT_HOME }] = await Promise.all([
        import('../config-manager.js'), import('../experimental.js'), import('../boot-policy.js'), import('../../constants.js'),
      ])
      const config = await getConfig()
      const raw = Number(config.standby?.interval_seconds)
      const walnut = config.standby?.walnut
      const leads = bootPolicy('standby-copy')
      const flag = experimentalEnabled(config.experimental, 'switchable_leader')
      return {
        // The leader only, and never a leader switch's trial start: that home has not led yet (its trial column).
        on: leads && flag,
        offByExperiment: leads && !flag,
        home: WALNUT_HOME,
        dir: config.standby?.dir,
        ...(config.standby?.host ? { host: config.standby.host } : {}),
        ...(walnut ? { walnut: typeof walnut === 'string' ? [walnut] : walnut } : {}),
        intervalSeconds: Number.isFinite(raw) && raw >= 5 ? raw : 30,
      }
    },
    notify: async () => false,
    afterBatch: afterSwitchCleanup(),
    carry: async (home) => (await import('../leader/switch/session-carry.js')).carrySource(home),
    carryOrg: async (home) => (await import('../leader/switch/session-carry.js')).orgCarrySource(home),
  }
}

/**
 * A home a leader switch made the leader keeps the old leader's final batch in this machine's
 * standby folder until the switch-back window passed (core/leader/switch/standby-cleanup.ts):
 * looked at after a complete batch of this home, which is one of its conditions. A home no
 * switch made the leader has no history.json, and nothing of the switch is loaded.
 */
export type AfterSwitchCleanup = ((home: string, takenAt: string) => Promise<void>) & {
  /** Resolves once no removal runs (tests). */
  whenIdle(): Promise<void>
}

export function afterSwitchCleanup(): AfterSwitchCleanup {
  let nextLook = 0
  /** One look (and removal) at a time; started detached, so the batch loop never waits on it. */
  let inFlight: Promise<void> | null = null
  const look = async (home: string, takenAt: string): Promise<void> => {
    const { cleanSwitchedStandby } = await import('../leader/switch/standby-cleanup.js')
    const r = await cleanSwitchedStandby({ home, ownBatchTakenAt: takenAt })
    if (r.removed) {
      log.session.info('standby: the old leader\'s final batch removed from this machine\'s standby folder (switch-back window passed)', { dir: r.dir, switchId: r.switchId, bytes: r.bytes, refused: r.refused })
      nextLook = Infinity
    } else if (r.notBefore) {
      nextLook = r.notBefore
    } else if (r.dir && r.why === 'the folder holds no standby copy') {
      nextLook = Infinity
    } else if (r.dir) {
      log.session.debug('standby: switch folder kept', { dir: r.dir, why: r.why })
    }
  }
  const fn = async (home: string, takenAt: string): Promise<void> => {
    if (inFlight || Date.now() < nextLook || !fs.existsSync(path.join(home, 'local', 'leader-switch', 'history.json'))) return
    inFlight = look(home, takenAt)
      .catch((err) => log.session.warn('standby: switch folder cleanup failed', { error: String(err) }))
      .finally(() => { inFlight = null })
  }
  return Object.assign(fn, { whenIdle: async () => { await inFlight } })
}

/** A runner's batch: the home's outcome, and the carry batch that rode it (when one did). */
export type RunnerOutcome = BatchOutcome & { carry?: BatchOutcome; carryOrg?: BatchOutcome }

/** The carry's last batch and the one under way, for the switch's preflight (is the carry behind?). */
export interface CarryState {
  /** When the carry batch under way started (ms), if one runs. */
  underWaySince?: number
  /** The last carry batch that ended: when, and how. */
  last?: { at: number; ok: boolean; unchanged?: boolean; sentBytes?: number; totalMs?: number; reason?: string }
}

export interface StandbyRunner {
  stop(): void
  reconcile(): Promise<void>
  running(): boolean
  /** Take one batch now (with its retries and verify pass); resolves with the last outcome. */
  runOnce(): Promise<RunnerOutcome | null>
  /** The carry's state (none while no carry rides the batches). */
  carryState(): CarryState
  /** The org nodes' carry's state (`<dir>/carry-org`): only said, never a switch's refusal. */
  orgCarryState(): CarryState
  /**
   * The last batch of a leader whose experiment went off (`offByExperiment`), as the batches running here would take
   * it, or one taken by itself where none run (a boot with the experiment off): its copy then says the experiment is
   * off, so the standby's receiver removes its watch pointer and its daemon ends the takeover watch (receive.ts).
   * Null when there is nothing to send (not off by the experiment, no standby.dir, refused: boot.ts batchRefusal).
   */
  lastBatch(): Promise<RunnerOutcome | null>
  /** What this runner knows of its copy (copy-state.ts), or null while no batches run. */
  copyState(): CopyState | null
}

let running: StandbyRunner | null = null

/**
 * The standby runner this server started, or null (no standby: the experiment off, an ephemeral
 * server). A caller that wants its change in the standby copy now takes one batch with runOnce;
 * null, or a runOnce that resolves null (no standby.dir), is nothing to wait for, never a failure.
 */
export function standbyRunner(): StandbyRunner | null {
  return running
}

/** A boot that will start the runner (server.ts, before its leader boot): a reader that needs it waits for it. */
let expected: { promise: Promise<void>; settle: () => void } | null = null

/** The server will start the runner, or say it will not (standbyRunnerSettled): whenStandbyRunner waits until then. */
export function expectStandbyRunner(): void {
  if (expected) return
  let settle = () => {}
  const promise = new Promise<void>((r) => { settle = r })
  expected = { promise, settle }
}

/** The boot started the runner, or will not start one. */
export function standbyRunnerSettled(): void {
  expected?.settle()
}

/** The runner once a boot that expects one started it (at most `maxMs`), or the one running now: null when none runs. */
export async function whenStandbyRunner(maxMs: number): Promise<StandbyRunner | null> {
  if (expected && !running) await Promise.race([expected.promise, new Promise<void>((r) => { setTimeout(r, maxMs).unref?.() })])
  return running
}

export function startStandbyRunner(deps?: StandbyRunnerDeps): StandbyRunner {
  let stopped = false
  type Live = { stop: () => void; runOnce: () => Promise<RunnerOutcome | null>; last: () => Promise<RunnerOutcome | null>; carryState: () => CarryState; orgCarryState: () => CarryState; copyState: () => CopyState }
  let live: Live | null = null
  /** A last batch taken where no batches run (lastBatch), ended with the runner. */
  let lastOne: Live | null = null
  let liveKey = ''
  let chain: Promise<void> = Promise.resolve()
  const depsReady = deps ? Promise.resolve(deps) : defaultStandbyDeps()

  /** `single`: one batch, no loop after it (a last batch where none run). */
  const start = (d: StandbyRunnerDeps, s: StandbySettings & { dir: string }, single = false): Live => {
    setWriteGateEnabled(true)
    let timer: ReturnType<typeof setTimeout> | null = null
    let running: Promise<BatchOutcome | null> | null = null
    let ended = false
    let behindTold = false
    const behindMs = d.behindMs ?? BEHIND_MS
    const old = (held: { takenAt: string } | null | undefined) => !held?.takenAt || Date.now() - Date.parse(held.takenAt) > behindMs
    const holding = (held: { batch: number; takenAt: string } | null | undefined) => held ? `batch ${held.batch}, taken at ${held.takenAt}` : 'no complete batch yet'
    const site = s.host ? remoteSite(s.home, s.host, s.dir, s.walnut, d.connect ?? defaultConnect, d.linkWaitMs) : localSite(s.home, s.dir)
    /** The last batch the site was known to hold (a host out of reach cannot say). */
    let known: { batch: number; takenAt: string } | null = null
    const copy = new CopyStateKeeper(s.host ?? null, s.dir, site.progressBytes ? () => site.progressBytes!() : undefined)
    const report = (r: DriftReport & { total?: number }) => d.notify({
      title: 'Standby copy: files changed there directly',
      body: `The standby copy at ${site.label} had ${r.total ?? r.items.length} path(s) changed in it directly; each was saved under drift/ and the copy put back to batch ${r.batch}: ${r.items.slice(0, 5).map((i) => `${i.p} (${i.kind})`).join(', ')}`,
      dedupScope: `standby-drift:${r.at}`,
    })
    /** A batch that runs past `behindMs` while the standby holds nothing newer: told now, with how far it got. */
    const tellWhileRunning = async (since: number) => {
      if (ended || behindTold) return
      // A remote site says what it last saw (asking it would queue behind the batch); a folder here is read.
      const held = site.seen ? site.seen() : known ?? await site.current().catch(() => undefined)
      if (ended || behindTold || held === undefined || !old(held)) return
      const far = site.progress?.()
      const secs = Math.round((Date.now() - since) / 1000)
      behindTold = true
      behindTold = await d.notify({
        title: 'Standby copy is behind',
        body: `The standby copy at ${site.label} holds ${holding(held)}. A batch has been running for ${secs < 120 ? `${secs} s` : `${Math.round(secs / 60)} min`}${far ? `: ${far}` : ''}`,
        dedupScope: 'standby-behind',
        recoveryKey: 'standby',
      })
    }
    let refusedSaid = ''
    const once = async (): Promise<BatchOutcome | null> => {
      const no = d.mayBatch?.() ?? null
      if (no) {
        if (no !== refusedSaid) log.session.warn('standby: no batch while this server may not send one', { why: no })
        refusedSaid = no
        return null
      }
      refusedSaid = ''
      const since = Date.now()
      const tick = setInterval(() => { void tellWhileRunning(since).catch(() => {}) }, behindMs)
      tick.unref?.()
      copy.started(since)
      let out: BatchOutcome | null = null
      try {
        out = await batchOnce()
        return out
      } finally {
        clearInterval(tick)
        copy.ended({ landed: !!out?.ok, ...(out && !out.ok ? { reason: out.reason } : {}), ...(known ? { held: known } : {}), unreachable: site.unreachable?.() === true })
      }
    }
    const batchOnce = async (): Promise<BatchOutcome | null> => {
      let out: BatchOutcome | null = null
      for (let attempt = 0; attempt <= RETRIES && !ended; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, RETRY_MS))
        out = await site.batch().catch((err) => ({ ok: false as const, reason: String(err), stats: {} as never }))
        const st = out.stats as Partial<BatchStats>
        const how = { totalMs: st.totalMs, rounds: st.rounds, passes: st.passes, roundFailures: st.roundFailures?.slice(-3), catchUpMs: st.catchUpMs, holdMs: st.holdMs, pinMs: st.pinMs, stagedBytes: st.stagedBytes, sentBytes: st.sentBytes }
        if (out.ok) {
          log.session.info('standby: batch committed', { batch: out.manifest.batch, files: st.files, unchanged: out.commit.unchanged, ...how })
          break
        }
        log.session.info('standby: batch void', { reason: out.reason, attempt, ...how })
        // A void batch is tried again soon; a host out of reach is not (the next tick tries).
        if (site.unreachable?.()) break
      }
      // Stopped meanwhile: no verify, no read, no notice.
      if (ended) return out
      const away = site.unreachable?.() === true
      let readErr: string | null = null
      if (!away) {
        await site.verify(out, report).catch((err) => log.session.warn('standby: verify failed', { error: String(err) }))
        const now = await site.current().catch((err) => { readErr = String(err); return undefined })
        if (now !== undefined) known = now
      }
      if (out?.ok && !ended) await d.afterBatch?.(s.home, out.manifest.takenAt).catch((err) => log.session.warn('standby: after-batch cleanup failed', { error: String(err) }))
      if (out?.ok && !ended && !away && d.carry) {
        const c = await carryOnce(d.carry, carry, 'carry')
        if (c) (out as RunnerOutcome).carry = c
      }
      if (out?.ok && !ended && !away && d.carryOrg) {
        const c = await carryOnce(d.carryOrg, orgCarry, 'carry-org')
        if (c) (out as RunnerOutcome).carryOrg = c
      }
      const status = known
      const stale = old(status)
      // A batch that just landed is progress, even one that took long to send: never a new "behind".
      const behind = stale && !out?.ok
      if (behind && !behindTold) {
        const holds = away || readErr
          ? `could not be read (${away ? 'its host is out of reach' : readErr}); the last batch known there is ${status ? `batch ${status.batch}, taken at ${status.takenAt}` : 'none'}`
          : `holds ${holding(status)}`
        behindTold = await d.notify({
          title: 'Standby copy is behind',
          body: `The standby copy at ${site.label} ${holds}. Last attempt: ${out && !out.ok ? out.reason : 'ok'}`,
          dedupScope: 'standby-behind',
          recoveryKey: 'standby',
        })
      } else if (!stale && behindTold) {
        behindTold = false
        d.onRecovered?.()
      }
      return out
    }
    const carry: CarryState = {}
    const orgCarry: CarryState = {}
    /** One batch of a carry source, if there is one now; its failure is only logged (and kept in its state). */
    const carryOnce = async (src0: NonNullable<StandbyRunnerDeps['carry']>, carry: CarryState, name: CarryName): Promise<BatchOutcome | null> => {
      const t0 = Date.now()
      try {
        const src = await src0(s.home)
        if (!src || ended) return null
        carry.underWaySince = t0
        const c = await site.carry(src, name)
        const st = c.stats as Partial<BatchStats>
        carry.last = { at: Date.now(), ok: c.ok, ...(c.ok ? { unchanged: c.commit.unchanged } : { reason: c.reason }), ...(st.sentBytes !== undefined ? { sentBytes: st.sentBytes } : {}), totalMs: st.totalMs ?? Date.now() - t0 }
        if (c.ok) log.session.debug('standby: carry batch committed', { carry: name, batch: c.manifest.batch, files: st.files, unchanged: c.commit.unchanged, totalMs: st.totalMs, sentBytes: st.sentBytes })
        else log.session.info('standby: carry batch void', { carry: name, reason: c.reason })
        return c
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err)
        carry.last = { at: Date.now(), ok: false, reason: why, totalMs: Date.now() - t0 }
        log.session.warn('standby: carry batch failed', { carry: name, error: why })
        return { ok: false, reason: why, stats: {} as BatchStats }
      } finally {
        delete carry.underWaySince
      }
    }
    const runOnce = (): Promise<RunnerOutcome | null> => {
      running ??= once().finally(() => { running = null })
      return running
    }
    const loop = () => {
      timer = setTimeout(() => { void runOnce().finally(() => { if (!ended) loop() }) }, s.intervalSeconds * 1000)
      timer.unref?.()
    }
    if (!single) void runOnce().finally(() => { if (!ended) loop() })
    return {
      runOnce,
      // A batch begun before the experiment went off read the home before: the last one is a new batch after it.
      last: async () => { await running?.catch(() => null); return runOnce() },
      copyState: () => { if (site.seen) copy.seen(site.seen()); return copy.read() },
      carryState: () => ({ ...carry, ...(carry.last ? { last: { ...carry.last } } : {}) }),
      orgCarryState: () => ({ ...orgCarry, ...(orgCarry.last ? { last: { ...orgCarry.last } } : {}) }),
      stop: () => {
        ended = true
        if (timer) clearTimeout(timer)
        site.close?.()
        setWriteGateEnabled(false)
      },
    }
  }

  /** One last batch on `l`, logged; its failure never stops what comes after it. */
  const sendLast = async (l: Live): Promise<RunnerOutcome | null> => {
    const out = await l.last().catch((err: unknown) => ({ ok: false as const, reason: String(err), stats: {} as BatchStats }))
    if (out?.ok) log.session.info('standby: the last batch with the experiment off went', { batch: out.manifest.batch })
    else log.session.warn('standby: the last batch with the experiment off did not go (the standby keeps its watch until a batch with it off arrives)', { reason: out ? out.reason : 'refused: this server may not send one now' })
    return out
  }

  const reconcile = (): Promise<void> => {
    chain = chain.then(async () => {
      const d = await depsReady
      if (stopped) return
      const s = await d.settings().catch(() => null)
      const want = s?.on && s.dir ? `${s.host ?? ''}|${path.resolve(s.dir)}|${JSON.stringify(s.walnut ?? null)}|${s.home}|${s.intervalSeconds}` : ''
      if (want === liveKey) return
      // The experiment went off while batches ran here: one last batch first, so the standby's copy says so.
      if (live && s?.offByExperiment) await sendLast(live)
      live?.stop()
      live = null
      liveKey = ''
      if (want && s?.dir) {
        live = start(d, { ...s, dir: path.resolve(s.dir) })
        liveKey = want
        log.session.info('standby: batches started (experiment on)', { dir: s.dir, host: s.host ?? null, intervalSeconds: s.intervalSeconds })
      } else if (s?.on) {
        log.session.info('standby: experiment on but standby.dir is not set; nothing runs')
      }
    }).catch((err) => log.session.warn('standby: start or stop failed', { error: err instanceof Error ? err.message : String(err) }))
    return chain
  }

  void reconcile()
  void import('../event-bus.js').then(({ bus }) => {
    if (stopped) return
    bus.subscribe(SUBSCRIBER, () => { void reconcile() }, { global: true, interest: ['config:changed'] })
  })

  const runner: StandbyRunner = {
    reconcile,
    running: () => live !== null,
    runOnce: () => live ? live.runOnce() : Promise.resolve(null),
    carryState: () => live ? live.carryState() : {},
    copyState: () => live ? live.copyState() : null,
    orgCarryState: () => live ? live.orgCarryState() : {},
    lastBatch() {
      let out: RunnerOutcome | null = null
      // In the reconcile chain: never beside a start or a stop of the batches.
      const done = chain.then(async () => {
        const d = await depsReady
        if (stopped) return
        const s = await d.settings().catch(() => null)
        if (!s?.offByExperiment || !s.dir) return
        if (live) { out = await sendLast(live); return }
        const one = start(d, { ...s, dir: path.resolve(s.dir) }, true)
        lastOne = one
        try { out = await sendLast(one) } finally { one.stop(); lastOne = null }
      }).catch((err) => log.session.warn('standby: the last batch failed', { error: err instanceof Error ? err.message : String(err) }))
      chain = done
      return done.then(() => out)
    },
    stop() {
      stopped = true
      live?.stop()
      live = null
      lastOne?.stop()
      lastOne = null
      if (running === runner) running = null
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe(SUBSCRIBER)).catch(() => {})
    },
  }
  running = runner
  standbyRunnerSettled()
  return runner
}
