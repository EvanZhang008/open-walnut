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
import type { CardEntry, CardView, ThreadExchange, ViewMessage, ViewThread } from '@open-walnut/thread-view';
import { cardMessages, carriedNoteText, exchangesOf, hasNodeWords, holdingAckRead, isInterim, summaryAt, summaryUnread, toldWaits, unreadReplyOf } from '@open-walnut/thread-view';
import { descriptionOf, splitEarlier, summaryHost, type Described } from '../../../../src/core/org/thread-reply-view';
import { cut } from '../../../../src/core/org/thread-box-follow-up';
import { askedAfterSummary, decisionApart, decisionEntryOf, decisionWordsOf, type DecisionShape } from '../../../../src/core/org/choice-reads';
import { choiceReadsRead } from '../../../../src/core/org/reads-nothing';
import { NO_ANSWER_YET, STILL_WAITING, STILL_WORKING } from '../../../../src/core/org/thread-card-words';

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
  /** On the carried earlier note's entry: the time of the summary it sits under (drawn "before <time>"). */
  before?: string;
  /** Behind Earlier, words he has not read (the carried earlier note while its summary is unread): drawn "new". */
  unread?: true;
  /** One reply that spoke for this and another thread (an Earlier box only). */
  shared?: boolean;
  /** The entry it draws (the words' writer), when it is one. */
  entry?: CardEntry<M>;
  /** The exchange it draws, when it is one. */
  exchange?: ThreadExchange<M>;
  /** Behind Earlier only because its words are read and its result is not in (threads_holding_ack): an open box before that rule, so the compact card still counts it (compactCountsOf). */
  heldRead?: true;
  /** A box of his that no longer waits: the server marked it answered past (toldWaits, `result_since`), so its time line is its time alone. */
  waits?: false;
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
  /** An exchange of his still waits, as he is told (toldWaits); left out, every one does. Only its time line reads it. */
  toldWaits?: (x: ThreadExchange<M>) => boolean;
  /** The card waits on his decision: its question is the first box, with its choices. */
  decision: boolean;
  /** The words of that question when no unread entry holds them (the stored description, else the card's), and when written. */
  decisionText?: { text: string; at?: string } | null;
  /** A description he read that no exchange answered (an update of the node's), for Earlier. */
  readUpdate?: { text: string; at: string } | null;
  /**
   * The node's earlier updates: summaries newer words replaced. An older summary under a newer
   * answer he has not read (`ack`: its own Acknowledge, the description's) is an open box before that
   * answer's box. Every other one is history behind Earlier, after the folded exchanges, with no
   * Acknowledge: the earlier note a write carried (`unread` while its summary is: that summary's
   * box reads both).
   */
  history?: ReadonlyArray<EarlierUpdate>;
  closed: boolean;
}

/** A summary newer words replaced (BoxesInput.history). */
export interface EarlierUpdate {
  key: string; text: string; at?: string; ack?: { id: string; at: string } | null;
  /** The key of the box it is drawn directly before while open. */
  before?: string;
  /** The carried note while its summary is unread: behind Earlier, drawn new. */
  unread?: true;
  /** The time of the summary it sits under (the carried note: drawn "before <time>"). */
  under?: string;
}

export interface CardBoxes<M extends ViewMessage = ViewMessage> {
  /** On a card waiting on his decision: its box, drawn among the open ones by when it was asked (boxesInTimeOrder). */
  decision: CardBox<M> | null;
  open: CardBox<M>[];
  earlier: CardBox<M>[];
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const keyOf = (x: ThreadExchange): string => x.messages[0]?.id ?? (x.opener ? 'opener' : `n${x.n}`);
const lastId = (x: ThreadExchange): string | undefined => x.messages[x.messages.length - 1]?.id;
/** A box with words of the node he has read, whose result is not in: holding words, no Acknowledge left. */
export const readHold = <M extends ViewMessage>(b: CardBox<M>): boolean => b.kind === 'holding' && !b.ack && hasNodeWords(b.text);

const byTime = <T extends { at: string }>(xs: T[]): T[] =>
  xs.map((b, i) => ({ b, i })).sort((a, b) => (a.b.at && b.b.at && a.b.at !== b.b.at ? a.b.at.localeCompare(b.b.at) : a.i - b.i)).map(({ b }) => b);

/**
 * An exchange of his messages as a box. `open`: drawn among the open boxes of an open card: a real
 * answer he has not read gets its Acknowledge, and holding words with words for him he has not read
 * (unreadReplyOf) are marked seen once on his screen, or with threads_holding_ack in force get their
 * own Acknowledge, as an answer does; else (Earlier, a closed card) neither.
 */
function plainBox<M extends ViewMessage>(x: ThreadExchange<M>, shared: boolean, open = false, waits = true): CardBox<M> {
  const asked = x.messages[0]?.at ?? '';
  if (x.opener) return { key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: x.opener.text, at: x.opener.at, ack: null, exchange: x };
  const ans = x.answer;
  const kind: BoxKind = !ans ? 'waiting' : isInterim(x) ? 'holding' : 'answer';
  const id = lastId(x);
  const heldForHim = open && kind === 'holding' && !!ans && unreadReplyOf(x);
  const heldAck = heldForHim && holdingAckRead();
  return {
    key: keyOf(x), ackId: id ?? keyOf(x), kind, messages: x.messages, at: ans?.at ?? asked, asked, exchange: x,
    ack: open && (kind === 'answer' || heldAck) && ans && id ? { id, at: ans.at } : null,
    ...(heldForHim && !heldAck ? { seen: { id: id ?? keyOf(x), at: ans!.at, text: ans!.text } } : {}),
    ...(ans ? { text: ans.text.trim() } : {}),
    ...(ans?.handedTo?.length ? { handedTo: ans.handedTo } : {}),
    ...(shared ? { shared: true } : {}),
    ...(waits || kind === 'answer' ? {} : { waits: false as const }),
  };
}

/**
 * The boxes by time (byTime), but a question of his still waiting is drawn after the box of his message
 * before it, never above that one's answer. A question he sent while the turn ran, queued behind it,
 * was sent before that turn's answer to the one before it was filed, and its box jumped above that
 * answer the moment it was filed (2026-12-06). Each box keeps its own `at`; only the order moves. Pure.
 */
function byTimeWaitingAfter<M extends ViewMessage>(open: CardBox<M>[], exchanges: readonly ThreadExchange<M>[]): CardBox<M>[] {
  const order = new Map(exchanges.map((ex, i) => [keyOf(ex), i] as const));
  const sortAt = new Map<CardBox<M>, string>();
  for (const b of open) {
    const mine = order.get(b.key);
    if (b.kind !== 'waiting' || mine === undefined) continue;
    const before = open.filter((o) => o !== b && (order.get(o.key) ?? Infinity) < mine).map((o) => o.at).filter(Boolean).sort().pop();
    if (before && before > b.at) sortAt.set(b, before);
  }
  if (!sortAt.size) return byTime(open);
  // Moved to the time of the box before it, it goes after that box: on the same time, in his messages' order.
  const at = (b: CardBox<M>): string => sortAt.get(b) ?? b.at;
  const place = (b: CardBox<M>): number => order.get(b.key) ?? Infinity;
  return open.map((b, i) => ({ b, i })).sort((p, q) => {
    const x = at(p.b), y = at(q.b);
    if (x && y && x !== y) return x.localeCompare(y);
    return (sortAt.has(p.b) || sortAt.has(q.b)) && place(p.b) !== place(q.b) ? place(p.b) - place(q.b) : p.i - q.i;
  }).map(({ b }) => b);
}

/** The card's boxes. Pure. */
export function cardBoxesOf<M extends ViewMessage>(x: BoxesInput<M>): CardBoxes<M> {
  const open: CardBox<M>[] = [];
  const drawn = new Set<string>();
  const waits = (ex: ThreadExchange<M>) => x.toldWaits?.(ex) ?? true;
  let decision: CardBox<M> | null = null;
  const skip = x.decision ? x.decisionText?.text.trim() : undefined;
  // The entry the decision box is drawn from: the one pick the server's read of his choice makes (core/org/choice-reads.ts).
  const pick = x.decision ? decisionEntryOf(x.entries, skip) : null;
  for (const e of x.entries) {
    if (e.kind === 'exchange' && e.exchange) {
      const ex = e.exchange;
      drawn.add(keyOf(ex));
      // The node's reply that asks his decision: that box is the decision, answered by its choices. With
      // threads_choice_reads_box off, every reply that says the decision's words is drawn so, as before;
      // on, only the one his choice reads (the pick), so a second one keeps its own Acknowledge.
      const asks = e === pick || (!choiceReadsRead() && x.decision && (!!e.described || (!!skip && flat(e.text) === flat(skip))));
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
      // On a card waiting on his decision, a first post that is its question (the description, `described`) is the decision box.
      if (e === pick) { decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: e.text, at: e.at, ack: null, entry: e }; continue; }
      open.push({ key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: e.text, at: e.at, entry: e, ...(e.exchange ? { exchange: e.exchange } : {}), ack: x.closed ? null : { id: 'opener', at: e.at } });
      continue;
    }
    // The node's own news, no question of his: an update with its own Acknowledge; on a decision card, the question.
    if (e === pick) {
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
    const box = plainBox(w, false, !x.closed, waits(w));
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
    if (!ex.known && ex.answer) open.push(plainBox(ex, shared, !x.closed, waits(ex)));
    else if (ex.known || !ex.opener) earlier.push(plainBox(ex, shared, false, waits(ex)));
  }
  if (x.readUpdate?.text.trim() && !x.decision) earlier.push({ key: 'description', ackId: 'description', kind: 'update', messages: [], text: x.readUpdate.text.trim(), at: x.readUpdate.at, ack: null });
  // The node's earlier updates: one with its own Acknowledge, an open box before what replaced it; every
  // other one history after the folded exchanges, oldest first (one with no time last).
  const updates = [...(x.history ?? [])].filter((h) => h.text.trim() && h.text.trim() !== skip)
    .sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : a.at ? -1 : b.at ? 1 : 0));
  const box = (h: EarlierUpdate, ack: CardBox<M>['ack']): CardBox<M> => ({ key: h.key, ackId: ack?.id ?? h.key, kind: 'update', history: true, messages: [], text: h.text.trim(), at: h.at ?? '', ack, ...(h.under ? { before: h.under } : {}), ...(h.unread ? { unread: true as const } : {}) });
  let opened = byTimeWaitingAfter(open, x.exchanges);
  const folded: EarlierUpdate[] = [];
  for (const h of updates) {
    if (!h.ack) { folded.push(h); continue; }
    // Before what replaced it: the box it names, else by its time, else first.
    const i = h.before ? opened.findIndex((b) => b.key === h.before) : -1;
    const b = box(h, x.closed ? null : h.ack!);
    if (i >= 0) opened = [...opened.slice(0, i), b, ...opened.slice(i)];
    else opened = h.at ? byTime([...opened, b]) : [b, ...opened];
  }
  // threads_holding_ack in force: a card with a box he has not read (it is in the results group) draws
  // only boxes with something to press open; a box whose words he read and whose result is not in goes
  // behind Earlier with the rest he read, in time order (2026-12-08, measured on a copy of his data: such
  // boxes were the only open ones with words and no button). It is open again when its result comes.
  // A card with nothing unread keeps its waiting boxes open: they are what it is about.
  const readHolds = holdingAckRead() && !x.closed && opened.some((b) => !!b.ack) ? opened.filter(readHold) : [];
  if (readHolds.length) opened = opened.filter((b) => !readHolds.includes(b));
  const held = readHolds.map((b): CardBox<M> => ({ ...b, heldRead: true }));
  return { decision, open: opened, earlier: [...byTime([...earlier, ...held]), ...folded.map((h) => box(h, null))] };
}

/**
 * A box's time line, the ONE place it is decided for every kind (thread-card-boxes.tsx): none while
 * the words are being written; a box of his still waiting says so with when he asked, except, with
 * threads_holding_ack in force, a box with words of the node on it (hasNodeWords, of any length: the
 * foot never says "No answer yet" under a reply): there what the node said, "Still working" or
 * "Still waiting" (the card waits, `state` pending, or the row handed it on to no known task) with
 * their time, and the time alone under a hand-off's "Waiting for the result from" line (its tasks,
 * `handedTo`), a hand-off recorded with no words too. A box of his that no longer waits (`waits`
 * false: the server marked it answered past, toldWaits) says none of these: its time
 * alone. Every other box: its time, else "before" the summary it sits under. Pure but for the switch.
 */
export function boxFootOf<M extends ViewMessage>(b: Pick<CardBox<M>, 'kind' | 'at' | 'asked' | 'before' | 'handedTo' | 'exchange' | 'waits'>, opts: { earlier: boolean; live: boolean; state?: string }, clock: (at: string) => string): string | null {
  if (opts.live) return null;
  const waits = !opts.earlier && (b.kind === 'waiting' || b.kind === 'holding') && b.waits !== false;
  const held = b.kind === 'holding' ? b.exchange?.answer : undefined;
  // With threads_holding_ack in force: "No answer yet" only where no words of the node are (hasNodeWords).
  if (waits && held && holdingAckRead() && (hasNodeWords(held.text) || !!b.handedTo?.length)) {
    if (b.handedTo?.length) return clock(b.at);
    return `${opts.state === 'pending' || held.handedTo !== undefined ? STILL_WAITING : STILL_WORKING} · ${clock(b.at)}`;
  }
  if (waits) return `${NO_ANSWER_YET} · ${clock(b.asked ?? b.at)}`; // empty-state-ok: a box's own line (his message waits for its answer), not an empty list
  return b.at ? clock(b.at) : b.before ? `before ${clock(b.before)}` : '';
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

/**
 * Which kinds of live box draw their own Follow up field (threads_box_input): `true`, or why not. A
 * box's field follows up that box alone (core/org/thread-box-follow-up.ts). Guard:
 * tests/web/thread-box-input-guard.test.ts (a kind that draws its own Acknowledge draws the field or
 * says why here).
 */
export const BOX_INPUT: Record<BoxKind, true | string> = {
  answer: true, holding: true, waiting: true, update: true, opener: true,
  // The decision box draws the decision's own field with its choices ("Reply to this decision...",
  // thread-decision-box.tsx), never a Follow up field; each follow-up box draws its own (inputBoxes).
  decision: 'the decision box draws the decision\'s own field with its choices (thread-decision-box.tsx), never a Follow up field',
};

/**
 * The live boxes that draw their own Follow up field, oldest first: the open ones (never one behind
 * Earlier), on a card that waits on his decision too (2026-12-07: he could not reply to the newest
 * answer where it was; the decision box itself draws none: BOX_INPUT). None: the card keeps its own
 * field. Pure.
 */
export function inputBoxes<M extends ViewMessage>(b: Pick<CardBoxes<M>, 'decision' | 'open'>): CardBox<M>[] {
  return b.open.filter((x) => BOX_INPUT[x.kind] === true);
}

/** The box the card's one field's words go into, once: the decision's own field on a card waiting on his decision (C3), else the newest input box. Pure. */
export function cardDraftBox<M extends ViewMessage>(b: Pick<CardBoxes<M>, 'decision' | 'open'>): string | null {
  return b.decision ? b.decision.key : inputBoxes(b).at(-1)?.key ?? null;
}

/**
 * The open boxes as drawn, the decision box among them by when the decision was asked (2026-12-08,
 * round 2, B3: nothing he looks at moves because something was added, and the newest is at the
 * bottom): after every box asked before it, before the follow-ups he typed after it. With no time
 * it is the newest: last. On a card with no other box it is the first and only one. Pure.
 */
export function boxesInTimeOrder<M extends ViewMessage>(b: Pick<CardBoxes<M>, 'decision' | 'open'>): CardBox<M>[] {
  const d = b.decision;
  if (!d) return b.open;
  if (!d.at) return [...b.open, d];
  const i = b.open.findIndex((x) => (x.asked ?? x.at) > d.at);
  return i < 0 ? [...b.open, d] : [...b.open.slice(0, i), d, ...b.open.slice(i)];
}

/**
 * The decision box takes the card's summary as its words when it has none of its own and nothing else
 * says what it decides (2026-12-08 review, C4: a decision asked after its summary drew "<name> asks"
 * and its buttons, its explaining words in an update box beside it): the summary's update box is then
 * not drawn again, open or behind Earlier. Unchanged when the decision has words, or the card no summary box. Pure.
 */
export function decisionTakesSummary<M extends ViewMessage>(b: CardBoxes<M>): CardBoxes<M> {
  if (!b.decision || b.decision.text) return b;
  const isSummary = (x: CardBox<M>) => x.key === 'description' && x.kind === 'update';
  const summary = b.open.find(isSummary) ?? b.earlier.find(isSummary);
  if (!summary?.text) return b;
  return { decision: { ...b.decision, text: summary.text, ...(summary.entry ? { entry: summary.entry } : {}) }, open: b.open.filter((x) => x !== summary), earlier: b.earlier.filter((x) => x !== summary) };
}

/** Words in the form compared for a repeat: case, spaces and end punctuation aside. */
const sameWords = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s.,;:!?\u3002\uff01\uff1f\uff1a\uff1b\uff0c]+$/u, '').trim();

/**
 * Words that say only what the card's title or its decision's question already says (2026-12-08,
 * review P8: a Board choice's first box was its title again). Pure.
 */
export function repeatsTitle(text: string | undefined, said: { title?: string; question?: string }): boolean {
  const n = sameWords(text ?? '');
  return !!n && [said.title, said.question].some((s) => !!s && sameWords(s) === n);
}

/**
 * The boxes a decision is drawn among, given its parts: a box of the node's words alone (an opener,
 * an update) that only repeats the title or the question is not drawn, nor are the decision box's
 * own words that do (P8); with no question, no description and no words or messages of its box, it
 * takes the summary (C4). Pure.
 */
export function boxesWithDecision<M extends ViewMessage>(b: CardBoxes<M>, parts: { question?: unknown; description?: string }, said: { title?: string; question?: string } = {}): CardBoxes<M> {
  const repeat = (x: CardBox<M>) => !x.messages.length && (x.kind === 'opener' || x.kind === 'update') && repeatsTitle(x.text, said);
  const decision = b.decision && !b.decision.messages.length && repeatsTitle(b.decision.text, said) ? (({ text: _said, ...rest }) => rest)(b.decision) : b.decision;
  const same = decision === b.decision && !b.open.some(repeat) && !b.earlier.some(repeat);
  const kept: CardBoxes<M> = same ? b : { decision, open: b.open.filter((x) => !repeat(x)), earlier: b.earlier.filter((x) => !repeat(x)) };
  const says = !!parts.question || !!parts.description?.trim() || !!kept.decision?.text || !!kept.decision?.messages.length;
  return says ? kept : decisionTakesSummary(kept);
}

/** What a send from box `b` names (core/org/thread-box-follow-up.ts BoxRef): its ack id, and its Acknowledge's time when it draws one. Pure. */
export function boxRefOf<M extends ViewMessage>(b: Pick<CardBox<M>, 'ackId' | 'ack'>): { re: string; at?: string } {
  return { re: b.ackId, ...(b.ack ? { at: b.ack.at } : {}) };
}

/** The question a box's field follows, in its first words (its accessible name). Pure. */
export function boxQuestionName<M extends ViewMessage>(b: Pick<CardBox<M>, 'messages' | 'text'>): string {
  return cut(b.messages[0]?.text ?? b.text ?? '');
}

/** Some box of the card carries its own Acknowledge (the card then draws no card-wide one). Pure. */
export function hasBoxAck(b: Pick<CardBoxes, 'decision' | 'open'>): boolean {
  return !!b.decision?.ack || b.open.some((x) => !!x.ack);
}

/** How many entries behind Earlier he has not read (the count behind the Earlier row's unread dot). Pure. */
export function earlierNew(b: Pick<CardBoxes, 'earlier'>): number {
  return b.earlier.filter((x) => x.unread).length;
}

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
export const earlierName = (n: number, unread: number): string => `Earlier, ${n} ${n === 1 ? 'entry' : 'entries'}${unread > 0 ? `, ${unread} unread` : ''}`;

/**
 * The one line of the compact card (above a chat) that opens the card whole, or none (review of
 * 2026-12-06, M1): the compact card draws its newest open box alone and no Earlier row, so the line
 * counts the other open boxes, and carries the one unread dot while Earlier holds what he has not
 * read (its newest box's Acknowledge reads that too). Nothing else to count: "Earlier · N" with the
 * dot while something there is unread, else no line (the card as it was). Both at once are one line:
 * the answers' words, with the dot. `label`: its name for a screen reader when the dot says more
 * than its words. Pure.
 */
export function compactLineOf(others: number, earlier: number, unread: number): { text: string; dot: boolean; label?: string } | null {
  const answers = `${others} earlier ${others === 1 ? 'answer' : 'answers'}`;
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

/** The thread asked his decision after its summary was written: one rule with the server's read of a choice (core/org/choice-reads.ts). */
export { askedAfterSummary };

/**
 * A card that holds its task's ask, as the thread is stored (core/org/thread-report-ask.ts
 * withHeldAsk takes it off): its own summary and state, the boxes it drew before it held the ask.
 * `reply`: the summary its boxes draw (thread-decision-words.ts heldDecisionOf `boxReply`); `null`
 * when the summary is the decision's own words drawn above its choices, so the boxes leave it out;
 * left out, the summary the task asked with. A thread Walnut opened for this ask (ask-threads.ts)
 * opened with the ask's own words (its detail, else its question): the decision's words, drawn once
 * above its choices (heldDecisionOf), never an opener box too. Pure.
 */
export function storedOfHeld<T extends { state: string; reply?: string; opener?: { text: string }; askThread?: { id: string }; heldAsk?: { id?: string; ask?: string; more?: string; reply?: string; was: string } }>(t: T, reply?: string | null): T {
  const h = t.heldAsk;
  if (!h) return t;
  const { reply: _asked, ...rest } = t;
  const kept = reply === undefined ? h.reply : reply;
  const askWords = t.opener && t.askThread && t.askThread.id === h.id && [h.more, h.ask].some((w) => !!w?.trim() && flat(w) === flat(t.opener!.text));
  if (askWords) delete (rest as { opener?: unknown }).opener;
  return { ...rest, state: h.was || t.state, ...(kept?.trim() ? { reply: kept } : {}) } as T;
}

/**
 * The model's input from the card's own view: every exchange, the entries, the waiting, and the read update.
 *
 * `decision`: the card waits on his decision. `'after'` (and `true` on a thread that asked after its
 * summary was written, askedAfterSummary): it asked after its boxes were drawn, so turning into a
 * decision changes no box (2026-12-07: an update box he could follow up lost its box, its field and
 * its Acknowledge the moment the thread asked him, and was drawn flat). The boxes are the card's as
 * before, and its decision is a box of its own, by when it was asked (boxesInTimeOrder: last after
 * the boxes he had), its words the card's (its question, its description: thread-decision-box.tsx).
 */
export function boxesOfCard<M extends ViewMessage>(t: ViewThread<M> & Described & DecisionShape & { closed?: unknown; reportAsk?: { at: string } }, card: CardView<M>, shared: ReadonlySet<string>, decision: boolean | 'after', now: number): CardBoxes<M> {
  // A box of its own by the one rule the server's read of his choice asks (decisionApart: a held ask, a
  // live letter or Board choice, one asked after its summary); with threads_choice_reads_box off, by
  // the caller's kind and askedAfterSummary, as before.
  if (decision === 'after' || (decision && (choiceReadsRead() ? decisionApart(t) : askedAfterSummary(t)))) {
    const b = boxesOfCard(t, card, shared, false, now);
    // When it was asked: the task's ask by its place on the thread, the thread's own by its needs.
    const at = (t.heldAsk ? t.reportAsk?.at : t.needsAt) ?? '';
    return { ...b, decision: { key: 'decision', ackId: 'decision', kind: 'decision', messages: [], at, ack: null } };
  }
  const exchanges = exchangesOf({ ...t, messages: cardMessages(t, now) });
  // A description he read that no exchange answered: the node's update, behind Earlier.
  const stored = splitEarlier(descriptionOf(t)?.trim() ?? '').head;
  const at = summaryAt(t);
  // On a decision card its question: the stored description, else the card's own words.
  const desc = decisionWordsOf(t, card);
  // The answer the description is, by the one rule (summaryHost): then it is that answer's box, never an update of its own.
  const host = stored ? summaryHost(t, exchanges, new Set(), true) : undefined;
  const readUpdate = stored && at && !host && !summaryUnread(t) ? { text: stored, at } : null;
  // A box's time line tells the later result by the server's mark (toldWaits: judged on the whole
  // thread, which this copy may not be); which boxes are drawn stays the server's (card.asks).
  const waits = (ex: ThreadExchange<M>) => ex.messages.some((m) => toldWaits(t, m));
  return cardBoxesOf({ exchanges, entries: card.entries ?? [], waiting: card.asks ?? card.waiting, shared, toldWaits: waits, decision, decisionText: desc, readUpdate, history: historyOf(t, card, exchanges), closed: !!t.closed });
}

/** The key of the carried earlier note's entry behind Earlier (data-entry). */
export const NOTE_KEY = 'earlier-note';

/**
 * The node's earlier updates (BoxesInput.history), from the server's own reads (review round 1 of
 * 2026-12-06, M1 and M2; round 2): an older summary he has not read under a newer answer (an entry's
 * `previous`: its own Acknowledge reads the description), and the earlier note a write carried with
 * the summary (thread-view.ts carriedNoteText), unless an answer or the summary there says those words
 * already. The note has no read state of its own and is never an open box: it is history behind
 * Earlier, `unread` while the summary is (the summary's box, whose Acknowledge reads both), never on a
 * closed card (nothing there to acknowledge it with). Pure.
 */
export function historyOf<M extends ViewMessage>(t: ViewThread<M> & Described & { closed?: unknown }, card: CardView<M>, exchanges: readonly ThreadExchange<M>[]): EarlierUpdate[] {
  const out: EarlierUpdate[] = [];
  for (const e of card.entries ?? []) {
    if (e.previous?.text.trim()) out.push({ key: `previous:${e.key}`, text: e.previous.text.trim(), at: e.previous.at, ack: { id: 'description', at: e.previous.at }, before: e.key });
  }
  const note = carriedNoteText(t);
  const said = [splitEarlier(descriptionOf(t) ?? '').head, t.opener?.text, ...exchanges.map((x) => x.answer?.text), ...out.map((h) => h.text)];
  if (!note || said.some((s) => !!s && saysNote(s, note))) return out;
  const at = summaryAt(t);
  out.push({ key: NOTE_KEY, text: note, ...(at ? { under: at } : {}), ...(summaryUnread(t) && !t.closed ? { unread: true as const } : {}) });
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
