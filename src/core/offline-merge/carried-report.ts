/**
 * What a close said, carried from the cloud companion to the Mac with the close (2026-12-16): a
 * session's task_complete through the companion with `result`, `evidence` or `not_done` wrote its
 * report on the companion's row only, and the Mac showed the task COMPLETE with no report, and a
 * not_done that should read Partial read as done.
 *
 * The companion sends the report its close wrote (the words, who gave them, a settle of held items
 * made with it), on the update op (task-queue.ts) and on its journal record (companion-journal.ts
 * journalTaskFields). The Mac writes it in one row write, timed at that close, only while the close
 * stands and no later report is on the row: a replay writes the same report again (idempotent), a
 * reopen or a later close of the Mac's own keeps it off, and a later close's report from the same
 * outage replaces an earlier one's.
 */

import type { Task } from '../types.js';

/** A settle of the held items made with the close (TaskResultReport.settled). */
export interface CarriedSettle {
  at: string;
  by?: string;
  how: 'taken' | 'dropped';
  note?: string;
}

/** The words of a close's report and who gave it; never a field the Mac merges. */
export interface CarriedReport {
  result?: string;
  evidence?: string[];
  not_done?: string[];
  /** Who gave it (TaskResultReport.by: 'human' or 'task:<id>'). */
  by?: string;
  /** The session that gave it. */
  sessionId?: string;
  settled?: CarriedSettle;
}

const strings = (v: unknown, max: number): string[] | undefined =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') && v.length <= max ? (v as string[]) : undefined;
const WRITER = /^(human|unknown|task:[A-Za-z0-9_-]{1,80})$/;
const isTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/** A report written by this close, not an earlier one: the close route writes it just before the completion. */
const OWN_REPORT_BEFORE_MS = 60_000;
const OWN_REPORT_AFTER_MS = 5_000;

/**
 * The report this row's close wrote (via `complete`, or settled with it), as the companion carries it;
 * undefined when the close wrote none (a report an earlier close left on the row is never carried again).
 * A close that said nothing carries its writer alone: on the Mac it ends an earlier Partial, as online.
 */
export function carriedReportOf(task: Pick<Task, 'result_report' | 'completed_at'>): CarriedReport | undefined {
  const r = task.result_report;
  const closedAt = Date.parse(task.completed_at ?? '');
  if (!r || !Number.isFinite(closedAt)) return undefined;
  const settled = r.settled ?? r.owed?.settled;
  const wroteAt = Math.max(Date.parse(r.at ?? '') || 0, Date.parse(settled?.at ?? '') || 0);
  if (!(wroteAt >= closedAt - OWN_REPORT_BEFORE_MS && wroteAt <= closedAt + OWN_REPORT_AFTER_MS)) return undefined;
  if (r.via !== 'complete' && !settled) return undefined;
  return {
    ...(r.result ? { result: r.result } : {}),
    ...(r.evidence?.length ? { evidence: r.evidence } : {}),
    ...(r.not_done?.length ? { not_done: r.not_done } : {}),
    ...(r.by ? { by: r.by } : {}),
    ...(r.sessionId ? { sessionId: r.sessionId } : {}),
    ...(settled ? { settled: { at: settled.at, how: settled.how, ...(settled.by ? { by: settled.by } : {}), ...(settled.note ? { note: settled.note } : {}) } } : {}),
  };
}

/** A carried report read from the wire or a record: undefined unless every part has its shape. */
export function readCarriedReport(raw: unknown): CarriedReport | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const result = typeof r.result === 'string' && r.result.length <= 4000 ? r.result : undefined;
  const evidence = strings(r.evidence, 200);
  const notDone = strings(r.not_done, 200);
  if ((r.result !== undefined && !result) || (r.evidence !== undefined && !evidence) || (r.not_done !== undefined && !notDone)) return undefined;
  let settled: CarriedSettle | undefined;
  if (r.settled !== undefined) {
    const s = r.settled as Record<string, unknown> | null;
    if (!s || typeof s !== 'object' || !isTime(s.at) || (s.how !== 'taken' && s.how !== 'dropped')) return undefined;
    if (s.note !== undefined && !(typeof s.note === 'string' && s.note.length <= 2000)) return undefined;
    settled = { at: s.at, how: s.how, ...(typeof s.by === 'string' && WRITER.test(s.by) ? { by: s.by } : {}), ...(typeof s.note === 'string' ? { note: s.note } : {}) };
  }
  const by = typeof r.by === 'string' && WRITER.test(r.by) ? r.by : undefined;
  const sessionId = typeof r.sessionId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(r.sessionId) ? r.sessionId : undefined;
  return {
    ...(result ? { result } : {}), ...(evidence?.length ? { evidence } : {}), ...(notDone?.length ? { not_done: notDone } : {}),
    ...(by ? { by } : {}), ...(sessionId ? { sessionId } : {}), ...(settled ? { settled } : {}),
  };
}

/** A replay's record time moves with its drain's measured clock offset (a remeasure's jitter, under a round trip). */
const CLOSE_AT_SLACK_MS = 2_000;

/**
 * Whether the close made at `closeAt` (the drain's time of its record, the completion time the Mac
 * gave it: apply-fields.ts phaseDerivedFields) still stands on this row, with no later report on it.
 * A reopen and a later close of the Mac's own (another completion time) and a report the Mac wrote
 * after it read false; the report this close already wrote (timed at it) reads true, so a replay
 * writes the same again.
 */
export function closeStandsUnreported(cur: Pick<Task, 'phase' | 'completed_at' | 'result_report'>, closeAt: number): boolean {
  if (cur.phase !== 'COMPLETE' || !cur.completed_at || !(Math.abs(Date.parse(cur.completed_at) - closeAt) <= CLOSE_AT_SLACK_MS)) return false;
  return !(Date.parse(cur.result_report?.at ?? '') > closeAt);
}

/**
 * Write a carried report on the Mac once its close is in (applied by this drain, or by an earlier one
 * that stopped before the report: a replay finishes it), in one row write checked by
 * closeStandsUnreported. A close that said nothing ends a Partial only, as online (web/routes/task-v1.ts).
 * A store failure throws: the record or op stays to be retried. True when it was written.
 */
export async function applyCarriedReport(taskId: string, raw: unknown, closeAt: number): Promise<boolean> {
  const report = readCarriedReport(raw);
  if (!report || !Number.isFinite(closeAt)) return false;
  const [{ updateTaskRaw }, { isPartial }] = await Promise.all([import('../task-manager.js'), import('../peers/structured-reply.js')]);
  const plain = !report.result && !report.evidence?.length && !report.not_done?.length && !report.settled;
  const { task, changed } = await updateTaskRaw(taskId, (cur) => {
    if (!closeStandsUnreported(cur, closeAt)) return null;
    if (plain && !isPartial(cur.result_report)) return null;
    return { result_report: { via: 'complete', at: new Date(closeAt).toISOString(), ...report } };
  }, { source: 'result-report', push: false });
  if (!changed || !task) return false;
  // Surfaces learn of it (the Board's Partial), as noteResultReport tells them.
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'result-report' });
  return true;
}
