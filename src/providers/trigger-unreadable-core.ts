/**
 * A trigger check that could not read what it watches (2026-12-20: a sign-in on a dev host expired
 * at 04:00 UTC, and for twelve hours every check that read code reviews or a prod dashboard there
 * printed `{"fire": false}`. Each looked like "nothing changed"; none had read anything.)
 *
 * Scripts stayed quiet on purpose: five errors in a row stop a trigger, and a trigger stopped over
 * an expired sign-in does not come back when the sign-in does. So the contract has a third answer
 * besides fire and quiet: `{"fire": false, "unreadable": "<why>"}`. It is reported as an error ("could
 * not read: <why>"), never counts toward the stop, keeps the script's cursor, and tells the trigger's
 * task once when it lasts (cron/trigger-apply.ts UNREADABLE_TELL_AFTER_MS, trigger-health.ts).
 *
 * Walnut never reads it from what the script printed: a log line that quotes "401" is as often what
 * the check watches as its own failure.
 *
 * It rides only a def whose server reads the report (TriggerDef.takesUnreadable): an older server
 * would count it as a script error and stop the trigger after five, so a daemon gives it the quiet
 * run it always did. Pure: bundled into the host's Walnut server and its trigger sidecar.
 */

/** The longest reason a report carries (it shows in trigger_list, the History row and a notice). */
export const UNREADABLE_REASON_MAX = 300;

/** The words of an error a run reports when it could not read. */
export const UNREADABLE_ERROR_PREFIX = 'could not read: ';

/** One line, clipped, never cut inside a surrogate pair. */
export function clipReason(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= UNREADABLE_REASON_MAX) return one;
  let cut = one.slice(0, UNREADABLE_REASON_MAX - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** The script's own `unreadable`: a non-empty string is its reason, `true` a reason it did not give. */
export function unreadableField(raw: unknown): string | undefined {
  if (raw === true) return 'the check said it could not read its source';
  if (typeof raw === 'string' && raw.trim()) return clipReason(raw);
  return undefined;
}

/** The error text an unreadable run reports. */
export function unreadableErrorText(reason: string): string {
  return `${UNREADABLE_ERROR_PREFIX}${reason}`;
}
