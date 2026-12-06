/**
 * He acknowledged one answer on a card (experiment threads_reply_is_card, phase 2): the thread's
 * `ack_answer: "<tm id>"`. The exchange that message belongs to reads as of now (`readAt` on its
 * messages), so its entry leaves the card's body for the conversation's Earlier fold and every
 * other entry stays (thread-card-entries.ts). The one rule for it: the store (threads-store.ts
 * patchThread, threads-model.ts updateThread) and the web's drawing before the server answers
 * (web/src/components/org/useOrgThreads.ts) both call this.
 *
 * It never answers a decision: a thread waiting on him keeps its ask and options. When it takes the
 * last unread entry of an answered thread, the store does what his Acknowledge of the card does
 * instead (`last`; never while a message of his has only holding words). A message that is not on
 * the thread, has no answer yet or only bare holding words (thread-view.ts isInterim with no words
 * for him, answerForHim), or whose answer he already read is refused, with what to do. Holding words
 * with words for him are read like an answer: only their read mark, his question still waits. What he saw (`seenAt`, the answer's time on the card
 * he clicked) guards a race: an answer filed in its place since is refused as stale (`thread_changed`), never read
 * unseen (review round 2, S1). ackAnswersOn reads several at once ("Acknowledge all", one entry that
 * answers several messages): exactly the ones named, each as he saw it. Pure.
 */
import { answerForHim, cardView, earlierNoteUnread, exchangesOf, isInterim, unreadReplyOf, type CardEntry, type ViewMessage, type ViewThread } from './thread-view.js';
import { summaryAt } from './thread-reply-standing.js';

export type AnswerAck<M extends ViewMessage> =
  | { ok: true; messages: M[]; answer: { text: string; at: string }; last: boolean }
  | { ok: false; code: AckRefusal; status: 404 | 409; message: string };

export type AckRefusal = 'no_message' | 'no_answer' | 'already_read' | 'thread_changed';

/**
 * One answer he read: his message it answers (tm-...), or a node entry ("opener", "description"),
 * and its time as his card drew it. The card route requires `at` from him (review round 3, S2: an
 * ack with no time read an answer filed in its place since); a node's own ack_answer may leave it
 * out, being held to his reaction since instead (threads-model.ts updateThread).
 */
export interface AckSeen {
  id: string; at?: string;
  /**
   * His card drew the summary's carried earlier note apart, unread, when he acknowledged this (a
   * boxed card: the note is a box of its own): reading the summary leaves the note unread
   * (thread-view.ts earlierNoteUnread, `entriesRead.earlierLeft`). Clients that draw the note inside
   * the summary send none, and read it with the summary.
   */
  apart?: true;
}

/** At most this many answers in one ack_answers. */
export const ACK_ANSWERS_MAX = 50;

const NONE: ReadonlySet<string> = new Set();

/**
 * `t` with the answer to `messageId` read at `at`. `shared`: his messages whose answer one reply
 * shared with another thread (thread-view.ts sharedAnswers over the node's threads), so `last`
 * counts the entries his card draws.
 */
export function ackAnswerOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, messageId: string, at: string, shared: ReadonlySet<string> = NONE, seenAt?: string): AnswerAck<M> {
  const where = t.id ? ` in thread ${t.id}` : '';
  const x = exchangesOf(t).find((e) => e.messages.some((m) => m.id === messageId));
  if (!x) return { ok: false, code: 'no_message', status: 404, message: `No message ${messageId}${where}: acknowledge an answer by a message of his it answers (tm-...), as the thread lists it now.` };
  if (!x.answer) return { ok: false, code: 'no_answer', status: 409, message: `Message ${messageId}${where} has no answer yet: there is nothing to acknowledge on it.` };
  // Holding words with words for him (answerForHim) are read like an answer; the question still waits for its result.
  if (isInterim(x) && !answerForHim(x.answer)) return { ok: false, code: 'no_answer', status: 409, message: `Message ${messageId}${where} has only holding words so far (the node is still on it): there is nothing to acknowledge on it yet.` };
  if (seenAt !== undefined && seenAt !== x.answer.at) return { ok: false, code: 'thread_changed', status: 409, message: `The answer to ${messageId}${where} changed after he saw it (he saw the one of ${seenAt}, it is now the one of ${x.answer.at}): it stays on his card for him to read.` };
  if (x.known) return { ok: false, code: 'already_read', status: 409, message: `The answer to ${messageId}${where} is read already: it is with the earlier messages, and nothing is left to acknowledge on it.` };
  const own = new Set(x.messages.map((m) => m.id));
  // A read mark covers the words he read, never a later text: holding words are read as of their own
  // time, so a result filed after his click with an earlier time (the turn's end) is unread again.
  const markAt = isInterim(x) ? x.answer.at : at;
  const messages = legacyReadMarks(t).map((m) => (own.has(m.id) && !(m.readAt && m.readAt >= markAt) ? { ...m, readAt: markAt } : m));
  const after = cardView({ ...t, messages }, shared, { reply: true });
  // Last only with nothing left for him on it: no entry, and no message of his still on holding words.
  return { ok: true, messages, answer: { text: x.answer.text, at: x.answer.at }, last: !after.entries?.length && !after.waiting.some(isInterim) };
}

/** The answers a patch acknowledges: `ack_answer` (with `ack_answer_at`, what he saw) and `ack_answers`; none when it names none. */
export function ackSeenOf(p: { ack_answer?: string; ack_answer_at?: string; ack_answers?: ReadonlyArray<AckSeen> }): AckSeen[] | null {
  const out: AckSeen[] = [];
  if (p.ack_answer !== undefined) out.push({ id: p.ack_answer, ...(p.ack_answer_at !== undefined ? { at: p.ack_answer_at } : {}) });
  for (const s of p.ack_answers ?? []) out.push({ id: s.id, ...(s.at !== undefined ? { at: s.at } : {}) });
  return p.ack_answer !== undefined || p.ack_answers !== undefined ? out : null;
}

const MESSAGE_ID = /^tm-[a-f0-9]{6,32}$/;
/** The node's own entries on a card (thread-card-entries.ts CardEntry.kind), named in ack_answers by kind. */
const NODE_ENTRIES: ReadonlySet<string> = new Set(['opener', 'description', 'earlier']);
const ISO = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/**
 * `ack_answers` as sent, or null when it is not one: 1 to ACK_ANSWERS_MAX items, each `{ id, at }`,
 * `at` the time his card drew (an ISO time; a node entry the card drew with no time: ""). A bare id,
 * or an item with no `at`, is refused (review round 3, S2). Pure.
 */
export function parseAckAnswers(v: unknown): Array<AckSeen & { at: string }> | null {
  if (!Array.isArray(v) || !v.length || v.length > ACK_ANSWERS_MAX) return null;
  const out: Array<AckSeen & { at: string }> = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') return null;
    const { id, at, apart } = x as { id?: unknown; at?: unknown; apart?: unknown };
    if (typeof id !== 'string' || !(MESSAGE_ID.test(id) || NODE_ENTRIES.has(id)) || !(ISO(at) || (at === '' && NODE_ENTRIES.has(id)))) return null;
    out.push({ id, at: at as string, ...(apart === true ? { apart: true as const } : {}) });
  }
  return out;
}

/** An ack_answer_at as sent: the answer's ISO time as his card drew it. Pure. */
export const ackAtValid = (v: unknown): v is string => ISO(v);

export type AnswersAck<M extends ViewMessage> =
  | { ok: true; messages: M[]; answers: Array<{ text: string; at: string }>; last: boolean; owed?: boolean; skipped: Array<{ id: string; code: AckRefusal }>; entriesRead?: NodeEntriesRead }
  | Extract<AnswerAck<M>, { ok: false }>;

/** The node entries read on their own (ViewThread.entriesRead): each the time of the entry he read. */
export type NodeEntriesRead = NonNullable<ViewThread['entriesRead']>;

/**
 * The node's own entries in `seen`, each read on its own (a boxed card's box Acknowledge names one
 * alone, threads_card_boxes): read as of its own time when the card draws it now at the time he saw,
 * else refused (`thread_changed` when it was rewritten since, `already_read` when it is not on the
 * card). Pure.
 */
export function nodeEntriesOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared: ReadonlySet<string> = NONE): { read: NodeEntriesRead; refused: Array<{ id: string; code: AckRefusal; message: string }> } {
  const where = t.id ? ` in thread ${t.id}` : '';
  const entries = cardView(t, shared, { reply: true }).entries ?? [];
  const read: NodeEntriesRead = {};
  const refused: Array<{ id: string; code: AckRefusal; message: string }> = [];
  const summary = summaryAt(t);
  for (const s of seen) {
    if (!NODE_ENTRIES.has(s.id)) continue;
    // The summary's carried earlier note, read on its own as of the summary's time (earlierNoteUnread).
    if (s.id === 'earlier') {
      if (!earlierNoteUnread(t) || !summary) { refused.push({ id: s.id, code: 'already_read', message: `The earlier update${where} is not unread on his card now: nothing is left to acknowledge on it.` }); continue; }
      if (s.at !== summary) { refused.push({ id: s.id, code: 'thread_changed', message: `The earlier update${where} changed after he saw it (${s.at ? `he saw the one of ${s.at}` : 'his click named no time'}, it is now the one of ${summary}): it stays on his card for him to read.` }); continue; }
      read.earlier = summary;
      continue;
    }
    const kind = s.id as 'opener' | 'description';
    // The description an answer drawn after it replaced (an entry's `previous`): his box of it reads it.
    const e = entries.find((x) => x.kind === kind) ?? (kind === 'description' ? previousEntryOf(entries, s.at) : undefined);
    if (!e) { refused.push({ id: s.id, code: 'already_read', message: `The ${kind}${where} is not on his card now (read already, or gone): nothing is left to acknowledge on it.` }); continue; }
    if (s.at !== e.at) { refused.push({ id: s.id, code: 'thread_changed', message: `The ${kind}${where} changed after he saw it (${s.at ? `he saw the one of ${s.at}` : 'his click named no time'}, it is now the one of ${e.at}): it stays on his card for him to read.` }); continue; }
    read[kind] = e.kind === kind ? e.at : e.previous!.at;
  }
  return { read, refused };
}

/** The entry that carries the description as its `previous` (an unread summary older than that answer), as drawn at `at`. Pure. */
function previousEntryOf<M extends ViewMessage>(entries: readonly CardEntry<M>[], at: string | undefined): CardEntry<M> | undefined {
  return entries.find((e) => !!e.previous && (at === undefined || e.previous.at === at));
}

/**
 * The note left unread when his press read the summary on a card that drew the note apart (an item
 * `apart`): the summary's time, kept as `entriesRead.earlierLeft`; none when nothing says so. Pure.
 */
function noteLeft(t: ViewThread, seen: readonly AckSeen[], read: NodeEntriesRead): NodeEntriesRead {
  const at = summaryAt(t);
  if (!at || read.earlier || !seen.some((s) => s.apart) || seen.some((s) => s.id === 'earlier') || !earlierNoteUnread(t)) return {};
  return { earlierLeft: at };
}

/**
 * `t` with each answer in `seen` read at `at`, exactly those: one already read, filed anew since he
 * saw it (`thread_changed`) or gone from the thread is skipped and named (`skipped`), the rest stay read. Refused
 * only when none could be read, with the first refusal. The node's own entries he saw ("opener",
 * "description", with the time drawn): named beside answers of his (his Acknowledge of the card,
 * "Acknowledge all"), they are read by that Acknowledge only: `last` when every entry left is one of
 * them as he saw it and no message of his holds only holding words. Named alone (a boxed card's box,
 * threads_card_boxes), each is read on its own (nodeEntriesOn, `entriesRead`). Pure.
 */
export function ackAnswersOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], at: string, shared: ReadonlySet<string> = NONE): AnswersAck<M> {
  let cur = t;
  const answers: Array<{ text: string; at: string }> = [];
  const skipped: Array<{ id: string; code: AckRefusal }> = [];
  const nodeSeen = seen.filter((s) => NODE_ENTRIES.has(s.id));
  // Only node entries named: a box's own Acknowledge of one of them, read on its own.
  if (nodeSeen.length && nodeSeen.length === seen.length) return nodeEntriesAck(t, nodeSeen, shared);
  let first: Extract<AnswerAck<M>, { ok: false }> | undefined;
  for (const s of seen) {
    if (NODE_ENTRIES.has(s.id)) continue;
    const one = ackAnswerOn(cur, s.id, at, shared, s.at);
    if (!one.ok) { skipped.push({ id: s.id, code: one.code }); first ??= one; continue; }
    cur = { ...cur, messages: one.messages };
    answers.push(one.answer);
  }
  // The node's entries he named beside the answers, read as they were drawn (nodeEntriesOn), and the
  // note a card drew apart, left unread by the press that read the summary (noteLeft).
  const own = nodeSeen.length ? nodeEntriesOn(cur, nodeSeen, shared).read : {};
  const kept = { ...own, ...noteLeft(t, seen, own) };
  if (Object.keys(kept).length) cur = { ...cur, entriesRead: { ...cur.entriesRead, ...kept } };
  const after = cardView(cur, shared, { reply: true });
  const left = after.entries ?? [];
  const noteOpen = !!earlierNoteUnread(cur);
  const named = left.every((e) => nodeSeen.some((s) => s.id === e.kind && s.at === e.at));
  const readAll = !noteOpen && named;
  const held = after.waiting.some(isInterim);
  const last = !held && readAll;
  // A question of his the card still waits on with no answer at all (its `waiting`, through the
  // reply rule): answers are read from the chat after the state moved (review round 1 of 2026-12-06, M4).
  const unanswered = after.waiting.some((x) => !x.answer);
  // Nothing left on it for him and his press named only what he read already (a client that still
  // drew it): his Acknowledge of the card (2026-12-05, the user, of a card that stayed after he
  // acknowledged it three times: "it has no action left").
  if (!answers.length && t.state === 'answered' && !t.closed && nothingLeft(left, held || noteOpen, skipped, unanswered)) return { ok: true, messages: cur.messages, answers, last: true, skipped };
  if (!answers.length && !Object.keys(own).length && !(nodeSeen.length && last)) return first ?? { ok: false, code: 'no_message', status: 404, message: 'ack_answers names no answer he can read now: list his messages whose answers he read (tm-...).' };
  // The card stays with all he named read (a question of his owed, or the note drawn apart left): the
  // node entries he read beside the answers keep their read mark (read once: a summary he read never
  // comes back as unread when the card is answered again). Else the card's Acknowledge reads them as
  // before (`last`), none on its own. With no answer read, they are read on their own (nodeEntriesAck).
  const marks = { ...(!answers.length || (named && (held || noteOpen)) ? own : {}), ...noteLeft(t, seen, own) };
  const entriesRead = Object.keys(marks).length ? { entriesRead: { ...t.entriesRead, ...marks } } : {};
  return { ok: true, messages: cur.messages, answers, last, ...(readAll && held ? { owed: true } : {}), skipped, ...entriesRead };
}

/**
 * An answered card draws nothing for him to read, no question of his is on holding words or without
 * any answer yet (`unanswered`, the card's `waiting`: answers are read from the chat after the state moved, review round 1
 * of 2026-12-06, M4), and every refusal is of what he read already: his press closes it
 * (ackClosesCard). Pure.
 */
function nothingLeft(left: readonly unknown[], held: boolean, refused: ReadonlyArray<{ code: AckRefusal }>, unanswered: boolean): boolean {
  return !left.length && !held && !unanswered && refused.length > 0 && refused.every((r) => r.code === 'already_read');
}

/** ackAnswersOn of node entries alone: each read on its own; refused only when none could be read. Pure. */
function nodeEntriesAck<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared: ReadonlySet<string>): AnswersAck<M> {
  const { read, refused } = nodeEntriesOn(t, seen, shared);
  const first = refused[0];
  if (!Object.keys(read).length) {
    const now = cardView(t, shared, { reply: true });
    if (t.state === 'answered' && !t.closed && nothingLeft(now.entries ?? [], now.waiting.some(isInterim) || !!earlierNoteUnread(t), refused, now.waiting.some((x) => !x.answer))) return { ok: true, messages: t.messages, answers: [], last: true, skipped: refused.map(({ id, code }) => ({ id, code })) };
  }
  if (!Object.keys(read).length) return first ? { ok: false, code: first.code, status: 409, message: first.message } : { ok: false, code: 'no_message', status: 404, message: 'ack_answers names no entry he can read now.' };
  const entriesRead = { ...t.entriesRead, ...read, ...noteLeft(t, seen, read) };
  const after = cardView({ ...t, entriesRead }, shared, { reply: true });
  const held = after.waiting.some(isInterim);
  const readAll = !(after.entries?.length) && !earlierNoteUnread({ ...t, entriesRead });
  return { ok: true, messages: t.messages, answers: [], last: readAll && !held, ...(readAll && held ? { owed: true } : {}), skipped: refused.map(({ id, code }) => ({ id, code })), entriesRead };
}

/**
 * The acknowledge read everything left on `t`, an answered card, and nothing he saw was filed anew:
 * it closes as his Acknowledge of the card does (the store, threads-store.ts ackLastIsClose; the web
 * draws it leaving at once, thread-left.ts patchLeaves). Pure.
 */
export function ackClosesCard(t: { state?: string; closed?: unknown }, acked: AnswersAck<ViewMessage>): boolean {
  return acked.ok && acked.last && !acked.skipped.some((s) => s.code === 'thread_changed') && t.state === 'answered' && !t.closed;
}

/**
 * The acknowledge read everything left on `t`, an answered card, but a question of his there still
 * holds only holding words (`owed`): the node owes him, so the card goes back to `working` in the
 * same write (threads-store.ts ackLastIsClose; the web draws it so at once), and its group, badge
 * and reminder follow from that state. Pure.
 */
export function ackLeavesOwed(t: { state?: string; closed?: unknown }, acked: AnswersAck<ViewMessage>): boolean {
  return acked.ok && !!acked.owed && !acked.skipped.some((s) => s.code === 'thread_changed') && t.state === 'answered' && !t.closed;
}

/**
 * His Acknowledge of the whole card (`close: "acked"`) when a question of his there still holds only
 * holding words (threads_reply_is_card, review round 3, M3): the answers the card draws, as it draws
 * them (each entry's message and time), so they are read and the card stays open, the question owed.
 * Null when no question of his is held (the close goes on as before); empty when the card draws no
 * answer of his to read. Pure.
 */
export function heldCardAck<M extends ViewMessage>(t: ViewThread<M>, shared: ReadonlySet<string> = NONE): AckSeen[] | null {
  if (!t.messages.some(isInterim)) return null;
  const card = cardView(t, shared, { reply: true });
  // The holding words with words for him he has not read go with them (unreadReplyOf): read, the question still owed.
  const held = card.waiting.filter((x) => isInterim(x) && unreadReplyOf(x)).flatMap((x) => { const id = x.messages[x.messages.length - 1]?.id; return id ? [{ id, at: x.answer!.at }] : []; });
  // Every entry the card draws, the node's own and the summaries newer words replaced too (an entry's
  // `previous`, the carried earlier note): his Acknowledge of the whole card reads them with the rest.
  const entries = (card.entries ?? []).flatMap((e): AckSeen[] => [
    ...(e.ackId ? [{ id: e.ackId, at: e.at }] : e.kind !== 'exchange' ? [{ id: e.kind, at: e.at }] : []),
    ...(e.previous ? [{ id: 'description', at: e.previous.at }] : []),
  ]);
  const at = summaryAt(t);
  const note = earlierNoteUnread(t) && at ? [{ id: 'earlier', at }] : [];
  return [...entries, ...held, ...note];
}

/**
 * A known mark written before answers carried their own read time stands for them only while no
 * message has one (thread-view.ts exchangesOf `marked`): the answers it covers get their read time
 * first, so one answer read now never makes the others news again (threads-model.ts preserveReaction).
 */
function legacyReadMarks<M extends ViewMessage>(t: ViewThread<M>): M[] {
  if (!t.known || t.reactedAt || t.messages.some((m) => m.readAt)) return t.messages;
  const through = t.messages.findIndex((m) => m.id === t.known!.through);
  return t.messages.map((m, i) => (i <= through && m.answer && (!t.known!.at || m.answer.at <= t.known!.at) ? { ...m, readAt: t.known!.at ?? m.answer.at } : m));
}
