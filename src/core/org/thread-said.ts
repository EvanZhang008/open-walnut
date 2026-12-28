/**
 * What the node said on a card, for everyone who only wants its words: its answer to a message of the user's (`answerTo`), and the
 * words the card stands on (`cardSays`). Each is a message of the node, stored with its own id and status, and a copy of it is kept
 * where it stood before every message was one (`answer` on his message, `reply` on the card). This module alone knows which of the
 * two is read, so the copies can go without a reader noticing (2026-12-28, the user's rule: every message of the node is one stored
 * message). A reader that needs a message's id or status asks the messages themselves (thread-requests.ts requestsOf).
 * No other code may read the copies: tests/core/org/old-text-places-ratchet.test.ts. Pure.
 */
import type { ThreadAnswer } from './thread-message-types.js';

/** Words of the node on a card: when it said them, from which session, and whether they were cut when stored. */
export interface Said { text: string; at: string; sid?: string; clipped?: boolean; /** The tasks it handed his request on to. */ handedTo?: readonly string[] }
type Card = { reply?: string; replyAt?: string; reply_sid?: string };
type His = { answer?: Pick<ThreadAnswer, 'text' | 'at' | 'sid' | 'clipped' | 'handedTo'> };

const isStr = (x: unknown): x is string => typeof x === 'string';

/** The node's newest answer to his message `m`; undefined: it has given none. A stored row nobody checked can be asked too. */
export function answerTo(m: His): Said | undefined {
  const a = m.answer as Partial<Said> | undefined;
  return a && isStr(a.text) ? { text: a.text, at: isStr(a.at) ? a.at : '', ...(isStr(a.sid) ? { sid: a.sid } : {}), ...(a.clipped ? { clipped: true } : {}), ...(a.handedTo?.length ? { handedTo: a.handedTo } : {}) } : undefined;
}

/**
 * The words the card stands on: the node's newest summary of it, or the one the user wrote himself (`reply_by`, which a reader that wants the
 * node's alone asks too). At most what `reply` holds: a longer summary is its head here. `at` empty on a card from before summaries had a time;
 * undefined: it has none.
 */
export function cardSays(t: Card): Said | undefined {
  return isStr(t.reply) && t.reply ? { text: t.reply, at: isStr(t.replyAt) ? t.replyAt : '', ...(isStr(t.reply_sid) ? { sid: t.reply_sid } : {}) } : undefined;
}
