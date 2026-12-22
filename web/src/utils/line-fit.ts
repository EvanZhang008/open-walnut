/**
 * An over-budget line kept whole within what the log carries: the browser logger cuts a line's
 * data at LINE_MAX characters (browser-logger.ts MAX_ARGS_LEN, and the server again), and a cut
 * line is no longer JSON, so every field of it is lost to a reader, not just the last ones.
 *
 * Fields are taken off, least telling first, until it fits; the line then names them (`cut`), so a
 * reader knows they were there. Its own numbers (ms, budget, the parts) are never taken.
 */

/** browser-logger.ts MAX_ARGS_LEN (held equal in tests/web/budget-line-frame.test.ts). */
export const LINE_MAX = 1_000;

/** Least telling first. `loafs` loses its frames past the first before it goes whole. */
const DROP_ORDER = ['endedPhases', 'domMutations', 'draws', 'activePhases', 'loafs+', 'listWrite', 'eventTiming', 'loafs', 'page', 'slowCallbacks'] as const;

const size = (v: unknown): number => JSON.stringify(v).length;

export function fitLine(data: Record<string, unknown>, max = LINE_MAX): Record<string, unknown> {
  if (size(data) <= max) return data;
  const out: Record<string, unknown> = { ...data };
  const cut: string[] = [];
  // Room for the `cut` list itself.
  const room = () => size({ ...out, cut: [...cut, 'slowCallbacks'] }) <= max;
  for (const name of DROP_ORDER) {
    if (room()) break;
    if (name === 'loafs+') {
      const frames = out.loafs;
      if (Array.isArray(frames) && frames.length > 1) {
        // The longest one stays.
        out.loafs = [frames.reduce((a: { ms?: number }, b: { ms?: number }) => ((b.ms ?? 0) > (a.ms ?? 0) ? b : a))];
        cut.push('loafs+');
      }
      continue;
    }
    if (name in out) { delete out[name]; cut.push(name); }
  }
  return cut.length ? { ...out, cut } : out;
}
