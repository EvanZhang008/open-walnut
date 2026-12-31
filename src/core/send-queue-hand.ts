/**
 * Who has a banked row in hand: a delivery pass (send-queue-sweep.ts) or a person's change of it
 * (send-queue-change.ts), never both. Both sides ask here; this file imports nothing of the queue.
 */

/** Rows a delivery pass holds now, rows being changed now, and how many changes began. */
const inHand = new Map<string, number>();
const changing = new Set<string>();
let changes = 0;

/** One delivery pass's hold on the row it is working on: one at a time. */
export function rowHand(): { mark: () => number; take: (messageId: string, mark: number) => boolean; release: () => void } {
  let held: string | null = null;
  const release = (): void => {
    if (held === null) return;
    const left = (inHand.get(held) ?? 1) - 1;
    if (left > 0) inHand.set(held, left); else inHand.delete(held);
    held = null;
  };
  return {
    /** Asked right before the row is read. */
    mark: () => { release(); return changes; },
    /** False: the row is being changed, or was since `mark`: what was read may be the old words. */
    take: (messageId, mark) => {
      release();
      if (changing.has(messageId) || changes !== mark) return false;
      held = messageId;
      inHand.set(messageId, (inHand.get(messageId) ?? 0) + 1);
      return true;
    },
    release,
  };
}

/** Hold a row while it is changed; the answer ends the hold. Null: it is being delivered, or changed already. */
export function beginRowChange(messageId: string): (() => void) | null {
  if (inHand.has(messageId) || changing.has(messageId)) return null;
  changing.add(messageId);
  changes++;
  return () => { changing.delete(messageId); };
}
