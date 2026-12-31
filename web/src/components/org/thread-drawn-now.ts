/**
 * A node's threads as the page draws them before the server answers (useOrgThreads.ts): his words
 * filed (heardOn), a patch of his drawn (optimistic), the server's answer to an Acknowledge it kept
 * open (keptOpen), the queue list laid over a read (withQueued), and when the next snooze ends
 * (nextSnoozeEnd) and what its messages are then (waitsEnded). Pure.
 */
import { nextWaitEnd, status5Of, type Status5Thread } from '../../../../src/core/org/thread-status5';
import type { ReplySnooze } from '../../../../src/core/org/thread-message-fields';
import type { OrgThread, OrgThreadMessage, OrgThreadPatch } from '@/api/org-threads';
import type { ServedStatus5 } from './conversation-status';
import { sharedAnswers } from '@open-walnut/thread-view';
import { answersReadOn, type AckSeen } from './thread-left';
import { boxFollowUpOn } from '../../../../src/core/org/thread-box-follow-up';
import { withRecord } from './thread-row-merge';
import { ackAnswerOn } from '../../../../src/core/org/thread-answer-ack';
import { requestToBe, typedAt } from '../../../../src/core/org/same-question';
import { hadBefore, handledBy, type HisAct } from '../../../../src/core/org/request-replied';
import { settledBy, withReplies } from '../../../../src/core/org/thread-picked';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { choiceReadsRead } from '../../../../src/core/org/reads-nothing';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';

/**
 * The box of the card his words were typed in (threads_box_input): its ack id, what its Acknowledge
 * reads (none: it draws none), and its key on the page (`key`: thread-card-boxes.tsx `data-entry`;
 * where the focus follows from, ack-stay-focus.ts boxPressOf).
 */
export interface HeardBox { re: string; /** They answer a question of its own field, which says them (KeptAnswer.tsx): no message of theirs is drawn beside it on the way. */ answers?: true; /** The replies of it his words name (box-ref.ts BoxRef). */ replies?: readonly string[]; /** The one reply his send names by its id (box-ref.ts BoxRef). */ reply?: string; /** How far the card went for him, as his send says it. */ drewTo?: string; seen: AckSeen | null; key?: string; /** Pictures went with his words, or alone. */ pictures?: true }

/** The id of his words drawn before the server files them (heardOn): never a message of the server's. */
const LOCAL_WORDS = 'local-';
export const localId = (at: string): string => `${LOCAL_WORDS}${at}`;
export const isLocalWords = (m: { id: string }): boolean => m.id.startsWith(LOCAL_WORDS);

/** How long before the page's time of his press the server's time of the message it filed may read (two clocks, a slow answer). */
const FILED_SLACK_MS = 60_000;

/**
 * The message the server filed for his words drawn at `at` before it answered (heardOn): the same
 * words, a message of the server's that he wrote (not one an agent sent for him), timed no earlier
 * than that press (FILED_SLACK_MS). Once the record holds it, the page's guess is never drawn beside
 * it: his one reply reads once, whichever of the guess, the server's answer and a read came first.
 * The same words said twice within the slack draw one until his second send is answered (the card is
 * greyed for it meanwhile); a guess drawn twice is the worse of the two. Pure.
 */
export function filedFor(messages: readonly OrgThread['messages'][number][], words: string, at: string): OrgThread['messages'][number] | undefined {
  const text = words.trim();
  const from = Date.parse(at) - FILED_SLACK_MS;
  const his = (m: OrgThread['messages'][number]) => !m.delivery?.by || m.delivery.by === 'human';
  return messages.find((m) => !isLocalWords(m) && his(m) && m.text.trim() === text && Date.parse(m.at) >= from);
}

/** The page's guess of his words (heardOn) that `messages` already hold as filed (filedFor): never drawn beside them. Pure. */
export const guessFiled = (m: OrgThread['messages'][number], messages: readonly OrgThread['messages'][number][]): boolean =>
  isLocalWords(m) && !!filedFor(messages, m.text, m.at);

type TypedIn = Pick<HeardBox, 're' | 'replies' | 'reply' | 'drewTo'>;
type On = Pick<OrgThread, 'id' | 'messages'>;
/** What his send from `box` names, as the server keeps it on his message, so its own rule reads both alike (same-question.ts typedAt, joinsAfter). */
const namedIn = (t: On, { re, replies, reply, drewTo }: TypedIn): Pick<OrgThreadMessage, 're' | 'reReplies' | 'replyTo' | 'pressedReply' | 'drewTo'> & { re: string } =>
  ({ re, ...(replies?.length ? { reReplies: [...replies] } : {}), ...(reply ? { replyTo: { thread: t.id, id: reply }, pressedReply: true } : {}), ...(drewTo ? { drewTo } : {}) });

/** The question of his he typed in the box of, whose Request his words are part of: as the server files them (thread-requests-write.ts askedIn). None for a box of the node's own words, and for words of it that answer none of his. */
export const askedOn = (t: On, box: TypedIn): { sameAs?: string } => {
  const { re } = typedAt(t.messages as Parameters<typeof typedAt>[0], { id: '', ...namedIn(t, box) });
  return t.messages.some((m) => m.id === re && !(m as { reactsTo?: unknown }).reactsTo) ? { sameAs: re! } : {};
};

/** His words typed in `box` as they are filed: in the request before them, or one of their own under the question of that box. */
const inRequest = (t: On, box: TypedIn) => {
  const named = namedIn(t, box), { joins, ...to } = requestToBe(t.messages, named);
  return { ...named, ...(joins ? {} : askedOn(t, box)), ...to };
};

/**
 * A thread he just wrote on, as the server files it: working (the node's move), its held ask
 * answered, his words on it until the next read brings the filed message. Typed in one box (`box`):
 * that box read and the node's turn only once no unread box is left, the server's own rule
 * (core/org/thread-box-follow-up.ts boxFollowUpOn; `shared`: the node's answers shared between
 * threads). `at`: his press; a row that already holds the message filed for it (filedFor: a read
 * came first, or the server's answer is laid under a mark drawn by this) gets no guess (`filed`: a card that knows
 * which message its send is asks that instead: the same words sent twice are two, foot-sent.ts). `drewTo`: how far the card went
 * for him, fixed at his press: `t` may hold more by the time this is drawn again. Pure.
 */
export function heardOn(t: OrgThread, saved?: OrgThread, words?: string, at: string = new Date().toISOString(), box?: HeardBox, shared: ReadonlySet<string> = new Set(), filed: typeof filedFor = filedFor, drewTo?: string): OrgThread {
  if (t.closed) return saved ? withRecord(t, saved) : t;
  const { heldAsk, ...own } = t;
  // The question is over, and its words with it: the summary was joined to them as it stood (held-ask-view.ts heldOn). Kept, they read as
  // one more message he has not read, so his answer greyed its box alone and never the card.
  const rest = heldAsk ? { ...own, reply: heldAsk.reply } : own;
  // His words from one box read nothing else on the card (reads-nothing.ts typedOnItsCard).
  // So does an answer to the decision the thread waits on, as the server files it (threads-model.ts fileMessage `chose`):
  // reading the whole card here would grey an older unread answer and take its thread off the top of the chat until the
  // server answers, then bring both back, so the card would jump.
  const pick = !box && t.state === 'needs' && choiceReadsRead();
  // His Acknowledge of it is an act: the question is over and nothing is the node's to answer (threads-model.ts fileMessage).
  const acks = isDecisionAck(words);
  const local = { id: localId(at), at, text: words ?? '', via: 'follow-up' as const, ...(acks ? { act: true as const } : {}), ...(box ? { readsNothing: true as const, ...inRequest(rest, box) } : pick ? { chose: true as const, notLive: true as const, readsNothing: true as const, ...(drewTo ? { drewTo } : {}), ...(t.askId ? { onQuestion: { askId: t.askId, named: true as const } } : {}) } : {}) };
  // The record the server answered with is the owner's own: what the list adds (its owner, can_answer_now) stays (thread-row-merge.ts).
  const merged = saved ? withRecord(rest, saved)
    // The fixed words of an Acknowledge are drawn nowhere, and with no number yet they made the message over the question one that waits: the head said WIP.
    : !box?.answers && !(acks && !box) && (words?.trim() || box?.pictures) && !filed(rest.messages, words ?? '', at) ? { ...rest, messages: [...rest.messages, local] } : rest;
  if (box) { const read = boxFollowUpOn(merged, box.seen, at, shared); return saved ? merged : requestRead(answeredOn(read, box, local), t, local, at); }
  const heard: OrgThread = merged.state === 'needs' || merged.state === 'answered' || merged.state === 'pending' || merged.state === 'new' ? { ...merged, state: !acks ? 'working' : merged.state === 'needs' ? 'answered' : merged.state } : merged;
  // His press on an option, or his words in the decision's own field: every message of its Request is read with it.
  return pick && !acks && !saved && local.text.trim() ? requestRead(heard, t, local, at) : heard;
}

/** `t` as his words `said` from a message's Reply read it, from his press on: the words stand in that Reply's place, the messages they reply to are read here (foot-sent.ts). */
export const repliedOn = (t: OrgThread, words: string, at: string, box: HeardBox): OrgThread =>
  requestRead(answeredOn(t, box, { at, text: words }), t, { at, text: words, via: 'follow-up', ...(isDecisionAck(words) ? { act: true } : {}), ...(box.pictures ? { images: [''] } : {}), ...inRequest(t, box) }, at);

/** `t` with the question his answer `said` was given in the field of (HeardBox.answers) over, with that pick or his words, as the server ends it. */
function answeredOn(t: OrgThread, { re, replies = [], answers }: HeardBox, said: Pick<OrgThreadMessage, 'at' | 'text'>): OrgThread {
  const host = !answers ? undefined : re === 'opener' ? t.opener : t.messages.find((m) => m.id === re);
  const asked = new Set((host as { replies?: ThreadReply[] } | undefined)?.replies?.filter((r) => r.kind === 'ask' && !r.acted && replies.includes(r.name)));
  return asked.size ? judgedAt(withReplies(t as never, (r) => (asked.has(r) ? settledBy(r, said) : r)) as unknown as OrgThread, Date.parse(said.at)) : t;
}

/** Every reply of the Request his words `said` reply to, read at `at`, as the server files them (request-replied.ts). A decision there is the server's to end. */
function requestRead(t: OrgThread, was: OrgThread, said: object, at: string): OrgThread {
  const its = handledBy(was as unknown as Parameters<typeof handledBy>[0], said as Parameters<typeof handledBy>[1]).reads;
  const ids = new Set(its.flatMap((q) => q.replies.flatMap((r) => (r.id && r.kind !== 'ask' && !r.acted && hadBefore(was as never, r, said as HisAct) ? [r.id] : []))));
  return ids.size ? judgedAt(withReplies(t as never, (r) => (r.id && ids.has(r.id) ? { ...r, acted: { at, how: 'reply' } } : r)) as unknown as OrgThread, Date.parse(at)) : t;
}

/** What a close, reopen, snooze, watch or a drag in Watching looks like before the server answers. `rows`: the node's threads (answers shared between them read as the server reads them). */
export function optimistic(t: OrgThread, patch: OrgThreadPatch, rows: readonly OrgThread[] = [t]): OrgThread {
  const at = new Date().toISOString();
  if (patch.snooze_replies) {
    // His reads out beside it (reads-in-flight.ts) are drawn over it.
    const { snooze_replies: put, ...more } = patch;
    const away = judgedAt(repliesSnoozed(t, put, at), Date.parse(at));
    return Object.keys(more).length ? optimistic(away, more, rows) : away;
  }
  if (patch.close) return { ...t, closed: { how: patch.close, at, by: 'human' }, updatedAt: at };
  // A watch moves no clock: its own group keeps it where it was (threads-model.ts watchOnly).
  if (patch.watch === false) { const { watched: _w, ...rest } = t; return rest; }
  if (patch.watch || patch.watch_at !== undefined) {
    // A new watch lands at the bottom of Watching; one already watched keeps its place unless dragged.
    const was = t.watched ?? { at, by: 'human' };
    return { ...t, watched: { ...was, at: patch.watch_at ?? was.at, by: patch.watch ? 'human' : was.by, ...(patch.watch && was.by !== 'human' && was.newsAt ? { seenAt: at } : {}) } };
  }
  if (patch.watch_seen) return t.watched ? { ...t, watched: { ...t.watched, seenAt: at } } : t;
  // Its title or description he wrote on the card (thread-words-edit.tsx): no news, as the store keeps it (onlyWordsMoved).
  if (patch.title !== undefined || patch.description !== undefined) return { ...t, ...(patch.title !== undefined ? { title: patch.title, titled: true } : {}), ...(patch.description !== undefined ? { description: patch.description } : {}) };
  // A task he attached to it or dropped (ThreadTaskChips.tsx).
  if (patch.tasks || patch.add_tasks) return { ...t, tasks: [...new Set([...(patch.tasks ?? t.tasks ?? []), ...(patch.add_tasks ?? [])])] };
  if (patch.reopen) { const { closed: _c, ...rest } = t; return { ...rest, updatedAt: at }; }
  // One answer read (threads_reply_is_card): the server's own rule (core/org/thread-answer-ack.ts), drawn now.
  if (patch.ack_answer) { const acked = ackAnswerOn(t, patch.ack_answer, at, undefined, patch.ack_answer_at); return acked.ok ? { ...t, messages: acked.messages } : t; }
  // Answers read: closed, worked on again or only read, as the server files it (thread-left.ts answersReadOn).
  if (patch.ack_answers) return answersReadOn(t, patch.ack_answers, at, sharedAnswers(rows)) ?? t;
  if (patch.snooze !== undefined) {
    const { snoozed: _s, ...rest } = t;
    if (patch.snooze) return { ...rest, snoozed: { until: patch.snooze, at, by: 'human' }, updatedAt: at };
    return { ...rest, updatedAt: at };
  }
  return t;
}

/** His short Snooze of one message in ms (api/org-threads.ts REPLY_SNOOZE): the time drawn until the server's answer gives its own. One until a time he picked says that time. */
const REPLY_SNOOZE_MS = 10 * 60_000;

/** What holds a message or its replies: his message, the first post, a reply (src/core/org/thread-message-fields.ts). */
type ItemRecord = { id?: string; snoozed?: ReplySnooze; replies?: ItemRecord[] };

/** The node's messages `items` name put aside from `at`, or taken back, on whichever record holds each (a reply, the first post). */
function repliesSnoozed(t: OrgThread, items: NonNullable<OrgThreadPatch['snooze_replies']>, at: string): OrgThread {
  const named = new Map(items.map((x) => [x.id, x.for]));
  const untilOf = (to: string): string => (/^\d+[a-z]$/.test(to) ? new Date(Date.parse(at) + REPLY_SNOOZE_MS).toISOString() : to);
  const put = (r: ItemRecord): ItemRecord => {
    const x = r.replies ? { ...r, replies: r.replies.map(put) } : r;
    if (!x.id || !named.has(x.id)) return x;
    const { snoozed: _was, ...rest } = x;
    const to = named.get(x.id);
    return to ? { ...rest, snoozed: { until: untilOf(to), at, by: 'human' } } : rest;
  };
  const { messages, opener } = t as unknown as { messages: ItemRecord[]; opener?: ItemRecord };
  return { ...t, messages: messages.map(put), ...(opener ? { opener: put(opener) } : {}) } as unknown as OrgThread;
}

/** `t` with its five-status judged again at `now` by the server's own rule (status5Of), when it was served one. */
function judgedAt(t: OrgThread & ServedStatus5, now: number): OrgThread {
  return t.status5 ? { ...t, status5: status5Of(t as unknown as Status5Thread, now) } as OrgThread : t;
}

/**
 * The rows with every message whose snooze ended by the page's clock back in its own status: the read at
 * that moment (nextSnoozeEnd) may be answered by a server whose clock is a little behind, still Snoozed.
 * `rows` itself when none ended. Pure.
 */
export function waitsEnded(rows: OrgThread[], now: number): OrgThread[] {
  let ended = false;
  const out = rows.map((t: OrgThread & ServedStatus5) => {
    const waits = Object.entries(t.status5?.messages ?? {}).filter(([, s]) => s === 'wait');
    if (!waits.length) return t;
    const next: OrgThread & ServedStatus5 = judgedAt(t, now);
    // By its messages alone: who works now is the server's to say, so a thread still waiting keeps its served word.
    if (waits.every(([id]) => next.status5!.messages[id] === 'wait')) return t;
    ended = true;
    return next;
  });
  return ended ? out : rows;
}

/** The server's answer to an Acknowledge it kept open, over the listed row: no snooze of his holds it any more (his watch does, as the server keeps it). */
export function keptOpen(t: OrgThread, saved: OrgThread): OrgThread {
  const { watched: _w, snoozed: _s, ...rest } = t;
  return withRecord(rest, saved);
}

/**
 * The soonest snooze still to end (ms), so the view reads again when it ends: a thread's (it comes
 * back), or a message's of the node (threads_conversation_status: its status, and the card head's,
 * reads Snoozed until then: thread-status5.ts nextWaitEnd), on a closed thread too.
 */
export function nextSnoozeEnd(list: readonly OrgThread[] | null, now: number): number | null {
  let soonest: number | null = null;
  const see = (end: number | null) => { if (end !== null && end > now && (soonest === null || end < soonest)) soonest = end; };
  for (const t of list ?? []) {
    see(t.snoozed && !t.closed ? Date.parse(t.snoozed.until) : null);
    see(nextWaitEnd(t as Parameters<typeof nextWaitEnd>[0], now));
  }
  return soonest;
}

/** `threads` with each one's `queued` as `heard` says (none when it names none). Pure. */
export function withQueued(threads: OrgThread[], heard: Record<string, Record<string, string[]>>): OrgThread[] {
  return threads.map((t) => {
    const q = heard[t.id];
    if (q) return { ...t, queued: q };
    if (!t.queued) return t;
    const { queued: _gone, ...rest } = t;
    return rest;
  });
}
