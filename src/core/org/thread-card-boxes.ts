/**
 * Which boxes a thread card has (experiment threads_card_boxes): each follow-up is one box with the
 * question and its answer, so the two are always read together. Pure, and read by both
 * sides: the page draws them (web/src/components/org/thread-card-boxes-model.ts re-exports this file
 * and adds what only the drawing needs: a box's time line, its field, its counts), and the server
 * reads the same boxes to tell which replies of a thread he has not read (thread-compact.ts), so the
 * two can never disagree on what an open box with an Acknowledge is. No node-only import here.
 *
 * The data already pairs each message of his with its answer (cardView with the `reply` option:
 * thread-card-entries.ts cardEntriesOf, its `waiting`); this module only sorts those into boxes:
 *
 *   answer    an unread entry of his messages and its answer: its own Acknowledge (the entry's)
 *   holding   his messages on holding words ("still looking"): no Acknowledge, "No answer yet";
 *             words for him there wait for an act of his (`seen` names them). With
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
 * messages that wait for nothing (one the agent marked as asking nothing, an old question the summary answered since):
 * nothing there is his to acknowledge. The summary a newer one replaced (`history`, the node's earlier
 * update) is never a part of a box: a box draws only his messages, one answer, its keys and its time
 * line (2026-12-05, one reply is one thing, point 7). The earlier note a write carried is never a box
 * of its own, read or not (2026-12-06, one thing is one box): it is one entry behind Earlier, marked
 * new while its summary is unread (that summary's Acknowledge reads both), and the Earlier row says
 * how many such entries it holds. An older summary under a newer answer he has not read keeps its own
 * box with its own Acknowledge (an update and an answer are two things). An answer he has not read (one reply shared with another thread)
 * is an open box, with the Acknowledge the server takes for it (review round 1, S3).
 */
import type { Chose } from './thread-repick.js';
import type { CardEntry, CardView, ThreadExchange, ViewMessage, ViewThread } from './thread-view.js';
import { cardMessages, carriedNoteText, exchangesOf, hasNodeWords, hisOpener, holdingAckRead, isInterim, summaryAt, summaryUnread, toldWaits, unreadReplyOf } from './thread-view.js';
import { descriptionOf, noteSeen, splitEarlier, summaryHost, type Described } from './thread-reply-view.js';
import type { AckSeen } from './thread-answer-ack.js';
import { askedAfterSummary, decisionApart, decisionEntryOf, decisionMessage, decisionPick, decisionsSaid, decisionWordsOf, questionAt, askedAtOwn, saidUnderAt, type DecisionWords, type DecisionShape } from './choice-reads.js';
import { standsIn } from './thread-text-stands.js';
import { asOneMessage, withFirstPost } from './thread-box-one-message.js';
import { choiceReadsRead, eachMessageRead } from './reads-nothing.js';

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
  /** On the decision, where it is not `at`: when its task's report said the words under it that stand there now (choice-reads.ts saidUnderAt), else when its own message was said (askedAtOwn). Drawn in place of `at`, and nothing goes by it. */
  saidAt?: string;
  /** When he asked (his first message's time); none on a node box. */
  asked?: string;
  /** What its Acknowledge reads (ack_answers' item); null: no Acknowledge on this box. */
  ack: { id: string; at: string; /** Of one that names one reply: its words as drawn. */ words?: string } | null;
  /** Holding words for him he has not read, with no Acknowledge on this box: what an act of his on the card, or the Acknowledge of its chat card, reads. */
  seen?: { id: string; at: string; text: string };
  /** On the decision: words he has not read that only say it again and are drawn in no box (withoutRepeats), as their Acknowledge would name them. */
  saysToo?: Array<{ id: string; at: string }>;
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
  /** The answer being written (threads_card_stream: card-live-thread.ts liveRow): its words are the stream's, its text none. */
  live?: true;
  /** Behind Earlier only because its words are read and its result is not in (threads_holding_ack): an open box before that rule, so the compact card still counts it (compactCountsOf). */
  heldRead?: true;
  /** A box of his that no longer waits: the server marked it answered past (toldWaits, `result_since`), so its time line is its time alone. */
  waits?: false;
  /** Only the new words of a box held above the box he pressed in (thread-box-held-above.ts newPartOf): none of his bubbles, no field, no Acknowledge, no menu. */
  part?: true;
  /** Its words are the reply the thread keeps under his message, no box of the card (web request-runs.ts); `work`: said while at work on it, the only ones it has. */
  filed?: 'reply' | 'work';
  /** Unread words with no key of their own: the Acknowledge of the box they were cut from, which reads them (web request-runs.ts withOwnAnswers). */
  readBy?: { id: string; at: string };
  /** The node's update, drawn as the Response of the question it is stored under (web request-runs.ts withUpdatesUnder). */
  fromUpdate?: true;
  /** The same answer as other messages of his hold it, which show it no second time (web request-one-answer.ts): read by this box's one Acknowledge. */
  also?: Array<{ id: string; at: string; words?: string }>;
  /** What else the thread keeps as answers to its messages and no box of the card draws, each with its time (web request-more-answers.ts); `whole`: it holds this box's own words, and is drawn in their place; `note`: news on the way to an answer that he acknowledged; a long run of them takes one row (web request-updates.tsx). */
  more?: Array<{ at: string; text: string; sid?: string; host?: string; whole?: true; note?: true; none?: true; decided?: string; chose?: Chose; answered?: readonly M[]; over?: string; asks?: true; askOf?: string }>;
  /** Its words answer no question of his (ThreadReply.noAnswer), one of `more` drawn as its own box: his question over them waits on. */
  none?: true;
  /** The question of a decision he made, over the words that asked it (web request-decided.ts). */
  decided?: string;
  /** A decision's: his message it was asked under (same-question.ts askingUnder), whose Request what he types under it is in. */
  under?: string;
  /** That decision's choices, and the one he picked (none: his own words): drawn under its words for good, greyed (threads_request_response). */
  chose?: Chose;
  /** His messages that answered that decision, the one that ended it first, which is drawn under its choices (web decision-answer.ts). */
  answered?: readonly M[];
  /** Those of its messages that are drawn at the decision they answered, by id. */
  inDecision?: readonly string[];
  /** The Request card it stands in: that of the decision its message answered, where that is not its own. */
  card?: string;
  /** Why the agent asks that question no more, in its words, under them (ThreadReply.voidWhy). */
  over?: string;
  /** Its own words (or those of one of `more`) are a question he is asked that the card draws no decision box for (web request-decided.ts withQuestionAtHome). */
  asks?: true;
  /** Which question of the thread that is: the stored message it is, for two can be put with the same words (2026-12-29: one stood over the other's options). */
  askOf?: string;
  /** On the decision's box: the question it asks, by which the same one put again under another message is known for it. */
  asking?: { askId?: string; ask?: string };
  /** On one of `more` as a box of its own: news on the way to an answer, read. */
  note?: true;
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
  /** The entry its decision box is drawn from (choice-reads.ts decisionPick): the very one his choice reads. */
  pick?: CardEntry<M> | null;
  /** The words of that question when no unread entry holds them (the stored description, else the card's), and when written. */
  decisionText?: DecisionWords | null;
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
  /** Drawn as his Requests (web request-one-answer.ts requestBoxes): the one the decision is the reply in waits for him with it. */
  asRequests?: true;
}

/** Words with their runs of white space as one space. */
export const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const keyOf = (x: ThreadExchange): string => x.messages[0]?.id ?? (x.opener ? 'opener' : `n${x.n}`);
const lastId = (x: ThreadExchange): string | undefined => x.messages[x.messages.length - 1]?.id;
/** A box with words of the node he has read, whose result is not in: holding words, no Acknowledge left. */
export const readHold = <M extends ViewMessage>(b: CardBox<M>): boolean => b.kind === 'holding' && !b.ack && hasNodeWords(b.text);

const byTime = <T extends { at: string }>(xs: T[]): T[] =>
  xs.map((b, i) => ({ b, i })).sort((a, b) => (a.b.at && b.b.at && a.b.at !== b.b.at ? a.b.at.localeCompare(b.b.at) : a.i - b.i)).map(({ b }) => b);

/**
 * An exchange of his messages as a box. `open`: drawn among the open boxes of an open card: a real
 * answer he has not read gets its Acknowledge, and holding words with words for him he has not read
 * (unreadReplyOf) are named (`seen`), or with threads_holding_ack in force get their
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
 * before it, never above that one's answer. A question sent while a turn runs is queued behind it, so
 * its time is before that turn's answer is filed, and by time alone its box would jump above that
 * answer once it is filed. Each box keeps its own `at`; only the order moves. Pure.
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
  const pick = x.decision ? x.pick : null;
  for (const e of x.entries) {
    if (e.kind === 'exchange' && e.exchange) {
      const ex = e.exchange;
      drawn.add(keyOf(ex));
      // The node's reply that asks his decision, the pick: that box is the decision, answered by its choices. Any other keeps its own Acknowledge.
      const asks = e === pick;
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
    // A question still waiting has no Acknowledge; holding words for him are read by an act of his.
    const box = plainBox(w, false, !x.closed, waits(w));
    open.push(box.kind === 'answer' ? { ...box, ack: null } : box);
  }
  if (x.decision && !decision) {
    const d = x.decisionText;
    decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: d?.at ?? '', ack: null, ...(d?.text.trim() ? { text: d.text.trim() } : {}) };
  }
  const earlier: CardBox<M>[] = [];
  const nodeSpoke = !!decision || x.entries.length > 0 || !!x.readUpdate?.text.trim() || !!x.history?.length || x.exchanges.some((ex) => !!ex.answer);
  for (const ex of x.exchanges) {
    if (drawn.has(keyOf(ex))) continue;
    if (!ex.opener && !ex.messages.length) continue;
    const shared = ex.messages.some((m) => x.shared.has(m.id));
    // An answer he has not read stays a box of its own, open; what he read, and his messages that wait
    // for nothing (no answer, and not among the ones still asking), go behind Earlier.
    if (!ex.known && ex.answer) open.push(plainBox(ex, shared, !x.closed, waits(ex)));
    // His own first message waits like any other of his: open until the node said anything on the card.
    else if (hisOpener(ex.opener) && !x.closed && !nodeSpoke) open.push(plainBox(ex, shared, false, waits(ex)));
    else if (ex.known || !ex.opener) earlier.push(plainBox(ex, shared, false, waits(ex)));
  }
  if (x.readUpdate?.text.trim() && !x.decision) earlier.push({ key: 'description', ackId: 'description', kind: 'update', messages: [], text: x.readUpdate.text.trim(), at: x.readUpdate.at, ack: null });
  // The node's earlier updates: one with its own Acknowledge, an open box before what replaced it; every
  // other one history after the folded exchanges, oldest first (one with no time last).
  const updates = [...(x.history ?? [])].filter((h) => h.text.trim() && h.text.trim() !== skip)
    .sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : a.at ? -1 : b.at ? 1 : 0));
  // Its ackId is the id its own Acknowledge sends even where the card draws none (a closed card): with
  // threads_ack_every_card in force, everyBoxAck gives that box its Acknowledge (thread-card-ack.ts boxUnread).
  const box = (h: EarlierUpdate, ack: CardBox<M>['ack']): CardBox<M> => ({ key: h.key, ackId: h.ack?.id ?? h.key, kind: 'update', history: true, messages: [], text: h.text.trim(), at: h.at ?? '', ack, ...(h.under ? { before: h.under } : {}), ...(h.unread ? { unread: true as const } : {}) });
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
  // threads_holding_ack in force: a card with an unread box (it is in the results group) draws open
  // only boxes with something to press; a box whose words are read and whose result is not in goes
  // behind Earlier with the other read boxes, in time order (left open, it would show words with
  // no button). It is open again when its result comes.
  // A card with nothing unread keeps its waiting boxes open: they are what it is about.
  const readHolds = holdingAckRead() && !x.closed && opened.some((b) => !!b.ack) ? opened.filter(readHold) : [];
  if (readHolds.length) opened = opened.filter((b) => !readHolds.includes(b));
  const held = readHolds.map((b): CardBox<M> => ({ ...b, heldRead: true }));
  return { decision, open: opened, earlier: [...byTime([...earlier, ...held]), ...folded.map((h) => box(h, null))] };
}

/**
 * The decision box takes the card's summary as its words when it has none of its own and nothing else
 * says what it decides (2026-12-08 review, C4: a decision asked after its summary drew "<name> asks"
 * and its buttons, its explaining words in an update box beside it): the summary's update box is then
 * not drawn again, open or behind Earlier. Unchanged when the decision has words, or the card no summary box. Pure.
 */
export function decisionTakesSummary<M extends ViewMessage>(b: CardBoxes<M>): CardBoxes<M> {
  if (!b.decision || b.decision.text) return b;
  // Never a result a merge brought: it is another matter, and over the buttons it would read as what he decides. Nor one written after he was asked: that is a message of its own time (2026-12-29).
  const asked = b.decision.at, isSummary = (x: CardBox<M>) => x.key === 'description' && x.kind === 'update' && !x.entry?.joined && !(asked && x.at > asked);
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
 * The node's words of `kind` that only say again what is `said`. An update that tells what the title or
 * the question asks ("Rain stopped." under "Rain stopped?") is an answer, never the words again; a first post
 * was written with the title, so its end mark says nothing. A first post also repeats what the decision
 * draws of its own (`drawn`): every sentence of it stands there, in the order a card is written in (the
 * question before its background, or after it). One sentence more is news, and the post stays his to read. Pure.
 */
function saysAgain(kind: string, text: string | undefined, said: Said): boolean {
  if (kind === 'opener' && said.drawn && text?.trim()) {
    const { title = '', question = '', drawn } = said;
    if ([[title, question, drawn], [title, drawn, question]].some((parts) => standsIn(text, parts.join('\n')))) return true;
  }
  if (!repeatsTitle(text, said)) return false;
  const tells = kind !== 'opener' && /[.!\u3002\uff01]$/.test(text!.trim());
  return !tells || ![said.title, said.question].some((s) => !!s && /[?\uff1f]$/.test(s.trim()) && repeatsTitle(text, { title: s }));
}

/** What a card that waits on his decision says of it in its own places: its title, the question it asks, and the words its decision box draws under it (none when the decision is a box of its own). */
interface Said { title?: string; question?: string; drawn?: string }
/** A thread as the words its decision is said with are read. */
type Asks<M extends ViewMessage> = ViewThread<M> & Described & DecisionShape & { title?: string; ask?: string };
const decisionSaid = <M extends ViewMessage>(t: Asks<M>, card: Pick<CardView<M>, 'summary' | 'entries'>): Said =>
  ({ title: t.title, question: (t.heldAsk as { ask?: string } | undefined)?.ask ?? t.ask, drawn: decisionPick(t, card)?.words });

/**
 * Which of the node's words on `t`, a thread that waits on his decision, only say that decision again: its
 * title, its question (a Board choice's thread opens with its title as its first post), or, for a first
 * post, what its box draws. They are the decision's own words: answered, never acknowledged. So no box
 * draws them (boxesOfCard), read or not, the sweep never counts them (thread-sweep.ts decisionOwn), and his
 * answer reads them, on the card (choice-reads-seen.ts) and on the numbered replies
 * (thread-requests-write.ts readWithDecision): the one rule for all four. Pure.
 */
export function repeatsDecision<M extends ViewMessage>(t: Asks<M>, card: Pick<CardView<M>, 'summary' | 'entries'>): (kind: 'opener' | 'description', text: string | undefined) => boolean {
  const said = decisionSaid(t, card);
  return (kind, text) => saysAgain(kind, text, said);
}

/**
 * The entries of the card that only say its decision again (repeatsDecision), as his Acknowledge would name
 * them. Words that carry an earlier note keep their box, whose Acknowledge is that note's only key. Pure.
 */
export function decisionRepeats<M extends ViewMessage>(t: Asks<M>, card: Pick<CardView<M>, 'summary' | 'entries'>): AckSeen[] {
  const repeats = repeatsDecision(t, card);
  return (card.entries ?? []).flatMap((e) => [
    ...(e.kind !== 'exchange' && !e.earlier && repeats(e.kind, e.text) ? [{ id: e.kind, at: e.at }] : []),
    // The update an answer drawn after it replaced.
    ...(e.previous && !e.earlier && repeats('description', e.previous.text) ? [{ id: 'description', at: e.previous.at }] : []),
  ]);
}

/** The boxes without those of the node's words alone (an opener, an update) that only repeat what is `said` (P8). One that carries an earlier note stays: its Acknowledge is that note's only key. Pure. */
function withoutRepeats<M extends ViewMessage>(b: CardBoxes<M>, said: Said): CardBoxes<M> {
  // The replaced update reads the unread note behind Earlier (readsWithOf).
  const noted = b.earlier.some((x) => x.key === NOTE_KEY && !!x.unread);
  const says = (x: CardBox<M>) => !!x.messages.length || (x.kind !== 'opener' && x.kind !== 'update') || !!x.entry?.earlier || (!!x.history && noted) || !saysAgain(x.kind, x.text, said);
  if (b.open.every(says) && b.earlier.every(says)) return b;
  const too = b.open.filter((x) => !says(x)).flatMap((x) => (x.ack ? [{ id: x.ack.id, at: x.ack.at }] : []));
  return { ...b, open: b.open.filter(says), earlier: b.earlier.filter(says), ...(b.decision && too.length ? { decision: { ...b.decision, saysToo: [...(b.decision.saysToo ?? []), ...too] } } : {}) };
}

/**
 * The boxes a decision is drawn among, given its parts: a box of the node's words alone (an opener,
 * an update) that only repeats the title or the question is not drawn, nor are the decision box's
 * own words that do (P8); with no question, no description and no words or messages of its box, it
 * takes the summary (C4). An unread one too: it is the decision said again, which he answers and never
 * acknowledges (repeatsDecision, the sweep's rule as well). Pure.
 */
export function boxesWithDecision<M extends ViewMessage>(b: CardBoxes<M>, parts: { question?: unknown; description?: string }, said: { title?: string; question?: string } = {}): CardBoxes<M> {
  const decision = b.decision && (!b.decision.messages.length || eachMessageRead()) && repeatsTitle(b.decision.text, said) ? (({ text: _said, ...rest }) => rest)(b.decision) : b.decision;
  const kept = withoutRepeats(decision === b.decision ? b : { ...b, decision }, said);
  const says = !!parts.question || !!parts.description?.trim() || !!kept.decision?.text || !!kept.decision?.messages.length;
  return says ? kept : decisionTakesSummary(kept);
}

/**
 * The model's input from the card's own view: every exchange, the entries, the waiting, and the read update.
 *
 * `decision`: the card waits on his decision. `'after'` (and `true` on a thread that asked after its
 * summary was written, askedAfterSummary): it asked after its boxes were drawn, so turning into a
 * decision changes no box (an update box that takes a follow-up must keep its box, its field and
 * its Acknowledge when the thread asks, not be drawn flat). The boxes are the card's as
 * before, and its decision is a box of its own, by when it was asked (boxesInTimeOrder: last after
 * the boxes already there), its words the card's (its question, its description: thread-decision-box.tsx).
 * No box on it says only the decision again, read or not (repeatsDecision). A decision that came with words is one
 * message, drawn once (asOneMessage).
 */
export function boxesOfCard<M extends ViewMessage>(t: BoxedThread<M>, card: CardView<M>, shared: ReadonlySet<string>, decision: boolean | 'after', now: number): CardBoxes<M> {
  let boxes = boxesBefore(t, card, shared, decision, now);
  const stands = decision ? decisionMessage(t) : null;
  for (const one of decisionsSaid(t)) boxes = asOneMessage(boxes, one, one.reply === stands?.reply);
  if (stands) boxes = withFirstPost(boxes, t, stands.reply);
  const saidAt = boxes.decision ? saidUnderAt(t) ?? askedAtOwn(t, stands) : undefined;
  return saidAt ? { ...boxes, decision: { ...boxes.decision!, saidAt } } : boxes;
}
type BoxedThread<M extends ViewMessage> = ViewThread<M> & Described & DecisionShape & { title?: string; ask?: string } & { closed?: unknown; reportAsk?: { at: string } };
/** The card's boxes, the words a decision came with not yet joined to it. */
function boxesBefore<M extends ViewMessage>(t: BoxedThread<M>, card: CardView<M>, shared: ReadonlySet<string>, decision: boolean | 'after', now: number): CardBoxes<M> {
  // A box of its own by the one rule the server's read of his choice asks (decisionApart: a held ask, a
  // live letter or Board choice, one asked after its summary); with threads_choice_reads_box off, by
  // the caller's kind and askedAfterSummary, as before.
  // So is one whose own message is what it says, another message being all the card has for it (decisionPick `own`).
  const chosen = decision === true ? decisionPick(t, card) : null, own = chosen?.own;
  if (own || decision === 'after' || (decision && (choiceReadsRead() ? decisionApart(t) : askedAfterSummary(t)))) {
    const b = boxesBefore(t, card, shared, false, now);
    // When it was asked: the task's ask by its place on the thread, the thread's own by its question.
    const at = own?.at ?? (t.heldAsk ? t.reportAsk?.at : questionAt(t)) ?? '';
    return withoutRepeats({ ...b, decision: { key: 'decision', ackId: 'decision', kind: 'decision', messages: [], at, ack: null } }, decisionSaid(t, card));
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
  // With threads_choice_reads_box off a decision the pick draws apart is still drawn from its entry.
  const pick = chosen ? chosen.entry : decision ? decisionEntryOf(card.entries ?? [], desc) : null;
  const made = cardBoxesOf({ exchanges, entries: card.entries ?? [], waiting: card.asks ?? card.waiting, shared, toldWaits: waits, decision, pick, decisionText: desc, readUpdate, history: historyOf(t, card, exchanges), closed: !!t.closed });
  return decision ? withoutRepeats(made, decisionSaid(t, card)) : made;
}

/** The key of the carried earlier note's entry behind Earlier (data-entry). */
export const NOTE_KEY = 'earlier-note';

/**
 * The node's earlier updates (BoxesInput.history), from the server's own reads:
 * an older summary still unread under a newer answer (an entry's
 * `previous`: its own Acknowledge reads the description), and the earlier note a write carried with
 * the summary (thread-view.ts carriedNoteText), unless an answer or the summary there says those words
 * already. The note has no read state of its own and is never an open box: it is history behind
 * Earlier, `unread` while the summary is (the summary's box, whose Acknowledge reads both) unless a merge
 * wrote it from words already read (noteSeen) or it was acknowledged by itself, never on a
 * closed card (nothing there to acknowledge it with). Pure.
 */
export function historyOf<M extends ViewMessage>(t: ViewThread<M> & Described & { closed?: unknown }, card: CardView<M>, exchanges: readonly ThreadExchange<M>[]): EarlierUpdate[] {
  const out: EarlierUpdate[] = [];
  for (const e of card.entries ?? []) {
    if (e.previous?.text.trim()) out.push({ key: `previous:${e.key}`, text: e.previous.text.trim(), at: e.previous.at, ack: { id: 'description', at: e.previous.at }, before: e.key });
  }
  const note = carriedNoteText(t);
  const said = [splitEarlier(descriptionOf(t) ?? '').head, t.opener?.text, ...exchanges.map((x) => x.answer?.text), ...out.map((h) => h.text)];
  // A result a merge brought that is an entry of its own (thread-card-entries.ts `joined`) is that box.
  if (!note || card.entries?.some((e) => e.joined) || said.some((s) => !!s && saysNote(s, note))) return out;
  const at = summaryAt(t);
  out.push({ key: NOTE_KEY, text: note, ...(at ? { under: at } : {}), ...(summaryUnread(t) && !t.closed && !noteSeen(t) && t.entriesRead?.description !== at ? { unread: true as const } : {}) });
  return out;
}

/**
 * Other words say the note already: the same words, or words that hold a note long enough to be the
 * same thing (a short "Done." inside a longer answer is not it: review round 1 of 2026-12-06, F4). Pure.
 */
export function saysNote(s: string, note: string): boolean {
  const n = flat(note).replace(/\u2026$/, '').trimEnd();
  return flat(s) === n || (n.length >= SAID_MIN && flat(s).includes(n));
}
/** A note this long or longer, inside other words, is said by them. */
const SAID_MIN = 40;