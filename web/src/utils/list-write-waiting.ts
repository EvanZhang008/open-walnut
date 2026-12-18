/**
 * A server write of the task list that the page has not shown yet, for a budget's over-budget line
 * (frame-cause.ts): a slow key or click that came while one waited, or right as one was shown,
 * says so.
 *
 * 2026-12-17: the `key over budget` lines of real use named the scheduler's callback and Home's
 * largest components, and nothing in them said whether a list write was being drawn; it took the
 * server's log of the same second to tell. No imports, so any reader can take it.
 */

/** When the oldest write not shown yet came (performance.now()), and when one was last shown. */
let waitingSince: number | null = null;
let shownAt: number | null = null;

/** A server write that changes the list came at `at` (hooks/useTasks.ts). */
export function noteListWriteCame(at: number): void {
  if (waitingSince === null || at < waitingSince) waitingSince = at;
}

/** Every write so far is on the list the page shows. */
export function noteListWriteShown(): void {
  waitingSince = null;
  shownAt = performance.now();
}

/**
 * For a measure that began at `since`: `waiting(<ms>)` when a write still waits to be shown (for
 * how long), `shown` when one was shown since the measure began, null when neither.
 */
export function listWriteSince(since: number): string | null {
  if (waitingSince !== null) return `waiting(${Math.round(performance.now() - waitingSince)}ms)`;
  return shownAt !== null && shownAt >= since ? 'shown' : null;
}

/** Tests only. */
export function resetListWriteForTests(): void {
  waitingSince = null;
  shownAt = null;
}
