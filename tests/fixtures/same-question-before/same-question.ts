/**
 * FIXTURE, not product code: src/core/org/same-question.ts as main c5105bb332 left it, before placeOf stopped scanning a card for a
 * message named by no id, verbatim but for its import paths, which point at today's modules. The reference that
 * tests/core/org/same-question-place.test.ts compares today's answers with. Never edit it but to follow a moved import.
 */
/**
 * His messages that ask one question again (experiment threads_request_response). The agent says so on
 * its card line, same="#57"; Walnut never guesses it from his words. Stored as one pointer on his
 * message, `sameAs`: the message it is the same question as (request-words-write.ts writes it). His
 * numbers stay and every answer stays under the message it answers, so taking the pointer off gives
 * back exactly what was there.
 *
 * headsOf is the ONE reading of those pointers: which requests are one question, and which message heads
 * it. Only the card that draws a Request with its Responses asks it: a status, a count and his
 * Acknowledge go by each stored request, so none of them changes with a grouping. The union is between
 * requests: his messages that share a number are one request already, so a pointer on any of them speaks
 * for all of them. A pointer to a message that is not on this thread (moved, split off, never here), to
 * his own request (to itself: it stands by itself, request-call.ts), to a message that opened no request, or round in a circle joins nothing: that request
 * is its own head, and the stored field stays. Pure, browser-safe.
 */

import { saidUnder } from '../../../src/core/org/merge-wrote.js';
import { NO_REPLY } from '../../../src/core/org/box-ref.js';
import type { OnQuestion } from '../../../src/core/org/thread-message-types.js';

/** What this reads of his message. */
export interface AskedMessage { id: string; req?: number; reqNode?: string; reactsTo?: unknown; sameAs?: string; asks?: string }

const NO_HEADS: ReadonlyMap<string, string> = new Map();

/** Each message of a question he asked in several requests, by id: the id of the first message of the request that heads it. Pure. */
export function headsOf(messages: readonly AskedMessage[]): ReadonlyMap<string, string> {
  if (!messages.some((m) => m.sameAs !== undefined)) return NO_HEADS;
  // His pick has no number of a request: with a title an agent gave it, it heads one as any message of his.
  const requestOf = (m: AskedMessage) => (m.reactsTo ? m.id : `${m.reqNode ?? ''}#${m.req}`);
  const asks = messages.filter((m) => (m.reactsTo ? !!m.asks : m.req !== undefined));
  const byId = new Map(asks.map((m) => [m.id, m]));
  const first = new Map<string, string>();
  const to = new Map<string, string>();
  for (const m of asks) {
    const own = requestOf(m);
    if (!first.has(own)) first.set(own, m.id);
    const target = typeof m.sameAs === 'string' ? byId.get(m.sameAs) : undefined;
    if (target && requestOf(target) !== own) to.set(own, requestOf(target));
  }
  const headOf = (own: string): string => {
    const seen = new Set([own]);
    let at = own;
    for (let next = to.get(at); next !== undefined; next = to.get(at)) {
      if (seen.has(next)) return own;
      seen.add(next);
      at = next;
    }
    return at;
  };
  const headed = new Map([...first.keys()].map((own) => [own, headOf(own)]));
  const joined = new Set([...headed].filter(([own, head]) => own !== head).map(([, head]) => head));
  const out = new Map<string, string>();
  for (const m of asks) {
    const head = headed.get(requestOf(m))!;
    if (joined.has(head)) out.set(m.id, first.get(head)!);
  }
  return out;
}

/**
 * Where he typed a message: the box and the replies of it he named, by name or (`pressedReply`) by the id in `replyTo`. A
 * `replyTo` with no such mark is what the server took his words for a reply to, never what he chose (ThreadMessage.pressedReply).
 */
interface TypedIn { re?: string; reReplies?: readonly string[]; replyTo?: { id: string }; pressedReply?: true }
/** The id of the reply he chose. Pure. */
const pressedOn = (m: TypedIn): string | undefined => (m.pressedReply ? m.replyTo?.id : undefined);
/** What a message keeps of the question he wrote it on (ThreadMessage.onQuestion; `answers`: the id his send named), and the questions put to him under it. */
interface WithAsks extends AskedMessage, TypedIn {
  at?: string;
  onQuestion?: OnQuestion; answers?: { ask_id?: string; stale?: boolean }; took?: { askId?: string; state?: string };
  replies?: ReadonlyArray<{ id?: string; name?: string; kind?: string; at?: string; askId?: string; acted?: unknown; noAnswer?: unknown }>;
  passedAt?: string;
}
/** His message the newest of the questions `is` keeps was put under, of those asked by `by` where it is given. */
function lastUnder(messages: readonly WithAsks[], is: (r: NonNullable<WithAsks['replies']>[number]) => boolean, by?: string): string | undefined {
  let found: { id: string; at: string } | undefined;
  for (const m of messages) if (!m.reactsTo) for (const r of m.replies ?? []) if (r.kind === 'ask' && is(r) && (by === undefined || (r.at ?? '') <= by) && (r.at ?? '') >= (found?.at ?? '')) found = { id: m.id, at: r.at ?? '' };
  return found?.id;
}
/** His message the question `t` asks him now was put under, whose Request it stands in: by its id, else (none kept) the newest with none that he has not answered. None where no message of his holds it. Pure. */
export function askingUnder(t: { messages: readonly WithAsks[]; askId?: string }): string | undefined {
  return lastUnder(t.messages, (r) => (t.askId ? r.askId === t.askId : !r.askId && !r.acted));
}
/** The question his words `m` answered, by its id: as his send or the filing named it; a row with no record as before, by what it took off the thread. None for his thanks. Pure. */
export function answeredAsk(m: Pick<WithAsks, 'answers' | 'onQuestion' | 'took'>): string | undefined {
  const { onQuestion: on } = m;
  return m.answers?.ask_id ?? (on ? (on.thanks ? undefined : on.askId) : m.took?.askId);
}
/** His words `m` stand as an answer to the question `id`: not one the card had replaced by then, nor one he took back. THE one test of it. Pure. */
export const isAnswerToAsk = (m: Pick<WithAsks, 'answers' | 'onQuestion' | 'took'> & { delivery?: { withdrawn?: true } }, id: string): boolean => answeredAsk(m) === id && !m.answers?.stale && !m.delivery?.withdrawn;
/**
 * The questions his message `m` on card `t` speaks to, by their ids: the one it answers, whose pick it changes or his thanks were
 * typed on; none once he took it back; else, typed on that card, the card's own (none when it asks nothing). Undefined: it says
 * nothing of which (a line in the chat). `mark`: the question the card was opened for (ask-thread-mark.ts askMarkId), given by
 * the caller so that this file, which the page reads too, imports nothing more. Pure.
 */
export function spokeOf(t: { askId?: string; reportAsk?: { id: string } }, m: Pick<WithAsks, 'answers' | 'onQuestion' | 'took'> & { repick?: { askId?: string }; via?: string; delivery?: { withdrawn?: boolean } }, mark: string | undefined): string[] | undefined {
  if (m.delivery?.withdrawn) return [];
  const named = m.answers?.ask_id ?? m.repick?.askId ?? answeredAsk(m) ?? (m.onQuestion ? m.took?.askId : undefined);
  if (named) return [named];
  return m.via === 'follow-up' ? [t.reportAsk?.id, mark, t.askId].filter((id): id is string => !!id) : undefined;
}
/** The send of `m` named the question it answers, and that is another than `id`. Pure. */
export const namesAnother = (m: Pick<WithAsks, 'onQuestion'>, id: string): boolean => !!m.onQuestion?.named && m.onQuestion.askId !== id;
/**
 * His message whose Request the words `m` belong in, by the question he wrote them on: the one place his words on a decision
 * have, asked by the server's numbering, the grouping and the page. A place only: nothing there is read by it. One id may be
 * asked again under another message: his words stay with the asking he had before him, never one put to him later. None where
 * no message of his holds that question, and on an older row that took its task's question (its id may be another's). Pure.
 */
export function placeOf(messages: readonly WithAsks[], m: WithAsks): string | undefined {
  const { answers, onQuestion: on, took } = m;
  const id = answers?.ask_id ?? (on ? on.askId : took?.state ? undefined : took?.askId);
  const at = id ? lastUnder(messages, (r) => r.askId === id, m.at) : messages.find((x) => x.id === on?.under && !x.reactsTo)?.id;
  return at === m.id ? undefined : at;
}
/** His words `m` were filed on a question put to him, held by a message of his or by none (placeOf). Pure. */
export const wroteOnAsk = (m: Pick<WithAsks, 'onQuestion'>): boolean => !!(m.onQuestion?.askId ?? m.onQuestion?.under);
/** His message that holds the reply the words `m` are a Reply to. Pure. */
const repliedUnder = (messages: readonly WithAsks[], m: WithAsks): string | undefined => {
  const to = m.replyTo?.id;
  return to ? messages.find((x) => x.id !== m.id && !x.reactsTo && x.replies?.some((r) => r.id === to))?.id : undefined;
};
/**
 * The words of the agent's that `m` is a reply to, where they answer none of his (ThreadReply.noAnswer): the store keeps them under a
 * message of his, a place only, and the card draws them as an item of their own. What he types on that item, or at the card's foot
 * under it, is in no Request of his (2026-12-27: it was filed in the Request of that message, so two questions he had put in two
 * places were one that waited, and words that named neither answered both). By what he chose alone: a line from the Reply of the
 * question they are kept under names only that question, and the server takes it for a reply to the newest words there, these
 * (2026-12-27: read as his choice, his next line there got a number of its own). Pure.
 */
const onKeptWords = (messages: readonly WithAsks[], m: WithAsks): string | undefined => {
  const to = pressedOn(m), names = to ? [] : named(m), box = names.length ? messages.find((x) => x.id === m.re) : undefined;
  const its = (x: WithAsks): boolean => x === box || (box?.req !== undefined && x.req === box.req && x.reqNode === box.reqNode);
  if (!to && !box) return undefined;
  const on = messages.flatMap((x) => (x.id === m.id || (!to && !its(x)) ? [] : (x.replies ?? []).filter((r) => (to ? r.id === to : names.includes(r.name ?? '')))));
  return on.length && on.every((r) => r.noAnswer && r.kind !== 'ask') ? on[on.length - 1]!.id : undefined;
};
/**
 * `m` as typed in the box it names: the item itself, where that is words of the agent's that answer none of his (onKeptWords);
 * where it is no message of his (a box of the agent's own words, one gone since), under the message whose answer he replied to (2026-12-26: such a Reply left the question before it read as answered with it); else in the Request of the question he wrote it on (placeOf; 2026-12-26: his answer in his
 * own words, and what he typed on under it, were each a "Message" of no Request after a reload). The number it gets, the
 * question it is read under and the page's guess of both ask here. Pure.
 */
export function typedAt<M extends WithAsks>(messages: readonly WithAsks[], m: M): M {
  const his = !!m.re && messages.some((x) => x.id === m.re);
  const re = onKeptWords(messages, m) ?? (his ? undefined : repliedUnder(messages, m)) ?? m.re ?? placeOf(messages, m);
  return re && re !== m.re ? { ...m, re } : m;
}
/**
 * The messages of his the agent said `m` asks again (same="#8"), never the box he typed it in, which `sameAs` keeps too: as the
 * line's write kept them, else, on one stored before it did, a pointer to another message than that box. Pure.
 */
export function saidAgain(messages: readonly WithAsks[], m: WithAsks & { asksAgain?: readonly string[] }): readonly string[] {
  return m.asksAgain ?? (m.sameAs && m.sameAs !== m.re && m.sameAs !== typedAt(messages, m).re ? [m.sameAs] : []);
}
/** The replies his words name: a Reply that reads none (NO_REPLY) names none. */
const named = (m: TypedIn): readonly string[] => (m.reReplies ?? []).filter((n) => n !== NO_REPLY);
/**
 * His message `m` may join the request of `prev` right before it: a line typed in no box, which goes by time, or one
 * typed in `prev`'s own box, or in the same box as `prev` (same `re` and the same reply names). Words typed in another
 * box belong to the question of that box, whatever stands before them (2026-12-26: his Reply in Request 1 went under
 * Request 2, asked later and not answered yet). After his words on a decision time says nothing: they are in the Request
 * that asked it, or a message of their own where none of his holds that question, and what he types next in no box may be
 * anything. Nor does it join one the agent passed over (ThreadMessage.passedAt): words came between, and a number takes one answer. Pure.
 */
export function joinsAfter(messages: readonly WithAsks[], prev: WithAsks, m: WithAsks): boolean {
  if (prev.passedAt) return false;
  const [was, now] = [typedAt(messages, prev), typedAt(messages, m)];
  // His words on a decision: his answer, or a line from its Reply after it, which names the place alone.
  const onAsk = (x: WithAsks): boolean => !!x.reReplies?.includes(NO_REPLY) || wroteOnAsk(x) || !!placeOf(messages, x);
  if (!now.re) return !wroteOnAsk(m) && !now.reReplies?.length && !messages.some((x) => (x === prev || (prev.req !== undefined && x.req === prev.req && x.reqNode === prev.reqNode)) && onAsk(x));
  const a = named(was), b = named(now);
  return (was.id === now.re && !now.reReplies?.length) || (was.re === now.re && a.length === b.length && b.every((n) => a.includes(n)));
}

/** What the page knows of the messages on a thread when he sends another. */
type OnThread = WithAsks & { answer?: unknown };
/**
 * The request his words `m`, typed in a box, will be in once filed (thread-requests-write.ts numberRequests), for the page
 * that draws them before the server has them: the one before them, while nothing answered it, else one of their own, whose
 * number is a guess that only this thread's others do not have. Unnumbered they were drawn as a Request in the Request
 * (2026-12-25: a second name and a second "No reply yet", 59 px that went away once they were filed). Pure.
 */
export function requestToBe(messages: readonly OnThread[], m: TypedIn): { req: number; reqNode?: string; joins?: true } {
  const prev = messages[messages.length - 1];
  const waits = (r: OnThread) => !messages.some((x) => x.req === r.req && x.reqNode === r.reqNode && (!!x.answer || saidUnder(x)));
  if (prev?.req !== undefined && !prev.reactsTo && joinsAfter(messages, prev, { id: '', ...m }) && waits(prev)) return { joins: true, req: prev.req, ...(prev.reqNode ? { reqNode: prev.reqNode } : {}) };
  return { req: Math.max(0, ...messages.map((x) => x.req ?? 0)) + 1 };
}
