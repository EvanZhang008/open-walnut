/**
 * Each message shows its own status; the thread's status, in the card's head, comes from them (experiment
 * threads_conversation_status; 2026-12-15, the user: "Thread has a status, the conversation each has
 * its own status", "a thread is a super set, basically each thread is one task").
 *
 * A conversation is one request of the stored model (src/core/org/thread-requests.ts): his message with
 * its replies, or the first post an agent opened the thread with. Its status is the ONE rule there
 * (requestStatus, read through requestsOf as the retired request view reads it: request-view-model.ts
 * entriesOf). A thread is the level above, like a task over its subtasks: its status is the most urgent
 * of its conversations (Needs you > WIP > Done), never anything else (a
 * linked task still working changes nothing: the conversations say where it stands).
 *
 * The thread's own word is the server's five-status when it serves one (`status5`, stage 2 of his
 * design: src/core/org/thread-status5.ts, decide > read > WIP > wait > done, its words in STATUS5_WORDS);
 * a thread served without it reads today's rule above. Each box keeps its conversation's word.
 *
 * A thread with no request data (written before the numbers, or the store switch off: every request
 * only derived) gets none here, and the card keeps today's word. Pure.
 */
import { isTold, REQUEST_STATUSES, standingAsk, type RequestStatus, type ThreadReply, type ThreadRequestView } from '../../../../src/core/org/thread-requests';
import { standsAlone } from '../../../../src/core/org/undecided';
import { drawnBeside, type AskedRow } from './kept-question';
import { withoutUnnamed } from './request-unnamed';
import { asksInBox, endedOf, type Ended, type EndedMessages } from './decision-ended';
import { decidesNow, DECISION_KEY, MESSAGE_STATUSES5, messageStatus, moreUrgent5, OPENER_KEY, statusItemsOf, STATUS5_WORDS, THREAD_STATUSES5, type MessageStatus5, type Status5, type ThreadStatus5 } from '../../../../src/core/org/thread-status5';
import { isOpenerCopy, REPLY_ID_RE } from '../../../../src/core/org/thread-message-fields';
import { hisOpener, switchesRead } from '@open-walnut/thread-view';
import type { NoticeTone } from '@/components/common/NoticeCard';
import type { OrgThread } from '@/api/org-threads';
import { GROUP_DOT, type ThreadBadge } from './thread-badge';
import { entriesOf, REQUEST_GROUP_LABEL } from './request-view-model';
import { splitEarlier } from '../../../../src/core/org/thread-reply-view';
import { readsWithOf } from './thread-card-boxes-model';
import type { CardBoxes } from '../../../../src/core/org/thread-card-boxes';

/** Words of the node without the older ones at their end. */
const ownOf = (text: string): string => splitEarlier(text).head || text.trim();

/** How a status is drawn: its word (the retired request view's group word), its tone (NoticeStatus) and the head's dot (the old card's group dot). */
export interface StatusLook { word: string; tone: NoticeTone; dot: string }

/** A card head's status: a conversation's (today's rule) or the thread's five-status the server served. */
export type HeadStatus = RequestStatus | ThreadStatus5;
/** A box's: its message's status the server served, WIP for his ask with no answer yet; a conversation's (today's rule) when none is served. */
export type BoxStatus = MessageStatus5 | 'wip' | RequestStatus;

/**
 * THE one table: every RequestStatus and every five-status placed (tests/web/conversation-status.test.ts
 * fails on one that is not). Red only where it needs him, green while the agent has it, grey otherwise,
 * as the card's dots. Both say Done the same way.
 */
export const STATUS_LOOK: Record<HeadStatus | BoxStatus, StatusLook> = {
  needs: { word: REQUEST_GROUP_LABEL.needs, tone: 'error', dot: GROUP_DOT.needs },
  fyi: { word: REQUEST_GROUP_LABEL.fyi, tone: 'error', dot: GROUP_DOT.read },
  working: { word: REQUEST_GROUP_LABEL.working, tone: 'ok', dot: GROUP_DOT.working },
  done: { word: REQUEST_GROUP_LABEL.done, tone: 'muted', dot: GROUP_DOT.finished },
  decide: { word: STATUS5_WORDS.decide, tone: 'error', dot: GROUP_DOT.needs },
  read: { word: STATUS5_WORDS.read, tone: 'error', dot: GROUP_DOT.read },
  // Grey, dot and word (the user, 2026-12-14: "working on it ... gray"): a colour says whether he has to look.
  wip: { word: STATUS5_WORDS.wip, tone: 'muted', dot: GROUP_DOT.waiting },
  wait: { word: STATUS5_WORDS.wait, tone: 'muted', dot: GROUP_DOT.waiting },
  acknowledged: { word: STATUS5_WORDS.acknowledged, tone: 'muted', dot: GROUP_DOT.finished },
};

/** Most urgent first: the order the one rule lists them in. */
export const URGENCY: readonly RequestStatus[] = REQUEST_STATUSES;

/** The most urgent of conversations' statuses (today's rule); none without any. Pure. */
export function mostUrgentOf(statuses: readonly RequestStatus[]): RequestStatus | null {
  for (const s of URGENCY) if (statuses.includes(s)) return s;
  return null;
}

/** A thread as the server serves it with threads_conversation_status on: its five-status beside it. */
export type ServedStatus5 = { status5?: Status5 & { /** How each question that no longer waits ended (decision-ended.ts); none: an older server. */ ended?: EndedMessages }; /** The most urgent of itself and everything below it, only when that is another (thread-layers-served.ts): the Tree's word, treeBadgeOf. */ treeStatus?: ThreadStatus5 };

/**
 * The thread's status: the five-status the server served (`status5`), else today's rule, the most
 * urgent of its conversations' `statuses`; none without either. Pure.
 */
export function threadStatusOf(t: ServedStatus5, statuses: readonly RequestStatus[]): HeadStatus | null {
  const served = t.status5?.thread;
  if (served && (THREAD_STATUSES5 as readonly string[]).includes(served)) return served;
  return mostUrgentOf(statuses);
}

/** A thread's conversations and its status (threadStatusOf); `of`: the thread, when the server served its five-status (its boxes read their messages' statuses from it). */
export interface ThreadConversations { requests: ThreadRequestView[]; status: HeadStatus; of?: OrgThread & { status5: Status5 } }

/**
 * `t` with what each message of his says of its own answers alone: words that answer none of his are items of their own here
 * (request-unnamed.ts), and the server counts them in the box they are kept under, which is where the phone draws them. Which
 * boxes a reply stands in is the server's rule (statusItemsOf), and what it says is as served. Kept per thread: its card, its
 * items and its count each ask, and it reads every message twice (2026-12-26: 55 ms for 150 such threads, 5 without them).
 */
function ownWords5(t: Served): Served {
  const own = withoutUnnamed(t);
  if (own === t) return t;
  const switches = switchesRead(), was = keptWords.get(t);
  if (was?.switches === switches) return was.out;
  const out = ownWordsNow(t, own);
  keptWords.set(t, { switches, out });
  return out;
}
type Served = OrgThread & { status5: Status5 };
const keptWords = new WeakMap<Served, { switches: string; out: Served }>();
function ownWordsNow(t: Served, own: OrgThread): Served {
  const { messages, unanswered, boxes } = t.status5, kept = new Set<string>(), says = new Map<string, Set<string>>();
  for (const x of statusItemsOf(t as never)) if (x.reply?.r.noAnswer) for (const b of x.boxes ?? []) kept.add(b);
  for (const x of statusItemsOf(own as never)) {
    const word = x.owed ? (t.closed ? 'acknowledged' : x.withOthers ? 'wait' : 'works') : x.reply && x.key ? messages[x.key] : undefined;
    if (word) for (const b of x.boxes ?? []) says.set(b, (says.get(b) ?? new Set()).add(x.elsewhere?.includes(b) ? 'acknowledged' : word));
  }
  // The most urgent word, as the server picks one; at work, or nobody answered it: none.
  const now = (b: string) => (unanswered?.includes(b) ? undefined : (['decide', 'read', 'works', 'wait', 'acknowledged'] as const).find((w) => says.get(b)?.has(w)));
  const mine = [...kept].flatMap((b) => { const w = now(b); return w && w !== 'works' ? [[b, w] as const] : []; });
  return { ...t, status5: { ...t.status5, boxes: { ...Object.fromEntries(Object.entries(boxes).filter(([b]) => !kept.has(b))), ...Object.fromEntries(mine) } } };
}

/**
 * The thread's conversations and its status. The served five-status is read first, whatever the thread
 * holds, a thread with no request data too (every request only derived): its head and its boxes read
 * it. Without it, null for such a thread (the card keeps today's word). Pure.
 */
export function conversationsOf(t: OrgThread & ServedStatus5): ThreadConversations | null {
  const served = threadStatusOf(t, []);
  const requests = entriesOf(t).map((e) => e.r);
  if (served) return { requests, status: served, of: ownWords5(t as OrgThread & { status5: Status5 }) };
  if (!requests.some((r) => !r.derived)) return null;
  const status = threadStatusOf(t, requests.map((r) => r.status));
  return status ? { requests, status } : null;
}

/** What names a box of a card: its key (its first message's id, `opener`, `decision`), its kind, his messages, its words, whether they ask him to read them, whether the open decision has a box or an item of its own (`question`: a box of this very card of Requests, and whether he answered it in this visit), whether it draws a key to read it with (`readKey`, threads_keys_below: a box asks to be read exactly when it has one; not given, by its `ack`), and the other messages of his its one answer is filed under (`also`, request-one-answer.ts). */
export interface BoxRef { key: string; kind?: string; messages?: ReadonlyArray<{ id: string }>; text?: string; ack?: unknown; unread?: true; waits?: boolean; live?: true; decisionApart?: true; question?: 'waits' | 'made' | 'acked'; readKey?: boolean; also?: ReadonlyArray<{ id: string; at: string }>; filed?: string; fromUpdate?: true; more?: ReadonlyArray<{ text: string; asks?: true }>; asks?: true }

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** The requests a box draws: his messages', or the first post's for the opener box. */
const requestsIn = (c: ThreadConversations, b: BoxRef): ThreadRequestView[] => {
  const ids = b.messages?.length ? b.messages.map((m) => m.id) : [b.key];
  const hits = c.requests.filter((r) => r.messageIds.some((id) => ids.includes(id)));
  return hits.length || (b.kind !== 'opener' && b.key !== 'opener') ? hits : c.requests.filter((r) => r.from !== 'person' && !r.messageIds.length).slice(0, 1);
};

/**
 * What a box of the card says of itself, for EVERY box of every card (the user, 12-16 and 12-22: every
 * message shows its own status): with the five-status served, its message's (servedBoxStatus); else its
 * conversation's by today's rule (requestBoxStatus). `until`: when a snoozed one comes back. Pure.
 */
export function boxStatusOf(c: ThreadConversations, b: BoxRef): { status: BoxStatus; until?: string; ended?: Ended } | null {
  if (c.of) {
    const s = servedBoxStatus(c.of, c, b);
    return s && { status: s.status, ...(s.until ? { until: s.until } : {}), ...(s.ended ? { ended: s.ended } : {}) };
  }
  const status = requestBoxStatus(c, b);
  return status && { status };
}

/**
 * What a message, or a Request's card, may say of `s`: never WIP (2026-12-24, the user: "every message is one you read or
 * decide; working progress is the thread's"). A Request is opened for each of his messages today, so to him it is one
 * message; one with no answer says "No reply yet". Only the thread's head says WIP, until an agent
 * opens a Request itself and gives it a state of its own. Pure.
 */
export const onMessage = <S extends { status: BoxStatus }>(s: S | null | undefined): S | null => (s && !AT_WORK.has(s.status) ? s : null);

/**
 * What a box of the card `boxes` says (boxStatusOf). `below` (threads_keys_below): it asks to be read
 * exactly when it has a key: its own Acknowledge, or the newest update's that reads this earlier one too
 * (readsWithOf). `earlier`: drawn as a read one, with no key of its own. `greyed`: his press in this visit
 * greyed that key (the stay draws the box as at his press, key and all): it asks him nothing any more, so
 * the box says what the server says of it now, as the card's head reads it (cardHeadStatus); the decision he answered
 * (`greyed` asked by DECISION_KEY) says what a decision that stands no more says. Pure.
 */
export function cardBoxStatus(c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open' | 'asRequests'>, b: CardBoxes['open'][number], at: BoxStatusAt): ReturnType<typeof boxStatusOf> {
  // One draw of a card asks each box this up to eight times (its word, its fold, its grey, its keys): worked out once for the same card.
  const kept = keptStatus.get(b);
  if (kept && kept.c === c && kept.boxes === boxes) {
    const hit = kept.said.find((x) => x.at.earlier === at.earlier && x.at.below === at.below && x.at.greyed === at.greyed && x.at.acked === at.acked);
    if (hit) return hit.out;
  }
  const out = cardBoxStatusNow(c, boxes, b, at);
  // The last few askers: a function made anew at each draw would only fill it.
  const said = [{ at, out }, ...(kept && kept.c === c && kept.boxes === boxes ? kept.said.slice(0, 3) : [])];
  keptStatus.set(b, { c, boxes, said });
  return out;
}
/** `acked`: the decision he greyed was acknowledged, nothing chosen (decision-ack.ts), so it never says "Replied". */
interface BoxStatusAt { earlier: boolean; below: boolean; greyed?: (ack: { id: string; at: string }) => boolean; acked?: boolean }
const keptStatus = new WeakMap<object, { c: ThreadConversations; boxes: object; said: Array<{ at: BoxStatusAt; out: ReturnType<typeof boxStatusOf> }> }>();

function cardBoxStatusNow(c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open' | 'asRequests'>, b: CardBoxes['open'][number], at: BoxStatusAt): ReturnType<typeof boxStatusOf> {
  // His answer greyed the decision's box, drawn as at his press: it stands no more, and says what the one list says of a decision he answered.
  if (b.kind === 'decision' && at.greyed?.({ id: DECISION_KEY, at: '' })) return { status: messageStatus({ author: 'node', kind: 'ask', acted: true }, 0), ...(at.acked ? {} : { ended: { how: 'replied' as const } }) };
  return boxStatusOf(c, refOf(c, boxes, b, at));
}

const refOf = (c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open' | 'asRequests'>, b: CardBoxes['open'][number], { earlier, below, greyed, acked }: BoxStatusAt): BoxRef => {
  const key = (!earlier && b.ack) || readsWithOf(boxes, b);
  const readKey = below && b.kind !== 'decision' ? !!key && !greyed?.(key) : undefined;
  // A decision that stands is asked by its own box, or its own item of the Time view, never with the words it was asked under.
  return { ...b, ...((boxes.decision || c.of?.status5.boxes?.[DECISION_KEY] === 'decide') && b.kind !== 'decision' && !asksInBox(b) ? { decisionApart: true, ...(boxes.decision && boxes.asRequests ? { question: greyed?.({ id: DECISION_KEY, at: '' }) ? (acked ? 'acked' as const : 'made' as const) : 'waits' as const } : {}) } : {}), ...(readKey !== undefined ? { readKey } : {}) };
};

/** A stored message of the node a box says its status by, and its words. */
export interface SnoozeItem { id: string; words: string }

/**
 * threads_keys_below: what a Snooze on boxes `run` (one message, or a Request's) acts on: the stored replies
 * that make them say what they say (servedBoxStatus). Those that ask him to read or decide are put aside; none left, those
 * put aside come back (`waits`). Each with its words as drawn, which the server holds the press to. `box`: whose line says a refusal, the one its Acknowledge names. Null with neither, or a reply written before ids. Pure.
 */
export function boxSnoozeOf(c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open'>, run: ReadonlyArray<{ b: CardBoxes['open'][number]; earlier: boolean }>): { items: SnoozeItem[]; waits: boolean; box?: string } | null {
  const said = saidBy(c, boxes, run).flatMap((s) => (s.from?.length ? [{ status: s.status, from: s.from }] : []));
  const asks = said.filter((s) => s.status === 'read' || s.status === 'decide');
  const on = asks.length ? asks : said.filter((s) => s.status === 'wait');
  const box = [...run].reverse().find((x) => !x.earlier && !x.b.live && !!x.b.ack)?.b.ack?.id;
  return on.length ? { items: [...new Map(on.flatMap((s) => s.from).map((x) => [x.id, x])).values()], waits: !asks.length, ...(box ? { box } : {}) } : null;
}

/** What each box of `run` says, by the served status of its message. */
const saidBy = (c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open'>, run: ReadonlyArray<{ b: CardBoxes['open'][number]; earlier: boolean }>) =>
  (c.of ? run.flatMap(({ b, earlier }) => servedBoxStatus(c.of!, c, refOf(c, boxes, b, { earlier, below: true })) ?? []) : []);

/**
 * Whether boxes `run` have nothing to put aside (boxSnoozeOf) only because their replies have no id yet. The node's next
 * write, his press on another card too, gives every thread of it ids, so their menu's key comes with no press of his on
 * this card: its place is kept from the start, and the row is as tall before as after. Pure.
 */
export function boxSnoozeSoon(c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open'>, run: ReadonlyArray<{ b: CardBoxes['open'][number]; earlier: boolean }>): boolean {
  return !boxSnoozeOf(c, boxes, run) && saidBy(c, boxes, run).some((s) => !!s.soon && (s.status === 'read' || s.status === 'decide' || s.status === 'wait'));
}

/**
 * `held`, a card's conversations as at his press on one of its messages, with every message he put aside or
 * brought back since as `now` says it: that is a press of its own, said at once. `held` itself with none. Pure.
 */
export function withSnoozesOf(held: ThreadConversations | null, now: ThreadConversations | null): ThreadConversations | null {
  if (!held?.of || !now?.of || held === now) return held;
  const was = held.of.status5.messages, is = now.of.status5.messages;
  const untilOf = (c: ThreadConversations) => new Map(c.requests.flatMap((r) => r.replies).map((r) => [r.id, r.snoozed]));
  const fresh = untilOf(now), before = untilOf(held);
  // Put aside again within one hold: the same word, with its new time.
  const again = (id: string) => is[id] === 'wait' && was[id] === 'wait' && fresh.get(id)?.until !== before.get(id)?.until;
  const moved = Object.keys(is).filter((id) => again(id) || (is[id] !== was[id] && (is[id] === 'wait' ? ASKS_HIM.has(was[id]!) : was[id] === 'wait' && ASKS_HIM.has(is[id]!))));
  if (!moved.length) return held;
  const requests = held.requests.map((r) => ({ ...r, replies: r.replies.map((x) => (x.id && moved.includes(x.id) ? { ...x, snoozed: fresh.get(x.id) } : x)) }));
  const { opener } = now.of;
  return { ...held, requests, of: { ...held.of, ...(opener ? { opener } : {}), status5: { ...held.of.status5, messages: { ...was, ...Object.fromEntries(moved.map((id) => [id, is[id]!])) } } } };
}

/**
 * `held`, a card's conversations as at his press on one of its messages, with every message of the node that came since as
 * `now` says it: his press holds what he had before him, never what he has not seen. `held` itself with none. Pure.
 */
export function withWhatCame(held: ThreadConversations | null, now: ThreadConversations | null): ThreadConversations | null {
  if (!held?.of || !now?.of || held === now) return held;
  // By name and time: a reply written before ids gets its id with the node's next write.
  const name = (r: ThreadReply): string => `${r.name} ${r.at}`;
  const had = new Map(held.requests.flatMap((r) => r.replies.map((x) => [name(x), x] as const)));
  const was = new Map(held.requests.flatMap((r) => r.messageIds.map((id) => [id, r] as const)));
  const fresh = now.requests.filter((r) => r.replies.some((x) => !had.has(name(x))));
  if (!fresh.length) return held;
  const replaced = new Set(fresh.flatMap((r) => r.messageIds.flatMap((id) => was.get(id) ?? [])));
  const posts = fresh.some((r) => !r.messageIds.length);
  const requests = [...held.requests.filter((r) => !replaced.has(r) && !(posts && !r.messageIds.length)), ...fresh.map((r) => ({ ...r, replies: r.replies.map((x) => had.get(name(x)) ?? x) }))];
  const { messages, boxes } = now.of.status5;
  const came = fresh.flatMap((r) => r.replies.flatMap((x) => (x.id && !had.has(name(x)) ? [x.id] : [])));
  const only = <V,>(all: Record<string, V> | undefined, ids: readonly string[]) => Object.fromEntries(ids.flatMap((id) => (all?.[id] !== undefined ? [[id, all[id]]] : [])));
  return { ...held, requests, of: { ...held.of, status5: { ...held.of.status5, messages: { ...held.of.status5.messages, ...only(messages, came) }, boxes: { ...held.of.status5.boxes, ...only(boxes, fresh.flatMap((r) => r.messageIds)) } } } };
}

/**
 * `held`, a card's conversations as at his press on one of its messages, with every question beside its decision he answered since
 * (kept-question.ts withGave) as `now` says it: that is a press of its own, and its Request asks him no more (2026-12-27: it
 * stood with his pick under a head that went on saying "Needs you"). `held` itself with none. Pure.
 */
export function withGaveSaid(held: ThreadConversations | null, now: ThreadConversations | null): ThreadConversations | null {
  if (!held?.of || !now?.of || held === now) return held;
  const was = held.of.status5, is = now.of.status5;
  const over = Object.values((now.of as AskedRow).gave ?? {}).flatMap(({ asked: { id } }) => (id && is.messages[id] && is.messages[id] !== was.messages[id] && ASKS_HIM.has(was.messages[id]!) && !ASKS_HIM.has(is.messages[id]!) ? [id] : []));
  if (!over.length) return held;
  const said = <V,>(all: Readonly<Record<string, V>> | undefined): Record<string, V> => Object.fromEntries(over.flatMap((id) => (all?.[id] !== undefined ? [[id, all[id]]] : [])));
  return { ...held, of: { ...held.of, status5: { ...was, messages: { ...was.messages, ...said(is.messages) }, ended: { ...was.ended, ...said(is.ended) } } } };
}

/** The statuses that ask something of him, the five-status' and today's rule's, a card's or a message's; and those of an answer on its way. */
const ASKS_HIM: ReadonlySet<HeadStatus | BoxStatus> = new Set<HeadStatus | BoxStatus>(['decide', 'read', 'needs', 'fyi']);
const AT_WORK: ReadonlySet<BoxStatus> = new Set<BoxStatus>(['wip', 'working']);
/** Whether a head or a message with this status needs him: the one set, for the fold of a card too (thread-fold-default.ts). Pure. */
export const needsHimBy = (status: HeadStatus | BoxStatus): boolean => ASKS_HIM.has(status);

/**
 * threads_keys_below: he is done with box `b` (acknowledged, put aside), so it is one line till he opens it. A
 * question of his still waiting for its answer (WIP) is not: he looks for the answer there (2026-12-23, the user, of
 * one that was folded: "it just collapsed, that is strange"). Pure.
 */
export function quietBox(c: ThreadConversations | null, boxes: Pick<CardBoxes, 'decision' | 'open'>, b: CardBoxes['open'][number], earlier = false): boolean {
  const s = c && !b.live ? cardBoxStatus(c, boxes, b, { earlier, below: true }) : null;
  return !!s && !ASKS_HIM.has(s.status) && !AT_WORK.has(s.status);
}

/**
 * threads_keys_below: he is through with message `b` (acknowledged, or replied to): behind Load earlier as the card is
 * drawn (2026-12-24, the user: "acknowledge itself means I do not need to look at it again"). One he snoozed comes back
 * to him, so it stays, as a line. Pure.
 */
export function doneBox(c: ThreadConversations, boxes: Pick<CardBoxes, 'decision' | 'open'>, b: CardBoxes['open'][number], earlier = false): boolean {
  return quietBox(c, boxes, b, earlier) && cardBoxStatus(c, boxes, b, { earlier, below: true })?.status !== 'wait';
}

/** Nothing in `b` waits for him: he did his part on it, or it is a question of his still at work, with no words in it he has not read. Pure. */
export function restsBox(c: ThreadConversations | null, boxes: Pick<CardBoxes, 'decision' | 'open'>, b: CardBoxes['open'][number], earlier = false): boolean {
  if (quietBox(c, boxes, b, earlier)) return true;
  const s = c && !b.live ? cardBoxStatus(c, boxes, b, { earlier, below: true }) : null;
  return !!s && AT_WORK.has(s.status) && !b.ack && !b.unread;
}

/**
 * threads_keys_below: he has done his part on message `b`, so it is grey wherever it shows (2026-12-24, the user: "grey
 * means I have already clicked it"): by its status alone, and the same ones that are one line, never WIP, whose answer is
 * still to come or still to read. Pure.
 */
export const greyBox = quietBox;

/**
 * What box `b`, drawn alone (an item of the Time view), is to him by the status the server serves, which is the word at its
 * foot: its dot, its key and that word say one thing. `asks`: his to read or decide; `works`: his words with no answer to
 * them yet, only "on it" at most; `through`: he is done with it. null: no status of its own, or none served. Pure.
 */
export function asksByStatus(c: ThreadConversations | null, b: CardBoxes['open'][number]): 'asks' | 'works' | 'through' | null {
  const s = c?.of ? cardBoxStatus(c, { decision: null, open: [b] }, b, { earlier: false, below: true }) : null;
  return !s ? null : ASKS_HIM.has(s.status) ? 'asks' : AT_WORK.has(s.status) ? 'works' : b.live ? null : 'through';
}

/**
 * The word at a card's head: what the server says of the thread (status5.thread), as its group, its badge and every list
 * say it, never worked out again from the boxes the card draws (2026-12-25: six heads said another word than their
 * group). `left`: what his press in this visit leaves on the thread (thread-pressed.ts leftOnPress), said from the press
 * on while the server still says it asks him to read. A closed thread is Done; a message in it he has not read says so
 * itself, with its key. Pure.
 */
export function cardHeadStatus(c: Pick<ThreadConversations, 'status'>, { closed, left = null }: { closed: boolean; left?: HeadStatus | null }): HeadStatus {
  if (closed) return 'done';
  return c.status === 'read' && left && left !== 'decide' ? left : c.status;
}

/** Those his own Acknowledge ends. */
const TO_READ: ReadonlySet<HeadStatus> = new Set<HeadStatus>(['read', 'fyi']);

/**
 * What a card's head says while his press holds the card as it was: `was` is what it said at the press,
 * `now` what it would say unheld (null: his press is still out, nothing says yet). Nothing new comes in under his hand: a status that asks something of him waits until
 * the hold ends, and over a decision he answered so does what else asks. But the head never goes on asking
 * for what he has done: from to read to anything that asks nothing of him, it says that (2026-12-23: every
 * message of a card Acknowledged but one snoozed, its head "Need you to read" until his Clear all).
 * `left`: what his presses leave on the card, the thread's status once they are written (thread-pressed.ts leftOnPress,
 * from the one status list). Known, the head says it from the press on, after a choice too, while the card still says
 * the decision he has just answered or the word it had at his press (the server has said nothing new of it yet):
 * "Need you to read" while another answer is unread, the node's work once nothing is his (his words on a Done card: WIP
 * at his send). What the card says now stands as soon as a message with a live key asks him to read, or it is another
 * word than at his press that asks nothing of him. A press that did not go ends the hold: the old word is back. Pure.
 */
export function heldHeadStatus(was: HeadStatus | null, now: HeadStatus | null, left: HeadStatus | null = null): HeadStatus | null {
  if (!was || !now) return was;
  if (left) return TO_READ.has(now) || (!ASKS_HIM.has(now) && now !== was) ? now : left;
  // Not known what is left, and the server asks nothing of him: its word, after an answer he typed too.
  if (!ASKS_HIM.has(now)) return now;
  // A decision he answered stays as at his press, whatever else asks.
  if (ASKS_HIM.has(was) && !TO_READ.has(was)) return was;
  // His Undo: the message asks to be read again, also on a card drawn anew since the press (List, Tree, List), whose
  // `was` is already the word after it. An answer that is news ends the hold itself (ack-stay-draw.ts settleStays).
  return TO_READ.has(now) ? now : was;
}

/**
 * What the reply `r` says of itself, `stands`: it is the question he is asked now. THE one reading of the served statuses for
 * a stored reply: by its id (the first post's copy has the post's, or none from before a write gave it that), and for one the server knows by no id (written
 * before replies had them), by the rule the server judged the thread with, for nothing but his act can be stored on it
 * (2026-12-26: an update from before ids showed its time alone, with no word and no key, while the card counted it). Pure.
 */
export function replyStatusOf(t: Pick<OrgThread, 'opener'> & { status5?: Status5 } & Parameters<typeof decidesNow>[1], r: ThreadReply, stands: boolean): MessageStatus5 {
  const post = isOpenerCopy(r) ? t.opener as { id?: string; from?: string } | undefined : undefined;
  return t.status5?.messages?.[r.id ?? post?.id ?? '']
    ?? messageStatus({ author: post && hisOpener(post as Parameters<typeof hisOpener>[0]) ? 'him' : 'node', kind: r.kind, decision: decidesNow(r, t, stands), acted: !!r.acted || (r.kind === 'ask' && !stands) }, 0);
}

/**
 * The served status of the message a box draws: the reply with its words, else the most urgent of its
 * request's. His ask with no answer yet (none, or only "on it") is WIP while its request still works. A
 * box with an Acknowledge asks him to read it, whatever its words were filed as. A reply written before
 * ids has no served key: the one rule (thread-status5.ts messageStatus) reads it. None only for words no
 * box holds and no reply says (a chat card's part not filed here: `key` empty). `from`: the stored replies that
 * say it, when each has an id (boxSnoozeOf); `soon`: one of them has none yet (boxSnoozeSoon).
 */
function servedBoxStatus(t: OrgThread & { status5: Status5 }, c: ThreadConversations, b: BoxRef): { status: BoxStatus; until?: string; from?: SnoozeItem[]; soon?: true; ended?: Ended } | null {
  const served = t.status5.messages;
  const opener = t.opener as (OrgThread['opener'] & { id?: string; snoozed?: { until: string } }) | undefined;
  const itemsOf = (xs: ReturnType<typeof read>[]): { from?: SnoozeItem[]; soon?: true } => (xs.every((x) => !!x.id && REPLY_ID_RE.test(x.id)) ? { from: xs.map((x) => ({ id: x.id!, words: (x.r.from === 'opener' ? opener?.text : undefined) ?? x.r.text })) } : { soon: true });
  const read = (r: ThreadReply, all: readonly ThreadReply[]) => {
    const post = r.from === 'opener' ? opener : undefined;
    // Two questions of one Request can both wait: one left open beside the newest stands by its own mark.
    const stands = r.kind === 'ask' && (standingAsk(all, t) === r || standsAlone(r, t));
    const id = r.id ?? post?.id;
    const status = replyStatusOf(t, r, stands);
    const until = status === 'wait' ? (r.snoozed ?? post?.snoozed)?.until : undefined;
    return { r, id, status, stands, ...(until ? { until } : {}) };
  };
  const urgent = (xs: ReturnType<typeof read>[]) => MESSAGE_STATUSES5.flatMap((s) => xs.filter((x) => x.status === s))[0];
  const said = (x: { status: MessageStatus5; until?: string }) => (x.status === 'acknowledged' && (b.readKey ?? !!b.ack) ? { status: 'read' as const } : { status: x.status, ...(x.until ? { until: x.until } : {}) });
  if (b.kind === 'decision') {
    // Its own question alone: each other one says its own word, and is put aside by itself, where it stands.
    const apart = drawnBeside(t), standing = c.requests.flatMap((r) => r.replies.map((x) => read(x, r.replies))).filter((x) => x.stands && !apart(x.r));
    const asked = urgent(standing);
    return served[DECISION_KEY] ? { status: served[DECISION_KEY] } : asked ? { ...said(asked), ...itemsOf(standing.filter((x) => x.status === asked.status)) } : { status: t.closed ? 'acknowledged' : 'decide' };
  }
  const mine = requestsIn(c, b);
  const his = !!b.messages?.length || (b.kind === 'opener' && hisOpener(opener)) || mine.some((r) => r.messageIds.length > 0);
  // A question whose answer came with the decision under it (the server marks it answered past) is answered, not at work,
  // while the decision waits and once he picked and its work goes on (2026-12-24).
  const works = !t.closed && (mine.length ? b.waits !== false && mine.some((r) => r.status === 'working' || r.status === 'needs') : b.kind === 'opener' && !c.requests.some((r) => r.replies.length > 0));
  const words = flat(b.text ?? ''), own = flat(ownOf(b.text ?? ''));
  const from = (mine.length ? mine : c.requests).flatMap((r) => r.replies.filter((x) => !mine.length || !x.noAnswer).map((x) => read(x, r.replies)));
  // A Request's box says a reply without the older words stored at its end (request-runs.ts ownPart), or with those that stand nowhere else (request-older-words.ts).
  const says = (text: string): boolean => flat(text) === words || ((!!b.filed || !!b.fromUpdate || own !== words) && flat(splitEarlier(text).head) === own);
  const drawn = words ? from.filter((x) => says(x.r.text)) : [];
  // His own words, or his ask on "on it": no word of the node here is for him. The open decision filed under
  // his ask is said once, by its own box where the card draws one.
  const answers = (b.kind === 'opener' && hisOpener(opener) ? [] : drawn.length ? drawn : mine.length ? from : []).filter((x) => !(b.decisionApart && x.stands) && (!his || !isTold(x.r)));
  // What else the box says beside its words (`more`): a key for one of them says that one's status, never that of the words over it.
  const beside = b.more?.length ? from.filter((x) => (x.status === 'read' || x.status === 'wait') && b.more!.some((m) => flat(ownOf(m.text)) === flat(ownOf(x.r.text)))) : [];
  // The question he is asked, where it has no box of its own: it is this one's (request-decided.ts withQuestionAtHome).
  const putHere = asksInBox(b) ? [...(b.asks ? [b.text ?? ''] : []), ...(b.more ?? []).flatMap((m) => (m.asks ? [m.text] : []))].map((x) => flat(ownOf(x))) : [];
  const asking = from.filter((x) => x.stands && putHere.includes(flat(ownOf(x.r.text) || (x.r.ask ?? ''))));
  // Where this card draws it in one, the Request it is the reply in waits for him all the same: nothing in it but words he has not read goes before that,
  // so it is never "Acknowledged", in no fold and not grey while the question waits (2026-12-26, the user). One that answers none of his (ThreadReply.noAnswer) is no reply of it.
  // Where each message is an item of its own (the Time view by conversation), the question is one too, and this one asks nothing.
  const waiting = b.question && his && !b.live ? standingFor(t, c, mine) : undefined;
  const met = waiting && (b.question === 'made' ? { status: 'acknowledged' as const, ended: { how: 'replied' as const } } : b.question === 'acked' ? { status: 'acknowledged' as const } : said(read(waiting.r, waiting.all)));
  const best = b.live && !asking.length ? undefined : urgent([...(b.live ? [] : answers), ...(b.readKey && !b.live ? beside : []), ...asking]);
  // The first post can be the question itself (a thread the node opened to ask him, a letter, a Board choice): its box says how it ended.
  const post = b.kind === 'opener' ? endedOf(t, opener?.id) ?? endedOf(t, OPENER_KEY) : undefined;
  if (met && !(best?.status === 'read' && b.readKey !== false) && !(b.readKey ?? (b.ack || b.unread))) return met;
  if (best && !(b.readKey === false && best.status === 'read')) {
    // One answer filed under several of his messages is one message to him.
    const filed = b.also?.length ? c.requests.filter((r) => r.messageIds.some((id) => b.also!.some((a) => a.id === id))).flatMap((r) => r.replies.map((x) => read(x, r.replies))).filter((x) => (x.r.at === best.r.at || b.also!.some((a) => a.at === x.r.at)) && says(x.r.text)) : [];
    // One that asked him and waits no more says how it ended: his answer, before one that is only history. The question can stand beside the box's own words ("You answered: ...").
    const asked = b.more?.length ? from.filter((x) => x.r.kind === 'ask' && b.more!.some((m) => flat(ownOf(m.text)) === flat(ownOf(x.r.text)))) : [];
    const ends = [...answers, ...asked].filter((x) => x.status === 'acknowledged').flatMap((x) => endedOf(t, x.id, x.r) ?? []);
    const says5 = said(best), ended = says5.status === 'acknowledged' ? ends.find((e) => e.how === 'replied') ?? ends[0] ?? post : undefined;
    return { ...says5, ...(ended ? { ended } : {}), ...(best.status !== 'acknowledged' ? itemsOf([...new Set([...answers, ...filed, ...asking])].filter((x) => x.status === best.status)) : {}) };
  }
  if (b.readKey ?? (b.ack || b.unread)) return { status: 'read' };
  if (!b.key) return null;
  // Whether he is through with his message is the server's one word (thread-status5.ts coveredIn): he acted on what was said
  // under it, or on the answer elsewhere that covers it. One covered by an answer he has not read is not over, and one whose
  // decision stands is asked by that decision's box. One he just sent has no word yet; on a finished thread the word is the
  // thread's, so one nobody has said anything to still waits there.
  const unsaid = t.status5.thread === 'done' && b.kind === 'waiting' && b.waits !== false;
  const over = his && !b.live && !unsaid && !!b.messages?.length && !from.some((x) => x.stands) && b.messages.every((m) => t.status5.boxes?.[m.id] === 'acknowledged');
  if (over) return { status: 'acknowledged' };
  // The server says nobody answered it (Status5.unanswered; a box's own word goes first: a snoozed one has both).
  const nobody = his && !t.closed && !!b.messages?.some((m) => !t.status5.boxes?.[m.id] && t.status5.unanswered?.includes(m.id));
  if (nobody) return { status: 'wip' };
  // One that says "No answer yet" is WIP too: what he just sent is never Acknowledged (2026-12-23, the user).
  if (b.live || (his && (works || (b.kind === 'waiting' && b.waits !== false && !t.closed)))) return { status: 'wip' };
  return { status: 'acknowledged', ...(post ? { ended: post } : {}) };
}

/** The question he is asked now, where it is the reply to one of the requests `mine` (stored under it, or under another naming it in `for`), with every reply beside it. Pure. */
function standingFor(t: OrgThread, c: ThreadConversations, mine: readonly ThreadRequestView[]): { r: ThreadReply; all: readonly ThreadReply[] } | undefined {
  for (const v of c.requests) {
    const r = standingAsk(v.replies, t);
    if (r && !r.noAnswer && mine.some((m) => m === v || (m.no !== undefined && m.node === v.node && !!r.for?.includes(m.no)))) return { r, all: v.replies };
  }
  return undefined;
}

/**
 * Today's rule: the status of the conversation a box draws. By his messages in it (several requests: the
 * most urgent), the opener box by the first post's request, a decision box with none of his words by the
 * request whose decision stands. The node's own news (an update, an earlier update, the note it carried)
 * is a reply stored under a request too: the request holding a reply with its words, else the newest, the
 * one the thread's summary speaks for. None only with no request at all.
 */
function requestBoxStatus(c: ThreadConversations, b: BoxRef): RequestStatus | null {
  const hits = requestsIn(c, b);
  if (hits.length) return mostUrgentOf(hits.map((r) => r.status));
  const newest = c.requests[c.requests.length - 1]?.status ?? null;
  if (b.kind === 'decision') return c.requests.some((r) => r.status === 'needs') ? 'needs' : newest;
  const words = b.text ? flat(b.text) : '';
  const held = words ? c.requests.filter((r) => r.replies.some((x) => x.from !== 'answer' && flat(x.text) === words)) : [];
  return held[held.length - 1]?.status ?? newest;
}

/** WIP or Snoozed is who works now, which moves with no write on the thread: the group the page's live tasks put the card in says which. Pure. */
const standsNow = (status: HeadStatus, group: ThreadBadge['group']): HeadStatus =>
  (status !== 'wip' && status !== 'wait' ? status : group === 'working' ? 'wip' : group === 'waiting' ? 'wait' : status);

/** The card head's badge with the thread's own status (its word and dot); the group, and all it drives, stays the list's. Pure. */
export function headBadgeOf(badge: ThreadBadge, c: { status: HeadStatus; was?: HeadStatus } | null): ThreadBadge {
  if (!c || badge.went) return badge;
  const look = STATUS_LOOK[standsNow(c.status, badge.group)];
  const was = c.was && STATUS_LOOK[standsNow(c.was, badge.group)].word;
  return { ...badge, label: look.word, dot: look.dot, ...(was && was !== look.word ? { was } : {}) };
}

/**
 * The badge of a row whose threads below are in sight (the Tree): THE one place that says the most urgent
 * of everything below it (`treeStatus`). Everywhere else a card says its own: it is grouped and counted
 * by that one, and the thread below that waits for him stands in the List itself, so a parent saying it
 * too would show one decision twice. Its own word stays while that is as urgent: a message whose snooze
 * just ended is judged on the page before the server's next answer (thread-drawn-now.ts waitsEnded).
 * The group, and all it drives, stays the list's. Pure.
 */
export function treeBadgeOf(badge: ThreadBadge, t: OrgThread & ServedStatus5): ThreadBadge {
  const own = t.status5?.thread;
  if (!t.treeStatus || !own || badge.went || moreUrgent5(own, t.treeStatus) === own) return badge;
  const look = STATUS_LOOK[t.treeStatus];
  return { ...badge, label: look.word, dot: look.dot };
}
