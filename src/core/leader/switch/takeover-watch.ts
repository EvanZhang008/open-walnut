/**
 * The standby's watch for a gone leader (docs/reference/leader-switch.md, "Automatic takeover"). It runs in the standby
 * of a handed-over home (handed-over.ts, started by server.ts) on the machine that holds the leader's standby copy, and
 * only while the COPY's config (the leader's data as it is now) has `leader_switch.takeover.enabled`.
 *
 * Every `everyMs` it reads the witnesses as a standby does (no leader link, read only) and judges (takeover.ts):
 *   - another machine's record stands at a majority and ran out there: the leader is gone. The watch counts how long,
 *     on this machine's monotonic clock, from the first read that said so; a read that says otherwise, or a record of
 *     another number (the leader came back, or a third machine leads), starts the count again;
 *   - gone for `after_s`, and the copy provably close enough: it verifies the copy, writes a takeover ticket for this
 *     machine and starts the switch's target job on it, detached (target-job.ts, takeover-job.ts). That job stops this
 *     standby (its promotion stops whatever serves the home) and checks everything again first;
 *   - gone, and the copy too far behind or not provably close: it waits, says why on its status, and a person decides
 *     (`walnut leader takeover --accept-behind`).
 * One takeover at a time per gone record: one under way whose job ended part way (a reboot) goes on from its state. A
 * takeover that rolled back on the copy or the trial is not tried again on that record (a person looks); one whose own
 * re-check said "not now" is, up to three times, so a failing takeover never loops.
 *
 * It writes nothing in the home (the standby's rule): the ticket, the job's state and its log go to this machine's
 * standby folder, as a switch's do.
 */
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { newSwitchId, readSwitchClaim, readSwitchFile, switchFolder, ticketName, writeSwitchFile } from './ticket.js'
import { readTargetState, type TargetState } from './flow.js'
import { targetJobRunning } from './target-job.js'
import { copyProgress } from './progress.js'
import { copyHomeOf, judgeTakeover, readForTakeover, takeoverTicket, TAKEOVER_ID_PREFIX, type TakeoverInfo, type TakeoverReading } from './takeover.js'
import { machineById, readCopySwitchConfig, readHomeSwitchConfig, type LeaderSwitchSettings, type MachinePlace } from './settings.js'
import { permitHolderId } from './machine-id.js'
import { readMarker } from './records.js'
import { captureTails } from './takeover-tail.js'

export type TakeoverWatchState = 'off' | 'watching' | 'gone' | 'waiting-for-person' | 'started' | 'given-up'

export interface TakeoverWatchStatus {
  state: TakeoverWatchState
  /** The machine whose record ran out, the record, and how long, when gone. */
  leader?: string
  record?: number
  goneForMs?: number
  afterMs?: number
  /** Why it waits, or what it started. */
  why?: string
  switchId?: string
  at: string
}

export interface TakeoverWatch {
  status(): TakeoverWatchStatus
  stop(): void
}

export interface TakeoverWatchOptions {
  /**
   * This machine's handed-over home (its standby serves it), or none: a machine that never led runs the watch over
   * its standby folder alone (`walnut leader watch`), named by `standbyDir` or by the leader's config in its copy.
   */
  home?: string
  standbyDir?: string
  env?: NodeJS.ProcessEnv
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
  /** How often it reads the witnesses (default 5 s, never more than a quarter of after_s; with the takeover off, 60 s). */
  everyMs?: number
  /** Tests: the clock it counts on (default the monotonic clock), the read, the job's start. */
  now?: () => number
  read?: (settings: LeaderSwitchSettings, me: string) => Promise<TakeoverReading>
  start?: (o: { me: MachinePlace; standbyDir: string; switchId: string; env: NodeJS.ProcessEnv }) => Promise<{ ok: boolean; pid?: number; why?: string }>
  verify?: (standbyDir: string) => Promise<{ drift: number }>
}

const DEFAULT_EVERY_MS = 5_000
/** With the takeover off in the leader's config: a look a minute (turning it on needs no restart of the watch). */
const OFF_EVERY_MS = 60_000
/** Rollbacks of one record that only said "not now" (takeover-job.ts: the re-check found no takeover) before it gives up. */
const NOT_NOW_TRIES = 3
/** A ticket whose job has written no state yet counts as starting this long. */
const STARTING_MS = 120_000

/** The takeovers this machine began on record `record` (their target states in its standby folder). */
function takeoversOn(standbyDir: string, record: number): TargetState[] {
  let names: string[] = []
  try { names = fs.readdirSync(switchFolder(standbyDir)) } catch { return [] }
  const out: TargetState[] = []
  for (const n of names) {
    if (!n.startsWith(TAKEOVER_ID_PREFIX) || !n.endsWith('.state.json')) continue
    const st = readTargetState(standbyDir, n.slice(0, -'.state.json'.length))
    if (st?.takeover && st.handover === record) out.push(st)
  }
  return out
}

/**
 * Why the watch tries no more on this record, or null. A rollback of the copy or the trial: a person looks. One whose
 * re-check said "no takeover" (a witness out of reach for a moment, the leader back for a moment): tried again, up to
 * NOT_NOW_TRIES, so a failing takeover never loops.
 */
function rolledBackOn(standbyDir: string, record: number): string | null {
  const back = takeoversOn(standbyDir, record).filter((st) => st.step === 'rolled-back')
  const final = back.find((st) => !(st.rollbackWhy ?? '').startsWith('no takeover:'))
  if (final) return `takeover ${final.id} of record ${record} rolled back: ${final.rollbackWhy ?? 'no reason kept'}`
  if (back.length >= NOT_NOW_TRIES) return `${back.length} takeovers of record ${record} rolled back on their re-check, the last: ${back[back.length - 1]!.rollbackWhy}`
  return null
}

/**
 * A takeover of this record still under way (its state not final, or a ticket whose job has not written one yet): the
 * watch starts none beside it. `alive` false: its job is gone (a reboot, a kill), and is started again on its state.
 */
function runningOn(standbyDir: string, record: number, nowMs = Date.now()): { id: string; alive: boolean } | null {
  for (const st of takeoversOn(standbyDir, record)) {
    if (st.step === 'rolled-back' || st.step === 'done') continue
    return { id: st.id, alive: !!targetJobRunning(standbyDir, st.id) }
  }
  let names: string[] = []
  try { names = fs.readdirSync(switchFolder(standbyDir)) } catch { return null }
  for (const n of names) {
    // A ticket is `<id>.json` (ticket.ts ticketName), and an id has no dot.
    if (!n.startsWith(TAKEOVER_ID_PREFIX) || !n.endsWith('.json') || n.indexOf('.') !== n.length - 5) continue
    const id = n.slice(0, -'.json'.length)
    if (readTargetState(standbyDir, id)) continue
    const t = readSwitchFile<{ takeover?: TakeoverInfo }>(standbyDir, ticketName(id))
    if (t?.takeover?.record !== record) continue
    const age = nowMs - (fs.statSync(path.join(switchFolder(standbyDir), n), { throwIfNoEntry: false })?.mtimeMs ?? 0)
    return { id, alive: age < STARTING_MS || !!targetJobRunning(standbyDir, id) }
  }
  return null
}

async function startJob(o: { me: MachinePlace; standbyDir: string; switchId: string; env: NodeJS.ProcessEnv }): Promise<{ ok: boolean; pid?: number; why?: string }> {
  const { LocalPeer } = await import('./peer.js')
  return new LocalPeer(o.me, o.standbyDir, o.env).startTargetJob(o.switchId, { check: false })
}

/**
 * Begin a takeover now on this reading's verdict: verify the copy, write the ticket, start the job. Shared by the watch
 * and `walnut leader takeover` (a person's). Returns the switch id, or why not.
 */
export async function beginTakeover(o: {
  me: MachinePlace; settings: LeaderSwitchSettings; copyConfig: import('./settings.js').HomeSwitchConfig; standbyDir: string; env: NodeJS.ProcessEnv
  info: Omit<TakeoverInfo, 'batch' | 'takenAt'>
  start?: TakeoverWatchOptions['start']; verify?: TakeoverWatchOptions['verify']
}): Promise<{ ok: true; switchId: string; pid?: number; drift?: number; resumed?: true } | { ok: false; why: string }> {
  const running = runningOn(o.standbyDir, o.info.record)
  if (running?.alive) return { ok: true, switchId: running.id }
  if (running) {
    // Its job ended part way (a reboot, a kill): it goes on from its own state, never a second takeover beside it.
    const job = await (o.start ?? startJob)({ me: o.me, standbyDir: o.standbyDir, switchId: running.id, env: o.env }).catch((err: unknown) => ({ ok: false as const, why: err instanceof Error ? err.message : String(err) }))
    return job.ok ? { ok: true, switchId: running.id, ...(job.pid ? { pid: job.pid } : {}), resumed: true } : { ok: false, why: `the takeover job ${running.id} ended part way and did not start again: ${job.why ?? 'no reason'}` }
  }
  const v = await (o.verify ?? (async (d: string) => ({ drift: (await (await import('../../standby/index.js')).verifyStandby(d)).drift.length })))(o.standbyDir)
  const { standbyStatus } = await import('../../standby/index.js')
  const st = await standbyStatus(o.standbyDir).catch(() => null)
  if (!st || st.batch === null) return { ok: false, why: `the standby copy ${o.standbyDir} holds no complete batch` }
  const switchId = `${TAKEOVER_ID_PREFIX}${newSwitchId()}`
  const ticket = takeoverTicket({ switchId, settings: o.settings, copyConfig: o.copyConfig, me: o.me, info: { ...o.info, batch: st.batch, takenAt: st.takenAt } })
  writeSwitchFile(o.standbyDir, ticketName(switchId), ticket)
  const job = await (o.start ?? startJob)({ me: o.me, standbyDir: o.standbyDir, switchId, env: o.env }).catch((err: unknown) => ({ ok: false as const, why: err instanceof Error ? err.message : String(err) }))
  if (!job.ok) return { ok: false, why: `the takeover job did not start: ${job.why ?? 'no reason'}` }
  return { ok: true, switchId, ...(job.pid ? { pid: job.pid } : {}), ...(v.drift ? { drift: v.drift } : {}) }
}

export function startTakeoverWatch(o: TakeoverWatchOptions): TakeoverWatch | null {
  const env = o.env ?? process.env
  const log = o.log ?? (() => {})
  const now = o.now ?? (() => performance.now())
  const me = permitHolderId(env)
  const homeCfg = o.home ? readHomeSwitchConfig(o.home) : null
  const self = me && homeCfg?.settings ? machineById(homeCfg.settings, me) : undefined
  // Not a machine of the switch (no id, not listed): nothing to take over with.
  if (!me || (o.home && !self) || (!o.home && !o.standbyDir)) return null
  const standbyDir = path.resolve(o.standbyDir ?? self!.standbyDir)
  let status: TakeoverWatchStatus = { state: 'off', at: new Date().toISOString() }
  let gone: { record: number; since: number } | null = null
  /** The takeover this watch last began or saw under way (said once). */
  let started = ''
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const said = new Set<string>()
  /** Said once per reason and record (a log line); the status always holds the latest. */
  const say = (level: 'info' | 'warn', msg: string, data: Record<string, unknown>) => {
    const key = `${msg}|${String(data.record ?? '')}|${String(data.why ?? '')}`
    if (said.has(key)) return
    said.add(key)
    log(level, msg, data)
  }
  const set = (s: Omit<TakeoverWatchStatus, 'at'>) => { status = { ...s, at: new Date().toISOString() } }

  const round = async (): Promise<number> => {
    // A home another machine took over: what it wrote after the copy that machine started from is saved apart once
    // that copy's record reached this standby's copy (takeover-tail.ts), whatever the setting says now.
    if (o.home && readMarker(o.home)?.takeover) await captureTails({ home: o.home, standbyDir, me, log })
    // The leader's data as it is now (the copy), not this home's: the takeover setting is the leader's to change.
    const copyCfg = await readCopySwitchConfig(copyHomeOf(standbyDir))
    const settings = copyCfg.flag ? copyCfg.settings : null
    const t = settings?.takeover
    const every = Math.max(250, Math.min(o.everyMs ?? DEFAULT_EVERY_MS, t ? Math.floor(t.afterMs / 4) : DEFAULT_EVERY_MS))
    if (!settings || !t) { gone = null; set({ state: 'off', why: 'leader_switch.takeover is off in the leader\'s config (as the standby copy has it)' }); return o.everyMs ?? OFF_EVERY_MS }
    const target = machineById(settings, me)
    if (!target) { gone = null; set({ state: 'off', why: `this machine (${me}) is not one of leader_switch.machines in the leader's config` }); return every }
    if (path.resolve(target.standbyDir) !== standbyDir) { gone = null; set({ state: 'off', why: `the leader's config names ${target.standbyDir} as this machine's standby_dir, not ${standbyDir}` }); return every }
    const reading = await (o.read ?? readForTakeover)(settings, me)
    const v = judgeTakeover({ reading, me, settings, maxBehindMs: t.maxBehindMs, copy: copyProgress(standbyDir) })
    if (!v.gone || !v.record) {
      if (gone) say('info', 'leader takeover: the leader answers again; the count starts over', { record: gone.record, why: v.why })
      gone = null
      set({ state: 'watching', afterMs: t.afterMs, why: v.why, ...(v.from ? { leader: v.from } : {}), ...(v.record ? { record: v.record.number } : {}) })
      return every
    }
    if (!gone || gone.record !== v.record.number) gone = { record: v.record.number, since: now() }
    const goneForMs = Math.round(now() - gone.since)
    const base = { leader: v.from!, record: v.record.number, goneForMs, afterMs: t.afterMs }
    if (goneForMs < t.afterMs) {
      say('warn', 'leader takeover: the leader\'s permission ran out at a majority of the witnesses; counting', { ...base })
      set({ state: 'gone', ...base, why: v.why })
      return every
    }
    const back = rolledBackOn(standbyDir, v.record.number)
    if (back) { say('warn', 'leader takeover: not tried again on this record', { ...base, why: back }); set({ state: 'given-up', ...base, why: `${back}; a person decides (walnut leader takeover)` }); return every }
    if (!v.ok) {
      say('warn', 'leader takeover: the leader is gone, but the copy here is not provably close enough; a person decides', { ...base, why: v.why })
      set({ state: 'waiting-for-person', ...base, why: `${v.why}: take over by hand with \`walnut leader takeover --accept-behind\` (what the old leader wrote after this copy is kept on it)` })
      return every
    }
    // One takeover at a time on this home: a switch's claim stands already (a takeover's own is beginTakeover's to judge:
    // under way, or ended part way and started again).
    const claim = readSwitchClaim(target.home, env)
    if (claim && !claim.switchId.startsWith(TAKEOVER_ID_PREFIX)) { set({ state: 'started', ...base, switchId: claim.switchId, why: `switch ${claim.switchId} is making this home the leader's` }); return every }
    const began = await beginTakeover({
      me: target, settings, copyConfig: copyCfg, standbyDir, env,
      info: { record: v.record.number, from: v.from!, ...(v.behindAtMostMs !== undefined ? { behindAtMostMs: v.behindAtMostMs } : {}), goneForMs, by: 'watch' },
      ...(o.start ? { start: o.start } : {}), ...(o.verify ? { verify: o.verify } : {}),
    })
    if (!began.ok) {
      say('warn', 'leader takeover: it could not begin; tried again next round', { ...base, why: began.why })
      set({ state: 'gone', ...base, why: began.why })
      return every
    }
    if (began.switchId !== started) {
      started = began.switchId
      log('warn', began.resumed ? 'leader takeover: its job had ended part way; started again on its state' : 'leader takeover: the leader has been gone past leader_switch.takeover.after_s; this machine takes the lead with its standby copy', { ...base, switchId: began.switchId, behindAtMostMs: v.behindAtMostMs })
    }
    set({ state: 'started', ...base, switchId: began.switchId, why: v.why })
    // On watching: the job leads (the witnesses name this machine), or rolls back and the next round judges again.
    return every
  }
  const schedule = (ms: number) => {
    if (stopped || ms <= 0) return
    timer = setTimeout(() => {
      void round().catch((err: unknown) => { log('warn', 'leader takeover: a round of the watch failed', { error: err instanceof Error ? err.message : String(err) }); return DEFAULT_EVERY_MS }).then(schedule)
    }, ms)
    timer.unref?.()
  }
  schedule(1)
  return {
    status: () => status,
    stop: () => { stopped = true; if (timer) clearTimeout(timer) },
  }
}
