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
 *   stop   the row landed, or nothing is owed any more (no hand and no host row: a start taken
 *          back; or the leader deleted it): the item recovers once none of the host's sessions is
 *          late or given up
 *   give up checked once more at GIVE_UP_MS; still owed: a warn, and the item stays, saying Walnut
 *          stopped asking and the session is not shown
 *
 * The watches live in memory, so an item no watch can clear any more is recovered when the leader's
 * channels start (recoverOwedRowItemsAtBoot). The checks are a few indexed row reads each. Timers
 * are unref'd, and a test drives its own clock (`after`).
 */
import { log } from '../../logging/index.js'
import { getDb, sessionJudgeInStore } from '../session-db.js'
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

const SOURCE = 'host-session-rows'
const KEY_PREFIX = `${SOURCE}:`
const conditions = healthConditions(SOURCE)

export function owedRowsKey(hostKey: string): string {
  return `${KEY_PREFIX}${hostKey}`
}

export interface OwedRowDeps {
  /** Ask `host` for these rows whole now. Default: the leader side running now. */
  ask?(host: string, sids: string[]): void
  /** Has the host's row of `sid` landed (nothing owed for it)? Default: the store. */
  landed?(host: string, sid: string): boolean
  /** Is nothing owed any more (no hand and no host row, or the leader deleted it)? Default: the store. */
  gone?(host: string, sid: string): boolean
  /** Run `fn` in `ms` (tests: their own clock). */
  after?(ms: number, fn: () => void): { cancel(): void }
  now?(): number
}

interface Owed { host: string; sid: string; since: number; step: number; final: boolean; overdue: boolean; timer: { cancel(): void } | null; deps: OwedRowDeps }
const owed = new Map<string, Owed>()
/** Per host: the sessions said late whose rows have not landed yet. */
const overdueOf = new Map<string, Set<string>>()
/** Per host: the sessions Walnut stopped asking for (until a restart: recoverOwedRowItemsAtBoot). */
const givenUpOf = new Map<string, Set<string>>()

const keyOf = (host: string, sid: string): string => `${host}\n${sid}`
const setOf = (m: Map<string, Set<string>>, host: string): Set<string> => {
  let s = m.get(host)
  if (!s) { s = new Set(); m.set(host, s) }
  return s
}

function hostRowHere(host: string, sid: string): boolean {
  const row = sessionJudgeInStore(sid)
  return !!row && row.judgedByHost && hostOwns(row.host, host)
}

function storeLanded(host: string, sid: string): boolean {
  return hostRowHere(host, sid) && handIdOf(host, sid) === ''
}

function storeGone(host: string, sid: string): boolean {
  const handle = getDb()
  if (!handle) return true
  return leaderDroppedIn(handle, sid) || (handIdOf(host, sid) === '' && !hostRowHere(host, sid))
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

/** The host answered a start with `sid`: watched until its row lands (host-judged-runner.ts). */
export async function watchAnsweredStart(host: string, sid: string): Promise<void> {
  leaderBoot ??= await import('./leader-boot.js')
  watchOwedRow(host, sid, {})
}

/** Watch `sid`'s row from `host`: nothing when it landed already, else ask now and until it lands. */
export function watchOwedRow(host: string, sid: string, deps: OwedRowDeps): void {
  if (!host || !sid) return
  const key = keyOf(host, sid)
  if (owed.has(key)) return
  try { if ((deps.landed ?? storeLanded)(host, sid)) return } catch { /* the store could not say: watched */ }
  const now = deps.now ?? Date.now
  const w: Owed = { host, sid, since: now(), step: 0, final: false, overdue: false, timer: null, deps }
  owed.set(key, w)
  askNow(w)
  schedule(w)
}

function askNow(w: Owed): void {
  try { (w.deps.ask ?? askThroughLeader)(w.host, [w.sid]) } catch (err) {
    log.session.warn('host start: asking the host again for a session\'s row failed', { hostId: w.host, sessionId: w.sid, error: err instanceof Error ? err.message : String(err) })
  }
}

function schedule(w: Owed): void {
  const now = (w.deps.now ?? Date.now)()
  const next = askAt(w.step)
  // Past the bound: one last check at it, then Walnut gives up.
  w.final = next >= GIVE_UP_MS
  const at = Math.min(next, GIVE_UP_MS)
  w.timer = (w.deps.after ?? defaultAfter)(Math.max(0, w.since + at - now), () => check(w))
}

function check(w: Owed): void {
  w.timer = null
  if (owed.get(keyOf(w.host, w.sid)) !== w) return
  let here = false
  let over = false
  try { here = (w.deps.landed ?? storeLanded)(w.host, w.sid); over = !here && (w.deps.gone ?? storeGone)(w.host, w.sid) } catch { /* the store could not say: ask again */ }
  if (here || over) { end(w, here ? 'landed' : 'gone'); return }
  const now = (w.deps.now ?? Date.now)()
  if (!w.overdue && now - w.since >= OVERDUE_MS) {
    w.overdue = true
    setOf(overdueOf, w.host).add(w.sid)
    log.session.warn('host start: the host answered a start, and its session\'s row has not reached this leader; still asking for it', { hostId: w.host, sessionId: w.sid, waitedMs: now - w.since })
    raise(w.host)
  }
  if (w.final) { giveUp(w, now); return }
  w.step++
  askNow(w)
  schedule(w)
}

function giveUp(w: Owed, now: number): void {
  owed.delete(keyOf(w.host, w.sid))
  overdueOf.get(w.host)?.delete(w.sid)
  setOf(givenUpOf, w.host).add(w.sid)
  log.session.warn('host start: Walnut stopped asking the host for the row of a session it started; the session is not shown here', { hostId: w.host, sessionId: w.sid, waitedMs: now - w.since })
  raise(w.host)
}

/** The host's one item, as its late and given-up sessions stand now. */
function raise(host: string): void {
  const late = [...(overdueOf.get(host) ?? [])]
  const stopped = [...(givenUpOf.get(host) ?? [])]
  const all = [...late, ...stopped]
  void conditions.raise(owedRowsKey(host), async () => {
    const label = await hostLabel(host)
    const body = stopped.length > 0
      ? `${label} started sessions for this Walnut whose rows never arrived, so they are not shown in the list. Walnut stopped asking ${label} for them after ${Math.round(GIVE_UP_MS / 60_000)} minutes.`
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

function end(w: Owed, outcome: 'landed' | 'gone'): void {
  w.timer?.cancel()
  w.timer = null
  owed.delete(keyOf(w.host, w.sid))
  if (!w.overdue) return
  const set = overdueOf.get(w.host)
  set?.delete(w.sid)
  if (outcome === 'landed') log.session.info('host start: the late row of a session reached this leader', { hostId: w.host, sessionId: w.sid })
  else log.session.info('host start: a late row is no longer owed (its start was taken back or the session deleted)', { hostId: w.host, sessionId: w.sid })
  if (set && set.size === 0) overdueOf.delete(w.host)
  if (!overdueOf.has(w.host) && !(givenUpOf.get(w.host)?.size)) void conditions.recover(owedRowsKey(w.host)).catch(() => {})
}

/**
 * The leader's channels start: an item of this kind a process before this one raised has no watch
 * left to clear it (watches live in memory), so each open one recovers now, but for a host a watch
 * of this process already said late. A row still missing is raised again by the next start's watch.
 */
export async function recoverOwedRowItemsAtBoot(): Promise<void> {
  try {
    const { listNotifications } = await import('../notifications/store.js')
    const { feed } = await listNotifications()
    const keys = [...new Set(feed
      .filter((n) => !n.resolved && typeof n.recoveryKey === 'string' && n.recoveryKey.startsWith(KEY_PREFIX))
      .map((n) => n.recoveryKey as string)
      .filter((k) => { const host = k.slice(KEY_PREFIX.length); return !overdueOf.has(host) && !givenUpOf.has(host) }))]
    if (keys.length === 0) return
    if (await recoverHealthItems(keys, SOURCE)) log.session.info('host start: Walnut Health items of rows an earlier run was still asking for were recovered', { keys })
  } catch (err) {
    log.session.warn('host start: Walnut Health items of rows an earlier run was asking for were not recovered', { error: err instanceof Error ? err.message : String(err) })
  }
}

/** The sessions whose rows are owed now (tests, a probe). */
export function owedRowsNow(): Array<{ host: string; sid: string; overdue: boolean }> {
  return [...owed.values()].map((w) => ({ host: w.host, sid: w.sid, overdue: w.overdue }))
}

/** Tests only. */
export function _resetOwedRowsForTesting(): void {
  for (const w of owed.values()) w.timer?.cancel()
  owed.clear()
  overdueOf.clear()
  givenUpOf.clear()
  conditions.reset()
}
