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
 * Its row in the delivery ledger says it was the person's, by the message id each carrier must name
 * (delivery-ledger-one.ts recordPersonSentAway).
 * A new carrier fails tests/core/org/thread-follow-up-paths-guard.test.ts until it names its own.
 */
import type { PersonSendReached } from './delivery-ledger-one.js'
import { HELD_PHASES } from '../phase-order.js'
import { phaseAskedAt, phaseTimeOf } from '../task-field-times.js'
import { isProgramRunTask, type Task } from '../types.js'
import { reportAsksOwn } from '../user-ask-park.js'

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
 *   - another writer's after it does too, except of a program's run his message took over, or of any task
 *     when the message itself waited for the leader (wroteLate): whatever closed it before the leader
 *     heard of that message (`took`) did not know he had written.
 * What the leader heard itself undoes an earlier close too: a phase somebody picked since, his message or
 * another task's (task-field-times.ts phaseAskedAt).
 */
export function closeStands(task: Pick<Task, 'person_wrote' | 'field_at'>, closeAt: number, byPerson: boolean): boolean {
  if (closeAt <= phaseAskedAt(task)) return false
  const wrote = task.person_wrote
  if (!wrote) return true
  if (closeAt <= (Date.parse(wrote.at) || 0)) return false
  return byPerson || !(closeAt < (Date.parse(wrote.took ?? '') || 0))
}

/** Whether the close the person themselves made of a task that reads complete was made after `at`, when they wrote. */
export function hisCloseStands(task: Pick<Task, 'completed_by_person' | 'person_closed_at' | 'field_at' | 'phase_changed_at' | 'completed_at' | 'updated_at' | 'created_at'>, at: number): boolean {
  return !!task.completed_by_person && (Date.parse(task.person_closed_at ?? '') || phaseTimeOf(task)) > at
}

/** Whether what they made of the task themselves, a close or a park, came after `at`, when they wrote. `person_parked_at` is kept only while the task is parked. */
export function hisChoiceStands(task: Parameters<typeof hisCloseStands>[0] & Pick<Task, 'phase' | 'person_parked_at'>, at: number): boolean {
  return task.phase === 'COMPLETE' ? hisCloseStands(task, at) : (Date.parse(task.person_parked_at ?? '') || 0) > at
}

/**
 * What becomes of their own park made at `parkAt` while no leader answered, against the row it drains
 * into, as online: the end of a turn, a failure, an older wait's clock leave a parked task alone
 * ('over'); their later message, a later ask for the task, and what the task has asked them since (a
 * prompt: `promptAt`, its report) take it out ('drop'). 'merge': no such clock is kept, or the task is
 * parked or complete already: the newer write wins (offline-merge/task-fields.ts).
 */
export function hisParkMeets(task: Pick<Task, 'phase' | 'person_wrote' | 'field_at' | 'status_report'>, parkAt: number, promptAt: number): 'over' | 'drop' | 'merge' {
  const asked = phaseAskedAt(task)
  if (parkAt <= asked || parkAt <= (Date.parse(task.person_wrote?.at ?? '') || 0)) return 'drop'
  if (!asked || HELD_PHASES.has(task.phase) || task.phase === 'COMPLETE') return 'merge'
  const report = task.status_report
  const reportAt = reportAsksOwn(report) ? Date.parse(report?.turn_ended_at ?? '') || 0 : 0
  return Math.max(promptAt, reportAt) > parkAt ? 'drop' : 'over'
}

/**
 * `person_wrote` for a message of theirs that waited for this server and is delivered only now, sent at
 * `at`: nobody who closed the task before now knew of it, so of the closes after it only their own stands.
 */
export function wroteLate(task: Pick<Task, 'person_wrote'>, at: number): NonNullable<Task['person_wrote']> {
  return { at: new Date(Math.max(at, Date.parse(task.person_wrote?.at ?? '') || 0)).toISOString(), took: new Date().toISOString() }
}

/** What a session hears of its close that does not stand (closeStands). */
export function whyCloseFell(task: Pick<Task, 'person_wrote' | 'field_at'>, closeAt: number): string {
  return closeStands({ person_wrote: task.person_wrote }, closeAt, false)
    ? 'somebody asked for this task again after that close (a message or a new phase), so it stays open; close it again once that is answered'
    : 'the user wrote to this task while the Walnut server was away, so it stays open for them; close it again once their message is answered'
}

/** Throws when a write of his message's side failed (a skip by a rule is no failure): its record is retried. */
function landed(write: { failed?: boolean }): void {
  if (write.failed) throw new Error('the message the person sent while no leader answered could not be made its task\'s input')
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
 * Safe to run twice. Throws when a store error kept any of it from the task: the record then waits for
 * its retry like every record the leader could not apply (offline-handover.ts), never acked without it.
 */
export async function personMessageDelivered(input: { sessionId: string; taskId?: string; source?: string; at: number; via: string; messageId: string | undefined; reached: PersonSendReached; /** The machine whose clock `at` comes from (offline-merge/host-clock.ts). */ clock?: string }): Promise<void> {
  const { recordPersonSentAway } = await import('./delivery-ledger-one.js')
  await recordPersonSentAway({ id: input.messageId, sessionId: input.sessionId, ...(input.taskId ? { taskId: input.taskId } : {}), source: input.source ?? PERSON_DELIVERY_SOURCE, at: input.at, via: input.via, reached: input.reached })
  await (await import('./away-work.js')).noteWorkGiven(input.sessionId, input.at, input.clock)
  // They spoke to a session they had stopped, by a way this server did not see (person-stop.ts).
  const { endPersonStop, personStopNow } = await import('./person-stop.js')
  const stop = await personStopNow(input.sessionId)
  if (stop && input.at > Date.parse(stop.at)) await endPersonStop(input.sessionId, `a message delivered without this server (${input.via})`)
  const { sessionId, at, via, source = PERSON_DELIVERY_SOURCE } = input
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId)
  const taskId = input.taskId ?? record?.taskId
  if (!taskId) return
  const { getTask, updateTaskRaw } = await import('../task-manager.js')
  // A task that is gone has nothing to tell; a store that cannot be read is an error.
  const read = (): Promise<Task | null> => getTask(taskId).catch((err: unknown) => {
    if (err instanceof Error && err.message.includes('No task found')) return null
    throw err
  })
  let task = await read()
  if (!task) return
  // A lead that handed its project over is not reopened by a late message (org/retired-lead.ts).
  if (await (await import('../org/retired-lead.js')).retiredLead(taskId)) return
  const { adoptOnInput, applySessionPhase } = await import('../phase.js')
  const { latestEnd } = await import('./turn-ends.js')
  const heardEnd = (latestEnd(sessionId, record) ?? 0) > at
  // First: a close that drains from here on is judged against it, whatever stops this one half way. By the
  // row as it is now: another message of his may land beside this one (wroteLate), or his own close or park,
  // drained from another journal; the rest judges by that same row.
  let took: string | undefined
  let phaseAt = 0
  let movedSince = heardEnd
  await updateTaskRaw(taskId, (cur) => {
    task = { ...cur }
    phaseAt = phaseTimeOf(cur)
    // At `at` itself: this message already moved it (its other record, or a drain run again).
    movedSince = heardEnd || phaseAt >= at
    const programs = isProgramRunTask(cur)
    took = cur.person_wrote?.took ?? (programs ? new Date().toISOString() : undefined)
    const newest = new Date(Math.max(at, Date.parse(cur.person_wrote?.at ?? '') || 0)).toISOString()
    // Answered before this record drained: a program's run was handed back read (phase.ts
    // readMarkerForPhase), and what it told him is his to read.
    const toRead = programs && movedSince && cur.phase === 'NEED_ACTION' && !cur.unread
    if (!toRead && newest === cur.person_wrote?.at && took === cur.person_wrote?.took) return null
    return { person_wrote: { at: newest, ...(took ? { took } : {}) }, ...(toRead ? { unread: true } : {}) }
  }, { source: via })
  const wrote = { person_wrote: { at: new Date(at).toISOString(), ...(took ? { took } : {}) } }
  const ended = record?.process_status === 'stopped' || record?.process_status === 'error'
  const complete = task.phase === 'COMPLETE'
  // Asked again inside each write below: a later close or park of his may drain from another journal in between.
  const before = (cur: Readonly<Task>): boolean => !hisChoiceStands(cur, at) && (cur.phase !== 'COMPLETE' || !closeStands(wrote, phaseTimeOf(cur), false))
  const reopens = complete && before(task)
  // A try before this one that stopped between the two phase writes left it at work at `at`.
  const halfDone = ended && task.phase === 'IN_PROGRESS' && phaseAt === at
  // Parked before he wrote: his message ends the wait, as online.
  const unparks = HELD_PHASES.has(task.phase) && phaseAt < at
  if (reopens || halfDone || unparks || (!complete && ended && !movedSince)) {
    landed(await applySessionPhase(taskId, 'session:input', via, { sessionId, sendSource: source, reopenTerminal: true, at, shouldApply: before }))
    // No session is named: a retry of another turn of it holds nothing back here.
    if (ended || heardEnd) landed(await applySessionPhase(taskId, 'reconciler', via, { newPhase: 'NEED_ACTION', at, shouldApply: before }))
  } else {
    await adoptOnInput(taskId, source, via, task)
  }
  const now = await read()
  if (!now) return
  // The adoption logs a store error and goes on: a run his message did not take over says so itself.
  landed({ failed: isProgramRunTask(now) })
}
