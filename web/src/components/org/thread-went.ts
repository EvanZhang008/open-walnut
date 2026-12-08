/**
 * Where the node took a card he was reading, for a Threads list's close motion (leave-motion-stay.ts):
 * merged into another thread, closed, or moved to another group, read from the node's rows and the
 * groups as the list draws them now. A thread gone from the list, or drawn in the group it left,
 * has nothing to say: it plays the plain leave.
 */
import { useMemo } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { groupLabel, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { CLOSED_WORD, MERGED_WORD, MOVED_WORD } from './stay-words';
import type { Went, WentOf } from './leave-motion-stay';

/** Where `t` went from group `from`, by `now` (the group each thread is drawn in now); `show` takes him to a thread there. Pure. */
export function wentOf(t: OrgThread | undefined, from: string | null, now: ReadonlyMap<string, ThreadGroup>, show: (id: string, group: ThreadGroup | null) => void): Went | null {
  if (!t) return null;
  if (t.mergedInto) { const into = t.mergedInto; return { word: MERGED_WORD, name: into.title, show: () => show(into.id, now.get(into.id) ?? null) }; }
  if (t.closed) return { word: CLOSED_WORD };
  const to = now.get(t.id);
  if (!to || !from || to === from) return null;
  return { word: MOVED_WORD, name: groupLabel(to), show: () => show(t.id, to) };
}

/**
 * The list's resolver (null: none, the stays are off). One identity while the stays are on; it reads
 * the latest committed rows (useLeanCallback), declared before the list's leave motion so a card that
 * goes is read against the rows of the commit that took it.
 */
export function useWentOf(groups: Readonly<Record<ThreadGroup, readonly OrgThread[]>> | null, all: readonly OrgThread[] | null, show: (id: string, group: ThreadGroup | null) => void): WentOf | null {
  const at = useMemo(() => {
    const m = new Map<string, ThreadGroup>();
    if (groups) for (const g of Object.keys(groups) as ThreadGroup[]) for (const t of groups[g]) m.set(t.id, g);
    return m;
  }, [groups]);
  const resolve = useLeanCallback<WentOf>((id, from) => wentOf(all?.find((t) => t.id === id), from, at, show), []);
  return groups !== null ? resolve : null;
}
