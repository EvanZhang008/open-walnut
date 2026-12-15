/**
 * A start a host answered while this leader holds no row of its session (host-judged-runner.ts):
 * the row is owed, and the leader asks the host for it whole until it lands. One ask at the answer
 * was all there was before (2026-12-15: a session ran to its end on a host and never showed here,
 * and a later terminate answered 404, since that one ask got no row back and nobody asked again).
 *
 *   ask    at the answer, then at ASK_AT_MS after it (1 s, 3 s, 10 s, 30 s), then every
 *          ASK_EVERY_MS until GIVE_UP_MS; each ask goes past the channel's per-session rate
 *          limit (leader-side.ts resyncNow)
 *   late   still no row at OVERDUE_MS (30 s): a warn naming the host and the session, and one
 *          Walnut Health item per host (no needsYou: Walnut's to look into, never a popup),
 *          recovered once none of that host's owed rows is still missing
 *   stop   the row is here (the host's, judged by it), or nothing is owed any more: no hand of
 *          the host names the session (a start taken back, a hand used up) or the leader deleted
 *          it; and at GIVE_UP_MS, said once
 *
 * The checks are one indexed row read each (session-db.ts sessionJudgeInStore). Timers are unref'd,
 * and a test drives its own clock (`after`).
 */
import { log } from '../../logging/index.js'
import { getDb, sessionJudgeInStore } from '../session-db.js'
import { handIdOf, hostOwns } from './handed-sessions.js'
import { leaderDroppedIn } from './leader-drops.js'
import { healthConditions, hostLabel } from '../notifications/health-items.js'

/** When, after the answer, the leader asks again. */
export const ASK_AT_MS = [1_000, 3_000, 10_000, 30_000] as const
/** Past the last of those: once a minute, until GIVE_UP_MS. */
export const ASK_EVERY_MS = 60_000
/** A row still missing this long after the answer is said and raised. */
export const OVERDUE_MS = 30_000
export const GIVE_UP_MS = 15 * 60_000

const conditions = healthConditions('host-session-rows')

export function owedRowsKey(hostKey: string): string {
  return `host-session-rows:${hostKey}`
}

export interface OwedRowDeps {
  /** Ask `host` for these rows whole now (leader-side.ts resyncNow). */
  ask(host: string, sids: string[]): void
  /** Does this leader hold the host's row of `sid`? Default: the store. */
  landed?(host: string, sid: string): boolean
  /** Is nothing owed any more (no hand names it, or the leader deleted it)? Default: the store. */
  gone?(host: string, sid: string): boolean
  /** Run `fn` in `ms` (tests: their own clock). */
  after?(ms: number, fn: () => void): { cancel(): void }
  now?(): number
}

interface Owed { host: string; sid: string; since: number; step: number; overdue: boolean; timer: { cancel(): void } | null; deps: OwedRowDeps }
const owed = new Map<string, Owed>()
/** Per host: the sessions said overdue whose rows have not landed yet. */
const overdueOf = new Map<string, Set<string>>()

const keyOf = (host: string, sid: string): string => `${host}\n${sid}`

function storeLanded(host: string, sid: string): boolean {
  const row = sessionJudgeInStore(sid)
  return !!row && row.judgedByHost && hostOwns(row.host, host)
}

function storeGone(host: string, sid: string): boolean {
  const handle = getDb()
  if (!handle) return true
  return leaderDroppedIn(handle, sid) || handIdOf(host, sid) === ''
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

/** The host answered a start with `sid`, whose row this leader does not hold: ask for it now and until it lands. */
export function watchOwedRow(host: string, sid: string, deps: OwedRowDeps): void {
  if (!host || !sid) return
  const key = keyOf(host, sid)
  if (owed.has(key)) return
  const now = deps.now ?? Date.now
  const w: Owed = { host, sid, since: now(), step: 0, overdue: false, timer: null, deps }
  owed.set(key, w)
  askNow(w)
  schedule(w)
}

function askNow(w: Owed): void {
  try { w.deps.ask(w.host, [w.sid]) } catch (err) {
    log.session.warn('host start: asking the host again for a session\'s row failed', { hostId: w.host, sessionId: w.sid, error: err instanceof Error ? err.message : String(err) })
  }
}

function schedule(w: Owed): void {
  const now = (w.deps.now ?? Date.now)()
  const at = askAt(w.step)
  if (at > GIVE_UP_MS) {
    end(w, false)
    log.session.warn('host start: the host never sent the row of a session it started; Walnut stopped asking for it', { hostId: w.host, sessionId: w.sid, waitedMs: now - w.since })
    return
  }
  const after = w.deps.after ?? defaultAfter
  w.timer = after(Math.max(0, w.since + at - now), () => check(w))
}

function check(w: Owed): void {
  w.timer = null
  if (owed.get(keyOf(w.host, w.sid)) !== w) return
  const landed = (w.deps.landed ?? storeLanded)
  const gone = (w.deps.gone ?? storeGone)
  let here = false
  let over = false
  try { here = landed(w.host, w.sid); over = !here && gone(w.host, w.sid) } catch { /* the store could not say: ask again */ }
  if (here || over) { end(w, here); return }
  const now = (w.deps.now ?? Date.now)()
  if (!w.overdue && now - w.since >= OVERDUE_MS) raiseOverdue(w, now)
  w.step++
  askNow(w)
  schedule(w)
}

function raiseOverdue(w: Owed, now: number): void {
  w.overdue = true
  let set = overdueOf.get(w.host)
  if (!set) { set = new Set(); overdueOf.set(w.host, set) }
  set.add(w.sid)
  log.session.warn('host start: the host answered a start, and its session\'s row has not reached this leader; still asking for it', { hostId: w.host, sessionId: w.sid, waitedMs: now - w.since })
  const missing = [...set]
  void conditions.raise(owedRowsKey(w.host), async () => {
    const label = await hostLabel(w.host)
    return {
      kind: 'operation-error',
      severity: 'warning',
      title: `Sessions started on ${label} do not show here`,
      body: `${label} started sessions for this Walnut, and their rows have not arrived after ${Math.round(OVERDUE_MS / 1000)} seconds, so they do not show in the list. Walnut keeps asking ${label} for them.`,
      detail: `host ${w.host}: rows missing for ${missing.length} session(s): ${missing.slice(0, 5).join(', ')}`,
      dedupKey: owedRowsKey(w.host),
      recoveryKey: owedRowsKey(w.host),
      category: 'Sessions',
      host: w.host,
    }
  }).catch(() => { /* raiseHealthItem logs its own */ })
}

function end(w: Owed, landed: boolean): void {
  w.timer?.cancel()
  w.timer = null
  owed.delete(keyOf(w.host, w.sid))
  if (!w.overdue) return
  const set = overdueOf.get(w.host)
  set?.delete(w.sid)
  if (landed) log.session.info('host start: the late row of a session reached this leader', { hostId: w.host, sessionId: w.sid })
  else log.session.info('host start: a late row is no longer owed (its start was taken back or the session deleted)', { hostId: w.host, sessionId: w.sid })
  if (set && set.size === 0) {
    overdueOf.delete(w.host)
    void conditions.recover(owedRowsKey(w.host)).catch(() => {})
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
  conditions.reset()
}
