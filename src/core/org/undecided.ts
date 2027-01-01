/**
 * A decision he has not made never leaves him by itself (2026-12-26, threads_request_response: an agent asked him one, then
 * wrote a plain answer to something else, and the question and its choices were gone from his card). It goes in three ways:
 *
 * 1. he picked or wrote an answer (any words he typed on the card, a question back too, or his own close of it); words from his
 *    chat only when the agent says they answer it (asked-answer.ts);
 * 2. the agent says it is void, and why: a close with close_why (thread-node-close.ts), or, on a card that stays open, its
 *    `outdated` line (organize/outdated.ts);
 * 3. the agent says which question takes its place: `decision` or `supersedes` with its id (a card can name one of another card
 *    so: thread-supersede.ts), or, while it is the only one that waits there, decision="same" or `covers` on the write that asks
 *    (oneWaiting). A question put with none of these stands beside it, "new" too (thread-requests-replies.ts askedHere), and the
 *    agent is told of both (asked-answer.ts othersAskNote).
 *
 * Any other write that would end it, whatever state it gives the card, marks its reply `undecided` and keeps it open
 * (`keptOpen`); such a reply stands whatever is answered after it (thread-requests.ts askStands, standingAsk). The mark is the
 * write's: a question that had left him before this rule stays gone. The question of a task's report ends by its own item,
 * never by this; a letter and a Board choice end by theirs too (held-thread-model.ts settleHeldThread), and are left open like any other until then. A close that ended one holds after a reopen too: the agent asks it again as a new
 * hand-over (thread-closed-by.ts closedUpdate), or it is history; his Undo of his own close alone brings it back. Pure but for the switch, browser-safe.
 */
import { eachMessageRead } from './reads-nothing.js';
import { sameQuestionText } from './thread-text-stands.js';
import { askStands, decisionSettled, isPointerThread, requestsOf, standingAsk, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';

/** The parts of a thread read here (threads-model.ts OrgThread). */
export type AskingThread = Pick<RequestThread, 'state' | 'askId' | 'closed' | 'messages'> & {
  opener?: unknown; movedTo?: unknown; mergedInto?: unknown;
  letter?: { done?: boolean } | undefined; choice?: { done?: boolean } | undefined; reportAsk?: { id: string } | undefined;
  outdated?: { at: string } | undefined;
};

const headsOf = (t: AskingThread): Array<{ replies?: unknown }> => [t.opener, ...t.messages].filter((h): h is { replies?: unknown } => !!h && typeof h === 'object');

/** Left open undecided, `r` stands by its own mark, beside any other question of its request. Pure. */
export const standsAlone = (r: ThreadReply, t: Pick<AskingThread, 'state' | 'askId' | 'closed'>): boolean => !!r.undecided && !!r.keptOpen && askStands(r, t as never);

/** `r` stands left open beside the question `t` itself waits on him with (in needs, or a task's question shown on it): one of its own, never that one. Pure. */
export const leftBeside = (r: ThreadReply, t: Pick<AskingThread, 'state' | 'askId' | 'closed'>): boolean => standsAlone(r, t) && !(!!r.askId && r.askId === t.askId);

/** The decisions a write of the agent left open on `t`, which wait on him whatever its state says; one in words, that he acknowledged, waits no more. Pure. */
export function keptDecisions(t: AskingThread): ThreadReply[] {
  if (t.closed || isPointerThread(t as never)) return [];
  return headsOf(t).flatMap((h) => validReplies(h.replies).filter((r) => standsAlone(r, t)));
}

/** The decisions left open on `t` when it was closed, which its close ended: opened again, none of them waits by itself (undecided-write.ts). Pure. */
export const heldOnClose = (t: AskingThread): ThreadReply[] => (t.closed ? keptDecisions({ ...t, closed: undefined }) : []);

/** `t` asks him a decision of its own now: it is in needs, or one was left open on it. */
export const asksDecision = (t: AskingThread): boolean => !t.closed && (t.state === 'needs' || keptDecisions(t).length > 0);

/** `t` is in needs with another question than `id`. */
export const asksAnother = (t: AskingThread, id: string | undefined): boolean => t.state === 'needs' && !!t.askId && t.askId !== id;

/**
 * The question of an item with an end of its own: the live letter or Board choice the thread waited with, or its task's report. `after`: the
 * thread as a write leaves it. A letter or a choice that write did not end still waits on him, so the write takes its question no more than any
 * other (2026-12-27: an agent's plain answer took a waiting letter's question off his card). On a card that asks another question of its own the
 * place of the report shows nothing, so there the report's question stands by its message as any he has not answered.
 */
export function ofItem(r: ThreadReply, t: AskingThread, after?: AskingThread): boolean {
  if ([t.reportAsk, after?.reportAsk].some((place) => !!place && r.askId === place.id)) return !asksAnother(after ?? t, r.askId);
  type Item = { done?: boolean; off?: boolean } | undefined;
  const live = (i: Item, now?: Item) => !!i && !i.done && !(after && !!now && !now.done && !now.off);
  return t.state === 'needs' && (live(t.letter, after?.letter) || live(t.choice, after?.choice)) && (!r.askId || !t.askId || r.askId === t.askId);
}

/** The decisions that waited on him on `before`, by the head they stand under, that no item ends: what a plain write may not take (`after`: the thread as it leaves it). */
export function undecidedOn(before: AskingThread, replies: readonly ThreadReply[], after?: AskingThread): ThreadReply | null {
  if (!eachMessageRead()) return null;
  const r = standingAsk(replies, before as never);
  return r && askStands(r, before as never) && !ofItem(r, before, after) ? r : null;
}

/** The write says the question is void, on a card that stays open: a new `outdated` line, on one that leaves him. */
export const saysVoid = (before: AskingThread, t: AskingThread): boolean => t.state !== 'needs' && !!t.outdated && t.outdated.at !== before.outdated?.at;

/** `r` kept open by a write that would have ended it: standing by its own mark from now on. `alike`: its id was given by likeness of words. */
export const leftOpen = (r: ThreadReply, at: string, alike = false): ThreadReply => (r.undecided && r.keptOpen ? r : { ...r, undecided: true, keptOpen: r.keptOpen ?? at, ...(alike ? { askIdAlike: true as const } : {}) });

/** His message `m`, new on `t`, answers a question left open there: words on the thread while it is the only one, or in its own box. Pure. */
export function endsUndecided(t: AskingThread, m: { re?: string; reReplies?: readonly string[]; inBox?: unknown }): boolean {
  const kept = keptDecisions(t);
  return m.re || m.inBox ? kept.some((r) => !!m.reReplies?.includes(r.name)) : kept.length === 1;
}

/**
 * The questions that wait on `t`, that no item ends: several may stand under one message of his (a merge, or one asked beside one left
 * open). THE one reading of what waits on a card, whatever state the card is in: oneWaiting and what a new question leaves beside it
 * (thread-requests-replies.ts staysBeside) read it too. `after`: the card as a write leaves it. Where that puts another question in the place of
 * the report's, which the card only showed, the message that asks that one is among them: he has not answered it. Pure.
 */
export function questionsOn(t: AskingThread, after?: AskingThread): ThreadReply[] {
  if (t.closed) return [];
  const asked = requestsOf(t as never).flatMap((v) => undecidedOn(t, v.replies, after) ?? []), one = (a: ThreadReply, b: ThreadReply) => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);
  const shown = after && t.reportAsk && asksAnother(after, t.reportAsk.id) ? headsOf(t).flatMap((h) => validReplies(h.replies)).filter((r) => r.kind === 'ask' && r.askId === t.reportAsk!.id && !decisionSettled(r)).slice(-1) : [];
  return [...asked, ...[...shown, ...keptDecisions(t)].filter((r, i, all) => !ofItem(r, t, after) && all.findIndex((x) => one(x, r)) === i && !asked.some((x) => one(x, r)))];
}

/** The id of the one question that waits on `t`: which one decision="same" and `covers` name. Undefined where none or several wait, for then they name none. Pure. */
export function oneWaiting(t: AskingThread | undefined): string | undefined {
  if (!t || t.closed) return undefined;
  const waits = [...new Set([...(t.state === 'needs' ? [t.askId] : []), ...questionsOn(t).map((r) => r.askId)])];
  return waits.length === 1 ? waits[0] : undefined;
}

/** The question left open on `t` beside its own whose id is `id` (one a merge brought, say): what a write that names it asks again. Pure. */
export const keptById = (t: AskingThread, id: string | undefined): ThreadReply | undefined => (id && id !== t.askId ? keptDecisions(t).reverse().find((r) => r.askId === id) : undefined);

/**
 * What a write that names the question `id` of `t` leaves out is read from: that question as it was; or, where the write puts it in the very words
 * of another one that waits there (`ask`), the two are one, and it is read from that newer one. Undefined: `id` names none left open here. Pure.
 */
export function leftOutFrom(t: AskingThread, id: string | undefined, ask: string | undefined): ThreadReply | undefined {
  const named = keptById(t, id);
  return named && !sameQuestionText(named, { ask }) ? questionsOn(t).find((r) => r.askId !== named.askId && sameQuestionText(r, { ask })) ?? named : named;
}
