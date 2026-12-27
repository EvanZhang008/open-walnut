/**
 * The `usage_watch` op's actions (POST /api/v1/usage-watch): arm a watch, record an exemption,
 * drop a watch, list watches, read a target's numbers, read failed tool calls by session, op, code
 * or host, record a ship from another release tool, and the drill's probe. Answers stay small on purpose: a report lists at most 15 rows.
 */
import { lastShipOf, recordShip } from './ships.js'
import { readRange, usageReport, targetEvents, type ReportRow } from './report.js'
import { callerSide, ownFaults } from './agg.js'
import { BUDGET_NAMES, CLIENT_BUDGETS, isBudgetName } from './client-budgets.js'
import { ERROR_GROUPS, toolErrorsReport, type ErrorGroup } from './tool-errors.js'
import { isCountedPlace, pageTargetProblem, placeUseOf } from './page-uses.js'
import { readHourNames, readPageUseKeys } from './store.js'
import { routeShape, servedRouteName } from './route-target.js'
import { nearRoutes, unusedTargetsProblem } from './unused-target.js'
import { flushUsage } from './record.js'
import { RECORDED_NON_OPS } from './counters.js'
import { visitKeyOfTarget } from '../page-places.js'
import {
  EXEMPT_KINDS, MAX_CHECK_AFTER_MS, MIN_CHECK_AFTER_MS, getWatch, listWatches, newWatch, putWatch, quietTargets, targetProblem,
  type ExemptKind, type QuietTarget, type Watch, type WatchChecks,
} from './watches.js'

export class UsageWatchError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export interface ActionContext {
  /** The calling session's task, or null for a person. */
  callerTask: string | null
  taskInfo: (id: string) => Promise<{ id: string; title: string; complete: boolean } | null>
  /** Whether the calling task stands above `taskId` (Main, its lead, a task above it): only then may it act for it. */
  standsAbove?: (callerTask: string, taskId: string) => Promise<boolean>
  /** Whether Walnut has a tool of this name (absent: not asked). */
  toolKnown?: (name: string) => boolean
  now?: number
}

const PROBE_MAX = 55_000

/** `24h`, `90m`, `3d` → ms, or null. */
export function parseSpan(v: unknown): number | null {
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*(m|min|h|d)\s*$/i.exec(v) : null
  if (!m) return null
  const n = Number(m[1])
  const unit = m[2]!.toLowerCase()
  return Math.round(n * (unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000))
}

function readChecks(v: unknown): WatchChecks {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new UsageWatchError(400, 'bad_checks', 'checks must be an object: {"max_answer_chars":20000,"max_fail_pct":5,"no_new_codes":true,"max_p95_ms":2000,"min_uses":20}')
  const o = v as Record<string, unknown>
  const out: WatchChecks = {}
  const num = (k: keyof WatchChecks, lo: number, hi: number) => {
    if (o[k] === undefined) return
    const n = Number(o[k])
    if (!Number.isFinite(n) || n < lo || n > hi) throw new UsageWatchError(400, 'bad_checks', `checks.${k} must be a number from ${lo} to ${hi}`)
    ;(out as Record<string, unknown>)[k] = n
  }
  num('max_answer_chars', 100, 1_000_000)
  num('max_fail_pct', 0, 100)
  num('max_p95_ms', 10, 600_000)
  num('min_uses', 1, 100_000)
  if (o.no_new_codes !== undefined) out.no_new_codes = o.no_new_codes === true
  const unknown = Object.keys(o).filter((k) => !['max_answer_chars', 'max_fail_pct', 'max_p95_ms', 'min_uses', 'no_new_codes'].includes(k))
  if (unknown.length) throw new UsageWatchError(400, 'bad_checks', `checks takes max_answer_chars, max_fail_pct, no_new_codes, max_p95_ms, min_uses; not ${unknown.join(', ')}`)
  return out
}

async function subjectTask(body: Record<string, unknown>, ctx: ActionContext): Promise<string> {
  const named = typeof body.task === 'string' && body.task.trim() ? body.task.trim() : null
  const id = named ?? ctx.callerTask
  if (!id) throw new UsageWatchError(400, 'no_task', 'Name the task ("task":"<id>"): this call comes from no task\'s session.')
  const t = await ctx.taskInfo(id)
  if (!t) throw new UsageWatchError(404, 'unknown_task', `No task ${id}.`)
  // A session acts for its own task, or for one it leads: a watch or a ship of another task changes
  // whether that task may close.
  if (ctx.callerTask && t.id !== ctx.callerTask && !(await ctx.standsAbove?.(ctx.callerTask, t.id).catch(() => false))) {
    throw new UsageWatchError(403, 'not_yours', `Task ${t.id} is not this task and not one it leads: its own session names its watch.`)
  }
  return t.id
}

function watchView(w: Watch): Record<string, unknown> {
  return {
    id: w.id, task: w.taskId, state: w.state, targets: w.targets, checks: w.checks, who: w.who,
    ...(w.triggerId ? { trigger: w.triggerId } : {}), ...(w.exempt ? { exempt: w.exempt } : {}),
    set_at: new Date(w.createdAt).toISOString(), check_at: new Date(w.checkAt).toISOString(),
    ...(w.result ? { result: w.result.map((r) => ({ target: r.target, uses: r.uses, ok: r.ok, ...(r.notes.length ? { notes: r.notes } : {}), ...(r.callerSide ? { caller_side: r.callerSide } : {}) })) } : {}),
  }
}

function rowView(r: ReportRow): Record<string, unknown> {
  const base = { kind: r.kind, name: r.name, calls: r.calls }
  if (r.kind === 'op') {
    // failed: Walnut's own faults only; caller_side: bad arguments and designed refusals of the calls sessions made, never failures (agg.ts).
    // no_session: the part of calls, bad_args and refused that a script, a check or a plugin made (agg.ts sessionCalls).
    const s = r.bySessions
    const apart = r.calls > s.calls ? { no_session: { calls: r.calls - s.calls, bad_args: r.badArgs - s.badArgs, refused: r.refused - s.refused } } : {}
    return { ...base, ...apart, failed: ownFaults(r), caller_side: callerSide(s), refused: r.refused, bad_args: r.badArgs, errors: r.errors + r.timeouts, unreachable: r.unreachable, cut: r.cut, over_limit: r.overLimit, answer_p95: r.sizeP95, largest: r.largest, codes: r.codes }
  }
  if (r.kind === 'http') return { ...base, slow: r.slow, server_errors: r.serverErrors, unreachable: r.unreachable, p95_ms: r.msP95, codes: r.codes }
  // A page's speed budget (client-budgets.ts): its samples, the ones over it, and their times.
  if (r.kind === 'budget') return { ...base, budget_ms: isBudgetName(r.name) ? CLIENT_BUDGETS[r.name] : null, over: r.slow, p50_ms: r.msP50, p95_ms: r.msP95, max_ms: r.msMax }
  return base
}

/** The tools whose sessions' calls ended most on the caller's side (bad arguments, designed refusals), five at most. */
function callerTop(rows: readonly ReportRow[]): Array<Record<string, unknown>> {
  return rows.filter((r) => r.kind === 'op').map((r) => ({ name: r.name, ...r.bySessions })).filter((r) => callerSide(r) > 0)
    .sort((a, b) => callerSide(b) - callerSide(a) || b.calls - a.calls).slice(0, 5)
    .map((r) => ({ name: r.name, calls: r.calls, bad_args: r.badArgs, refused: r.refused, pct: Math.round((callerSide(r) / Math.max(1, r.calls)) * 1000) / 10 }))
}

/** The budgets in their table's order (key, Cmd+N, chat open, send); an unknown name last. */
function budgetOrder(name: string): number {
  return isBudgetName(name) ? BUDGET_NAMES.indexOf(name) : BUDGET_NAMES.length
}

function problemScore(r: ReportRow): number {
  // The tool's own problems; the caller's side has its own list (callerTop).
  return r.cut * 100 + (r.errors + r.timeouts) * 10 + r.serverErrors * 10 + r.slow * 3 + r.overLimit * 2 + (r.kind === 'page' ? r.calls * 5 : 0)
}

/**
 * Each action with one call that works. 2026-11-24: sessions asked `{"action":"help"}` five times in
 * a week and each was refused as a bad argument, as were exemptions under kinds they made up.
 */
const USAGE_WATCH_HELP = {
  set: '{"action":"set","targets":["op:task_send","route:GET /api/tasks/:id","page:session-panel"],"who":"this task","check_after":"24h"}',
  exempt: `{"action":"exempt","kind":"not_shipped","reason":"Investigation only: nothing was landed or deployed."} (kind: ${EXEMPT_KINDS.join(', ')})`,
  report: '{"action":"report","target":"op:task_send","range":"24h"} (no target: the names with the most problems)',
  errors: '{"action":"errors","by":"code","op":"task_send","range":"24h"} (by: op, code, session or host; session: one session or task; code: one error code\'s)',
  get: '{"action":"get","id":"uw-..."} (one watch: its targets, state and verdict)',
  list: '{"action":"list"}',
  drop: '{"action":"drop","id":"uw-..."}',
  ship: '{"action":"ship","how":"app store release"} (a ship another release tool made)',
  probe: '{"action":"probe","chars":30000} (an answer of filler characters, for testing the alarms)',
} as const

/** Deterministic filler with no content, dense in tokens (Braille cells), for the drill. */
export function probeFiller(chars: number): string {
  let s = ''
  for (let i = 0; i < chars; i++) s += String.fromCharCode(0x2800 + ((i * 2_654_435_761) >>> 24))
  return s
}

/** The places a visit was counted for so far: Page use's keys and the page rows real use kept. */
async function countedPlaces(now: number): Promise<Set<string>> {
  const out = new Set<string>()
  try {
    const { readVisits } = await import('../page-visits.js')
    for (const k of Object.keys((await readVisits()).keys)) out.add(k)
  } catch { /* unreadable: the app's own places still count */ }
  for (const key of readPageUseKeys(now - 28 * 86_400_000)) out.add(key)
  return out
}

export async function runUsageWatchAction(body: Record<string, unknown>, ctx: ActionContext): Promise<Record<string, unknown>> {
  const now = ctx.now ?? Date.now()
  const action = String(body.action ?? '')
  switch (action) {
    case 'set': {
      const task = await subjectTask(body, ctx)
      const targets = Array.isArray(body.targets) ? body.targets.map(String) : typeof body.targets === 'string' ? [body.targets] : []
      const trigger = typeof body.trigger === 'string' && body.trigger.trim() ? body.trigger.trim() : undefined
      if (!targets.length && !trigger) throw new UsageWatchError(400, 'no_targets', 'Name what to watch: "targets":["op:<tool>","route:GET /api/...","page:<page>"] (or a "trigger" that checks it).')
      if (targets.length > 10) throw new UsageWatchError(400, 'too_many_targets', 'At most 10 targets in one watch.')
      for (const t of targets) { const p = targetProblem(t); if (p) throw new UsageWatchError(400, 'bad_target', p) }
      // A page target names a place whose visits are counted, or its watch could never see a use.
      if (targets.some((t) => t.startsWith('page:'))) {
        const known = await countedPlaces(now)
        for (const t of targets) { const p = t.startsWith('page:') ? pageTargetProblem(t, known) : null; if (p) throw new UsageWatchError(400, 'bad_target', p) }
      }
      // A route target names a route this server serves, kept as the name it records the requests under.
      const renamed: string[] = []
      const given = [...targets]
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]!
        if (!t.startsWith('route:')) continue
        // Real use records only the API's requests (web/middleware/request-logger.ts).
        if (!t.slice(6).replace(/^[A-Z]+ /, '').startsWith('/api/')) throw new UsageWatchError(400, 'bad_target', `"${t.slice(0, 120)}" is no /api/ route: real use records only the API's requests, so its watch could never see a use. Watch the op or the /api/ route that serves it.`)
        const served = servedRouteName(t.slice(6))
        // A route no router template names but real use records under this very name (a plugin's routes,
        // served through one dispatcher, are recorded by their own paths) is a route this server serves.
        if (served === null && !recordedUnder(t.slice(6), now)) throw new UsageWatchError(400, 'bad_target', routeTargetProblem(t, now))
        // A target with no method keeps its path (it covers every method of it).
        if (served && served !== t.slice(6) && !t.slice(6).startsWith('/')) { targets[i] = `route:${served}`; renamed.push(`${t} is recorded as route:${served}`) }
      }
      const span = parseSpan(body.check_after ?? '24h')
      if (span === null || span < MIN_CHECK_AFTER_MS || span > MAX_CHECK_AFTER_MS) throw new UsageWatchError(400, 'bad_check_after', 'check_after is a time from 1h to 14d, like "24h" or "3d".')
      const checks = readChecks(body.checks)
      let who = typeof body.who === 'string' && body.who.trim() ? body.who.trim() : 'this task'
      if (who !== 'this task') {
        const w = await ctx.taskInfo(who)
        if (!w || w.complete) throw new UsageWatchError(400, 'bad_who', `who is "this task" or the id of an open task that watches it; ${who} is ${w ? 'complete' : 'no task'}.`)
        who = w.id
      }
      let quiet: QuietTarget[] = []
      try {
        // What this server counted in the last minute is not on disk yet: a tool tried just now is used.
        flushUsage(now)
        // A page target's visits by the day, as its verdict reads them.
        const inputs = targets.some((t) => t.startsWith('page:')) ? await (await import('./runtime.js')).judgeInputs() : {}
        quiet = await quietTargets(targets, checks, span, now, inputs)
      } catch { /* a read that fails names none: the watch is armed */ }
      // One new in this ship has no week behind it: its setter says so, by the name it gave or the recorded one.
      const isNew = new Set(Array.isArray(body.new_targets) ? body.new_targets.map(String) : typeof body.new_targets === 'string' ? [body.new_targets] : [])
      const unused = quiet.filter((q) => q.uses === 0)
      const nobodys = unused.find((q) => q.target.startsWith('op:') && ctx.toolKnown?.(q.target.slice(3)) === false && !RECORDED_NON_OPS.includes(q.target.slice(3)))
      if (nobodys) throw new UsageWatchError(400, 'bad_target', `"${nobodys.target}" names no Walnut tool, so its watch could never see a use (walnut tools list names every tool).`)
      const refused = unused.filter((q) => !isNew.has(q.target) && !isNew.has(given[targets.indexOf(q.target)]!))
      // A rule's refusal, not a wrong argument: it counts to no "agents call it wrong" alarm.
      if (refused.length) throw new UsageWatchError(409, 'unused_target', unusedTargetsProblem(refused, now))
      quiet = quiet.filter((q) => q.uses > 0)
      const ship = lastShipOf(task)
      const w = newWatch({ taskId: task, targets, checks, who, ...(trigger ? { triggerId: trigger } : {}), ...(ship ? { shipAt: ship.at } : {}), checkAt: now + span, createdAt: now, by: ctx.callerTask ? `task:${ctx.callerTask}` : 'human' })
      putWatch(w)
      return {
        watch: watchView(w),
        outcome: `Watch ${w.id} armed on ${[...targets, ...(trigger ? [`trigger ${trigger}`] : [])].join(', ')} until ${new Date(w.checkAt).toISOString().slice(0, 16)} UTC.${renamed.length ? ` Named as their server records them: ${renamed.join('; ')}.` : ''}${quiet.length ? ` ${quietWords(quiet)}` : ''}`,
        ...(quiet.length ? { quiet: quiet.map((q) => ({ target: q.target, uses: q.uses, days: q.days, expected: q.expected, needs: q.needs })) } : {}),
        next: quiet.length
          ? `Too quiet to judge: watch where its use goes instead (the op:<tool> that runs the change, the page that calls it), or drop it (usage_watch {"action":"drop","id":"${w.id}"}) and arm again with a longer check_after. An alarm on these targets comes to this task until the check time; too little use then tells nobody.`
          : 'An alarm on these targets comes to this task until then; at the check time each target is judged, and a pass or a failure comes here (too little use tells nobody: usage_watch get reads it).',
      }
    }
    case 'exempt': {
      const task = await subjectTask(body, ctx)
      const kind = String(body.kind ?? '') as ExemptKind
      if (!(EXEMPT_KINDS as readonly string[]).includes(kind)) throw new UsageWatchError(400, 'bad_kind', `kind is one of ${EXEMPT_KINDS.join(', ')}.`)
      const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim() : ''
      if (reason.length < 20 || reason.length > 500) throw new UsageWatchError(400, 'bad_reason', 'reason says in 20 to 500 characters why nothing in real use can show this change.')
      const w = newWatch({ taskId: task, targets: [], checks: {}, who: 'this task', checkAt: now, createdAt: now, state: 'exempt', exempt: { kind, reason }, by: ctx.callerTask ? `task:${ctx.callerTask}` : 'human' })
      putWatch(w)
      return { watch: watchView(w), outcome: `Recorded: no watch for this ship (${kind}): ${reason}`, next: 'Complete the task again.' }
    }
    case 'get': {
      // 2026-11-24: two sessions asked for a watch by the id its alarm named, and were refused.
      const id = String(body.id ?? '').trim()
      const w = id ? getWatch(id) : null
      if (!w) throw new UsageWatchError(404, 'unknown_watch', id ? `No watch ${id}.` : 'Name the watch: "id":"uw-...".')
      return { watch: watchView(w), outcome: `Watch ${id} of task ${w.taskId}: ${w.state}.` }
    }
    case 'drop': {
      const id = String(body.id ?? '')
      const w = getWatch(id)
      if (!w) throw new UsageWatchError(404, 'unknown_watch', `No watch ${id}.`)
      if (ctx.callerTask && ctx.callerTask !== w.taskId && ctx.callerTask !== w.who) throw new UsageWatchError(403, 'not_yours', `Watch ${id} belongs to task ${w.taskId}.`)
      putWatch({ ...w, state: 'dropped', checkedAt: now })
      return { watch: watchView({ ...w, state: 'dropped' }), outcome: `Watch ${id} dropped.` }
    }
    case 'list': {
      const task = typeof body.task === 'string' && body.task.trim() ? body.task.trim() : ctx.callerTask
      const rows = task ? listWatches({ taskId: task, limit: 30 }) : listWatches({ states: ['watching'], limit: 30 })
      return { watches: rows.map(watchView), outcome: `${rows.length} watch(es)${task ? ` of task ${task}` : ' armed'}.` }
    }
    case 'report': {
      const target = typeof body.target === 'string' && body.target.trim() ? body.target.trim() : undefined
      if (target) { const p = targetProblem(target); if (p) throw new UsageWatchError(400, 'bad_target', p) }
      const range = readRange(body.range)
      const rep = usageReport(range, { now, ...(target ? { target } : {}) })
      // A page's uses are its visits, kept apart from the rows (page-uses.ts).
      const placeKey = target ? visitKeyOfTarget(target) : null
      const placeUse = placeKey && isCountedPlace(placeKey) ? placeUseOf(placeKey, rep.from, now) : null
      // The pages' speed budgets are no tool's or route's problem: listed apart, all of them, never
      // crowding the 15 rows with the most problems.
      const budgets = rep.rows.filter((r) => r.kind === 'budget').sort((a, b) => budgetOrder(a.name) - budgetOrder(b.name))
      const own = rep.rows.filter((r) => r.kind !== 'budget')
      const rows = own.sort((a, b) => problemScore(b) - problemScore(a) || b.calls - a.calls).slice(0, 15)
      return {
        range, from: new Date(rep.from).toISOString(), recorded: rep.recorded,
        rows: rows.map(rowView),
        ...(budgets.length ? { budgets: budgets.map(rowView) } : {}),
        ...(placeUse ? { page: { visits: placeUse.visits, errors: placeUse.errors } } : {}),
        // The caller's side, reported apart: the tools agents most often call wrong or a rule refuses.
        ...(target ? {} : { caller_side: callerTop(rep.rows) }),
        ...(target ? { recent_problems: targetEvents(target, 10).map((e) => ({ at: new Date(e.at).toISOString(), problem: e.problem, ...(e.code ? { code: e.code } : {}), ...(e.chars ? { size: e.chars } : {}), ...(e.ms ? { ms: e.ms } : {}) })) } : {}),
        outcome: `${own.length} name(s) recorded in ${range}${own.length > 15 ? '; the 15 with the most problems listed' : ''}${budgets.length ? `; ${budgets.length} speed budget(s) under budgets` : ''}.`,
      }
    }
    case 'errors': {
      const by = (body.by === undefined ? 'op' : String(body.by)) as ErrorGroup
      if (!(ERROR_GROUPS as readonly string[]).includes(by)) throw new UsageWatchError(400, 'bad_by', `by is one of ${ERROR_GROUPS.join(', ')}.`)
      const session = typeof body.session === 'string' && body.session.trim() ? body.session.trim().slice(0, 80) : undefined
      // A tool named as a report's target ("op:thread_update") is the same filter as op.
      const target = typeof body.target === 'string' ? body.target.trim() : ''
      if (target && !target.startsWith('op:')) throw new UsageWatchError(400, 'bad_target', `errors reads failed tool calls: name the tool as "op":"<tool>" (or "target":"op:<tool>"); ${target} is not one. A route's or a page's numbers are in report.`)
      const op = typeof body.op === 'string' && body.op.trim() ? body.op.trim().slice(0, 80) : target ? target.slice(3).slice(0, 80) : undefined
      const code = typeof body.code === 'string' && body.code.trim() ? body.code.trim().slice(0, 80) : undefined
      const range = readRange(body.range)
      const rep = toolErrorsReport({ range, by, now, ...(session ? { session } : {}), ...(op ? { op } : {}), ...(code ? { code } : {}) })
      return {
        ...rep,
        outcome: `${rep.total} failed Walnut tool call(s) in ${range}${op ? ` of ${op}` : ''}${code ? ` with code ${code}` : ''}${session ? ` of ${session}` : ''}, by ${by}${rep.more ? `; the ${rep.rows.length} with the most listed` : ''}.`,
        next: 'by: op, code, session or host; op: one tool\'s failures; code: one error code\'s; session: a session or task id (or its start) for its own failures one by one.',
      }
    }
    case 'ship': {
      const task = await subjectTask(body, ctx)
      const how = typeof body.how === 'string' && body.how.trim() ? body.how.trim().slice(0, 60) : 'release tool'
      recordShip({ taskId: task, key: `op-${now}`, at: now, how, state: 'done' })
      return { outcome: `Recorded a ship of task ${task} (${how}).`, next: 'Arm a watch on what it changed (usage_watch set) before the task completes.' }
    }
    case 'probe': {
      const n = Math.round(Number(body.chars ?? 40_000))
      if (!Number.isFinite(n) || n < 1 || n > PROBE_MAX) throw new UsageWatchError(400, 'bad_chars', `chars is from 1 to ${PROBE_MAX}.`)
      return { probe: probeFiller(n), chars: n, outcome: `A probe answer of ${n} filler characters (no content), for testing the real-use alarms.` }
    }
    case 'help':
      return { actions: USAGE_WATCH_HELP, outcome: `usage_watch takes ${Object.keys(USAGE_WATCH_HELP).length} actions, each with an example.` }
    default:
      throw new UsageWatchError(400, 'bad_action', 'action is one of set, exempt, get, drop, list, report, errors, ship, probe, help.')
  }
}

/** A watch's targets too quiet to judge, in the answer's words. */
function quietWords(quiet: QuietTarget[]): string {
  const one = (q: QuietTarget) => `${q.target} had ${q.uses} use${q.uses === 1 ? '' : 's'} in the last ${q.days} day${q.days === 1 ? '' : 's'}, about ${q.expected} by its last check (it needs ${q.needs})`
  return `Too quiet to judge: ${quiet.map(one).join('; ')}; at that rate the watch ends "No use" or "Too little use", with nothing judged.`
}

/** Whether real use recorded requests under this route (its parameters' names left out) in the last 7 days. */
function recordedUnder(want: string, now: number): boolean {
  const names = readHourNames(Math.floor((now - 7 * 86_400_000) / 3_600_000) * 3_600_000, 'http')
  const shape = routeShape(want)
  return want.startsWith('/') ? names.some((n) => routeShape(n.slice(n.indexOf(' ') + 1)) === shape) : names.some((n) => routeShape(n) === shape)
}

/**
 * Why a route target names no route this server serves, with the routes it records that look most like
 * it (2026-11-27: watches named routes their servers record under other names, and read "No use").
 */
function routeTargetProblem(target: string, now: number): string {
  const want = target.slice(6)
  const path = want.slice(want.indexOf(' ') + 1)
  const near = nearRoutes(want, now)
  // A plugin's routes have no router template: one is taken once real use has recorded a request to it.
  const plugin = /^\/api\/plugins\//.test(path) ? ' A plugin route is taken once real use has recorded a request to it in the last 7 days.' : ''
  return `"${target.slice(0, 120)}" is no route this server serves, so its watch could never see a use. Name the route as its server records it (route:<METHOD> <template>, the template its router matches)${near.length ? `; recorded lately: ${near.join(', ')}` : ''}.${plugin}`
}
