/**
 * Stopping the standby copy from Settings > Remote Hosts (docs/reference/leader-switch-hosts.md, "Stopping the standby
 * copy"), in this order: the automatic takeover off first (leader_switch.takeover.enabled false), then a read back of
 * the standby's watch at the witnesses (its newest note, watch-note.ts) that shows no takeover will start, none runs and
 * none waits, and only then the copies stop (config.yaml `standby` removed: the runner stops at once,
 * standby/runner.ts reconcile). A read back that cannot show it stops nothing: the person reads why and reads back
 * again. The copy on the host stays until someone deletes it, and the witnesses stay as they are.
 *
 * Why this order: the standby's watch judges a takeover from the config in its copy. Copies stopped while that config
 * still had the takeover on would leave a watch that could take over later, with no newer copy to tell it otherwise.
 *
 * The removal of the standby host (its row, turning it or its Walnut off) waits for this (routes/switch-host-guard.ts,
 * 409 standby_host): while `standby.host` names it, it holds the copy.
 *
 * The takeover alone is turned off the same way (`turnTakeoverOff`, Settings > Remote Hosts > More settings): off,
 * then the same read back, and the copies run on. Each read back, from either, is kept as the takeover's last one
 * (`lastTakeoverOff`): the page says "Still active" until one shows the standby will not start a takeover. The moment it
 * went off and that last read back are kept beside the home too (`local/leader-switch/takeover-off.json`, this machine's
 * own), so a restart neither forgets an unconfirmed turn-off nor takes an older `off` note for its read back; once the
 * config reads the takeover on again (by hand), both are dropped.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { TakeoverWatchState } from './takeover-watch.js'
import type { SwitchNote } from './witness-wire.js'

/** How old the watch's newest note may be (watch-view.ts WATCH_NOTE_STALE_MS), and how far ahead of this clock. */
export interface ReadBackBounds { staleMs: number; aheadMs: number }

export type ReadBack =
  | { ok: true; at: string }
  | { ok: false; code: 'unknown-machine' | 'unreached' | 'no-note' | 'stale' | 'ahead' | 'not-yet' | 'active'; why: string; at?: string; step?: string }

/** A watch's state as the end of "its last check ...". */
const ACTIVE: Record<Exclude<TakeoverWatchState, 'off'>, string> = {
  watching: 'still watches to take over',
  gone: 'found the leader gone and may take over',
  'waiting-for-person': 'waits for you to confirm a takeover',
  started: 'was taking over',
  'given-up': 'had given up a takeover, and may try again',
}

/**
 * What the standby's newest watch note shows (`machine`: the standby's machine id, `name`: its host as the page names
 * it; `since`: when this server turned the takeover off for the stop, so the note must come after it). Only `off`
 * passes: the watch reads its copy's config with the takeover off, or does not run there.
 */
export function readBackVerdict(o: { machine: string | null; name: string; notes: Map<string, SwitchNote> | null; now: number; since: number | null; bounds: ReadBackBounds }): ReadBack {
  if (!o.machine) return { ok: false, code: 'unknown-machine', why: `${o.name} is not one of the leader switch's machines, so its watch cannot be read back` }
  if (!o.notes) return { ok: false, code: 'unreached', why: `no witness answered the read back of ${o.name}'s watch` }
  const n = o.notes.get(o.machine)
  if (!n) return { ok: false, code: 'no-note', why: `none of the witnesses that answered has a check from ${o.name}'s watch (it may not be running there)` }
  const at = Date.parse(n.at)
  if (!Number.isFinite(at)) return { ok: false, code: 'no-note', why: `${o.name}'s last check has no readable time` }
  if (at > o.now + o.bounds.aheadMs) return { ok: false, code: 'ahead', at: n.at, why: `${o.name}'s last check is dated ahead of this clock` }
  if (o.now - at > o.bounds.staleMs) return { ok: false, code: 'stale', at: n.at, why: `${o.name}'s last check is too old to show what its watch does now` }
  if (o.since !== null && at <= o.since) return { ok: false, code: 'not-yet', at: n.at, why: `${o.name}'s watch has not checked since the takeover was turned off; it does once the next copy lands` }
  if (n.step !== 'off') return { ok: false, code: 'active', at: n.at, step: n.step, why: `at its last check, ${o.name}'s watch ${ACTIVE[n.step as Exclude<TakeoverWatchState, 'off'>] ?? `was ${n.step}`}` }
  return { ok: true, at: n.at }
}

export interface StandbyStopDeps {
  now(): number
  /** A switch running from this home, in words (readiness-deps.ts switchUnderWayAt), else null: it needs the copy. */
  switchUnderWay(): string | null
  /** The standby copy as config.yaml sets it: its host row (null: a folder on this machine) and that host's machine. */
  standby(): { host: string | null; machine: string | null } | null
  /** The page's name of a host row. */
  name(host: string | null): string
  takeoverOn(): boolean
  turnTakeoverOff(): Promise<void>
  /** The newest watch note of each machine at the witnesses this machine reaches with no link; null when none answered. */
  readWatch(): Promise<Map<string, SwitchNote> | null>
  bounds: ReadBackBounds
  /** Remove config.yaml `standby`: the copies stop. */
  removeStandby(): Promise<void>
  /** Where the turn-off's moment and last read back are kept (absent: memory only, as in a unit test). */
  record?: OffStore
}

/** The takeover's turn-off kept beside the home: when this server turned it off, and the last read back since. */
export interface OffRecord { v: 1; offAt: number | null; last: TakeoverOffResult | null }
export interface OffStore { read(): Promise<OffRecord | null>; write(r: OffRecord): Promise<void> }

export type StandbyStopResult =
  | { stopped: true; host: string | null; at: number; readBack: string | null }
  | { stopped: false; host: string | null; at: number; code: Exclude<ReadBack, { ok: true }>['code']; why: string; step?: string; takeoverTurnedOff: boolean }

export type TakeoverOffResult =
  | { confirmed: true; host: string | null; at: number; readBack: string | null; turnedOff: boolean }
  | { confirmed: false; host: string | null; at: number; code: Exclude<ReadBack, { ok: true }>['code']; why: string; step?: string; turnedOff: boolean }

export class StandbyStopRefused extends Error {
  constructor(public readonly code: 'no_standby' | 'stop_running' | 'switch_under_way' | 'standby_moved' | 'takeover_on', message: string, public readonly status = 409) { super(message) }
}

/** When this server turned the takeover off (kept in the record): a read back takes only an `off` note newer than it. */
let takeoverOffAt: number | null = null
let running = false
/** The last stop asked in this process, for the page (GET /api/leader-hosts `standbyStop`); in memory only. */
let lastStop: StandbyStopResult | null = null
/** The takeover's last read back after this server turned it off (a stop's or a turn-off's), for the page. */
let lastOff: TakeoverOffResult | null = null
/** The record was read into the two above (once per process). */
let loaded = false
/** When either last changed (this process's clock): a page's read of the config from before it says nothing of it. */
let changedAt = 0

async function loadOnce(store: OffStore | undefined): Promise<void> {
  if (loaded || !store) return
  const r = await store.read().catch(() => null)
  // A step of this process since the start wins over the file (it is written after each one).
  if (!loaded && r) { takeoverOffAt ??= r.offAt; lastOff ??= r.last }
  loaded = true
}

async function save(store: OffStore | undefined): Promise<void> {
  changedAt = Date.now()
  await store?.write({ v: 1, offAt: takeoverOffAt, last: lastOff }).catch(() => {})
}

export function lastStandbyStop(): StandbyStopResult | null {
  return lastStop
}

/**
 * GET /api/leader-hosts `takeoverOff`: whether the standby confirmed the takeover off, as last read back here.
 * `takeoverOn`: the config's now; on again (by hand), what an earlier turn-off read back says nothing any more.
 * `readAt`: when the caller read that config; one read before the last turn-off ended (a page's read that overlapped
 * the press) clears nothing.
 */
export async function lastTakeoverOff(o: { record?: OffStore; takeoverOn?: boolean; readAt?: number } = {}): Promise<TakeoverOffResult | null> {
  await loadOnce(o.record)
  if (o.takeoverOn && !running && (o.readAt === undefined || o.readAt > changedAt) && (lastOff || takeoverOffAt !== null)) {
    lastOff = null
    takeoverOffAt = null
    await save(o.record)
  }
  return lastOff
}

/** Tests: forget the takeover-off moment, the last stop and the last turn-off. */
export function resetStandbyStopForTests(): void {
  takeoverOffAt = null
  running = false
  lastStop = null
  lastOff = null
  loaded = false
  changedAt = 0
}

const RUNNING = 'A stop of the standby copy or of its automatic takeover is running now: wait for it to end.'

/**
 * The takeover off in config.yaml when on; whether this call turned it off. The moment is kept before the write and
 * saved after it: a write that lands and then fails to say so still has only newer notes confirm it.
 */
async function offNow(d: StandbyStopDeps): Promise<boolean> {
  if (!d.takeoverOn()) return false
  takeoverOffAt = d.now()
  changedAt = Date.now()
  try {
    await d.turnTakeoverOff()
  } finally {
    await save(d.record)
  }
  return true
}

/** The standby's watch read back since the takeover went off (`s.host` a host: a folder here has no watch elsewhere). */
async function readBackNow(d: StandbyStopDeps, s: { host: string; machine: string | null }): Promise<ReadBack> {
  // A read that throws is one no witness answered.
  const notes = await d.readWatch().catch(() => null)
  return readBackVerdict({ machine: s.machine, name: d.name(s.host), notes, now: d.now(), since: takeoverOffAt, bounds: d.bounds })
}

/**
 * The automatic takeover off, then the read back of the standby's watch; the copies run on. With no standby copy, or one
 * in a folder on this machine, no other machine can take over from it: confirmed at once. `expect` as the stop's.
 * `o.check` (the page's Check again): read back only, never a write; a takeover on again (by hand) is refused as it is.
 */
export async function turnTakeoverOff(d: StandbyStopDeps, expect?: { host: string | null }, o: { check?: boolean } = {}): Promise<TakeoverOffResult> {
  if (running) throw new StandbyStopRefused('stop_running', RUNNING)
  const s = d.standby()
  if (s && expect && expect.host !== s.host) throw new StandbyStopRefused('standby_moved', `The standby copy is kept on ${d.name(s.host)} now, not ${d.name(expect.host)}: nothing was done. Read the page again.`)
  const onAgain = () => new StandbyStopRefused('takeover_on', 'The automatic takeover is on again in config.yaml: nothing was changed. Read the page again.')
  if (o.check && d.takeoverOn()) throw onAgain()
  running = true
  try {
    await loadOnce(d.record)
    // Check again never reaches the writer: a takeover turned on by hand meanwhile is refused as it is.
    if (o.check && d.takeoverOn()) throw onAgain()
    const turnedOff = o.check ? false : await offNow(d)
    if (!s || s.host === null) lastOff = { confirmed: true, host: s?.host ?? null, at: d.now(), readBack: null, turnedOff }
    else {
      const v = await readBackNow(d, { host: s.host, machine: s.machine })
      lastOff = v.ok
        ? { confirmed: true, host: s.host, at: d.now(), readBack: v.at, turnedOff }
        : { confirmed: false, host: s.host, at: d.now(), code: v.code, why: v.why, ...(v.step ? { step: v.step } : {}), turnedOff }
    }
    await save(d.record)
    return lastOff
  } finally {
    running = false
  }
}

/**
 * The stop, one at a time: the takeover off (when on), the read back, then the copies stop only if it showed no
 * takeover. A refused read back leaves the copies running and the takeover off; pressing again reads back again.
 * `expect`: the host the person confirmed the stop for (null: a folder on this machine); when the copy is kept
 * elsewhere now (another window moved it), nothing is done.
 */
export async function stopStandbyCopy(d: StandbyStopDeps, expect?: { host: string | null }): Promise<StandbyStopResult> {
  const r = await stopOnce(d, expect)
  lastStop = r
  return r
}

async function stopOnce(d: StandbyStopDeps, expect?: { host: string | null }): Promise<StandbyStopResult> {
  if (running) throw new StandbyStopRefused('stop_running', RUNNING)
  const s = d.standby()
  if (!s) throw new StandbyStopRefused('no_standby', 'No standby copy is set up here.')
  if (expect && expect.host !== s.host) throw new StandbyStopRefused('standby_moved', `The standby copy is kept on ${d.name(s.host)} now, not ${d.name(expect.host)}: nothing was done. Read the page again.`)
  const sw = d.switchUnderWay()
  if (sw) throw new StandbyStopRefused('switch_under_way', `A switch needs the standby copy now: ${sw}.`)
  running = true
  try {
    await loadOnce(d.record)
    const turnedOff = await offNow(d)
    // Only a machine's folder has no watch elsewhere to read: a copy kept on this machine is stopped at once.
    if (s.host === null) {
      await d.removeStandby()
      takeoverOffAt = null
      lastOff = null
      await save(d.record)
      return { stopped: true, host: null, at: d.now(), readBack: null }
    }
    const v = await readBackNow(d, { host: s.host, machine: s.machine })
    if (!v.ok) {
      const off = turnedOff || takeoverOffAt !== null
      // The takeover's own state reads this read back too: off here, not confirmed there.
      if (off) {
        lastOff = { confirmed: false, host: s.host, at: d.now(), code: v.code, why: v.why, ...(v.step ? { step: v.step } : {}), turnedOff }
        await save(d.record)
      }
      return { stopped: false, host: s.host, at: d.now(), code: v.code, why: v.why, ...(v.step ? { step: v.step } : {}), takeoverTurnedOff: off }
    }
    await d.removeStandby()
    takeoverOffAt = null
    // No copy: no takeover to wait on.
    lastOff = null
    await save(d.record)
    return { stopped: true, host: s.host, at: d.now(), readBack: v.at }
  } finally {
    running = false
  }
}

/** How long the read back of the watch's notes may take in all. */
const READ_BACK_DEADLINE_MS = 12_000

/** The stop as this server runs it: its config.yaml, its witnesses (ways a and b), its standby runner. */
export async function productionStandbyStopDeps(home: string, env: NodeJS.ProcessEnv): Promise<StandbyStopDeps> {
  const [{ readHomeSwitchConfig, readHomeConfigRaw }, { machineOfHost }, notes, { WATCH_NOTE_ID }, view, { modifyConfigDoc }, { toldWindows }, { withDeadline }] = await Promise.all([
    import('./settings.js'), import('../../hosts/own-host-row.js'), import('./switch-notes.js'), import('./witness-wire.js'), import('./watch-view.js'),
    import('../../config-store.js'), import('./setup-facts.js'), import('../../../lib/with-deadline.js'),
  ])
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const { switchUnderWayAt } = await import('./readiness-deps.js')
  return {
    now: Date.now,
    switchUnderWay: () => switchUnderWayAt(home),
    standby: () => {
      const c = readHomeSwitchConfig(home)
      if (!c.standbyDir) return null
      const host = c.standbyHost ?? null
      return { host, machine: host ? machineOfHost(c.settings, host) ?? null : null }
    },
    name: (host) => host ?? 'this machine',
    takeoverOn: () => {
      const ls = readHomeConfigRaw(home).leader_switch
      return obj(ls) && obj(ls.takeover) && ls.takeover.enabled === true
    },
    turnTakeoverOff: async () => {
      const wrote = await modifyConfigDoc((doc) => {
        const ls = doc.leader_switch
        if (!obj(ls) || !obj(ls.takeover) || ls.takeover.enabled !== true) return { write: false, result: false }
        ls.takeover.enabled = false
        return { write: true, result: true }
      })
      // Telling the open windows is not the write: its failure fails nothing.
      if (wrote) await toldWindows().catch(() => {})
    },
    readWatch: async () => {
      const access = await notes.notesAccessOf(home, env)
      if (!access) return null
      return withDeadline(notes.readSwitchNotes(access, WATCH_NOTE_ID), READ_BACK_DEADLINE_MS, () => null)
    },
    bounds: { staleMs: view.WATCH_NOTE_STALE_MS, aheadMs: view.WATCH_NOTE_AHEAD_MS },
    removeStandby: async () => {
      const wrote = await modifyConfigDoc((doc) => {
        if (doc.standby == null) return { write: false, result: false }
        delete doc.standby
        return { write: true, result: true }
      })
      if (wrote) await toldWindows().catch(() => {})
      await (await import('../../standby/runner.js')).standbyRunner()?.reconcile().catch(() => {})
    },
    record: takeoverOffStore(home),
  }
}

/** The turn-off's record beside `home`: this machine's own (`local/leader-switch/`, never in a copy). */
export function takeoverOffStore(home: string): OffStore {
  const file = path.join(home, 'local', 'leader-switch', 'takeover-off.json')
  return {
    read: async () => {
      const r = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<OffRecord> | null
      return r && r.v === 1 ? { v: 1, offAt: typeof r.offAt === 'number' ? r.offAt : null, last: r.last && typeof r.last === 'object' ? r.last : null } : null
    },
    write: async (r) => {
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await (await import('../../../utils/fs.js')).writeJsonFile(file, r)
    },
  }
}
