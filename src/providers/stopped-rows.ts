/**
 * Where a Stop puts the messages it kept from a session, whatever the engine: the person's own words typed on the web
 * go back to their composer; every other message (the phone's, which takes nothing back, another task's, a trigger's)
 * stays in the queue as not sent, with its Retry. A message is never just dropped.
 */
import { bus, EventNames } from '../core/event-bus.js'
import { isPhoneMessageId, STOP_PARKED_REASON } from '../core/relay-fates.js'
import { getQueue, parkIfQueued } from '../core/session-message-queue.js'
import { removeTaken } from '../core/session-queue-lines.js'
import { inputsTakenBack } from '../core/sessions/person-input-stamp.js'
import { keepStoreWork } from '../lib/kept-work.js'

export interface ReturnedLine { message: string; messageId: string; asSent?: string }

/** Hand these words back to the composer of every page that shows the session. */
export function giveBackToComposer(sessionId: string, lines: ReturnedLine[]): void {
  if (lines.length === 0) return
  void keepStoreWork(inputsTakenBack(sessionId, lines.map((l) => l.messageId)))
  bus.emit(EventNames.SESSION_QUEUED_CANCELLED, {
    sessionId,
    messageIds: lines.map((l) => l.messageId),
    messages: lines.map((l) => l.message),
    ...(lines.some((l) => l.asSent !== undefined) ? { asSent: lines.map((l) => l.asSent ?? null) } : {}),
  }, ['web-ui'], { source: 'session-runner' })
}

/** Messages no engine had read when the Stop came. Answers those that stay in the queue. */
export async function setStoppedRowsAside(sessionId: string, ids: readonly string[]): Promise<{ parked: string[] }> {
  const rows = (await getQueue(sessionId)).filter((m) => ids.includes(m.id) && m.status !== 'parked').map((m) => ({ ...m, sessionId }))
  const back = rows.filter((m) => m.sentBy === 'person' && !isPhoneMessageId(m.id))
  const parked = await parkIfQueued(rows.filter((m) => !back.includes(m)), STOP_PARKED_REASON)
  const gone = await removeTaken(sessionId, back.map((m) => m.id), { ran: false, rows: back })
  giveBackToComposer(sessionId, gone.map((m) => ({ message: m.message, messageId: m.id, ...(m.asSent !== undefined ? { asSent: m.asSent } : {}) })))
  return { parked: parked.map((m) => m.id) }
}
