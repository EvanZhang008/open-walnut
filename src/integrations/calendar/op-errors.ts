/**
 * How the calendar answers what an action refused or failed at, on its routes and its ops: one
 * table, so a code reads the same on both.
 *
 * The op used to turn the tool's `Error...` answer into a bare throw, which every client reads as
 * `internal` and real use counts as a thrown error, a fault of the plugin's own (2026-12-09: three
 * calendar_query calls that put a time in `from` rang a watch at 16.7% failures). A refusal now
 * throws with its status and code (lib/coded-refusal.ts), as the plugin contract asks
 * (docs/reference/plugin-development.md, "Refuse with a status and a code").
 */
import { refusal } from '../../lib/coded-refusal.js';
import { doorRefusalMessage, isIsolationRefusal, isPermitRefusal } from '../../core/leader/switch/doors.js';
import { calendarErrorCode } from './api.js';
import { CalendarArgumentError, errText } from './tools.js';

/** The HTTP status of a calendar helper error's code. */
export function calendarErrorStatus(code: string): number {
  return code === 'not-found' ? 404
    : code === 'usage' ? 400
    : code === 'human-approval-required' || code === 'approval-canceled' ? 403
    : code === 'readonly' || code === 'conflict' ? 409
    : code === 'permission-denied' ? 403
    : code === 'disabled' || code === 'not-configured' || code === 'unsupported-platform' || code === 'cloud' ? 503
    : 502;
}

/** The words of the tool's answer without its `Error` opening. */
const wordsOf = (err: unknown): string => errText(err).replace(/^Error(?: \([^)]*\))?:\s*/, '');

/**
 * What the calendar's op throws for an action that did not finish. An argument it refused is a 400
 * under `usage` (a bad argument); a refusal of the calendar's (an event that is not there, a write
 * only the person may make) its own 4xx; a calendar this box does not run now (off, not set up, not
 * a Mac, a copy of the person's data, not the leader) a 501. Anything else stays a fault, in the
 * words the tool answers.
 */
export function calendarOpError(err: unknown): Error {
  if (err instanceof CalendarArgumentError) return refusal('usage', err.message, 400);
  if (isPermitRefusal(err)) return refusal(isIsolationRefusal(err) ? 'isolated' : 'not_leader', doorRefusalMessage(err), 501);
  const code = calendarErrorCode(err);
  if (code) {
    const status = calendarErrorStatus(code);
    const opCode = code.replace(/-/g, '_');
    if (status < 500) return refusal(opCode, wordsOf(err), status);
    if (status === 503) return refusal(opCode, wordsOf(err), 501);
  }
  return new Error(errText(err));
}
