/**
 * What the calendar's op throws for an action that did not finish.
 *
 * The op used to turn the tool's `Error...` answer into a bare throw, which every client reads as
 * `internal` and real use counts as a thrown error, a fault of the plugin's own (2026-12-09: three
 * calendar_query calls that put a time in `from` rang a watch at 16.7% failures). A refusal now
 * throws with its status and code (lib/coded-refusal.ts), as the plugin contract asks
 * (docs/reference/plugin-development.md, "Refuse with a status and a code").
 */
import { codedRefusalOf, refusal } from '../../lib/coded-refusal.js';
import { calendarDoorRefusal, calendarErrorCode, calendarErrorStatus, calendarErrorWords } from './errors.js';

/**
 * An error that already carries its status and code (the calendar's own argument check, a core
 * call inside an action) goes as it is. A helper's refusal is its own 4xx under its code in snake
 * case. What the route answers 503, a calendar this box does not run now, is a 501 when this box
 * never does it (a follower, not a Mac, a copy of the person's data) and a 409 when it passes (a
 * calendar turned off or not set up yet, a leader switch under way). Anything else stays a fault, in
 * its own words and code.
 */
export function calendarOpError(err: unknown): Error {
  if (err instanceof Error && codedRefusalOf(err)) return err;
  const door = calendarDoorRefusal(err);
  if (door) return refusal(snake(door.code), door.message, BY_DESIGN.has(door.code) ? 501 : 409);
  const code = calendarErrorCode(err);
  if (!code) return err instanceof Error ? err : new Error(String(err));
  const status = calendarErrorStatus(code);
  const words = calendarErrorWords(err, code);
  if (status < 500) return refusal(snake(code), words, status);
  if (status === 503) return refusal(snake(code), words, BY_DESIGN.has(code) ? 501 : 409);
  return new Error(`${words} (${code})`);
}

/** What this box never does, whatever the person sets: the one 501 a coded refusal takes. */
const BY_DESIGN: ReadonlySet<string> = new Set(['cloud', 'unsupported-platform', 'isolated']);

const snake = (code: string): string => code.replace(/-/g, '_');
