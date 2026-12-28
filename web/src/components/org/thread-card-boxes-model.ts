/**
 * Which boxes a thread card draws with the experiment threads_card_boxes on (thread-card-boxes.tsx;
 * 2026-12-05, the user's pick of option 1: "every follow-up has a question I asked and its answer,
 * that is all"). Pure: the drawing reads only this.
 *
 * The data already pairs each message of his with its answer (cardView with the `reply` option:
 * thread-card-entries.ts cardEntriesOf, its `waiting`); this module only sorts those into boxes:
 *
 *   answer    an unread entry of his messages and its answer: its own Acknowledge (the entry's)
 *   holding   his messages on holding words ("still looking"): no Acknowledge, "No answer yet";
 *             words for him there are marked seen once the box was on his screen (`seen`). With
 *             threads_holding_ack in force, words of the node there (any: answerForHim, hasNodeWords) he has not
 *             read get their own Acknowledge instead, and the time line says the work goes on (boxFootOf)
 *   waiting   his messages with no answer yet: "No answer yet", no Acknowledge
 *   update    the node's own news that answers no question of his (a summary it wrote), with its own
 *             Acknowledge
 *   opener    the node's first post on a thread it opened, with its own Acknowledge while unread
 *   decision  on a card waiting on his decision: one box, by when it was asked (boxesInTimeOrder),
 *             its question, description, choices and own field (thread-decision-box.tsx)
 *
 * Open boxes are oldest first. "No answer yet" is drawn only for what the server says still asks the
 * node for an answer (cardView `asks`: in its `waiting`, and asking one, asksAnswer; review round 2,
 * R2-1). Behind the one "Earlier · N" row goes what he already read (the server's `known`) and his
 * messages that wait for nothing (a plain "ok, thanks", an old question the summary answered since):
 * nothing there is his to acknowledge. The summary a newer one replaced (`history`, the node's earlier
 * update) is never a part of a box: a box draws only his messages, one answer, its keys and its time
 * line (2026-12-05, one reply is one thing, point 7). The earlier note a write carried is never a box
 * of its own, read or not (2026-12-06, one thing is one box): it is one entry behind Earlier, marked
 * new while its summary is unread (that summary's Acknowledge reads both), and the Earlier row says
 * how many such entries it holds. An older summary under a newer answer he has not read keeps its own
 * box with its own Acknowledge (an update and an answer are two things). An answer he has not read (one reply shared with another thread)
 * is an open box, with the Acknowledge the server takes for it (review round 1, S3).
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import { hasNodeWords, holdingAckRead } from '@open-walnut/thread-view';
import { askedAfterSummary } from '../../../../src/core/org/choice-reads';
import { NO_ANSWER_YET, STILL_WAITING, STILL_WORKING } from '../../../../src/core/org/thread-card-words';
import { replyOfBox } from '../../../../src/core/org/thread-requests';
import { NO_REPLY } from '../../../../src/core/org/box-ref';
import { askingUnder } from '../../../../src/core/org/same-question';
import { stripMarkdown } from '../../../../src/core/boards/board-summary-text';
import { isLocalWords } from './thread-drawn-now';
import { flat, type BoxKind, type CardBox, type CardBoxes } from '../../../../src/core/org/thread-card-boxes';

// Which boxes a card has is one rule for the page and the server (core/org/thread-card-boxes.ts):
// what is below is only what the drawing adds to it.
export * from '../../../../src/core/org/thread-card-boxes';

/**
 * A box's time line, the ONE place it is decided for every kind (thread-card-boxes.tsx): none while
 * the words are being written; a box of his still waiting says so with when he asked, except, with
 * threads_holding_ack in force, a box with words of the node on it (hasNodeWords, of any length: the
 * foot never says "No answer yet" under a reply): there what the node said, "Still working" or
 * "Still waiting" (the card waits, `state` pending, or the row handed it on to no known task) with
 * their time, and the time alone under a hand-off's "Waiting for the result from" line (its tasks,
 * `handedTo`), a hand-off recorded with no words too. A box of his that no longer waits (`waits`
 * false: the server marked it answered past, toldWaits) says none of these: its time
 * alone, and so does one with words of the node that draws its status word (`word`): the word says
 * where it stands, and a second one beside it ("Needs you · Still waiting") contradicts it.
 * Every other box: its time, else "before" the summary it sits under. Pure but for the switch.
 */
export function boxFootOf<M extends ViewMessage>(b: Pick<CardBox<M>, 'kind' | 'at' | 'asked' | 'before' | 'handedTo' | 'exchange' | 'waits'>, opts: { earlier: boolean; state?: string; word?: boolean }, clock: (at: string) => string): string | null {
  const waits = !opts.earlier && (b.kind === 'waiting' || b.kind === 'holding') && b.waits !== false;
  const held = b.kind === 'holding' ? b.exchange?.answer : undefined;
  // With threads_holding_ack in force: "No answer yet" only where no words of the node are (hasNodeWords).
  if (waits && held && holdingAckRead() && (hasNodeWords(held.text) || !!b.handedTo?.length)) {
    if (b.handedTo?.length || opts.word) return clock(b.at);
    return `${opts.state === 'pending' || held.handedTo !== undefined ? STILL_WAITING : STILL_WORKING} · ${clock(b.at)}`;
  }
  if (waits) return `${NO_ANSWER_YET} · ${clock(b.asked ?? b.at)}`; // empty-state-ok: a box's own line (his message waits for its answer), not an empty list
  return b.at ? clock(b.at) : b.before ? `before ${clock(b.before)}` : '';
}

/** The first words of a message as a line or a menu row names it, plain: no marks of their look, a link as its title (2026-12-28: "**" and brackets stood in the line). Pure. */
export function opening(text: string): string {
  const words = stripMarkdown(text);
  return words.length > 32 ? `${words.slice(0, 32).replace(/\s+\S*$/, '')}…` : words;
}

/**
 * Which kinds of live box take his words from the card's one field (threads_box_input): `true`, or why
 * not. A send from that field files under the newest box that takes them (replyBoxOf), and follows up
 * that box alone (core/org/thread-box-follow-up.ts). Guard: tests/web/thread-box-input-guard.test.ts (a
 * kind that draws its own Acknowledge takes words or says why here).
 */
export const BOX_INPUT: Record<BoxKind, true | string> = {
  answer: true, holding: true, waiting: true, update: true, opener: true,
  // An open decision takes the card's one field's words itself (card-field-slot.ts): his reply answers or asks about it.
  decision: 'an open decision takes the card\'s one field\'s words itself (card-field-slot.ts), never as a Follow up of a box',
};

/** Something of `b` is on the server: his own words on their way have no name a send could give. Pure. */
export const filed = (b: { messages?: ReadonlyArray<{ id: string }> }): boolean => !b.messages?.length || b.messages.some((m) => !isLocalWords(m));

/**
 * The ONE rule of whether a box takes his words from the card's one field (threads_box_input): a live
 * box (never one behind Earlier, never the new words of a box held above his press, `part`) of a kind
 * that takes them (BOX_INPUT). Pure.
 */
export function drawsBoxField<M extends ViewMessage>(b: Pick<CardBox<M>, 'kind' | 'part'> & { messages?: readonly M[] }, earlier = false): boolean {
  return !earlier && !b.part && BOX_INPUT[b.kind] === true && filed(b);
}

/**
 * The box a send from the card's one field files under when no open decision takes it (2026-12-20, the
 * task owner: the one field is the card's, at its end; his reply to the newest answer goes there, as on
 * 2026-12-07): the newest live box that takes words (drawsBoxField). Read at his send, so a
 * newer box that came while he typed takes it (card-field-target.ts sendTargetOf). None: a plain Follow up of the card. Pure.
 */
export function replyBoxOf<M extends ViewMessage>(b: Pick<CardBoxes<M>, 'open'>): CardBox<M> | null {
  return b.open.filter((x) => drawsBoxField(x)).at(-1) ?? null;
}

/**
 * The open boxes as drawn, the decision box among them by when the decision was asked (2026-12-08,
 * round 2, B3: nothing he looks at moves because something was added, and the newest is at the
 * bottom): after every box asked before it, before the follow-ups he typed after it. With no time
 * it is the newest: last. On a card with no other box it is the first and only one. Pure.
 */
export function boxesInTimeOrder<M extends ViewMessage>(b: Pick<CardBoxes<M>, 'decision' | 'open'>): CardBox<M>[] {
  const { open, decision: d } = b;
  if (!d) return open;
  if (!d.at) return [...open, d];
  const i = open.findIndex((x) => (x.asked ?? x.at) > d.at);
  return i < 0 ? [...open, d] : [...open.slice(0, i), d, ...open.slice(i)];
}

/**
 * A formal thread's conversations as ONE time line, oldest at the top (threads_conversation_status;
 * review r1 of 2026-12-18, P1: the boxes he read were drawn as a group above the open ones, so a reply
 * he acknowledged at 12:00 sat above one from 09:00 he had not read, and the newest could hide behind
 * Load earlier). The boxes he read (`earlier`) take their place among the drawn ones by when they were
 * asked; read-ness never reorders. Only the read ones older than every drawn box hide behind Load
 * earlier (`hidden`, a prefix of the line); with no drawn box every read one does. A read
 * box with no time is the oldest; a drawn one with no time the newest. `drawn` keeps its own order.
 *
 * The thread's first post is one message of the line like any other, his or the node's: placed by its
 * time, hidden once read (2026-12-23, the user: "there is nothing special about the first sentence"; the
 * title, the TLDR and the Description say what the thread is about). Pure.
 */
export function timeLineOf<B extends { asked?: string; at: string }>(drawn: readonly B[], earlier: readonly B[]): TimeLine<B> {
  const when = (b: B): string => b.asked ?? b.at;
  // Stable: two read boxes of the same time keep the order the model gave them.
  const read = earlier.map((b, i) => ({ b, i })).sort((x, y) => when(x.b).localeCompare(when(y.b)) || x.i - y.i).map((x) => x.b);
  const line: Array<{ b: B; earlier: boolean }> = [];
  let i = 0;
  for (const d of drawn) {
    const k = when(d);
    while (i < read.length && (!k || when(read[i]!) <= k)) line.push({ b: read[i++]!, earlier: true });
    line.push({ b: d, earlier: false });
  }
  while (i < read.length) line.push({ b: read[i++]!, earlier: true });
  const cut = line.findIndex((x) => !x.earlier);
  const n = cut < 0 ? line.length : cut;
  return { hidden: line.slice(0, n).map((x) => x.b), shown: line.slice(n) };
}

/**
 * threads_keys_below: every message of a card in ONE line by time, and one judge of it, `done` (its status word says he
 * is through with it): a done one is behind Load earlier wherever it stands, the rest show (2026-12-24, the user: "if
 * you do not put the acknowledged ones there, what is Load earlier for?"). `keeps`: a done one that stays in front of
 * him all the same (drawn-open.ts). An earlier note has no time of its own: it goes before the words it sits under. Pure.
 */
export function doneLineOf<B extends { key: string; asked?: string; at: string; before?: string }>(drawn: readonly B[], earlier: readonly B[], done: (b: B, earlier: boolean) => boolean, keeps: (b: B) => boolean = () => false): TimeLine<B> & { all: Array<{ b: B; earlier: boolean; done: boolean }> } {
  // By the time the open ones are in order by (their answer's), so one read while he looks keeps its place.
  const when = (b: B): string => b.at || b.before || b.asked || '';
  const read = earlier.map((b, i) => ({ b, i })).sort((x, y) => when(x.b).localeCompare(when(y.b)) || Number(!!x.b.at) - Number(!!y.b.at) || x.i - y.i).map((x) => x.b);
  const line: Array<{ b: B; earlier: boolean }> = [];
  let i = 0;
  for (const d of drawn) {
    const k = when(d);
    while (i < read.length && (!k || when(read[i]!) <= k)) line.push({ b: read[i++]!, earlier: true });
    line.push({ b: d, earlier: false });
  }
  while (i < read.length) line.push({ b: read[i++]!, earlier: true });
  const all = line.map((x) => ({ ...x, done: done(x.b, x.earlier) }));
  const past = (x: { b: B; done: boolean }) => x.done && !keeps(x.b);
  return { all, hidden: all.filter(past).map((x) => x.b), shown: all.filter((x) => !past(x)) };
}

/** The Acknowledge of the update an earlier one is carried by: it reads both. Pure. */
const carrierOf = <M extends ViewMessage>(b: Pick<CardBoxes<M>, 'open'>): CardBox<M>['ack'] | null => b.open.find((x) => (x.kind === 'update' || x.fromUpdate) && !!x.ack)?.ack ?? null;
/** The Acknowledge that reads the note `b`: that update's, or, where an answer of his said the summary the note sits under, that answer's. Pure. */
const readerOf = <M extends ViewMessage>(boxes: Pick<CardBoxes<M>, 'open'>, b: CardBox<M>): CardBox<M>['ack'] | null => carrierOf(boxes) ?? [...boxes.open].reverse().find((x) => !!x.ack && x.ack.at >= (b.before ?? ''))?.ack ?? null;
/** The Acknowledge that reads `b` with no key of its own: an earlier update he has not read, by the newest one that carries it. Pure. */
export const readsWithOf = <M extends ViewMessage>(boxes: Pick<CardBoxes<M>, 'open'>, b: CardBox<M>): CardBox<M>['ack'] | null => (b.unread && !b.ack ? b.readBy ?? readerOf(boxes, b) : null);
/** How many earlier updates he has not read another message's Acknowledge reads, those `greyed` by his press left out: each is in sight (threads_keys_below, doneLineOf). Pure. */
export const carriedShown = <M extends ViewMessage>(b: Pick<CardBoxes<M>, 'open' | 'earlier'>, greyed: (a: { id: string; at: string }) => boolean): number =>
  b.earlier.filter((x) => { const a = readsWithOf(b, x); return !!a && !greyed(a); }).length;

/** A card's boxes as drawn: the ones behind its fold, the rest in order. */
export interface TimeLine<B> { hidden: B[]; shown: Array<{ b: B; earlier: boolean }> }

/**
 * What a send from box `b` names (core/org/thread-box-follow-up.ts BoxRef): its ack id, and its Acknowledge's time when it
 * draws one. A key that names one reply ("#5 A3", request-unread-in-view.ts) is no id a send carries: the last message of
 * his in that Request, and the reply, which his words read alone. A decision is never named so: it would take them as its
 * answer. A box under his words whose key is the thread's newest words ("description") names those words of his, and the reply
 * they are: named by the summary, what he typed there was a Request of its own (2026-12-25). Pure.
 */
export function boxRefOf<M extends ViewMessage>(b: Pick<CardBox<M>, 'ackId' | 'ack' | 'messages'>, all: ReadonlyArray<{ id: string }> = b.messages): { re: string; at?: string; replies?: string[] } {
  type Asked = { id: string; req?: number; reqNode?: string; replies?: ReadonlyArray<{ name: string; kind: string; at?: string }> };
  // His short word on an answer stands in the box it is about, and is no question: what he writes next is under the question (request-reactions.ts).
  const named = replyOfBox(b.ackId), his = [...b.messages].reverse().find((m) => !(m as { reactsTo?: unknown }).reactsTo) ?? b.messages[b.messages.length - 1];
  // A message of his not filed yet has no name on the server: the one before it in the box.
  if (isLocalWords({ id: b.ackId })) return { re: [...b.messages].reverse().find((m) => !isLocalWords(m))?.id ?? 'description' };
  if (b.ackId === 'description' && his) {
    const asked = (all as readonly Asked[]).find((m) => m.id === his.id);
    const said = asked?.req === undefined ? undefined : asked.replies?.find((r) => r.kind !== 'ask' && r.at === b.ack?.at);
    if (said || (asked?.req !== undefined && !b.ack)) return { re: his.id, ...(said ? { replies: [said.name] } : {}) };
  }
  if (named) {
    const mine = (all as readonly Asked[]).filter((m) => m.req === named.req && m.reqNode === named.node);
    const asks = mine.some((m) => m.replies?.some((r) => r.name === named.name && r.kind === 'ask'));
    const re = mine[mine.length - 1]?.id ?? b.messages[b.messages.length - 1]?.id;
    return re ? { re, ...(asks ? {} : { replies: [named.name] }) } : { re: 'description' };
  }
  return { re: b.ackId, ...(b.ack ? { at: b.ack.at } : {}) };
}

/**
 * What his words from box `b` of `t` name: a decision's box, the message of his it was asked under, so they are in the
 * Request the decision stands in (2026-12-26: named by the summary they were a "Message" of no Request after a reload), and
 * no reply there: that is a place, and an answer beside the decision, unread, was marked by a line he typed under it. Any
 * other box as boxRefOf says. Never the asking itself: only his answer to it ends it. Pure.
 */
export function wordsRefOf(t: Parameters<typeof askingUnder>[0], b: Pick<CardBox, 'ackId' | 'ack' | 'kind' | 'under'> & { messages: ViewMessage[] }): { re: string; at?: string; replies?: string[] } {
  const under = b.under ?? (b.kind === 'decision' ? askingUnder(t) : undefined);
  return under ? { re: under, replies: [NO_REPLY] } : boxRefOf(b, t.messages);
}

/** The message of his the decision his card draws (`t`, the thread as he answered it) stands under on the thread now. Pure. */
export const decisionUnder = (live: Parameters<typeof askingUnder>[0], t: Parameters<typeof askingUnder>[0]): string | undefined => askingUnder(t.askId ? { messages: live.messages, askId: t.askId } : t);

/** Some box of the card carries its own Acknowledge (the card then draws no card-wide one). Pure. */
export function hasBoxAck(b: Pick<CardBoxes, 'decision' | 'open'>): boolean {
  return !!b.decision?.ack || b.open.some((x) => !!x.ack);
}

/** How many entries behind Earlier he has not read (the count behind the Earlier row's unread dot). Pure. */
export function earlierNew(b: Pick<CardBoxes, 'earlier'>): number {
  return b.earlier.filter((x) => x.unread).length;
}

/**
 * What the unread dot of a folded Earlier means, said where it adds no visible word (its hover title; a
 * signal is one plain dot, walnut-ui-requirements rule 17): how many earlier updates of the node behind
 * the fold he has not read. Only those are ever marked unread there (core/org/thread-card-boxes.ts
 * historyOf: the earlier note a newer summary carries), never a reply. Pure.
 */
export const earlierNewTitle = (n: number): string => `${n} earlier ${n === 1 ? 'update' : 'updates'} you have not read`;

/**
 * What the compact card's line counts (compactLineOf), `drawn` of the open boxes drawn: the read holding
 * boxes moved behind Earlier (heldRead, threads_holding_ack) are counted as the open boxes they were
 * before that rule, so the line is what it was for the same card (review of 2026-12-08, P3b). Pure.
 */
export function compactCountsOf(b: Pick<CardBoxes, 'open' | 'earlier'>, drawn: number): { others: number; earlier: number } {
  const held = b.earlier.filter((x) => x.heldRead).length;
  return { others: b.open.length + held - drawn, earlier: b.earlier.length - held };
}

/** The Earlier row's name for a screen reader: its count, and how many of them he has not read (the dot says it on screen). Pure. */
export const earlierName = (n: number, unread: number, word = 'Earlier'): string => `${word}, ${n} ${n === 1 ? 'entry' : 'entries'}${unread > 0 ? `, ${unread} unread` : ''}`;

/**
 * A formal card's Load earlier, named with the words it shows (the name holds its label): "Load
 * earlier" folded, "Hide earlier" open, the unread count only folded (open, the entries carry their own dots). Pure.
 */
export const loadEarlierName = (open: boolean, n: number, unread: number): string => earlierName(n, open ? 0 : unread, open ? 'Hide earlier' : 'Load earlier');

/**
 * The one line of the compact card (above a chat) that opens the card whole, or none (review of
 * 2026-12-06, M1): the compact card draws its newest open box alone and no Earlier row, so the line
 * counts the other open boxes, and carries the one unread dot while Earlier holds what he has not
 * read (its newest box's Acknowledge reads that too). Nothing else to count: "Earlier · N" with the
 * dot while something there is unread, else no line (the card as it was). Both at once are one line:
 * the answers' words, with the dot. `label`: its name for a screen reader when the dot says more
 * than its words. `later`: one of the others was said after the one drawn (his question nobody answered, after the answer he has
 * not read), so they are no "earlier answers". Pure.
 */
export function compactLineOf(others: number, earlier: number, unread: number, later = false): { text: string; dot: boolean; label?: string } | null {
  const answers = later ? `${others} more ${others === 1 ? 'message' : 'messages'}` : `${others} earlier ${others === 1 ? 'answer' : 'answers'}`;
  if (others > 0) return unread > 0 ? { text: answers, dot: true, label: `${answers}; ${earlierName(earlier, unread)}` } : { text: answers, dot: false };
  return unread > 0 ? { text: `Earlier · ${earlier}`, dot: true, label: earlierName(earlier, unread) } : null;
}

/**
 * The boxes of a card whose own Acknowledge reads them all (a result a task below carries for his
 * thread here: that key closes it on its task, as without boxes): no box carries one. Pure.
 */
export function readByCard<M extends ViewMessage>(b: CardBoxes<M>): CardBoxes<M> {
  const off = (x: CardBox<M>): CardBox<M> => (x.ack ? { ...x, ack: null } : x);
  return { decision: b.decision && off(b.decision), open: b.open.map(off), earlier: b.earlier };
}

/**
 * The card keeps its own plain Acknowledge (review round 1, M2): always without boxes; with boxes only
 * while no box carries one, so a card never loses its only Acknowledge. The caller draws it where the
 * card without boxes does, when that card would (its own gates). With two or more boxes carrying their
 * own, the card's button is "Acknowledge n replies" instead (thread-card-ack.ts boxesAckAll). Pure.
 */
export function cardAckKept(boxed: boolean, b: Pick<CardBoxes, 'decision' | 'open'>): boolean {
  return !boxed || !hasBoxAck(b);
}

/** The thread asked his decision after its summary was written: one rule with the server's read of a choice (core/org/choice-reads.ts). */
export { askedAfterSummary };

/**
 * A card that holds its task's ask, as the thread is stored (core/org/thread-report-ask.ts
 * withHeldAsk takes it off): its own summary and state, the boxes it drew before it held the ask.
 * `reply`: the summary its boxes draw (thread-decision-words.ts heldDecisionOf `boxReply`); `null`
 * when the summary is the decision's own words drawn above its choices, so the boxes leave it out;
 * left out, the summary the task asked with. A thread Walnut opened for this ask (ask-threads.ts)
 * opened with the ask's own words (its detail, else its question): the decision's words, drawn once
 * above its choices (heldDecisionOf), never an opener box too: by the decision whose place it holds, for the item of one that
 * stands from an older report has another id (ask-threads.ts standingAskId; 2026-12-28: it was drawn twice). Pure.
 */
export function storedOfHeld<T extends { state: string; reply?: string; opener?: { text: string }; askThread?: { id: string }; reportAsk?: { id: string }; heldAsk?: { ask?: string; more?: string; reply?: string; was: string } }>(t: T, reply?: string | null): T {
  const h = t.heldAsk;
  if (!h) return t;
  const { reply: _asked, ...rest } = t;
  const kept = reply === undefined ? h.reply : reply;
  const askWords = t.opener && t.askThread && t.askThread.id === t.reportAsk?.id && [h.more, h.ask].some((w) => !!w?.trim() && flat(w) === flat(t.opener!.text));
  if (askWords) delete (rest as { opener?: unknown }).opener;
  return { ...rest, state: h.was || t.state, ...(kept?.trim() ? { reply: kept } : {}) } as T;
}
