/**
 * A person's message that reached its session WITHOUT this leader (the Mac was away: his host or the
 * cloud companion delivered it), made the task's input when the leader drains the record: what the
 * online send does at send time (phase.ts applySessionPhase 'session:input'). A plugin's program run
 * he wrote to becomes his regular task (inputAdoptsPluginRun), a task that was complete when he wrote
 * reopens, and what it answered him is unread. The words themselves are filed apart
 * (org/delivered-send-filing.ts, the letter's turn); this is the task's side only, and nothing is
 * delivered.
 *
 * Who is a person was judged where the message was taken, by the online rule (send-sent-by.ts
 * routeIsPerson / socketIsPerson), and rides the record as its mark: a plugin job's message, an
 * agent's or an automation's never carries it (personRecord). Every such delivery
 * comes through personMessageDelivered:
 *   - a host's `delivery` record (a live session)      offline-handover.ts applyDelivery
 *   - a host's `resume` record (a stopped session)     offline-handover.ts applyRecord
 *   - the companion's `session-send-direct`            offline-merge/apply-session-send-direct.ts
 *   - the companion's `inbox-reply-direct` (a letter)  offline-merge/apply-inbox-reply.ts
 * A new carrier fails tests/core/org/thread-follow-up-paths-guard.test.ts until it names its own.
 */
import { log } from '../../logging/index.js'
import { phaseTimeOf } from '../task-field-times.js'
import { isProgramRunTask, type Task } from '../types.js'

/** The source such a delivery is the task's input with: the one the leader's route gives a person (routeIsPerson). */
export const PERSON_DELIVERY_SOURCE = 'mobile'

/**
 * A host's record of a message the person sent. `words`: kept only for a person's (offline-host-core.ts
 * deliverHuman), so they say it on a record from a host older than the mark; the oldest records lose
 * them past the host's bound, never the mark.
 */
export function personRecord(r: { person?: unknown; words?: unknown }): boolean {
  return r.person === true || typeof r.words === 'string'
}

/**
 * Whether a close made at `closeAt` stands against what the person last wrote to the task without the
 * leader (`person_wrote`), for a close that drains after his message; personMessageDelivered judges the
 * other order by the same two facts, so either order ends the same:
 *   - one made before he wrote does not: his message reopens a complete task, as online;
 *   - one he made after it does;
 *   - another writer's after it does too, except of a program's run his message took over: whatever
 *     closed it before the leader heard of that message (`took`) did not know he had written.
 */
export function closeStands(task: Pick<Task, 'person_wrote'>, closeAt: number, byPerson: boolean): boolean {
  const wrote = task.person_wrote
  if (!wrote) return true
  if (closeAt <= (Date.parse(wrote.at) || 0)) return false
  return byPerson || !(closeAt < (Date.parse(wrote.took ?? '') || 0))
}

/**
 * `at`: when he sent it, on this leader's clock. What happened to the task after it stands, by the time
 * its phase carries (task-field-times.ts: a replayed write's own, never the drain's), whichever record
 * drains first: a phase it took since is kept, and a task completed since stays complete (closeStands).
 *
 * A session that reads ended here was started for his message on its host, and nobody here heard that
 * turn. Its task is handed back unread at once, never left at work for a look at the session that may
 * not come (one stopped for over a day is looked at by nothing); a turn still running there moves it
 * to work again when the session is attached. A live session's own turn moves its task.
 * Safe to run twice. Never throws.
 */
export async function personMessageDelivered(input: { sessionId: string; taskId?: string; source?: string; at: number; via: string }): Promise<void> {
  const { sessionId, at, via, source = PERSON_DELIVERY_SOURCE } = input
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const record = await getSessionByClaudeId(sessionId)
    const taskId = input.taskId ?? record?.taskId
    if (!taskId) return
    const { getTask, updateTaskRaw } = await import('../task-manager.js')
    const task = await getTask(taskId).catch(() => null)
    if (!task) return
    // A lead that handed its project over is not reopened by a late message (org/retired-lead.ts).
    if (await (await import('../org/retired-lead.js')).retiredLead(taskId)) return
    const { adoptOnInput, applySessionPhase } = await import('../phase.js')
    const { latestEnd } = await import('./turn-ends.js')
    const programs = isProgramRunTask(task)
    // First: a close that drains from here on is judged against it, whatever stops this one half way.
    const took = programs ? new Date().toISOString() : task.person_wrote?.took
    const newest = new Date(Math.max(at, Date.parse(task.person_wrote?.at ?? '') || 0)).toISOString()
    if (newest !== task.person_wrote?.at || took !== task.person_wrote?.took) {
      await updateTaskRaw(taskId, { person_wrote: { at: newest, ...(took ? { took } : {}) } }, { source: via })
    }
    const wrote = { person_wrote: { at: new Date(at).toISOString(), ...(took ? { took } : {}) } }
    const phaseAt = phaseTimeOf(task)
    const heardEnd = (latestEnd(sessionId, record) ?? 0) > at
    // At `at` itself: this message already moved it (its other record, or a drain run again).
    const movedSince = heardEnd || phaseAt >= at
    const ended = record?.process_status === 'stopped' || record?.process_status === 'error'
    const complete = task.phase === 'COMPLETE'
    const hisClose = task.completed_by_person ? Date.parse(task.person_closed_at ?? '') || phaseAt : 0
    const reopens = complete && !closeStands(wrote, phaseAt, false) && !(hisClose && closeStands(wrote, hisClose, true))
    if (reopens || (!complete && ended && !movedSince)) {
      await applySessionPhase(taskId, 'session:input', via, { sessionId, sendSource: source, reopenTerminal: true, at })
      // No session is named: a retry of another turn of it holds nothing back here.
      if (ended || heardEnd) await applySessionPhase(taskId, 'reconciler', via, { newPhase: 'NEED_ACTION', at })
      return
    }
    await adoptOnInput(taskId, source, via, task)
    // Answered before this record drained: a program's run was handed back read (phase.ts
    // readMarkerForPhase), and what it told him is his to read.
    if (!programs || !movedSince) return
    const now = await getTask(taskId).catch(() => null)
    if (now?.phase === 'NEED_ACTION' && !isProgramRunTask(now) && !now.unread) await updateTaskRaw(taskId, { unread: true }, { source: via })
  } catch (err) {
    log.session.warn('a person\'s message delivered without the leader did not reach its task', { sessionId, via, error: err instanceof Error ? err.message : String(err) })
  }
}
