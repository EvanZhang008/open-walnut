/**
 * A reply the turn-end reply-language check sent back (reply-language-stop.ts) leaves the live chat
 * at once. Only a reply no chat drew: a live view waits until a reply reads in his language
 * (lib/reply-language-live.ts), so of a reply in another one he saw nothing (2026-12-02, CEO for the user:
 * when the reply is held, he sees nothing of it), and one that was drawn stays (reply-language-stop.ts
 * `kept`, the other half of the rule: 2026-12-23, the user, an answer he was reading went away and came back
 * ten seconds later). No other check may take a reply back: tests/core/shown-reply-stays-guard.test.ts. The saved history leaves it out by itself (history-parse.ts
 * `sentBack`); this is the live side:
 *   - the server's stream buffer drops the reply's text (session-stream-buffer.ts dropSentBackReply),
 *     so a browser that subscribes while the rewrite streams never gets it in its snapshot;
 *   - `session:reply-sent-back` tells every open chat to stop drawing it (web/src/stream/sent-back.ts).
 * In memory and synchronous: the Stop hook has five seconds for every check.
 */
import { bus, EventNames } from '../event-bus.js'
import { log } from '../../logging/index.js'

/** The reply a Stop call is about, its msgId and its words, read when the call comes (before its checks run). */
export async function heldReplyCandidate(sessionId: string | undefined): Promise<{ msgId?: string; text?: string } | undefined> {
  if (!sessionId) return undefined
  try {
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js')
    return { msgId: sessionStreamBuffer.lastReplyMsgId(sessionId), text: sessionStreamBuffer.lastReplyText(sessionId) }
  } catch { return undefined }
}

/**
 * Take `sessionId`'s held reply out of the live chat; returns the reply's msgIds. `expected`: the
 * reply's msgId when the Stop call came (heldReplyCandidate); another reply last by now takes
 * nothing. Never throws.
 */
export async function sendReplyBackLive(sessionId: string, expected?: string): Promise<{ msgIds: string[]; dropped: number }> {
  const source = 'reply-language-stop'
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
