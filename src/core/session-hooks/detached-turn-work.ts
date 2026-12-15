/**
 * Turn-end work a session hook starts and does not await: work that already waits in a line of its
 * own with its own bounds (a late end's transcript read, LATE_READS_AT_ONCE per host,
 * org/turn-lines-durable.ts; a card write, CARD_WRITE_HOLD_MS each in its session's queue,
 * sessions/status-thread-carded.ts). The bus never awaits a hook (dispatcher.ts subscribe), so
 * awaiting such work only held the hook's dispatch against its 30 s bound, and every end that waited
 * its turn in a line was logged as a failed hook while its work went on and finished: 2026-12-15
 * 02:07:53Z, a host link came back with 31 late turn ends of 23 sessions in two seconds, and 47 turn
 * ends "timed out" with their filings all written by 02:08:52Z.
 *
 * A failure is logged here, as the dispatcher logged it before, and so is work that ran long
 * (SLOW_MS), so a long line still leaves a row. Guard: tests/core/session-hooks/turn-end-hook-not-held.test.ts.
 */
import { log } from '../../logging/index.js';
import { inFlightSettled, trackInFlight } from '../../utils/in-flight.js';

/** Detached work that ran at least this long is logged when it ends. */
export const SLOW_MS = 60_000;

const running = new Set<Promise<void>>();

export interface TurnWorkOf { what: string; sessionId: string; taskId?: string; traceId?: string }

/**
 * Run `work` now (started in this very call, so the order ends are handed in is kept) and return
 * without waiting for it. Never throws; its outcome is logged.
 */
export function detachTurnWork(of: TurnWorkOf, work: () => Promise<unknown>): void {
  const at = Date.now();
  let started: Promise<unknown>;
  try { started = work(); } catch (err) { started = Promise.reject(err); }
  const ids = { what: of.what, sessionId: of.sessionId, ...(of.taskId ? { taskId: of.taskId } : {}), ...(of.traceId ? { traceId: of.traceId } : {}) };
  trackInFlight(running, Promise.resolve(started).then(() => {
    const ms = Date.now() - at;
    if (ms >= SLOW_MS) log.session.info('turn end: detached work ran long', { ...ids, ms });
  }, (err: unknown) => {
    log.session.warn('turn end: detached work failed', { ...ids, ms: Date.now() - at, error: err instanceof Error ? err.message : String(err) });
  }));
}

/**
 * Every detached work has ended (work detached while this waits included). A filing's work ends
 * once its card write is noted; that write's own apply may still run (status-thread-carded.ts
 * cardsWritten waits for it).
 */
export function detachedTurnWorkSettled(): Promise<void> {
  return inFlightSettled(running);
}

/** How many detached works run now (tests). */
export function detachedTurnWorkRunning(): number {
  return running.size;
}
