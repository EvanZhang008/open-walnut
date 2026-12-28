/**
 * One "Acknowledge all before <day>" of the sweep (experiment threads_sweep, thread-sweep.ts), as the
 * server files it and takes it back: the change to one node's threads file, and what a batch kept for
 * its Undo holds. No store import: the route (src/web/routes/org-threads-sweep-v1.ts) runs these under
 * the store's own locked write.
 *
 * The write only marks words read. For each thread named it reads exactly what olderAcks names now,
 * under the lock, through the one rule every Acknowledge reads by (thread-answer-ack.ts ackAnswersOn):
 * each answer's read mark and each node entry's. It never closes a thread and never changes its
 * state, which is why it does not go through the store's own `ack_answers` write (threads-store.ts
 * patchThread): that write closes an answered card when its last unread entry is read, and moves a
 * card that still owes him an answer back to working. A thread with any unseen words from the moment
 * on, a closed one, or one merged or moved away is left as it is; a decision's own box is never read.
 *
 * The replies those words are get the mark his
 * Acknowledge gives them, by the requests layer's own rule for a press (thread-requests-write.ts
 * pressActsOn), so a request's status and the read marks say the same. A session's batch (`by` not
 * him) reads no holding words with real words, which are his own to read (threads-model.ts
 * heldNamedOf), on either layer.
 *
 * What a batch changed is recorded the way one press of his is (thread-ack-undo.ts recordPress), the
 * replies it marked included, but kept in the batches' own file (thread-sweep-batch-store.ts), never on
 * the thread: the Undo puts back each mark only where it still stands as the batch left it (undoPress),
 * so words read again since stay as he left them. A batch is kept SWEEP_BATCH_MS (15 minutes), across
 * a restart of the server.
 *
 * The batch closes nothing, but its read marks may: a card whose every
 * answer is now seen and that waits on nobody closes at its node's next turn end (thread-settle.ts).
 * The Undo takes that back too: a thread of the batch that Walnut itself closed as settled since
 * (thread-closed-by.ts settledByWalnut) is opened again by the one reopen write (reopenSettled) and
 * its marks go back with the rest (`reopened`). A thread he closed himself, one a node closed, and one
 * moved or merged away since stays as it is (`gone`).
 */
import { ACK_ANSWERS_MAX, NODE_ENTRY_IDS, ackAnswersOn } from './thread-answer-ack.js';
import { ACK_UNDO_MS, asPressLeft, recordPress, undoPress, type AckUndo } from './thread-ack-undo.js';
import { nodeShared, sharedAnswers } from './thread-view.js';
import { holdsUnopened, type ShownWhole } from './long-answer.js';
import { olderAcks } from './thread-sweep.js';
import { numbersDue, pressActsOn } from './thread-requests-write.js';
import { reopenSettled, settledByWalnut } from './thread-settle.js';
import { heldNamedOf, type OrgThread, type ThreadWriter, type ThreadsFile } from './threads-model.js';

/** How long a batch can be taken back: as long as one press of his (thread-ack-undo.ts). */
export const SWEEP_BATCH_MS = ACK_UNDO_MS;
/** The most batches kept at once (the oldest goes first). */
export const SWEEP_BATCHES_MAX = 20;

/** A card to read: its node's file, its id, and whether it is drawn as that node's own (else as a thread of a task below, which reads no shared answers). */
export interface SweepTarget { task: string; thread: string; own: boolean }

/**
 * What a close by Walnut writes over besides the read marks (thread-settle.ts settledThread: its seen
 * mark, the thread's time and last writer), as the batch left them. The batch changes none of the three.
 */
export type SweepStood = Pick<OrgThread, 'updatedAt' | 'by' | 'known'>;

/** One thread a batch read: what it named, what that changed, and what stood on it then that a close by Walnut since would write over (`stood`). */
export interface SweepRead { task: string; thread: string; acks: Array<{ id: string; at: string }>; record: AckUndo; stood: SweepStood }

const NONE: ReadonlySet<string> = new Set();
const NODE_ENTRIES: ReadonlySet<string> = new Set(NODE_ENTRY_IDS);
const bare = (t: OrgThread): OrgThread => { const { ackUndo: _records, ...rest } = t; return rest; };
const gone = (t: OrgThread): boolean => !!t.closed || !!t.movedTo || !!t.mergedInto;
/** What stands on `t` that a close by Walnut since would write over, for a batch's row. */
export const stoodOn = (t: OrgThread): SweepStood => ({ updatedAt: t.updatedAt, ...(t.by ? { by: t.by } : {}), ...(t.known ? { known: t.known } : {}) });

/**
 * `t` with exactly `acks` read at `at`: the answers (ACK_ANSWERS_MAX at a time), then the node's own
 * entries on their own, so each keeps its read mark whatever else the card holds (named beside the
 * last answer of an answered card, ackAnswersOn leaves them to the close this write never makes).
 * One the thread no longer draws as named is skipped. `t` itself when nothing was read. Pure.
 */
export function readOlder(t: OrgThread, acks: ReadonlyArray<{ id: string; at: string }>, at: string, shared: ReadonlySet<string>): OrgThread {
  let cur = t;
  const answers = acks.filter((a) => !NODE_ENTRIES.has(a.id));
  for (let i = 0; i < answers.length; i += ACK_ANSWERS_MAX) {
    const read = ackAnswersOn(cur, answers.slice(i, i + ACK_ANSWERS_MAX), at, shared);
    if (read.ok && !read.none && read.answers.length) cur = { ...cur, messages: read.messages };
  }
  const entries = acks.filter((a) => NODE_ENTRIES.has(a.id));
  if (entries.length) {
    const read = ackAnswersOn(cur, entries, at, shared);
    if (read.ok && !read.none && read.entriesRead) cur = { ...cur, entriesRead: read.entriesRead };
  }
  return cur;
}

/** readOlder, and the replies those words are marked as `by`'s Acknowledge marks them (pressActsOn). Pure. */
export function pressOlder(t: OrgThread, acks: ReadonlyArray<{ id: string; at: string }>, at: string, shared: ReadonlySet<string>, by: ThreadWriter): OrgThread {
  const cur = readOlder(t, acks, at, shared);
  return cur !== t ? pressActsOn(t, cur, acks, at, by !== 'human', () => shared) : cur;
}

/**
 * Of the threads in `wanted`, whether one still waits for its numbers (thread-requests-write.ts
 * numbersDue) while the batch would read words on it: the write's own numbering would file its
 * replies from the read marks the batch had just set, outside the batch's record, so the caller lets
 * one write number the node first (a write that changes nothing of its own) and reads in the next.
 * Pure.
 */
export function numbersDueIn(file: ThreadsFile, wanted: ReadonlyMap<string, boolean>, since: string, now: number): boolean {
  const ownShared = nodeShared(file.threads);
  return file.threads.some((t) => wanted.has(t.id) && !gone(t) && numbersDue(t) && olderAcks(t, since, now, wanted.get(t.id) ? ownShared : NONE).length > 0);
}

/** How many of `acks` are read on `after` and were not on `before` (a message's read mark, a node entry's). Pure. */
function marksMoved(before: OrgThread, after: OrgThread, acks: ReadonlyArray<{ id: string }>): number {
  const was = new Map(before.messages.map((m) => [m.id, m.readAt]));
  const now = new Map(after.messages.map((m) => [m.id, m.readAt]));
  return acks.filter((a) => (NODE_ENTRIES.has(a.id)
    ? before.entriesRead?.[a.id as 'opener' | 'description'] !== after.entriesRead?.[a.id as 'opener' | 'description']
    : was.get(a.id) !== now.get(a.id))).length;
}

/**
 * `file` with the older unseen words of each thread in `wanted` (id to `own`) read at `at`, decided
 * again from the file as it is now: what olderAcks names with `since` as the moment, but for a
 * session's batch the holding words that are his own to read (heldNamedOf). `read`: one row per
 * thread it changed, for the batch. `file` itself when it changed nothing. `whole`: what he had whole in front of him, where the page
 * says it: a card with a longer answer that is none of those stays as it is (long-answer.ts). Pure.
 */
export function readOlderIn(file: ThreadsFile, wanted: ReadonlyMap<string, boolean>, since: string, at: string, now: number, by: ThreadWriter = 'human', whole?: ShownWhole): { file: ThreadsFile; read: SweepRead[]; answers: number } {
  const read: SweepRead[] = [];
  let answers = 0;
  const ownShared = nodeShared(file.threads);
  const shared = sharedAnswers(file.threads);
  const threads = file.threads.map((t) => {
    const own = wanted.get(t.id);
    if (own === undefined || gone(t) || (whole && holdsUnopened(t, whole, now))) return t;
    const named = olderAcks(t, since, now, own ? ownShared : NONE);
    const his = new Set(heldNamedOf(t, { ack_answers: named }, by).map((h) => h.id));
    const acks = his.size ? named.filter((a) => !his.has(a.id)) : named;
    if (!acks.length) return t;
    const next = pressOlder(t, acks, at, shared, by);
    const record = next === t ? undefined : recordPress(bare(t), bare(next), at, acks.map((a) => a.id)).ackUndo?.at(-1);
    if (!record) return t;
    read.push({ task: file.taskId, thread: t.id, acks, record, stood: stoodOn(next) });
    answers += marksMoved(t, next, acks);
    return next;
  });
  return read.length ? { file: { ...file, threads }, read, answers } : { file, read, answers: 0 };
}

/**
 * Closed since the batch read it, by Walnut itself as settled (thread-closed-by.ts settledByWalnut: the
 * settled rule, a done thread's day, a completed task): the one close an Undo opens again. Never his
 * own close, a node's, a merge or a move. Pure.
 */
function settledSince(t: OrgThread, row: SweepRead): boolean {
  return settledByWalnut(t) && !(Date.parse(t.closed!.at) < Date.parse(row.record.at));
}

/**
 * `t`, which Walnut closed as settled since the batch read it (settledSince), open again with the
 * batch's marks standing as the batch left them, so the Undo takes them back with the rest. The close
 * goes by the one reopen write (thread-settle.ts reopenSettled, at `at`). What that close wrote over
 * goes back to what the batch left (`row.stood`): the seen mark it stamped (settledThread: `known` by
 * Walnut at the close's own time; left in place it would read every answer as known again), and the
 * thread's time and last writer when nothing wrote on it since the close (else the reopen's time
 * stands, by the Undo's caller `by`). A read mark of the batch the close re-dated (markSeen: a time
 * after the batch's and no later than the close) reads as the batch left it again. Pure.
 */
function openedAgain(t: OrgThread, row: SweepRead, at: string, by: ThreadWriter): OrgThread {
  const closedAt = t.closed!.at;
  const { known, ...open } = reopenSettled(t, at);
  const quiet = t.updatedAt === closedAt || t.updatedAt === row.stood.updatedAt;
  const { by: _writer, ...rest } = open;
  const writer = quiet ? row.stood.by : by;
  const kept = known?.by === 'agent' && known.at === closedAt ? row.stood.known : known;
  const left = row.record.messages ?? {};
  // A read mark of the batch the close moved on (a time after the batch's, no later than the close): as the batch left it.
  const moved = (k: string, cur: unknown, was: unknown): boolean => k === 'readAt' && typeof was === 'string' && typeof cur === 'string' && cur > was && cur <= closedAt;
  const messages = open.messages.map((m) => asPressLeft(m, left[m.id], moved));
  return { ...rest, messages, updatedAt: quiet ? row.stood.updatedAt : at, ...(writer ? { by: writer } : {}), ...(kept ? { known: kept } : {}) };
}

/**
 * `file` with what a batch read on its threads (`rows`, this node's) taken back: each mark it set,
 * where it still stands as the batch left it. A thread Walnut closed as settled since is opened again
 * first (openedAgain, at `at` by `by`: the Undo's time and caller). `cards`, `answers`: the threads and
 * the marks that went back; `reopened`: how many of `cards` had to be opened again. `gone`: the threads
 * of the batch that cannot come back: he closed it himself, a node closed it, it moved or merged away
 * since, or it is no longer in the file. Each stays as it is, closed with its words read, and is not
 * counted as brought back. `file` itself when nothing went back. Pure.
 */
export function undoOlderIn(file: ThreadsFile, rows: readonly SweepRead[], at: string = new Date().toISOString(), by: ThreadWriter = 'human'): { file: ThreadsFile; cards: number; answers: number; gone: number; reopened: number } {
  let cards = 0;
  let answers = 0;
  let reopened = 0;
  const byId = new Map(rows.map((r) => [r.thread, r]));
  const here = new Map(file.threads.map((t) => [t.id, t]));
  const away = rows.filter((r) => { const t = here.get(r.thread); return !t || (gone(t) && !settledSince(t, r)); }).length;
  const threads = file.threads.map((t) => {
    const row = byId.get(t.id);
    if (!row) return t;
    const settled = settledSince(t, row);
    if (gone(t) && !settled) return t;
    const open = settled ? openedAgain(t, row, at, by) : t;
    // The batch's own record, judged at its own time: its reach is the batch's (findSweepBatch), not a thread's.
    const back = undoPress({ ...bare(open), ackUndo: [row.record] }, { at: row.record.at, boxes: row.record.boxes }, Date.parse(row.record.at));
    if (!back.undone) return t;
    const next: OrgThread = { ...bare(back.thread), ...(open.ackUndo ? { ackUndo: open.ackUndo } : {}) };
    const moved = marksMoved(next, t, row.acks);
    // Nothing went back at all. Replies no box draws may still have (thread-keep-one.ts): those count no box.
    if (!moved && JSON.stringify(next) === JSON.stringify(t)) return t;
    cards++;
    answers += moved;
    if (settled) reopened++;
    return next;
  });
  return cards ? { file: { ...file, threads }, cards, answers, gone: away, reopened } : { file, cards: 0, answers: 0, gone: away, reopened: 0 };
}

/** A batch kept for its Undo (thread-sweep-batch-store.ts): when it was made, who made it, and what it read. */
export interface SweepBatch { id: string; at: number; by: string; read: SweepRead[] }
