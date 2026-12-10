/**
 * The quiet kind of `org-threads:changed` (experiment reply_turn_threads): a write that only put a
 * turn's marks on threads its card lines named (core/org/turn-wrote.ts markTurnLines). Nothing a card
 * shows changed, so a listener that reads no mark skips it; the event still names the session
 * (`wroteBy`), so its open chat reads its rows again (web useTurnWroteRefresh). Every listener of
 * the event is classified: tests/core/org/org-threads-changed-readers-guard.test.ts. Pure, import-free: the
 * server and the web read it.
 */
export const THREADS_MARKED = 'marked' as const;

/** Is this change event a mark-only write (THREADS_MARKED)? Pure. */
export function marksOnly(data: unknown): boolean {
  return (data as { kind?: unknown } | null | undefined)?.kind === THREADS_MARKED;
}
