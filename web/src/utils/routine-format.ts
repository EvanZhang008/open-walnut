/**
 * Human-readable schedule formatting for routine cards, in the style of the
 * Claude cloud app: "Weekdays at 5:30 AM · Next run tomorrow 5:30 AM".
 * Lives in the frontend so phrasing uses the viewer's locale/clock.
 */

import type { RoutineAuditEntry, RoutineCheck, RoutineLastCheck, RoutineSchedule, RoutineState, RoutineWake } from '@/api/routines';
import { localHostWords } from '@/utils/host-display-label';
import { describeSpan } from '../../../src/core/cron/trigger-timing';
import { TRIGGER_STOP_AFTER_ERRORS, triggerRunState } from '../../../src/core/cron/trigger-run-state';
import { clockTime, pointInTime, timeAgo } from '@/utils/time';
import {
  checkErrorText, isTimeLimitError, limitUse, runLimitSeconds, secondsLabel, timeLimitSeconds, type LimitUse,
} from '../../../src/core/cron/trigger-time-limit';

export { triggerRunState };

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A cron's hour and minute as a clock ("9:00 AM"), the same words as every other clock. */
function formatTime(hour: number, minute: number): string {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return clockTime(d);
}

// ── Time zones (the routine form and every routine row ask these) ──
// The one formatter for zone questions: which zone this browser is in, a zone's short name
// and its offset. It never writes a time: every time goes through '@/utils/time'.
function zoneFormat(opts: { timeZone?: string; timeZoneName?: 'short' | 'shortOffset' } = {}) {
  return new Intl.DateTimeFormat('en-US', opts);
}

function zonePart(tz: string, at: Date, style: 'short' | 'shortOffset'): string {
  return zoneFormat({ timeZone: tz, timeZoneName: style }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

/** The viewer's own zone ("America/Los_Angeles"). */
export function viewerZone(): string {
  return zoneFormat().resolvedOptions().timeZone;
}

/**
 * Whether a zone keeps the viewer's clock all year: the same id, or another name for it
 * ("US/Pacific" for "America/Los_Angeles": the same offset in winter and in summer).
 */
export function isViewerZone(tz: string | undefined): boolean {
  const here = viewerZone();
  if (!tz || tz === here) return true;
  try {
    const y = new Date().getFullYear();
    return [new Date(y, 0, 1), new Date(y, 6, 1)].every((at) => zonePart(tz, at, 'shortOffset') === zonePart(here, at, 'shortOffset'));
  } catch {
    return false;
  }
}

/** A zone's short name now ("PST", "UTC", "GMT+8"); the id itself when it has none. */
export function zoneName(tz: string): string {
  try {
    return zonePart(tz, new Date(), 'short') || tz;
  } catch {
    return tz;
  }
}

/**
 * The schedule's own zone, short ("UTC", "GMT+8"), when it is not the viewer's: the
 * hours in a cron expr are that zone's, while "Next run" is shown in the viewer's.
 */
function foreignZone(tz: string | undefined): string | null {
  return isViewerZone(tz) ? null : zoneName(tz!);
}

/** The days a cron's day-of-week field names (0 is Sunday, 7 too), sorted; null for a shape it cannot read. */
function cronDaySet(dow: string): number[] | null {
  if (dow === '*') return [0, 1, 2, 3, 4, 5, 6];
  const days = new Set<number>();
  for (const part of dow.split(',')) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return null;
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (a > b || b > 7) return null;
    for (let d = a; d <= b; d++) days.add(d % 7);
  }
  return [...days].sort((x, y) => x - y);
}

/**
 * A cron's days in words, capitalised: "" for every day, "Weekdays", "Weekends", "Mondays",
 * "Sunday to Thursday" for three or more days in a row, else "Mon/Wed"; null when unreadable.
 */
function cronDayWords(dow: string): string | null {
  const days = cronDaySet(dow);
  if (!days) return null;
  const key = days.join(',');
  if (days.length === 7) return '';
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '0,6') return 'Weekends';
  if (days.length === 1) return `${DAY_NAMES[days[0]]}s`;
  // Days in a row may wrap past Saturday ("5-7" is Friday, Saturday, Sunday): start after the gap.
  const start = days.findIndex((d, i) => (d - days[(i + days.length - 1) % days.length] + 7) % 7 !== 1);
  const ordered = start < 0 ? days : [...days.slice(start), ...days.slice(0, start)];
  const inARow = ordered.every((d, i) => i === 0 || d === (ordered[i - 1] + 1) % 7);
  if (inARow && days.length >= 3) return `${DAY_NAMES[ordered[0]]} to ${DAY_NAMES[ordered[ordered.length - 1]]}`;
  return ordered.map((d) => DAY_NAMES[d].slice(0, 3)).join('/');
}

/** ", weekdays" / " on Mondays" / "" for a cron's day-of-week field, after a cadence; null when unreadable. */
function cronDays(dow: string): string | null {
  const words = cronDayWords(dow);
  if (words === null || words === '') return words;
  if (words === 'Weekdays' || words === 'Weekends') return `, ${words.toLowerCase()}`;
  return words.includes(' to ') ? `, ${words}` : ` on ${words}`;
}

/**
 * The stepped and ranged shapes people write by hand (2026-11-04, the iPhone gate:
 * rows showed "*\/15 9-17 * * 1-5" as it is): "Every 15 min from 9:00 AM to 5:45 PM,
 * weekdays", "Every 3 hours at :00", "Every 2 days at 8:30 PM".
 */
function describeSteppedCron(min: string, hour: string, dom: string, mon: string, dow: string): string | null {
  if (mon !== '*') return null;
  const days = cronDays(dow);
  if (days === null) return null;
  const minStep = /^\*\/(\d{1,2})$/.exec(min);
  const hourRange = /^(\d{1,2})-(\d{1,2})$/.exec(hour);
  const fixedMin = /^\d{1,2}$/.test(min) ? Number(min) : null;
  if (dom === '*' && minStep) {
    const n = Number(minStep[1]);
    // Only a step that divides the hour runs evenly ("*/45" runs at :00 and :45).
    if (n < 1 || 60 % n !== 0) return null;
    if (hour === '*') return `Every ${n} min${days}`;
    if (hourRange) {
      const [a, b] = [Number(hourRange[1]), Number(hourRange[2])];
      if (a > b || b > 23) return null;
      const lastMin = Math.floor(59 / n) * n;
      return `Every ${n} min from ${formatTime(a, 0)} to ${formatTime(b, lastMin)}${days}`;
    }
    return null;
  }
  if (fixedMin === null || fixedMin > 59) return null;
  const hourStep = /^\*\/(\d{1,2})$/.exec(hour);
  if (dom === '*' && hourStep) {
    const n = Number(hourStep[1]);
    if (n < 1 || 24 % n !== 0) return null;
    return `Every ${n} hour${n === 1 ? '' : 's'} at :${String(fixedMin).padStart(2, '0')}${days}`;
  }
  if (dom === '*' && hourRange) {
    const [a, b] = [Number(hourRange[1]), Number(hourRange[2])];
    if (a > b || b > 23) return null;
    return `Hourly at :${String(fixedMin).padStart(2, '0')} from ${formatTime(a, fixedMin)} to ${formatTime(b, fixedMin)}${days}`;
  }
  const domStep = /^\*\/(\d{1,2})$/.exec(dom);
  if (domStep && dow === '*' && /^\d{1,2}$/.test(hour) && Number(hour) <= 23) {
    const n = Number(domStep[1]);
    if (n < 2 || n > 31) return null;
    return `Every ${n} days at ${formatTime(Number(hour), fixedMin)}`;
  }
  return null;
}

/** Describe a 5-field cron expr in plain English; null if it's not a simple daily/weekly pattern. */
function describeCronExpr(expr: string): string | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, mon, dow] = parts;
  const stepped = describeSteppedCron(min, hour, dom, mon, dow);
  if (stepped) return stepped;
  if (!/^\d{1,2}$/.test(min)) return null;
  // One day of the month: "Monthly on the 1st at 9:00 AM".
  if (/^\d{1,2}$/.test(dom) && mon === '*' && dow === '*' && /^\d{1,2}$/.test(hour)) {
    const d = Number(dom);
    const nth = d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th';
    return `Monthly on the ${d}${nth} at ${formatTime(Number(hour), Number(min))}`;
  }
  if (dom !== '*' || mon !== '*') return null;
  // Hourly pattern: fixed minute, any hour
  if (hour === '*') {
    return dow === '*' ? `Hourly at :${min.padStart(2, '0')}` : null;
  }
  if (!/^\d{1,2}$/.test(hour)) return null;
  const time = formatTime(Number(hour), Number(min));

  const days = cronDayWords(dow);
  if (days === null) return null;
  return days === '' ? `Every day at ${time}` : `${days} at ${time}`;
}

export function describeSchedule(schedule: RoutineSchedule): string {
  // A one-time run is an instant, said in the viewer's own zone: no zone to name.
  if (schedule.kind === 'at') return `Once at ${pointInTime(schedule.at)}`;
  if (schedule.kind === 'every') {
    // A check may poll faster than a minute (floor 10s); rounding 30s up to
    // "1 min" misstated the cadence the user asked for.
    if (schedule.everyMs < 60_000) return `Every ${Math.round(schedule.everyMs / 1000)}s`;
    const mins = Math.round(schedule.everyMs / 60_000);
    if (mins < 60) return `Every ${mins} min`;
    const hours = mins / 60;
    return Number.isInteger(hours) ? (hours === 1 ? 'Every hour' : `Every ${hours} hours`) : `Every ${mins} min`;
  }
  // What it cannot say in words reads as a custom schedule; the expression and its zone are in
  // scheduleTitle. A cadence that names no hour ("Every 30 min", "Hourly at :15") runs the same
  // in every zone, so only one that names an hour says a zone, and only when it is not the
  // viewer's (2026-11-27 audit: one "Every 30 min PST" among nine "Every 30 min").
  const said = describeCronExpr(schedule.expr);
  if (!said) return CUSTOM_SCHEDULE;
  const hour = schedule.expr.trim().split(/\s+/)[1];
  const zone = hour === '*' ? null : foreignZone(schedule.tz);
  return zone ? `${said} ${zone}` : said;
}

/** The line for a cron expression too odd to say in words (its expression is the line's title). */
export const CUSTOM_SCHEDULE = 'On a custom schedule';

/** A hover title for a schedule line: the cron expression as written, so nothing is hidden. */
export function scheduleTitle(schedule: RoutineSchedule): string | undefined {
  if (schedule.kind !== 'cron') return undefined;
  return `Cron expression: ${schedule.expr}${schedule.tz ? ` (${schedule.tz})` : ''}`;
}

export function describeNextRun(state: RoutineState | undefined): string | null {
  const next = state?.nextRunAtMs;
  if (!next) return null;
  const inMs = next - Date.now();
  if (inMs < 60_000) return 'Next run in <1 min';
  if (inMs < 3_600_000) return `Next run in ${Math.round(inMs / 60_000)} min`;
  return `Next run ${pointInTime(next)}`;
}

/** In place of the next run when it will not come: its host sleeps or is out of reach. */
export function describeAway(routine: { away?: { asleep?: boolean }; check?: unknown }): string | null {
  if (!routine.away) return null;
  const not = routine.check ? 'Not checking' : 'Not running';
  return routine.away.asleep ? `${not} while its pod sleeps` : `${not}: its host is out of reach`;
}

/**
 * "after 20 new items" — the counter half of a wake routine's trigger.
 * Null when there is nothing to say: no events, or a threshold of 0 (clock only).
 */
export function describeWake(wake: RoutineWake | undefined): string | null {
  if (!wake || !Array.isArray(wake.events) || wake.events.length === 0) return null;
  const n = wake.threshold;
  if (!Number.isFinite(n) || n <= 0) return null;
  return `after ${n} new item${n === 1 ? '' : 's'}`;
}

/** "Weekdays at 5:30 AM · Next run tomorrow 5:30 AM · or after 20 new items" */
export function describeRoutineTiming(
  schedule: RoutineSchedule,
  state?: RoutineState,
  wake?: RoutineWake,
  /** Said in place of the next run (describeAway). */
  away?: string | null,
): string {
  const parts = [describeSchedule(schedule)];
  const next = state && away ? away : describeNextRun(state);
  if (next) parts.push(next);
  // The clock is not the whole trigger for a wake routine, and a card that shows
  // only the interval reads as "this runs twice a day" when it can run any time.
  const counter = describeWake(wake);
  if (counter) parts.push(`or ${counter}`);
  return parts.join(' · ');
}

/**
 * Why a trigger is not polling, for the task card and the Routines card:
 * "Paused 2h ago" / "Paused" (switched off before the time was kept) /
 * "Stopped after 5 failed checks". Null while it polls.
 */
export function describeTriggerOff(
  routine: { enabled?: boolean; state?: RoutineState },
  nowMs = Date.now(),
): string | null {
  const run = triggerRunState(routine);
  if (run === 'armed') return null;
  if (run === 'stopped') return `Stopped after ${TRIGGER_STOP_AFTER_ERRORS} failed checks`;
  const at = routine.state?.pausedAtMs;
  return typeof at === 'number' ? `Paused ${describeAgo(at, nowMs)}` : 'Paused';
}

/** "3m ago" / "just now" / "2h ago" for the card's last-check line (timeAgo, from epoch ms). */
export function describeAgo(atMs: number, nowMs = Date.now()): string {
  return Number.isFinite(atMs) ? timeAgo(new Date(atMs).toISOString(), { now: nowMs }) : 'at an unknown time';
}

/** A check error as shown: a kill at the time limit names the limit (trigger-time-limit.ts). */
function checkError(
  entry: { error?: string; limitSeconds?: number },
  check: Pick<RoutineCheck, 'timeoutSeconds'> | undefined,
): string {
  const msg = (entry.error ?? 'check failed').replace(/\s+/g, ' ').trim();
  return check ? checkErrorText(msg, runLimitSeconds(entry, check)) ?? msg : msg;
}

/** A run's time against the check's limit; null for a run whose time is unknown. */
function runUse(
  entry: Pick<RoutineLastCheck, 'outcome' | 'error' | 'durationMs' | 'killedAtLimit' | 'limitSeconds'> | undefined,
  check: Pick<RoutineCheck, 'timeoutSeconds'>,
): LimitUse | null {
  if (!entry) return null;
  const killed = entry.outcome === 'error' && (entry.killedAtLimit === true || isTimeLimitError(entry.error));
  // Against the limit the run ran under, which may not be today's.
  return limitUse(entry.durationMs, runLimitSeconds(entry, check), killed);
}

/**
 * The trigger card's time line: "time limit 120 s · last run 34 s", with "over half of it" or
 * "killed at the limit" when the last run came close (2026-11-08: check scripts whose call
 * timeouts times their retries passed the limit were killed before their retry ran, and no
 * surface showed the limit). `near` is for the warning colour.
 */
export function describeRunTime(
  last: RoutineLastCheck | undefined,
  check: Pick<RoutineCheck, 'timeoutSeconds'>,
): { text: string; near: boolean } {
  const head = `time limit ${timeLimitSeconds(check)} s`;
  const use = runUse(last, check);
  if (!use) return { text: head, near: false };
  // A run under another limit than today's says which.
  const then = use.limitSeconds !== timeLimitSeconds(check) ? ` of its ${use.limitSeconds} s limit then` : '';
  if (use.killed) return { text: `${head} · last run killed at ${then ? `its ${use.limitSeconds} s limit then` : 'the limit'}`, near: true };
  return { text: `${head} · last run ${secondsLabel(use.durationMs)}${then}${use.near ? ', over half of it' : ''}`, near: use.near };
}

/** "fired, 2 items, 3m ago" / "quiet, 3m ago" / "error: exit 1: ..., 3m ago" / "not checked yet". */
export function describeLastCheck(
  last: RoutineLastCheck | undefined,
  nowMs = Date.now(),
  check?: Pick<RoutineCheck, 'timeoutSeconds'>,
): string {
  if (!last) return 'not checked yet';
  const ago = describeAgo(last.atMs, nowMs);
  if (last.outcome === 'fired') {
    const n = last.items ?? 0;
    const what = n > 0 ? `fired, ${n} item${n === 1 ? '' : 's'}` : 'fired';
    // The delivery failed transiently and the daemon will replay the fire.
    if (last.retryPending) return `${what}, delivery retrying, ${ago}`;
    // A fire that fired but never landed said only "fired, 2 items" here while the
    // audit row said "not delivered": the card was the one a user sees first.
    if (last.error) return `${what} but not delivered, ${ago}`;
    return `${what}, ${ago}`;
  }
  if (last.outcome === 'error') {
    const msg = checkError(last, check);
    return `error: ${msg.length > 80 ? `${msg.slice(0, 80)}…` : msg}, ${ago}`;
  }
  // A held fire is late, not lost: the daemon kept its cursor and fires it later.
  return last.reason === 'rate-limited' ? `held by the fire budget, ${ago}` : `quiet, ${ago}`;
}

/** Where a daemon runs something: the host's name, or "local" for this machine. */
export function hostLabel(host: string | undefined): string {
  return host && host !== '__local__' ? host : 'local';
}

/** The check command as a one-line label: "$ gh pr view … @ clouddev". */
export function describeCheck(check: RoutineCheck): string {
  const run = check.run.replace(/\s+/g, ' ').trim();
  const short = run.length > 60 ? `${run.slice(0, 60)}…` : run;
  return `$ ${short} @ ${hostLabel(check.host)}`;
}

/**
 * A clock routine's host, labelled like a check's (clock-routine-v1): "clock @
 * clouddev". Null for a routine whose clock is on this server's timer.
 */
export function describeClockHost(state: RoutineState | undefined): string | null {
  const host = state?.clockHost;
  return host ? `clock @ ${hostLabel(host)}` : null;
}

/**
 * The hover text that goes with describeClockHost. A session routine is delivered
 * there while this Mac sleeps. A Claude Code run is started there too when the host
 * can start it (`starts`, clock-host-start-v1); otherwise a slot that comes while
 * this Mac sleeps waits on the host until the Mac is back.
 */
export function clockHostTitle(host: string, executorType?: string, starts?: boolean): string {
  const where = hostLabel(host);
  if (executorType !== 'claude-code') return `Its clock runs on ${where}, where its work runs, so it fires while ${localHostWords()} sleeps.`;
  return starts
    ? `Its clock runs on ${where}, where its work runs. A run that comes due while ${localHostWords()} sleeps starts there on time.`
    : `Its clock runs on ${where}, where its work runs. A run that comes due while ${localHostWords()} sleeps waits there, and ${localHostWords()} starts it when it is back.`;
}

/**
 * A Claude Code routine whose clock is on a host and whose slot has passed: the
 * host holds that run until this Mac takes it and starts the session (null otherwise).
 */
export function describeClockWait(
  routine: { enabled?: boolean; executor?: { type: string }; state?: RoutineState },
  nowMs = Date.now(),
): string | null {
  const s = routine.state;
  const next = s?.nextRunAtMs;
  if (!routine.enabled || routine.executor?.type !== 'claude-code' || !s?.clockHost || typeof next !== 'number') return null;
  if (next > nowMs || typeof s.runningAtMs === 'number') return null;
  // A host that starts the run itself has started it or is about to: this Mac waits to hear.
  return s.clockStarts
    ? `Due ${describeAgo(next, nowMs)}: waiting on ${hostLabel(s.clockHost)}`
    : `Due ${describeAgo(next, nowMs)}: waiting on ${hostLabel(s.clockHost)} for ${localHostWords()} to start it`;
}

/** Badge text: "Claude Code @ clouddev" / "Home Chat" / "Walnut Agent". */
export function describeExecutorBadge(
  executor: { type: string; config: Record<string, unknown> } | undefined,
  executorLabels: Record<string, string>,
): string {
  if (!executor) return 'Walnut Agent';
  const label = executorLabels[executor.type] ?? executor.type;
  const host = executor.config?.host;
  if (executor.type === 'claude-code') {
    // This computer needs no name; another machine is named (the iPhone says the same).
    return typeof host === 'string' && host && host !== 'local' && host !== '__local__' ? `${label} @ ${host}` : label;
  }
  return label;
}

// ── Trigger audit trail (state.checkLog / state.fireLog) ──

/**
 * Local clock time for an audit row: the "when" a human scans for. A row from
 * another day carries its date, since a replayed fire can be days old and "06:12"
 * alone reads as this morning.
 */
export function auditClock(atMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(atMs)) return '--:--';
  const at = new Date(atMs);
  if (at.toDateString() === new Date(nowMs).toDateString()) return clockTime(at);
  return pointInTime(at, { now: nowMs });
}

/**
 * One audit row as a sentence: what the check decided and, for a fire, where the
 * message went. Never says "delivered" for a fire the daemon still owns — a
 * retrying delivery has not landed, and reading it as landed is how a lost fire
 * gets mistaken for a delivered one.
 */
export function describeAuditEntry(entry: RoutineAuditEntry, check?: Pick<RoutineCheck, 'timeoutSeconds'>): string {
  const verdict = describeAuditVerdict(entry, check);
  const repaired = entry.warnings?.length ? `${verdict} · output repaired` : verdict;
  // A run that finished but took over half its limit says so: the next slower one is killed.
  const use = check ? runUse(entry, check) : null;
  return use && use.near && !use.killed
    ? `${repaired} · ran ${secondsLabel(use.durationMs)}, over half its ${use.limitSeconds} s limit`
    : repaired;
}

function describeAuditVerdict(entry: RoutineAuditEntry, check?: Pick<RoutineCheck, 'timeoutSeconds'>): string {
  if (entry.outcome === 'error') {
    const msg = checkError(entry, check);
    return `check error: ${msg.length > 90 ? `${clip(msg, 90)}…` : msg}`;
  }
  if (entry.outcome === 'quiet') {
    if (entry.reason === 'rate-limited') return 'held: fire budget used up, it fires on a later check';
    if (entry.reason === 'all-seen') return 'quiet — nothing new (all items already seen)';
    return 'quiet — the script said no';
  }
  const n = entry.items ?? 0;
  const newItems = `${n} new item${n === 1 ? '' : 's'}`;
  // A backlog delivered as one envelope is one row: say how many fires it held.
  const what = entry.manual ? 'run now'
    : (entry.coalesced ?? 1) > 1
      ? `${entry.coalesced} fires, ${newItems}`
      : n > 0 ? `fired, ${newItems}` : 'fired';
  const d = entry.delivery;
  if (!d) return what;
  const tries = (entry.attempts ?? 1) > 1 ? ` after ${entry.attempts} tries` : '';
  if (d.status === 'retrying') return `${what} → delivery retrying${tries}`;
  if (d.status === 'error') {
    const why = (d.error ?? entry.error ?? 'unknown error').replace(/\s+/g, ' ').trim();
    const short = why.length > 80 ? `${clip(why, 80)}…` : why;
    return `${what} → not delivered${tries}: ${short}`;
  }
  const oldest = entry.firstAtMs ?? entry.atMs;
  const late = typeof entry.deliveredAtMs === 'number' && Number.isFinite(oldest)
    ? `, ${describeSpan(entry.deliveredAtMs - oldest)} late`
    : '';
  return `${what} → ${auditTarget(d.summary)}${tries}${late}`;
}

/** Longest "where it went" clause an audit row prints before clamping. */
const AUDIT_TARGET_MAX = 56;

/**
 * The "where it went" half of an audit line, kept to one readable clause.
 *
 * The summary names a session by its handle, and a session title is whatever the
 * user or the launch put there, so the clause needs a bound. The envelope cut is
 * for the rows already on disk: a session a trigger started used to be named
 * after its launch message, which for a trigger IS the `<walnut-message>`
 * envelope, so those stored summaries bury the verdict behind markup (measured on
 * prod: a 100-character row). New launches are titled after the trigger instead.
 */
export function auditTarget(summary: string | undefined): string {
  const raw = (summary ?? 'delivered').replace(/\s+/g, ' ').trim();
  const cut = raw.split('<walnut-message')[0].replace(/[—-]\s*$/, '').trim() || 'delivered';
  if (cut.length <= AUDIT_TARGET_MAX) return cut;
  // A session handle ends in the id that identifies it, so the id is the one
  // part a clamp may not eat: cutting mid-id ("… [42eb…") names no session at
  // all. Same rule sessionHandle applies on the server - cap the title, then
  // append the id - and the reason a long title cannot push it off the line.
  // The bracket run is bounded, so there is always room for words in front of it.
  const handle = /\s(\[[^\s\]]{1,12}\])$/.exec(cut);
  if (handle) {
    const head = cut.slice(0, cut.length - handle[0].length);
    return `${clip(head, AUDIT_TARGET_MAX - handle[1].length - 2)}… ${handle[1]}`;
  }
  return `${clip(cut, AUDIT_TARGET_MAX)}…`;
}

/** Slice that never leaves half an astral character behind (a session title can
 *  hold an emoji, and a lone surrogate renders as a replacement glyph). */
function clip(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * The pill/flyout headline: has this trigger ever actually fired, and when. This
 * is the single line that answers "not sure if this works" — a trigger that has
 * only ever been quiet says so plainly rather than looking untested.
 */
export function describeFireTally(state: RoutineState | undefined, nowMs = Date.now()): string {
  // `lastFireSeq` is the fallback for a trigger that was already firing before the
  // audit trail existed: the daemon's seq counts fires in the current epoch, so it
  // is a floor on the total. It can also be a FLOOR ONLY - an epoch reset starts
  // the daemon's counter over - so this line says "at least" nothing and simply
  // prints the best number available.
  const fires = state?.fireLog ?? [];
  // The row-count fallback counts only fires the server RECORDED: a row still
  // being retried is not one of them, so counting it would claim a delivery the
  // daemon has not been acked for.
  const count = state?.fireCount ?? state?.lastFireSeq
    ?? fires.filter((f) => f.delivery?.status !== 'retrying').length;
  // A fire whose delivery is still being retried is NOT counted by the server
  // (the daemon still owns it), so it must not supply the "last" time either:
  // reading an unlanded fire as the newest landed one is the exact mistake this
  // line exists to prevent.
  const retrying = fires.some((f) => f.delivery?.status === 'retrying');
  if (!count) return retrying ? 'fired, delivery retrying' : 'never fired yet';
  // The newest by FIRE time, not the first row: rows are in write order, and a
  // backlog replayed after an outage is written after fires that happened later.
  const landedTimes = fires
    .filter((f) => f.delivery?.status !== 'retrying' && Number.isFinite(f.atMs))
    .map((f) => f.atMs);
  const landed = landedTimes.length ? Math.max(...landedTimes) : undefined;
  const when = typeof landed === 'number' ? `, last ${describeAgo(landed, nowMs)}` : '';
  return `fired ${count}×${when}${retrying ? ', one delivery retrying' : ''}`;
}

/**
 * Which fire a row is: the daemon's (epoch, seq), or, for a run this server made
 * itself (no seq: its own timer, Run now), the row's own time.
 */
function fireKey(row: RoutineAuditEntry): string {
  return row.seq !== undefined ? `${row.epoch ?? ''}#${row.seq}` : `at#${row.atMs}`;
}

/**
 * The rows the History fold shows, newest first: the recent checks, with each
 * fire appearing ONCE.
 *
 * Why a merge and not just `checkLog`: checkLog is short (recent activity) and a
 * fire's replayed attempt can arrive after the fire's own row has been pushed out
 * by quiet checks, which appends a second `fired` row for one fire. fireLog holds
 * only fires, so it keeps the surviving copy - preferring it makes one fire read
 * as one fire, at whatever attempt count it has reached.
 */
export function auditHistory(state: RoutineState | undefined): RoutineAuditEntry[] {
  const checks = state?.checkLog ?? [];
  const fires = state?.fireLog ?? [];
  const rows = checks.length ? checks : fires;
  const seen = new Set<string>();
  const out: RoutineAuditEntry[] = [];
  for (const row of rows) {
    if (row.outcome !== 'fired') { out.push(row); continue; }
    const key = fireKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    // The fire-only list is never thinned by quiet checks, so its copy is the one
    // that carries the newest attempt count and delivery verdict.
    out.push(fires.find((f) => fireKey(f) === key) ?? row);
  }
  // Shown by each row's own time. The lists are stored in write order (their
  // bound keeps the most recent WRITES, so a late fire is never cut the moment it
  // lands), and a backlog replayed after an outage is written after checks that
  // ran later: in write order the History clock ran backwards.
  const at = (e: RoutineAuditEntry) => (Number.isFinite(e.atMs) ? e.atMs : Number.NEGATIVE_INFINITY);
  return out.sort((a, b) => at(b) - at(a));
}
