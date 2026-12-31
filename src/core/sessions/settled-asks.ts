/**
 * What the record says of the user's messages in a task, so that a compaction may give one back as a line in
 * place of its words (user-words-readback.ts): which are over (settledAsksOf), and where the matter of each
 * stands (mattersOf). For the first only what a record says he did himself, or the task's own
 * completion while it stands: a message still in force given as a line loses his words, one given whole
 * too often costs characters. So nothing here reads what his words mean, and in doubt a message is whole:
 *
 *   closed      he closed every thread that holds it (`by` human), not a close made for him by a reaction,
 *               a session's close that quotes him, or Walnut's
 *   pressed     he pressed Acknowledge on the result there (ThreadReply.acted `by`), and nothing on the card
 *               is open or asked: no word of his unanswered, no task it went to still running, no decision
 *   request     he pressed Acknowledge on the result of its own request, and that request is done: another
 *               request open on the card does not hold it, a running task does unless it was handed the other
 *   complete    it was open when the task completed, and the task IS complete: one that opened again goes on
 *               with every word he gave it
 *
 * A matter is the message's own request on each thread that holds it, where an agent has titled that request: the
 * thread's other titled requests are news on it no more than another thread's. A message of his no agent has titled
 * may be about any of them, so it counts for all; and with no title on the message's own request the matter is the
 * whole thread. Its key moves when he writes on it again, when it (or the thread it is) moves to another state, when a
 * thread closes or opens, and when a task that has his words takes or loses them (handed-words.ts); the words of a card do not count.
 * A message no thread holds has no matter: nothing could tell news on it, so it is never a line for having been
 * read back. "Answered" has one source (`standing`): the card's own judge (thread-status5.ts unansweredOf) does not list
 * the message, and it has an answer of its own, not holding words (waitsForAnswer). An answer to a later message, a summary
 * and the session's verdict are none (2026-12-31: an older question nobody had answered came as an answered line, by the
 * answer to the next one). With threads_request_response off that judge takes an answer to one message for all before it,
 * so nothing is known to be answered and only his own acts and a task that has his words make a line.
 *
 * Whatever else is recorded, a decision of his still out keeps whole the messages of its own request, which is the
 * request its question is stored under (thread-requests.ts standingAsk) when that question's id is the one the card
 * waits on. A card that waits with no such question (words that ask, a letter, a Board choice, a place in another
 * task, an id no question has) does not say whose it is, and every message on it stays whole. The card is read as he
 * sees it (node-view.ts): a decision its task asks stands there and is not in the stored thread.
 */
import { createHash } from 'node:crypto';
import type { Task } from '../types.js';
import type { UserAsk } from './user-asks-model.js';
import type { AskMatter, SettledAsk } from './user-words-readback.js';
import { SAME_MESSAGE_MS, sameSend } from './user-asks-threads.js';
import { handedReaderFor, type HandedOf } from './handed-words.js';
import { heldWhy, HOLDS } from '../org/thread-ended.js';
import { waitsForAnswer } from '../org/thread-answer-facts.js';
import { unansweredOf, type Status5Thread } from '../org/thread-status5.js';
import { eachMessageRead } from '../org/reads-nothing.js';
import { namedAs, requestGroups, titledIn, type RequestGroup } from '../org/request-groups.js';
import { replyUnread } from '../org/threads-model.js';
import { requestsOf, standingAsk, type RequestThread, type ThreadRequestView } from '../org/thread-requests.js';
import type { OrgThread } from '../org/thread-types.js';

/** What of the board a card's standing depends on. */
export interface SettleFacts {
  /** The node task is complete now. */
  complete: boolean;
  /** Whether a task a card went to is complete; one not on record is not known to be. */
  done: (taskId: string) => boolean;
}

/** The thread's requests as they stood before any close of it. */
const requestsBeforeClose = (t: OrgThread) => requestsOf({ ...t, closed: undefined } as unknown as RequestThread);

/**
 * What of an open card a decision of his that is still out holds: the messages of the requests it is asked under
 * (none for one asked under the node's own post), or 'card' where the record does not say which (see the header).
 */
function decisionHolds(t: OrgThread, groups: readonly RequestGroup[]): 'card' | ReadonlySet<string> {
  const held = new Set<string>();
  if (t.closed) return held;
  const requests = requestsBeforeClose(t);
  const asked = (t as unknown as RequestThread).askedIn;
  const asks = requests.flatMap((r) => { const a = standingAsk(r.replies, { ...t, closed: undefined } as unknown as RequestThread); return a ? [a] : []; });
  if (HOLDS.letter(t) || HOLDS.choice(t)) return 'card';
  if (t.state === 'needs' || (!!asked && !asked.answered) || HOLDS.ask(t)) {
    const ids = [t.askId, t.reportAsk?.id, t.askOwner?.decision].filter((id): id is string => !!id);
    if (!asks.length || (ids.length ? !ids.every((id) => asks.some((a) => a.askId === id)) : asks.length > 1)) return 'card';
  }
  for (const r of requests) {
    if (r.status !== 'needs') continue;
    for (const id of r.messageIds) for (const x of groups.find((g) => g.ids.includes(id))?.ids ?? [id]) held.add(x);
  }
  return held;
}

/** decisionHolds of each card, once, asked of one message. */
function decidesOn(groups: (t: OrgThread) => readonly RequestGroup[]): (t: OrgThread, m: HisMessage) => boolean {
  const holds = once((t) => decisionHolds(t, groups(t)));
  return (t, m) => { const h = holds(t); return h === 'card' || h.has(m.id); };
}

const asCard = (t: OrgThread) => t as unknown as Status5Thread;

/** Whether his message `m` on `t` is answered or waits, as the header says; undefined: the record cannot tell. */
function standing(t: OrgThread, m: HisMessage): 'answered' | 'waits' | undefined {
  if (waitsForAnswer(t, m) || unansweredOf(asCard(t)).includes(m.id)) return 'waits';
  return eachMessageRead() ? 'answered' : undefined;
}

/** The act on a request's last result. */
const actOn = (r: ThreadRequestView) => [...r.replies].reverse().find((x) => x.kind === 'answer')?.acted;

const pressedByHim = (r: ThreadRequestView): boolean => { const a = actOn(r); return a?.how === 'ack' && a.by === 'human'; };

/** He put it away himself: his close, or his Acknowledge of the newest result with nothing left open there. */
function putAwayByHim(t: OrgThread, facts: SettleFacts, now: number): boolean {
  if (t.closed && (t.movedTo || t.mergedInto)) return false;
  if (t.closed?.by === 'human' && !t.closed.reacted) return true;
  const requests = requestsBeforeClose(t);
  if (!requests.length || t.tasks?.some((id) => !facts.done(id))) return false;
  // Pending with his Acknowledge is where his press leaves a card; every other hold is something open on it.
  if (heldWhy({ ...t, closed: undefined }, now, new Set(['acknowledged'] as const)) !== null) return false;
  if (unansweredOf(asCard(t)).length) return false;
  // An earlier result he answered in words is behind him once he acknowledged the newest.
  return pressedByHim(requests[requests.length - 1]) && requests.every((r) => r.status === 'done' && (pressedByHim(r) || actOn(r)?.how === 'reply'));
}

/** He acknowledged the result of the request `m` is in, and that request is over, whatever else is open on the card (see the header). */
function requestOverByHim(t: OrgThread, m: HisMessage, facts: SettleFacts, now: number): boolean {
  if (t.closed && (t.movedTo || t.mergedInto)) return false;
  const r = requestsBeforeClose(t).find((x) => x.messageIds.includes(m.id));
  if (r?.status !== 'done' || !pressedByHim(r)) return false;
  const its = new Set(r.messageIds);
  // He watches or snoozed the card: every request on it. A decision was asked about first (decidesOn).
  if (heldWhy({ ...t, closed: undefined }, now, new Set(['acknowledged', 'delivery', 'word', 'letter', 'ask', 'choice'] as const)) !== null) return false;
  if (unansweredOf(asCard(t)).some((id) => its.has(id)) || t.messages.some((x) => its.has(x.id) && replyUnread(x))) return false;
  const anothers = new Set(t.messages.flatMap((x) => (its.has(x.id) ? [] : x.answer?.handedTo ?? [])));
  return (t.tasks ?? []).every((id) => facts.done(id) || anothers.has(id));
}

type HisMessage = OrgThread['messages'][number];
/** Where each message stands: the threads that hold it and its message there. Read once for both readings below. */
type Places = ReadonlyMap<string, ReadonlyArray<{ t: OrgThread; m: HisMessage }>>;

export function placesOf(asks: readonly UserAsk[], threads: readonly OrgThread[]): Places {
  const rows = threads.flatMap((t) => t.messages.map((m) => ({ t, m, at: Date.parse(m.at) })));
  return new Map(asks.filter((a) => a.state !== 'open').map((a) => {
    const at = Date.parse(a.at);
    // The cheap half of sameSend first: a lead's store holds thousands of messages.
    return [a.id, rows.filter((r) => ((a.key && r.m.key) || Math.abs(r.at - at) <= SAME_MESSAGE_MS) && sameSend(a, r.m))] as const;
  }));
}

/** `read` of a thread, once per thread. */
function once<V>(read: (t: OrgThread) => V): (t: OrgThread) => V {
  const known = new Map<OrgThread, V>();
  return (t) => { if (!known.has(t)) known.set(t, read(t)); return known.get(t)!; };
}

/** The asks that are over, by id (see the header). Never an open one. Pure. */
export function settledAsksOf(asks: readonly UserAsk[], threads: readonly OrgThread[], facts: SettleFacts, now = Date.now(), places: Places = placesOf(asks, threads)): Map<string, SettledAsk> {
  const out = new Map<string, SettledAsk>();
  const decides = decidesOn(groupsOnce());
  const away = once((t) => putAwayByHim(t, facts, now));
  for (const a of asks) {
    if (a.state === 'open') continue;
    const on = places.get(a.id) ?? [];
    if (on.some(({ t, m }) => decides(t, m))) continue;
    if (on.length > 0 && on.every(({ t, m }) => away(t) || requestOverByHim(t, m, facts, now))) out.set(a.id, { by: 'him' });
    else if (facts.complete && a.closedBy === 'complete') out.set(a.id, { by: 'complete' });
  }
  return out;
}

const groupsOnce = () => once((t) => requestGroups(t as unknown as RequestThread));
type Called = Pick<AskMatter, 'title' | 'about' | 'request'>;

/** What an agent called the request `m` is in and what done looks like there, else the thread's own; {} when neither has a title an agent wrote. */
function calledOn(t: OrgThread, m: HisMessage, groups: readonly RequestGroup[]): Called {
  const g = groups.find((x) => x.ids.includes(m.id));
  const named: Called = g ? namedAs(g, new Map(t.messages.map((x) => [x.id, x]))) : {};
  // Until an agent names a thread its title is the opening of his first message (OrgThread.titled).
  const { title, about }: Called = named.title ? named : t.titled ? { title: t.title, about: t.ask } : {};
  const line = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
  return line(title) ? { title: line(title), ...(line(about) ? { about: line(about) } : {}), request: named.title && g ? `${t.id} ${g.head}` : t.id } : {};
}

/** Where the matter of `m` on `t` stands: another line is news on it (see the header). */
function standsOn(t: OrgThread, m: HisMessage, groups: readonly RequestGroup[], requests: readonly ThreadRequestView[]): string {
  const byId = new Map(t.messages.map((x) => [x.id, x]));
  const titled = groups.filter((g) => titledIn(g, byId));
  const own = titled.find((g) => g.ids.includes(m.id));
  const others = new Set(own ? titled.flatMap((g) => (g === own ? [] : g.ids)) : []);
  const its = t.messages.filter((x) => !others.has(x.id));
  const ids = own?.ids ?? [m.id];
  return [t.id, own ? '' : t.state, t.closed?.at ?? '', its.length, its.at(-1)?.at ?? '',
    ...requests.filter((r) => r.messageIds.some((id) => ids.includes(id))).map((r) => r.status)].join(' ');
}

/** Where the matter of each closed ask that a thread holds stands, by id (see the header). `handed`: who has a message that is not answered; absent: nobody is known to. Pure. */
export function mattersOf(asks: readonly UserAsk[], threads: readonly OrgThread[], places: Places = placesOf(asks, threads), handed?: HandedOf): Map<string, AskMatter> {
  const out = new Map<string, AskMatter>();
  const groups = groupsOnce();
  const decides = decidesOn(groups);
  const requests = once(requestsBeforeClose);
  for (const a of asks) {
    const on = places.get(a.id) ?? [];
    if (!on.length) continue;
    const decided = on.some(({ t, m }) => decides(t, m));
    const stood = on.map(({ t, m }) => standing(t, m));
    const answered = !decided && stood.every((s) => s === 'answered');
    const has = !decided && !answered && stood.every((s) => !!s) ? handed?.(a) : undefined;
    const stands = on.map(({ t, m }) => standsOn(t, m, groups(t), requests(t))).sort();
    const called: Called = on.map(({ t, m }) => calledOn(t, m, groups(t))).find((c) => c.title) ?? {};
    out.set(a.id, {
      key: createHash('sha256').update(JSON.stringify([answered, has?.id ?? '', ...stands])).digest('hex').slice(0, 8),
      answered, closed: on.every(({ t }) => !!t.closed), ...(has ? { handed: has } : {}), ...called,
    });
  }
  return out;
}

/** Both readings on the task as it stands. Never throws: what cannot be read settles nothing and names no matter. */
export async function asksStandingFor(task: Pick<Task, 'id' | 'phase'>, asks: readonly UserAsk[]): Promise<{ settled: Map<string, SettledAsk>; matters: Map<string, AskMatter> }> {
  try {
    const [{ nodeThreadsView }, { taskStoreSnapshot }] = await Promise.all([import('../org/node-view.js'), import('../task-manager.js')]);
    const [view, tasks] = await Promise.all([nodeThreadsView(task.id, { carry: false, reader: 'words-readback' }), taskStoreSnapshot()]);
    const done = new Set(tasks.filter((t) => t.phase === 'COMPLETE').map((t) => t.id));
    const places = placesOf(asks, view.threads);
    return {
      // The node itself may be listed on its own card: it is what does the work there, never work it waits on.
      settled: settledAsksOf(asks, view.threads, { complete: task.phase === 'COMPLETE', done: (id) => id === task.id || done.has(id) }, Date.now(), places),
      matters: mattersOf(asks, view.threads, places, await handedReaderFor(task.id, tasks)),
    };
  } catch {
    return { settled: new Map(), matters: new Map() };
  }
}

/** Which request each of his messages in the task is of, for a read of one request; null when its threads cannot be read. Never throws. */
export async function askMattersFor(taskId: string, asks: readonly UserAsk[]): Promise<Map<string, AskMatter> | null> {
  try {
    const { nodeThreadsView } = await import('../org/node-view.js');
    return mattersOf(asks, (await nodeThreadsView(taskId, { carry: false, reader: 'words-readback' })).threads);
  } catch {
    return null;
  }
}
