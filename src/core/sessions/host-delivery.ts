/**
 * A message another task (or a program's own job) sent that a host delivered WITHOUT this leader, made
 * its target task's input when the leader drains the host's record: what the online send does at send
 * time (phase.ts applySessionPhase 'session:input', reopenTerminal). The person's own goes through
 * person-delivery.ts personMessageDelivered; both follow one rule, by when the message was SENT:
 *   - a complete task it was sent to reopens, and a wait the person set ends;
 *   - a close, or the person's own park, made after it stands: whoever made it could know of the message;
 *   - into an open task it moves no phase, but its time is kept (task-field-times.ts phaseAskedAt), so a
 *     close or a park made BEFORE it that drains later does not hide it.
 * 2026-12-25: such a message counted from the moment it was drained, and only into a complete task, so
 * one older than his close undid the close, and one newer was hidden under a close that drained after it.
 *
 * A wait the person did not set is left as it is, in every order. A session may park its task only on
 * something outside it waits for (outside-wait.ts admitSessionPark), and online that wait comes back once
 * the message's turn ends (task-wait-resume.ts); its host's copy read Waiting all along.
 */
import { WaitsApart } from '../offline-merge/patch-check.js'
import { HELD_PHASES } from '../phase-order.js'
import { askedFieldTimes, phaseTimeOf } from '../task-field-times.js'
import type { Task } from '../types.js'
import { log } from '../../logging/index.js'

/**
 * A host's own notice that a request settled, to the session that had asked (offline-host-core.ts): it is
 * recorded as a delivery from the one asked. Online that is Walnut's word ('walnut-notify'), which asks
 * for nothing and reopens no task.
 */
export async function isSettleNotice(record: { reply?: boolean; requestId?: string; toSessionId: string }): Promise<boolean> {
  if (record.reply || !record.requestId) return false
  const { getSessionRequest } = await import('../session-requests.js')
  const row = await getSessionRequest(record.requestId)
  return !!row && row.fromSessionId === record.toSessionId && row.toSessionId !== record.toSessionId
}

/**
 * Whether a message sent at `at` takes the task out of the phase it is in (`person_parked_at` is kept only while
 * it is parked). `since`: when the person made a close or a park that the message ended; a wait from before it is
 * over too.
 */
function movedBy(task: Task, at: number, since = 0): boolean {
  return (task.phase === 'COMPLETE' || !!task.person_parked_at || (HELD_PHASES.has(task.phase) && phaseTimeOf(task) < since)) && phaseTimeOf(task) < at
}

/**
 * `at`: when it was sent, on this leader's clock. `source`: whose it is (phase.ts OFFLINE_PEER_DELIVERY_SOURCE,
 * PROGRAM_RUN_SEND_SOURCE), which also decides whose task it is from now on (adoptOnInput). Safe to run
 * twice. `since`: movedBy. Throws when a store error kept it from the task, so its record waits for a retry; a
 * task that changed under every try throws WaitsApart, so the records behind it do not wait with it.
 */
export async function taskMessageDelivered(input: { task: Task; sessionId: string; source: string; at: number; via: string; since?: number }): Promise<void> {
  const { task, sessionId, source, at, via, since } = input
  const { adoptOnInput, applySessionPhase } = await import('../phase.js')
  const { updateTaskRaw } = await import('../task-manager.js')
  const landed = (r: { failed?: true } | undefined): void => { if (r?.failed) throw new Error('a message a host delivered could not be made its task\'s input') }
  // Judged on the row inside the write, never on `task`: the companion's journal drains beside this
  // host's, so his close or park may land in between (2026-12-25: a park did, and the wait never ended).
  for (let round = 0; ; round++) {
    // Nothing of it is kept yet: its record waits for a retry.
    if (round === 3) throw new WaitsApart('a message a host delivered: its task changed under every try to make it the input')
    let moves = false
    await updateTaskRaw(task.id, (cur) => {
      moves = movedBy(cur as Task, at, since)
      const field_at = moves ? null : askedFieldTimes(cur, at)
      return field_at && { field_at }
    }, { source: via })
    if (!moves) break
    const moved = await applySessionPhase(task.id, 'session:input', source, { sessionId, reopenTerminal: true, at, shouldApply: (cur) => movedBy(cur as Task, at, since) })
    landed(moved)
    if (!moved.changed) continue
    // The turn it started is over already, heard or not: nothing else would hand the task back.
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const { latestEnd } = await import('./turn-ends.js')
    const rec = await getSessionByClaudeId(sessionId)
    if (rec?.process_status === 'stopped' || rec?.process_status === 'error' || (latestEnd(sessionId, rec) ?? 0) > at) {
      landed(await applySessionPhase(task.id, 'reconciler', via, { newPhase: 'NEED_ACTION', at, shouldApply: (cur) => cur.phase === 'IN_PROGRESS' && phaseTimeOf(cur) === at }))
    }
    return
  }
  log.session.debug('a message a host delivered: its time is kept, the task keeps its phase', { taskId: task.id, sessionId, at: new Date(at).toISOString() })
  await adoptOnInput(task.id, source, via, task)
}
