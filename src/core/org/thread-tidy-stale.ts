/**
 * A node's pile of answered threads nobody clears (2026-12-10, the user, paraphrased: finished cards
 * still ask for his click; close what clearly changed status or is no longer valid, or combine several
 * into one, and leave open only what matters most). Measured that day on his data: 307 answered cards
 * stood on 70 unfinished tasks, 219 of them on 17 tasks. A node may close its own finished thread with
 * its reason (thread-node-close.ts), but nothing asked it to look at the old ones again.
 *
 * A thread is stale when it is answered, holds an answer he has not reacted to, nothing on it changed
 * for TIDY_STALE_MS (his message, the node's answer, a summary write, any update), and the node may
 * close it as finished (finishedCloseRefusal: never one that waits on his decision or holds a question
 * of his without its answer). One he watches or put aside is his: never stale. The node is asked only
 * while TIDY_STALE_MIN or more stand (a pile, not one result he has not read yet): the ask ends when
 * it closed or merged them down to fewer (a closed one goes to his Done, kept while unread), and a
 * node that leaves several open because he still has to read them hears the one line again with its
 * inventory, never a refusal.
 *
 * Said in the inventory of the threads a node holds (threads-held.ts), which every node that keeps
 * Threads hears; the `threads-tidy` hint is not sent to a session whose threads Walnut keeps from its
 * answers (hints/hint-send.ts threadsTidyFor). Pure.
 */
import { CLOSE_WHY_FIELD, finishedCloseRefusal } from './thread-node-close.js';
import { exchangesOf, sharedAnswers, snoozedNow, watchedNow } from './thread-view.js';
import { isOpen, type OrgThread, type ThreadsFile } from './threads-model.js';

export const TIDY_STALE_MS = 3 * 24 * 3_600_000;
export const TIDY_STALE_MIN = 3;
/** The line names at most this many, the oldest first; the rest as a count. */
export const TIDY_STALE_NAMED = 8;

/** The stale threads of a node, as its inventory says them. */
export interface StalePile { ids: string[]; more: number }

/** Is `t` old enough and unreacted (the close check apart)? Pure. */
export function staleAnswered(t: OrgThread, nowMs: number): boolean {
  if (!isOpen(t) || t.movedTo || t.state !== 'answered' || watchedNow(t) || snoozedNow(t, nowMs)) return false;
  if (!(nowMs - Date.parse(t.updatedAt) >= TIDY_STALE_MS)) return false;
  return exchangesOf(t).some((x) => (x.answer || x.opener) && !x.known);
}

/** The node's stale pile, oldest change first; null under TIDY_STALE_MIN. Pure. */
export function stalePileOf(file: Pick<ThreadsFile, 'taskId' | 'threads'>, nowMs: number): StalePile | null {
  const old = file.threads.filter((t) => staleAnswered(t, nowMs));
  if (old.length < TIDY_STALE_MIN) return null;
  const shared = sharedAnswers(file.threads);
  const stale = old.filter((t) => !finishedCloseRefusal(file, t, `task:${file.taskId}`, shared)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  if (stale.length < TIDY_STALE_MIN) return null;
  return { ids: stale.slice(0, TIDY_STALE_NAMED).map((t) => t.id), more: Math.max(0, stale.length - TIDY_STALE_NAMED) };
}

/** What the inventory asks of a node holding this pile: one line. Pure. */
export function staleLine(p: StalePile): string {
  const days = TIDY_STALE_MS / (24 * 3_600_000);
  return `Tidy: ${p.ids.join(', ')}${p.more ? ` and ${p.more} more` : ''} stood answered ${days} days or more. Close what is over or no longer valid (${CLOSE_WHY_FIELD}), `
    + 'merge those on one subject; leave open only what he still has to read.';
}
