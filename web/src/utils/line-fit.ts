/**
 * An over-budget line kept whole within what the log carries: the browser logger cuts a line's
 * data at LINE_MAX characters (browser-logger.ts MAX_ARGS_LEN, and the server again), and a cut
 * line is no longer JSON, so every field of it is lost to a reader, not just the last ones.
 *
 * Least telling first, until it fits: a list is first cut to its few longest items, then fields go
 * whole; the line then names what it lost (`dropped`; not `cut`, which a click line uses for a click
 * cut short by the next one). Its own numbers are never taken. A line still too long after all of
 * that (fields of its own, a page switch's) keeps only its numbers, with `dropped: 'all'`.
 */

/** browser-logger.ts MAX_ARGS_LEN (held equal in tests/web/budget-line-frame.test.ts). */
export const LINE_MAX = 1_000;

/** The longest few items a list keeps before it goes whole. */
const KEEP_ITEMS = 2;
/** What the page handled is a few items already, the longest named first: its longest alone. */
const KEEP_ONE: ReadonlySet<string> = new Set(['afterTimers', 'apiAnswers', 'wsEvents']);

/**
 * Least telling first. `x+`: list x cut to its longest items (by `ms`, or the number in its text);
 * `x++`: to its longest alone, the long frame the rest of the line is about, before the list goes
 * whole; a small field that tells much (eventTiming) goes after a big one (loafs).
 */
export const DROP_ORDER = ['endedPhases', 'domMutations', 'draws', 'activePhases+', 'slowCallbacks+', 'loafs+', 'afterTimers+', 'apiAnswers+', 'wsEvents+', 'activePhases', 'listWrite', 'loafs++', 'loafs', 'eventTiming', 'page', 'afterTimers', 'apiAnswers', 'wsEvents', 'slowCallbacks'] as const;

const size = (v: unknown): number => JSON.stringify(v).length;

/** An item's weight: a long frame's ms, or the ms in a callback's or phase's text (`name (42ms)`, `name(+40ms)`). */
function weight(item: unknown): number {
  if (item && typeof item === 'object' && typeof (item as { ms?: unknown }).ms === 'number') return (item as { ms: number }).ms;
  const m = typeof item === 'string' ? /\(\+?(\d+)ms\)\s*$/.exec(item) : null;
  return m ? Number(m[1]) : 0;
}

/** The longest few, in their order. */
function longest(list: unknown[], few: number): unknown[] {
  const keep = new Set([...list].sort((a, b) => weight(b) - weight(a)).slice(0, few));
  return list.filter((x) => keep.has(x));
}

export function fitLine(data: Record<string, unknown>, max = LINE_MAX): Record<string, unknown> {
  if (size(data) <= max) return data;
  const out: Record<string, unknown> = { ...data };
  const dropped: string[] = [];
  // Room for the `dropped` list itself.
  const room = () => size({ ...out, dropped: [...dropped, 'slowCallbacks+'] }) <= max;
  for (const name of DROP_ORDER) {
    if (room()) break;
    const cut = /\+{1,2}$/.exec(name)?.[0];
    if (cut) {
      const field = name.slice(0, -cut.length);
      const list = out[field];
      const few = cut === '++' || KEEP_ONE.has(field) ? 1 : KEEP_ITEMS;
      if (Array.isArray(list) && list.length > few) { out[field] = longest(list, few); dropped.push(name); }
      continue;
    }
    if (name in out) { delete out[name]; dropped.push(name); }
  }
  const fitted = dropped.length ? { ...out, dropped } : out;
  if (size(fitted) <= max) return fitted;
  // Still too long: its numbers alone (and its parts and steps, which are numbers too).
  const numbers = (v: unknown) => typeof v === 'number'
    || (!!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'number'));
  return { ...Object.fromEntries(Object.entries(data).filter(([, v]) => numbers(v))), dropped: 'all' };
}
