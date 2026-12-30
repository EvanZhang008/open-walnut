/**
 * His follow-up on a matter an open thread holds joins that thread (experiment threads_followup_joins,
 * its own switch; it does nothing unless threads_layers is on too). 2026-12-11, one task of his: in
 * a day and a half his chat messages opened 92 threads; 35 stayed cards of their own and 24 of those
 * hung as sub-threads under 6 parents (8 under one). Every one of the 24 held only his chat words:
 * 21 were put under by the session's line or branch_of in the turn that answered the message, 2 by
 * Walnut's own grouping right after (removed 2026-12-28), 1 by a session on a later turn. He read
 * them as the same thing talked about over and over. The rule, enforced here on the server:
 *
 *   A thread Walnut opened for his chat message (no opener, his words on it, no sub-threads of its
 *   own, not itself waiting on his decision) that would be put under an open thread his words may
 *   join (thread-for-now.ts joinCandidates: not waiting on his decision, not folded) JOINS that
 *   thread instead: one more request on that card. A branch stays only for (a) a parent waiting on
 *   his decision (a join would read his words as his answer), (b) a separate piece of work the
 *   session names (thread_update branch_of with separate_reason, or a line's under= with
 *   apart="<why>": one check for both, thread-for-now.ts apartOf), (c) a placement on a later turn than the one his message
 *   opened it in, by him, or by another node (moving his existing cards is not a follow-up), (d) a
 *   join the store refuses: then the branch is written as asked, so nothing is lost. On a card line
 *   (door 1) also (e) a line that is no plain state line (a decision or a close: the line keeps its
 *   own id, so a join would refuse it as gone and his decision card would not be written this turn),
 *   (f) a thread the reply also merges with a merge line (the session's own merge stands), and (g) a
 *   line with words when the reply gives the parent words of its own (one line per thread: the join
 *   would drop his follow-up's answer, reply-card-merged.ts linesAfterMerges); (g) is told.
 *
 * Each door reads the branch as the merge it means, where the session's merge goes (so every check a
 * merge meets holds: the Stop check, the turn end's settle, a restart), only while the switch is on
 * (off: as before). Only the session's own word is a door:
 *   1. a card line's under="th-..." (reply-card.ts writeCards: joinLines, right before the turn's
 *      merge lines are written; the line's words then move to the target, reply-card-merged.ts);
 *   2. thread_update branch_of (the PATCH route, as its merge_into: branchOfJoin).
 * No read of Walnut's own is a door (2026-12-15: two model reads made this join too; one merged his
 * question into an unrelated open thread before the node's line placed it apart). A thread the node
 * kept apart (`apart`) never joins by any door. Guard:
 * tests/core/org/thread-followup-joins-doors-guard.test.ts.
 * The session is told once, on its next message (status-riding.ts rideLine), with the thread_split
 * that undoes it. Each join writes one log row FOLLOW_UP_JOINED_LOG (node, thread, into, door).
 */
import { log } from '../../logging/index.js';
import { plainStateLine } from '../../lib/card-merge-line.js';
import { worded } from './reply-card-merged.js';
import { followUpJoinsFlag, threadsLayersOn } from './thread-layers-switch.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import { apartOf, joinCandidates } from './thread-for-now.js';
import { hasOpenSubCard, WALNUT_WRITER } from './thread-layers-view.js';
import { threadIdNow, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import type { ReplyTurn } from './thread-question.js';
import type { CardTag } from '../../lib/card-tag.js';

const SPLIT_IDS_MAX = 3;

/** How the node takes his messages back out of `into` after this join: the split of the first, the ids of the rest. Pure. */
export function splitBackWords(into: string, messageIds: readonly string[]): string {
  const ids = messageIds.slice(0, SPLIT_IDS_MAX);
  return ids.length
    ? ` If they are two matters, thread_split {"id":"${into}","message":"${ids[0]}"} takes his message back out${ids.length > 1 ? ` (also ${ids.slice(1).join(', ')})` : ''}.`
    : ' If they are two matters, thread_split takes a message back out.';
}

export { followUpJoinsFlag, followUpJoinsNow } from './thread-layers-switch.js';

/** Both switches: a branch exists only with threads_layers on. */
export async function followUpJoinsOn(): Promise<boolean> {
  return (await followUpJoinsFlag.on()) && (await threadsLayersOn());
}

/** The row each join of this rule writes (real use is counted by it). */
export const FOLLOW_UP_JOINED_LOG = 'follow-up joins: his message\'s thread joined the card it is about';

/** Which door asked for the branch the join replaced: only the node's own session (its line's under=, its branch_of). */
export type JoinDoor = 'session';

/**
 * The thread Walnut opened for his chat message, as this rule reads it: open, opened by his words
 * (no opener of the node's), none of them a choice, no sub-thread under it, not itself waiting on
 * his decision, not kept apart by the node. Pure.
 */
export function followUpThread(file: Pick<ThreadsFile, 'threads'>, t: OrgThread | undefined): t is OrgThread {
  // A card split out (splitOut) is its own matter by someone's word: the told undo (thread_split) rests on it never joining again.
  // One the node kept apart (`apart`, its line's apart="...") is another matter by that word: never joined. The judge's
  // DIFFERENT (`apart` by Walnut) is no word of the node's: the node's own later join of it still stands (Walnut only proposes).
  if (!t || t.closed || t.movedTo || t.mergedInto || t.opener || t.splitOut || (t.apart && t.apart.by !== WALNUT_WRITER) || !t.messages.length) return false;
  if (t.messages.some((m) => m.chose) || waitsOnHisDecision(t)) return false;
  return !hasOpenSubCard(file.threads, t.id);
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
  // Named by the line: a thread Walnut closed takes his follow-up at any age (thread-closed-by.ts).
  return joinCandidates(file.threads, t, Date.now(), true).find((x) => x.id === want) ?? null;
}

/** A separate_reason was given: the branch stands, as a separate piece of work. The same check as a line's apart= (apartOf), so both doors read one rule. Pure. */
export const namesSeparateWork = (reason: unknown): boolean => typeof reason === 'string' && !!apartOf({ apart: reason });

/**
 * Door 1, (g): the reply has its own line with words for `target` (or one a join moved there first,
 * `movedWords`), while `c` has words too: the reply answers two threads apart, so each keeps its answer
 * on its own card (joined, both would stand in one: turn-words.ts cardsWithWords). A target line that is
 * no plain state line (a decision, a close) counts too. Pure.
 */
export function targetHasOwnWords(file: Pick<ThreadsFile, 'threads'>, lines: readonly CardTag[], c: CardTag, target: string, movedWords: ReadonlySet<string>): boolean {
  if (!worded(c)) return false;
  if (movedWords.has(target)) return true;
  return lines.some((y) => y !== c && !y.merge && threadIdNow(file, y.thread) === target && (worded(y) || !plainStateLine(y)));
}

/** What the session reads when (g) kept its branch, once. Pure. */
export function keptUnderWords(threadId: string, target: string): string {
  return `Walnut left ${threadId} under ${target} as your line asked, not joined into it: your reply also gives ${target} its own words, so each answer stays on its own card. `
    + `If it is his follow-up on ${target}'s matter, merge it next turn (thread_update merge_into with left_open); its answer stays filed on ${threadId}.`;
}

/**
 * Doors 1 and 2: the thread a session's branch of `threadId` under `under` joins instead, or null.
 * Only the node's own session (`by` is `task:<taskId>`), only without a separate piece of work named
 * (`separate`), only on his message's thread still unplaced from this turn (its mark set after the
 * last turn's end, `after`; unknown after a restart: any mark). Pure (the switch is the caller's).
 */
export function sessionBranchJoins(file: Pick<ThreadsFile, 'threads'>, x: { taskId: string; threadId: string; under: string; by: ThreadWriter; after?: string | undefined; separate: boolean }): OrgThread | null {
  if (x.separate || x.by !== `task:${x.taskId}`) return null;
  const mark = file.threads.find((t) => t.id === x.threadId)?.forNow;
  if (!mark || (x.after && mark <= x.after)) return null;
  return followUpJoinTarget(file, x.threadId, x.under);
}

/** What the session reads on its next message, once. Pure. */
export function joinedWords(t: Pick<OrgThread, 'id' | 'messages'>, into: Pick<OrgThread, 'id' | 'title'>): string {
  return `Walnut put his message's thread ${t.id} into ${into.id} ${JSON.stringify(into.title)} instead of under it: his follow-up on an open thread's matter is one more request on that card. `
    + `Only a separate piece of work hangs under it (branch_of with separate_reason, or under= with apart="<why>" on its line).${splitBackWords(into.id, t.messages.map((m) => m.id))}`;
}

/**
 * The join itself: one merge, made only while `t` is still his message's thread and `into` one his
 * words may join (checked again under the lock, with `when`), with the turn that answered him when
 * known; the session told once. Throws what the store refuses (the caller writes the branch then).
 */
export async function joinFollowUp(x: { taskId: string; threadId: string; into: string; by: ThreadWriter; door: JoinDoor; turn?: ReplyTurn | undefined; sid?: string | undefined; when?: (cur: ThreadsFile) => boolean }): Promise<OrgThread> {
  const store = await import('./threads-store.js');
  let read: { t: OrgThread; into: OrgThread } | null = null;
  // carry: an answer or summary already written on his message's thread (thread_update reply beside
  // branch_of, or the line the judge read as BRANCH) goes onto the kept card as its earlier note
  // (thread-merge-carry.ts) (review r3, M1: it was left on the closed record).
  const kept = await store.mergeThread(x.taskId, x.threadId, x.into, x.by, {
    carry: true,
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

/**
 * Door 1 (reply-card.ts writeCards, before the turn's merge lines): each line's under="th-..." that
 * this rule reads as a join is made one, as the turn's merge, with the turn that answered him. A line
 * with apart="<why>" (apartOf: a separate piece of work) keeps its branch. Returns the threads joined
 * (each handed to `onJoined` as it is): their lines then go to the target like a merged thread's
 * (reply-card-merged.ts), and their under= is not written. A refused join leaves its line as it is, so the branch is written as asked.
 * Never throws.
 */
export async function joinLines(taskId: string, lines: readonly CardTag[], turn: ReplyTurn | undefined, sid: string, onJoined: (id: string) => void): Promise<Set<string>> {
  const joined = new Set<string>();
  // (e) only a plain state line moves to the target; (f) a thread the reply merges itself keeps that merge.
  const merging = new Set(lines.filter((c) => c.merge).map((c) => c.thread));
  const unders = lines.filter((c) => c.under && plainStateLine(c) && !merging.has(c.thread));
  if (!unders.length || !turn) return joined;
  try {
    if (!(await followUpJoinsOn())) return joined;
    const store = await import('./threads-store.js');
    // Each line is read against the file as the earlier lines' joins left it (review r3, m2: `A under=P`
    // then `B under=A` in one reply: B joins A's home, P, never refused for a stale A).
    let file = await store.readThreads(taskId);
    const by = `task:${taskId}` as const;
    const movedWords = new Set<string>(); // targets a joined line with words already went to
    for (const c of unders) {
      const ask = { taskId, threadId: c.thread, under: c.under!, by, after: turn.after, separate: !!apartOf(c) };
      const into = joined.has(c.thread) ? null : sessionBranchJoins(file, ask);
      if (!into) continue;
      if (targetHasOwnWords(file, lines, c, into.id, movedWords)) {
        // (g): the branch is written as asked, and the session told why it was not joined.
        const { rideLine } = await import('../sessions/status-riding.js');
        rideLine(sid, `thread-followup-joins:${c.thread}`, keptUnderWords(c.thread, into.id));
        log.task.info('follow-up joins: kept under, the reply gives the parent its own words', { taskId, threadId: c.thread, into: into.id });
        continue;
      }
      try {
        await joinFollowUp({ taskId, threadId: c.thread, into: into.id, by, door: 'session', turn, sid, when: (cur) => sessionBranchJoins(cur, ask)?.id === into.id });
        joined.add(c.thread);
        if (worded(c)) movedWords.add(into.id);
        onJoined(c.thread);
        file = await store.readThreads(taskId);
      } catch (err) {
        log.task.info('follow-up joins: the join was refused, the line\'s under is written as asked', { taskId, threadId: c.thread, into: into.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch (err) {
    log.task.warn('follow-up joins: the lines were not read for joins', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
  return joined;
}

/**
 * Door 2: a thread_update's patch split for its join. The branch (branch_of and its branch_name) is
 * taken out, kept for the fallback write a refused join makes. separate_reason stays with the rest of
 * the call, where the needs checks read it (review r3, m1: a needs call with one was refused); alone it
 * changes nothing and goes. Mutates `patch`. Pure.
 */
export function takeJoinedBranch(patch: { branch_of?: string; branch_name?: string; separate_reason?: string }): { branch_of: string; branch_name?: string } {
  const branch = { branch_of: patch.branch_of!, ...(patch.branch_name !== undefined ? { branch_name: patch.branch_name } : {}) };
  delete patch.branch_of; delete patch.branch_name;
  if (patch.separate_reason !== undefined && Object.keys(patch).length === 1) delete patch.separate_reason;
  return branch;
}

/**
 * Door 2 (the PATCH route, thread_update branch_of): the join this branch means, or null when it is
 * written as asked. `write` makes it, as merge_into would, after the rest of the call is written; a
 * join the store refuses writes the branch as asked (`branch`), so nothing is lost.
 */
export async function branchOfJoin(x: { taskId: string; threadId: string; under: string; by: ThreadWriter; separate: unknown; turn: () => Promise<ReplyTurn | undefined> }): Promise<{ into: string; write: (branch: () => Promise<OrgThread>) => Promise<{ thread: OrgThread; joined: boolean }> } | null> {
  if (x.by !== `task:${x.taskId}` || namesSeparateWork(x.separate) || !(await followUpJoinsOn())) return null;
  const turn = await x.turn();
  if (!turn) return null;
  const store = await import('./threads-store.js');
  const ask = { taskId: x.taskId, threadId: x.threadId, under: x.under, by: x.by, after: turn.after, separate: false };
  const into = sessionBranchJoins(await store.readThreads(x.taskId), ask);
  if (!into) return null;
  return {
    into: into.id,
    write: async (branch) => {
      try {
        return { thread: await joinFollowUp({ taskId: x.taskId, threadId: x.threadId, into: into.id, by: x.by, door: 'session', turn, sid: turn.sid, when: (cur) => sessionBranchJoins(cur, ask)?.id === into.id }), joined: true };
      } catch (err) {
        log.task.info('follow-up joins: the join was refused, the branch is written as asked', { taskId: x.taskId, threadId: x.threadId, into: into.id, error: err instanceof Error ? err.message : String(err) });
        return { thread: await branch(), joined: false };
      }
    },
  };
}
