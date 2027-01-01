/**
 * Watches: what a task that shipped a change asks real use to show, and until when. A watch
 * names its targets (`op:task_get`, `route:GET /api/tasks/:id`, `page:home`) and checks
 * a machine can judge; at its check time each target is judged on the hours since it was set:
 *  - Passed: every op or route target had enough use and met every check;
 *  - Failed: a check failed (it names which);
 *  - Too little use: a target had fewer uses than `min_uses` (checked again once, as long again);
 *  - Unknown: the server was not recording for part of the time.
 * While it is armed, an alarm on one of its targets goes to its task (route.ts).
 */
import { randomUUID } from 'node:crypto'
import { callerSide, emptyAgg, heldMax, mergeAgg, msPercentile, ownFaults, sessionCalls, type Agg, type UsageKind } from './agg.js'
import { readAlive, readHours, readSlept, usageDb } from './store.js'
import { ASLEEP_CODE, pageKindIsPagesOwn, pageRequestOf } from './normalize.js'
import { RECORDED_NON_OPS } from './counters.js'
import { sleptBetween } from '../../lib/sleep-ledger.js'
import { PAGE_ALIASES, pageOfPart, targetOfVisitKey, visitKeyOfTarget } from '../page-places.js'
import { isCountedPlace, placeUseOf } from './page-uses.js'
import { routeTargetCovers, toolsCallingRoute } from './route-target.js'
import { answerCapOf } from './answer-cap.js'
import { NONE_REPORTED, TakenOut, countedRows, reportedRows, rowKey, withoutReported, type CountedRow, type ReadRow, type ReportedRows } from './reported.js'

const HOUR_MS = 3_600_000
export const MIN_CHECK_AFTER_MS = HOUR_MS
export const MAX_CHECK_AFTER_MS = 14 * 24 * HOUR_MS
/** What a watch checks when it names none. An op's largest answer has no number here: its own cap is the limit (answer-cap.ts). */
export const DEFAULT_CHECKS: Required<Omit<WatchChecks, 'max_answer_chars'>> = {
  max_fail_pct: 5, no_new_codes: true, max_p95_ms: 2_000, min_uses: 20,
}

export interface WatchChecks {
  /** An op's largest answer (characters or CLI bytes), and no answer Claude Code cut. Unset: the op's own cap (answer-cap.ts). */
  max_answer_chars?: number
  /** Errors, timeouts and bad arguments as a share of calls (designed refusals and unreachable hosts not counted). */
  max_fail_pct?: number
  /** No error code that the 7 days before the watch did not have. */
  no_new_codes?: boolean
  /** A route's p95 time. */
  max_p95_ms?: number
  /** Uses each op or route target needs before it can pass. */
  min_uses?: number
}

/** `unwatched`: the task was closed (by its lead or a person) after it shipped, with no watch and no exemption: a gap shown, not a check. */
export type WatchState = 'watching' | 'passed' | 'failed' | 'too_little_use' | 'unknown' | 'dropped' | 'exempt' | 'unwatched'

/** No watch here, and why: nothing in real use can show the change, the ship did not happen, or it is watched outside Walnut. */
export const EXEMPT_KINDS = ['copy', 'colour', 'docs', 'tests', 'not_shipped', 'watched_elsewhere'] as const
export type ExemptKind = typeof EXEMPT_KINDS[number]

export interface Watch {
  id: string
  taskId: string
  targets: string[]
  checks: WatchChecks
  /** `this task`, or the id of another open task that watches it. */
  who: string
  /** A trigger that checks what these checks cannot (aimed at an open task other than this one). */
  triggerId?: string
  createdAt: number
  /** The ship this watch belongs to (the task's latest when it was set). */
  shipAt?: number
  checkAt: number
  extended: boolean
  state: WatchState
  checkedAt?: number
  result?: TargetResult[]
  /** The recipient a result or alarm went to last. */
  told?: string
  by?: string
  /** No watch, and why: a change nothing in real use can show, or a ship that did not happen. */
  exempt?: { kind: ExemptKind; reason: string }
}

export interface TargetResult {
  target: string
  uses: number
  ok: boolean
  /** What failed or was short, in a few words; empty when it passed. */
  notes: string[]
  largest?: number
  failPct?: number
  p95Ms?: number
  newCodes?: string[]
  /** Walnut's own failures no other watch's verdict told yet, by code (`no code`: one that gave none). Absent: none. */
  faults?: Record<string, number>
  cut?: number
  /**
   * The caller's side, never a failure (agg.ts callerSide): calls refused for their arguments or by a
   * rule's design, their share and any codes new since the week before. Of the calls sessions made
   * (agg.ts sessionCalls): `of` is how many those are, set when some uses came from no session.
   */
  callerSide?: { calls: number; pct: number; badArgs: number; refused: number; of?: number; newCodes?: string[] }
  /** A page target: of its uses (visits), those known only by the day (page-uses.ts placeUseOf). */
  byDay?: number
  /** A failed verdict: the hours of the failures it failed on, which no other watch's verdict counts again (reported.ts). */
  counted?: CountedRow[]
}

/**
 * What a judge reads besides the store: Page use's visits by the day, for hours before page rows were
 * kept, and the failures other watches' verdicts already told (reported.ts), which it leaves out.
 */
export interface JudgeInputs { visitDays?: (key: string) => Record<string, number> | undefined; reported?: ReportedRows }

// An op, or a name real use counts that is no op (a session's Walnut mount: counters.ts RECORDED_NON_OPS,
// plain `word/word` names that need no escaping).
export const TARGET_RE = new RegExp(`^(op:(?:[a-z][a-z0-9_]{0,63}|${RECORDED_NON_OPS.join('|')})|route:(?:(?:GET|POST|PUT|PATCH|DELETE) )?\\/[A-Za-z0-9_\\-/:.*]{0,160}|page:[A-Za-z0-9_ .:/~-]{2,120})$`)

/** Why a target is not one the monitor can watch, or null. */
export function targetProblem(t: string): string | null {
  return TARGET_RE.test(t) ? null : `"${t.slice(0, 80)}" is not a target: use op:<op name>, route:<METHOD> <route template> (route:GET /api/tasks/:id), or page:<page> (page:home, page:session-panel, page:settings:<pane id>)`
}

/**
 * Whether a recorded name is covered by a watch target: what its verdict judges, whose alarm comes
 * to it, what its report shows. A page target covers only the page's own errors (normalize.ts
 * pageKindIsPagesOwn); a request that went wrong on its way is named in its verdict, not judged. A
 * route target covers only what its server recorded: a route that held a page until the page gave
 * up is there as a slow read (record.ts recordHttp), and a timeout its server answered in time or
 * never saw is neither's.
 */
export function targetCovers(target: string, kind: UsageKind, name: string): boolean {
  if (target.startsWith('op:')) return kind === 'op' && name === target.slice(3)
  // A route target is the route its server records the requests under, whatever its parameters
  // are named (route-target.ts).
  // A tool's call to the route counts under its op, and is a use of the route all the same (route-target.ts).
  if (target.startsWith('route:')) return kind === 'http' ? routeTargetCovers(target.slice(6), name) : kind === 'op' && toolsCallingRoute(target.slice(6)).has(name)
  // A page Walnut counts visits of is judged by its own rows (page-uses.ts); an older target's words
  // name page errors, as before.
  const key = visitKeyOfTarget(target)
  if (key && isCountedPlace(key)) return false
  return kind === 'page' && name.includes(target.slice(5)) && pageKindIsPagesOwn(name)
}

/** The page requests named like a page target that went wrong on their way, over [since, until). */
function pageRequestsOf(word: string, since: number, until: number): number {
  let n = 0
  const covers = (_k: UsageKind, name: string) => name.includes(word) && pageRequestOf(name) !== null
  for (const r of readHours(Math.floor(since / HOUR_MS) * HOUR_MS, { kind: 'page', untilHour: until, covers })) n += r.agg.calls
  return n
}

function row(r: Record<string, unknown>): Watch {
  const parse = <T>(v: unknown, d: T): T => { try { return v ? JSON.parse(String(v)) as T : d } catch { return d } }
  return {
    id: String(r.id), taskId: String(r.task_id), targets: parse(r.targets, []), checks: parse(r.checks, {}), who: String(r.who),
    ...(r.trigger_id ? { triggerId: String(r.trigger_id) } : {}),
    createdAt: Number(r.created_at), ...(r.ship_at != null ? { shipAt: Number(r.ship_at) } : {}),
    checkAt: Number(r.check_at), extended: Number(r.extended) === 1, state: String(r.state) as WatchState,
    ...(r.checked_at != null ? { checkedAt: Number(r.checked_at) } : {}),
    ...(r.result ? { result: parse(r.result, []) } : {}), ...(r.told ? { told: String(r.told) } : {}), ...(r.by ? { by: String(r.by) } : {}),
    ...(r.exempt ? { exempt: parse(r.exempt, { kind: 'copy', reason: '' }) } : {}),
  }
}

export function putWatch(w: Watch): void {
  usageDb(undefined, (d) => {
    d.prepare(`INSERT OR REPLACE INTO watches (id, task_id, targets, checks, who, trigger_id, created_at, ship_at, check_at, extended, state, checked_at, result, told, by, exempt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      w.id, w.taskId, JSON.stringify(w.targets), JSON.stringify(w.checks), w.who, w.triggerId ?? null, w.createdAt, w.shipAt ?? null,
      w.checkAt, w.extended ? 1 : 0, w.state, w.checkedAt ?? null, w.result ? JSON.stringify(w.result) : null, w.told ?? null, w.by ?? null,
      w.exempt ? JSON.stringify(w.exempt) : null,
    )
  })
}

export function newWatch(input: Omit<Watch, 'id' | 'state' | 'extended' | 'createdAt'> & { createdAt?: number; state?: WatchState }): Watch {
  return { ...input, id: `uw-${randomUUID().slice(0, 12)}`, state: input.state ?? 'watching', extended: false, createdAt: input.createdAt ?? Date.now() }
}

export function getWatch(id: string): Watch | null {
  return usageDb(null, (d) => {
    const r = d.prepare('SELECT * FROM watches WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return r ? row(r) : null
  })
}

/**
 * Watches by task, state, or (`meets`) a window: those set before `until` whose check time is after
 * `from`. `told`: only those whose verdict reached someone (reported.ts toldFailed).
 */
export function listWatches(filter: { taskId?: string; states?: WatchState[]; limit?: number; meets?: { from: number; until: number }; told?: boolean } = {}): Watch[] {
  return usageDb([], (d) => {
    const where: string[] = []
    const args: unknown[] = []
    if (filter.taskId) { where.push('task_id = ?'); args.push(filter.taskId) }
    if (filter.states?.length) { where.push(`state IN (${filter.states.map(() => '?').join(',')})`); args.push(...filter.states) }
    if (filter.meets) { where.push('check_at > ? AND created_at < ?'); args.push(filter.meets.from, filter.meets.until) }
    if (filter.told) where.push("told IS NOT NULL AND told NOT LIKE 'not told%'")
    const sql = `SELECT * FROM watches ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`
    return (d.prepare(sql).all(...args, Math.min(filter.limit ?? 200, 1_000)) as Array<Record<string, unknown>>).map(row)
  })
}

/** The kinds of an op's alarm a route watch counting the op's calls hears: its failures (a route judges no size). */
const ROUTE_HEARS_OP_ALARMS: ReadonlySet<string> = new Set(['usage.op.errors', 'usage.op.watched_errors'])

/**
 * Armed watches (state watching, inside their window) covering a recorded name, newest ship first. An
 * op's alarm goes to the watches naming the op itself; only with none, a failure alarm (`alarm`, its
 * Health id) goes to a route watch that counts the op's calls (route-target.ts), and its size alarms
 * never do: a route judges no answer size (2026-11-29 review).
 */
export function armedWatchesFor(kind: UsageKind, name: string, now = Date.now(), alarm?: string): Watch[] {
  const armed = listWatches({ states: ['watching'] })
    .filter((w) => w.createdAt <= now && now <= w.checkAt)
    .sort((a, b) => (b.shipAt ?? b.createdAt) - (a.shipAt ?? a.createdAt))
  const direct = armed.filter((w) => w.targets.some((t) => targetCovers(t, kind, name) && !(kind === 'op' && t.startsWith('route:'))))
  if (direct.length || kind !== 'op' || alarm === undefined || !ROUTE_HEARS_OP_ALARMS.has(alarm.split('{')[0]!)) return direct
  return armed.filter((w) => w.targets.some((t) => targetCovers(t, kind, name)))
}

/**
 * A tool's hour as the route it calls sees it. Its calls that never reached the route are none of
 * the route's: a host or the Mac away (`unreachable`) and arguments refused before any request
 * (`bad_args`). Its time is the tool's (a read that waits for output, the relay to a host), never the
 * route's. Its faults stay the route's: the route's own error answers reach the tool as its errors,
 * and a tool's own throw (a result it cannot read) is rare enough to take with them (2026-11-29 review).
 */
function asRouteUse(a: Agg): Agg {
  const never = (a.unreachable ?? 0) + (a.badArgs ?? 0)
  return { ...a, calls: Math.max(0, a.calls - never), unreachable: 0, badArgs: 0, msSum: 0, msMax: 0, slow: 0, msHist: {} }
}

/**
 * A target's merged use over [since, until), with how many of its uses were its tools' calls. A row's
 * own faults and codes that another watch's verdict told are left out (`reported`, into `taken`).
 */
function mergedWithTools(target: string, since: number, until: number, reported = NONE_REPORTED, taken = new TakenOut()): { agg: Agg; toolCalls: number; rows: ReadRow[]; faults: Record<string, number> } {
  // A route target reads its tools' op rows too (targetCovers).
  const kind: UsageKind | undefined = target.startsWith('op:') ? 'op' : target.startsWith('route:') ? undefined : 'page'
  let out = emptyAgg()
  let toolCalls = 0
  // Use is kept by the hour. The hour a window starts in holds calls from before it (a watch armed
  // at 02:57 was failed for an answer of 02:10, before its fix was live), so a window starts at its
  // first whole hour; only one too short to hold a whole hour counts the hour it starts in.
  const next = Math.ceil(since / HOUR_MS) * HOUR_MS
  const from = next + HOUR_MS <= until ? next : Math.floor(since / HOUR_MS) * HOUR_MS
  // Only this target's rows are read (store.ts readHours): an op target names its one row a hour.
  const only = target.startsWith('op:') ? { name: target.slice(3) } : { covers: (k: UsageKind, name: string) => targetCovers(target, k, name) }
  const rows: ReadRow[] = []
  const faults: Record<string, number> = {}
  const fault = (code: string, n: number) => { if (n > 0) faults[code] = (faults[code] ?? 0) + n }
  for (const r of readHours(from, { ...(kind ? { kind } : {}), untilHour: until, ...only })) {
    const row = `${r.kind}:${r.name}`
    const { agg: left, taken: had } = withoutReported(r.agg, reported.get(rowKey(row, r.hour)), taken)
    rows.push({ row, hour: r.hour, agg: r.agg, taken: had })
    const tool = kind === undefined && r.kind === 'op'
    const agg = tool ? asRouteUse(left) : left
    // A code another verdict told leaves its failures in the rate, not here: here is what is still to tell.
    if (ownFaults(left) > 0) {
      for (const [code, n] of Object.entries(left.ownCodes)) fault(code, n)
      if (!had) fault('no code', ownFaults(r.agg) - Object.values(r.agg.ownCodes).reduce((a, n) => a + n, 0))
    }
    if (tool) toolCalls += agg.calls
    out = mergeAgg(out, agg)
  }
  return { agg: out, toolCalls, rows, faults }
}

function mergedFor(target: string, since: number, until: number): Agg {
  return mergedWithTools(target, since, until).agg
}

/**
 * A page target over [since, until): its uses are the visits of the place it names, and only the
 * page's own errors on it fail it (page-uses.ts). An older target naming no place (a component, an
 * error's words) has no visits: only the page errors its words name, as before.
 */
function judgePageTarget(target: string, since: number, until: number, inputs: JudgeInputs): TargetResult {
  const key = visitKeyOfTarget(target)
  // A part was counted from the hour page rows began: by the day, before it, its page's visits stand for it.
  const host = key ? pageOfPart(key) : null
  const days = key ? inputs.visitDays?.(host ?? key) : undefined
  const place = key !== null && isCountedPlace(key, days)
  const use = key && place ? placeUseOf(key, since, until, days) : { visits: 0, errors: 0, errorHours: [], byDay: 0 }
  // An error another watch's verdict told stays out: counted once, by the task that heard it first.
  const reported = inputs.reported ?? NONE_REPORTED
  const taken = new TakenOut()
  let errors = 0
  const counted: CountedRow[] = []
  for (const h of use.errorHours) {
    const row = `place:${h.key}`
    const own = h.n - taken.take(reported.get(rowKey(row, h.hour)), h.n)
    errors += own
    counted.push({ row, hour: h.hour, n: h.n, own })
  }
  if (!place) {
    // An older target's errors are the page error kinds its words name, by their rows.
    const { agg, rows } = mergedWithTools(target, since, until, reported, taken)
    errors += ownFaults(agg)
    counted.push(...countedRows(rows, true, []))
  }
  const notes: string[] = []
  if (errors > 0) notes.push(`${errors} page error${errors === 1 ? '' : 's'}`)
  const ok = notes.length === 0
  const takenNote = taken.note('page error', true, [])
  if (takenNote) notes.push(takenNote)
  // Its requests that went wrong on the way are named, never counted.
  const theirs = place ? 0 : pageRequestsOf(target.slice(5), since, until)
  if (theirs > 0) notes.push(`${theirs} request${theirs === 1 ? '' : 's'} that went wrong on the way (never reached the server, never sent, or timed out on its route or server; not counted)`)
  if (!place) notes.push('names no page Walnut counts visits of')
  else {
    // A name given before only counted places were taken, read as the place it is part of.
    if (Object.prototype.hasOwnProperty.call(PAGE_ALIASES, target.slice(5)) && key && targetOfVisitKey(key) !== target) notes.push(`counted as ${targetOfVisitKey(key)}`)
    if (use.byDay > 0) notes.push(`${use.byDay} of its visits counted by the day${host ? ` as its page's, ${host}'s` : ''} (whole days, the day it was set included: before visits were kept by the hour)`)
  }
  return { target, uses: use.visits, ok, notes, ...(use.byDay ? { byDay: use.byDay } : {}), ...(ok ? {} : { counted }) }
}

/** Judges one target over [since, until): its uses and each check. */
export function judgeTarget(target: string, checks: WatchChecks, since: number, until: number, inputs: JudgeInputs = {}): TargetResult {
  if (target.startsWith('page:')) return judgePageTarget(target, since, until, inputs)
  const c: typeof DEFAULT_CHECKS & WatchChecks = { ...DEFAULT_CHECKS, ...checks }
  const taken = new TakenOut()
  const { agg, toolCalls, rows, faults } = mergedWithTools(target, since, until, inputs.reported, taken)
  const notes: string[] = []
  let held = 0
  // Only Walnut's own faults make the failure rate; the caller's side is reported apart (agg.ts).
  const pct = (n: number) => (agg.calls ? Math.round((n / agg.calls) * 1000) / 10 : 0)
  const failPct = pct(ownFaults(agg))
  const out: TargetResult = { target, uses: agg.calls, ok: true, notes, failPct, ...(Object.keys(faults).length ? { faults } : {}) }
  const made = sessionCalls(agg)
  const caller = callerSide(made)
  // A route's 4xx answers stay out of both, as before: a route's caller side is its own client's.
  if (caller > 0 && target.startsWith('op:')) {
    out.callerSide = { calls: caller, pct: Math.round((caller / Math.max(1, made.calls)) * 1000) / 10, badArgs: made.badArgs, refused: made.refused, ...(made.calls < agg.calls ? { of: made.calls } : {}) }
  }
  if (target.startsWith('op:')) {
    // An answer the op gives whole by its own rule (an inline screenshot) is never over a limit.
    const largest = heldMax(agg)
    out.largest = largest
    out.cut = agg.cut
    if (agg.cut > 0) notes.push(`${agg.cut} answer${agg.cut === 1 ? '' : 's'} cut by the agent's harness`)
    const n = (v: number) => v.toLocaleString('en-US')
    if (c.max_answer_chars !== undefined) {
      if (largest > c.max_answer_chars) notes.push(`largest answer ${n(largest)} over ${n(c.max_answer_chars)}`)
    } else if (agg.overOwn) {
      notes.push(`${n(agg.overOwn)} answer${agg.overOwn === 1 ? '' : 's'} over the tool's own limit of ${n(answerCapOf(target.slice(3)))}, the largest ${n(largest)}`)
    }
  } else {
    const p95 = msPercentile(agg, 95)
    if (p95 !== null) out.p95Ms = p95
    // Judged on the requests that were timed alone: a tool's calls count as uses with no time of the route's.
    const timed = Object.values(agg.msHist).reduce((n, v) => n + v, 0)
    if (p95 !== null && timed >= c.min_uses && p95 > c.max_p95_ms) notes.push(`p95 ${p95} ms over ${c.max_p95_ms} ms`)
    // Requests that waited on purpose (a long poll, a stream) are uses with no time (record.ts recordHttp).
    held = Math.max(0, agg.calls - toolCalls - timed)
  }
  const faultsFailed = agg.calls > 0 && failPct > c.max_fail_pct
  if (faultsFailed) notes.push(`failures ${failPct}% over ${c.max_fail_pct}%${out.faults ? ` (${faultWords(out.faults)})` : ''}`)
  let freshTaken: string[] = []
  if (c.no_new_codes) {
    const before = mergedFor(target, since - 7 * 24 * HOUR_MS, since)
    // A code new since the week before, of any class then. Only a new fault of Walnut's fails the
    // target; a new refusal or argument code is the caller's side, and a host away is neither.
    const freshOf = (codes: Record<string, number> | undefined) => Object.keys(codes ?? {}).filter((k) => !(k in before.codes) && !k.startsWith('http_4') && k !== 'unreachable' && k !== ASLEEP_CODE)
    const fresh = freshOf(agg.ownCodes)
    if (fresh.length) { out.newCodes = fresh.slice(0, 10); notes.push(`new error code${fresh.length === 1 ? '' : 's'}: ${faultWords(Object.fromEntries(fresh.map((k) => [k, agg.ownCodes[k]!])))}`) }
    freshTaken = freshOf(Object.fromEntries([...taken.codes].map((k) => [k, 1])))
    const callerFresh = freshOf(agg.callerCodes)
    if (callerFresh.length && out.callerSide) out.callerSide.newCodes = callerFresh.slice(0, 10)
  }
  out.ok = notes.length === 0
  // What it failed on is kept by the hour, so no other watch's verdict counts the same failures again.
  // Always on a failed one: an empty list says it failed on nothing told by the hour (p95, size), not an older verdict.
  if (!out.ok) out.counted = countedRows(rows, faultsFailed, out.newCodes ?? [])
  // Named only where leaving them out changed the verdict: the rate would have failed, or a code been new.
  const takenNote = taken.note('failure', agg.calls > 0 && pct(ownFaults(agg) + taken.n) > c.max_fail_pct, freshTaken)
  if (takenNote) notes.push(takenNote)
  if (held > 0) notes.push(`${held} of its requests waited on purpose (a long poll or a stream): their time is not judged`)
  // Whose calls a route's uses hold besides its own requests: the tools that call it, when they did.
  if (target.startsWith('route:') && toolCalls > 0) {
    const tools = [...toolsCallingRoute(target.slice(6))]
    if (tools.length) notes.push(`${toolCalls} of its uses are calls of ${tools.slice(0, 5).map((t) => `op:${t}`).join(', ')}, which call this route`)
  }
  return out
}

/** How far back a watch that ended Unknown, or passed on no use, is judged again (rejudgeEnded): the sleep ledger keeps a week. */
export const REJUDGE_UNKNOWN_MS = 7 * 86_400_000

/**
 * A watch that passed with a target of no use (judged before a page's visits were its uses), or ended
 * with too little use on a page or route target of no use: its name may be one a page now answers for
 * (an alias, every Settings pane, a part read by its page's days: 2026-11-25 and 26), or a route its
 * server records under other parameter names (route-target.ts, 2026-11-27).
 */
export function passedOnNoUse(w: Watch): boolean {
  if (w.state === 'passed') return (w.result ?? []).some((r) => r.uses === 0)
  return w.state === 'too_little_use' && (w.result ?? []).some((r) => r.uses === 0 && (r.target.startsWith('page:') || r.target.startsWith('route:')))
}

/**
 * A watch that ended Unknown, or passed with a target of no use, judged again at its own check time with
 * what is known now, or null when it reads as before. Its time is over, so too little use is final,
 * never extended. For the watches judged before the machine's sleep was left out of the recorded share,
 * and before a page's visits were its uses (2026-11-25).
 */
export function rejudgeEnded(w: Watch, inputs: JudgeInputs = {}): (WatchVerdict & { state: Exclude<WatchState, 'watching' | 'dropped'> }) | null {
  if (!w.checkedAt || !(w.state === 'unknown' || passedOnNoUse(w))) return null
  const v = judgeWatch({ ...w, state: 'watching', extended: true }, w.checkAt, inputs)
  if (v.state === 'unknown' || v.state === 'extended') return null
  return { ...v, state: v.state }
}

/**
 * The share of the minutes in [since, until) this machine was awake that this server recorded (1 = all).
 *
 * A machine asleep runs no server and no one uses it: those minutes are left out, never "not recording"
 * (2026-11-25: 15 watches in three days ended Unknown, every one on the Mac's sleep: 205 minutes one night
 * and 47 in the day, while its 117 restarts cost 13 minutes; a restart's own minute is recorded twice, so
 * hours read 61 to 64). Sleep comes from the hours (store.ts addSlept, kept as long as they are) and the
 * sleep ledger (lib/sleep-ledger.ts, a week), whichever saw more of it.
 */
export function recordedShare(since: number, until: number, slept: (from: number, to: number) => number = sleptBetween): number {
  const first = Math.floor(since / HOUR_MS) * HOUR_MS
  const alive = readAlive(first)
  // The sleep each hour kept (store.ts addSlept: as long as the hours), and the ledger's (a week).
  const kept = readSlept(first)
  let want = 0
  let got = 0
  for (let h = first; h < until; h += HOUR_MS) {
    const from = Math.max(since, h)
    const to = Math.min(until, h + HOUR_MS)
    if (!(to > from)) continue
    const hourSlept = (kept.get(h) ?? 0) * 60_000 * ((to - from) / HOUR_MS)
    const awake = Math.max(0, to - from - Math.max(hourSlept, slept(from, to))) / 60_000
    want += awake
    got += Math.min(awake, alive.get(h) ?? 0)
  }
  return want ? got / want : 1
}

export interface WatchVerdict { state: Exclude<WatchState, 'watching' | 'dropped'> | 'extended'; results: TargetResult[]; summary: string }

/** Failures by code with how often each came, the most frequent first: `start_failed 3 times, lost 1 time`. */
export function faultWords(faults: Record<string, number>): string {
  return Object.entries(faults).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([code, n]) => `${code} ${n} time${n === 1 ? '' : 's'}`).join(', ')
}

/**
 * The least use a target needs for a verdict: the watch's min_uses, else 20 calls of an op or a route
 * and one visit of a page (a page is opened far less often than an op is called). Never less than one.
 */
export function leastUses(checks: WatchChecks, target: string): number {
  const set = checks.min_uses ?? (target.startsWith('page:') ? 1 : DEFAULT_CHECKS.min_uses)
  return Math.max(1, set)
}

/** A target that, at last week's rate, gets fewer uses by its watch's last check than a verdict needs. */
export interface QuietTarget { target: string; uses: number; days: number; expected: number; needs: number }

/**
 * The targets of a watch about to be armed that real use is too quiet to judge: at the rate of the
 * week before `now`, each gets fewer uses by the watch's last check (its check time, then once more as
 * long again: runtime.ts) than a verdict needs (leastUses), so the watch would end "No use" or "Too
 * little use" with nothing judged (2026-11-28: four watches of one task ended so, days after they were
 * armed, on routes the phone or a sign-in page calls a few times a week). The rate is of the part of the
 * week this store recorded, and none with less than a day behind it. A target new in this ship has no
 * week behind it and reads quiet too: its setter says which it is (actions.ts set, `new_targets`).
 */
export async function quietTargets(targets: string[], checks: WatchChecks, span: number, now: number, inputs: JudgeInputs = {}): Promise<QuietTarget[]> {
  // The week, or the part of it this store recorded (a new install, a store begun this week).
  const recorded = [...readAlive(Math.floor((now - 7 * 24 * HOUR_MS) / HOUR_MS) * HOUR_MS).keys()]
  const from = recorded.length ? Math.max(now - 7 * 24 * HOUR_MS, Math.min(...recorded)) : now
  // Less than a day behind it says nothing of a rate.
  if (now - from < 24 * HOUR_MS) return []
  const out: QuietTarget[] = []
  for (const target of targets) {
    // The server answers between two targets, as between two watches (runtime.ts nextWatch).
    await new Promise((r) => setImmediate(r))
    const needs = leastUses(checks, target)
    // Its uses only: no check is judged, so no week before it is read. A page's days come with `inputs`.
    const used = judgeTarget(target, { ...checks, no_new_codes: false }, from, now, inputs).uses
    const expected = Math.floor((used * 2 * span) / (now - from))
    if (expected < needs) out.push({ target, uses: used, days: Math.round((now - from) / (24 * HOUR_MS)), expected, needs })
  }
  return out
}

/**
 * The verdict on a watch at its check time. Its summary is what its reader is told, so it names only
 * Walnut's own failures: refusals by design and callers' wrong arguments (TargetResult.callerSide) are
 * in the report, `usage_watch get` and the Real Use page.
 */
export function judgeWatch(w: Watch, now = Date.now(), inputs: JudgeInputs = {}): WatchVerdict {
  const until = Math.min(now, w.checkAt)
  // What other watches' verdicts already told is theirs (reported.ts): only the told failed watches
  // whose hours meet this window's, by whole hours as rows are kept.
  const meets = { from: Math.floor(w.createdAt / HOUR_MS) * HOUR_MS, until: until + HOUR_MS }
  const reported = inputs.reported ?? reportedRows(listWatches({ states: ['failed'], told: true, meets, limit: 1_000 }), w.id)
  const results = w.targets.map((t) => judgeTarget(t, w.checks, w.createdAt, until, { ...inputs, reported }))
  const failed = results.filter((r) => !r.ok)
  const short = results.filter((r) => r.uses < leastUses(w.checks, r.target))
  const line = (r: TargetResult) => `${r.target}: ${r.uses} use${r.uses === 1 ? '' : 's'}${r.notes.length ? `, ${r.notes.join('; ')}` : ''}`
  if (failed.length) return { state: 'failed', results, summary: `Failed: ${failed.map(line).join(' · ')}` }
  const unrecorded = recordedShare(w.createdAt, until) < 0.9
  // Too few uses while the server recorded says nobody used it; with a tenth of the time missing, nobody knows.
  if (short.length && !(unrecorded && w.extended)) {
    // A target nobody used verified nothing: never a pass (2026-11-25: 31 watches passed on page targets of 0 uses).
    const none = short.some((r) => r.uses === 0)
    // A route no client called may be one only Walnut's tools call: those calls count under the tool's op.
    // (A tool whose op calls the route counts here; one that reaches it through steps of its own does not.)
    const opHint = (r: TargetResult) => (r.uses === 0 && r.target.startsWith('route:') && toolsCallingRoute(r.target.slice(6)).size === 0 ? ' (a Walnut tool that reaches this route through steps of its own counts under its op:<tool>, not here)' : '')
    const words = short.map((r) => `${r.target}: ${r.uses} use${r.uses === 1 ? '' : 's'} (needs ${leastUses(w.checks, r.target)})${r.faults ? `, ${r.failPct}% failed (${faultWords(r.faults)})` : ''}${r.uses === 0 && r.notes.length ? `, ${r.notes.join('; ')}` : ''}${opHint(r)}`).join(' · ')
    const head = none ? 'No use, cannot judge' : 'Too little use'
    return w.extended ? { state: 'too_little_use', results, summary: `${head}: ${words}` } : { state: 'extended', results, summary: `${head} so far, checked again: ${words}` }
  }
  if (unrecorded) return { state: 'unknown', results, summary: 'Unknown: the server was not recording for more than a tenth of the time' }
  return { state: 'passed', results, summary: `Passed: ${results.map(line).join(' · ')}` }
}
