/**
 * What the calendar refuses and how each door answers it: one table of the helper's codes, read by
 * the routes (routes.ts errorReply), the op (op-errors.ts) and the tool's text (tools.ts errText).
 *
 * A leaf module: of the calendar's own it imports only api.ts (the helper code), so every door reads
 * it without a cycle.
 */
import { doorRefusalMessage, isIsolationRefusal, isPermitRefusal } from '../../core/leader/switch/doors.js';
import { calendarErrorCode } from './api.js';

/**
 * An argument the calendar's own check refused: the caller's to fix. It carries its status and
 * code (lib/coded-refusal.ts), so the op answers it as a bad argument; the tool as `Error: <words>`.
 * 2026-12-09: three calendar_query calls with a time in `from` read as thrown errors.
 */
export class CalendarArgumentError extends Error {
  override name = 'CalendarArgumentError';
  readonly status = 400;
  readonly code = 'usage';
}

/**
 * The HTTP status of each helper code (core/calendar/helper-error.ts; the EventKit helper's own
 * codes arrive as its JSON names them). 4xx: the caller's or the person's to act on. 503: a
 * calendar this box does not run now (off, not set up, not a Mac, a follower). A code not here is
 * a fault (502), and tests/integrations/calendar-op-refusals.test.ts fails on a code thrown in
 * src/ that is neither here nor in CALENDAR_FAULT_CODES.
 */
export const CALENDAR_ERROR_STATUS: Readonly<Record<string, number>> = {
  'not-found': 404,
  'no-calendar': 404,
  usage: 400,
  'human-approval-required': 403,
  'approval-canceled': 403,
  'permission-denied': 403,
  readonly: 409,
  conflict: 409,
  // A sign-in that ended or a saved password the provider refused: the person signs in again.
  'needs-sign-in': 409,
  'auth-failed': 409,
  disabled: 503,
  'not-configured': 503,
  'unsupported-platform': 503,
  cloud: 503,
};

/** Codes that are the calendar's own failure: a read or a helper that did not answer. */
export const CALENDAR_FAULT_CODES: readonly string[] = ['fetch-error'];

export function calendarErrorStatus(code: string): number {
  return CALENDAR_ERROR_STATUS[code] ?? 502;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Why a day range is not one, in words that say what was given and what a day looks like, or null
 * when it is one: the tool, the op and the route read the same check. 2026-12-09: a session sent
 * `2026-12-10T00:00:00-08:00` three times before it sent the day alone.
 */
export function dayRangeRefusal(from: unknown, to: unknown): string | null {
  const day = (v: unknown): v is string => typeof v === 'string' && DAY_RE.test(v);
  if (day(from) && day(to) && from <= to) return null;
  const shown = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v.slice(0, 40)) : String(v));
  const given = `from ${shown(from)}, to ${shown(to)}`;
  return day(from) && day(to)
    ? `from must not be after to (${given}).`
    : `from/to must be YYYY-MM-DD, a day with no time or zone, such as 2026-12-10 (${given}).`;
}

/** A helper error's words, with the fix for a Calendar access the user has not granted. */
export function calendarErrorWords(err: unknown, code: string): string {
  const message = err instanceof Error ? err.message : String(err);
  // A message that already names its fix (a write refused before it could prompt) keeps it.
  return code === 'permission-denied' && !message.includes('Settings')
    ? `${message} The user must grant Calendar access in System Settings → Privacy & Security → Calendars.`
    : message;
}

/**
 * A write an outward door refused (a leader switch, or a copy of the person's data): its code (in
 * the helper's spelling, as the route has answered it) and words, or null. Not a crash: the route
 * answers it 503, the op 501 (a refusal by design, the one status beside the 4xx a coded refusal
 * takes).
 */
export function calendarDoorRefusal(err: unknown): { code: 'isolated' | 'not-leader'; message: string } | null {
  return isPermitRefusal(err) ? { code: isIsolationRefusal(err) ? 'isolated' : 'not-leader', message: doorRefusalMessage(err) } : null;
}

export { calendarErrorCode };
