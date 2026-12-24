/**
 * Why a closed thread is closed, in plain words, the same way for every kind (2026-11-29, the user,
 * paraphrased: a merged thread is closed with a clear reason and a link to where it went). One rule
 * for every closed row of a node's Threads (OrgThreads.tsx, MergedThreadRow.tsx): he acknowledged
 * it, it was dropped, it moved to another node, or it was merged into another thread. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import { organizeClosedReason } from '../../../../src/core/org/organize/closed-words';
import { bodyWithoutTitle, sameWords } from './thread-tldr';

/** The reason of a close Walnut made because nothing was left on the thread for him. */
export const SETTLED_REASON = { chat: 'Answered in the chat', day: 'Done, a day passed' } as const;

/** Who could have made a change on this node's threads: the node (its id and name) and the tasks the page knows. `backing`: the node where it may back its own threads (backingNode: an org lead's left out), as its list groups them. */
export interface Writers { name: string; node?: string; backing?: string; tasks?: ReadonlyArray<{ id: string; title: string }> }

/** Who made the change, as the row says it: him, Walnut's own rule, the node by its name, or another task by its title. */
export function whoDid(by: string | undefined, w: Writers): string {
  if (by === 'human') return 'you';
  if (by === 'agent') return 'Walnut';
  const id = by?.startsWith('task:') ? by.slice('task:'.length) : undefined;
  if (!id || id === w.node) return w.name;
  return w.tasks?.find((t) => t.id === id)?.title ?? 'another task';
}

/** The reason, without its time: "You acknowledged it", "Closed by Garden VP", "Dropped by Walnut", "Moved to Seeds", "Merged into \"Fence\" by you" (curly quotes). */
export function closedReason(t: Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto'> & { title?: string }, w: Writers): string {
  const c = t.closed;
  if (!c) return '';
  // The title once on a card (2026-12-19, QA: closed cards drew it twice): a place of the same name is named so, as the
  // Moved to line and the merged record's link name it (OrgThreads.tsx, MergedThreadRow.tsx), and a reason that only says
  // the title again is left out: by the strict body rule (bodyWithoutTitle leaves nothing), never the loose one a reworded
  // question passes (review r1: "Heater stays off overnight in the greenhouse" under "Should the greenhouse heater run
  // overnight?" is the answer, off).
  if (t.mergedInto) return sameWords(t.mergedInto.title, t.title) ? `Merged into the thread of the same name by ${whoDid(t.mergedInto.by, w)}` : `Merged into \u201c${t.mergedInto.title}\u201d by ${whoDid(t.mergedInto.by, w)}`;
  if (t.movedTo) return `Moved to ${sameWords(t.movedTo.title, t.title) ? 'the task of the same name' : t.movedTo.title}`;
  // The Organize key's close action closed it (src/core/org/organize/close.action.ts): it says so, with its one line.
  const organized = organizeClosedReason(c);
  if (organized) return organized;
  // Walnut closed it, nothing being left on it for him (src/core/org/thread-settle.ts).
  if (c.settled === 'chat' || c.settled === 'day') return SETTLED_REASON[c.settled];
  // The node closed it as finished, saying why (src/core/org/thread-node-close.ts), or Walnut did as its task completed
  // (thread-complete-close.ts, "Closed by Walnut: Its task was completed."): its one line, as a placed card's.
  if (c.why && c.by !== 'human' && !(t.title && !bodyWithoutTitle(c.why, t.title).trim())) return `${c.how === 'acked' ? 'Closed' : 'Dropped'} by ${whoDid(c.by, w)}: ${c.why}`;
  // What was left on it when its other messages were taken into a card of their own (threads-model.ts ackReaction).
  if (c.reacted && c.by !== 'human' && c.by !== 'agent') return `Split by ${whoDid(c.by, w)}`;
  // A node's own close reads Closed: Acknowledged names only the group a card waits in (tests/web/thread-state-word-guard.test.ts).
  if (c.how === 'acked') return c.by === 'human' ? 'You acknowledged it' : `Closed by ${whoDid(c.by, w)}`;
  return c.by === 'human' ? 'You dropped it' : `Dropped by ${whoDid(c.by, w)}`;
}
