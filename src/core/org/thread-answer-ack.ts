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
 * instead (`last`; never while the card still owes him an answer, owesHim). A message that is not on
 * the thread, has no answer yet or only bare holding words (thread-view.ts isInterim with no words
 * for him, answerForHim), or whose answer he already read is refused, with what to do. Holding words
 * with words for him are read like an answer: only their read mark, his question still waits. What he saw (`seenAt`, the answer's time on the card
 * he clicked) guards a race: an answer filed in its place since is refused as stale (`thread_changed`), never read
 * unseen (review round 2, S1). ackAnswersOn reads several at once ("Acknowledge all", one entry that
 * answers several messages): exactly the ones named, each as he saw it. Pure.
 */
import { ACK_REPLIES_MAX } from './thread-requests.js';
import { joinedCardAt } from './choice-card-at.js';
import { answerForHim, cardView, exchangesOf, heldForHisAct, hisOpener, holdingAckRead, isInterim, seenFrom, summaryAt, unreadReplyOf, type CardEntry, type CardView, type ThreadExchange, type ViewMessage, type ViewThread } from './thread-view.js';
import { unansweredOf, type Status5Thread } from './thread-status5.js';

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
export interface AckSeen { id: string; at?: string }

/**
 * At most this many answers in one ack_answers, so one press reads the whole card in one write, with one Undo. It was 50, and
 * "Acknowledge all" of a card with 66 unread was refused (2026-12-26). A press builds the card once, however many it names
 * (pressReader; tests/core/org/thread-ack-many.test.ts counts): built anew for each, 200 names held the server for 2.5 s.
 */
export const ACK_ANSWERS_MAX = ACK_REPLIES_MAX;

const NONE: ReadonlySet<string> = new Set();

/**
 * The card still owes him an answer: a message of his nobody answered (thread-status5.ts unansweredOf, what the card says).
 * The ONE reading of it for every way his press closes a card (tests/core/org/ack-owes-guard.test.ts):
 * while it holds, the press reads what he named and the card stays, owed (ackLeavesOwed). Answers are
 * read from the chat after the state moved, so a card the node called answered may still owe one
 * (2026-12-06: his Acknowledge of the other box closed a card with his newest question on it).
 * `which`: only the owed questions it takes (ackOwedState: one the node itself is on). Pure.
 */
export function owesHim(t: { messages: readonly ViewMessage[] }, which: (m: ViewMessage) => boolean = () => true): boolean {
  const owed = unansweredOf(t as unknown as Status5Thread);
  return owed.length > 0 && t.messages.some((m) => owed.includes(m.id) && which(m));
}

/**
 * `t` with the answer to `messageId` read at `at`. `shared`: his messages whose answer one reply
 * shared with another thread (thread-view.ts sharedAnswers over the node's threads), so `last`
 * counts the entries his card draws.
 */
export function ackAnswerOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, messageId: string, at: string, shared: ReadonlySet<string> = NONE, seenAt?: string): AnswerAck<M> {
  const one = answerMark(t, exchangeAt(t)(messageId), messageId, at, seenAt);
  if (!one.ok) return one;
  const messages = withMarks(legacyReadMarks(t), marksOf(one));
  const read = { ...t, messages };
  // Last only with nothing left for him on it: no entry, and no answer still owed him (owesHim).
  return { ok: true, messages, answer: one.answer, last: !cardView(read, shared, { reply: true }).entries?.length && !owesHim(read) };
}

type AnswerMark<M extends ViewMessage> = { ok: true; x: ThreadExchange<M>; answer: { text: string; at: string }; markAt: string } | Extract<AnswerAck<M>, { ok: false }>;

/** What his press on the answer to `messageId`, which stands in the exchange `x` of `t`, reads (`markAt`: as of when), or why nothing: the one judge of a name, and it builds nothing. Pure. */
function answerMark<M extends ViewMessage>(t: { id?: string }, x: ThreadExchange<M> | undefined, messageId: string, at: string, seenAt?: string): AnswerMark<M> {
  const where = t.id ? ` in thread ${t.id}` : '';
  if (!x) return { ok: false, code: 'no_message', status: 404, message: `No message ${messageId}${where}: acknowledge an answer by a message of his it answers (tm-...), as the thread lists it now.` };
  if (!x.answer) return { ok: false, code: 'no_answer', status: 409, message: `Message ${messageId}${where} has no answer yet: there is nothing to acknowledge on it.` };
  // Holding words with words for him (answerForHim) are read like an answer; the question still waits for its result.
  if (isInterim(x) && !answerForHim(x.answer)) return { ok: false, code: 'no_answer', status: 409, message: `Message ${messageId}${where} has only holding words so far (the node is still on it): there is nothing to acknowledge on it yet.` };
  if (seenAt !== undefined && seenAt !== x.answer.at) return { ok: false, code: 'thread_changed', status: 409, message: `The answer to ${messageId}${where} changed after he saw it (he saw the one of ${seenAt}, it is now the one of ${x.answer.at}): it stays on his card for him to read.` };
  if (x.known) return { ok: false, code: 'already_read', status: 409, message: `The answer to ${messageId}${where} is read already: it is with the earlier messages, and nothing is left to acknowledge on it.` };
  // A read mark covers the words he read, never a later text: holding words are read as of their own
  // time (when he could first see them, seenFrom), so a result filed after his click with an earlier time (the turn's end) is unread again.
  const markAt = isInterim(x) ? seenFrom(x.answer) : at;
  return { ok: true, x, answer: { text: x.answer.text, at: x.answer.at }, markAt };
}

/** The exchange each message of `t` stands in, all worked out once. Pure. */
function exchangeAt<M extends ViewMessage>(t: ViewThread<M>): (messageId: string) => ThreadExchange<M> | undefined {
  const by = new Map<string, ThreadExchange<M>>();
  for (const x of exchangesOf(t)) for (const m of x.messages) if (!by.has(m.id)) by.set(m.id, x);
  return (id) => by.get(id);
}
const marksOf = <M extends ViewMessage>(one: Extract<AnswerMark<M>, { ok: true }>): Map<string, string> => new Map(one.x.messages.map((m) => [m.id, one.markAt]));
const withMarks = <M extends ViewMessage>(messages: M[], marks: ReadonlyMap<string, string>): M[] =>
  messages.map((m) => { const markAt = marks.get(m.id); return markAt !== undefined && !(m.readAt && m.readAt >= markAt) ? { ...m, readAt: markAt } : m; });

/**
 * What a press may read of `t`, name by name, from one reading of it: its exchanges and its card are each worked out once, by
 * the first name that asks. For every reader that judges the names of a press one at a time. Pure.
 */
export function pressReader<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, shared: ReadonlySet<string> = NONE) {
  let where: ReturnType<typeof exchangeAt<M>> | undefined;
  let entries: readonly CardEntry<M>[] | undefined;
  return {
    /** The answer to a message of his, as he saw it at `seenAt` (none: whatever it says). */
    answer: (messageId: string, seenAt?: string) => answerMark(t, (where ??= exchangeAt(t))(messageId), messageId, seenAt ?? '', seenAt),
    /** One of the node's own entries. */
    node: (s: AckSeen) => nodeEntriesOn(t, [s], shared, (entries ??= cardView(t, shared, { reply: true }).entries ?? [])),
  };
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
export const NODE_ENTRY_IDS = ['opener', 'description'] as const;
const NODE_ENTRIES: ReadonlySet<string> = new Set(NODE_ENTRY_IDS);
/** One reply by itself: its id, or its name as thread-requests.ts replyBox writes it (`#4 A2`). Judged by thread-press-replies.ts. */
const REPLY_NAMES = /^(rp-[\w-]{1,40}|\S{0,128}#\d{1,9} [A-Z]{1,4}\d{1,6})$/;
const ISO = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/**
 * `ack_answers` as sent, or null when it is not one: 1 to ACK_ANSWERS_MAX items, each `{ id, at }`,
 * `at` the time his card drew (an ISO time; a node entry the card drew with no time: ""). A bare id,
 * or an item with no `at`, is refused (review round 3, S2). Pure.
 */
export function parseAckAnswers(v: unknown): Array<Required<AckSeen>> | null {
  if (!Array.isArray(v) || !v.length || v.length > ACK_ANSWERS_MAX) return null;
  const out: Array<Required<AckSeen>> = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') return null;
    const { id, at } = x as { id?: unknown; at?: unknown };
    if (typeof id !== 'string' || !(MESSAGE_ID.test(id) || NODE_ENTRIES.has(id) || REPLY_NAMES.test(id)) || !(ISO(at) || (at === '' && NODE_ENTRIES.has(id)))) return null;
    if (!out.some((y) => y.id === id && y.at === at)) out.push({ id, at: at as string });
  }
  return out;
}

/** An ack_answer_at as sent: the answer's ISO time as his card drew it. Pure. */
export const ackAtValid = (v: unknown): v is string => ISO(v);

export type AnswersAck<M extends ViewMessage> =
  | { ok: true; messages: M[]; answers: Array<{ text: string; at: string }>; last: boolean; owed?: boolean; skipped: Array<{ id: string; code: AckRefusal }>; entriesRead?: NodeEntriesRead; none?: true }
  | Extract<AnswerAck<M>, { ok: false }>;

/** The node entries read on their own (ViewThread.entriesRead): each the time of the entry he read. */
export type NodeEntriesRead = NonNullable<ViewThread['entriesRead']>;

/**
 * The node's own entries in `seen`, each read on its own (a boxed card's box Acknowledge names one
 * alone, threads_card_boxes): read as of its own time when the card draws it now at the time he saw,
 * else refused (`thread_changed` when it was rewritten since, `already_read` when it is not on the
 * card). "description" on a card whose summary is its first post reads that post. `entries`: the card's, worked out already. Pure.
 */
export function nodeEntriesOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared: ReadonlySet<string> = NONE, entries: readonly CardEntry<M>[] = cardView(t, shared, { reply: true }).entries ?? []): { read: NodeEntriesRead; refused: Array<{ id: string; code: AckRefusal; message: string }> } {
  const where = t.id ? ` in thread ${t.id}` : '';
  const read: NodeEntriesRead = {};
  const refused: Array<{ id: string; code: AckRefusal; message: string }> = [];
  for (const s of seen) {
    if (!NODE_ENTRIES.has(s.id)) continue;
    const kind = s.id as 'opener' | 'description';
    // The description an answer drawn after it replaced (an entry's `previous`): his box of it reads it.
    const e = entries.find((x) => x.kind === kind) ?? (kind === 'description' ? previousEntryOf(entries, s.at) : undefined);
    // The summary that IS the first post (summaryHost) has no box of its own; a client of before that
    // rule drew one: its press on it, as of the summary's time, reads that post (and so the summary).
    const post = !e && kind === 'description' && s.at !== undefined && s.at === summaryAt(t) ? entries.find((x) => x.kind === 'opener' && x.described) : undefined;
    if (post) { read.opener = post.at; continue; }
    if (!e) { refused.push({ id: s.id, code: 'already_read', message: `The ${kind}${where} is not on his card now (read already, or gone): nothing is left to acknowledge on it.` }); continue; }
    // The time his box of it draws: the entry's own, or the replaced description's (its `previous`).
    const drawnAt = e.kind === kind ? e.at : e.previous!.at;
    if (s.at !== drawnAt) { refused.push({ id: s.id, code: 'thread_changed', message: `The ${kind}${where} changed after he saw it (${s.at ? `he saw the one of ${s.at}` : 'his click named no time'}, it is now the one of ${drawnAt}): it stays on his card for him to read.` }); continue; }
    read[kind] = drawnAt;
  }
  return { read, refused };
}

/** The entry that carries the description as its `previous` (an unread summary older than that answer), as drawn at `at`. Pure. */
function previousEntryOf<M extends ViewMessage>(entries: readonly CardEntry<M>[], at: string | undefined): CardEntry<M> | undefined {
  return entries.find((e) => !!e.previous && (at === undefined || e.previous.at === at));
}

/** The refusals his own press on one box is taken with, reading nothing (ackAnswersOn `own`); each a way a press is answered that the Undo guard walks (tests/web/ack-undo-box-kinds.test.ts). */
export const OWN_PRESS_TAKEN: ReadonlySet<AckRefusal> = new Set<AckRefusal>(['thread_changed', 'already_read']);

/**
 * `t` with each answer in `seen` read at `at`, exactly those: one already read, filed anew since he
 * saw it (`thread_changed`) or gone from the thread is skipped and named (`skipped`), the rest stay read. Refused
 * only when none could be read, with the first refusal. The node's own entries he saw ("opener",
 * "description", with the time drawn): named beside answers of his (his Acknowledge of the card,
 * "Acknowledge all"), they are read with it: `last` when every entry left is one of them as he saw it
 * and the card owes him no answer (owesHim; else `owed`), each keeping its read mark unless the press
 * closes the card (closesOn: the close reads them). Named alone (a boxed card's box,
 * threads_card_boxes), each is read on its own (nodeEntriesOn, `entriesRead`).
 *
 * His own press on one box (`own`: ownBoxPress) is about that box only: when what he saw there was
 * filed anew since (`thread_changed`), the press is taken and reads nothing (`none`, the entry named in
 * `skipped`), so what replaced it stays unread as its own box and the card stays (2026-12-07: three
 * presses on an update box were refused as changed, none counted and nothing told him why). The same
 * when it is read already (`already_read`): his choice filed on the card reads the answers above it, so
 * the box he still sees with its Acknowledge in the stay (ack-stay.ts stayChose) is read; his press is
 * taken, reads nothing and greys that box, never a "Not saved. Try again." no retry can clear
 * (2026-12-09: the card grew 8 px with it). Every other
 * press keeps the guard: a node's or an agent's write, the older one-answer field (`ack_answer`, an
 * older phone app), and a press that names several entries (the card's "Acknowledge all"): a stale one
 * is skipped, and with nothing left to read it is refused, so no press reads words he never saw. Pure.
 */
export function ackAnswersOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], at: string, shared: ReadonlySet<string> = NONE, own = false): AnswersAck<M> {
  const acked = answersRead(t, seen, at, shared);
  if (!own || acked.ok || !OWN_PRESS_TAKEN.has(acked.code) || seen.length !== 1) return acked;
  return { ok: true, messages: t.messages, answers: [], last: false, skipped: [{ id: seen[0]!.id, code: acked.code }], none: true };
}

/**
 * His own press on one box from a page that reads what was skipped: by him, `ack_answers` naming one
 * entry with `ack_skip_stale` (never the older `ack_answer`, nor a client that does not ask: an installed
 * older phone app keeps the refusal it says, 2026-12-08 review R2). Pure.
 */
export function ownBoxPress(by: string, p: { ack_answer?: unknown; ack_answers?: readonly unknown[]; ack_skip_stale?: boolean }): boolean {
  return by === 'human' && p.ack_skip_stale === true && p.ack_answer === undefined && p.ack_answers?.length === 1;
}

function answersRead<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], at: string, shared: ReadonlySet<string>): AnswersAck<M> {
  let cur = t;
  const answers: Array<{ text: string; at: string }> = [];
  const skipped: Array<{ id: string; code: AckRefusal }> = [];
  const nodeSeen = seen.filter((s) => NODE_ENTRIES.has(s.id));
  // Only node entries named: a box's own Acknowledge of one of them, read on its own.
  if (nodeSeen.length && nodeSeen.length === seen.length) return nodeEntriesAck(t, nodeSeen, shared);
  let first: Extract<AnswerAck<M>, { ok: false }> | undefined;
  // Each name as if read after the ones before it, from one reading of the thread: what this press read is known from then on.
  let where = exchangeAt(t);
  const marks = new Map<string, string>(), readNow = new Set<string>();
  for (const s of seen) {
    if (NODE_ENTRIES.has(s.id)) continue;
    const x = where(s.id);
    const one = answerMark(t, x && readNow.has(x.messages[0]!.id) ? { ...x, known: true } : x, s.id, at, s.at);
    if (!one.ok) { skipped.push({ id: s.id, code: one.code }); first ??= one; continue; }
    answers.push(one.answer);
    for (const [id, markAt] of marksOf(one)) marks.set(id, markAt);
    if (one.markAt >= seenFrom(one.x.answer!)) readNow.add(one.x.messages[0]!.id);
    if (answers.length > 1) continue;
    // The first mark on a thread read by an old known mark gives the others theirs (legacyReadMarks): read once more, and never again.
    const kept = legacyReadMarks(t);
    if (kept !== t.messages) { cur = { ...t, messages: withMarks(kept, marks) }; where = exchangeAt(cur); }
  }
  if (marks.size) cur = { ...cur, messages: withMarks(cur.messages, marks) };
  // The node's entries he named beside the answers, read as they were drawn (nodeEntriesOn).
  const own = nodeSeen.length ? nodeEntriesOn(cur, nodeSeen, shared).read : {};
  if (Object.keys(own).length) cur = { ...cur, entriesRead: { ...cur.entriesRead, ...own } };
  const after = cardView(cur, shared, { reply: true });
  const left = after.entries ?? [];
  const readAll = left.every((e) => nodeSeen.some((s) => s.id === e.kind && s.at === e.at));
  const owes = owesHim(cur);
  const last = !owes && readAll;
  // Nothing left on it for him and his press named only what he read already (a client that still
  // drew it): his Acknowledge of the card (2026-12-05, the user, of a card that stayed after he
  // acknowledged it three times: "it has no action left").
  if (!answers.length && t.state === 'answered' && !t.closed && nothingLeft(left, owes, skipped)) return { ok: true, messages: cur.messages, answers, last: true, skipped };
  if (!answers.length && !Object.keys(own).length && !(nodeSeen.length && last)) return first ?? { ok: false, code: 'no_message', status: 404, message: 'ack_answers names no answer he can read now: list his messages whose answers he read (tm-...).' };
  // Taken, with nothing left to read and nothing read by it (the same press again, on a card that
  // stays): it writes nothing (`none`, threads-store.ts patchThread), not even the card's time.
  if (!answers.length && !Object.keys(own).length && !closesOn(t, { last, skipped })) return { ok: true, messages: t.messages, answers, last, skipped, none: true };
  // The node entries he read beside the answers keep their read mark whenever this press does not close
  // the card (read once: a summary he read never comes back as unread when the card is answered again):
  // owed, at work, waiting, or with something else left on it. Only a press that closes the card
  // (closesOn, the same rule as ackClosesCard) leaves them to the close, which reads them (2026-12-08,
  // D1: a waiting card's "Acknowledge n replies" read its replies and dropped its update's mark, so the
  // update came back with its Acknowledge after the stay). With no answer read, they are read on their
  // own (nodeEntriesAck).
  const kept = answers.length && closesOn(t, { last, skipped }) ? {} : own;
  const entriesRead = Object.keys(kept).length ? { entriesRead: { ...t.entriesRead, ...kept } } : {};
  return { ok: true, messages: cur.messages, answers, last, ...(readAll && owes ? { owed: true } : {}), skipped, ...entriesRead };
}

/**
 * An answered card draws nothing for him to read, owes him no answer (`owes`, owesHim: review round 1
 * of 2026-12-06, M4), and every refusal is of what he read already: his press closes it
 * (ackClosesCard). Pure.
 */
function nothingLeft(left: readonly unknown[], owes: boolean, refused: ReadonlyArray<{ code: AckRefusal }>): boolean {
  return !left.length && !owes && refused.length > 0 && refused.every((r) => r.code === 'already_read');
}

/** A refused read of a node entry that is his press on his own first post, as that post stands now (its time, or none named). Pure. */
function ownPostPress(t: ViewThread, r: { id: string; code: AckRefusal }, seen: readonly AckSeen[]): boolean {
  if (r.id !== 'opener' || r.code !== 'already_read' || !t.opener || !hisOpener(t.opener)) return false;
  return seen.some((s) => s.id === 'opener' && (s.at === undefined || s.at === t.opener!.at));
}

/** ackAnswersOn of node entries alone: each read on its own; refused only when none could be read. Pure. */
function nodeEntriesAck<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared: ReadonlySet<string>): AnswersAck<M> {
  const { read, refused } = nodeEntriesOn(t, seen, shared);
  const first = refused[0];
  if (!Object.keys(read).length) {
    const now = cardView(t, shared, { reply: true });
    if (t.state === 'answered' && !t.closed && nothingLeft(now.entries ?? [], owesHim(t), refused)) return { ok: true, messages: t.messages, answers: [], last: true, skipped: refused.map(({ id, code }) => ({ id, code })) };
  }
  // His own first post is read from the start (thread-view.ts hisOpener). An app that predates that rule
  // (the phone, an older page) still draws its Acknowledge: his press there is taken as done, nothing
  // written (`none`), never refused as read already. It used to be recorded on a card at work or waiting.
  if (!Object.keys(read).length && refused.length > 0 && refused.every((r) => ownPostPress(t, r, seen))) return { ok: true, messages: t.messages, answers: [], last: false, skipped: [], none: true };
  if (!Object.keys(read).length) return first ? { ok: false, code: first.code, status: 409, message: first.message } : { ok: false, code: 'no_message', status: 404, message: 'ack_answers names no entry he can read now.' };
  const entriesRead = { ...t.entriesRead, ...read };
  const after = cardView({ ...t, entriesRead }, shared, { reply: true });
  const owes = owesHim(t);
  const readAll = !(after.entries?.length);
  return { ok: true, messages: t.messages, answers: [], last: readAll && !owes, ...(readAll && owes ? { owed: true } : {}), skipped: refused.map(({ id, code }) => ({ id, code })), entriesRead };
}

/**
 * The acknowledge read everything left on `t`, an answered card, and nothing he saw was filed anew:
 * it closes as his Acknowledge of the card does (the store, threads-store.ts ackLastIsClose; the web
 * draws it leaving at once, thread-left.ts patchLeaves). Pure.
 */
export function ackClosesCard(t: { state?: string; closed?: unknown }, acked: AnswersAck<ViewMessage>): boolean {
  return acked.ok && closesOn(t, acked);
}

/** What a read says of the card's close: whether it read all that was left (`last`, owesHim asked), and what it skipped. */
type ReadOutcome = Pick<Extract<AnswersAck<ViewMessage>, { ok: true }>, 'last' | 'skipped'>;

/** The one rule of a press closing the card: it read all that was left, nothing he saw was filed anew, and the card is answered and open. Pure. */
function closesOn(t: { state?: string; closed?: unknown }, r: ReadOutcome): boolean {
  return r.last && !r.skipped.some((s) => s.code === 'thread_changed') && t.state === 'answered' && !t.closed;
}

/** The answer fields of a patch (threads-model.ts ThreadPatch), as his press sent them. */
export interface AckFields { ack_answer?: string; ack_answer_at?: string; ack_answers?: AckSeen[] }

/** What the store decided from the card read before the write's lock (threads-store.ts ackLastIsClose): the answers named, as sent, and whether they are the card's close. */
/** `own`: his own one-box press (ownBoxPress); `skipped`: what the press named that is not read; `none`: it reads nothing. */
/** `skipped`: what the press named that was not read, and why (`he_has_it`: holding words only his own act reads, threads-model.ts heldNamedOf; `too_many`: past what one press reads). */
export interface AckPlan { seen: AckSeen[]; fields: AckFields; closes: boolean; own?: boolean; skipped?: Array<{ id: string; code: AckRefusal | 'too_many' | 'he_has_it' | 'not_reacted' }>; none?: boolean; /** The press named replies: asked again under the lock whether it leaves one unread. */ leaves?: (t: ViewThread) => boolean }

/**
 * The patch of his press as the card is under the write's lock (threads-store.ts patchThread). The
 * store reads the card before the lock to know whether the press is the card's close (that picks the
 * close's own path), and decides again here from the card as it is now: an answer or a message of
 * his that came in between changes it (review of 2026-12-06). A close that no longer holds goes back
 * to the answers named, read only; a card that still owes him an answer goes back to working
 * (`owedToWork`: threads_reply_is_card in force). `closes`: the press is still the card's close. Pure.
 */
export function ackPatchNow<P extends AckFields & { close?: string; state?: string }>(t: (ViewThread & { state?: string; closed?: unknown }) | undefined, shared: ReadonlySet<string>, rest: P, plan: AckPlan, at: string, owedToWork: boolean): { patch: P; closes: boolean } {
  if (!t || t.closed) return { patch: rest, closes: plan.closes };
  if (plan.closes && plan.leaves?.(t)) { const { close: _close, ...r } = rest; return { patch: { ...r, ...plan.fields } as P, closes: false }; }
  const acked = ackAnswersOn(t, plan.seen, at, shared, plan.own);
  // Refused now: the write reads them again (threads-model.ts updateThread) and says why.
  if (!acked.ok) return { patch: rest, closes: plan.closes };
  const closes = plan.closes && ackClosesCard(t, acked);
  let patch = rest;
  if (plan.closes && !closes) { const { close: _c, ...r } = rest; patch = { ...r, ...plan.fields } as P; }
  const owed = owedToWork && !closes && !patch.close && patch.state === undefined ? ackOwedState(t, acked, shared) : undefined;
  return { patch: owed ? { ...patch, state: owed } : patch, closes };
}

/**
 * The acknowledge read everything left on `t`, an answered card, but the card still owes him an
 * answer (`owed`, owesHim: a question of his on holding words, or with none yet): the node owes him,
 * so the card goes back to `working` in the same write (threads-store.ts ackLastIsClose; the web
 * draws it so at once), and its group, badge and reminder follow from that state. Pure.
 */
export function ackLeavesOwed(t: { state?: string; closed?: unknown }, acked: AnswersAck<ViewMessage>): boolean {
  return acked.ok && !!acked.owed && !acked.skipped.some((s) => s.code === 'thread_changed') && t.state === 'answered' && !t.closed;
}

/**
 * The state `t` takes when his press read everything left on it but the card still owes him an answer
 * (ackLeavesOwed's case, any open state): `pending` (Waiting) when every question still owed waits on
 * a hand-off (its holding words name the task it went to, `handedTo`: another task has it now),
 * `working` when an answered card owes one the node itself is on; undefined when the state stays (a
 * working card the node is on, a pending one). The same for the store and the web (thread-left.ts
 * answersReadOn). With threads_holding_ack off, as before it: working from answered only. Pure but
 * for the switch.
 */
export function ackOwedState(t: ViewThread & { state?: string; closed?: unknown }, acked: AnswersAck<ViewMessage>, shared: ReadonlySet<string> = NONE): 'working' | 'pending' | undefined {
  if (!acked.ok || !acked.owed || acked.skipped.some((s) => s.code === 'thread_changed') || t.closed) return undefined;
  // Before threads_holding_ack a hand-off's words are never read by a press: the state moves as before.
  if (!holdingAckRead()) return ackLeavesOwed(t, acked) ? 'working' : undefined;
  if (t.state !== 'answered' && t.state !== 'working') return undefined;
  const read = { ...t, messages: acked.messages };
  const handedOn = (m: ViewMessage): boolean => isInterim(m) && !!m.answer?.handedTo?.length;
  if (owesHim(read) && !owesHim(read, (m) => !handedOn(m))) return 'pending';
  return t.state === 'answered' ? 'working' : undefined;
}

/**
 * His Acknowledge of the whole card (`close: "acked"`) when the card still owes him an answer
 * (owesHim: a question of his on holding words, threads_reply_is_card, review round 3, M3; or with
 * none yet, 2026-12-06): the answers the card draws, as it draws them (each entry's message and
 * time), so they are read and the card stays open, the question owed. Null when it owes him nothing
 * (the close goes on as before); empty when the card draws no answer of his to read. Pure.
 */
export function owedCardAck<M extends ViewMessage>(t: ViewThread<M>, shared: ReadonlySet<string> = NONE): AckSeen[] | null {
  return owesHim(t) ? cardSeenOf(cardView(t, shared, { reply: true })) : null;
}

/**
 * His Acknowledge of the whole card (`close: "acked"`) as the card is under the write's lock
 * (threads-store.ts patchThread), `seen` being what the card drew when he pressed (threads-store.ts owedAckKeepsCard): a
 * card that owes him an answer now (a question of his filed between the read and the write) is not
 * closed; what he pressed on is read, and the card goes back to working while it still owes him,
 * as the press on one answer does (ackPatchNow; review of 2026-12-06). One that owes him nothing
 * closes as before. `closes`: the press is still the card's close. Pure.
 */
export function cardCloseNow<P extends AckFields & { close?: string; state?: string }>(t: (ViewThread & { state?: string; closed?: unknown }) | undefined, shared: ReadonlySet<string>, rest: P, seen: readonly AckSeen[], at: string): { patch: P; closes: boolean } {
  if (!t || t.closed || !owesHim(t)) return { patch: rest, closes: true };
  const { close: _c, ...open } = rest;
  if (!seen.length) return { patch: { ...open, ...(t.state === 'answered' && rest.state === undefined ? { state: 'working' } : {}) } as P, closes: false };
  const fields = { ack_answers: [...(rest.ack_answers ?? []), ...seen] };
  return ackPatchNow(t, shared, { ...open, ...fields } as P, { seen: fields.ack_answers, fields, closes: false }, at, true);
}

/** The answers `card` draws, as it draws them (each entry's message and time): what his Acknowledge of the whole card reads. Pure. */
export function cardSeenOf<M extends ViewMessage>(card: CardView<M>): AckSeen[] {
  // The holding words with words for him he has not read go with them (unreadReplyOf): read, the question still owed.
  const held = card.waiting.filter((x) => isInterim(x) && unreadReplyOf(x)).flatMap((x) => { const id = x.messages[x.messages.length - 1]?.id; return id ? [{ id, at: x.answer!.at }] : []; });
  // Every entry the card draws, the node's own and an older summary newer words replaced too (an
  // entry's `previous`): his Acknowledge of the whole card reads them with the rest (the carried note
  // is read with its summary).
  const entries = (card.entries ?? []).flatMap((e): AckSeen[] => [
    ...(e.ackId ? [{ id: e.ackId, at: e.at }] : e.kind !== 'exchange' ? [{ id: e.kind, at: e.at }] : []),
    ...(e.previous ? [{ id: 'description', at: e.previous.at }] : []),
  ]);
  return [...entries, ...held];
}

/**
 * A known mark written before answers carried their own read time stands for them only while no
 * message has one (thread-view.ts exchangesOf `marked`): the answers it covers get their read time
 * first, so one answer read now never makes the others news again (threads-model.ts preserveReaction).
 * Holding words with real words (heldForHisAct) are never read by a mark, his own act on their box only.
 */
function legacyReadMarks<M extends ViewMessage>(t: ViewThread<M>): M[] {
  if (!t.known || t.reactedAt || t.messages.some((m) => m.readAt)) return t.messages;
  const through = t.messages.findIndex((m) => m.id === t.known!.through);
  return t.messages.map((m, i) => (i <= through && m.answer && !heldForHisAct(m.answer) && (!t.known!.at || seenFrom(m.answer) <= t.known!.at) ? { ...m, readAt: t.known!.at ?? seenFrom(m.answer) } : m));
}

/** His Acknowledge of the whole card `t` as a mark on each answer it covered (never one a merge brought here after it): those answers are about to stand on another card, which that press never named. Pure. */
export function ackAsMarks<T extends { ackedAt?: string; messages: ViewMessage[] }>(t: T): T {
  const ack = t.ackedAt;
  if (!ack) return t;
  return { ...t, messages: t.messages.map((m) => {
    if (!m.answer || m.answer.at > ack || joinedCardAt(m) >= ack) return m;
    const read = seenFrom(m.answer) > ack ? seenFrom(m.answer) : ack;
    return m.readAt && m.readAt >= read ? m : { ...m, readAt: read };
  }) };
}
