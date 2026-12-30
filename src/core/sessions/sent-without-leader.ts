/**
 * Cloud REPLICA: a person's send the companion handed to its session WITHOUT the leader (the host's
 * direct path, sessions/direct-host-send.ts, or the host that judges the session, companion-host-ops.ts
 * sendViaHost). The words reached the CLI, but the leader's send path, which files a person's words
 * in the node's Threads (hints/hint-send.ts), never saw them. So each such delivery is saved for the
 * leader in the companion's journal (companion-journal.ts) as one `session-send-direct` record, and
 * the leader files it when it drains (offline-merge/apply-session-send-direct.ts): under the thread a
 * Follow up named, or by Walnut's own pick at the time it was sent.
 *
 * Only a person's words (send-sent-by.ts routeIsPerson, judged by the route that took the send):
 * an agent's or an automation's send is delivered as before and never saved as his. Only a delivery
 * that went: an ambiguous one (its answer lost) is saved only once the host says it
 * arrived (send-queue-sweep.ts, a direct intent resolved as delivered). One record per message id: a
 * retry, or a second settle of the same delivery, is the first record. Written only for a leader that
 * drains the kind; an older one gets no record, and the words stay unfiled as before.
 *
 * The record holds the person's words: it lives in the companion's journal (`cache/journal/`, the
 * private data home, never git). The leader's ack marks it dead, and the journal's compaction
 * (offline-journal-core.ts maybeCompact: once dead lines are half the file or 4 MB) removes its
 * line. After a leader downgrade (one that does not drain the kind) records already written wait,
 * with their words, until a leader that drains it returns; nothing new is written meanwhile.
 * Bounded on its own: at most SESSION_SEND_DIRECT_MAX of them wait, so a long absence full of sends
 * never takes the journal's shared room (COMPANION_JOURNAL_MAX_RECORDS) from the other kinds; past
 * it the OLDEST waiting one goes (its words are never filed, one log row with its ids), so his latest
 * sends, the ones most likely still open, are always kept. A record a drain holds is never dropped,
 * nor one of another kind (offline-journal-core.ts evictOldestWords). Log rows name ids and lengths only.
 */
import { createHash } from 'node:crypto'
import { log } from '../../logging/index.js'
import { appendForMac, evictOldestForMac, tellMacJournalDue } from '../companion-journal.js'
import { followUpWire, holdWire } from '../org/box-ref.js'

export const SESSION_SEND_DIRECT = 'session-send-direct'

/** Waiting `session-send-direct` records at most: a fifth of the journal's 1000 (COMPANION_JOURNAL_MAX_RECORDS). */
export const SESSION_SEND_DIRECT_MAX = 200
let maxWaiting = SESSION_SEND_DIRECT_MAX
/** Tests only: a smaller bound (null: the default). */
export function _setSentWithoutLeaderMaxForTesting(n: number | null): void { maxWaiting = n ?? SESSION_SEND_DIRECT_MAX }

export interface SentWithoutLeader {
  sessionId: string
  messageId: string
  /** The words as the CLI got them (the companion's voice block included; the leader strips it). */
  text: string
  /** The thread a Follow up named (org/thread-follow-up-intent.ts). */
  threadId?: string
  /** With it, the box of its card it was typed in (org/box-ref.ts): filed with that box, so it reads nothing more. */
  threadRe?: string
  threadReAt?: string
  threadReplies?: string
  threadReply?: string
  /** What his press answers (org/box-ref.ts PressRef); with no thread, the thing a close left him whose box it was typed in (hold-box.ts). */
  threadAsk?: string
  threadPick?: string
  threadDrewTo?: string
  /** When the phone's send reached the companion (ms, this box's clock). */
  madeAt: number
  /** Which way it went: the host's direct path, or the host that judges the session. */
  how: 'direct' | 'host'
  /** The route judged the words the person's own; anything else is not saved. */
  person: boolean
  /** Pictures that went with it that `text` does not name (the host saved them: sendViaHost); a text with the paths spliced in names its own. */
  pictures?: number
}

/** The record's op id: one per message, whatever retries it. */
export function sentWithoutLeaderOpId(sessionId: string, messageId: string): string {
  return `sd-${createHash('sha256').update(`${sessionId}\n${messageId}`, 'utf8').digest('hex').slice(0, 24)}`
}

/** Save the delivery for the leader. Never throws: the words are in the session whatever happens here. */
export async function noteSentWithoutLeader(s: SentWithoutLeader): Promise<void> {
  const ids = { sessionId: s.sessionId, messageId: s.messageId, how: s.how, thread: s.threadId ?? null, chars: s.text.length }
  if (s.person !== true) {
    log.session.info('companion journal: a send delivered without the leader is no person\'s; not saved as his', ids)
    return
  }
  try {
    const opId = sentWithoutLeaderOpId(s.sessionId, s.messageId)
    const r = appendForMac({
      kind: 'session-send-direct', sessionId: s.sessionId, messageId: s.messageId, text: s.text,
      ...(s.threadId ? { threadId: s.threadId, ...followUpWire(s) } : holdWire(s)), madeAt: s.madeAt, how: s.how, person: true,
      ...(s.pictures ? { pictures: s.pictures } : {}),
    }, { opId, limit: true, coalesce: false })
    if (!r) {
      log.session.info('companion journal: the leader does not take sends delivered without it; not filed', ids)
      return
    }
    if (!r.ok) {
      log.session.error('companion journal: a send delivered without the leader could not be saved for it', { ...ids, code: r.code, why: r.why })
      return
    }
    log.session.info('companion journal: saved a send delivered without the leader, for its Threads', { ...ids, opId: r.opId, seq: r.seq, ...(r.duplicate ? { duplicate: true } : {}) })
    if (r.duplicate) return
    // The newest are kept: past the bound the oldest waiting one goes.
    for (const gone of evictOldestForMac(SESSION_SEND_DIRECT, 'text', maxWaiting)) {
      log.session.warn('companion journal: the oldest send saved for the leader is dropped (its bound is reached); its words are never filed', {
        sessionId: gone.sessionId, messageId: gone.messageId, seq: gone.seq, opId: gone.opId, bound: maxWaiting,
      })
    }
    void tellMacJournalDue(SESSION_SEND_DIRECT)
  } catch (err) {
    log.session.error('companion journal: a send delivered without the leader was not saved for it', { ...ids, error: err instanceof Error ? err.message : String(err) })
  }
}
