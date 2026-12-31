/**
 * The turns a task's own trigger or wait clock opened while the task waited on its lead. Such a turn
 * asks the lead nothing new, but it moves the task's phase and rewrites its report, so its wait looked
 * like a new one: the lead was listed the task again and woken for it each time (2026-12-25: five times
 * in a night for one task). The times one wait began again that way are kept here, so a lead told under
 * any of them was told (team-note.ts seenOf).
 *
 * Only what is known is left out. Any other opening (a person, the lead, another task, a host's own
 * delivery, a notice, the CLI by itself, a reopen) forgets it, and so does a restart: the wait is then
 * told as every new one is. A lead that hears of a finished task twice loses a turn; one that never
 * hears of it leaves the task waiting for hours.
 */
import { workReportOf } from '../turn-said.js';
import type { Task } from '../types.js';
import { reportIsCurrent, workStatusOf } from '../user-status.js';
import { statusReportAt } from '../report-written.js';

/** What a task armed for itself: its trigger's fire (through this server or its host) and its wait_until clock. */
const OWN_WAKES: ReadonlySet<string> = new Set(['routine-trigger', 'trigger-host-delivery', 'wait-until']);
const TTL_MS = 6 * 60 * 60_000;
const MAX = 1_000;
const MAX_TIMES = 20;
const LATE_SEND_MS = 30_000;

type Row = Pick<Task, 'id' | 'phase' | 'parent_task_id' | 'phase_changed_at' | 'user_status' | 'status_report'>;
/** One wait on the lead: each phase_changed_at it had, what it asks (asksOf) by its report of `reportAt`, and that report's own words (`on`). `open`: a turn of its own runs, or its report is not in, or no status was read from it yet; `settledBy`: the report (its time) that ended the last one. */
interface OneWait { times: string[]; asks: string; on?: string; reportAt?: string; settledBy?: string; open: boolean; at: number }
const waits = new Map<string, OneWait>();
/** Waits a turn just ended whose message is not known yet: a turn's start may be read before its send is (phase.ts). */
const started = new Map<string, OneWait>();

const onItsLead = (t: Row): boolean => {
  const work = workStatusOf(t);
  return !!t.parent_task_id && t.phase !== 'COMPLETE' && work?.state === 'waiting' && work.kind === 'lead';
};

/**
 * What its report asks of the lead. A finished task asks for one look, whatever its words: they are
 * written anew each turn. A wait the report itself puts on the lead asks what it says: new words are
 * told, for they may be a new question. The session says which it is: `lead: same` (sameWaitQuestion, withSameWait).
 */
function asksOf(t: Row): string {
  const r = workReportOf(t.status_report);
  return [r?.state, r?.waiting_kind, questionKey(leadWords(t.status_report))].join('|');
}
/**
 * Which question its report of this turn asks its lead (questionKey), '' for none (a finished task, or no report yet), as the told mark
 * keeps it (team-note.ts waitMark). undefined while the status is not read from that report yet, for a note then still shows the words before it.
 */
export function leadQuestionOf(t: Pick<Row, 'phase_changed_at' | 'user_status' | 'status_report'>): string | undefined {
  if (!reportIsCurrent({ report: t.status_report, phaseChangedAt: t.phase_changed_at })) return '';
  return statusReportAt(t.user_status) === t.status_report?.at ? questionKey(leadWords(t.status_report)) : undefined;
}
/** A question as the told mark stores it: its case, its end marks and its spaces are no other question. */
const questionKey = (words: string | undefined): string => (words ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[\p{P}\s]+$/u, '').trim();
const leadWords = (report: Row['status_report']): string | undefined => {
  const r = workReportOf(report);
  return (r?.waiting_kind === 'lead' && r.waiting_on?.replace(/\s+/g, ' ').trim()) || undefined;
};

/** The wait `task` is in now, joined to the one known before when it is the same. */
function waitOf(task: Row, nowMs: number): OneWait | undefined {
  const time = task.phase_changed_at;
  if (!time || !onItsLead(task)) return undefined;
  const before = known(task.id, nowMs);
  const same = before && (before.open || before.times.includes(time)) ? before : undefined;
  return { times: [...(same?.times.filter((t) => t !== time) ?? []), time].slice(-MAX_TIMES), asks: same?.asks ?? asksOf(task), on: same ? same.on : leadWords(task.status_report),
    reportAt: same?.open ? same.reportAt : task.status_report?.at, open: true, at: nowMs };
}

function known(taskId: string, nowMs: number): OneWait | undefined {
  const w = waits.get(taskId);
  if (w && nowMs - w.at > TTL_MS) { waits.delete(taskId); return undefined; }
  return w;
}

/** A message into the task's session. `task`: as it stood before the message moved it. */
export function noteTurnInput(task: Row, source: string | undefined, nowMs = Date.now()): void {
  const late = started.get(task.id);
  started.delete(task.id);
  if (!source || !OWN_WAKES.has(source)) { waits.delete(task.id); return; }
  if (waits.size > MAX) waits.clear();
  const wait = late && nowMs - late.at < LATE_SEND_MS ? late : waitOf(task, nowMs);
  if (wait) { waits.set(task.id, wait); return; }
  // Its status is written a moment after its phase and report: only a settled one says it waits on
  // something else (ownTurnSettled saw to that for an open turn).
  if (!known(task.id, nowMs)?.open && workStatusOf(task)?.state !== 'working' && !task.user_status?.transient) waits.delete(task.id);
}

/** A turn start moved the phase: no message through this server opened it, unless its send is read just after. */
export function noteTurnStart(task: Row, nowMs = Date.now()): void {
  const wait = waitOf(task, nowMs);
  waits.delete(task.id);
  if (started.size > MAX) started.clear();
  if (wait) started.set(task.id, wait);
  else started.delete(task.id);
}

/**
 * What the turn-end status question adds after a turn the task's own trigger or clock opened: the words its
 * lead was told, and the one word that says the wait is still that one. Status words are written anew each turn, so the same wait read as a new
 * question and woke the lead again (2026-12-25: one decision, told at 16:40 and, reworded, at 20:41). '' when no such turn is open.
 */
export function sameWaitQuestion(taskId: string, nowMs = Date.now()): string {
  const w = known(taskId, nowMs);
  if (!w?.open || !w.on) return '';
  return `\n\nYour own trigger or wait clock opened this turn. Before it you waited on your lead, which was told: "${w.on}"\n`
    + 'If you still wait on it for that same thing, write FOR_USER_WAITING_ON: lead: same. '
    + 'Why: any other words wake your lead to read what it already knows, so write them only when what you need from it changed.';
}

/** `report` with the words its lead was told where it says `lead: same` (sameWaitQuestion), else the words of `before`, the report it takes the place of. */
export function withSameWait<R extends NonNullable<Row['status_report']>>(taskId: string, report: R, before: Row['status_report'], nowMs = Date.now()): R {
  if (report.waiting_kind !== 'lead' || !/^same\.?$/i.test(report.waiting_on ?? '')) return report;
  const { waiting_on: _same, ...rest } = report, on = known(taskId, nowMs)?.on ?? leadWords(before);
  return { ...rest, ...(on ? { waiting_on: on } : {}) } as R;
}

/** Was the lead told of this very wait, under the time `told`? `now`: the task's phase_changed_at. */
export function toldSameWait(taskId: string, told: string, now: string | undefined, nowMs = Date.now()): boolean {
  const w = known(taskId, nowMs);
  return !!w && w.times.includes(told) && (w.open || (!!now && w.times.includes(now)));
}

/**
 * The task's row moved. Its own turn is over once a report of that turn says where it stands: on its
 * lead again, asking the same, is the same wait, whose times come back (the told one may take the
 * newest); anything else, or closed, and it is forgotten.
 */
export function ownTurnSettled(task: Row, nowMs = Date.now()): string[] | null {
  const w = known(task.id, nowMs);
  if (!w) return null;
  if (task.phase === 'COMPLETE') { waits.delete(task.id); return null; }
  // The move that report itself makes (report-phase.ts), after its status was read, gives the wait a new time, not a new wait.
  const r = task.status_report, own = r?.own_move, moved = task.phase_changed_at;
  if (!w.open && moved && r?.at === w.settledBy && own?.report === r?.at && own?.moved === moved && !w.times.includes(moved)) return keepTime(w, moved);
  // Its status may still read as it did before the turn: only a report written since, once the turn is over, counts.
  if (!w.open || task.phase === 'IN_PROGRESS' || task.status_report?.at === w.reportAt) return null;
  const reported = !!task.phase_changed_at && reportIsCurrent({ report: task.status_report, phaseChangedAt: task.phase_changed_at });
  const work = workStatusOf(task);
  if (!reported || !work || work.state === 'working' || task.user_status?.transient) return null;
  // And only the status read from that report says on whom it waits (it carries its report's time: report-written.ts statusReportAt). One
  // read between the turn's phase move and its report says "not started" or "a message" (2026-12-26: the wait was forgotten on it).
  if (statusReportAt(task.user_status) !== r?.at) return null;
  if (!onItsLead(task) || asksOf(task) !== w.asks) { waits.delete(task.id); return null; }
  const now = task.phase_changed_at!;
  if (w.times.includes(now)) return null; // the row as it was before the turn's own phase move
  w.open = false;
  w.settledBy = r?.at;
  return keepTime(w, now);
}
function keepTime(w: OneWait, time: string): string[] {
  w.times = [...w.times, time].slice(-MAX_TIMES);
  return w.times;
}

export function _resetOwnTurnsForTesting(): void {
  waits.clear();
  started.clear();
}
