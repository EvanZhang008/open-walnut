import type { FocusTier } from '@/api/focus';

/**
 * Putting a pin move back (TaskUndoContext's pin, unpin and tier Undo).
 *
 * A move takes the task's pinned subtasks along (core/pin-family.ts), each from the tier it
 * sat in. Its Undo cannot be the opposite move: that would take every pinned subtask to the
 * parent's old tier, also one that sat elsewhere. So the snapshot keeps each task's own
 * place, and the Undo is one exact write per place (`POST /api/focus/batch { family: false }`)
 * and then one reorder that puts the moved tasks back at their old places among the pins.
 */

/** Where a pin was before a write. A snapshot kept by an older page has no family, and no
 *  order when the task was unpinned. */
export interface PinSnapshot {
  pinned: boolean;
  tier?: FocusTier;
  order?: string[];
  /** The pinned subtasks that were about to move with it, each with the tier it sat in. */
  family?: { id: string; tier: FocusTier }[];
}

/** One exact write of an Undo: these tasks back to this tier (null: off the board). */
export interface PinRestoreWrite { tier: FocusTier | null; ids: string[] }

/**
 * The exact writes that put a task and its family back, the task's own first. `canRestore`
 * says no for a task that cannot go back: one that is off the board now and completed is
 * never pinned again.
 */
export function pinRestoreWrites(id: string, snap: PinSnapshot, canRestore: (taskId: string) => boolean): PinRestoreWrite[] {
  const writes: PinRestoreWrite[] = [];
  const put = (tier: FocusTier | null, taskId: string) => {
    if (!canRestore(taskId)) return;
    const write = writes.find((w) => w.tier === tier);
    if (write) write.ids.push(taskId); else writes.push({ tier, ids: [taskId] });
  };
  put(snap.pinned ? snap.tier ?? 'satellite' : null, id);
  for (const member of snap.family ?? []) put(member.tier, member.id);
  return writes;
}

/**
 * The pinned order after an Undo: the pins as they are now (others may have moved since),
 * with the task and its family back at the places they had in the snapshot. Null when the
 * snapshot holds no order to go back to, or none of them is pinned now.
 */
export function pinRestoreOrder(id: string, snap: PinSnapshot, pinnedNow: readonly string[]): string[] | null {
  const order = snap.order ?? [];
  const moved = new Set([id, ...(snap.family ?? []).map((member) => member.id)]);
  const back = order.filter((taskId) => moved.has(taskId) && pinnedNow.includes(taskId));
  if (back.length === 0) return null;
  const now = pinnedNow.filter((taskId) => !back.includes(taskId));
  // Ascending old places, so each lands where it was among the ones already put back.
  for (const taskId of back) now.splice(Math.min(order.indexOf(taskId), now.length), 0, taskId);
  return now;
}
