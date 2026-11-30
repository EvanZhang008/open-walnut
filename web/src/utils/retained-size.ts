/**
 * About how much text a store holds, for the page vitals line: the characters of every string
 * reachable from a value, objects and arrays walked to a node budget so a sample stays cheap.
 *
 * WebKit gives a page no reading of its own heap (no performance.memory), and the Mac app's page
 * grew its WebKit heap by 600 MB in its first hour on 2026-11-30 while its DOM stayed at about
 * 4,000 nodes. The stores that keep chat text (history, streaming blocks, transcripts) say here
 * how much they hold, so a store that keeps growing names itself in the log.
 */

/** Characters of the strings reachable from `value`, walking at most `budget` objects and arrays. */
export function retainedChars(value: unknown, budget = 200_000): number {
  let chars = 0;
  let left = budget;
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') { chars += v.length; continue; }
    if (!v || typeof v !== 'object' || left <= 0 || seen.has(v)) continue;
    seen.add(v);
    left--;
    if (Array.isArray(v)) { for (const x of v) stack.push(x); continue; }
    for (const k in v as Record<string, unknown>) stack.push((v as Record<string, unknown>)[k]);
  }
  return chars;
}

/** The same, in kilobytes of UTF-16 text (two bytes a character), rounded. */
export function retainedKB(value: unknown, budget?: number): number {
  return Math.round((retainedChars(value, budget) * 2) / 1024);
}
