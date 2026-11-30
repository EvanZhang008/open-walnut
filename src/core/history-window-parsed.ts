/**
 * Parsed older-history windows of a transcript too large for the full read, kept by the bytes
 * they were parsed from (session-history.ts readSessionHistoryRangeHere). The window's text is
 * kept already (jsonl-window.ts); its parse was not, so every older page parsed its 4 MB windows
 * again. 2026-11-24: one caller paged one 60 MB session back in time slices 635 times in an hour,
 * each page parsing up to four windows, and its parses were in the server's 5.7 GB burst.
 *
 * A window of one file incarnation (host, path, epoch) between fixed offsets is the same bytes
 * however the file grows, so its parse is too; the key also carries the injected lines merged
 * into it. Readers get their own array (the message rows are shared, read only).
 */
import { BudgetLru } from './budget-lru.js';
import { registerMemoryHolder } from './observability/memory-ledger.js';
import type { SessionHistoryMessage } from './session-history.js';

/** Source text the kept parses come from, at most: a parse holds a few times its text. */
const KEPT_PARSED_MAX_CHARS = 24 * 1024 * 1024;
/**
 * A window nobody read for this long goes. Reuse is a burst (one caller paging one session back
 * through its windows, up to four per page: 635 pages in an hour on 2026-11-24), so a window idle
 * for minutes is not part of one; its miss is a re-parse of 4 MB of text that jsonl-window.ts
 * still holds. Measured 2026-11-30: 91 MB of parsed windows sat in a server 20 minutes old.
 */
export const PARSED_WINDOW_IDLE_MS = 5 * 60_000;

/** Memory pressure keeps a quarter of the budget (about one window); the newest window stays whatever its size. */
const SHED_DIVISOR = 4;

const kept = new BudgetLru<readonly SessionHistoryMessage[]>();
let budget = KEPT_PARSED_MAX_CHARS;

export function parsedWindowKey(file: string, start: number, stop: number, injected: readonly string[]): string {
  const tail = injected.length ? `${injected.length}:${injected[injected.length - 1]!.length}:${injected.reduce((n, l) => n + l.length, 0)}` : '0';
  return `${file}\u0000${start}\u0000${stop}\u0000${tail}`;
}

/** The kept parse of this window, as a new array; undefined when none. */
export function keptParsedWindow(key: string): SessionHistoryMessage[] | undefined {
  const hit = kept.get(key);
  return hit ? [...hit] : undefined;
}

export function keepParsedWindow(key: string, messages: readonly SessionHistoryMessage[], chars: number): void {
  kept.delete(key);
  if (chars > KEPT_PARSED_MAX_CHARS) return;
  kept.set(key, [...messages], chars);
  kept.fit(budget);
}

/** Memory pressure (session-history.ts setHistoryCacheShedding): a quarter of the budget, the newest stays. */
export function setParsedWindowsShedding(shedding: boolean): number {
  budget = shedding ? Math.floor(KEPT_PARSED_MAX_CHARS / SHED_DIVISOR) : KEPT_PARSED_MAX_CHARS;
  return kept.fit(budget, 0, 'shed');
}

/** Drop the windows nobody read for PARSED_WINDOW_IDLE_MS (the newest stays). */
export function dropIdleParsedWindows(now = Date.now()): number {
  return kept.dropIdle(() => PARSED_WINDOW_IDLE_MS, now);
}

export function parsedWindowsState(): { entries: number; chars: number; stats: typeof kept.stats } {
  return { entries: kept.size, chars: kept.chars, stats: kept.stats };
}

/** Tests only. */
export function _resetParsedWindowsForTests(): void {
  kept.clear();
  budget = KEPT_PARSED_MAX_CHARS;
}

registerMemoryHolder({
  name: 'history-window.parsed',
  budgetBytes: 96 * 1024 * 1024,
  // A parse holds about twice its source text in strings, counted as UTF-16.
  read: () => ({ entries: kept.size, chars: kept.chars * 2 }),
});
