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
 * A script that still swallows its failure is caught by what it printed: a quiet run whose log lines
 * (stdout above the JSON line, the stderr tail) or whose own extra JSON words say a sign-in or a
 * credential failed reads as unreadable too (readFailureOf). Only words the script itself wrote are
 * read, never the `input`, `items` or `state` it carries: those hold what it watches, and a comment
 * that quotes "401 Unauthorized" is news, not a failure.
 *
 * Both ride only a def whose server reads the report (TriggerDef.takesUnreadable): an older server
 * would count it as a script error and stop the trigger after five, so a daemon gives it the quiet
 * run it always did. Pure: bundled into the host's Walnut server and its trigger sidecar.
 */

/** The longest reason a report carries (it shows in trigger_list, the History row and a notice). */
export const UNREADABLE_REASON_MAX = 300;

/** The words of an error a run reports when it could not read. */
export const UNREADABLE_ERROR_PREFIX = 'could not read: ';

/**
 * Lines that say a read was refused for a sign-in or a credential. Kept narrow on purpose: a match
 * turns a quiet run into an error the task hears about, so a word that also means something else
 * ("cookie", "session" alone, a bare "403") is not one of them.
 */
const READ_FAILURE_PATTERNS: readonly RegExp[] = [
  /\bunauthenticated\b/i,
  /\bunauthori[sz]ed\b/i,
  /\b(?:http|status|code)[ :=]*401\b/i,
  /\b403\b[^\n]{0,80}\bforbidden\b|\bforbidden\b[^\n]{0,80}\b403\b/i,
  /\breturned (?:http |error: )?40[13]\b/i,
  /\bexpired ?token\w*/i,
  /\btoken (?:has |is )?(?:expired|been revoked|been expired)\b/i,
  /\bsecurity token\b[^\n]{0,120}\b(?:expired|invalid)\b/i,
  /\b(?:credentials?|certificate|cert|sign-?in|log-?in|session|ticket) (?:has |have |is |are )?(?:expired|invalid|revoked)\b/i,
  /\b(?:signed|logged) out\b/i,
  /\bnot (?:signed|logged) in\b/i,
  /\b(?:re-?)?authenticat(?:e|ion) (?:is )?(?:required|failed)\b/i,
  /\byou (?:should|must|need to) (?:re-?)?authenticate\b/i,
  /\bno (?:valid )?credentials\b|\bunable to locate credentials\b/i,
  /\binvalid_grant\b/i,
  /\bplease (?:run:? )?\S+ (?:auth )?login\b/i,
  // "<sign-in> expired on this host; skipping this run": a script saying why it stayed quiet.
  /\bexpired\b[^\n]{0,120}\b(?:skip(?:ping|ped)? (?:this |the )?(?:run|check|read)|check skipped)\b/i,
];

/** A line that says the credential was renewed on the way: the read went on and is no failure. */
const RECOVERED = /\b(?:refreshed|renewed|continuing)\b|\bretry (?:ok|succeeded)\b|\brefreshing (?:the |its )?(?:access )?(?:token|credentials?|session)\b|,\s*refreshing\b/i;

/**
 * A line of stdout above the JSON is often what the check read (a title, a comment it echoed), so it
 * counts only when it also says the read failed; stderr and the JSON's own words are about the run.
 */
const FAILED_WORDS = /\b(?:fail(?:ed|s|ure)?|error|denied|refused|skip(?:ping|ped)?|cannot|can't|could not|unable|no credentials|signed out|not signed in|expired)\b/i;

/** The JSON keys that carry what a check watches or keeps, never words about the run itself. */
const CARRIED_KEYS = new Set(['fire', 'items', 'input', 'state', 'idle', 'unreadable']);

/**
 * The most of one line the patterns read. The daemon runs them on its loop for every quiet run, and
 * a script can print one 64 KB line: what says a read failed is near its start.
 */
const LINE_READ_MAX = 2_000;
/** The most lines of one run the patterns read (a long log's failure is in its tail, kept below). */
const LINES_READ_MAX = 200;

/** Whether one line says a read was refused for a sign-in or a credential. */
export function isReadFailureLine(line: string): boolean {
  const head = line.length > LINE_READ_MAX ? line.slice(0, LINE_READ_MAX) : line;
  return !RECOVERED.test(head) && READ_FAILURE_PATTERNS.some((re) => re.test(head));
}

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

/**
 * The first line a quiet run's script wrote about itself that says a read was refused, or undefined.
 * `stdout` is the whole stdout: its last line is the JSON, whose own words (a `note`, a `reason`)
 * count; a line above it counts only when it says the read failed (FAILED_WORDS).
 */
export function readFailureOf(stdout: string, stderrTail: string): string | undefined {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const logged = [
    ...lines.slice(0, -1).slice(-LINES_READ_MAX).filter((l) => FAILED_WORDS.test(l.slice(0, LINE_READ_MAX))),
    ...stderrTail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-LINES_READ_MAX),
  ];
  let json: unknown = null;
  try { json = JSON.parse(lines[lines.length - 1] ?? 'null'); } catch { /* no words of its own */ }
  const own = json && typeof json === 'object' && !Array.isArray(json)
    ? Object.entries(json as Record<string, unknown>).filter(([k, v]) => !CARRIED_KEYS.has(k) && typeof v === 'string').map(([, v]) => v as string)
    : [];
  const hit = [...own, ...logged].find(isReadFailureLine);
  return hit ? clipReason(hit) : undefined;
}

/** The error text an unreadable run reports. */
export function unreadableErrorText(reason: string): string {
  return `${UNREADABLE_ERROR_PREFIX}${reason}`;
}
