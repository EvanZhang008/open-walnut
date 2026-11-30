/**
 * Why a closed thread is closed, in plain words, the same way for every kind (2026-11-29, the user,
 * paraphrased: a merged thread is closed with a clear reason and a link to where it went). One rule
 * for every closed row of a node's Threads (OrgThreads.tsx, MergedThreadRow.tsx): he acknowledged
 * it, it was dropped, it moved to another node, or it was merged into another thread. Pure.
 */
import type { OrgThread } from '@/api/org-threads';

/** Who made the change, as the row says it: him, Walnut's own rule, or the node (by its name). */
export function whoDid(by: string | undefined, name: string): string {
  if (by === 'human') return 'you';
  if (by === 'agent') return 'Walnut';
  return name;
}

/** The reason, without its time: "You acknowledged it", "Closed by Garden VP", "Dropped by Walnut", "Moved to Seeds", "Merged into \"Fence\" by you" (curly quotes). */
export function closedReason(t: Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto'>, name: string): string {
  const c = t.closed;
  if (!c) return '';
  if (t.mergedInto) return `Merged into \u201c${t.mergedInto.title}\u201d by ${whoDid(t.mergedInto.by, name)}`;
  if (t.movedTo) return `Moved to ${t.movedTo.title}`;
  // A node's own close reads Closed: Acknowledged names only the group a card waits in (tests/web/thread-state-word-guard.test.ts).
  if (c.how === 'acked') return c.by === 'human' ? 'You acknowledged it' : `Closed by ${whoDid(c.by, name)}`;
  return c.by === 'human' ? 'You dropped it' : `Dropped by ${whoDid(c.by, name)}`;
}
