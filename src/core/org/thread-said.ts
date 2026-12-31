/**
 * What the node said on a card, for everyone who only wants its words: its answer to a message of the user's (`answerTo`), and the
 * words the card stands on (`cardSays`; `descriptionOf`: the same words whole, however long). Each is a message of the node, stored with its own id and status, and a copy of it is kept
 * where it stood before every message was one (`answer` on his message, `reply` on the card). This module alone knows which of the
 * two is read, so the copies can go without a reader noticing (every message of the node is one stored
 * message). A reader that needs a message's id or status asks the messages themselves (thread-requests.ts requestsOf).
 * No other code may read the copies: tests/core/org/old-text-places-ratchet.test.ts. Pure.
 */
import type { ReportSaid } from './thread-reply-fields.js';

/** Words of the node on a card: when it said them, from which session, and whether they were cut when stored. */
export interface Said { text: string; at: string; sid?: string; clipped?: boolean; /** The tasks it handed his request on to. */ handedTo?: readonly string[] }
type Card = { reply?: string; replyAt?: string; reply_sid?: string };
type His = { answer?: Partial<Said> };

const isStr = (x: unknown): x is string => typeof x === 'string';

/** The node's newest answer to his message `m`; undefined: it has given none. A stored row nobody checked can be asked too. */
export function answerTo(m: His): Said | undefined {
  const a = m.answer;
  return a && isStr(a.text) ? { text: a.text, at: isStr(a.at) ? a.at : '', ...(isStr(a.sid) ? { sid: a.sid } : {}), ...(a.clipped ? { clipped: true } : {}), ...(a.handedTo?.length ? { handedTo: a.handedTo } : {}) } : undefined;
}

/** The same answer with the marks it carries (holding words, a hand-off, when it was filed), for a reader that hands it on or needs one of those. */
export const markedAnswer = <A>(m: { answer?: A }): A | undefined => m.answer;
/** His message with that answer in place of the one it has (undefined: none), for a card drawn as it stood before a newer one came. */
export function withAnswer<A, M extends { answer?: A }>(m: M, answer: A | undefined): M {
  const { answer: _now, ...rest } = m;
  return { ...rest, ...(answer ? { answer } : {}) } as M;
}

/**
 * The words the card stands on: the node's newest summary of it, or the one the user wrote himself (`reply_by`, which a reader that wants the
 * node's alone asks too). At most what `reply` holds: a longer summary is its head here. `at` empty on a card from before summaries had a time;
 * undefined: it has none.
 */
export function cardSays(t: Card): Said | undefined {
  return isStr(t.reply) && t.reply ? { text: t.reply, at: isStr(t.replyAt) ? t.replyAt : '', ...(isStr(t.reply_sid) ? { sid: t.reply_sid } : {}) } : undefined;
}

/** Card `t` standing on the words `says` in place of its own (undefined: on none), and nothing kept beside the ones it had. `by`: who wrote them. Pure. */
export function withSays<T extends object, B>(t: T, says: { text: string; at?: string; by?: B } | undefined): T {
  const { reply: _r, replyAt: _a, reply_by: _b, replyIs: _i, replyWhole: _w, replyEarlier: _e, replyKey: _k, ...rest } = t as T & Record<string, unknown>;
  return { ...rest, ...(says ? { reply: says.text, ...(says.at ? { replyAt: says.at } : {}), ...(says.by ? { reply_by: says.by } : {}) } : {}) } as unknown as T;
}

/** What a thread keeps beside its `reply` (threads-model.ts OrgThread): read only here. */
export interface Described { reply?: string; replyWhole?: string; replyEarlier?: string; replyKey?: string; seenNote?: string; replyJoined?: { key: string; at: string }; reportSaid?: ReportSaid }

/**
 * A short digest of `reply` (FNV-1a over its UTF-16 units, 8 hex digits). The whole and the earlier
 * note are kept with the digest of the `reply` they were written beside (`replyKey`): a `reply`
 * written since by any other way (an older version's writer, a rollback, a writer that went round
 * the store's) no longer matches, and they read as absent. Pure.
 */
export function replyKeyOf(reply: string | undefined): string {
  let h = 0x811c9dc5;
  const s = reply ?? '';
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The whole and the note were written beside the `reply` it holds now. Pure. */
export const besideReply = (t: Described): boolean => !!t.replyKey && t.replyKey === replyKeyOf(t.reply);

/**
 * A card's description whole: the reply's part kept whole (`replyWhole`) when
 * it is longer than `reply` holds and was written beside this `reply`, else `reply`. `reply` stays
 * what every other reader knows (at most THREAD_REPLY_MAX); only the readers that need the reply
 * itself ask here (tests/core/org/reply-whole-readers-guard.test.ts). Pure.
 */
export function descriptionOf(t: Described): string | undefined {
  return t.replyWhole !== undefined && besideReply(t) ? t.replyWhole : t.reply;
}

/**
 * The message the card's words are (OrgThread.last), found by its id, where it is on the card still. So whether those words are stored is
 * known by which message they are: the two texts can differ (a turn's end says its block without the question under it), and comparing them
 * would bring the words of an answered decision back as a new unread message. Pure.
 */
export function lastMessageOf<R extends { id?: string }>(t: { last?: string; messages: ReadonlyArray<{ replies?: unknown }>; opener?: unknown }): R | undefined {
  if (!t.last) return undefined;
  for (const h of [t.opener as { replies?: unknown } | undefined, ...t.messages]) {
    const its = Array.isArray(h?.replies) ? (h.replies as R[]).find((r) => r?.id === t.last) : undefined;
    if (its) return its;
  }
  return undefined;
}
