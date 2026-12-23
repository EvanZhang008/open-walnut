/**
 * The folder registry as the task store holds it (labels, hidden folders, each folder's project,
 * parent and size), and a re-read that brought nothing new kept as it was.
 *
 * The registry is read again on every socket connect. Each piece is a value of the task context,
 * so a new object for an unchanged registry drew every reader of the context once more for every
 * reconnect (2026-12-11, his data: the task list and the main page drew 16 times in the 15 s after
 * a dropped socket against 7 before). tests/web/reconnect-keeps-unchanged.test.ts.
 */
import type { TaskGroup } from '@/api/tasks';
import type { FolderMeta } from './useTasks';
import { sameMembers } from './useSameSet';

export interface FolderRegistry {
  labels: Record<string, string>;
  hidden: Set<string>;
  meta: Record<string, FolderMeta>;
}

export function folderRegistryOf(groups: readonly TaskGroup[]): FolderRegistry {
  const labels: Record<string, string> = {};
  const hidden = new Set<string>();
  const meta: Record<string, FolderMeta> = {};
  for (const g of groups) {
    labels[g.group_id] = g.label;
    if (g.hidden) hidden.add(g.group_id);
    meta[g.group_id] = {
      project: g.project ?? '',
      ...(g.parent_id ? { parent_id: g.parent_id } : {}),
      memberCount: g.member_ids.length,
    };
  }
  return { labels, hidden, meta };
}

/** `prev` when `next` has the same keys and each value is `same`; else `next`. */
export function keptRecord<T>(prev: Record<string, T>, next: Record<string, T>, same: (a: T, b: T) => boolean): Record<string, T> {
  const keys = Object.keys(next);
  if (keys.length !== Object.keys(prev).length) return next;
  for (const k of keys) {
    if (!Object.hasOwn(prev, k) || !same(prev[k]!, next[k]!)) return next;
  }
  return prev;
}

/** `prev` when it holds exactly the members of `next`; else `next`. */
export function keptSet<T>(prev: Set<T>, next: Set<T>): Set<T> {
  return sameMembers(prev, next) ? prev : next;
}

export function sameFolderMeta(a: FolderMeta, b: FolderMeta): boolean {
  return a.project === b.project && a.parent_id === b.parent_id && a.memberCount === b.memberCount;
}

/** What the task store keeps of a new label map or folder meta: the one held when they say the same (useHeldState's `keep`). */
export const keptLabels = (held: Record<string, string>, next: Record<string, string>) => keptRecord(held, next, Object.is);
export const keptFolderMeta = (held: Record<string, FolderMeta>, next: Record<string, FolderMeta>) => keptRecord(held, next, sameFolderMeta);
