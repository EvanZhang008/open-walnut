/**
 * When a session has the person's message: what a voice client waits for before it says the quick
 * acknowledgement (voice-ack.ts), since that sentence says the message is being worked on.
 *
 * The web hears `session:messages-delivered` itself. The phone's session stream does not carry it, so
 * `POST /api/v1/voice/ack` with a `sessionId` answers only once the session has the message:
 *   - `messageId`: that queued message was written to the session (or the session read it);
 *   - none: the message that started the session. The start carries it and no queue row does, so neither
 *     event above names it (in two weeks of real starts, 0 of 659 did): the start's own commit tells
 *     (`noteStartHasIt`), which runs once the process is up with that message in its input.
 *
 * A message whose own text still asks the session for a first sentence is never one of them: an
 * older companion takes the phone's send itself and does not know `voiceAcked`, so the person would
 * hear two (`saysItsOwn`).
 *
 * Both facts reach the leader for a session on any host (they are channel facts the delivery ledger
 * records too). What was seen lately is kept in memory, since the fact can come before the question.
 */

import { bus, eventData, EventNames } from '../event-bus.js'
import { parseHinted } from '../hints/hint-format.js'
import { VOICE_ACKED_ARG } from './voice-reply.js'

/** The longest an acknowledgement is held: later than this it is no use to the person. */
export const ACK_HOLD_MS = 8_000
/** Longer than any client asks after: a start or a send, and the question right beside it. */
const KEEP_MS = 60_000
const KEPT_MAX = 2_000
const SUBSCRIBER = 'voice-ack-hold'

/** Message ids, and `session:<id>` for a session that read a line, with when. Oldest first. */
const reached = new Map<string, number>()
const waiting = new Map<string, Set<(at: number | null) => void>>()
/** Messages that ask the session for its own first sentence, oldest first. */
const saysItsOwn = new Set<string>()

const sessionKey = (sessionId: string): string => `session:${sessionId}`

function note(key: string): void {
  const now = Date.now()
  if (!reached.has(key)) reached.set(key, now)
  for (const [old, at] of reached) {
    if (reached.size <= KEPT_MAX && now - at < KEEP_MS) break
    reached.delete(old)
  }
  for (const tell of waiting.get(key) ?? []) tell(now)
}

/** The session started, its first message in its input (withStartLine, delivery-ledger.ts). */
export function noteStartHasIt(sessionId: string): void {
  note(sessionKey(sessionId))
}

function noteOwn(id: string): void {
  saysItsOwn.add(id)
  if (saysItsOwn.size > KEPT_MAX) saysItsOwn.delete(saysItsOwn.values().next().value!)
  for (const tell of waiting.get(id) ?? []) tell(null)
}

/** By the hint's label, never its words: an older companion's wording differs. */
const asksForOwn = (text: string | undefined): boolean =>
  !!text && parseHinted(text).hints.some((h) => h.kind === 'voice-reply' && h.arg !== VOICE_ACKED_ARG)

export function startVoiceAckHold(): { stop: () => void } {
  bus.subscribe(SUBSCRIBER, (event) => {
    if (event.name === EventNames.SESSION_MESSAGE_QUEUED) {
      const d = eventData<'session:message-queued'>(event)
      if (asksForOwn(d.message) || asksForOwn(d.rowText)) noteOwn(d.messageId)
    } else if (event.name === EventNames.SESSION_MESSAGES_DELIVERED) {
      const d = eventData<'session:messages-delivered'>(event)
      for (const id of d.messageIds ?? []) note(id)
      note(sessionKey(d.sessionId))
    } else if (event.name === EventNames.SESSION_USER_LINE) {
      const d = eventData<'session:user-line'>(event)
      for (const id of d.rowIds ?? []) note(id)
      note(sessionKey(d.sessionId))
    }
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED, EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_USER_LINE] })
  return { stop: () => { bus.unsubscribe(SUBSCRIBER); reached.clear(); saysItsOwn.clear() } }
}

/** When the session got the message (ms since the epoch); null: it did not within `ms`, it says its own first sentence, or `signal` ended the wait. */
export function whenSessionHasIt(ask: { sessionId: string; messageId?: string }, ms = ACK_HOLD_MS, signal?: AbortSignal): Promise<number | null> {
  const key = ask.messageId ?? sessionKey(ask.sessionId)
  if (saysItsOwn.has(key)) return Promise.resolve(null)
  const seen = reached.get(key)
  if (seen !== undefined) return Promise.resolve(seen)
  if (signal?.aborted) return Promise.resolve(null)
  return new Promise((resolve) => {
    const end = (at: number | null): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', gone)
      const all = waiting.get(key)
      all?.delete(tell)
      if (all?.size === 0) waiting.delete(key)
      resolve(at)
    }
    const tell = (at: number | null): void => end(at)
    const gone = (): void => end(null)
    const timer = setTimeout(gone, ms)
    timer.unref?.()
    signal?.addEventListener('abort', gone, { once: true })
    const all = waiting.get(key) ?? new Set()
    waiting.set(key, all.add(tell))
  })
}
