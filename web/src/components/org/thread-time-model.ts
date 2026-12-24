/**
 * The Time view of a Threads list (experiment threads_time_view; 2026-12-23, the user: "a time based
 * view, I think more like tweeter, like just time based", then both ways of it: "time by thread, time
 * by conversation"). No groups, newest first, in one of two ways:
 *
 *   thread        one card per thread, in the order of its newest content (orderedForHim, the one
 *                 sort every list of threads uses)
 *   conversation  one item per conversation: what he said and its reply, or words an agent wrote on
 *                 its own. A thread shows as often as it has conversations, each at its own time
 *
 * A conversation is a box of the thread's card (thread-card-boxes.ts boxesOfCard), never a second
 * reading of the messages: the two ways and the List can not say different things. Pure.
 */
import { cardView, changedForHimAt, orderedForHim, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { oneAnswerJoined } from './request-one-answer';
import { everyBoxAck } from './thread-card-ack';
import { storedAlone, withOwnAnswers, withStoredReplies, withUpdatesUnder } from './request-runs';
import { boxesOfCard, readsWithOf, type CardBox } from './thread-card-boxes-model';

export type TimeWay = 'thread' | 'conversation';
export const isTimeWay = (v: unknown): v is TimeWay => v === 'thread' || v === 'conversation';

/** One conversation of a thread, or (`whole`) a thread of a task below, drawn as its one card. */
export interface Conversation {
  /** Stable while its thread keeps it: the thread, the task whose record it is, and the box. */
  id: string;
  t: OrgThread;
  b: CardBox<OrgThreadMessage> | null;
  /** When its newest words came. */
  at: string;
  /** When the node's newest words on it came; none on words of his with no answer yet. What is new to him goes by it, never by his own words. */
  said: string;
  /** Nothing on it for him: one grey line until he opens it. */
  read: boolean;
  /** His words with no answer yet. */
  his: boolean;
}

const latest = (...at: Array<string | undefined>): string => at.reduce<string>((a, b) => (b && b > a ? b : a), '');
const byNewest = (a: { at: string; id: string }, b: { at: string; id: string }): number => b.at.localeCompare(a.at) || a.id.localeCompare(b.id);

/** The threads the Time view shows: every one but those put aside and the lines of merged ones. */
export const inTime = (threads: readonly OrgThread[], now: number): OrgThread[] =>
  threads.filter((t) => !snoozedNow(t, now) && !(t.closed && (t.mergedInto || t.movedTo)));

/** By thread: newest content first, whatever its state. */
export const threadsByTime = (threads: readonly OrgThread[], now: number): OrgThread[] => orderedForHim(inTime(threads, now));

/** What the page knows of a card that this model does not: its decision (ThreadDecisionOnly.tsx decisionOf, decidesAs), and whether every unread box has its Acknowledge. */
export interface CardFacts { decision: (t: OrgThread) => { stored: OrgThread; decides: boolean | 'after' }; everyAck: boolean; /** threads_request_response: one answer to several of his messages is one conversation. */ once?: boolean }

/** A thread's conversations, in no order. */
export function itemsOfThread(t: OrgThread, shared: ReadonlySet<string>, now: number, facts: CardFacts): Conversation[] {
  const key = `${t.owner?.task_id ?? ''}/${t.id}`;
  // A thread of a task below is here for what it asks him: its card is one thing, as in the List.
  if (t.owner) return [{ id: `${key}/card`, t, b: null, at: changedForHimAt(t), said: latest(t.replyAt, t.needsAt, t.opener?.at, ...t.messages.map((m) => m.answer?.at)), read: false, his: false }];
  const { stored, decides } = facts.decision(t);
  const made = boxesOfCard(stored, cardView(stored, shared, { reply: true }), shared, decides, now);
  const card = facts.everyAck ? everyBoxAck(made) : made;
  const each = withStoredReplies(withUpdatesUnder(facts.once ? withOwnAnswers(card, t) : card, t, { requests: facts.once }), t, storedAlone(!!card.decision));
  const boxes = facts.once ? oneAnswerJoined(each) : each;
  const of = (b: CardBox<OrgThreadMessage>, earlier: boolean): Conversation => {
    // The earlier note its newest words carry is read with them (one Acknowledge for both): the card's update, before it is drawn in a question's item.
    const ack = b.ack ?? (b.readBy ? null : readsWithOf(card, b)) ?? null;
    return {
      id: `${key}/${b.key}`, t, b: ack === b.ack ? b : { ...b, ack },
      at: latest(b.at, b.asked, b.messages[b.messages.length - 1]?.at) || b.before || t.createdAt,
      said: b.kind === 'waiting' ? '' : b.at,
      read: earlier && !b.unread,
      his: b.kind === 'waiting',
    };
  };
  return [...(boxes.decision ? [of(boxes.decision, false)] : []), ...boxes.open.map((b) => of(b, false)), ...boxes.earlier.map((b) => of(b, true))];
}

/** Every conversation, newest first. `made`: each thread's, kept while the thread is the same object. */
export function byConversation(threads: readonly OrgThread[], shared: ReadonlySet<string>, now: number, facts: CardFacts, made?: WeakMap<OrgThread, Conversation[]>): Conversation[] {
  return inTime(threads, now).flatMap((t) => {
    const had = made?.get(t);
    if (had) return had;
    const list = itemsOfThread(t, shared, now, facts);
    made?.set(t, list);
    return list;
  }).sort(byNewest);
}

export interface Placed {
  order: string[];
  /** How many came in since the order was last made by time: drawn on top of the ones he had. */
  added: number;
}

/** Words he sent from a conversation here: the one he wrote in, its thread, the words, when (ms), and the item that shows them once one does. */
export interface Sent { under: string; thread: string; text: string; at: number; id?: string }

/** How far two clocks may differ, and how long a copy of his words may take to show under other words than he typed (ms). */
const CLOCKS = 30_000;
const SOON = 15_000;
/**
 * The conversation those words are in: his own copy first, then the one the server filed them in, which
 * has another id; or the one he wrote in, when they joined it (its own question had no answer yet). Never
 * older words of his that happen to be the same.
 */
function itemOfSent(s: Sent, list: readonly Conversation[], known: (id: string) => boolean): string | undefined {
  const here = list.filter((c) => c.t.id === s.thread);
  const since = (at: string | undefined) => Date.parse(at ?? '') - s.at;
  const says = here.filter((c) => c.b?.messages.some((m) => (m.text ?? '').trim() === s.text.trim() && since(m.at) >= -CLOCKS));
  const own = says.find((c) => c.id === s.id) ?? says.find((c) => !known(c.id)) ?? says[0];
  return (own ?? (s.id ? undefined : here.find((c) => c.his && !known(c.id) && Math.abs(since(c.at)) <= SOON)))?.id;
}

/**
 * Where each conversation is drawn. With no order yet (the view opens, he presses the red dot): by
 * time. After that nothing he has moves among the others, wherever he is in the list (2026-12-23, the
 * user: "you can add above, but this page must stay fixed"): a new one goes in by its time, so on top,
 * and the list's keeper holds what he looks at (useThreadsHold.ts `never`). One whose reply came stays
 * where it is. The words he sent from a conversation here (`sent`) go right under it: its field was at
 * its foot, so that is in sight; they keep that place when the server's copy takes the place of his
 * own (another id) and when their reply comes. `shown`: the item of each of `sent`, in its order.
 */
export function placed(was: Placed | null, list: readonly Conversation[], sent: readonly Sent[] = []): Placed & { shown: Array<string | undefined> } {
  const known = new Set(was?.order);
  const shown = sent.map((s) => itemOfSent(s, list, (id) => known.has(id)));
  if (!was) return { order: list.map((c) => c.id), added: 0, shown };
  const order = [...was.order];
  sent.forEach((s, i) => {
    const id = shown[i];
    if (!id || order.includes(id)) return;
    // Where his own copy stood, else under the one he wrote in, which may be gone (a decision answered) but still has its place here.
    order.splice(order.indexOf(s.id && order.includes(s.id) ? s.id : s.under) + 1, 0, id);
  });
  const here = new Map(list.map((c) => [c.id, c]));
  const next = order.filter((id) => here.has(id));
  const at = new Set(next);
  // Oldest first, each before the first one older than it.
  for (const c of [...list].reverse()) {
    if (at.has(c.id)) continue;
    const i = next.findIndex((id) => here.get(id)!.at < c.at);
    next.splice(i < 0 ? next.length : i, 0, c.id);
  }
  return { order: next, added: was.added + next.filter((id) => !known.has(id)).length, shown };
}
