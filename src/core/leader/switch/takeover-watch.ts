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
 * standby folder, as a switch's do. After each round it leaves its verdict at the witnesses as a note (watch-note.ts),
 * for a phone that reaches a server where the leader is away; with the takeover off it still reads every
 * OFF_EVERY_MS, only for that note: never counted, never a takeover, the status's state stays `off`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { newSwitchId, readSwitchClaim, readSwitchFile, switchFolder, targetStateName, ticketName, writeSwitchFile } from './ticket.js'
import { heldMessage, readTargetState, type TargetState } from './flow.js'
import { targetJobRunning } from './target-job.js'
import { copyProgress } from './progress.js'
import { copyHomeOf, copyWalnutId, judgeTakeover, keptTakeoverReader, takeoverTicket, TAKEOVER_ID_PREFIX, type TakeoverInfo, type TakeoverRead } from './takeover.js'
import { machineById, readCopySwitchConfig, readHomeSwitchConfig, type LeaderSwitchSettings, type MachinePlace } from './settings.js'
import { permitHolderId } from './machine-id.js'
import { readMarker } from './records.js'
import { captureTails } from './takeover-tail.js'
import { processAlive } from '../permit/instance-lock.js'
import { createWatchNoter, type WatchSeen } from './watch-note.js'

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
  /** Ends the clock now; a round in flight does nothing more. The promise settles once that round has ended (never rejects). */
  stop(): Promise<void>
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
  read?: TakeoverRead
  start?: (o: { me: MachinePlace; standbyDir: string; switchId: string; env: NodeJS.ProcessEnv }) => Promise<{ ok: boolean; pid?: number; why?: string }>
  verify?: (standbyDir: string) => Promise<{ drift: number }>
  /** Tests: where the round's note goes (watch-note.ts createWatchNoter). */
  noter?: import('./watch-note.js').WatchNoter
}

const DEFAULT_EVERY_MS = 5_000
/** With the takeover off in the leader's config: a look a minute (turning it on needs no restart of the watch). */
const OFF_EVERY_MS = 60_000
/** Rollbacks of one record that only said "not now" (takeover-job.ts: the re-check found no takeover) before it gives up. */
const NOT_NOW_TRIES = 3
/** A ticket whose job has written no state yet counts as starting this long. */
const STARTING_MS = 120_000
/** A takeover whose job ended part way is started again at most this often, this many times in all. */
const RESUME_EVERY_MS = 60_000
const RESUME_TRIES = 3

/** The takeovers this machine began (on record `record`, or any): their target states in its standby folder. */
function takeoversOn(standbyDir: string, record?: number): TargetState[] {
  let names: string[] = []
  try { names = fs.readdirSync(switchFolder(standbyDir)) } catch { return [] }
  const out: TargetState[] = []
  for (const n of names) {
    if (!n.startsWith(TAKEOVER_ID_PREFIX) || !n.endsWith('.state.json')) continue
    const st = readTargetState(standbyDir, n.slice(0, -'.state.json'.length))
    if (st?.takeover && (record === undefined || st.handover === record)) out.push(st)
  }
  return out
}

/**
 * Why the watch tries no more on this record, or null. A rollback of the copy or the trial: a person looks. One that may
 * pass (`rollbackKind` not-now: its re-check, a witness out of reach, its commit window): tried again, up to
 * NOT_NOW_TRIES, so a failing takeover never loops.
 */
function rolledBackOn(standbyDir: string, record: number): string | null {
  const back = takeoversOn(standbyDir, record).filter((st) => st.step === 'rolled-back')
  const final = back.find((st) => st.rollbackKind !== 'not-now')
  if (final) return `takeover ${final.id} of record ${record} rolled back: ${final.rollbackWhy ?? 'no reason kept'}`
  if (back.length >= NOT_NOW_TRIES) return `${back.length} takeovers of record ${record} rolled back on their re-check, the last: ${back[back.length - 1]!.rollbackWhy}`
  return null
}

/**
 * A takeover of this record whose ticket is written and whose job has not written its state yet (it is starting): the
 * watch starts none beside it. Past STARTING_MS with no job and no state, it never started: a new one may begin.
 */
function startingOn(standbyDir: string, record: number, nowMs = Date.now()): string | null {
  let names: string[] = []
  try { names = fs.readdirSync(switchFolder(standbyDir)) } catch { return null }
  for (const n of names) {
    // A ticket is `<id>.json` (ticket.ts ticketName), and an id has no dot.
    if (!n.startsWith(TAKEOVER_ID_PREFIX) || !n.endsWith('.json') || n.indexOf('.') !== n.length - 5) continue
    const id = n.slice(0, -'.json'.length)
    if (readTargetState(standbyDir, id) || ticketRecord(standbyDir, id) !== record) continue
    const age = nowMs - (fs.statSync(path.join(switchFolder(standbyDir), n), { throwIfNoEntry: false })?.mtimeMs ?? 0)
    if (age < STARTING_MS || targetJobRunning(standbyDir, id)) return id
  }
  return null
}

async function startJob(o: { me: MachinePlace; standbyDir: string; switchId: string; env: NodeJS.ProcessEnv }): Promise<{ ok: boolean; pid?: number; why?: string }> {
  const { LocalPeer } = await import('./peer.js')
  return new LocalPeer(o.me, o.standbyDir, o.env).startTargetJob(o.switchId, { check: false })
}

/** The record a takeover's ticket names, or null. */
function ticketRecord(standbyDir: string, id: string): number | null {
  return readSwitchFile<{ takeover?: TakeoverInfo }>(standbyDir, ticketName(id))?.takeover?.record ?? null
}

export interface UnderWay { id: string; alive: boolean; resumed?: boolean; why?: string }

/**
 * A takeover of this standby folder under way (its state not final), whatever the copy holds now: after its promotion
 * the copy is gone, so the watch would read no config there. One whose job ended part way (a reboot, a kill) is
 * started again on its state, at most RESUME_TRIES times (counted in its state); past that a person finishes it
 * (`walnut leader switch --resume`). One held (its job stopped with its home in place, its commit not known) is left
 * to a person at once. Its place: the copy's config, or the home's once promoted.
 */
export async function takeoverUnderWay(o: { standbyDir: string; me: string; env: NodeJS.ProcessEnv; start?: TakeoverWatchOptions['start']; log?: TakeoverWatchOptions['log']; live?: () => boolean }): Promise<UnderWay | null> {
  for (const st of takeoversOn(o.standbyDir)) {
    if (st.step === 'rolled-back' || st.step === 'done') continue
    if (targetJobRunning(o.standbyDir, st.id)) return { id: st.id, alive: true }
    // Held (its commit not known, its home in place: flow.ts TargetState.held): a person's --resume decides, never a
    // restart here, which would only hold again.
    if (st.held) return { id: st.id, alive: false, why: heldMessage(st) }
    // Counted in its state (every process that starts it again, the watch's and a waiting server's, spends one budget).
    const r = st.resumes ?? { n: 0, at: '' }
    if (r.n >= RESUME_TRIES) return { id: st.id, alive: false, why: `takeover ${st.id} ended part way ${r.n + 1} times (at ${st.step}): \`walnut leader switch --resume\` finishes it` }
    if (r.at && Date.now() - Date.parse(r.at) < RESUME_EVERY_MS) return { id: st.id, alive: false, why: `takeover ${st.id} ended part way (at ${st.step}); started again a moment ago` }
    const copy = await readCopySwitchConfig(copyHomeOf(o.standbyDir)).catch(() => null)
    const settings = copy?.settings ?? readHomeSwitchConfig(st.targetHome).settings
    const place = settings ? machineById(settings, o.me) : undefined
    if (!place) return { id: st.id, alive: false, why: `takeover ${st.id} ended part way, and no config names this machine (${o.me}) to start it again` }
    // A watch stopped while this round ran starts nothing (a watch started after it would find a try just spent).
    if (o.live && !o.live()) return null
    writeSwitchFile(o.standbyDir, targetStateName(st.id), { ...st, resumes: { n: r.n + 1, at: new Date().toISOString() } })
    const job = await (o.start ?? startJob)({ me: place, standbyDir: o.standbyDir, switchId: st.id, env: o.env }).catch((err: unknown) => ({ ok: false as const, why: err instanceof Error ? err.message : String(err) }))
    o.log?.('warn', 'leader takeover: its job had ended part way; started again on its state', { switchId: st.id, step: st.step, try: r.n + 1, ok: job.ok, ...(job.ok ? {} : { why: job.why }) })
    return { id: st.id, alive: job.ok, resumed: job.ok, ...(job.ok ? {} : { why: `takeover ${st.id} ended part way and did not start again: ${job.why ?? 'no reason'}` }) }
  }
  return null
}

/**
 * A server that waits on a home a takeover is making the leader's (promotion-wait.ts): a takeover's job that ended part
 * way (a reboot) is started again from there, as the watch would, since no watch runs on a home being promoted.
 */
export async function resumeTakeoverOfHome(home: string, env: NodeJS.ProcessEnv = process.env): Promise<UnderWay | null> {
  const me = permitHolderId(env)
  const cfg = readHomeSwitchConfig(home)
  const place = me && cfg.settings ? machineById(cfg.settings, me) : undefined
  if (!me || !place || path.resolve(place.home) !== path.resolve(home)) return null
  return takeoverUnderWay({ standbyDir: path.resolve(place.standbyDir), me, env })
}

/** The claim one beginning of a takeover holds on a standby folder, from its first look until its job started. */
export const BEGIN_CLAIM_NAME = 'takeover-begin.claim'
/** A claim older than this was left by a process that died while it began (a verify of a large copy takes minutes). */
export const BEGIN_CLAIM_STALE_MS = 30 * 60_000

interface BeginClaim { pid: number; host: string; at: string; token: string }

function readBeginClaim(file: string): BeginClaim | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as BeginClaim } catch { return null }
}

/**
 * Left by a process that ended while it began: past the bound, or its process is gone (named by pid on this machine:
 * a claim of another host name, a container's, is judged by its age alone). One still being written reads as held.
 */
function beginClaimStale(file: string, now: number): boolean {
  const st = fs.statSync(file, { throwIfNoEntry: false })
  if (!st) return true
  if (now - st.mtimeMs >= BEGIN_CLAIM_STALE_MS) return true
  const c = readBeginClaim(file)
  return !!c && c.host === os.hostname() && !processAlive(c.pid)
}

/**
 * One beginning at a time on a standby folder, whichever process asks (the daemon's watch, one a person runs, a
 * handed-over home's standby, `walnut leader takeover`): an exclusive create, released once the job started, when its
 * ticket and job say it is under way to the next one (startingOn, takeoverUnderWay). Null: another one begins now.
 * A stale claim is taken aside by a rename, which one process wins; a claim made meanwhile by another that found the
 * same stale one first is put back, never removed. The release removes only this claim.
 */
export function claimTakeoverBegin(standbyDir: string, now = Date.now()): (() => void) | null {
  const file = path.join(switchFolder(standbyDir), BEGIN_CLAIM_NAME)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  // One a process took aside and then died before it removed it (a minute is far past the few calls in between).
  for (const n of fs.readdirSync(path.dirname(file))) {
    const p = path.join(path.dirname(file), n)
    if (n.startsWith(`${BEGIN_CLAIM_NAME}.`) && n.endsWith('.stale') && now - (fs.statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? now) > 60_000) fs.rmSync(p, { force: true })
  }
  const token = randomUUID()
  for (let i = 0; i < 3; i++) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600)
      try { fs.writeSync(fd, `${JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date(now).toISOString(), token } satisfies BeginClaim)}\n`) } finally { fs.closeSync(fd) }
      return () => { if (readBeginClaim(file)?.token === token) fs.rmSync(file, { force: true }) }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      if (!beginClaimStale(file, now)) return null
      const aside = `${file}.${process.pid}.${token}.stale`
      try { fs.renameSync(file, aside) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e }
      // What this rename took is another's fresh claim (it took the stale one first): back where it was.
      if (!beginClaimStale(aside, now)) { try { fs.linkSync(aside, file) } catch { /* a newer one stands */ } fs.rmSync(aside, { force: true }); return null }
      fs.rmSync(aside, { force: true })
    }
  }
  return null
}

/**
 * Begin a takeover now on this reading's verdict: verify the copy, write the ticket, start the job. Shared by the watch
 * and `walnut leader takeover` (a person's). Returns the switch id, or why not.
 */
export async function beginTakeover(o: {
  me: MachinePlace; settings: LeaderSwitchSettings; copyConfig: import('./settings.js').HomeSwitchConfig; standbyDir: string; env: NodeJS.ProcessEnv
  info: Omit<TakeoverInfo, 'batch' | 'takenAt'>
  start?: TakeoverWatchOptions['start']; verify?: TakeoverWatchOptions['verify']
  /** False once the caller stopped (the watch): nothing is written or started after that. */
  live?: () => boolean
}): Promise<{ ok: true; switchId: string; pid?: number; drift?: number; resumed?: true } | { ok: false; why: string }> {
  // A watch stopped while its round ran begins nothing: no claim in the standby folder, no verify of the copy (which opens
  // and closes the copy's dirs while whoever stopped the watch may be removing or promoting them).
  if (o.live && !o.live()) return { ok: false, why: 'the watch stopped' }
  const release = claimTakeoverBegin(o.standbyDir)
  if (!release) return { ok: false, why: `another takeover begins on ${o.standbyDir} now (${BEGIN_CLAIM_NAME})` }
  try {
    return await beginClaimed(o)
  } finally {
    release()
  }
}

async function beginClaimed(o: Parameters<typeof beginTakeover>[0]): ReturnType<typeof beginTakeover> {
  // One takeover at a time on this standby folder: one under way (or ended part way: started again on its state).
  const under = await takeoverUnderWay({ standbyDir: o.standbyDir, me: o.me.id, env: o.env, ...(o.start ? { start: o.start } : {}), ...(o.live ? { live: o.live } : {}) })
  if (under) return under.alive ? { ok: true, switchId: under.id, ...(under.resumed ? { resumed: true as const } : {}) } : { ok: false, why: under.why ?? `takeover ${under.id} is under way` }
  const starting = startingOn(o.standbyDir, o.info.record)
  if (starting) return { ok: true, switchId: starting }
  if (o.live && !o.live()) return { ok: false, why: 'the watch stopped' }
  const v = await (o.verify ?? (async (d: string) => ({ drift: (await (await import('../../standby/index.js')).verifyStandby(d)).drift.length })))(o.standbyDir)
  const { standbyStatus } = await import('../../standby/index.js')
  const st = await standbyStatus(o.standbyDir).catch(() => null)
  if (!st || st.batch === null) return { ok: false, why: `the standby copy ${o.standbyDir} holds no complete batch` }
  const switchId = `${TAKEOVER_ID_PREFIX}${newSwitchId()}`
  const ticket = takeoverTicket({ switchId, settings: o.settings, copyConfig: o.copyConfig, me: o.me, info: { ...o.info, batch: st.batch, takenAt: st.takenAt } })
  if (o.live && !o.live()) return { ok: false, why: 'the watch stopped' }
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
  /** The round running now, if any: stop() waits for it, so nothing of this watch touches the standby folder after that. */
  let running: Promise<unknown> | null = null
  // One client for every round's read: a way that answered is asked first next round (takeover.ts keptTakeoverReader).
  const reader = keptTakeoverReader()
  const said = new Set<string>()
  /** Said once per reason and record (a log line); the status always holds the latest. */
  const say = (level: 'info' | 'warn', msg: string, data: Record<string, unknown>) => {
    const key = `${msg}|${String(data.record ?? '')}|${String(data.why ?? '')}`
    if (said.has(key)) return
    said.add(key)
    log(level, msg, data)
  }
  const set = (s: Omit<TakeoverWatchStatus, 'at'>) => { status = { ...s, at: new Date().toISOString() } }
  /** stop() ends the clock; a round already running checks this before it writes or starts anything. */
  const live = () => !stopped
  // What this round read (for its note), whether it read only for the note (the takeover off), and whether the leader's
  // config names this machine and this standby folder (a watch it does not name leaves no note: another watch of this
  // machine may be the one it names, and its note is the one under this machine's name).
  let seen: WatchSeen | null = null
  let takeoverOff = false
  let placed = true
  const noter = o.noter ?? createWatchNoter({
    me, log, live,
    access: async () => (await import('./switch-notes.js')).notesAccessOf(copyHomeOf(standbyDir), env),
    write: async (a, note) => (await import('./switch-notes.js')).writeSwitchNote(a, note),
  })

  const round = async (): Promise<number> => {
    seen = null
    takeoverOff = false
    placed = true
    // A home another machine took over: what it wrote after the copy that machine started from is saved apart once
    // that copy's record reached this standby's copy (takeover-tail.ts), whatever the setting says now.
    if (o.home && readMarker(o.home)?.takeover) await captureTails({ home: o.home, standbyDir, me, log, live })
    // A takeover under way first: after its promotion the copy (and its config) is the home.
    const under = await takeoverUnderWay({ standbyDir, me, env, ...(o.start ? { start: o.start } : {}), log, live })
    if (under) {
      if (under.why) say('warn', 'leader takeover: a takeover is under way here', { switchId: under.id, why: under.why })
      set({ state: under.alive ? 'started' : 'given-up', switchId: under.id, why: under.why ?? `takeover ${under.id} runs` })
      return DEFAULT_EVERY_MS
    }
    // The leader's data as it is now (the copy), not this home's: the takeover setting is the leader's to change.
    const copyCfg = await readCopySwitchConfig(copyHomeOf(standbyDir))
    const settings = copyCfg.flag ? copyCfg.settings : null
    const t = settings?.takeover
    const every = Math.max(250, Math.min(o.everyMs ?? DEFAULT_EVERY_MS, t ? Math.floor(t.afterMs / 4) : DEFAULT_EVERY_MS))
    // Whether the leader's config names this machine, with this folder as its standby_dir (why not, when it does not).
    const misplaced = (s: LeaderSwitchSettings): string | null => {
      const target = machineById(s, me)
      if (!target) return `this machine (${me}) is not one of leader_switch.machines in the leader's config`
      if (path.resolve(target.standbyDir) !== standbyDir) return `the leader's config names ${target.standbyDir} as this machine's standby_dir, not ${standbyDir}`
      return null
    }
    if (!settings || !t) {
      gone = null
      set({ state: 'off', why: 'leader_switch.takeover is off in the leader\'s config (as the standby copy has it)' })
      placed = !!settings && misplaced(settings) === null
      // The experiment on and the takeover off: one read a round, only for the note (read only; nothing counted or begun).
      if (settings && placed && live()) {
        takeoverOff = true
        try {
          const reading = await (o.read ?? reader.readForTakeover)(settings, me, await copyWalnutId(standbyDir))
          seen = { reading, verdict: judgeTakeover({ reading, me, settings, maxBehindMs: 0, copy: null }) }
        } catch { seen = null }
      }
      return o.everyMs ?? OFF_EVERY_MS
    }
    const notHere = misplaced(settings)
    if (notHere) { gone = null; placed = false; set({ state: 'off', why: notHere }); return every }
    const target = machineById(settings, me)!
    // A watch stopped while this round ran reads nothing more (the read opens a client the stop closed).
    if (!live()) return 0
    // As the Walnut whose copy this is: a machine with no home of it has no id of its own.
    const reading = await (o.read ?? reader.readForTakeover)(settings, me, await copyWalnutId(standbyDir))
    const v = judgeTakeover({ reading, me, settings, maxBehindMs: t.maxBehindMs, copy: copyProgress(standbyDir) })
    seen = { reading, verdict: v }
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
    if (claim && !(claim.switchId.startsWith(TAKEOVER_ID_PREFIX) && ticketRecord(standbyDir, claim.switchId) === v.record.number)) { set({ state: 'started', ...base, switchId: claim.switchId, why: `switch ${claim.switchId} is making this home the leader's` }); return every }
    const began = await beginTakeover({
      me: target, settings, copyConfig: copyCfg, standbyDir, env, live,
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
      // Rounds begin `every` apart, the round's own read counted in it (a gone leader's witness costs a read its whole
      // wait, TAKEOVER_READ_WAIT_MS), and at least 250 ms after the last one ended.
      const began = Date.now()
      const ran = round().catch((err: unknown) => { log('warn', 'leader takeover: a round of the watch failed', { error: err instanceof Error ? err.message : String(err) }); return DEFAULT_EVERY_MS })
        .then((next) => {
          running = null
          // The round's verdict, for a phone where the leader is away; never awaited, never part of the judgement.
          try { if (placed) noter.leave(status, seen, takeoverOff) } catch { /* a note is never the watch's business */ }
          schedule(next > 0 ? Math.max(250, next - (Date.now() - began)) : next)
        })
      running = ran
    }, ms)
    timer.unref?.()
  }
  schedule(1)
  return {
    status: () => status,
    stop: async () => {
      stopped = true
      if (timer) clearTimeout(timer)
      reader.close()
      await running
    },
  }
}
