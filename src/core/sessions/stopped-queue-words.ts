/**
 * What a reader is told of a queued message a stop set aside: who stopped the session, and why.
 *
 * The row itself keeps STOP_PARKED_REASON whoever asked: that text is the mark every version of Walnut,
 * on every host, compares to know a stop's row. Who stopped it is on the session's record (end-cause.ts),
 * so it is said here, where a row is shown. A record that no longer says (the session was started again,
 * or a later stop took the place of the one that set the row aside) gives no name.
 */
import type { SessionRecord } from '../types.js'
import { STOP_PARKED_REASON } from '../relay-fates.js'
import { endReadsAsPersons, isPersonsEnd, UNKNOWN_ASKER, type EndCause, type EndWhy } from './end-cause.js'

const WHY_WORDS: Readonly<Record<EndWhy, string>> = {
  asked: '',
  team_stopped: ' with its team',
  task_completed: ' because its task was completed',
  task_deleted: ' because its task was deleted',
  session_replaced: ' because another session took its place',
  start_failed: ' because its start failed',
  turn_stopped: ' to stop its running turn',
  history_rewritten: ' to change its conversation',
  chat_cleared: ' because its chat was cleared',
  side_thread_ended: ' because its side thread ended',
  subagent_ended: ' because the subagent ended',
  ai_run_ended: ' because its run was over',
  archived: ' because it was archived',
  service_moved: ' because its host\'s Walnut server took it over',
  unknown: '',
}

const RETRY = '; retry explicitly to send'

type StoppedRow = { status?: string; parkedReason?: string; parkedAt?: string }
type EndedRecord = Pick<SessionRecord, 'personStop' | 'stopRequest' | 'endCause' | 'status_reason' | 'status_changed_by' | 'process_status'>

/** The stop on the record that set `row` aside, or undefined when the record does not say. */
function causeFor(row: StoppedRow, record: EndedRecord): EndCause | 'person' | undefined {
  const asked = record.stopRequest
  // Set aside before this stop was asked for: an earlier one did it.
  if (asked && row.parkedAt && row.parkedAt < asked.requestedAt && !record.personStop) return undefined
  if (asked?.state === 'pending' && asked.by) return { by: asked.by, why: asked.why ?? 'unknown' }
  if (record.personStop && record.personStop.by !== 'unknown') return 'person'
  if (record.process_status !== 'stopped') return undefined
  return record.endCause ?? (endReadsAsPersons(record) ? 'person' : undefined)
}

/** The words for `row`, set aside by a stop. `titleOf`: a task's title, for a stop another task asked for. */
export function stoppedRowWords(row: StoppedRow, record: EndedRecord | null | undefined, titleOf: (taskId: string) => string | undefined = () => undefined): string {
  const cause = record ? causeFor(row, record) : undefined
  if (!cause || (cause !== 'person' && cause.by === UNKNOWN_ASKER)) return `Session stopped${RETRY}`
  if (cause === 'person' || isPersonsEnd(cause)) return STOP_PARKED_REASON
  const title = cause.by.startsWith('task:') ? titleOf(cause.by.slice('task:'.length)) : undefined
  const who = cause.by === 'walnut' || cause.by === 'task_completed' ? 'Walnut'
    : title ? `the task "${title}"`
      : cause.by.startsWith('task:') ? 'another task' : 'an agent'
  return `Session stopped by ${who}${WHY_WORDS[cause.why] ?? ''}${RETRY}`
}

/** `rows` of one session as a reader sees them: a row a stop set aside says who stopped the session. */
export async function withStopWords<T extends StoppedRow>(rows: T[], sessionId: string): Promise<T[]> {
  const set = (r: T): boolean => r.status === 'parked' && r.parkedReason === STOP_PARKED_REASON
  if (!rows.some(set)) return rows
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  const by = record?.endCause?.by ?? record?.stopRequest?.by
  const taskId = by?.startsWith('task:') ? by.slice('task:'.length) : undefined
  const title = taskId ? await import('../task-manager.js').then((m) => m.getTask(taskId)).then((t) => t?.title, () => undefined) : undefined
  return rows.map((r) => (set(r) ? { ...r, parkedReason: stoppedRowWords(r, record, (id) => (id === taskId ? title : undefined)) } : r))
}
