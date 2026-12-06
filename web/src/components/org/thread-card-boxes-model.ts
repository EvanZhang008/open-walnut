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
 *             words for him there are marked seen once the box was on his screen (`seen`)
 *   waiting   his messages with no answer yet: "No answer yet", no Acknowledge
 *   update    the node's own news that answers no question of his (a summary it wrote), with its own
 *             Acknowledge
 *   opener    the node's first post on a thread it opened, with its own Acknowledge while unread
 *   decision  on a card waiting on his decision: the first box, the question and its choices
 *
 * Open boxes are oldest first. "No answer yet" is drawn only for what the server says still asks the
 * node for an answer (cardView `asks`: in its `waiting`, and asking one, asksAnswer; review round 2,
 * R2-1). Behind the one "Earlier · N" row goes what he already read (the server's `known`) and his
 * messages that wait for nothing (a plain "ok, thanks", an old question the summary answered since):
 * nothing there is his to acknowledge. The summary a newer one replaced (`history`, the node's earlier
 * update) is never a part of a box: a box draws only his messages, one answer, its keys and its time
 * line (2026-12-05, one reply is one thing, point 7). Unread, it is a box of its own: the earlier
 * note a write carried directly before its summary's box, read and leaving with it; an older summary
 * under a newer answer with its own Acknowledge. Read, it is one entry behind Earlier. An answer he has not read (one reply shared with another thread)
 * is an open box, with the Acknowledge the server takes for it (review round 1, S3).
 */
import type { CardEntry, CardView, ThreadExchange, ViewMessage, ViewThread } from '@open-walnut/thread-view';
import { cardMessages, carriedNoteText, exchangesOf, isInterim, summaryAt, summaryUnread, unreadReplyOf } from '@open-walnut/thread-view';
import { descriptionOf, splitEarlier, summaryHost, type Described } from '../../../../src/core/org/thread-reply-view';

/** Every kind of box, for the guards that enumerate them (tests/web/thread-card-boxes.test.ts). */
export const BOX_KINDS = ['answer', 'holding', 'waiting', 'update', 'opener', 'decision'] as const;
export type BoxKind = typeof BOX_KINDS[number];

export interface CardBox<M extends ViewMessage = ViewMessage> {
  /** Stable within the card (data-entry): its first message's id, `opener`, `description` or `decision`. */
  key: string;
  /** The id its Acknowledge sends (data-ack-id, the thread's ack_answers): his last message's, or the node entry's kind. */
  ackId: string;
  kind: BoxKind;
  /** His words, each drawn as the chat's own bubble; none on a box of the node's own words. */
  messages: M[];
  /** The answer (or the node's words), whole; none while no answer came. */
  text?: string;
  /** When those words were written; his message's time on a box with no answer. */
  at: string;
  /** When he asked (his first message's time); none on a node box. */
  asked?: string;
  /** What its Acknowledge reads (ack_answers' item); null: no Acknowledge on this box. */
  ack: { id: string; at: string } | null;
  /** Holding words for him he has not read: marked seen once the box was on his screen. */
  seen?: { id: string; at: string; text: string };
  /** The tasks a reply handed his request to (its chips under the answer). */
  handedTo?: string[];
  /** The node's earlier update: a summary a newer one replaced (BoxesInput.history). */
  history?: true;
  /** On the carried earlier note's box: the time of the summary it sits under (drawn "before <time>"). */
  before?: string;
  /**
   * On the carried earlier note's open box (no Acknowledge of its own): the Acknowledge id of the box
   * of its summary, which reads both, so the note's box leaves with that box in one motion
   * (data-ack-id: leave-motion-parts.ts ENTRY_ROWS).
   */
  leavesWith?: string;
  /** One reply that spoke for this and another thread (an Earlier box only). */
  shared?: boolean;
  /** The entry it draws (the words' writer), when it is one. */
  entry?: CardEntry<M>;
  /** The exchange it draws, when it is one. */
  exchange?: ThreadExchange<M>;
}

export interface BoxesInput<M extends ViewMessage> {
  /** Every exchange of the card's messages (thread-view.ts exchangesOf over cardMessages), in order. */
  exchanges: readonly ThreadExchange<M>[];
  /** The card's unread entries (cardView `entries`, reply option). */
  entries: readonly CardEntry<M>[];
  /** His messages still asking the node for an answer: on holding words or with none yet (cardView `asks`, reply option). */
  waiting: readonly ThreadExchange<M>[];
  /** His messages whose answer is one reply shared with another thread (thread-view.ts sharedAnswers). */
  shared: ReadonlySet<string>;
  /** The card waits on his decision: its question is the first box, with its choices. */
  decision: boolean;
  /** The words of that question when no unread entry holds them (the stored description, else the card's), and when written. */
  decisionText?: { text: string; at?: string } | null;
  /** A description he read that no exchange answered (an update of the node's), for Earlier. */
  readUpdate?: { text: string; at: string } | null;
  /**
   * The node's earlier updates: summaries newer words replaced. An older summary under a newer
   * answer he has not read (`ack`: its own Acknowledge, the description's) is an open box before that
   * answer's box. The earlier note a write carried, while its summary is unread (`open`), is an open
   * box directly before the box of that summary (`before`: its key) with no Acknowledge of its own:
   * the summary's box reads both (review round 2 of 2026-12-06). Read, each is history behind
   * Earlier, after the folded exchanges, with no Acknowledge.
   */
  history?: ReadonlyArray<EarlierUpdate>;
  closed: boolean;
}

/** A summary newer words replaced (BoxesInput.history). */
export interface EarlierUpdate {
  key: string; text: string; at?: string; ack?: { id: string; at: string } | null;
  /** The key of the box it is drawn directly before while open. */
  before?: string;
  /** The carried note while its summary is unread: open with no Acknowledge, before its summary's box. */
  open?: true;
  /** The time of the summary it sits under (the carried note: drawn "before <time>"). */
  under?: string;
}

export interface CardBoxes<M extends ViewMessage = ViewMessage> {
  /** On a card waiting on his decision: its box, drawn first. */
  decision: CardBox<M> | null;
  open: CardBox<M>[];
  earlier: CardBox<M>[];
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const keyOf = (x: ThreadExchange): string => x.messages[0]?.id ?? (x.opener ? 'opener' : `n${x.n}`);
const lastId = (x: ThreadExchange): string | undefined => x.messages[x.messages.length - 1]?.id;
const byTime = <T extends { at: string }>(xs: T[]): T[] =>
  xs.map((b, i) => ({ b, i })).sort((a, b) => (a.b.at && b.b.at && a.b.at !== b.b.at ? a.b.at.localeCompare(b.b.at) : a.i - b.i)).map(({ b }) => b);

/**
 * An exchange of his messages as a box. `open`: drawn among the open boxes of an open card: a real
 * answer he has not read gets its Acknowledge, and holding words with words for him he has not read
 * (unreadReplyOf) are marked seen once on his screen; else (Earlier, a closed card) neither.
 */
function plainBox<M extends ViewMessage>(x: ThreadExchange<M>, shared: boolean, open = false): CardBox<M> {
  const asked = x.messages[0]?.at ?? '';
  if (x.opener) return { key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: x.opener.text, at: x.opener.at, ack: null, exchange: x };
  const ans = x.answer;
  const kind: BoxKind = !ans ? 'waiting' : isInterim(x) ? 'holding' : 'answer';
  const id = lastId(x);
  return {
    key: keyOf(x), ackId: id ?? keyOf(x), kind, messages: x.messages, at: ans?.at ?? asked, asked, exchange: x,
    ack: open && kind === 'answer' && ans && id ? { id, at: ans.at } : null,
    ...(open && kind === 'holding' && ans && unreadReplyOf(x) ? { seen: { id: id ?? keyOf(x), at: ans.at, text: ans.text } } : {}),
    ...(ans ? { text: ans.text.trim() } : {}),
    ...(ans?.handedTo?.length ? { handedTo: ans.handedTo } : {}),
    ...(shared ? { shared: true } : {}),
  };
}

/** The card's boxes. Pure. */
export function cardBoxesOf<M extends ViewMessage>(x: BoxesInput<M>): CardBoxes<M> {
  const open: CardBox<M>[] = [];
  const drawn = new Set<string>();
  let decision: CardBox<M> | null = null;
  const skip = x.decision ? x.decisionText?.text.trim() : undefined;
  for (const e of x.entries) {
    if (e.kind === 'exchange' && e.exchange) {
      const ex = e.exchange;
      drawn.add(keyOf(ex));
      // The node's reply that asks his decision: that box is the decision, answered by its choices.
      const asks = x.decision && (!!e.described || (!!skip && flat(e.text) === flat(skip)));
      const box: CardBox<M> = {
        key: e.key, ackId: e.ackId ?? e.key, kind: asks ? 'decision' : 'answer', messages: ex.messages, text: e.text, at: e.at,
        asked: ex.messages[0]?.at ?? e.at, entry: e, exchange: ex,
        ack: !asks && e.ackId && !x.closed ? { id: e.ackId, at: e.at } : null,
        ...(ex.answer?.handedTo?.length ? { handedTo: ex.answer.handedTo } : {}),
      };
      if (asks && !decision) decision = box; else open.push(box);
      continue;
    }
    if (e.kind === 'opener') {
      drawn.add('opener');
      open.push({ key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: e.text, at: e.at, entry: e, ...(e.exchange ? { exchange: e.exchange } : {}), ack: x.closed ? null : { id: 'opener', at: e.at } });
      continue;
    }
    // The node's own news, no question of his: an update with its own Acknowledge; on a decision card, the question.
    if (x.decision && !decision) {
      decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: e.text, at: e.at, ack: null, entry: e };
      continue;
    }
    open.push({
      key: 'description', ackId: 'description', kind: 'update', messages: [], text: e.text, at: e.at, entry: e,
      ack: x.closed ? null : { id: 'description', at: e.at },
    });
  }
  for (const w of x.waiting) {
    const k = keyOf(w);
    if (drawn.has(k)) continue;
    drawn.add(k);
    // A question still waiting has no Acknowledge; holding words for him are marked seen once on his screen.
    const box = plainBox(w, false, !x.closed);
    open.push(box.kind === 'answer' ? { ...box, ack: null } : box);
  }
  if (x.decision && !decision) {
    const d = x.decisionText;
    decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: d?.at ?? '', ack: null, ...(d?.text.trim() ? { text: d.text.trim() } : {}) };
  }
  const earlier: CardBox<M>[] = [];
  for (const ex of x.exchanges) {
    if (drawn.has(keyOf(ex))) continue;
    if (!ex.opener && !ex.messages.length) continue;
    const shared = ex.messages.some((m) => x.shared.has(m.id));
    // An answer he has not read stays a box of its own, open; what he read, and his messages that wait
    // for nothing (no answer, and not among the ones still asking), go behind Earlier.
    if (!ex.known && ex.answer) open.push(plainBox(ex, shared, !x.closed));
    else if (ex.known || !ex.opener) earlier.push(plainBox(ex, shared));
  }
  if (x.readUpdate?.text.trim() && !x.decision) earlier.push({ key: 'description', ackId: 'description', kind: 'update', messages: [], text: x.readUpdate.text.trim(), at: x.readUpdate.at, ack: null });
  // The node's earlier updates: unread, an open box before what replaced it; read, history after the
  // folded exchanges, oldest first (one with no time last).
  const updates = [...(x.history ?? [])].filter((h) => h.text.trim() && h.text.trim() !== skip)
    .sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : a.at ? -1 : b.at ? 1 : 0));
  const box = (h: EarlierUpdate, ack: CardBox<M>['ack']): CardBox<M> => ({ key: h.key, ackId: ack?.id ?? h.key, kind: 'update', history: true, messages: [], text: h.text.trim(), at: h.at ?? '', ack, ...(h.under ? { before: h.under } : {}) });
  let opened = byTime(open);
  const folded: EarlierUpdate[] = [];
  for (const h of updates) {
    if (!h.ack && !h.open) { folded.push(h); continue; }
    // Before what replaced it: the box it names, else (one with its own Acknowledge) by its time, else first.
    const i = h.before ? opened.findIndex((b) => b.key === h.before) : -1;
    if (h.open) {
      // The carried note sits only directly before its summary's box, and leaves with it; with no such box open, it is history.
      const under = i >= 0 ? opened[i]! : undefined;
      if (!under?.ack) { folded.push(h); continue; }
      opened = [...opened.slice(0, i), { ...box(h, null), leavesWith: under.ack.id }, ...opened.slice(i)];
      continue;
    }
    const b = box(h, x.closed ? null : h.ack!);
    if (i >= 0) opened = [...opened.slice(0, i), b, ...opened.slice(i)];
    else opened = h.at ? byTime([...opened, b]) : [b, ...opened];
  }
  return { decision, open: opened, earlier: [...byTime(earlier), ...folded.map((h) => box(h, null))] };
}

/** A box's Split out: his messages in it, each named by its first words when there are several. Pure. */
export function splitItemsOf<M extends ViewMessage>(b: Pick<CardBox<M>, 'messages'>): Array<{ id: string; label: string }> {
  if (b.messages.length <= 1) return b.messages.map((m) => ({ id: m.id, label: 'Split out' }));
  return b.messages.map((m) => {
    const words = flat(m.text);
    const head = words.length > 32 ? `${words.slice(0, 32).replace(/\s+\S*$/, '')}...` : words;
    return { id: m.id, label: `Split out "${head}"` };
  });
}

/** Some box of the card carries its own Acknowledge (the card then draws no card-wide one). Pure. */
export function hasBoxAck(b: Pick<CardBoxes, 'decision' | 'open'>): boolean {
  return !!b.decision?.ack || b.open.some((x) => !!x.ack);
}

/**
 * The open boxes a view draws when it draws only some of them (`pick`, e.g. the compact card above a
 * chat draws the newest): each picked box with every box that leaves with it (`leavesWith` its ack
 * id: the carried earlier note, which that Acknowledge reads), and the box a picked one leaves with.
 * `order`, which the caller names: 'card', the card's own (time) order; 'picked-first', each box with
 * an Acknowledge first and the boxes that leave with it directly below it (the compact card: its
 * window opens on the newest update, the earlier one under it by the same scroll). `hidden`: the rest
 * that are boxes of their own (one that leaves with another is no answer of its own). Every view that
 * draws a subset of the open boxes asks this, so no Acknowledge ever reads a box he was not shown
 * (review round 3 of 2026-12-06, N4; tests/web/thread-card-box-parts-guard.test.ts). Pure.
 */
export function openShown<M extends ViewMessage>(open: readonly CardBox<M>[], pick: readonly CardBox<M>[], order: 'card' | 'picked-first'): { shown: CardBox<M>[]; hidden: number } {
  const acks = new Set(pick.flatMap((b) => (b.ack ? [b.ack.id] : [])));
  const withs = new Set(pick.flatMap((b) => (b.leavesWith ? [b.leavesWith] : [])));
  const inCard = open.filter((b) => pick.includes(b) || (!!b.leavesWith && acks.has(b.leavesWith)) || (!!b.ack && withs.has(b.ack.id)));
  const hidden = open.filter((b) => !inCard.includes(b) && !b.leavesWith).length;
  if (order === 'card') return { shown: inCard, hidden };
  const goesWith = (b: CardBox<M>) => !!b.leavesWith && inCard.some((x) => x.ack?.id === b.leavesWith);
  const shown = inCard.filter((b) => !goesWith(b)).flatMap((b) => [b, ...(b.ack ? inCard.filter((x) => goesWith(x) && x.leavesWith === b.ack!.id) : [])]);
  return { shown, hidden };
}

/** A box drawn right beside the box it leaves with: 'before' it (the card's order), 'after' it (picked-first), or null. */
export function besideItsLead<M extends ViewMessage>(shown: readonly CardBox<M>[], i: number): 'before' | 'after' | null {
  const b = shown[i];
  if (!b?.leavesWith) return null;
  if (shown[i + 1]?.ack?.id === b.leavesWith) return 'before';
  let j = i - 1;
  while (j >= 0 && shown[j]!.leavesWith === b.leavesWith) j--;
  return shown[j]?.ack?.id === b.leavesWith ? 'after' : null;
}

/**
 * The boxes of a card whose own Acknowledge reads them all (a result a task below carries for his
 * thread here: that key closes it on its task, as without boxes): no box carries one. Pure.
 */
export function readByCard<M extends ViewMessage>(b: CardBoxes<M>): CardBoxes<M> {
  // No box reads another either: the card's Acknowledge reads them all.
  const off = (x: CardBox<M>): CardBox<M> => { if (!x.ack && !x.leavesWith) return x; const { leavesWith: _w, ...rest } = x; return { ...rest, ack: null }; };
  return { decision: b.decision && off(b.decision), open: b.open.map(off), earlier: b.earlier };
}

/**
 * The card keeps its own one Acknowledge (review round 1, M2): always without boxes; with boxes only
 * while no box carries one, so a card never loses its only Acknowledge and never shows both kinds.
 * The caller draws it where the card without boxes does, when that card would (its own gates). Pure.
 */
export function cardAckKept(boxed: boolean, b: Pick<CardBoxes, 'decision' | 'open'>): boolean {
  return !boxed || !hasBoxAck(b);
}

/**
 * Where the words being written go (threads_card_stream): the answer slot of the open box drawn for
 * his message they answer (`his`: card-stream-model.ts answeredByLive; a box of his with no answer
 * or only holding words), else a box of their own at the end, holding that message only when no box
 * on screen (`shown`) draws it, so it is never drawn twice. Either way the row keeps its key when the
 * stored answer takes the words' place (a box of their own is keyed by his message, as the answer's
 * box will be), so the same row draws it.
 *
 * His messages after the last answer wait in one box. When the words answer one of them that is not
 * the last (the later ones still wait in the queue: core/org/turn-queued.ts), that box is drawn split
 * (`split`): the words in the box of his messages up to that one (`box`, the box's own key), and his
 * later ones in a waiting box after it (`split.rest`, keyed by its first message): the boxes the
 * stored answer leaves, so nothing moves when it takes the words' place. `split.of` is the box drawn
 * in their place. Pure.
 */
export function liveSlotOf<M extends ViewMessage>(open: readonly CardBox<M>[], shown: readonly CardBox<M>[], his: M | null | undefined): { box: CardBox<M>; own: null; split?: { of: CardBox<M>; rest: CardBox<M> } } | { box: null; own: { key: string; messages: M[] } } {
  const box = his ? open.find((b) => (b.kind === 'waiting' || b.kind === 'holding') && b.messages.some((m) => m.id === his.id)) : undefined;
  const cut = box && box.kind === 'waiting' ? box.messages.findIndex((m) => m.id === his!.id) + 1 : 0;
  if (box && cut > 0 && cut < box.messages.length) {
    const head = box.messages.slice(0, cut);
    const tail = box.messages.slice(cut);
    const rest: CardBox<M> = { key: tail[0]!.id, ackId: tail[tail.length - 1]!.id, kind: 'waiting', messages: tail, at: tail[0]!.at, asked: tail[0]!.at, ack: null };
    return { box: { ...box, ackId: head[head.length - 1]!.id, messages: head }, own: null, split: { of: box, rest } };
  }
  if (box) return { box, own: null };
  const alone = !!his && !shown.some((b) => b.messages.some((m) => m.id === his.id));
  return { box: null, own: alone ? { key: his.id, messages: [his] } : { key: 'live', messages: [] } };
}

/** The model's input from the card's own view: every exchange, the entries, the waiting, and the read update. */
export function boxesOfCard<M extends ViewMessage>(t: ViewThread<M> & Described & { closed?: unknown }, card: CardView<M>, shared: ReadonlySet<string>, decision: boolean, now: number): CardBoxes<M> {
  const exchanges = exchangesOf({ ...t, messages: cardMessages(t, now) });
  // A description he read that no exchange answered: the node's update, behind Earlier.
  const stored = splitEarlier(descriptionOf(t)?.trim() ?? '').head;
  const at = summaryAt(t);
  // On a decision card its question: the stored description, else the card's own words.
  const desc = stored ? { text: stored, ...(at ? { at } : {}) } : card.summary.whole ? { text: card.summary.text, ...(card.summary.at ? { at: card.summary.at } : {}) } : null;
  // The answer the description is, by the one rule (summaryHost): then it is that answer's box, never an update of its own.
  const host = stored ? summaryHost(t, exchanges, new Set(), true) : undefined;
  const readUpdate = stored && at && !host && !summaryUnread(t) ? { text: stored, at } : null;
  return cardBoxesOf({ exchanges, entries: card.entries ?? [], waiting: card.asks ?? card.waiting, shared, decision, decisionText: desc, readUpdate, history: historyOf(t, card, exchanges, host), closed: !!t.closed });
}

/** The key of the carried earlier note's box (data-entry), and the id its Acknowledge sends. */
export const NOTE_KEY = 'earlier-note';

/**
 * The node's earlier updates (BoxesInput.history), from the server's own reads (review round 1 of
 * 2026-12-06, M1 and M2; round 2): an older summary he has not read under a newer answer (an entry's
 * `previous`: its own Acknowledge reads the description), and the earlier note a write carried with
 * the summary (thread-view.ts carriedNoteText), unless an answer or the summary there says those words
 * already. The note has no read state of its own: while the summary is unread it is open, directly
 * before the box of that summary (the answer's box the summary is, else the update's), whose
 * Acknowledge reads both; once read it is history. Pure.
 */
export function historyOf<M extends ViewMessage>(t: ViewThread<M> & Described, card: CardView<M>, exchanges: readonly ThreadExchange<M>[], host?: ThreadExchange<M>): EarlierUpdate[] {
  const out: EarlierUpdate[] = [];
  for (const e of card.entries ?? []) {
    if (e.previous?.text.trim()) out.push({ key: `previous:${e.key}`, text: e.previous.text.trim(), at: e.previous.at, ack: { id: 'description', at: e.previous.at }, before: e.key });
  }
  const note = carriedNoteText(t);
  const said = [splitEarlier(descriptionOf(t) ?? '').head, t.opener?.text, ...exchanges.map((x) => x.answer?.text), ...out.map((h) => h.text)];
  if (!note || said.some((s) => !!s && saysNote(s, note))) return out;
  const at = summaryAt(t);
  // The box of its summary: the answer's the summary is, the update's, or the older summary's box under a newer answer.
  const entry = card.entries?.find((e) => e.kind === 'description');
  const prev = card.entries?.find((e) => !!e.previous);
  const before = host ? keyOfExchange(host) : entry ? 'description' : prev ? `previous:${prev.key}` : undefined;
  out.push({ key: NOTE_KEY, text: note, ...(at ? { under: at } : {}), ...(summaryUnread(t) && before ? { open: true as const, before } : {}) });
  return out;
}

/**
 * Other words say the note already: the same words, or words that hold a note long enough to be the
 * same thing (a short "Done." inside a longer answer is not it: review round 1 of 2026-12-06, F4). Pure.
 */
function saysNote(s: string, note: string): boolean {
  const n = flat(note).replace(/\u2026$/, '').trimEnd();
  return flat(s) === n || (n.length >= SAID_MIN && flat(s).includes(n));
}
/** A note this long or longer, inside other words, is said by them. */
const SAID_MIN = 40;
const keyOfExchange = (x: ThreadExchange): string => keyOf(x);
