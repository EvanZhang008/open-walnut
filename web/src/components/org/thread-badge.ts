/**
 * What a Threads card says it is: its group (core/org/thread-groups.ts threadGroupOf), in the
 * group's own word, with the group's dot. The badge never has a mapping of its own (2026-11-21, a
 * review on his data: a card in Working kept the orange needs dot and the Answer box, one in
 * Waiting / Snoozed read "Pending", one in Closed read "Moved"): the group the card is drawn under
 * is the word it shows, but for one merged or moved away, which says that and not Done. What it waits on, where it moved or which task asks it is said on the card's
 * own lines under the head (Moved to, Asked in, the Acknowledged line). Pure.
 */
import './reads-nothing-switch';
import { groupLabel, threadGroupWhy, type GroupedThread, type StandsGroup, type ThreadGroup, type WorkingTasks } from '@open-walnut/thread-groups';
import './done-kind-switch';
import './at-work-switch';
import { TRIAGE_LABEL, awaitsTriage } from './thread-triage';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';
import { wentWord } from './went-word';

/** Each group's dot. Only Needs you is a colour that asks for him; Working is the agent's move. */
export const GROUP_DOT: Record<ThreadGroup, string> = {
  needs: 'var(--error, #FF3B30)',
  read: 'var(--fg-muted, #86868B)',
  working: 'var(--success, #34C759)',
  waiting: 'var(--fg-muted, #86868B)',
  known: 'var(--fg-muted, #86868B)',
  finished: 'var(--fg-muted, #86868B)',
  done: 'var(--fg-muted, #86868B)',
  archived: 'var(--fg-muted, #86868B)',
};

/** `stands`: drawn for him for an unread reply, its word where the work stands (threadGroupWhy): nothing on it is a result to close. */
/** `was`: the word it had at his press, whose room `label` keeps while the card is held (ThreadState.tsx). */
export interface ThreadBadge { group: ThreadGroup; label: string; dot: string; stands?: StandsGroup; was?: string; /** Its word is Merged or Moved, whatever status it was left in. */ went?: true }

/** A card's group, word and dot. `listed`: his view lists it now (listedForHim), as groupThreads reads it; `working`: the tasks he reads as Working now (useAtWork) and `node`: the task whose Threads these are, as its list reads them; `shared`: the answers shared among the node's own threads, as its list reads them (nodeShared). Pure. */
export function threadBadge(t: GroupedThread & { forNow?: string }, listed: boolean, now: number, working?: WorkingTasks, node?: string, shared?: ReadonlySet<string>): ThreadBadge {
  const why = threadGroupWhy(t, listed, now, working, node, shared);
  const { group } = why;
  // Drawn for him for a reply he has not read (threads_reply_is_card): its card still reads where the
  // work stands (Working, Waiting), with that group's word and dot, never Done while the work goes on.
  if (why.stands) return { group, label: groupLabel(why.stands), dot: GROUP_DOT[why.stands], stands: why.stands };
  // Drawn under Pending triage (thread-triage.ts): that group's word, a quiet dot; still the agent's move (Working) for every count.
  if (group === 'working' && awaitsTriage(t, now)) return { group, label: TRIAGE_LABEL, dot: 'var(--fg-muted, #86868B)' };
  // Under Needs you beside his decisions (headOf): its own word says this one is his to read.
  if (group === 'read') return { group, label: STATUS5_WORDS.read, dot: GROUP_DOT[group] };
  // Closed here because it lives on elsewhere: Done would say its work ended (2026-12-23, two raters).
  const went = group === 'done' ? wentWord(t) : null;
  if (went) return { group, label: went, dot: GROUP_DOT[group], went: true };
  return { group, label: groupLabel(group), dot: GROUP_DOT[group] };
}

/** A group's own badge: its word and its dot, as threadBadge's last line draws it (a light chat card says its part's state with it). Pure. */
export function groupBadge(group: ThreadGroup): ThreadBadge {
  return { group, label: groupLabel(group), dot: GROUP_DOT[group] };
}
