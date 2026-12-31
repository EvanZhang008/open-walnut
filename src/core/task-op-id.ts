/**
 * The op ids the cloud companion gives its task writes (task-queue.ts), and the task it creates keeps
 * for good as `created_by_op`: the time in 15 digits, then a count. No other place that makes a task mints
 * one of this shape, so it says where a task came from after the ledger row and the task's own marks of
 * that create are gone (offline-merge/made-while-away.ts).
 */

let opSeq = 0;

/** A new id. Lexicographic order is the order they were made in. */
export function mintTaskOpId(): string {
  return `${Date.now().toString().padStart(15, '0')}-${(opSeq++).toString().padStart(4, '0')}`;
}

export function isTaskOpId(id: string): boolean {
  return /^\d{15}-\d{4,}$/.test(id);
}
