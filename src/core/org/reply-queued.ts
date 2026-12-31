/**
 * Which of his thread messages a node session has not read yet: the ones whose lines still wait in
 * its queue (pending, or held by its CLI and not answered: a turn's own lines leave the queue when
 * the CLI answers them, before its result). Every reader that pairs a turn's words with his messages
 * asks here, so they agree on which messages a turn took: the card line's fence, the parts filed as
 * answers and the turn's read mark (reply-card.ts sawMessage), the status question's fence
 * (sessions/status-thread-question.ts listForQuestion), the Stop check's owed line
 * (reply-card-stop.ts owedMessage) and the reply turn's own questions (thread-question.ts
 * inReplyTurn, through ReplyTurn.queued: fenceTurn), and where the words of a thread read as still
 * queued go (reply-part-answers.ts heldBackAnswers, through queueFateOf: the same placement, so the
 * fence and the fate never disagree). Guard: tests/core/org/queued-pairing-guard.test.ts.
 *
 * Per message, never per thread (2026-12-05, a replay on the fake CLI: three questions of his on one
 * thread, two typed while the first turn ran. The line still queued for the second fenced the FIRST
 * out too, so the first turn's answer was filed under nothing and the read mark did not move; the
 * next turn then had no start and its answer went under the oldest question, one question early, and
 * the last two shared the last answer).
 *
 * A line is his messages by its id first: every message whose `key` is the row's id (every send of
 * his files its message under the id its queue row then takes: hints/hint-send.ts prepareHintedSend
 * `rowId`; the phone's and the companion's sends under their own qm- id; a Retry and a moved
 * follow-up under the id they were filed under), and every reply from a card above that went under
 * the row (`delivery.queued`), on whichever thread it is (thread-reply.ts sendReplies sends his
 * replies of several cards in one row, whose threads hint names the first thread only; review
 * 2026-12-05 round 2, R2-M1: the second reply on one row read as seen while still queued). Else by
 * his words, on the thread its hint names, and only when exactly one message can be it: sent to
 * this session (or to none named), with no answer yet, whenever filed, and that one filed within
 * ROW_BEFORE_MS of the row (review 2026-12-05, M1, R2-S2 and round 3). A line placed on none leaves every message of its thread with
 * no answer unread: unsure is unseen.
 *
 * Read once per thread for one reader's pass (queuedUnread keeps its answer on the pass's own
 * `QueuedLines`, read again when a message of it was added, replaced or answered): a reader asks per message, so
 * reading afresh on every call cost lines x messages squared (R2-M2: about half a second for a
 * thread of 200 messages with 20 rows placed by words).
 */
import { ROW_BEFORE_MS, rowMatches } from './thread-answer-rows.js';
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import { inReplyTurn, QUEUED_IDS_MAX, type ReplyTurn } from './thread-question.js';
import { ALL_THREADS, heldOnHost, rowsHeldOnHosts } from './host-held-lines.js';
import { judgingHostOf } from '../sessions/judge-of.js';
import { linesToldTo } from './lines-told.js';
import type { QueuedMessage } from '../session-message-queue.js';

/**
 * A line of his still in a session's queue: the row's id, the session, his words (Walnut's hints
 * taken off), and when it was queued. `taken`: the CLI took it (the turn saw that message) and only
 * the row's removal is still to come (see queuedLines). `sentBy`: who sent the row, as the queue has it.
 * `unsure`: read as waiting, though nothing says whether its CLI took it (a row a restart put back in
 * line while its line may be in a CLI, `lineInDoubt`; a held row of a CLI that reports its queue with
 * no word of the runner's): the fence counts it as waiting, the live card's list leaves it out
 * (surelyQueued). `later`: the CLI took it after the end this was read for (queuedLines `trace`): that turn
 * never saw it, even once a later turn answered it. So is a row its host still held at that end.
 */
export interface QueuedLine { id: string; sid: string; text: string; at: string; taken?: true; sentBy?: 'person' | 'agent'; unsure?: true; later?: true; reader?: string; /** The end it was read for (queuedLines `endedAt`). */ by?: string }
/** His queued lines by the thread their `threads` hint names, oldest first; those no thread took yet under HELD_CHAT (reply-thread.ts), placed by their row id alone. */
export type QueuedLines = ReadonlyMap<string, readonly QueuedLine[]>;
/** Whether his message on `t` came after all a turn said of that card. */
export type LateRead = (t: OrgThread, m: ThreadMessage) => boolean;

/**
 * The lines of his still in `sessionId`'s queue, by thread. For a session a host runs and judges, the
 * rows that host still holds too (host-held-lines.ts): as at the turn end whose event had `trace`
 * (`opts.trace`, the turn-end write's own), else as now; ALL_THREADS when the leader cannot say.
 *
 * Whether the CLI took a row (the one rule; review 2026-12-05 round 3, H1 and L4, M2, and R3-1): a row
 * still in line (`pending`, `parked`) waits. A row its CLI holds (`processing`) whose line goes to a CLI
 * that reports its queue (`lineTracked`, on the row in the queue file) is taken only on the runner's
 * own word (providers/line-consumption.ts vouchedTakenRowIds: the CLI started it and its answer is
 * pending, or it settled it and the row's removal is on its way); anything else waits, a row marked
 * before its write is registered and every row after a restart included, as the queue card reads it
 * (sessions/queue-row-view.ts). An untracked one (the write is the last word) waits while the runner
 * says it was only written and not taken yet (awaitedRowIds), else it is taken. A host's held rows
 * always wait: a row its host took leaves that ledger. A line the CLI took after the end of
 * `opts.trace` was heard waits for that end's write, in the queue or gone from it
 * (providers/lines-taken-since.ts): the turn that ended never saw it.
 * A line whose words Walnut gave `opts.reader` (the session itself when absent) already is one it has (lines-told.ts):
 * with `opts.endedAt`, that end's own time, only what it was given by then.
 * Never throws (the leader's queue unread: nothing is known to wait there).
 */
export async function queuedLines(sessionId: string, opts: { trace?: string; reader?: string; endedAt?: string } = {}): Promise<Map<string, QueuedLine[]>> {
  const out = heldLinesOf(sessionId, opts.trace);
  try {
    const [{ getQueue }, read] = await Promise.all([import('../session-message-queue.js'), rowReaders()]);
    // The runner's word before the rows: a row it has just let go is not in the queue read after.
    const word = read.wordOf(sessionId);
    addRows(out, sessionId, await getQueue(sessionId), read, word, opts.trace);
  } catch { /* unread: nothing is known to wait */ }
  return asTold(out, opts.reader ?? sessionId, opts.endedAt);
}

/** `lines` as the session `reader` has them: one whose words Walnut gave it already (lines-told.ts) is taken, wherever its row waits. A row known as his message by its words alone is told by that message (`reader`, placeOf). */
function asTold(lines: Map<string, QueuedLine[]>, reader: string, by?: string): Map<string, QueuedLine[]> {
  if (!linesToldTo(reader).size) return lines;
  const told = linesToldTo(reader, by);
  return new Map([...lines].map(([thread, own]) => [thread, own.map((l) => { if (!told.has(l.id)) return { ...l, reader, ...(by ? { by } : {}) }; const { unsure: _u, later: _l, ...line } = l; return { ...line, taken: true as const }; })]));
}

/** What a host still holds of `sessionId`, by thread. */
function heldLinesOf(sessionId: string, trace?: string): Map<string, QueuedLine[]> {
  const host = judgingHostOf(sessionId);
  return new Map(host ? [...heldOnHost(sessionId, host, trace)].map(([thread, lines]) => [thread, [...lines]]) : []);
}

/** What reads a queue row, loaded once: its hints, and the runner's word on it. */
async function rowReaders() {
  const [{ parseHinted }, { queueKeyOf }, { awaitedRowIds, vouchedTakenRowIds }, { takenSinceEnd }] = await Promise.all([
    import('../hints/hint-format.js'), import('./reply-thread.js'), import('../../providers/line-consumption.js'), import('../../providers/lines-taken-since.js'),
  ]);
  return { parseHinted, queueKeyOf, takenSinceEnd, wordOf: (sid: string) => ({ written: awaitedRowIds(sid), vouched: vouchedTakenRowIds(sid) }) };
}

let sessionsRead = 0;
/** Tests only: how many times a session's queue rows were read. */
export const sessionsReadForTesting = (): number => sessionsRead;

/** The lines `rows` of `sessionId`'s queue are, added to `out` by thread (queuedLines). */
function addRows(out: Map<string, QueuedLine[]>, sessionId: string, rows: readonly QueuedMessage[], read: Awaited<ReturnType<typeof rowReaders>>, { written, vouched }: { written: Set<string>; vouched: Set<string> }, trace?: string): void {
  sessionsRead++;
  // Read after the queue: a line taken meanwhile is here. A host's lines are its copy's to say (heldLinesOf).
  const later = new Map((judgingHostOf(sessionId) ? [] : read.takenSinceEnd(sessionId, trace)).map((r) => [r.id, r]));
  for (const row of [...rows.filter((r) => !later.has(r.id)), ...later.values()]) {
    const parsed = read.parseHinted(row.message);
    const id = read.queueKeyOf(parsed.hints);
    if (id === undefined) continue;
    const lines = out.get(id) ?? [];
    const taken = !later.has(row.id) && row.status === 'processing' && (row.lineTracked ? vouched.has(row.id) : !written.has(row.id));
    const unsure = !taken && !later.has(row.id) && (row.status === 'processing' ? !!row.lineTracked && !written.has(row.id) : !!row.lineInDoubt);
    if (!lines.some((l) => l.id === row.id)) lines.push({ id: row.id, sid: sessionId, text: parsed.text, at: row.enqueuedAt, ...(taken ? { taken: true as const } : {}), ...(row.sentBy ? { sentBy: row.sentBy } : {}), ...(unsure ? { unsure: true as const } : {}), ...(later.has(row.id) ? { later: true as const } : {}) });
    out.set(id, lines);
  }
}

/**
 * The ids of `sessionId`'s queue rows still waiting (not taken by its CLI, or unsure: unsure is
 * unseen), by the one rule queuedLines reads (a row with no hint of his counts too), or 'all' when the leader cannot tell (a host holds rows of a session it runs and judges).
 * A message whose `key` is one of them was not read by the session yet (thread-explicit-open.ts).
 * Never throws ('all' when the queue cannot be read).
 */
export async function waitingRowIds(sessionId: string): Promise<ReadonlySet<string> | 'all'> {
  // A host's held rows as queuedLines reads them, the one reader of held lines.
  const lines = await queuedLines(sessionId);
  if (lines.has(ALL_THREADS)) return 'all';
  const held = [...lines.values()].flat().filter((l) => !l.taken).map((l) => l.id);
  try {
    const [{ getQueue }, { awaitedRowIds, vouchedTakenRowIds }] = await Promise.all([import('../session-message-queue.js'), import('../../providers/line-consumption.js')]);
    const written = awaitedRowIds(sessionId);
    const vouched = vouchedTakenRowIds(sessionId);
    const out = new Set<string>(held);
    for (const row of await getQueue(sessionId)) {
      const taken = row.status === 'processing' && (row.lineTracked ? vouched.has(row.id) : !written.has(row.id));
      if (!taken) out.add(row.id);
    }
    return out;
  } catch {
    return 'all';
  }
}

/**
 * Where a thread's lines are: the messages placed on a line still waiting, those placed only on lines
 * the CLI took, and the waiting lines placed on none of them (`lost`: any message of the thread with
 * no answer may be one of them), and of the waiting those the CLI took after the end (`later`).
 */
interface Placement { waiting: ReadonlySet<string>; taken: ReadonlySet<string>; later: ReadonlySet<string>; lost: readonly QueuedLine[] }

/** Every line of `lines` by its row id, whatever thread its hint names. */
function linesById(lines: QueuedLines): ReadonlyMap<string, QueuedLine> {
  const ids = new Map<string, QueuedLine>();
  for (const own of lines.values()) for (const l of own) if (l.id) ids.set(l.id, l);
  return ids;
}

/**
 * The one message `line` can be by its words, or null: none, or more than one of this session's
 * unanswered messages with those words, whenever filed (review 2026-12-05 round 3: a Retry
 * re-queues under a fresh id and a fresh time, so an older queued message and a newer delivered one
 * with the same words are both it; time only ever narrowed that to the wrong one). The one there is
 * is placed only when filed within ROW_BEFORE_MS of the row. A row an agent sent is never his words.
 */
function byWords(t: Pick<OrgThread, 'messages'>, line: QueuedLine, claimed: ReadonlySet<string>): ThreadMessage | null {
  let one: ThreadMessage | null = null;
  for (const m of t.messages) {
    if (claimed.has(m.id) || m.answer || !readsAs(line, m)) continue;
    if (one) return null;
    one = m;
  }
  return one && Math.abs(Date.parse(one.at) - Date.parse(line.at)) <= ROW_BEFORE_MS ? one : null;
}

/** Do the words of `line` read as his message `m` (of its session, never a letter's, never an agent's row)? */
function readsAs(line: QueuedLine, m: ThreadMessage): boolean {
  if (m.via === 'letter' || (m.sid && m.sid !== line.sid)) return false;
  return rowMatches({ role: 'user', text: line.text, timestamp: line.at, ...(line.sentBy ? { sentBy: line.sentBy } : {}) }, m);
}

let computed = 0;

/** Which messages of `t` the lines are: by id (any line's), then its own lines by words. */
function placeOf(t: Pick<OrgThread, 'messages'>, own: readonly QueuedLine[] | undefined, ids: ReadonlyMap<string, QueuedLine>): Placement {
  computed++;
  const waiting = new Set<string>();
  const taken = new Set<string>();
  const later = new Set<string>();
  const claimed = new Set<string>();
  const placed = new Set<string>();
  const put = (m: ThreadMessage, line: QueuedLine): void => {
    claimed.add(m.id);
    placed.add(line.id);
    if (linesToldTo(line.reader, line.by).has(m.id)) { taken.add(m.id); return; }
    if (line.taken) taken.add(m.id);
    else waiting.add(m.id);
    if (line.later) later.add(m.id);
  };
  for (const m of t.messages) {
    const id = m.key && ids.has(m.key) ? m.key : m.delivery?.queued && ids.has(m.delivery.queued) ? m.delivery.queued : undefined;
    if (id) put(m, ids.get(id)!);
  }
  const lost: QueuedLine[] = [];
  for (const line of own ?? []) {
    if (placed.has(line.id)) continue;
    const m = byWords(t, line, claimed);
    if (m) put(m, line);
    // A taken line placed on none says nothing: the turn saw it, whichever message it is.
    else if (!line.taken) lost.push(line);
  }
  for (const id of waiting) taken.delete(id);
  return { waiting, taken, later, lost };
}

/** What the thread was when its answer was read: it is read again once it grew or a message got an answer. */
const answerCount = (t: Pick<OrgThread, 'messages'>): number => t.messages.reduce((n, m) => n + (m.answer ? 1 : 0), 0);
/** The thread is as it was when its answer was kept: the same messages, in place, with as many answers. */
const sameAs = (t: Pick<OrgThread, 'messages'>, kept: { items: readonly ThreadMessage[]; answers: number }): boolean =>
  kept.items.length === t.messages.length && kept.items.every((m, i) => m === t.messages[i]) && kept.answers === answerCount(t);

/** One pass's answers, kept on its own lines (a map queuedLines made for that pass), by thread. */
const passes = new WeakMap<QueuedLines, { ids: ReadonlyMap<string, QueuedLine>; threads: WeakMap<readonly ThreadMessage[], { items: readonly ThreadMessage[]; answers: number; place: Placement }> }>();

function placementIn(t: Pick<OrgThread, 'id' | 'messages'>, queued: QueuedLines): Placement {
  let pass = passes.get(queued);
  if (!pass) { pass = { ids: linesById(queued), threads: new WeakMap() }; passes.set(queued, pass); }
  const kept = pass.threads.get(t.messages);
  if (kept && sameAs(t, kept)) return kept.place;
  // Its own lines, and those that fence every thread (ALL_THREADS: the leader cannot say what a host holds).
  const all = queued.get(ALL_THREADS);
  const own = all ? [...(queued.get(t.id) ?? []), ...all] : queued.get(t.id);
  const place = placeOf(t, own, pass.ids);
  pass.threads.set(t.messages, { items: [...t.messages], answers: answerCount(t), place });
  return place;
}

/** Is `m` one of the waiting lines no message could be placed on: one that reads as it, or any when it was only taken. */
function lostMayBe(place: Placement, m: ThreadMessage): boolean {
  if (!place.lost.length) return false;
  if (!place.taken.has(m.id)) return true;
  // Placed on a line the CLI took: a lost line is it only when its words read as it too.
  return place.lost.some((l) => readsAs(l, m));
}

/**
 * Is `m`, a message of `t`, one the session has not read: one of its queued lines still waiting
 * (`queued`, from queuedLines), or one a waiting line of its thread placed on no message may be (any
 * message with no answer, unless the CLI took its own line and that line's words are not it).
 * Pure but for the pass's own answer per thread (above).
 */
export function queuedUnread(t: Pick<OrgThread, 'id' | 'messages'>, queued: QueuedLines, m: ThreadMessage): boolean {
  if (!queued.size) return false;
  const place = placementIn(t, queued);
  // A message with an answer was read, whichever line names it (a card-reply row answered meanwhile), but never by a turn that ended before its CLI took it.
  return place.later.has(m.id) || (!m.answer && (place.waiting.has(m.id) || lostMayBe(place, m)));
}

/**
 * Only the lines certainly waiting: a line read as waiting with nothing to say whether its CLI took
 * it (`unsure`), and the fence over every thread a host cannot say (ALL_THREADS), left out. For a
 * reader whose guess costs the person more than knowing nothing (turn-queued.ts: the live card,
 * which then keeps its older rule); the fence of stored answers counts them as waiting. Pure.
 */
export function surelyQueued(queued: QueuedLines): QueuedLines {
  const out = new Map<string, QueuedLine[]>();
  for (const [thread, lines] of queued) {
    if (thread === ALL_THREADS) continue;
    const sure = lines.filter((l) => !l.unsure);
    if (sure.length) out.set(thread, sure);
  }
  return out;
}

/**
 * Does `m`, a message of `t` with no answer, wait on a line of `sure` (surelyQueued) placed on it,
 * by its id or its words? Never a guess for a line placed on none. Pure but for the pass's own answer.
 */
export function surelyWaiting(t: Pick<OrgThread, 'id' | 'messages'>, sure: QueuedLines, m: ThreadMessage): boolean {
  if (!sure.size) return false;
  const place = placementIn(t, sure);
  return place.later.has(m.id) || (!m.answer && place.waiting.has(m.id));
}

/** Whether nothing says which of his lines on `thread` the CLI took: it is fenced whole (host-held-lines.ts), or a line of it is `unsure`. Pure. */
export const queueUnsure = (queued: QueuedLines, thread: string): boolean => queued.has(ALL_THREADS) || !!queued.get(thread)?.some((l) => !l.id || l.unsure);

/** What a turn's end had not read, for the answers it files (thread-requests-also.ts asTurnRead): his lines certainly waiting, and the threads where nothing says. */
export function notRead(queued: QueuedLines, late?: (t: OrgThread, m: ThreadMessage) => boolean): { unread: (t: OrgThread, m: ThreadMessage) => boolean; unsure: (t: OrgThread) => boolean } {
  const sure = surelyQueued(queued);
  return { unread: (t, m) => surelyWaiting(t, sure, m) || (!m.answer && !!late?.(t, m)), unsure: (t) => queueUnsure(queued, t.id) };
}

/**
 * The lines of his that wait on `threads`: those in the queue of each session a message there with no answer went to, and of
 * the `writer` whose turn answers there, when one is known (`own`: its queue as the turn's end saw it).
 */
export async function queuedOnCards(threads: ReadonlyArray<Pick<OrgThread, 'messages'>>, writer?: string, how: { own?: QueuedLines | undefined } = {}): Promise<QueuedLines> {
  const out = new Map<string, QueuedLine[]>();
  if (writer) addLines(out, how.own ?? await queuedLines(writer));
  for (const sid of new Set(threads.flatMap((t) => t.messages.flatMap((m) => (m.sid && !m.answer ? [m.sid] : []))))) if (sid !== writer) addLines(out, await queuedLines(sid, writer ? { reader: writer } : {}));
  return out;
}

const addLines = (out: Map<string, QueuedLine[]>, lines: QueuedLines): void => { for (const [thread, more] of lines) out.set(thread, [...(out.get(thread) ?? []), ...more]); };

/**
 * What a write asks (threads-store.ts mutateThreads): which messages of the threads it writes the session that writes (`writer`)
 * surely has not seen, by id: each waits in a queue, handed to no session, and Walnut gave it no words of it (lines-told.ts). A
 * line nobody can say that of counts as seen, and so does every line where the writer is not known. Everything is loaded here, before the threads are read, and only the sessions whose lines can
 * be on them are looked at then: a write never costs one look per session with a row (review-core, 2026-12-28: 80 ms at 300).
 */
export async function waitingForWrite(writer?: string, how: { own?: QueuedLines | undefined; /** His messages that came after all the turn said of their card (turn-arrivals.ts afterTheLines). */ late?: LateRead | undefined } = {}): Promise<(threads: readonly OrgThread[]) => ReadonlySet<string>> {
  if (!writer) return () => new Set();
  const own = how.own ?? await queuedLines(writer);
  let look: ((sid: string, out: Map<string, QueuedLine[]>) => void) | undefined;
  let queues: Readonly<Record<string, readonly QueuedMessage[]>> = {};
  try {
    const [{ queuesNow }, read] = await Promise.all([import('../session-message-queue.js'), rowReaders()]);
    queues = await queuesNow();
    look = (sid, out) => addRows(out, sid, queues[sid] ?? [], read, read.wordOf(sid));
  } catch { /* unread: nothing is known to wait there */ }
  return (threads) => {
    const out = new Map<string, QueuedLine[]>();
    addLines(out, own);
    for (const sid of sessionsOn(threads, queues)) {
      if (sid === writer) continue;
      const lines = heldLinesOf(sid);
      look?.(sid, lines);
      addLines(out, asTold(lines, writer));
    }
    const waiting = linesWaitingOn(threads, out), late = how.late ? threads.flatMap((t) => t.messages.filter((m) => how.late!(t, m)).map((m) => m.id)) : [];
    return late.length ? new Set([...waiting, ...late]) : waiting;
  };
}

/** The sessions with a row (in line, or held on a host) that can be a message of `threads` with no answer: the one it went to, the one that holds its row, and for a message that names no session any whose row names its thread. Pure. */
function sessionsOn(threads: readonly OrgThread[], queues: Readonly<Record<string, readonly QueuedMessage[]>>): string[] {
  const rows: Array<[string, readonly Pick<QueuedMessage, 'id' | 'message'>[]]> = [...Object.entries(queues), ...rowsHeldOnHosts()];
  if (!rows.some(([, own]) => own.length)) return [];
  const sids = new Set<string>(), keys = new Set<string>(), noSid = new Set<string>();
  for (const t of threads) for (const m of t.messages) {
    if (m.answer) continue;
    if (m.sid) sids.add(m.sid); else noSid.add(t.id);
    if (m.key) keys.add(m.key);
    if (m.delivery?.queued) keys.add(m.delivery.queued);
  }
  return [...new Set(rows.filter(([sid, own]) => own.length && (sids.has(sid) || own.some((r) => keys.has(r.id) || [...noSid].some((id) => r.message.includes(id))))).map(([sid]) => sid))];
}

/** The messages of `threads` certainly waiting on a line of `queued`, by id: what a write of a turn's files nothing under (thread-requests-edit.ts withLinesWaiting). Pure. */
export function linesWaitingOn(threads: readonly OrgThread[], queued: QueuedLines): ReadonlySet<string> {
  const { unread } = notRead(queued);
  return new Set(queued.size ? threads.flatMap((t) => t.messages.filter((m) => unread(t, m) && !m.delivery?.seen).map((m) => m.id)) : []);
}

export type QueueFate = 'taken' | 'waiting' | 'unsure';

/**
 * Whether the CLI took the queue row of his message `m` on thread `t`, by the same placement as
 * queuedUnread, so the two never disagree: `waiting` when a line still waiting is it (placed on it, or
 * placed on none and its words read as it), `taken` when only lines the CLI took are it, `unsure`
 * when no line is it (its row left the queue, or a waiting line placed on none may be it). A message
 * queuedUnread reads as unread is never `taken`. Pure but for the pass's own answer per thread.
 */
export function queueFateOf(t: Pick<OrgThread, 'id' | 'messages'>, m: ThreadMessage, queued: QueuedLines): QueueFate {
  if (!queued.size) return 'unsure';
  const place = placementIn(t, queued);
  if (place.waiting.has(m.id)) return 'waiting';
  if (place.taken.has(m.id)) return lostMayBe(place, m) ? 'waiting' : 'taken';
  return 'unsure';
}

/** The threads with a line of his in the queue, waiting or taken (ALL_THREADS: every thread). */
export function queuedThreadIn(queued: QueuedLines, thread: string): boolean {
  return queued.has(thread) || queued.has(ALL_THREADS);
}

/** Tests only: how many times a thread's unread messages were worked out. */
export function unreadComputationsForTesting(): number { return computed; }

/**
 * The turn that ends, with his messages in it it never read named (`queued`: the ones queuedUnread
 * says, with no answer, of this session inside the turn's window), so a question still queued is
 * never read as answered by this reply (thread-question.ts inReplyTurn; review 2026-12-05, S2: a
 * merge of a thread whose question was still in the queue went through as answered). More than
 * QUEUED_IDS_MAX: `queuedAll`, the whole turn fenced, never a list cut short (R2-S1). Pure.
 */
export function fenceTurn(turn: ReplyTurn, file: Pick<ThreadsFile, 'threads'>, lines: QueuedLines): ReplyTurn {
  if (!lines.size) return turn;
  const window: ReplyTurn = { sid: turn.sid, upTo: turn.upTo, ...(turn.after ? { after: turn.after } : {}) };
  const queued: string[] = [];
  for (const t of file.threads) {
    for (const m of t.messages) if (inReplyTurn(m, window) && queuedUnread(t, lines, m)) queued.push(m.id);
  }
  if (queued.length > QUEUED_IDS_MAX) { const { queued: _q, ...rest } = turn; return { ...rest, queuedAll: true }; }
  return queued.length ? { ...turn, queued } : turn;
}

/** fenceTurn with the task's threads and the session's queue as they are now (`trace`: as the host's turn end said, host-held-lines.ts). Never throws: a read that fails leaves the turn as it was. */
export async function fencedTurn(turn: ReplyTurn, taskId: string, trace?: string): Promise<ReplyTurn> {
  try {
    const [lines, file] = await Promise.all([queuedLines(turn.sid, trace !== undefined ? { trace, endedAt: turn.upTo } : {}), import('./threads-store.js').then((s) => s.readThreads(taskId))]);
    return fenceTurn(turn, file, lines);
  } catch {
    return turn;
  }
}
