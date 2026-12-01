/**
 * The joins that waited on his decision (experiment threads_join_later, thread-join-later.ts), as
 * the store's locked write runs them (threads-store.ts mutateThreads): every write passes here, so
 * whoever ends the decision (his button or Follow up, the node's line, a letter or Board choice
 * settled, an ask superseded) makes the join in that same write. Pure, no I/O: the whole pass is
 * in memory, inside the write that already holds the file.
 *
 *  - markJoinLater: a refusal carrying its join (carryJoin) puts the mark on the moving thread.
 *  - joinsDue: each marked thread whose target no longer waits joins it, through mergeThreads with
 *    the writer and turn of the join that was asked, so the kept card reads exactly as a join made in
 *    the reply; the mark is given up when the target closed or is gone (a target merged on is
 *    followed), when the node placed the moving thread apart since, or when the moving thread closed
 *    or joined another. While either side waits on his decision nothing moves.
 */
import { mergeThreads, movedAway, threadIdNow, ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { joinLaterNow, waitsOnHisDecision } from './thread-one-matter.js';
import { joinLaterWords, refusedJoinOf, type RefusedJoin, type ThreadJoinAfter } from './thread-join-later.js';

/** Why a remembered join was given up (one log row each). */
export type JoinGivenUp = 'moving_closed' | 'apart' | 'target_gone' | 'target_closed' | 'refused';

export interface JoinMade { from: string; into: string; waitedMs: number }
export interface JoinDropped { from: string; into: string; reason: JoinGivenUp; detail?: string; waitedMs: number }
export interface DueJoins { file: ThreadsFile; made: JoinMade[]; dropped: JoinDropped[] }

const here = (t: OrgThread): boolean => !t.closed && !movedAway(t) && !mergedAway(t);
const replaceThread = (file: ThreadsFile, next: OrgThread): ThreadsFile => ({ ...file, threads: file.threads.map((t) => (t.id === next.id ? next : t)) });
function withoutMark(file: ThreadsFile, id: string): ThreadsFile {
  const t = file.threads.find((x) => x.id === id);
  if (!t?.joinAfter) return file;
  const { joinAfter: _j, ...rest } = t;
  return replaceThread(file, rest as OrgThread);
}

/**
 * `file` with the refused join kept on its moving thread, or null when that thread is not here and
 * open (a thread made in the refused write only, a merged record). A mark already there for the same
 * target keeps its first time (how long it waited counts from the first refusal). Pure.
 */
export function markJoinLater(file: ThreadsFile, join: RefusedJoin, at: string): ThreadsFile | null {
  const t = file.threads.find((x) => x.id === join.from);
  if (!t || !here(t)) return null;
  const at0 = t.joinAfter && t.joinAfter.into === join.into ? t.joinAfter.at : at;
  const mark: ThreadJoinAfter = { into: join.into, at: at0, by: join.by, ...(join.turn ? { turn: join.turn } : {}) };
  return replaceThread(file, { ...t, joinAfter: mark });
}

/** A write's refusal `err`, when it carries a join: the file with its mark, and the words that promise the join. Null otherwise. Pure. */
export function laterOnRefusal(file: ThreadsFile, err: unknown, at: string): { file: ThreadsFile; words: string } | null {
  const join = refusedJoinOf(err);
  const marked = join ? markJoinLater(file, join, at) : null;
  return marked ? { file: marked, words: joinLaterWords(join!.from, join!.into) } : null;
}

/** A refusal whose join was kept: thrown again, in `words`, once the write that kept it is down. */
export interface HeldRefusal { err: ThreadError; words: string }

/**
 * `mutate(cur)` as the store's write runs it, or, when it throws a join refused only because its
 * target waits on his decision (threads_join_later on), the file with that join kept on its moving
 * thread, the refusal held in `later` for after the write (laterOnRefusal). Any other throw, or the
 * switch off: thrown, nothing written, as before.
 */
export function mutateOrMark<R>(cur: ThreadsFile, mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R }, later: { refused: HeldRefusal | null }): { file: ThreadsFile; out: R | undefined } {
  try {
    return mutate(cur);
  } catch (err) {
    const kept = joinLaterNow() && err instanceof ThreadError ? laterOnRefusal(cur, err, new Date().toISOString()) : null;
    if (!kept) throw err;
    later.refused = { err: err as ThreadError, words: kept.words };
    return { file: kept.file, out: undefined };
  }
}

/** What one run of a write did: the joins it made or gave up, and a refusal it kept. */
export interface JoinsLater { due: DueJoins | null; refused: HeldRefusal | null }

/**
 * `mutate` as the store's write runs it with threads_join_later on (threads-store.ts mutateThreads):
 * a refused join is kept (mutateOrMark), and the joins this write made due are made on its result
 * (joinsDue), in the same file. Each run says what it did in `later`, reset first (a write may run
 * more than once). Pure.
 */
export function withJoinsLater<R>(mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R }, later: JoinsLater): (cur: ThreadsFile) => { file: ThreadsFile; out: R } {
  return (cur) => {
    later.due = null;
    later.refused = null;
    const res = mutateOrMark(cur, mutate, later);
    later.due = joinsDue(res.file, new Date().toISOString());
    // On a kept refusal `out` is never read: the write throws it again once down.
    return { file: later.due?.file ?? res.file, out: res.out as R };
  };
}

/** The node placed it apart since the join was asked (a card line's apart, thread-for-now.ts); the thread check's own reading never counts. */
const placedApart = (t: OrgThread, mark: ThreadJoinAfter): boolean => !!t.apart && t.apart.by !== 'agent' && t.apart.at >= mark.at;

/**
 * The remembered joins of `file` that are due now, made or given up. Null when no thread carries a
 * mark: the write goes on as it is (the fast path, one scan of the threads). Pure.
 */
export function joinsDue(file: ThreadsFile, at: string): DueJoins | null {
  const marked = file.threads.filter((t) => t.joinAfter).map((t) => t.id);
  if (!marked.length) return null;
  const made: JoinMade[] = [];
  const dropped: JoinDropped[] = [];
  let cur = file;
  for (const id of marked) {
    const t = cur.threads.find((x) => x.id === id);
    const mark = t?.joinAfter;
    if (!t || !mark) continue;
    const waitedMs = Math.max(0, Date.parse(at) - Date.parse(mark.at));
    const drop = (reason: JoinGivenUp, detail?: string): void => {
      cur = withoutMark(cur, id);
      dropped.push({ from: id, into: mark.into, reason, waitedMs, ...(detail ? { detail } : {}) });
    };
    if (!here(t)) { drop('moving_closed'); continue; }
    if (placedApart(t, mark)) { drop('apart'); continue; }
    // A target merged on since names the thread it went into.
    const intoId = threadIdNow(cur, mark.into);
    const into = cur.threads.find((x) => x.id === intoId);
    if (!into || intoId === id || movedAway(into) || mergedAway(into)) { drop('target_gone'); continue; }
    if (into.closed) { drop('target_closed'); continue; }
    // A decision card is never merged away, and his words never join one still waiting: it waits on.
    if (waitsOnHisDecision(into) || waitsOnHisDecision(t)) continue;
    try {
      cur = mergeThreads(withoutMark(cur, id), id, intoId, mark.by, at, mark.turn ? { replyTurn: mark.turn } : {}).file;
      made.push({ from: id, into: intoId, waitedMs });
    } catch (err) {
      // Refused by another rule of the merge (his question still unanswered, his ask over the node's post): apart, as the merge says.
      drop('refused', err instanceof Error ? err.message : String(err));
    }
  }
  return { file: cur, made, dropped };
}
