/**
 * Why a thread is in its group, in a few plain words, and which of his messages have answers he has
 * not acknowledged: what thread_list and thread_get (and the threads reads they call,
 * thread-group-fields.ts) say beside `group` and `stands` (2026-12-04, the user, of a card that read
 * Working yet sat with the cards for him: he asked for something that says why). Read on each read
 * from the rule that placed it (thread-groups.ts threadGroupWhy) and the one reading of an unread
 * reply (thread-view.ts unreadReplies): no second rule, nothing stored, nothing logged. Pure.
 */
import type { GroupWhy, ThreadGroup, WaitReason, WorkReason } from './thread-groups.js';
import { unreadReplies, type ViewMessage, type ViewThread } from './thread-view.js';

/** The words of each group no reason names (thread-groups.ts `only`). */
const GROUP_WORDS: Record<ThreadGroup, string> = {
  needs: 'a question or decision waits on him',
  read: 'a result waits on the card for him',
  working: 'being worked on',
  waiting: 'waiting',
  known: 'he acknowledged it; being placed',
  finished: 'finished, nothing to review',
  done: 'closed',
  archived: 'closed over a day ago',
};

/** The words of each reason for Waiting or Working (thread-groups.ts WAIT_REASONS, WORK_REASONS), short. */
const REASON_WORDS: Record<WaitReason | WorkReason, string> = {
  below_not_listed: 'a task below has it, nothing at work',
  snoozed: 'he snoozed it',
  asked_in_task: 'its decision is asked in a task',
  below_needs: 'his reply is on its way to a task below',
  result_read: 'result already read, nothing at work',
  placed_waiting: 'placed in Waiting after his Acknowledge',
  placed_closed: 'acknowledged, to be closed, nothing at work',
  pending: 'handed on, no task of it working',
  no_one_working: 'says working, but nothing of it is working',
  task_working: 'a task of it is working',
  node_working: 'its node is working on it',
  placed_working: 'placed in Working after his Acknowledge',
  own_word: 'the node says it is working on it',
};

/** "2 answers not acknowledged", with where the work stands when the card reads that word. */
function unreadWords(n: number, stands?: string): string {
  const head = `${n} ${n === 1 ? 'answer' : 'answers'} not acknowledged`;
  return stands ? `${head} (its work: ${stands})` : head;
}

/** The reason in a few words: an unread reply's count (`unread`: its answers), else its Waiting or Working reason, else its group's words. */
export function groupWhyWords(g: GroupWhy, unread: number): string {
  if (g.why === 'unread_reply') return unreadWords(Math.max(1, unread), g.stands);
  return g.why ? REASON_WORDS[g.why] : GROUP_WORDS[g.group];
}

/**
 * What a read says of why `t` is in the group `g` put it in: `why` in words, and `unread`, the ids of
 * his messages whose answer he has not acknowledged (each unread exchange's messages that carry it,
 * oldest first; absent when none), whatever its group (a snoozed card keeps them too). Pure but for
 * the switch unreadReplies reads.
 */
export function threadWhy<M extends ViewMessage>(g: GroupWhy, t: ViewThread<M> & { closed?: unknown }, now: number = Date.now()): { why: string; unread?: string[] } {
  const xs = unreadReplies(t, {}, now);
  const unread = xs.flatMap((x) => x.messages.filter((m) => m.answer).map((m) => m.id));
  return { why: groupWhyWords(g, xs.length), ...(unread.length ? { unread } : {}) };
}

/** Every reason has its words (the guard test reads these). */
export const WHY_WORDS = { groups: GROUP_WORDS, reasons: REASON_WORDS } as const;
