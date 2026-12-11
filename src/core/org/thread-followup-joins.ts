/**
 * His follow-up on a matter an open thread holds joins that thread (experiment threads_followup_joins,
 * its own switch; it does nothing unless threads_layers is on too). 2026-12-11, one task of his: in
 * a day and a half his chat messages opened 92 threads; 35 stayed cards of their own and 24 of those
 * hung as sub-threads under 6 parents (8 under one). Every one of the 24 held only his chat words:
 * 21 were put under by the session's line or branch_of in the turn that answered the message, 2 by
 * Walnut's own grouping (thread-layers-auto.ts) right after, 1 by a session on a later turn. He read
 * them as the same thing talked about over and over. The rule, enforced here on the server:
 *
 *   A thread Walnut opened for his chat message (no opener, his words on it, no sub-threads of its
 *   own, not itself waiting on his decision) that would be put under an open thread his words may
 *   join (thread-for-now.ts joinCandidates: not waiting on his decision, not folded) JOINS that
 *   thread instead: one more request on that card. A branch stays only for (a) a parent waiting on
 *   his decision (a join would read his words as his answer), (b) a session that names the separate
 *   piece of work (thread_update branch_of with separate_reason, 10+ characters), (c) a placement on
 *   a later turn, or by him (moving his existing cards is not a follow-up), (d) a join the store
 *   refuses: then the branch is written as asked, so nothing is lost.
 *
 * The three doors, each changed only while the switch is on (off: as before):
 *   1. the session (a card line's under="th-...", thread_update branch_of) in the turn answering his
 *      message: patchThread holds the branch (holdBranchAsJoin) and the turn's end, after the reply's
 *      lines are written, makes the join with that turn (thread-for-now.ts settleForNow), so the
 *      line's words land first and the turn answers his question;
 *   2. the turn end's judge reading BRANCH (another question of a candidate's matter): a join;
 *   3. Walnut's own read of a new thread (thread-layers-auto.ts fileUnderOpen): a join.
 * The session is told once, on its next message (status-riding.ts rideLine), with the thread_split
 * that undoes it. Each join writes one log row FOLLOW_UP_JOINED_LOG (node, thread, into, door).
 */
import { log } from '../../logging/index.js';
import { experimentCache } from '../experimental-cache.js';
import { threadsLayersOn } from './thread-layers-switch.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import { joinCandidates } from './thread-for-now.js';
import { splitBackWords } from './thread-audit-merge.js';
import { threadIdNow, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import type { ReplyTurn } from './thread-question.js';

export const followUpJoinsFlag = experimentCache('threads_followup_joins');

/** Both switches: a branch exists only with threads_layers on. */
export async function followUpJoinsOn(): Promise<boolean> {
  return (await followUpJoinsFlag.on()) && (await threadsLayersOn());
}

/** The row each join of this rule writes (real use is counted by it). */
export const FOLLOW_UP_JOINED_LOG = 'follow-up joins: his message\'s thread joined the card it is about';

/** The shortest separate_reason that keeps a session's branch of his message's thread. */
export const SEPARATE_WORK_MIN = 10;

/** Which door asked for the branch the join replaced. */
export type JoinDoor = 'session' | 'judge' | 'walnut';

/**
 * The thread Walnut opened for his chat message, as this rule reads it: open, opened by his words
 * (no opener of the node's), none of them a choice, no sub-thread under it, not itself waiting on
 * his decision. Pure.
 */
export function followUpThread(file: Pick<ThreadsFile, 'threads'>, t: OrgThread | undefined): t is OrgThread {
  if (!t || t.closed || t.movedTo || t.mergedInto || t.foldedUnder || t.opener || !t.messages.length) return false;
  if (t.messages.some((m) => m.chose) || waitsOnHisDecision(t)) return false;
  return !file.threads.some((x) => x.branchOf?.id === t.id && !x.mergedInto && !x.closed);
}

/**
 * The thread `threadId` joins instead of going under `underId` (read as it is now: a merged id names
 * the thread it went into), or null when the branch stands: not his message's thread, a named parent
 * (tp-), or a thread his words may not join. Pure.
 */
export function followUpJoinTarget(file: Pick<ThreadsFile, 'threads'>, threadId: string, underId: string): OrgThread | null {
  if (!underId.startsWith('th-')) return null;
  const t = file.threads.find((x) => x.id === threadId);
  if (!followUpThread(file, t)) return null;
  const want = threadIdNow(file, underId);
  return joinCandidates(file.threads, t).find((x) => x.id === want) ?? null;
}

/** A separate_reason that names the separate piece of work: the branch stands. Pure. */
export const namesSeparateWork = (reason: unknown): boolean => typeof reason === 'string' && reason.trim().length >= SEPARATE_WORK_MIN;

/**
 * Door 1's holds, by node and thread: a session's branch of his message's thread in the turn that
 * answers it, joined at that turn's end. In memory: after a restart the mark's end settles the thread
 * as before (its own card), never a lost message.
 */
const held = new Map<string, { into: string; by: ThreadWriter }>();
const heldKey = (taskId: string, id: string): string => `${taskId}\n${id}`;

/**
 * patchThread's brake (threads-store.ts): a session's branch_of on his message's thread, still
 * unplaced in the turn that answers it (`forNow`), onto a thread his words may join, with no
 * separate piece of work named, is held for the turn's end, which joins it. True when held (nothing
 * of the branch is written now; the mark stays for the turn end).
 */
export async function holdBranchAsJoin(file: Pick<ThreadsFile, 'threads'>, taskId: string, id: string, branchTo: string, by: ThreadWriter, separateReason: unknown): Promise<boolean> {
  if (by === 'human' || by === 'agent' || namesSeparateWork(separateReason)) return false;
  if (!file.threads.find((t) => t.id === id)?.forNow) return false;
  const into = followUpJoinTarget(file, id, branchTo);
  if (!into || !(await followUpJoinsOn())) return false;
  held.set(heldKey(taskId, id), { into: into.id, by });
  log.task.info('follow-up joins: a branch of his message\'s thread is held for the turn end', { taskId, threadId: id, into: into.id, writer: by });
  return true;
}

/** The join a branch of this turn asked for, taken (read once). */
export function takeHeldJoin(taskId: string, id: string): { into: string; by: ThreadWriter } | null {
  const k = heldKey(taskId, id);
  const h = held.get(k) ?? null;
  held.delete(k);
  return h;
}

/** Tests: no hold left from another case. */
export function forgetHeldJoins(): void { held.clear(); }

/** What the session reads on its next message, once. Pure. */
export function joinedWords(t: Pick<OrgThread, 'id' | 'messages'>, into: Pick<OrgThread, 'id' | 'title'>): string {
  return `Walnut put his message's thread ${t.id} into ${into.id} ${JSON.stringify(into.title)} instead of under it: his follow-up on an open thread's matter is one more request on that card. `
    + `Only a separate piece of work hangs under it (thread_update branch_of with separate_reason).${splitBackWords(into.id, t.messages.map((m) => m.id))}`;
}

/**
 * The join itself: one merge, made only while `t` is still his message's thread and `into` one his
 * words may join (checked again under the lock), with the turn that answered him when known; the
 * session told once. Throws what the store refuses (the caller writes the branch then).
 */
export async function joinFollowUp(x: { taskId: string; threadId: string; into: string; by: ThreadWriter; door: JoinDoor; turn?: ReplyTurn; sid?: string; when?: (cur: ThreadsFile) => boolean }): Promise<OrgThread> {
  const store = await import('./threads-store.js');
  let read: { t: OrgThread; into: OrgThread } | null = null;
  const kept = await store.mergeThread(x.taskId, x.threadId, x.into, x.by, {
    ...(x.turn ? { replyTurn: x.turn } : {}),
    when: (cur) => {
      const into = followUpJoinTarget(cur, x.threadId, x.into);
      const t = cur.threads.find((y) => y.id === x.threadId);
      if (!into || !t || into.id !== x.into || (x.when && !x.when(cur))) return false;
      read = { t, into };
      return true;
    },
  });
  const r = read as { t: OrgThread; into: OrgThread } | null;
  const sid = x.sid ?? [...(r?.t.messages ?? [])].reverse().find((m) => m.sid)?.sid;
  if (r && sid) {
    const { rideLine } = await import('../sessions/status-riding.js');
    rideLine(sid, `thread-followup-joins:${x.threadId}`, joinedWords(r.t, r.into));
  }
  log.task.info(FOLLOW_UP_JOINED_LOG, { taskId: x.taskId, threadId: x.threadId, into: kept.id, door: x.door, writer: x.by });
  return kept;
}
