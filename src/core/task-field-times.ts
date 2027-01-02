/**
 * Per-field change times on a task (`task.field_at`, docs/plan/walnut-replica-servers-impl.md
 * section 7). The offline drain decides "newer" per field: a replica's write made at a
 * host time T (shifted to this server's clock) beats the Mac's value of that field only
 * when the Mac changed it before T. One `updated_at` cannot say that: an unrelated edit
 * (a pin, a sync pull) would make every field look new.
 *
 * Stamped at the two places every task row is written (task-manager.ts `writeStore` and
 * `updateTaskRaw`), by diffing the row before and after, so no write path can forget it.
 * A replay names the time to stamp (`updateTaskRaw`'s `fieldTimes` option): the record's
 * shifted `at`, never the drain's wall clock, so two host journals drained in either order
 * end the same. The stamp is an argument of that ONE row write, never ambient state: an
 * async-context override leaked into every write the drain's events caused on other tasks
 * (a woken parent's phase stamped hours in the past).
 */

import type { Task } from './types.js';

/**
 * The fields a replica may write while the Mac is away; their change times are kept. A host's
 * queueable fields, and the two only the cloud companion writes (offline-merge/companion-task-fields.ts:
 * a watch, a Brief), so the drain judges a companion's watch or Brief against the Mac's own change of
 * that field, never against an unrelated edit of the row.
 */
export const TIMED_TASK_FIELDS = [
  'title', 'phase', 'priority', 'project', 'group_id', 'due_date', 'start_date', 'end_date', 'pinned', 'tags',
  'summary', 'description', 'note', 'sprint', 'unread', 'focus_tier', 'pin_order', 'depends_on', 'wait_until', 'parent_task_id', 'watched_at', 'background_at',
  'watch', 'brief',
] as const;

/** The time one replayed row write stamps: `at`, or `fields[f]` for a field named there. */
export interface FieldStamp { at: string; fields?: Record<string, string> }

/** Two stored values are the same field value (absent, null and '' alike for strings; arrays by content). */
export function sameFieldValue(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): string => {
    if (v === undefined || v === null || v === '') return 'null';
    if (Array.isArray(v) && v.length === 0) return 'null';
    if (v === false) return 'null';
    return JSON.stringify(v);
  };
  return norm(a) === norm(b);
}

/**
 * `sameFieldValue` for field `f`. Tags are a set: another order is no change of them (a create that adds
 * a mark of its own stores them in another order than the host that made it). A watch is the same watch
 * whatever its clock last noted (`polled_at`, written by the Mac's watch pass, sessions/task-watch.ts).
 * So neither reads as the Mac changing the field, in its field time or in the drain's merge.
 */
export function sameTaskFieldValue(f: string, a: unknown, b: unknown): boolean {
  if (f === 'tags' && Array.isArray(a) && Array.isArray(b)) return sameFieldValue([...a].sort(), [...b].sort());
  if (f !== 'watch') return sameFieldValue(a, b);
  const bare = (v: unknown): unknown => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !('polled_at' in v)) return v;
    const { polled_at: _clock, ...rest } = v as Record<string, unknown>;
    return rest;
  };
  return sameFieldValue(bare(a), bare(b));
}

/**
 * The field_at `after` should store: `before`'s times, with every timed field that
 * differs stamped now (or at `stamp`, a replay's time). Returns null when nothing changed.
 * `project` and `group_id` are one compound field (section 7): both move together.
 * `unasked`: nobody asked for a phase it moves (phaseAskedAt); a close never asks for the task open.
 */
export function stampedFieldTimes(before: Partial<Task> | undefined, after: Partial<Task>, stamp?: FieldStamp, unasked = false): Record<string, string> | null {
  if (!before) return null;
  const o = stamp;
  const at = o?.at ?? new Date().toISOString();
  const timeOf = (f: string): string => o?.fields?.[f] ?? at;
  const prev = (after.field_at ?? before.field_at ?? {}) as Record<string, string>;
  let next: Record<string, string> | null = null;
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  for (const f of TIMED_TASK_FIELDS) {
    if (sameTaskFieldValue(f, b[f], a[f])) continue;
    next ??= { ...prev };
    next[f] = timeOf(f);
    if (f === 'phase') {
      delete next.phase_asked;
      delete next.phase_asked_with;
      const moved = Date.parse(next.phase ?? '');
      // No later than the move itself: a row can read as made after what happened to it elsewhere.
      const asked = unasked || a.phase === 'COMPLETE' ? phaseAskedAt(before as TimedRow) || Math.min(fieldTimeOf(before as TimedRow, 'phase'), moved) : Math.max(moved, phaseAskedAt(before as TimedRow));
      if (asked) { next.phase_asked = new Date(asked).toISOString(); next.phase_asked_with = next.phase; }
    }
    if (f === 'project' || f === 'group_id') { next.project = timeOf('project'); next.group_id = timeOf('group_id'); }
  }
  return next;
}

/**
 * `task.field_at` with every timed field that has no time of its own frozen at the row's
 * CURRENT fallback (updated_at, else created_at), for a drain write about to move
 * updated_at: fieldTimeOf then never reads the drain's own clock for a field the write
 * did not change, so a later base-unknown write on that field is judged against the
 * time the Mac really last could have changed it, in every drain order and batching.
 * Null when every field already has a time, or the row has no time to freeze at.
 */
export function frozenFieldTimes(task: TimedRow): Record<string, string> | null {
  const fallback = Number.isFinite(Date.parse(task.updated_at ?? '')) ? task.updated_at
    : Number.isFinite(Date.parse(task.created_at ?? '')) ? task.created_at : undefined;
  if (!fallback) return null;
  const own = (task.field_at ?? {}) as Record<string, string>;
  const missing = TIMED_TASK_FIELDS.filter((f) => !Number.isFinite(Date.parse(own[f] ?? '')));
  if (!missing.length) return null;
  const out = { ...own };
  for (const f of missing) out[f] = (f === 'phase' && phaseFallback(task)) || fallback;
  return out;
}

type TimedRow = Pick<Task, 'field_at' | 'updated_at' | 'created_at'> & Partial<Pick<Task, 'phase' | 'phase_changed_at' | 'completed_at'>>;

/** The phase of a row from before field times has one of its own: an unrelated edit since moved updated_at, never this. */
function phaseMovedAt(task: TimedRow): string | undefined {
  return [task.phase_changed_at, task.completed_at].find((at) => Number.isFinite(Date.parse(at ?? '')));
}

/** What stands in for the phase's own time: when it moved, else (a phase no write ever moved) when the task was made. */
function phaseFallback(task: TimedRow): string | undefined {
  return phaseMovedAt(task) ?? (task.phase === 'TODO' ? task.created_at : undefined);
}

/** When the task took its phase (ms); 0 when it never moved, or no field says. */
export function phaseTimeOf(task: TimedRow): number {
  return Date.parse(task.field_at?.phase ?? phaseMovedAt(task) ?? '') || 0;
}

/**
 * `turn_end` for a hand-back at a turn's end that replaces the phase of `task`: when the turn ended (`endedAt`, ms,
 * where its host says; else now), and how long the phase it ends had stood. A message that asked for the task since
 * that phase began is part of what ends. A phase read later from a journal of an absence is judged by the two
 * (offline-merge/phase-under-turn-end.ts).
 */
export function turnEndOver(task: TimedRow, endedAt?: number): NonNullable<Task['turn_end']> {
  const now = Date.now();
  return {
    at: new Date(Math.min(endedAt || now, now)).toISOString(),
    under: new Date(Math.max(phaseTimeOf(task), phaseAskedAt(task))).toISOString(),
  };
}

/** Whether a row write that moves the phase ends the `turn_end` of the row: every one does but one that writes it anew. */
export function dropsTurnEnd(before: Partial<Task> | undefined, after: Partial<Task>): boolean {
  const had = before?.turn_end;
  if (!had || after.phase === undefined || after.phase === before.phase) return false;
  return !after.turn_end || (after.turn_end.at === had.at && after.turn_end.under === had.under);
}

/**
 * When somebody last ASKED for the task to be open (ms), 0 when no time of it is kept: an open phase they
 * picked, or a message that would reopen a complete task (a person's, another task's), also one into a
 * task at work, which moves no phase. What moves the phase since without anybody asking (a session's turn
 * that starts, ends or fails, its report, a wait's clock) never takes a task out of COMPLETE online, so it
 * beats no close that drains after it (sessions/person-delivery.ts closeStands).
 * `field_at` keeps it: `phase_asked`, and `phase_asked_with`, the phase's own time it was kept beside. Beside
 * another phase time it is void: something that keeps no such clock wrote the phase since.
 */
export function phaseAskedAt(task: Pick<TimedRow, 'field_at'>): number {
  const t = task.field_at;
  return t?.phase_asked_with && t.phase_asked_with === t.phase ? Date.parse(t.phase_asked ?? '') || 0 : 0;
}

/** `field_at` with an ask at `at` (ms) kept beside the phase the task is in, or null when a later one is. */
export function askedFieldTimes(task: TimedRow, at: number): Record<string, string> | null {
  if (at <= phaseAskedAt(task)) return null;
  const phase = task.field_at?.phase ?? new Date(fieldTimeOf(task, 'phase')).toISOString();
  return { ...(task.field_at ?? {}), phase, phase_asked: new Date(at).toISOString(), phase_asked_with: phase };
}

/**
 * `field_at` with the later times `later` of fields a replayed write left as they were. The phase keeps its
 * ask beside its new time, and an open phase picked again is asked for again (phaseAskedAt).
 */
export function laterFieldTimes(task: TimedRow, later: Array<[string, number]>): Record<string, string> {
  const field_at = { ...(task.field_at ?? {}) } as Record<string, string>;
  for (const [f, t] of later) field_at[f] = new Date(t).toISOString();
  const phase = later.find(([f]) => f === 'phase')?.[1];
  const asked = phase === undefined ? 0 : Math.max(phaseAskedAt(task), task.phase === 'COMPLETE' ? 0 : phase);
  if (asked) { field_at.phase_asked = new Date(asked).toISOString(); field_at.phase_asked_with = field_at.phase; }
  return field_at;
}

/** When the Mac last changed field `f` of `task` (ms), falling back to phaseFallback (the phase), updated_at, then created_at. */
export function fieldTimeOf(task: TimedRow, f: string): number {
  const own = task.field_at?.[f] ?? (f === 'phase' ? phaseFallback(task) : undefined);
  const t = Date.parse(own ?? '');
  if (Number.isFinite(t)) return t;
  return Date.parse(task.updated_at ?? '') || Date.parse(task.created_at ?? '') || 0;
}
