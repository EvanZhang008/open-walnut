/**
 * A message of his on a thread with no reply (2026-11-08, the user, twice in an hour on cards that kept
 * the node's old summary after he had written: "Walnut needs to make sure it doesn't happen"). When a
 * node that keeps Threads ends a turn while his last message on an open thread has no reply
 * (thread-reply-standing.ts: no answer filed after it and no summary written since), its Stop hook
 * answers block with those threads named, the way a request it has not answered is
 * (unanswered-at-stop.ts). Once per turn (the hook's own `stop_hook_active`), and one thread is named
 * for one message of his at most MAX_UNREPLIED_NUDGES times. Never throws. That is all it asks: an
 * answered thread he may have read is the node's own to keep (2026-12-23, the user: one reminder for
 * "he wrote and got no answer", no pile of nags).
 *
 * The owed-message reminder (sessions/user-asks.ts) does not stand in for it: a lead's messages are
 * filed on its Threads, never there (filesUserAsks).
 *
 * With threads_kept_by_walnut on (threads-kept.ts) nothing is asked: the status question at the
 * turn's end keeps the summaries (sessions/status-threads.ts). With threads_reply_tag on, a session
 * that says where its threads stand with card lines (reply-card.ts tagsReplies) is never held here
 * either: the check of its lines names the one this turn left out (reply-card-stop.ts).
 * tests/core/org/stop-checks-guard.test.ts lists every check the Stop hook runs.
 */
import { snoozedNow } from './thread-view.js';
import { hisLastAt, hisLastUnanswered } from './thread-reply-standing.js';
import { boxAskWaits } from './reads-nothing.js';
import type { OrgThread } from './threads-model.js';
import { keepsThreads } from './keeps-threads.js';

export const MAX_UNREPLIED_NUDGES = 2;
const nudged = new Map<string, number>();


/** The open threads whose last message of his has no reply. Pure. */
export function unrepliedThreads(threads: readonly OrgThread[], nowMs: number): OrgThread[] {
  // A pending card one box of which still owes his new question (reads-nothing.ts boxAskWaits) owes its reply too.
  return threads.filter((t) => !t.closed && (t.state !== 'pending' || boxAskWaits(t)) && !snoozedNow(t, nowMs) && hisLastUnanswered(t));
}

export function unrepliedReason(threads: readonly OrgThread[]): string {
  const lines = threads.map((t) => `- ${t.id} ${JSON.stringify(t.title)}: his message ${hisLastAt(t)}`);
  return 'Walnut: before this turn ends, his last message on each of these Threads has no reply on it:\n'
    + `${lines.join('\n')}\n`
    + 'Answer each on its thread now (thread_update reply, with its state), or state snoozed for one that only went to a team.';
}

export async function unrepliedAtStop(callerSid: string | undefined, nowMs = Date.now()): Promise<{ reason: string; threads: string[] } | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return null;
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return null;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const taskId = (await getSessionByClaudeId(sid).catch(() => null))?.taskId;
    if (!taskId) return null;
    const { listTasksByIds } = await import('../task-manager.js');
    const task = (await listTasksByIds([taskId]).catch(() => []))[0];
    if (!task || !keepsThreads(task) || task.phase === 'COMPLETE') return null;
    // Walnut keeps the threads from the status answer at this turn's end (threads-kept.ts): no write
    // is held for, unless its last status ask failed (then this turn's summary is the node's).
    const { threadsKeptNow } = await import('./threads-kept.js');
    if (threadsKeptNow() && await (await import('../sessions/status-question.js')).statusKeepsThreads(sid)) return null;
    // Its card lines keep them (the header): nothing here is asked with a thread_update.
    if ((await import('./reply-card.js')).tagsReplies(task)) return null;
    const { readThreads } = await import('./threads-store.js');
    const threads = (await readThreads(taskId)).threads;
    const waits = unrepliedThreads(threads, nowMs)
      .filter((t) => (nudged.get(`${taskId}:${t.id}:${hisLastAt(t)}`) ?? 0) < MAX_UNREPLIED_NUDGES)
      .slice(0, 8);
    for (const t of waits) {
      const key = `${taskId}:${t.id}:${hisLastAt(t)}`;
      nudged.set(key, (nudged.get(key) ?? 0) + 1);
    }
    // A long-running server: forget the oldest names.
    while (nudged.size > 2000) nudged.delete(nudged.keys().next().value as string);
    return waits.length ? { reason: unrepliedReason(waits), threads: waits.map((t) => t.id) } : null;
  } catch {
    return null;
  }
}
