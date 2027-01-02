/**
 * A drained phase against the row it meets, where a turn's end may have moved the row first. Pure.
 *
 * The journals of an absence are read apart, in any order and days apart, and a turn's end may be heard before them
 * all. Its hand-back is dated when it was heard, so by time alone it would win over a phase the session or a person
 * set before that end: a task set to wait read "needs you" for good. So the row remembers the end beside its phase
 * (`turn_end`, task-field-times.ts turnEndOver), and a phase from a journal is judged against what it came before:
 *   - one made after the end is newer than the hand-back: it is taken, and the end is forgotten;
 *   - one made before it is judged against the phase the end replaced. Older: it loses. Newer: the end came after it,
 *     so the row shows what the end makes of it, and the end stays for the next record.
 * No order of the journals, no restart and no time between them changes the outcome.
 */
import { deriveStatusFromPhase, phaseFromStatus } from '../phase.js';
import { phaseTimeOf } from '../task-field-times.js';
import type { Task, TaskStatus } from '../types.js';
import type { FieldWrite } from './task-fields.js';

export interface PhaseJudgement {
  /** The write as the merge takes it (task-fields.ts resolveTaskFields). */
  fields: Record<string, FieldWrite>;
  /** The row as the merge reads it. */
  row: Task;
  /** The phase is taken: the `turn_end` the row keeps with it (null, none), and whether the end hands the task back at once. */
  taken?: { turnEnd: NonNullable<Task['turn_end']> | null; handedBack: boolean };
  /** The phase is older than the row's, though it was made on a value like it: it loses. */
  older?: { at: number; since: number };
}

/** The `turn_end` a row keeps with a phase made at `at` (ms): none where that is after the end, or the row has none. */
export function turnEndUnder(end: Task['turn_end'], at: number): NonNullable<Task['turn_end']> | null {
  return end && at < Date.parse(end.at) ? { at: end.at, under: new Date(at).toISOString() } : null;
}

/** `over`: the write is the last word whatever moved the row since (apply-fields.ts phaseOver), so no time is asked. */
export function phaseAgainstRow(cur: Task, given: Record<string, FieldWrite>, timeOf: (w: FieldWrite) => number, over: boolean): PhaseJudgement {
  const end = cur.turn_end;
  const fields = end ? statusAsPhase(cur, given) : given;
  const w = fields.phase;
  if (!w) return { fields, row: cur };
  const at = timeOf(w);
  const since = end ? Date.parse(end.under) || 0 : phaseTimeOf(cur);
  // The row took the value this was made on again since: no only change, an older one. A close asks who wanted the
  // task since, not when its phase moved (sessions/person-delivery.ts closeStands).
  const older = at < since && w.base === cur.phase && w.value !== cur.phase && (!!end || w.value !== 'COMPLETE');
  if (!over && older) return { fields, row: cur, older: { at, since } };
  if (!end || (!over && at <= since)) return { fields, row: cur };
  const turnEnd = turnEndUnder(end, at);
  // A turn's end moves a task at work to the person; what waits, is to do or is complete stays so.
  const handedBack = !!turnEnd && w.value === 'IN_PROGRESS';
  return {
    // The hand-back is nobody's word about the task, so there is no conflict with it to list.
    fields: { ...fields, phase: { ...w, base: cur.phase, value: handedBack ? 'NEED_ACTION' : w.value } },
    row: { ...cur, field_at: { ...cur.field_at, phase: end.under } },
    taken: { turnEnd, handedBack },
  };
}

/** A write that names the status alone moves the phase too where the row's status is another (apply-fields.ts phaseWritten). */
function statusAsPhase(cur: Readonly<Task>, fields: Record<string, FieldWrite>): Record<string, FieldWrite> {
  const { status, ...rest } = fields;
  if (!status || rest.phase || typeof status.value !== 'string' || status.value === deriveStatusFromPhase(cur.phase)) return fields;
  return { ...rest, phase: { ...status, value: phaseFromStatus(status.value as TaskStatus) } };
}
