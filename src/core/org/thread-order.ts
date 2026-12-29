/**
 * The order a node's threads are served in, and the page puts them in when a write's answer comes, so the read
 * after it moves nothing (web useOrgThreads.ts). Pure, browser-safe: no import.
 */

/** Open threads first (newest change first), then closed ones (newest close first). */
export function sortedThreads<T extends { updatedAt: string; closed?: { at: string } | undefined }>(threads: readonly T[]): T[] {
  const open = threads.filter((t) => !t.closed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const closed = threads.filter((t) => !!t.closed).sort((a, b) => b.closed!.at.localeCompare(a.closed!.at));
  return [...open, ...closed];
}

/** The threads of tasks below, as a node's list serves them: newest change first (thread-popup.ts). */
export function newestChangeFirst<T extends { updatedAt: string }>(threads: readonly T[]): T[] {
  return [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Of two copies of ONE thread, `a` was stored after `b`: which of them is the newer read. Never an order of a
 * list: his lists go by changedForHimAt (thread-view.ts; tests/core/org/thread-order-changed.test.ts).
 */
export const storedLater = (a: { updatedAt: string }, b: { updatedAt: string }): boolean => a.updatedAt > b.updatedAt;
