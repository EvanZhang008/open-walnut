/**
 * Why a thread is in its group, in a few plain words, and which messages of the node there he has not
 * acknowledged: what thread_list and thread_get (and the threads reads they call,
 * thread-group-fields.ts) say beside `group` and `stands` (2026-12-04, the user, of a card that read
 * Working yet sat with the cards for him: he asked for something that says why). Read on each read
 * from the rule that placed it (thread-groups.ts threadGroupWhy) and the one list of what
 * he has not read (unread-here.ts): no second rule, nothing stored, nothing logged. Pure.
 */
import type { GroupWhy, ThreadGroup, WaitReason, WorkReason } from './thread-groups.js';
import type { OrgThread } from './threads-model.js';
import { unreadHere } from './unread-here.js';
import type { ViewMessage, ViewThread } from './thread-view.js';

/** The words of each group no reason names (thread-groups.ts `only`). */
const GROUP_WORDS: Record<ThreadGroup, string> = {
  needs: 'waits on his decision',
  read: 'a result waits for him',
  working: 'being worked on',
  waiting: 'waiting',
  known: 'acknowledged, being placed',
  finished: 'finished, nothing to review',
  done: 'closed',
  archived: 'closed over a day ago',
};

/**
 * The words of each reason for Waiting or Working (thread-groups.ts WAIT_REASONS, WORK_REASONS), short:
 * every row of a thread_list page carries one, and the page holds what fits (ops fitPage), so each
 * byte here is paid 20 times (review 2026-12-05, S3).
 */
const REASON_WORDS: Record<WaitReason | WorkReason, string> = {
  below_not_listed: 'a task below has it, idle',
  snoozed: 'he snoozed it',
  asked_in_task: 'asked in a task',
  below_needs: 'his reply goes to a task below',
  done_task_needs: 'task done: his answer to read',
  result_read: 'result read, nothing at work',
  placed_waiting: 'he placed it in Snoozed',
  placed_closed: 'acknowledged, to close',
  pending: 'handed on, no task working',
  no_one_working: 'says working, nothing works',
  task_working: 'a task of it is working',
  node_working: 'its node works on it',
  placed_working: 'he placed it in WIP',
  still_owed: 'a question of his is still open',
  own_word: 'the node says working',
};

/** The words of a card drawn for him for a box his choice left unread (thread-groups.ts READ_REASONS chose_unread). */
export const CHOSE_UNREAD_WORDS = 'unread from before his choice';

/** "2 answers not acknowledged" (where the work stands is the `stands` beside it, never said twice). */
const unreadWords = (n: number): string => `${n} ${n === 1 ? 'answer' : 'answers'} not acknowledged`;

/** The reason in a few words: an unread reply's count (`unread`: its answers), else its Waiting or Working reason, else its group's words. */
export function groupWhyWords(g: GroupWhy, unread: number): string {
  if (g.why === 'unread_reply') return unreadWords(Math.max(1, unread));
  // The result in: its group's own words, as before the reason had a name (thread-groups.ts READ_REASONS).
  if (g.why === 'result_in') return GROUP_WORDS.read;
  // A box his choice left unread (thread-view.ts choiceLeftUnread): no answer of his to count.
  if (g.why === 'chose_unread') return CHOSE_UNREAD_WORDS;
  return g.why ? REASON_WORDS[g.why] : GROUP_WORDS[g.group];
}

/** At most this many ids in `unread`: a card with more says how many (`unreadTotal`). */
export const UNREAD_IDS_MAX = 5;

/**
 * The ids a read names (the newest UNREAD_IDS_MAX, oldest first), and `unreadTotal` only when it
 * names fewer than there are (review 2026-12-05, S3: an unbounded list cost a thread_list page its
 * rows). Pure.
 */
export function capUnread(ids: readonly string[]): { unread?: string[]; unreadTotal?: number } {
  if (!ids.length) return {};
  return ids.length > UNREAD_IDS_MAX ? { unread: ids.slice(-UNREAD_IDS_MAX), unreadTotal: ids.length } : { unread: [...ids] };
}

/**
 * What a read says of why `t` is in the group `g` put it in: `why` in words, and `unread`, the ids of
 * the messages he has not acknowledged (unread-here.ts: each a reply's id, the newest UNREAD_IDS_MAX, oldest first: capUnread;
 * absent when none), whatever its group (a snoozed card keeps them too). Pure but for the switches that list reads.
 */
export function threadWhy<M extends ViewMessage>(g: GroupWhy, t: ViewThread<M> & { closed?: unknown }, now: number = Date.now()): { why: string; unread?: string[]; unreadTotal?: number } {
  const { read } = unreadHere(t as unknown as OrgThread, now);
  return { why: groupWhyWords(g, read.length), ...capUnread(read.map((x) => x.id)) };
}

/** Every reason has its words (the guard test reads these). */
export const WHY_WORDS = { groups: GROUP_WORDS, reasons: REASON_WORDS } as const;
