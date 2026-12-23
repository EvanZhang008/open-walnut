/**
 * Which stretches of a transcript the client knows it does NOT hold, by time.
 *
 * A chat often holds a window of its history: the newest rows (older ones wait behind "Load
 * earlier"), and sometimes a hole inside them (hooks/history-gap.ts). What the client draws beside
 * those rows (a sent bubble, a streamed block) leaves the screen once its row is found among them. A
 * row in a stretch that is not loaded is never found, so the bubble or the block stood under the
 * newest row, an old thing in the newest place, until a reload or for good:
 * inc-1790922678361 for bubbles, 2026-12-23 for a reply (a session written outside Walnut past
 * one read: its last streamed reply was drawn below 400 newer rows).
 *
 * THE rule for both: something from before the first loaded row, or from inside a gap, has its place
 * there, so it is not drawn at the end. Position, not proof that it was saved: what is placed so
 * is never deleted, and it shows again when the rows of its time are loaded without it.
 */

/** Rows from `from` (inclusive) up to `to` (exclusive), in ms, are not loaded. */
export interface UnloadedSpan { from: number; to: number }

interface Dated { timestamp?: string }

/** A stretch missing from inside the rows: the rows on either side of it, by time. */
export interface GapSpan { beforeTs?: string; afterTs?: string }

function ms(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? undefined : at;
}

/** When the loaded window begins: its first dated row. Undefined when the rows start at the
 *  transcript's beginning (nothing is above them) or none is dated. */
export function windowHeadMs(rows: readonly Dated[], historyFromStart: boolean): number | undefined {
  if (historyFromStart) return undefined;
  for (const row of rows) {
    const at = ms(row.timestamp);
    if (at !== undefined) return at;
  }
  return undefined;
}

/** The stretches not loaded: above the window's first row, and each gap inside it. */
export function unloadedSpans(rows: readonly Dated[], historyFromStart: boolean, gaps?: readonly GapSpan[]): UnloadedSpan[] {
  const spans: UnloadedSpan[] = [];
  const head = windowHeadMs(rows, historyFromStart);
  if (head !== undefined) spans.push({ from: Number.NEGATIVE_INFINITY, to: head });
  for (const gap of gaps ?? []) {
    const from = ms(gap.beforeTs);
    const to = ms(gap.afterTs);
    if (from !== undefined && to !== undefined) spans.push({ from, to });
  }
  return spans;
}

/** Does this instant fall in a stretch that is not loaded? */
export function isUnloadedAt(at: number, spans: readonly UnloadedSpan[]): boolean {
  return spans.some((s) => at >= s.from && at < s.to);
}
