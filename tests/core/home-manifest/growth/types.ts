/**
 * What keeps a store under the data home from growing for ever: one statement per entry of
 * src/core/home-manifest/. It lives beside the test, not in src/, because no code that runs
 * reads it: it is a promise about the code, and only the test holds the code to it.
 *
 * Which one to write, after READING every writer and every sweeper of the place:
 *
 *   fixed    small by nature: one settings file, one row per host or per plugin. A row per
 *            session, task, message or day is NOT fixed: those never stop coming.
 *   capped   the code cuts it by itself, with nobody asking, or refuses to write past a limit.
 *            Name the file and the symbol (a function or a constant) that does it. The test checks
 *            that the file still declares it and that some code still uses it. A copy or an index
 *            is capped when the row of a source that is gone goes too: it is as big as its source.
 *   kept     the user's own data, kept on purpose. Never on a rebuildable entry.
 *   open     it grows and nothing limits it today. The list of these ids is pinned in
 *            home-growth.test.ts and may only shrink: give a new store a limit instead.
 *
 * A store with several parts takes the statement of its worst part: `open` if one part grows
 * without a limit, and the line names that part.
 */
export type Growth =
  | { kind: 'fixed'; why: string }
  | { kind: 'capped'; file: string; symbol: string; how: string }
  | { kind: 'kept'; why: string }
  | { kind: 'open'; how: string }

export type GrowthTable = Readonly<Record<string, Growth>>

export const fixed = (why: string): Growth => ({ kind: 'fixed', why })
/** `file` is relative to the repository root; `how` says what is removed and when. */
export const capped = (file: string, symbol: string, how: string): Growth => ({ kind: 'capped', file, symbol, how })
export const kept = (why: string): Growth => ({ kind: 'kept', why })
/** `how` says what writes it and what it grows with. */
export const open = (how: string): Growth => ({ kind: 'open', how })
