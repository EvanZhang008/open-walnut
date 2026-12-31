/**
 * The card's own Acknowledge (OrgThreads.tsx ThreadCard), decided here so the card and the guard of
 * the results group (tests/web/results-ack-guard.test.ts) read one rule: what its press sends, and
 * whether the card draws it. A card in the results group (`read`) always offers
 * an Acknowledge, a box's or this one: `ackOffer` says which. Pure.
 */
import { hasThreadNews, isInterim, unreadReplyOf, type CardEntry, type CardView, type ThreadExchange, type ViewMessage } from '@open-walnut/thread-view';
import { doneKind, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThreadPatch } from '@/api/org-threads';
import { owesHim } from '../../../../src/core/org/thread-answer-ack';
import { showsAcknowledge } from './thread-card-actions';
import { cardAckKept, hasBoxAck, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import { ackEveryCard } from './ack-every-card';
import { acksOf } from './request-one-answer';
import type { ServedStatus5 } from './conversation-status';

/**
 * The one patch that reads several answers as he saw them (`{ id, at }` each, as drawn, and the `words` of one named by itself: the server skips it once it says others): the card's
 * Acknowledge of its entries (cardAckPatch) and the boxed card's "Acknowledge n replies" (boxesAckAll).
 */
export const ackAnswersPatch = (seen: readonly { id: string; at: string; words?: string }[]): OrgThreadPatch => ({ ack_answers: seen.map(({ id, at, words }) => ({ id, at, ...(words !== undefined ? { words } : {}) })) });

/** A patch that only reads replies (a box's or a card's Acknowledge, nothing else). */
export const readsOnly = (p: OrgThreadPatch): boolean => !!p.ack_answers?.length && Object.keys(p).every((k) => k === 'ack_answers');
/**
 * Two such patches of one card as one, the first's replies then the second's: what the list draws
 * while both writes are out (useOrgThreads.ts update, which keeps one pending patch per card). Null
 * when either does more than read replies.
 */
export const bothReads = (first: OrgThreadPatch, then: OrgThreadPatch): OrgThreadPatch | null =>
  readsOnly(first) && readsOnly(then) ? ackAnswersPatch(first.ack_answers!.concat(then.ack_answers!)) : null;

/** An entry as the card's Acknowledge sends it: its key and the words' time. */
export const ackSeenOfEntry = (e: Pick<CardEntry, 'ackId' | 'kind' | 'at'>): { id: string; at: string } => ({ id: e.ackId ?? e.kind, at: e.at });

/** What the card is besides its words: each takes the card's own Acknowledge away (an ask row answers it, or the AI places it). */
export interface CardAckGates {
  /** threads_reply_is_card in force as the server reads it. */
  replyCard: boolean;
  /** Its decision is asked in a task; it holds the task's own ask; he acknowledged it already. */
  asked: boolean; held: boolean; known: boolean;
  /** It waits on his decision in its ask row; it holds a Board choice; it answers a decision letter. */
  needs: boolean; choice: boolean; letter: boolean;
}

/** Every gate of a card besides the switch, by name: a new gate fails the type check until named here (tests/web/card-live-gates-render.test.ts draws each). */
const GATE_NAMES: Record<Exclude<keyof CardAckGates, 'replyCard'>, true> = { asked: true, held: true, known: true, needs: true, choice: true, letter: true };
export const CARD_GATES = Object.keys(GATE_NAMES) as ReadonlyArray<keyof typeof GATE_NAMES>;

/** The entries and the holding rows the card draws (none on a card whose body is its ask or his acknowledgement). */
export function cardDrawn<M extends ViewMessage>(card: CardView<M>, g: Pick<CardAckGates, 'replyCard' | 'asked' | 'held' | 'known'>): { entries: CardEntry<M>[]; holding: CardView<M>['waiting'] } {
  const own = g.replyCard && !g.asked && !g.held && !g.known;
  return { entries: own ? card.entries ?? [] : [], holding: own ? card.waiting.filter(isInterim) : [] };
}

/**
 * What the card's Acknowledge sends: with a question on holding words, the answers drawn (an entry of
 * his message among them), so the card stays; with a question of his that has no answer yet (the card
 * owes him one, owesHim), every entry drawn, so the card stays as the server keeps it (never drawn
 * closed and back); else every entry when there are several, or the close. Null: nothing to send.
 */
export function cardAckPatch<M extends ViewMessage>(t: { messages: readonly ViewMessage[] }, card: CardView<M>, g: Pick<CardAckGates, 'replyCard' | 'asked' | 'held' | 'known'>): OrgThreadPatch | null {
  const { entries, holding } = cardDrawn(card, g);
  const owes = g.replyCard && !g.asked && !g.held && !g.known && owesHim(t);
  if (holding.length) return entries.some((e) => e.ackId) ? ackAnswersPatch(entries.map(ackSeenOfEntry)) : null;
  if (owes) return entries.length ? ackAnswersPatch(entries.map(ackSeenOfEntry)) : null;
  return entries.length > 1 ? ackAnswersPatch(entries.map(ackSeenOfEntry)) : { close: 'acked' };
}

/** The fewest open boxes with an Acknowledge of their own for which a card drawn as boxes adds its own button (one: that box's is the card's only one). */
export const ACK_ALL_MIN = 2;
/** Whether a key that reads `n` answers is one for several. */
export const readsSeveral = (n: number): boolean => n >= ACK_ALL_MIN;

/** The same key where each question of his is one card (threads_request_response): it counts the Requests. */
export const ackRequestsLabel = (n: number): string => `Acknowledge ${n} ${n === 1 ? 'request' : 'requests'}`;
/** That key where a box it reads has no title, so is no Request to count: it reads every answer in them, and a number of boxes would read as a number of answers, which may be higher. */
export const ACK_ALL_LABEL = 'Acknowledge all';
/** The words of that button, for `n` replies: the one place they are written (one left, as his presses one by one leave it). */
export const ackRepliesLabel = (n: number): string => `Acknowledge ${n} ${n === 1 ? 'reply' : 'replies'}`;

/**
 * The card's own button on a card drawn as boxes (each box has its own Acknowledge, and the card has one
 * for them all): "Acknowledge n replies", n the open boxes drawn with an Acknowledge of their own that
 * his press has not greyed (`greyed`, the stay's box set: the count follows his presses one by one), at
 * least ACK_ALL_MIN. Its press reads exactly those, each as drawn, in one write (ackAnswersPatch). A box
 * behind Earlier is neither counted nor read. None on the compact card (it draws only its newest box, so
 * the button would read boxes he cannot see there), on a card waiting on his decision (its decision
 * answers it; its row is the decision's), or on a closed card. `min`: the fewest it counts (ACK_ALL_MIN;
 * 1 for a card that has the button already, whose count follows his presses down to one: CardAckAll.tsx). `left`: what a box
 * still holds for him, where it is asked by its messages and not by its one mark (a decision's box has none, and may hold some). Pure.
 */
export function boxesAckAll<B extends Marked>(t: { closed?: unknown }, boxes: { decision: B | null; open: readonly B[] }, opts: { compact?: boolean; decides?: boolean; greyed?: (ack: { id: string; at: string }) => boolean; min?: number; left?: LeftOf<B> } = {}): { n: number; patch: OrgThreadPatch } | null {
  if (opts.compact || opts.decides || t.closed) return null;
  const leftOf = opts.left ?? leftByMark(opts.greyed);
  const left = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open].map(leftOf).filter((names) => names.length > 0);
  // One answer filed in two boxes is named once: the Undo of this press is found by exactly the names the server filed.
  const names = [...new Map(left.flat().map((a) => [`${a.id} ${a.at}`, a])).values()];
  return left.length >= (opts.min ?? ACK_ALL_MIN) && left.length > 0 ? { n: left.length, patch: ackAnswersPatch(names) } : null;
}
/** What a box still holds for him, by the names a press reads it by; none: nothing. A box of several messages is asked by each of them (RequestCard.tsx holdsOf). */
type LeftOf<B> = (b: B) => ReturnType<typeof acksOf>;
type Marked = Pick<CardBox, 'ack' | 'also' | 'live'>;
/** A box that is one message: all of it, till his press greyed it. */
export const leftByMark = (greyed?: (ack: { id: string; at: string }) => boolean): LeftOf<Marked> => (b) => (b.ack && !greyed?.(b.ack) ? acksOf(b) : []);

/**
 * What that button reads at a press now, on a card that has it (boxesAckAll): the boxes with their own
 * Acknowledge that his presses have not greyed (`greyed`) and whose answer is not still being written
 * (never read by the button). Null: the card has no such button, or nothing is left for it to read.
 * The rule for a combined box, which draws no key of its own
 * while this one reads exactly its replies (thread-compact-model.ts compactOwnKey). Pure.
 */
export function ackAllNow<B extends Marked>(t: { closed?: unknown }, boxes: { decision: B | null; open: readonly B[] }, opts: { compact?: boolean; decides?: boolean }, greyed: (ack: { id: string; at: string }) => boolean): { n: number; patch: OrgThreadPatch } | null {
  if (!boxesAckAll(t, boxes, opts)) return null;
  return boxesAckAll(t, boxes, { ...opts, min: 1, left: (b) => (b.live ? [] : leftByMark(greyed)(b)) });
}

/**
 * Finished, with no word on it he has not read (thread-done-kind.ts doneKind): what he picked was carried
 * out as he picked it. It draws no Acknowledge at all, the quiet one included (the pick is
 * carried out, so a further press is not needed): it leaves by itself. News on it brings the key back.
 * The server's own "done" says it first: a card whose question he answered on another one has no done time.
 */
export function doneAndRead(t: object): boolean {
  if ((t as ServedStatus5).status5?.thread === 'done') return true;
  const own = t as Parameters<typeof doneKind>[0] & Parameters<typeof hasThreadNews>[0];
  return doneKind(own) && !hasThreadNews(own);
}

/** The card draws its own Acknowledge (the actions row): its result is in, nothing else answers it, and its press sends something. */
export function cardAckDrawn(t: { closed?: unknown; state: string }, g: CardAckGates, patch: OrgThreadPatch | null): boolean {
  return !g.needs && !g.choice && !t.closed && !g.letter && !g.known && showsAcknowledge(t) && !!patch && !doneAndRead(t);
}

/** The row says the card's own words, a decision's question where one waits. An answer drawn in its own words is no question: it keeps its key. */
const isQuestion = (e: Pick<CardEntry, 'described' | 'text' | 'exchange'>): boolean => !!e.described && e.text !== e.exchange?.answer?.text.trim();
/** An entry row of the card drawn without boxes has its own Acknowledge (thread-reply-entries.tsx): the card lets each row say it (`ackEach`), and it is no decision's question. */
export function entryAckDrawn(t: { closed?: unknown }, e: Pick<CardEntry, 'ackId' | 'described' | 'text' | 'exchange'>, g: { ackEach: boolean; decision: boolean }): boolean {
  return g.ackEach && !!e.ackId && !(g.decision && isQuestion(e)) && openOrEvery(t);
}

/** A holding row of the card drawn without boxes has its own Acknowledge: words for him he has not read (unreadReplyOf, the one predicate). */
export function holdAckDrawn<M extends ViewMessage>(t: { closed?: unknown }, h: ThreadExchange<M>, ackEach: boolean): boolean {
  return ackEach && unreadReplyOf(h) && openOrEvery(t);
}

/** A row's own Acknowledge may be drawn: the card is open, or threads_ack_every_card is in force (a closed card's unread words too). */
const openOrEvery = (t: { closed?: unknown }): boolean => !t.closed || ackEveryCard();

/**
 * threads_ack_every_card (ack-every-card.ts): every card with unread words has Acknowledge, whatever
 * its state, so any of them can be marked read. The words for him an open box draws that he has not read, as
 * its Acknowledge reads them: its own Acknowledge, else an unread earlier update's (an open history box is
 * an older summary he has not read: its own Acknowledge, which a closed card does not draw, reads the
 * description at its time; thread-card-boxes-model.ts historyOf), an unread entry's, or an unread reply's
 * (unreadReplyOf, the one predicate) at the time drawn. None on a decision (only its choices answer it) or
 * a box with no words. An interim reply (`part: true`) counts as unread here: its request status stays In
 * progress (thread-requests.ts requestStatus, the one rule), yet its words are still words he has not seen,
 * so it has Acknowledge; the status word and seen are two separate things. Pure.
 */
function boxUnread<M extends ViewMessage>(b: CardBox<M>): { id: string; at: string } | null {
  if (b.kind === 'decision' || !b.text?.trim()) return null;
  if (b.ack) return b.ack;
  if (b.history) return { id: b.ackId, at: b.at };
  if (b.entry) return { id: b.ackId, at: b.at };
  return b.exchange?.answer && unreadReplyOf(b.exchange) ? { id: b.ackId, at: b.exchange.answer.at } : null;
}

/**
 * With threads_ack_every_card in force, every open box with words for him he has not read carries its
 * own Acknowledge (a closed card's, a question's still asking beside its reply, a closed card's unread
 * earlier update), reading those words alone; else the boxes as they are. The Threads card asks it
 * (OrgThreads.tsx); the switch reaches the other cards through the shared pure functions here and in
 * thread-card-actions.ts and thread-fold-default.ts (a sub-thread's card, PoppedThreadCard.tsx, through its
 * rows' keys, entryAckDrawn and holdAckDrawn; a merged row through its fold): that is intended, every card
 * he has not seen has Acknowledge. Pure but for the switch.
 */
export function everyBoxAck<M extends ViewMessage>(boxes: CardBoxes<M>): CardBoxes<M> {
  if (!ackEveryCard() || boxes.open.every((b) => b.ack || !boxUnread(b))) return boxes;
  return { ...boxes, open: boxes.open.map((b) => (b.ack ? b : { ...b, ack: boxUnread(b) })) };
}

/**
 * The words for him a card drawn without boxes shows that he has not read, as an Acknowledge reads them:
 * each entry drawn (never a decision's question) and each holding row with an unread reply. Pure.
 */
export function unreadDrawn<M extends ViewMessage>(drawn: { entries: readonly CardEntry<M>[]; holding: readonly ThreadExchange<M>[] }, decision: boolean): Array<{ id: string; at: string }> {
  const entries = drawn.entries.filter((e) => !(decision && isQuestion(e))).map(ackSeenOfEntry);
  const holding = drawn.holding.flatMap((h) => {
    const id = h.messages[h.messages.length - 1]?.id;
    // An unread reply has its answer (unreadReplyOf): its time is what the press names.
    const at = h.answer?.at;
    return unreadReplyOf(h) && at && id ? [{ id, at }] : [];
  });
  return [...entries, ...holding];
}

/**
 * The card's own Acknowledge with threads_ack_every_card in force, on a card drawn without boxes: some
 * word for him it shows unread has no Acknowledge of its own (a node entry with no message to name on a
 * card still at work, the card's own key not drawn). What its press reads: exactly the unread words the
 * card draws (sent through ackAnswersPatch): never a close, never a state, never a decision. Null: the switch is off,
 * the card's own Acknowledge is drawn, or each unread word has its key. Pure but for the switch.
 */
export function everyCardAckSeen<M extends ViewMessage>(t: { closed?: unknown }, drawn: { entries: readonly CardEntry<M>[]; holding: readonly ThreadExchange<M>[] }, g: { ackEach: boolean; decision: boolean; cardAck: boolean }): Array<{ id: string; at: string }> | null {
  if (!ackEveryCard() || g.cardAck) return null;
  const seen = unreadDrawn(drawn, g.decision);
  const keyed = drawn.entries.every((e) => (g.decision && e.described) || entryAckDrawn(t, e, g)) && drawn.holding.every((h) => !unreadReplyOf(h) || holdAckDrawn(t, h, g.ackEach));
  return seen.length && !keyed ? seen : null;
}

/**
 * The card of a task below (PoppedThreadCard.tsx): its own Acknowledge closes the result it carries for
 * his thread (core/org/thread-subject-pairs.ts), drawn where its group is the results group and not for
 * an unread reply (that reply's box or row carries its own). Pure.
 */
export function poppedCardAck(t: { carries?: unknown }, group: ThreadGroup, stands?: string): boolean {
  return !!t.carries && group === 'read' && !stands;
}

/** Where a card drawn without boxes offers his Acknowledge: the card's own, a row's, or none. */
function unboxedOffer<M extends ViewMessage>(t: { closed?: unknown }, card: CardView<M>, cardOwn: boolean, rows: { ackEach: boolean; decision: boolean }): 'card' | 'row' | null {
  if (cardOwn) return 'card';
  const entries = card.entries ?? [];
  if (entries.some((e) => entryAckDrawn(t, e, rows))) return 'row';
  return card.waiting.filter(isInterim).some((h) => holdAckDrawn(t, h, rows.ackEach)) ? 'row' : null;
}

/**
 * Where a card offers his Acknowledge: a box's (`box`), the card's own (`card`: without boxes always
 * where it draws one, with boxes only while no box carries one, cardAckKept), a row's of a card drawn
 * without boxes (`row`), or none. `popped`: the card of a task below, with its group and its `stands`
 * (poppedCardAck). `rows`: a card drawn without boxes, whether each row says it (`ackEach`) and whether it
 * waits on his decision. Pure.
 */
export function ackOffer<M extends ViewMessage>(t: { closed?: unknown; state: string; carries?: unknown; messages: readonly M[] }, card: CardView<M>, boxes: CardBoxes<M> | null, g: CardAckGates, opts: { popped?: { group: ThreadGroup; stands?: string }; rows?: { ackEach: boolean; decision: boolean } } = {}): 'box' | 'card' | 'row' | null {
  if (boxes && hasBoxAck(boxes)) return 'box';
  const own = opts.popped ? poppedCardAck(t, opts.popped.group, opts.popped.stands) && (!boxes || cardAckKept(true, boxes)) : cardAckDrawn(t, g, cardAckPatch(t, card, g));
  if (boxes) return own ? 'card' : null;
  return unboxedOffer(t, card, own, opts.rows ?? { ackEach: false, decision: false });
}
