/**
 * A start a host answered (seeded or not) whose session's row from the host has not reached this
 * leader yet (host-judged-runner.ts): the row is owed, and the leader asks the host for it whole
 * until it lands. One ask at the answer was all there was before (2026-12-15: a session ran to its
 * end on a host and never showed here, and a later terminate answered 404, since that one ask got
 * no row back and nobody asked again).
 *
 *   owed   a hand of the host still names the session (handed-sessions.ts): a host's born, resync
 *          or rows-frame row of it uses the hand up (settleHandsOf), so the hand standing is the
 *          row not having come, for a seeded start (whose leader row exists from before) as for one
 *          the host named
 *   ask    at the answer, then at ASK_AT_MS after it (1 s, 3 s, 10 s, 30 s), then every
 *          ASK_EVERY_MS, through the leader side running at that moment (leader-boot.ts), past
 *          the channel's per-session rate limit (leader-side.ts resyncNow)
 *   late   still owed at OVERDUE_MS (30 s): a warn naming the host and the session, and one
 *          Walnut Health item per host (no needsYou: Walnut's to look into, never a popup)
 *   give up checked once more at GIVE_UP_MS; still owed: a warn, and the item says Walnut stopped
 *          asking and the session is not shown. It is still checked every SLOW_CHECK_MS while its
 *          hand stands (a host back after a while replays the row); once the hand runs out (24 h),
 *          the session stays in the item as lost, said once
 *   stop   the row landed, or nothing is owed any more (no hand and no host row: a start taken
 *          back; or the leader deleted it). The item is rebuilt for the sessions still late or
 *          given up, and recovers once there are none. A host row the leader applies ends its
 *          watch at once (owedRowWritten), so the late line and the item clear when the row came,
 *          not at the next ask (2026-12-17: a row applied at 03:10:08 was said reached at 03:10:55)
 *
 * The watches live in memory: when the leader's channels start, every hand that names a session
 * and has no hand-over pending is watched again, as late, each owing host's item is rebuilt, and
 * the items of hosts that owe nothing recover (resumeOwedRowWatches); when they stop, every watch
 * ends and a resume still reading arms nothing (stopOwedRowWatches, a generation). Each check reads
 * the session's hand once, and its row only when no hand stands. Timers are unref'd, and a test
 * drives its own clock.
 */
import { log } from '../../logging/index.js'
import { getDb, readSessionRowsOffLoop, sessionJudgeInStore } from '../session-db.js'
import { handIdOf, hostOwns } from './handed-sessions.js'
import { leaderDroppedIn } from './leader-drops.js'
import { noteDroppedRecords } from './dropped-records.js'
import { healthConditions, hostLabel, recoverHealthItems } from '../notifications/health-items.js'

/** When, after the answer, the leader asks again. */
export const ASK_AT_MS = [1_000, 3_000, 10_000, 30_000] as const
/** Past the last of those: once a minute, until GIVE_UP_MS. */
export const ASK_EVERY_MS = 60_000
/** A row still missing this long after the answer is said and raised. */
export const OVERDUE_MS = 30_000
export const GIVE_UP_MS = 15 * 60_000
/** After giving up: how often the row is looked for again, while its hand stands. */
export const SLOW_CHECK_MS = 10 * 60_000

const SOURCE = 'host-session-rows'
const KEY_PREFIX = `${SOURCE}:`
const conditions = healthConditions(SOURCE)

export function owedRowsKey(hostKey: string): string {
  return `${KEY_PREFIX}${hostKey}`
}

/**
 * A session's row as the store has it: landed, owed (a hand names it), deleted by the leader, or
 * gone (no hand and no host row: a start taken back, or a hand that ran out).
 */
export type OwedState = 'landed' | 'owed' | 'deleted' | 'gone'

export interface OwedRowDeps {
  /** Ask `host` for these rows whole now. Default: the leader side running now. */
  ask?(host: string, sids: string[]): void
  /** Where `sid`'s row from `host` stands. Default: the store. */
  state?(host: string, sid: string): OwedState
  /** Run `fn` in `ms` (tests: their own clock). */
  after?(ms: number, fn: () => void): { cancel(): void }
  now?(): number
}

interface Owed {
  host: string; sid: string; since: number; step: number
  /** The next check is the one at the bound. */
  final: boolean
  overdue: boolean
  givenUp: boolean
  timer: { cancel(): void } | null
  deps: OwedRowDeps
}
const owed = new Map<string, Owed>()
/** Per host: given-up sessions whose hand ran out, never shown; kept in the item until a restart. */
const lostOf = new Map<string, Set<string>>()
/** Bumped by every stop: a resume that began before it arms nothing. */
let generation = 0

const keyOf = (host: string, sid: string): string => `${host}\n${sid}`

/** One read of the hand, and of the row when no hand stands. */
export function storeState(host: string, sid: string): OwedState {
  const handle = getDb()
  if (!handle) return 'gone'
  if (leaderDroppedIn(handle, sid)) return 'deleted'
  if (handIdOf(host, sid) !== '') return 'owed'
  const row = sessionJudgeInStore(sid, handle)
  return row && row.judgedByHost && hostOwns(row.host, host) ? 'landed' : 'gone'
}

let leaderBoot: typeof import('./leader-boot.js') | null = null

/** An ask through the leader side running now: a watch holds no start's objects for its 15 minutes. */
function askThroughLeader(host: string, sids: string[]): void {
  const side = leaderBoot?.activeLeaderSide()
  if (side) side.resyncNow(host, sids)
  else noteDroppedRecords({ where: 'leader-resync', reason: 'no_leader_side', hostId: host, sids, level: 'warn' })
}

function defaultAfter(ms: number, fn: () => void): { cancel(): void } {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return { cancel: () => clearTimeout(t) }
}

/** The delay from the answer to ask number `step` (0 is the ask at the answer). */
function askAt(step: number): number {
  if (step < ASK_AT_MS.length) return ASK_AT_MS[step]
  return ASK_AT_MS[ASK_AT_MS.length - 1] + (step - ASK_AT_MS.length + 1) * ASK_EVERY_MS
}

const stateOf = (w: { host: string; sid: string; deps: OwedRowDeps }): OwedState => {
  try { return (w.deps.state ?? storeState)(w.host, w.sid) } catch { return 'owed' }
}

/** The host answered a start with `sid`: watched until its row lands (host-judged-runner.ts). */
export async function watchAnsweredStart(host: string, sid: string): Promise<void> {
  leaderBoot ??= await import('./leader-boot.js')
  watchOwedRow(host, sid, {})
}

/**
 * Watch `sid`'s row from `host`: nothing when it is not owed, else ask now and until it lands.
 * `overdue`: already late (a watch armed again after a restart, whose item may stand). `owed`: the
 * caller read it owed already (the resume's one read off the loop), so the store is not read again here.
 */
export function watchOwedRow(host: string, sid: string, deps: OwedRowDeps, o: { overdue?: boolean; owed?: boolean } = {}): void {
  if (!host || !sid) return
  const key = keyOf(host, sid)
  if (owed.has(key)) return
  if (o.owed !== true && stateOf({ host, sid, deps }) !== 'owed') return
  const now = deps.now ?? Date.now
  const w: Owed = { host, sid, since: now(), step: 0, final: false, overdue: o.overdue === true, givenUp: false, timer: null, deps }
  owed.set(key, w)
  askNow(w)
  schedule(w)
}

function askNow(w: Owed): void {
  try { (w.deps.ask ?? askThroughLeader)(w.host, [w.sid]) } catch (err) {
    log.session.warn('host start: asking the host again for a session\'s row failed', { hostId: w.host, sessionId: w.sid, error: err instanceof Error ? err.message : String(err) })
  }
}

function arm(w: Owed, ms: number): void {
  w.timer = (w.deps.after ?? defaultAfter)(Math.max(0, ms), () => check(w))
}

function schedule(w: Owed): void {
  const now = (w.deps.now ?? Date.now)()
  const next = askAt(w.step)
  // Past the bound: one last check at it, then Walnut gives up.
  w.final = next >= GIVE_UP_MS
  arm(w, w.since + Math.min(next, GIVE_UP_MS) - now)
}

function check(w: Owed): void {
  w.timer = null
  if (owed.get(keyOf(w.host, w.sid)) !== w) return
  const state = stateOf(w)
  if (state !== 'owed') { end(w, state); return }
  const now = (w.deps.now ?? Date.now)()
  if (w.givenUp) { arm(w, SLOW_CHECK_MS); return }
  if (!w.overdue && now - w.since >= OVERDUE_MS) {
    w.overdue = true
    log.session.warn('host start: the host answered a start, and its session\'s row has not reached this leader; still asking for it', { hostId: w.host, sessionId: w.sid, waitedMs: now - w.since })
    raise(w.host)
  }
  if (w.final) {
    w.givenUp = true
    log.session.warn('host start: Walnut stopped asking the host for the row of a session it started; the session is not shown here', { hostId: w.host, sessionId: w.sid, waitedMs: now - w.since })
    raise(w.host)
    arm(w, SLOW_CHECK_MS)
    return
  }
  w.step++
  askNow(w)
  schedule(w)
}

/**
 * The leader applied a host's row of `sid` (leader-boot.ts, after the batch's commit): a watch of it
 * ends now when its state is no longer owed (each watch judged by its own host), never asking again.
 * Nothing is read when no watch names it.
 */
export function owedRowWritten(sid: string): void {
  for (const w of [...owed.values()]) {
    if (w.sid !== sid || owed.get(keyOf(w.host, w.sid)) !== w) continue
    const state = stateOf(w)
    if (state !== 'owed') end(w, state)
  }
}

/** The host's sessions said late, and those given up, now. */
function lateOf(host: string): { late: string[]; stopped: string[] } {
  const late: string[] = []
  const stopped: string[] = []
  for (const w of owed.values()) {
    if (w.host !== host || !w.overdue) continue
    if (w.givenUp) stopped.push(w.sid)
    else late.push(w.sid)
  }
  stopped.push(...(lostOf.get(host) ?? []))
  return { late, stopped }
}

/** The host's one item, as its late and given-up sessions stand now. */
function raise(host: string): void {
  const { late, stopped } = lateOf(host)
  const all = [...late, ...stopped]
  void conditions.raise(owedRowsKey(host), async () => {
    const label = await hostLabel(host)
    const body = stopped.length > 0
      ? `${label} started sessions for this Walnut whose rows never arrived, so they are not shown in the list. Walnut stopped asking ${label} for them after ${Math.round(GIVE_UP_MS / 60_000)} minutes and shows them if they arrive.`
      : `${label} started sessions for this Walnut, and their rows have not arrived after ${Math.round(OVERDUE_MS / 1000)} seconds, so they do not show in the list. Walnut keeps asking ${label} for them.`
    return {
      kind: 'operation-error',
      severity: 'warning',
      title: `Sessions started on ${label} do not show here`,
      body,
      detail: `host ${host}: rows missing for ${all.length} session(s) (${stopped.length} no longer asked for): ${all.slice(0, 5).join(', ')}`,
      dedupKey: owedRowsKey(host),
      recoveryKey: owedRowsKey(host),
      category: 'Sessions',
      host,
    }
  }).catch(() => { /* raiseHealthItem logs its own */ })
}

function end(w: Owed, state: OwedState): void {
  w.timer?.cancel()
  w.timer = null
  owed.delete(keyOf(w.host, w.sid))
  if (!w.overdue) return
  if (state === 'landed') log.session.info('host start: the late row of a session reached this leader', { hostId: w.host, sessionId: w.sid, givenUp: w.givenUp })
  else if (state === 'deleted') log.session.info('host start: a late row is no longer owed (the session was deleted)', { hostId: w.host, sessionId: w.sid })
  else if (w.givenUp) {
    // Its hand ran out: nothing can bring the row any more, and the item keeps saying so.
    let lost = lostOf.get(w.host)
    if (!lost) { lost = new Set(); lostOf.set(w.host, lost) }
    lost.add(w.sid)
    log.session.warn('host start: the hand of a session Walnut gave up on ran out; its row never came and the session is not shown here', { hostId: w.host, sessionId: w.sid })
  } else log.session.info('host start: a late row is no longer owed (its start was taken back)', { hostId: w.host, sessionId: w.sid })
  const { late, stopped } = lateOf(w.host)
  if (late.length + stopped.length === 0) void conditions.recover(owedRowsKey(w.host)).catch(() => {})
  else raise(w.host)
}

/**
 * The sessions hands name that are owed now: no hand-over of them pending (that start's own path
 * watches it) and not deleted by the leader. One read, off the loop thread: it runs in a leader's
 * start, its store's file cold, beside the start's other reads (tests/core/session-store-boot-budget.test.ts).
 */
const OWED_HANDS_SQL = `SELECT h.host_id AS host, h.sid AS sid FROM session_host_hands h
  WHERE h.until > ? AND h.sid IS NOT NULL AND h.sid <> ''
    AND NOT EXISTS (SELECT 1 FROM session_host_handovers m WHERE m.claude_session_id = h.sid)
    AND NOT EXISTS (SELECT 1 FROM session_leader_drops d WHERE d.claude_session_id = h.sid)
  ORDER BY h.at`

/**
 * The leader's channels start (leader-boot.ts, once its side is active). The watches of a process
 * before this one are gone with it, so every hand that names a session, with no hand-over of it
 * pending (that start's own path watches it), is watched again, as late, and each host that still
 * owes rows has its item rebuilt with them; the open items of hosts that owe nothing recover.
 * Everything is read first; a stop meanwhile (a demotion) leaves it all undone.
 */
export async function resumeOwedRowWatches(): Promise<void> {
  const gen = generation
  try {
    leaderBoot ??= await import('./leader-boot.js')
    // One read of the store, off the loop thread: no sync read of it on the start's loop.
    const hands = await readSessionRowsOffLoop(OWED_HANDS_SQL, [Date.now()])
    const { listNotifications } = await import('../notifications/store.js')
    const { feed } = await listNotifications()
    if (gen !== generation) return
    for (const h of hands) watchOwedRow(String(h.host), String(h.sid), {}, { overdue: true, owed: true })
    const owing = new Set([...owed.values()].filter((w) => w.overdue).map((w) => w.host))
    for (const host of owing) raise(host)
    const keys = [...new Set(feed
      .filter((n) => !n.resolved && typeof n.recoveryKey === 'string' && n.recoveryKey.startsWith(KEY_PREFIX))
      .map((n) => n.recoveryKey as string)
      .filter((k) => !owing.has(k.slice(KEY_PREFIX.length))))]
    if (keys.length === 0) return
    if (await recoverHealthItems(keys, SOURCE)) log.session.info('host start: Walnut Health items of rows no host owes any more were recovered', { keys })
  } catch (err) {
    log.session.warn('host start: the watches of owed rows were not resumed', { error: err instanceof Error ? err.message : String(err) })
  }
}

/** The leader's channels stop (a demotion, a stop): every watch ends, and a resume still reading arms nothing. */
export function stopOwedRowWatches(): void {
  generation++
  for (const w of owed.values()) w.timer?.cancel()
  owed.clear()
  lostOf.clear()
}

/** The sessions whose rows are watched now (tests, a probe). */
export function owedRowsNow(): Array<{ host: string; sid: string; overdue: boolean; givenUp: boolean }> {
  return [...owed.values()].map((w) => ({ host: w.host, sid: w.sid, overdue: w.overdue, givenUp: w.givenUp }))
}

/** Tests only. */
export function _resetOwedRowsForTesting(): void {
  stopOwedRowWatches()
  conditions.reset()
}
