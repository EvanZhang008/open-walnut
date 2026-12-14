/**
 * A reply the turn-end reply-language check sent back (reply-language-stop.ts), or the threads
 * reminder's hold (reminder-quiet.ts, `source`), leaves the live chat at once. The reply streamed while it was written, so without this the user read it in his open
 * chat for the 10 to 15 seconds the rewrite takes (2026-12-02, CEO for the user: when the reply is
 * held, he sees nothing of it). The saved history leaves it out by itself (history-parse.ts
 * `sentBack`); this is the live side:
 *   - the server's stream buffer drops the reply's text (session-stream-buffer.ts dropSentBackReply),
 *     so a browser that subscribes while the rewrite streams never gets it in its snapshot;
 *   - `session:reply-sent-back` tells every open chat to stop drawing it (web/src/stream/sent-back.ts).
 * In memory and synchronous: the Stop hook has five seconds for every check.
 */
import { bus, EventNames } from '../event-bus.js'
import { log } from '../../logging/index.js'

/** The msgId of the reply a Stop call is about, read when the call comes (before its checks run). */
export async function heldReplyCandidate(sessionId: string | undefined): Promise<string | undefined> {
  if (!sessionId) return undefined
  try {
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js')
    return sessionStreamBuffer.lastReplyMsgId(sessionId)
  } catch { return undefined }
}

/**
 * Take `sessionId`'s held reply out of the live chat; returns the reply's msgIds. `expected`: the
 * reply's msgId when the Stop call came (heldReplyCandidate); another reply last by now takes
 * nothing. Never throws.
 */
export async function sendReplyBackLive(sessionId: string, expected?: string, source = 'reply-language-stop'): Promise<{ msgIds: string[]; dropped: number }> {
  try {
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js')
    const out = sessionStreamBuffer.dropSentBackReply(sessionId, expected)
    if (out.dropped === 0) log.session.warn('held reply: no live reply to take out of the chat', { sessionId, source, expected: expected ?? null })
    bus.emit(EventNames.SESSION_REPLY_SENT_BACK, { sessionId, msgIds: out.msgIds }, ['web-ui'], { source, urgency: 'urgent' })
    return out
  } catch (err) {
    log.session.warn('held reply: it could not leave the live chat', { sessionId, source, error: err instanceof Error ? err.message : String(err) })
    return { msgIds: [], dropped: 0 }
  }
}

/**
 * The readback check held the reply `msgId` (the session read the check's note in its stream and named the
 * reply, `session:reply-held`): it leaves the live chat as a reply sent back for its language does. A reply
 * another check took out already (both held the same turn end), or one that is not the last any more, takes
 * nothing and tells no chat: it fails toward showing. Never throws.
 */
export async function takeHeldReplyLive(sessionId: string, msgId: string): Promise<{ msgIds: string[]; dropped: number }> {
  try {
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js')
    if (sessionStreamBuffer.isSentBack(sessionId, msgId)) return { msgIds: [], dropped: 0 }
    const out = sessionStreamBuffer.dropSentBackReply(sessionId, msgId)
    if (out.dropped === 0) {
      log.session.warn('held reply: no live reply to take out of the chat', { sessionId, source: 'readback', expected: msgId })
      return out
    }
    bus.emit(EventNames.SESSION_REPLY_SENT_BACK, { sessionId, msgIds: out.msgIds }, ['web-ui'], { source: 'readback', urgency: 'urgent' })
    return out
  } catch (err) {
    log.session.warn('held reply: it could not leave the live chat', { sessionId, source: 'readback', error: err instanceof Error ? err.message : String(err) })
    return { msgIds: [], dropped: 0 }
  }
}
