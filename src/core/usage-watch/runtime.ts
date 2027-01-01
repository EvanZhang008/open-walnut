/**
 * The real-use monitor's running parts on the leader: the recorder's minute flush, the watches'
 * check times, and the notes that are due. Started with the server (startRealUse), stopped with
 * it. The Health alarms that read the counters are in usage-alarms.ts.
 */
import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js'
import { log } from '../../logging/index.js'
import { OWN_FAULT_CLASSES, type UsageKind } from './agg.js'
import { badArgShareSince, flushEvents, flushUsage, setWatchedOps, startUsageRecorder, stopUsageRecorder } from './record.js'
import { withoutToolsLine } from './mount-watch.js'
import { wrongCallersLine } from './wrong-callers.js'
import { eventsLine, leadFor, routeUsageAlarm, sendDueNotes, type RouteDeps } from './route.js'
import { usageTargetOf } from '../health-monitor/usage-alarms.js'
import type { RouteAlarmInput, RouteAlarmResult } from '../health-monitor/types.js'
import { REJUDGE_UNKNOWN_MS, faultWords, judgeWatch, leastUses, listWatches, passedOnNoUse, putWatch, rejudgeEnded, type JudgeInputs, type TargetResult, type Watch } from './watches.js'
import { unclaimed } from './reported.js'
import { clause } from '../../utils/format.js'
import { ALL_SETTINGS } from '../page-places.js'

export const NOTE_FROM = 'Walnut: real use'

export async function realUseOn(): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js')
  const { experimentalEnabled } = await import('../experimental.js')
  return experimentalEnabled((await getConfig({ view: true })).experimental, 'real_use_watch')
}

export const routeDeps: RouteDeps = {
  enabled: realUseOn,
  taskInfo: async (id) => {
    const { listTasksByIds } = await import('../task-manager.js')
    const [t] = await listTasksByIds([id]).catch(() => [])
    return t ? { id: t.id, title: t.title, ...(t.project ? { project: t.project } : {}), complete: t.phase === 'COMPLETE' } : null
  },
  leadOf: async (project) => {
    const { isOrgEnabled } = await import('../org/org-enabled.js')
    if (!(await isOrgEnabled())) return null
    const { orgTasks } = await import('../org/org-store.js')
    const { pickLead } = await import('../org/org-tree.js')
    const lead = pickLead(await orgTasks(), project)
    return lead && lead.phase !== 'COMPLETE' ? { id: lead.id, title: lead.title } : null
  },
  deliver: async (taskId, text, rowId) => {
    const { listTasksByIds } = await import('../task-manager.js')
    const [task] = await listTasksByIds([taskId])
    if (!task) return { ok: false, detail: 'the task is gone', gone: true }
    const { getSessionsForTask } = await import('../session-tracker.js')
    const { pickDeliverySession } = await import('../routines/session-target.js')
    const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []))
    if (!target) return { ok: false, detail: `"${task.title}" has no session to tell` }
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
    const { sendMessageToSession } = await import('../session-message-queue.js')
    const { FIX_SEND_SOURCE } = await import('../health-monitor/fix-task.js')
    await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
      kind: 'notification',
      attrs: { from: NOTE_FROM, note: 'a real-use alarm on a change this task shipped or leads' },
      body: text,
    }), { source: FIX_SEND_SOURCE, taskId: task.id, messageId: `qm-usage-${rowId}` })
    return { ok: true, detail: `told "${task.title}"` }
  },
  over: async (alarmId) => (await import('../health-monitor/index.js')).stateIsOver(alarmId),
  fileTask: async (t) => {
    const health = (await import('../health-monitor/index.js')).runningHealthMonitor()
    if (!health) throw new Error('Walnut Health is not running')
    return health.fileUntold(t)
  },
}

/**
 * The problem events an alarm counts, so its note names their codes. Every kind it counts, read from
 * the rule the counter counts by: 2026-12-24, five browser calls that timed out rang "5 errors in the
 * last 1 h" with no code, since only `error` events were read and a timeout is one of its own.
 */
const PROBLEMS_OF: Record<string, readonly string[]> = {
  'usage.cut': ['cut'], 'usage.errors': OWN_FAULT_CLASSES, 'usage.errors.watched': OWN_FAULT_CLASSES, 'usage.mount': OWN_FAULT_CLASSES,
  'usage.bad_args': ['bad_args'], 'usage.slow': ['slow'], 'usage.server_errors': ['server_error'],
}

/** A share's alarm (a percentage, not a count) reads its codes from this many of the last day's events, the time its share is of. */
const SHARE_EVENTS = 20
/** The alarm is judged up to a few minutes after its period ended. */
const PERIOD_SLACK_MS = 5 * 60_000

/** An alarm's line: its count, what the calls it counted failed with, and for calls made wrong, who made them. */
export function alarmLine(input: Pick<RouteAlarmInput, 'def' | 'inst'>, target: { kind: UsageKind; name: string }, now = Date.now()): string {
  const { def, inst } = input
  const share = def.unit.startsWith('%')
  const span = share ? '24 h' : def.periodMin >= 60 ? `${def.periodMin / 60} h` : `${def.periodMin} min`
  const counted = `${inst.value ?? '?'} ${unitFor(def.unit, inst.value)} in the last ${span}`
  const read = share
    ? { counted: SHARE_EVENTS, since: badArgShareSince(now), sample: true }
    : { counted: Math.round(inst.value ?? 1), since: now - def.periodMin * 60_000 - PERIOD_SLACK_MS }
  // The last minute's calls are in the count and not on disk yet.
  flushEvents()
  const detail = eventsLine(target.kind, target.name, PROBLEMS_OF[inst.defId] ?? [], read)
  const callers = inst.defId === 'usage.bad_args' ? wrongCallersLine(target.name, read.since) : inst.defId === 'usage.mount' ? withoutToolsLine(read.since) : null
  return `${[counted, ...(detail ? [clause(detail)] : []), ...(callers ? [callers] : [])].join('; ')}.`
}

/** An alarm's unit for its count: one "confirmed cut", "error in 6 h"; a share stays as it is. */
export function unitFor(unit: string, value: number | null | undefined): string {
  return value === 1 && !unit.startsWith('%') ? unit.replace(/s(?=$| in )/, '') : unit
}

/** Walnut Health's `route` action for a real-use alarm (health-monitor/index.ts). */
export async function routeHealthAlarm(input: RouteAlarmInput): Promise<RouteAlarmResult> {
  const { def, inst } = input
  const target = usageTargetOf(inst.defId, inst.labels)
  if (!target) return { handled: false, fallback: false, detail: 'not a real-use alarm' }
  return routeUsageAlarm({
    alarmId: inst.id, since: inst.since, title: def.title, kind: target.kind, name: target.name,
    line: () => alarmLine(input, target),
  }, routeDeps)
}

/** Page use's visits by the day (core/page-visits.ts), for a page target's hours before its rows were kept. */
export async function judgeInputs(): Promise<JudgeInputs> {
  try {
    const { readVisits } = await import('../page-visits.js')
    const visits = await readVisits()
    // Every Settings pane at once (page:settings) sums the panes' days.
    const allSettings = (): Record<string, number> | undefined => {
      const out: Record<string, number> = {}
      for (const [k, v] of Object.entries(visits.keys)) if (k.startsWith(ALL_SETTINGS)) for (const [d, n] of Object.entries(v.days)) out[d] = (out[d] ?? 0) + n
      return Object.keys(out).length ? out : undefined
    }
    return { visitDays: (key) => (key === ALL_SETTINGS ? allSettings() : visits.keys[key]?.days) }
  } catch (err) {
    log.obs.warn('usage watch: page visits unreadable', { error: err instanceof Error ? err.message : String(err) })
    return {}
  }
}

/**
 * Each watch is judged on the server's loop (its rows read and summed at once): between two, the
 * loop answers what waits, so a batch of watches never holds it as one (2026-11-27: the boot's
 * 67 watches judged back to back held the Mac's server 2.5 to 3.2 s at every start).
 */
const nextWatch = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** A watch's check time came: judge it, keep the verdict, tell whoever still owns it. */
export async function checkDueWatches(now = Date.now()): Promise<void> {
  const due = listWatches({ states: ['watching'] }).filter((w) => w.checkAt <= now)
  const inputs = due.length ? await judgeInputs() : {}
  for (const w of due) {
    await nextWatch()
    const v = judgeWatch(w, now, inputs)
    if (v.state === 'extended') {
      putWatch({ ...w, extended: true, checkAt: now + (w.checkAt - w.createdAt), result: v.results })
      continue
    }
    // Its failures are claimed (reported.ts) only once its verdict reached someone: kept unclaimed till
    // then. A verdict judged while this one is being told may count the same failure again: telling
    // twice is the lesser fault than claiming a failure nobody heard of.
    const done: Watch = { ...w, state: v.state, checkedAt: now, result: unclaimed(v.results) }
    putWatch(done)
    log.obs.info('usage watch: checked', { watch: w.id, taskId: w.taskId, state: v.state })
    if (!(await routeDeps.enabled())) continue
    const told = await tellVerdict(done, v.summary).catch((err) => `not told: ${err instanceof Error ? err.message : String(err)}`)
    putWatch({ ...done, result: v.results, told })
  }
}

let rejudged = false

/**
 * Once a server start: watches that ended Unknown in the last week, or passed with a target of no use,
 * or ended short on a page or route target of no use, judged again (watches.ts rejudgeEnded, passedOnNoUse). A new verdict on an Unknown is kept and told as a fresh one
 * is, and so is a failure of one that had too little use. One that had passed is kept quietly: its owner was told Nothing to do, and a lead hearing of
 * every page watch at once would be noise; the Real Use page shows it. One reading as before is left.
 */
export async function rejudgeEndedWatches(now = Date.now()): Promise<void> {
  if (rejudged) return
  rejudged = true
  const recent = listWatches({ states: ['unknown', 'passed', 'too_little_use'], limit: 2_000 })
    .filter((w) => (w.checkedAt ?? 0) >= now - REJUDGE_UNKNOWN_MS && (w.state === 'unknown' || passedOnNoUse(w)))
  const inputs = recent.length ? await judgeInputs() : {}
  for (const w of recent) {
    await nextWatch()
    const v = rejudgeEnded(w, inputs)
    if (!v) continue
    // Read as before (each start judges the ones still short again): nothing to keep.
    const uses = (r: { results?: Array<{ uses: number }>; result?: Array<{ uses: number }> }) => JSON.stringify((r.results ?? r.result ?? []).map((x) => x.uses))
    if (v.state === w.state && uses(v) === uses(w)) continue
    // Kept quietly (it had passed): its `told` is the first verdict's, so a failure it finds now claims nothing.
    const done: Watch = { ...w, state: v.state, result: unclaimed(v.results) }
    putWatch(done)
    log.obs.info('usage watch: judged again', { watch: w.id, taskId: w.taskId, was: w.state, state: v.state })
    // Too little use told nobody (nothingToTell), so a failure found now is news.
    if (w.state !== 'unknown' && !(w.state === 'too_little_use' && v.state === 'failed')) continue
    if (!(await routeDeps.enabled())) continue
    const summary = `Judged again (${w.state === 'unknown' ? "it had read Unknown, the machine's sleep counted as time not recorded" : 'it had read Too little use'}): ${v.summary}`
    // Its own row id: the Unknown one may still wait in a queue, and a queue keeps one line per id.
    const told = await tellVerdict(done, summary, { rowId: `${w.id}-rejudged`, toldBefore: w.told }).catch((err) => `not told: ${err instanceof Error ? err.message : String(err)}`)
    putWatch({ ...done, result: v.results, told })
  }
}

type Judged = Pick<Watch, 'state' | 'result'> & Partial<Pick<Watch, 'checks'>>

/**
 * The targets of a watch with too little use that failed by Walnut's own fault and had too few uses to
 * judge by. A target with enough was judged: its failures were within its limit, as on a watch that passed.
 */
function unjudgedFaults(w: Judged): TargetResult[] {
  return (w.result ?? []).filter((r) => r.faults && r.uses < leastUses(w.checks ?? {}, r.target))
}

/**
 * A verdict nobody is woken for: too little use, and Walnut itself failed on nothing that was left
 * unjudged. There is nothing to do about it, and each one told is a turn of its own. A refusal by design
 * or a caller's wrong argument is no failure, however new its code (2026-12-27 to 2027-01-01: most of
 * those told named a code such as self_send, and nothing was wrong). The Real Use page and
 * `usage_watch get` show it.
 */
export function nothingToTell(w: Judged): boolean {
  return w.state === 'too_little_use' && !unjudgedFaults(w).length
}

/**
 * What a verdict asks of its task. Too little use judged nothing: with nothing failed it names nothing to
 * fix, since the same targets again would end the same (2026-11-28: such verdicts told tasks to fix,
 * ship and arm again); a failure of Walnut's own in it is still one to look at.
 */
export function nextOfVerdict(w: Judged): string {
  if (w.state === 'passed') return 'Nothing to do.'
  if (nothingToTell(w)) return 'No failure was seen and nothing was judged: real use was too quiet. If the change still needs a verdict, arm a new watch on where its use goes (the op:<tool> that runs it, the page that calls it): usage_watch set says how much use each target had last week. Else nothing to do.'
  if (w.state === 'too_little_use') return `Real use was too quiet to judge, yet Walnut itself failed: ${unjudgedFaults(w).map((r) => `${r.target} ${faultWords(r.faults!)} in ${r.uses} use${r.uses === 1 ? '' : 's'}`).join(' · ')}. Fix it when it is this change's.`
  return 'Next: look at Settings › Diagnostics › Real Use (or usage_watch {"action":"report","target":"<target>"}), fix what it names, ship, and arm a new watch.'
}

/**
 * The verdict to its task while open, else (unless it passed) to its project's lead. A verdict judged
 * again that passed (`toldBefore`: who heard the first) still reaches the lead the Unknown went to: it
 * may be acting on an Unknown that was not one.
 */
async function tellVerdict(w: Watch, summary: string, again: { rowId: string; toldBefore?: string } | null = null): Promise<string> {
  // One that corrects an Unknown somebody was told is told all the same: they may be acting on it.
  if (nothingToTell(w) && !again) return 'kept on the Real Use page: too little use, nothing failed'
  const task = await routeDeps.taskInfo(w.taskId)
  const rowId = again?.rowId ?? `${w.id}-verdict`
  const text = [
    `Real use: your watch ${w.id} on ${w.targets.join(', ')} ended. ${summary}.`,
    nextOfVerdict(w),
  ].join('\n')
  if (task && !task.complete) {
    const r = await routeDeps.deliver(task.id, text, rowId)
    return r.ok ? task.id : `not told: ${r.detail}`
  }
  const earlier = again?.toldBefore
  if (w.state === 'passed' && earlier && earlier !== w.taskId && !/\s/.test(earlier) && !(await routeDeps.taskInfo(earlier))?.complete) {
    const r = await routeDeps.deliver(earlier, `${text}\n"${task?.title ?? w.taskId}" (${w.taskId}) set it and is complete: its earlier Unknown needs nothing.`, rowId)
    return r.ok ? earlier : `not told: ${r.detail}`
  }
  if (w.state === 'passed') return 'passed; its task is complete'
  const lead = await leadFor(task?.project, routeDeps)
  if (!lead) return 'not told: its task is complete and no lead'
  const r = await routeDeps.deliver(lead.id, `${text}\n"${task?.title ?? w.taskId}" (${w.taskId}) set it and is complete: ${nothingToTell(w) ? 'reopen it (task_send force:true and a reason) only if the change still needs a verdict.' : 'reopen it with task_send force:true and a reason, or hand it on.'}`, rowId)
  return r.ok ? lead.id : `not told: ${r.detail}`
}

let timer: ReturnType<typeof setInterval> | null = null
let beat: WatchLoop | null = null
let busy = false

const CLOSE_SUBSCRIBER = 'usage-watch-close'

export function startRealUse(): void {
  startUsageRecorder()
  // The MCP tools each session called, kept over a restart for its next compaction (sessions/loaded-tools.ts).
  void Promise.all([import('../sessions/loaded-tools.js'), import('../../constants.js'), import('node:path'), import('../sessions/loaded-tools-record.js')])
    .then(([m, c, path, rec]) => { m.setRowWriter(rec.writeToolsOnRecord); return m.startLoadedToolsStore(path.join(c.WALNUT_HOME, 'cache', 'loaded-tools.json')) }).catch(() => {})
  if (timer) return
  // A shipped task closed with no watch, whoever closed it: the gap is recorded.
  void import('../event-bus.js').then(({ bus, EventNames }) => {
    bus.subscribe(CLOSE_SUBSCRIBER, (event) => {
      const task = (event.data as { task?: { id?: string; phase?: string } } | undefined)?.task
      if (!task?.id || task.phase !== 'COMPLETE') return
      const id = task.id
      void (async () => {
        if (!(await realUseOn())) return
        const { noteClosedUnwatched } = await import('./closed-unwatched.js')
        const w = noteClosedUnwatched(id)
        if (w) log.task.info('real use: a shipped task closed with no watch', { taskId: id, watch: w.id })
      })().catch(() => { /* a record, never a failure */ })
    }, { global: true, interest: [EventNames.TASK_UPDATED, EventNames.TASK_COMPLETED] })
  }).catch(() => { /* no bus in this process */ })
  beat = watchLoop('real-use', 60_000)
  timer = setInterval(() => {
    if (busy) return
    busy = true
    beat?.tick(async () => {
      try {
        setWatchedOps(listWatches({ states: ['watching'] }).flatMap((w) => w.targets.filter((t) => t.startsWith('op:')).map((t) => t.slice(3))))
        await rejudgeEndedWatches()
        await checkDueWatches()
        await sendDueNotes(routeDeps)
      } catch (err) {
        loopFailed('real-use', err)
        log.obs.warn('usage watch: tick failed', { error: err instanceof Error ? err.message : String(err) })
      } finally { busy = false }
    })
  }, 60_000)
  timer.unref?.()
}

/** Stops at once; the promise ends once the loaded-tools store's last save did, so a stop that tracks it waits for that write. */
export function stopRealUse(): Promise<void> {
  if (timer) clearInterval(timer)
  timer = null
  beat?.stop()
  rejudged = false
  void import('../event-bus.js').then(({ bus }) => bus.unsubscribe(CLOSE_SUBSCRIBER)).catch(() => { /* never subscribed */ })
  stopUsageRecorder()
  return import('../sessions/loaded-tools.js').then((m) => m.stopLoadedToolsStore()).catch(() => {})
}

export { flushUsage }
