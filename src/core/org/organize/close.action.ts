/**
 * Organize, "Close threads you have seen": the threads whose every reply he has seen and that wait on
 * no one, whose agent is asked to close the ones that are over (thread_update close "acked", with no
 * close_why: a close with a reason ends his words answered elsewhere, and would go over a decision that
 * came on the card since). Whether a matter is over is the agent's to judge.
 *
 * Asked about: open, not moved away, not watched, not snoozed, nothing on it he has not seen
 * (thread-status5.ts holdsForHim), nothing on it waiting on him (thread-settle.ts waitsOnHim, with what
 * the node's view adds) or on his decision, no question of his still owed an answer
 * (thread-answer-ack.ts owesHim), not one he opened again himself with nothing said since, and its
 * state answered (a finished thread is answered). A card that got an answer or a decision since the
 * press is held by the close itself (thread-owed.ts).
 *
 * A close this action made by itself (until 2026-12-28: `settled: 'organize'`) still reads as one
 * (closed-words.ts, thread-closed-by.ts) and is reopened on its card.
 */
import { owesHim } from '../thread-answer-ack.js';
import { doneKind } from '../thread-done-kind.js';
import { openedByHim } from '../thread-closed-by.js';
import { waitsOnHim } from '../thread-settle.js';
import { snoozedNow, watchedNow } from '../thread-view.js';
import type { OrgThread, ThreadsFile } from '../threads-model.js';
import { decisionHold, type GuardContext } from './guards.js';
import { NEVER_ALWAYS, type OrganizeAction } from './types.js';

/** Why a thread is not asked about, one per condition. */
export const CLOSE_STAYS = ['closed', 'moved', 'watched', 'snoozed', 'unseen', 'decision', 'waits', 'owed', 'reopened', 'state'] as const;
export type CloseStay = typeof CLOSE_STAYS[number];

export const CLOSE_PROMPT_DEFAULT = [
  'He has read every reply on the cards below and nothing on them waits on him. Close each one whose matter is over.',
  'Keep one open when something is still to come (work promised and not reported done, a date ahead), when a reply came on it since, or when you are not sure.',
].join(' ');

/** Why `t` stays out of the request, or null when its agent may be asked to close it. Pure but for the card's switches. */
export function closeStay(t: OrgThread, file: Pick<ThreadsFile, 'taskId' | 'threads'>, ctx: GuardContext): CloseStay | null {
  if (t.closed) return 'closed';
  if (t.movedTo) return 'moved';
  if (watchedNow(t)) return 'watched';
  if (snoozedNow(t, ctx.now)) return 'snoozed';
  if (decisionHold(t, file, ctx)) return 'decision';
  const waits = waitsOnHim(t, file as ThreadsFile, { now: ctx.now, ...(ctx.tasks ? { tasks: ctx.tasks } : {}), ...(ctx.extras ? { extras: ctx.extras } : {}) });
  if (waits) return waits === 'unread' ? 'unseen' : 'waits';
  if (owesHim(t)) return 'owed';
  if (openedByHim(t)) return 'reopened';
  // A finished thread (thread-done-kind.ts) stands answered too: the state is the one check.
  if (t.state !== 'answered' && !doneKind(t)) return 'state';
  return null;
}

export const closeAction: OrganizeAction = {
  id: 'close',
  name: 'Close threads you have seen',
  line: 'Ask each agent to close the cards that are over, among those you have read and that wait on no one.',
  promptDefault: CLOSE_PROMPT_DEFAULT,
  how: 'Call: thread_update {"id":"<th-...>","close":"acked"}. One you keep because something is still to come: say what in its latest, with state "wip" or "snoozed", else it closes by itself at the end of a turn.',
  never: [...NEVER_ALWAYS, 'Asked about only when you have read every reply on it. Never one you watch or snoozed.', 'A decision that waits on you, or a question of yours with no answer, is never closed by this.'],
  cards(file, ctx) {
    return file.threads.filter((t) => closeStay(t, file, ctx) === null).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  },
};
