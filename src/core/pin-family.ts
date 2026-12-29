/**
 * A task's family on the pinned board: the subtasks that go where it goes.
 *
 * The rule, one definition for the server's pin writes (task-manager.ts) and the page that
 * draws the move before the server answers (web/src/hooks/useFocusBar.ts): when a task is
 * pinned, unpinned or moved to another tier, every subtask of it that is ON the board
 * (pinned), at every depth and whatever tier it sat in, goes to the same place, a completed
 * one too (its card would otherwise stay behind in the tier its parent left). A subtask
 * that is off the board stays off: a move never pins it. Moving a subtask never moves its
 * parent or its siblings, and a write that leaves the task where it is (the same tier
 * again, a reorder) moves nobody.
 *
 * Moving a parent moves all of its children with it, whatever tier they are in. Until
 * 2026-12-07 a leader taken out of Focus from its row menu left its workers there, and with
 * the leader already off the board a rule that only took the subtasks of its own tier would
 * have left them in Focus on its next move too.
 *
 * Browser-safe: no imports beyond the id rule.
 */

import { matchParentRef } from '../lib/id-ref.js';

export interface PinFamilyRow {
  id: string;
  parent_task_id?: string | null;
  pinned?: boolean;
}

/**
 * The tasks that follow `rootIds` when their pin moves: their pinned subtasks, and those of
 * every subtask under them (reached through unpinned ones too), in walk order, a parent
 * before its own subtasks. Never one of the roots.
 */
export function pinFollowers<T extends PinFamilyRow>(tasks: readonly T[], rootIds: readonly string[]): T[] {
  const byId = new Map<string, T>();
  const byRef = new Map<string, T[]>();
  for (const t of tasks) {
    byId.set(t.id, t);
    const ref = t.parent_task_id;
    if (!ref || ref === t.id) continue;
    const held = byRef.get(ref);
    if (held) held.push(t); else byRef.set(ref, [t]);
  }
  if (byRef.size === 0) return [];
  // A parent reference may be the start of the parent's id (legacy rows): the exact id wins.
  const prefixLengths = [...new Set([...byRef.keys()].map((ref) => ref.length))];
  const childrenOf = (parent: T): T[] => {
    const out = [...(byRef.get(parent.id) ?? [])];
    for (const len of prefixLengths) {
      if (len >= parent.id.length) continue;
      const ref = parent.id.slice(0, len);
      if (byId.has(ref)) continue;
      for (const child of byRef.get(ref) ?? []) {
        if (matchParentRef(tasks, child) === parent) out.push(child);
      }
    }
    return out;
  };

  // `seen` ends a loop of parents, and keeps a root that is under another root out of the
  // followers (its own subtasks are walked from it).
  const seen = new Set(rootIds);
  const followers: T[] = [];
  for (const rootId of rootIds) {
    const root = byId.get(rootId);
    if (!root) continue;
    const stack = childrenOf(root).reverse();
    while (stack.length > 0) {
      const task = stack.pop()!;
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      if (task.pinned) followers.push(task);
      stack.push(...childrenOf(task).reverse());
    }
  }
  return followers;
}
