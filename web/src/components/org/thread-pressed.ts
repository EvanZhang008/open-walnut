/**
 * What a card will be once his presses on it are written, and what is left for him on it then: the one
 * reading the card's head at his press and "is anything else on the card still his" both ask
 * (stay-head-part.ts). It judges nothing itself: the answers are read as thread-left.ts answersReadOn reads
 * them, his answer moves the thread as thread-drawn-now.ts heardOn draws his words, and the status is the
 * one list's (src/core/org/thread-status5.ts status5Of, statusItemsOf).
 */
import { answerMark } from '../../../../src/core/org/answer-mark';
import { DECISION_ACK_TEXT } from '../../../../src/core/org/decision-ack';
import type { OrgThread } from '@/api/org-threads';
import { exchangesOf, keptReading, summaryAt, waitsForAnswer } from '@open-walnut/thread-view';
import { decisionBoxSeen } from '../../../../src/core/org/choice-reads';
import { repeatsSeen } from '../../../../src/core/org/choice-reads-seen';
import { readWithAnswer } from '../../../../src/core/org/request-replied';
import { markedAnswer } from '../../../../src/core/org/thread-said';
import { DECISION_KEY, messageStatus, status5Of, statusItemsOf, type Served5, type Status5Thread, type ThreadStatus5 } from '../../../../src/core/org/thread-status5';
import { sweepAsks, type SweepAsks } from '../../../../src/core/org/thread-sweep';
import { asksOwnBeside, askNameOf, asksHim, boxAskOf, drawnBeside, keptQuestionOf, withGaveOver } from './kept-question';
import { heardOn } from './thread-drawn-now';
import { answersReadOn, type AckSeen } from './thread-left';
import { replyBox } from '../../../../src/core/org/thread-requests';

/** His presses on a card: the boxes pressed, each by its id as the card gives it and the time it showed; `card`: the whole card, by his words on it; `acks`: every message of it to read, by the card's own Acknowledge; `acked`: its decision acknowledged without choosing, with nothing else left on the card. */
export type Pressed = readonly Press[] | 'card' | 'acks' | 'acked';
const ACKED: Press = { id: DECISION_KEY, there: true, ack: true };
export interface Press { id: string; at?: string; /** It reads no other message of the card: his answer on another card ended the decision here (src/core/org/answered-there.ts), or he acknowledged it without choosing (decision-ack.ts: `ack`). */ there?: true; ack?: true; /** On a decision: how far the card went for him then (box-ref.ts BoxRef.drewTo); none: as it is drawn. */ drewTo?: string; /** On a decision: the question he answered (kept-question.ts boxAskOf); none: the one the box asks. */ asks?: string }
/** A stored reply as this file reads it. */
type Reply = { id?: string; from?: string; kind?: string; acted?: unknown };

/** What his presses leave on a card: the thread's status then (null: not known), and whether a message of it is still his (to read or to decide). */
export interface PressLeft { status: ThreadStatus5 | null; his: boolean }

/** The box a press named says words newer than it showed (`seen`: words that came while he typed, or since his press): what stands there now he has not read. Pure. */
export function cameSince(row: OrgThread, seen: { id: string; at: string }): boolean {
  const at = seen.id === 'opener' ? row.opener?.at : seen.id === 'description' ? summaryAt(row) : row.messages.find((x) => x.id === seen.id)?.answer?.at;
  return !!at && at > seen.at;
}

const NONE_SHARED: ReadonlySet<string> = new Set();
/**
 * The node's own words the decision of `t` stands with (its summary, its first post), which his answer to it reads: what
 * its box is drawn from, and what only says it again. The server files the same with his answer (threads-model.ts
 * fileMessage). They are in the box he pressed, never something else that is his: a summary written with the ask
 * kept the card from greying whole at his answer (2026-12-25). A first post with more said under it keeps its box: that
 * is more than the decision. A box of theirs the card draws is done with at his answer, as the server then says it
 * (useAckStay.tsx hold). Pure.
 */
export function saidWithDecision(t: OrgThread): readonly Press[] {
  // One it keeps open stands under its own message: the card's own words are what the agent said since.
  if (t.closed || !asksHim(t) || keptQuestionOf(t)) return [];
  const own = decisionBoxSeen(t, NONE_SHARED);
  const more = ((t.opener as { replies?: Reply[] } | undefined)?.replies ?? []).some((r) => r.from !== 'opener' && r.kind !== 'ask' && !r.acted);
  return [...(own ? [own] : []), ...repeatsSeen(t, NONE_SHARED)].filter((s) => s.id === 'description' || (s.id === 'opener' && !more));
}

/** When the message `x` was said; none for one with no stored reply. */
const saidAt = (x: Served5): string | undefined => x.reply?.r.at;
/** The server has answered the press `p`: the message it showed is one he is through with in the row. Pure. */
const answeredByServer = (items: readonly Served5[], p: Press): boolean => {
  const its = p.at ? items.filter((x) => x.item.author === 'node' && saidAt(x) === p.at) : [];
  return its.length > 0 && its.every((x) => !!x.item.acted);
};
/** The press `p` answered another question than the one the decision's box of `t` asks now: that one is over, or stands beside it. Nothing of the box is read by it. Pure. */
const ofAnother = (t: OrgThread, p: Press): boolean => { const now = p.asks === undefined ? null : boxAskOf(t); return now !== null && now !== p.asks; };
/** The press reads what its box had said by the time it showed, as the server reads it (thread-requests-write.ts actOn): two updates of a card the agent opened stand in one box, and his press on the first read both here, so the card said Done with one unread (2026-12-25). Pure. */
const readBy = (t: OrgThread, on: readonly Press[], beside = drawnBeside(t)) => (x: Served5): boolean => on.some((p) => {
  const at = saidAt(x);
  // The summary he saw, whatever box its words stand in: the server reads it by where it came from (thread-requests-write.ts saidIn). Not with his answer to a decision: news beside it stays his.
  if (p.id === 'description' && p.at && at === p.at && x.reply?.r.from === 'summary' && !on.some((o) => o.id === DECISION_KEY)) return true;
  if (p.id === DECISION_KEY && ofAnother(t, p)) return x.item.kind === 'ask' && !!x.reply && askNameOf(x.reply.r) === p.asks;
  if (!x.boxes?.includes(p.id)) return false;
  // The list names one box for every question that stands: his answer to the one drawn there is none to another (2026-12-27: the card greyed whole with the second still to answer).
  if (p.id === DECISION_KEY && x.reply && x.item.kind === 'ask' && beside(x.reply.r)) return false;
  if (!p.at || !at || at <= p.at) return true;
  // The very words its answer showed, filed a moment after them.
  const his = t.messages.find((m) => m.id === p.id), shown = his && markedAnswer(his);
  return shown?.at === p.at && shown.text.trim() === x.reply!.r.text.trim();
});

/** The presses of `pressed` that read what their box says on `t` now, his answer to a decision with the words it stands with: a press on words the node wrote anew since reads none of the new ones. Pure. */
const standing = (t: OrgThread, pressed: readonly Press[]): readonly Press[] => {
  const items = pressed.some((p) => p.at) ? statusItemsOf(t as unknown as Status5Thread) : [];
  // Answered by the server, a press says nothing more: what is left is what the row says.
  const on = pressed.filter((p) => !p.at || !(cameSince(t, { id: p.id, at: p.at }) || answeredByServer(items, p)));
  return on.some((p) => p.id === DECISION_KEY && !ofAnother(t, p)) ? [...on, ...saidWithDecision(t).filter((s) => !on.some((p) => p.id === s.id))] : on;
};

/** The boxes of `t` his answer to its decision leaves nothing in to read: what stood in the decision's Request, and his card had drawn (`drewTo`), goes with it, as the server files it (request-replied.ts). Pure. */
export function boxesReadWith(t: OrgThread, drewTo?: string, at: string = new Date().toISOString()): string[] {
  const unread = (x: OrgThread): Set<string> => new Set(statusItemsOf(x as unknown as Status5Thread).flatMap((i) => (i.item.author === 'node' && !i.item.acted ? i.boxes ?? [] : [])));
  const after = pressedOn(t, [{ id: DECISION_KEY, ...(drewTo ? { drewTo } : {}) }], at), left = after && unread(after);
  return left ? [...unread(t)].filter((id) => id !== DECISION_KEY && !left.has(id)) : [];
}

/**
 * A message of `now` waits for him to read that `was` did not hold and that was filed after `since` (the thread's own times as he
 * pressed): news for him, though those times say none. An update beside a decision that waits moves none of them, so one that
 * reached the page after his press stood nowhere on the greyed card until its stay ended, minutes later (2026-12-29). By the one
 * status list, as the server counts it; a question put to him moves the thread's own times. Pure.
 */
export function cameForHim(now: OrgThread, was: OrgThread, since: string): boolean {
  const nodes = (t: OrgThread) => statusItemsOf(t as unknown as Status5Thread).flatMap(({ item, reply: q }) => (item.author === 'node' && q && q.r.kind !== 'ask' ? [{ item, at: q.r.filedAt ?? q.r.at, key: q.r.id ?? `${q.r.name} ${q.r.at}` }] : []));
  const had = new Set(nodes(was).map((x) => x.key));
  return nodes(now).some((x) => x.at > since && !had.has(x.key) && messageStatus(x.item, Date.now()) === 'read');
}

/** The answers of `t` his answer to its decision reads, each by its own name with its time: where a later one in the same box is still his, the ones he had before him go alone. Pure. */
export function answersReadWith(t: OrgThread, drewTo?: string, at: string = new Date().toISOString()): Array<{ id: string; at: string }> {
  const unread = (x: OrgThread) => new Map(statusItemsOf(x as unknown as Status5Thread).flatMap(({ item, reply: q }) => (item.author === 'node' && item.kind !== 'ask' && !item.acted && q?.req !== undefined ? [[replyBox({ req: q.req, ...(q.node ? { node: q.node } : {}), name: q.r.name }), q.r.at] as const] : [])));
  const after = pressedOn(t, [{ id: DECISION_KEY, ...(drewTo ? { drewTo } : {}) }], at), left = after && unread(after);
  return left ? [...unread(t)].flatMap(([id, time]) => (left.has(id) ? [] : [{ id, at: time }])) : [];
}

/**
 * `t` as it will be once his presses (`pressed`) are written: the answers read as answersReadOn reads them
 * (its close and its state with them), and each message the status list draws in a pressed box marked as
 * acted on, which answersReadOn's read marks do not say of a stored reply. His press on the decision's box,
 * or his words on the whole card, is his answer: the decision that stood is settled and the thread is the
 * node's work, as the store draws his words (thread-drawn-now.ts heardOn). The join is the status list's own (statusItemsOf: each message names the boxes it is drawn
 * in), so a box id is never taken apart here. A box the list does not draw (an approval's) marks
 * nothing: what the card's keys say of it stands (conversation-status.ts heldHeadStatus). Null when a pressed box holds
 * a message the list cannot name (a reply written before ids, unread by the old marks too): not known. Pure.
 */
export function pressedOn(t: OrgThread, pressed: Pressed, at: string): OrgThread | null {
  const card = pressed === 'card', acked = pressed === 'acked';
  const items = statusItemsOf(t as unknown as Status5Thread);
  // His Acknowledge of the whole card reads every box that has words to read (one put aside is not one: the server leaves its snooze); with none the list names, what it leaves is not known.
  const now = Date.parse(at);
  const toRead = pressed === 'acks' || acked ? new Set(items.flatMap((x) => (messageStatus(x.item, now) === 'read' ? x.boxes ?? [] : []))) : null;
  if (toRead && !acked && !toRead.size) return null;
  // His words on the whole card answer its decision, so they read the words it stands with too.
  const on = card ? saidWithDecision(t) : toRead ? [...[...toRead].filter((id) => id !== DECISION_KEY).map((id): Press => ({ id })), ...(acked ? [ACKED] : [])] : standing(t, pressed as readonly Press[]);
  const ids = new Set(on.map((p) => p.id)), beside = drawnBeside(t), reads1 = readBy(t, on, beside);
  const hit = items.filter((x) => x.item.author === 'node' && !x.item.acted && (card ? !(x.item.kind === 'ask' && x.reply && beside(x.reply.r)) : reads1(x)));
  const answered = card || on.some((p) => p.id === DECISION_KEY && !ofAnother(t, p));
  const reads = on.filter((p) => p.id !== DECISION_KEY), drewTo = on.find((p) => p.id === DECISION_KEY)?.drewTo ?? t.drawn_to;
  // A box with no time shown is read as it stands (the server's AckSeen: no `at`, no check).
  const marked = reads.length ? answersReadOn(t, reads as readonly AckSeen[], at) : null;
  // A reply with no id of its own is one the list derives from the answer's read mark, which answersReadOn wrote; the
  // decision's is settled by the thread's state below. Any other such one, unread: not known.
  if (hit.some((x) => !x.key && !((marked && x.boxes?.some((b) => ids.has(b))) || x.boxes?.includes(DECISION_KEY)))) return null;
  // His answer here reads the rest of the Request the decision stands in, as the server files it (request-replied.ts).
  const withIt = card || on.some((p) => p.id === DECISION_KEY && !p.there) ? hit.flatMap((x) => (x.item.kind === 'ask' && x.reply?.r.id ? readWithAnswer(t as unknown as Parameters<typeof readWithAnswer>[0], x.reply.r.id, { at, ...(drewTo !== undefined ? { drewTo } : {}) }) : [])) : [];
  const keys = new Set([...hit.flatMap((x) => x.key ?? []), ...withIt]);
  // The old marks know one answer of each message, so they close a card with another one of it still unread; the server does
  // not (threads-store.ts leavesUnread): read then as open, and closed only with nothing left on it.
  const { closed: closes, ...openStill } = marked ?? t;
  const read = closes && !t.closed ? { ...openStill, state: t.state } as OrgThread : marked ?? t;
  if (read.closed) return read;
  const openerId = (read.opener as { id?: string } | undefined)?.id;
  const ackOnly = on.some((p) => p.ack);
  const act = <M extends object>(m: M): M => {
    const replies = (m as { replies?: Reply[] }).replies;
    if (!replies?.some((r) => keys.has(r.id ?? (r.from === 'opener' ? openerId ?? '' : '')))) return m;
    return { ...m, replies: replies.map((r) => (!r.acted && keys.has(r.id ?? (r.from === 'opener' ? openerId ?? '' : '')) ? { ...r, acted: r.kind === 'ask' && ackOnly ? { at, how: 'close', ended: true } : { at, how: r.kind === 'ask' ? 'choice' : withIt.includes(r.id ?? openerId ?? '') ? 'reply' : 'ack' } } : r)) };
  };
  const opener = read.opener ? act(read.opener) : undefined;
  const acted = { ...read, messages: read.messages.map(act), ...(opener ? { opener } : {}) } as OrgThread;
  if (closes && !statusItemsOf(acted as unknown as Status5Thread).some((x) => ['read', 'decide'].includes(messageStatus(x.item, now)))) return marked!;
  // His answer makes it the node's move, as the store draws his words at once (thread-drawn-now.ts heardOn).
  // One it keeps beside its own is answered by its own name, and the thread goes on asking the other (question-seats.ts).
  return answered && !asksOwnBeside(t) ? heardOn(acted, undefined, ackOnly ? DECISION_ACK_TEXT : undefined, at) : acted;
}

/** A message of his with no request number whose answer is no reply of the thread: one filed as a reply (`answerFiled`, the mark of the very words its slot holds) is that reply, which the status list has. Pure. */
const answerUnfiled = (m: OrgThread['messages'][number]): boolean => {
  const { req, answerFiled } = m as { req?: number; answerFiled?: string };
  return req === undefined && !!m.answer && answerFiled !== answerMark(markedAnswer(m)!);
};
/**
 * An answer under a message with no request number is unread as the card itself reads it (thread-view.ts exchangesOf: its
 * own mark, the known mark through it, a later message of his), `but` (the boxes pressed) left out. All but the card's
 * Acknowledge time: his Acknowledge of one box moves that past the others he has not read (2026-12-08, a card in Waiting),
 * and the status list derives such a reply's act from it. Holding words alone are no answer (waitsForAnswer). Pure.
 */
function unreadBeforeNumbers(t: OrgThread, but: ReadonlySet<string>): boolean {
  if (!t.messages.some((m) => answerUnfiled(m) && !m.readAt)) return false;
  const { ackedAt: _a, ...rest } = t;
  return exchangesOf(rest).some((x) => !x.known && x.messages.some((m) => answerUnfiled(m) && !but.has(m.id) && !waitsForAnswer(t, m)));
}

/**
 * What his presses leave on the card `t`: the status of the thread as it will be once they are written
 * (pressedOn), read from the one status list (status5Of), and whether a message of it is still his there.
 * The one answer to "is anything else on this card his": the card's head at his press (conversation-status.ts
 * heldHeadStatus), every press on a part of it (ack-stay.ts elseWaits) and the settle of a stay his words from
 * elsewhere reach (ack-stay-draw.ts settleStays) ask here. Where a pressed box holds a message the list cannot name, the
 * status after it is not known (null), but what the other boxes ask of him is: they stand as they are ('decide'
 * is said then too). Pure but for the clock.
 */
export function leftOnPress(held: OrgThread, pressed: Pressed, now: number = Date.now()): PressLeft {
  const { t, after, s, ids, items } = itemsLeft(held, pressed, now);
  const left = items.map((x) => messageStatus(x.item, now));
  const his = left.some((m) => m === 'read' || m === 'decide') || (typeof pressed !== 'string' && !s.closed && unreadBeforeNumbers(after ?? t, ids));
  return { status: after ? status5Of(s, now).thread : left.includes('decide') ? 'decide' : null, his };
}

interface Left { t: OrgThread; after: OrgThread | null; s: Status5Thread; ids: ReadonlySet<string>; items: Served5[] }
/** The messages of `held` once his presses are written, the ones the list can name; those of a pressed box out where it cannot. */
const itemsLeft = (held: OrgThread, pressed: Pressed, now: number): Left => (pressed.length ? itemsLeftBy(held, pressed, now) : keptReading(held, AS_IT_STANDS));
/**
 * What stands on a card with no press of his on it, kept with its row: the bar over the list asks it of every card that needs him
 * at each draw of the list (useLightBar.ts), and each card's head and foot ask it again. No time is in it: with nothing pressed
 * nothing is written at `now`, and what a message's snooze says by now is asked of the items after (messageStatus).
 */
const AS_IT_STANDS = { of: (t: OrgThread): Left => itemsLeftBy(t, [], 0), kept: new WeakMap<object, { switches: string; out: Left }>() };
function itemsLeftBy(held: OrgThread, pressed: Pressed, now: number): Left {
  const t = withGaveOver(held);
  const after = pressedOn(t, pressed, new Date(now).toISOString());
  const s = (after ?? t) as unknown as Status5Thread;
  const ids = new Set(typeof pressed === 'string' ? [] : standing(t, pressed).map((p) => p.id));
  return { t, after, s, ids, items: s.closed || (!after && typeof pressed === 'string') ? [] : statusItemsOf(s).filter((x) => after || !x.boxes?.some((b) => ids.has(b))) };
}

/** What of `held` is still his, by the message, with his presses on it counted: what the lighter bar's two keys say (core thread-sweep.ts sweepAsks). Pure but for the clock. */
export const asksLeft = (held: OrgThread, pressed: readonly Press[], now: number): SweepAsks => sweepAsks(itemsLeft(held, pressed, now).items, now);
