/**
 * The idle sweep of the caches that hold parsed transcripts, and what the memory sample says about
 * them.
 *
 * Why (2026-11-30, the live Mac server, 22 minutes between deploys): ten minutes after a start the
 * parsed history held 128 MB in 126 entries and the parsed windows 91 MB in six, almost all read
 * once by a background walker (the server's own local misses that day were 4 to 8 a process
 * lifetime) and then never again; they sat at their budgets until the next restart, while the
 * kernel's pressure level, the only thing that shed them, fired 1 to 4 times a day on a machine
 * whose swap stood at 6.7 of 8 GB. Each cache now lets an entry go once it has not been read for
 * its idle age (session-history.ts, sessions/host-history-reads.ts, history-window-parsed.ts and
 * history-tail-window.ts name theirs and what a miss costs), the entry read last always stays, and
 * a miss is served from the disk copies the caches already keep.
 *
 * Swap use is deliberately not a pressure signal here (memory-signals.ts: it stays near full for
 * hours after the pressure is gone, so on this Mac it would shed all day and keep every other
 * consumer of that signal, the embedding model among them, off all day). Idle age is the bound that
 * does not need the machine's mood.
 *
 * Every 10 minutes the memory sample line carries `historyCaches`: per cache, how many reads found
 * their entry (by how long it had sat unread) and how many entries each way of leaving took, so the
 * idle ages can be tuned on evidence instead of this note's reasoning.
 */
import { describeLruStats } from './budget-lru.js';
import { registerSampleNote } from './observability/memory-ledger.js';

/** How often idle entries are looked for. */
export const IDLE_SWEEP_EVERY_MS = 60_000;

export interface IdleSweepResult { parsed: number; kept: number; windows: number; tail: number }

/** Drop every cache's idle entries now. */
export async function sweepIdleHistoryCaches(now = Date.now()): Promise<IdleSweepResult> {
  const [{ dropIdleHistoryCache }, { dropIdleKeptHostHistory }, { dropIdleParsedWindows }, { dropIdleTailWindows }] = await Promise.all([
    import('./session-history.js'),
    import('./sessions/host-history-reads.js'),
    import('./history-window-parsed.js'),
    import('./history-tail-window.js'),
  ]);
  return {
    parsed: dropIdleHistoryCache(now),
    kept: dropIdleKeptHostHistory(now),
    windows: dropIdleParsedWindows(now),
    tail: dropIdleTailWindows(now),
  };
}

const mb = (chars: number): number => Math.round(chars * 2 / 1048576);

/** What the sample line says: the four caches' sizes and counters, and the kept answers by reader. */
export async function describeHistoryCaches(): Promise<string> {
  const [{ historyCacheStats }, { keptHostHistoryUse }, { parsedWindowsState }, { tailWindowsUse }] = await Promise.all([
    import('./session-history.js'),
    import('./sessions/host-history-reads.js'),
    import('./history-window-parsed.js'),
    import('./history-tail-window.js'),
  ]);
  const parse = historyCacheStats();
  const kept = keptHostHistoryUse();
  const win = parsedWindowsState();
  const tail = tailWindowsUse();
  const byMember = [...kept.byMember].sort((a, b) => b[1].chars - a[1].chars).slice(0, 4)
    .map(([m, t]) => `${m}:${t.entries}/${mb(t.chars)}MB`).join(',');
  return [
    `parse ${parse.entries}/${mb(parse.chars)}MB ${describeLruStats(parse.stats)}`,
    `kept [${byMember}] ${describeLruStats(kept.stats)}`,
    `windows ${win.entries}/${mb(win.chars)}MB ${describeLruStats(win.stats)}`,
    `tail ${tail.entries}/${Math.round(tail.bytes / 1048576)}MB ${describeLruStats(tail.stats)}`,
  ].join(' | ');
}

/** Sweep every IDLE_SWEEP_EVERY_MS and add the sample note. Off in the test runner. Returns the stop. */
export function startHistoryCacheIdleSweep(everyMs = IDLE_SWEEP_EVERY_MS): () => void {
  if (process.env.VITEST) return () => {};
  // The sample note reads synchronously: the last description, refreshed by each sweep.
  let described = '';
  const refresh = (): void => { void describeHistoryCaches().then((d) => { described = d; }).catch(() => {}); };
  const unregister = registerSampleNote('historyCaches', () => described);
  const timer = setInterval(() => {
    void sweepIdleHistoryCaches().catch(() => {});
    refresh();
  }, everyMs);
  timer.unref?.();
  refresh();
  return () => { clearInterval(timer); unregister(); };
}
