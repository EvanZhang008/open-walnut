/**
 * A person's message that reached its session WITHOUT this leader (the Mac was away: his host or the
 * cloud companion delivered it), made the task's input when the leader drains the record: what the
 * online send does at send time (phase.ts applySessionPhase 'session:input'). A plugin's program run
 * he wrote to becomes his regular task (inputAdoptsPluginRun), and a task that was complete when he
 * wrote reopens. The words themselves are filed apart (org/delivered-send-filing.ts, the letter's
 * turn); this is the task's side only, and nothing is delivered.
 *
 * Who is a person was judged where the message was taken, by the online rule (send-sent-by.ts
 * routeIsPerson / socketIsPerson), and rides the record as its mark: a plugin job's message, an
 * agent's or an automation's never carries it (personRecord). Every such delivery:
 *   - a host's `delivery` record (a live session)      offline-handover.ts applyDelivery, by its input source
 *   - a host's `resume` record (a stopped session)     offline-handover.ts, through here
 *   - the companion's `session-send-direct`            offline-merge/apply-session-send-direct.ts, through here
 *   - the companion's `inbox-reply-direct` (a letter)  offline-merge/apply-inbox-reply.ts, through here
 * A new carrier fails tests/core/org/thread-follow-up-paths-guard.test.ts until it names its own.
 */
import { log } from '../../logging/index.js'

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
 * `at`: when he sent it, on this leader's clock: a task completed after it stays complete (the record
 * may drain long after), though the run is his all the same. Safe to run twice. Never throws.
 */
export async function personMessageDelivered(input: { sessionId: string; taskId?: string; source?: string; at: number; via: string }): Promise<void> {
  const { sessionId, via, source = PERSON_DELIVERY_SOURCE } = input
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const taskId = input.taskId ?? (await getSessionByClaudeId(sessionId))?.taskId
    if (!taskId) return
    const { getTask } = await import('../task-manager.js')
    const task = await getTask(taskId).catch(() => null)
    if (!task) return
    // A lead that handed its project over is not reopened by a late message (org/retired-lead.ts).
    if (await (await import('../org/retired-lead.js')).retiredLead(taskId)) return
    const { adoptOnInput, applySessionPhase } = await import('../phase.js')
    if (task.phase === 'COMPLETE' && !(Date.parse(task.completed_at ?? '') > input.at)) {
      await applySessionPhase(taskId, 'session:input', via, { sessionId, sendSource: source, reopenTerminal: true })
    } else {
      await adoptOnInput(taskId, source, via, task)
    }
  } catch (err) {
    log.session.warn('a person\'s message delivered without the leader did not reach its task', { sessionId, via, error: err instanceof Error ? err.message : String(err) })
  }
}
