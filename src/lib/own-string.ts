/**
 * A copy of a string that shares no storage with the text it was cut from.
 *
 * Why (2026-12-06): in the engine this server runs on, `slice`, `substring` and a regex
 * match of more than a few characters share the storage of the string they were cut from.
 * A timestamp of 24 characters cut from a 4 MB transcript window and kept in a long-lived
 * map keeps the whole window alive: a heap snapshot of the Mac server held 298 MB of
 * transcript windows behind 46 such timestamps (session-history-pages.ts's window index),
 * a third of its live heap. `s + ''` or `(' ' + s).slice(1)` still share it; only a string
 * built anew (here through JSON) owns its characters.
 *
 * Use it on a short string kept past the read it came from (a cache, an index, a memo).
 * Not on a long one: the copy costs its length.
 */
export function ownString(s: string): string {
  return JSON.parse(JSON.stringify(s)) as string;
}
