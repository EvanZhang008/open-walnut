/**
 * The stored reply a card in the chat is, and whether he is through with it (threads_request_response; asked by
 * chat-thread-card-model.ts partStandingOf). One rule for every card of a thread, the newest and those above it, at his press
 * and after a load: what the server says of that reply, read as the Threads page reads it (org/conversation-status.ts
 * replyStatusOf). The thread's boxes are no judge of it: a message has one old mark for all its answers, and a reply a newer one
 * replaced is in no box (2026-12-26: he acknowledged the second of three cards, and after a reload it was bright again, with
 * its key). Pure.
 */
import { SAME_END_MS, twoTurns } from '../../../../src/core/org/one-reply';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { replyBox, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { CUT_MARK, cutFormsOf } from '../../../../src/core/org/thread-answer-max';
import type { OrgThread } from '@/api/org-threads';
import { replyStatusOf, type ServedStatus5 } from '@/components/org/conversation-status';
import type { DrawnKey, ReplyRef } from '@/components/org/drawn-keys';
import { ownPart } from '@/components/org/request-runs';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';

/** Words compared by their start, as the reply index finds an answer's row. */
const HEAD_CHARS = 80;
export const flat = (text: string) => text.replace(/\s+/gu, ' ').trim();
export const head = (text: string) => flat(text).slice(0, HEAD_CHARS);
/** A box's words as the card draws a part's: Walnut's own lines taken out (its question tag, its markers). */
export const drawn = (text: string) => flat(stripTurnMarker(stripQuestionTag(text), false));

/**
 * The reply row a part is in: its time, whether it is still written, and `turnAt`, the time the row's
 * entry for this thread says its turn filed it at (ReplyThread.turnAt; absent: the row's own time only).
 */
export interface PartRow { at: string; streaming: boolean; turnAt?: string | undefined; /** When the thread's cards below it in the chat were written (ms). */ below?: readonly number[] | undefined }

/**
 * Whether a text, as `drawn` has it, is the part `words`: those very words, or those cut short by the store's own cut (its
 * forms made once for the part, compared only when the length can match). Pure.
 */
export function saysPart(words: string): (text: string) => boolean {
  const whole = flat(words);
  let cuts: ReadonlySet<string> | undefined;
  return (text) => text.length === whole.length
    ? text === whole
    : text.length < whole.length && text.endsWith(CUT_MARK) && (cuts ??= cutFormsOf(words, HEAD_CHARS)).has(text);
}

/** A reply of a thread as a part looks for it: its time and its words as the card draws them, whole and by paragraph. */
interface KeptReply { r: ThreadReply; /** Its name for a press. */ key: DrawnKey; ms: number; text: string; paras: readonly string[] }
const keptReplies = new WeakMap<OrgThread, readonly KeptReply[]>();

/** The replies `t` keeps, under his messages or its first post: read once for a thread as it stands, whichever card asks. */
function keptRepliesOf(t: OrgThread): readonly KeptReply[] {
  const known = keptReplies.get(t);
  if (known) return known;
  type Holds = { req?: number; reqNode?: string; replies?: ThreadReply[] };
  const all = [t.opener as Holds | undefined, ...(t.messages as readonly Holds[])].flatMap((m): KeptReply[] => {
    const req = m?.req;
    if (!m || req === undefined) return [];
    return (m.replies ?? []).filter((r) => r.id && !isOpenerCopy(r)).map((r) => {
      const own = ownPart(r.text);
      return { r, key: { id: replyBox({ req, ...(m.reqNode ? { node: m.reqNode } : {}), name: r.name }), at: r.at, words: r.text }, ms: Date.parse(r.at), text: drawn(own), paras: own.split(/\n[^\S\n]*\n/u).map(drawn).filter(Boolean) };
    });
  });
  keptReplies.set(t, all);
  return all;
}

/** Whether one of several parts of `x` is the words `whole`: a paragraph or more, each whole. Pure. */
function holdsPart(x: KeptReply, whole: string): boolean {
  return x.paras.length > 1 && x.paras.some((_, i) => { let said = ''; for (let k = i; k < x.paras.length && said.length < whole.length; k++) said = said ? `${said} ${x.paras[k]!}` : x.paras[k]!; return said === whole; });
}

/**
 * The reply of `t` that is the part `words`, or that holds it: by its words AND its time (`off`: how far a reply's time is from
 * the part's, null: another moment), never one alone (2026-12-26 review: the same words said 40 minutes before, or other words
 * of that moment, are another reply). The nearest that is these very words first, then one that says them among others: a turn
 * that says two things on one thread draws two cards, and the store keeps both as one reply (core/org/turn-words.ts joined). Pure.
 */
function replyHolding(t: OrgThread, words: string, off: (ms: number) => number | null, asks: boolean): KeptReply | undefined {
  const whole = flat(words);
  if (!whole) return undefined;
  const says = saysPart(words);
  let is: KeptReply | undefined, holds: KeptReply | undefined, isOff = Number.POSITIVE_INFINITY, holdsOff = Number.POSITIVE_INFINITY;
  for (const x of keptRepliesOf(t)) {
    const d = asks || x.r.kind !== 'ask' ? off(x.ms) : null;
    if (d === null) continue;
    if (d < isOff && says(x.text)) { is = x; isOff = d; } else if (!is && d < holdsOff && holdsPart(x, whole)) { holds = x; holdsOff = d; }
  }
  return is ?? holds;
}

/** How far a reply's time is from the nearest of `times`, where one reply's end could be both. */
const nearOf = (times: readonly (string | undefined)[]) => {
  const at = times.map((x) => Date.parse(x ?? '')).filter(Number.isFinite);
  return (ms: number): number | null => { const d = Math.min(...at.map((x) => Math.abs(ms - x))); return d <= SAME_END_MS ? d : null; };
};

/** Where he stands with a kept reply: THE reading of the served statuses, the Threads page's own (org/conversation-status.ts). */
const statusOf = (t: OrgThread, r: ThreadReply) => replyStatusOf(t as Parameters<typeof replyStatusOf>[0], r, false);
/** He wrote back or chose, as the Threads page says it of the message ("Replied"); any other act of his reads "Acknowledged" there. */
const wroteBack = (r: ThreadReply): boolean => r.acted?.how === 'reply' || r.acted?.how === 'reaction' || (r.kind === 'ask' && r.acted?.how === 'choice');

/** The stored reply of a card. */
export interface CardReply {
  /** When it was filed (ms). */
  at: number;
  /** He is through with it, and how; absent: it is still his. */
  done?: 'acknowledged' | 'replied' | undefined;
  /** The card says a part of it, and more of it stands on a card below. */
  above: boolean;
  /** Its name for a press and its own id; none where the card names no reply (`above`), nor for a question. */
  named?: { key: DrawnKey; ref: ReplyRef } | undefined;
  /** What his Acknowledge here reads: itself first, then its copies under other messages of his. */
  acks: DrawnKey[];
}

/**
 * The stored reply the part `words` of `row` is, whether or not a box of its card still draws it, and where he stands with it.
 * One reply of several parts is its LAST card's, the one no other card of the thread stands under before the turn's end
 * (`row.below`): he has read down to it. A card above it names none, as there is more of the reply below, but it is read once
 * the reply is (2026-12-26). The order is the rows', never that of the words kept: a part said again longer takes its first
 * place in them. A question that ended with no act of his is not one he read. Undefined: the thread keeps none. Pure.
 */
export function cardReplyOf(t: OrgThread, words: string, row: PartRow): CardReply | undefined {
  const near = nearOf([row.turnAt, row.at]);
  const x = replyHolding(t, words, near, false) ?? replyHolding(t, words, near, true);
  if (!x) return undefined;
  const above = !saysPart(words)(x.text) && !!row.below?.some((at) => at <= x.ms);
  const done = x.r.acted && statusOf(t, x.r) === 'acknowledged' ? (wroteBack(x.r) && !above ? 'replied' as const : 'acknowledged' as const) : undefined;
  if (above || x.r.kind === 'ask') return { at: x.ms, done, above, acks: [] };
  const copies = keptRepliesOf(t).filter((y) => y !== x && y.r.kind !== 'ask' && y.text === x.text && Math.abs(y.ms - x.ms) <= SAME_END_MS && !twoTurns(y.r, x.r));
  return { at: x.ms, done, above, named: { key: x.key, ref: { id: x.r.id!, at: x.r.at } }, acks: done ? [] : [x, ...copies].filter((y) => statusOf(t, y.r) !== 'acknowledged').map((y) => y.key) };
}

/** The reply that is the part `words`, or holds it, written from `from` to its turn's end `to` (ms), and whether the server says he is through with it (`chose`: by a pick, which the card shows). Undefined: the thread keeps none. Pure. */
export function partKept(t: OrgThread, words: string, { from, to }: { from: number; to: number }): { id: string; handled: boolean; chose: boolean } | undefined {
  const x = replyHolding(t, words, (ms) => (ms >= from - SAME_END_MS && ms <= to + SAME_END_MS ? Math.abs(ms - from) : null), true);
  return x && { id: x.r.id!, handled: (t as OrgThread & ServedStatus5).status5?.messages?.[x.r.id!] === 'acknowledged', chose: x.r.kind === 'ask' && x.r.acted?.how === 'choice' };
}
