/**
 * The rows of a host's read copy (host-slice.ts), each made and written out once per store row.
 *
 * The stores replace a row on every write and never edit one (task-manager.ts taskStoreSnapshot,
 * session-tracker.ts sessionStoreView, board-store.ts getBoardView), so the same row object gives
 * the same copy row. A copy was rebuilt whole, every row made and written out again, about every
 * 3 s for every connected host (2026-12-14, the Mac: 0.37 builds a second, 11 to 18 MB allocated
 * per build, ~95% of them thrown away for an unchanged hash). Here each row's copy is kept beside
 * its store row: a build writes out only rows that are new, and finds that nothing changed by
 * comparing rows it kept.
 *
 * A kept row is shared by every copy that holds it: read only, never edited.
 */

import { cutEnd } from './text-cut.js';
import type { OfflineSliceSession, OfflineSliceTask } from '../providers/offline-host-core.js';
import type { OfflineSliceBoard } from '../providers/offline-board-core.js';
import type { SessionRecord, Task } from './types.js';
import { isInfraSessionError } from './session-error-kind.js';
import { engineCaps } from './agents/engine-registry.js';

/** One row of a copy and its JSON text (JSON.stringify of it). */
export interface Piece<T> {
  readonly obj: T;
  readonly json: string;
}

const DESCRIPTION_MAX = 2000;
/** Newest messages kept per board thread. */
const THREAD_TAIL = 40;

function clip(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, cutEnd(text, max))}…` : text;
}

/**
 * Whether the session executor would resume this session for a trigger fire
 * (routines/session-target.ts): a Claude Code session that is stopped, or whose
 * error the infrastructure caused (the fire proves its host is up). An error of
 * the session's own making, and another agent's engine, never.
 */
function resumableForTrigger(s: SessionRecord): boolean {
  // The host replays the session's own CLI command with --resume: native runtimes only.
  if (engineCaps(s.engine).runtimeKind !== 'native') return false;
  if (s.provider && s.provider !== 'cli') return false;
  if (s.process_status === 'error') return isInfraSessionError(s);
  return true;
}

/**
 * What a host's copy says of a session beside its id, ONE rule for the copy this server sends
 * the host (below) and the host's own server reading its copies (replica/away-trigger-delivery.ts).
 * `listable` is session-tracker.ts isListableSession(s).
 */
export function hostSessionFlags(s: SessionRecord, listable: boolean): { aside?: boolean; noResume?: boolean; acp?: boolean } {
  return {
    // An environment or lane session: never a message's address by name, nor a
    // reply's (session-send-core.ts, reply-routing.ts), so the host leaves those to us.
    ...(listable ? {} : { aside: true }),
    // The host resumes a stopped session for a trigger fire only where we would.
    ...(resumableForTrigger(s) ? {} : { noResume: true }),
    // An ACP session runs in the server's ACP worker, never a CLI of this host's registry: a
    // message to it is the server's to deliver (2026-11-10: a stray Claude CLI on a Codex id took one).
    ...(engineCaps(s.engine).runtimeKind === 'native' ? {} : { acp: true }),
  };
}

/** The queueable scalar fields a host copy carries. */
const SLICE_SCALARS = ['status', 'priority', 'due_date', 'start_date', 'end_date', 'sprint', 'focus_tier', 'wait_until'] as const;

/**
 * Every one is shipped, an unset one as its empty value: the host takes a field the copy
 * lacks as base 'unknown' (offline-host-core.ts taskFieldsRecord), so "no clock" must be
 * '' in the copy for an away park to carry a known base. pin_order is shipped when set.
 */
function sliceFields(t: Task): Partial<OfflineSliceTask> {
  const out: Record<string, unknown> = {};
  for (const f of SLICE_SCALARS) out[f] = typeof t[f] === 'string' ? t[f] : '';
  out.pinned = t.pinned === true;
  out.unread = t.unread === true;
  if (typeof t.pin_order === 'number' && Number.isFinite(t.pin_order)) out.pin_order = t.pin_order;
  out.tags = Array.isArray(t.tags) ? [...t.tags] : [];
  out.depends_on = Array.isArray(t.depends_on) ? [...t.depends_on] : [];
  if (t.field_at && Object.keys(t.field_at).length) out.field_at = { ...t.field_at };
  return out as Partial<OfflineSliceTask>;
}

let taskPieces = new WeakMap<Task, Piece<OfflineSliceTask>>();
/** Copy rows made, by kind: a test reads that an unchanged store row is never made again. */
const made = { tasks: 0, sessions: 0, boards: 0 };

/** A task's row in a copy, from the store's row alone. */
export function taskPiece(t: Task): Piece<OfflineSliceTask> {
  let piece = taskPieces.get(t);
  if (piece) return piece;
  const obj: OfflineSliceTask = {
    id: t.id,
    title: t.title,
    phase: t.phase,
    project: t.project || '',
    // An empty folder, parent or description is shipped as '': a field the copy lacks is
    // queued with base 'unknown', and an away write on it is then judged by time alone
    // (no merge, no conflict entry when it wins over a Mac edit made after this copy).
    group_id: t.group_id || '',
    parent_task_id: t.parent_task_id || '',
    description: t.description ? clip(t.description, DESCRIPTION_MAX) : '',
    ...(t.updated_at ? { updated_at: t.updated_at } : {}),
    // The other queueable fields and their per-field times (journal v2, section 7): an
    // away write's base is then the value the host showed, never 'unknown'. The long
    // texts (summary, note) stay out: a clipped copy would be a wrong base, and a
    // session's write cannot name them.
    ...sliceFields(t),
    // The session a message to the task goes to, as the server picks it (session-send-core.ts).
    ...((t.session_id || t.exec_session_id) ? { session_id: t.session_id || t.exec_session_id } : {}),
    // A lead's reply deadline differs (send-rules.ts replyKindOf): the daemon's offline send reads it.
    ...(t.org_role ? { org_role: t.org_role } : {}),
  } as OfflineSliceTask;
  made.tasks += 1;
  taskPieces.set(t, piece = { obj, json: JSON.stringify(obj) });
  return piece;
}

/** What a copy adds to a task's row from other rows: the lead that took over, its MEMORY.md sizes (in this order). */
export interface TaskExtras {
  handed_over_to?: { id: string; title: string; phase?: string };
  memory_chars?: number;
  memory_own?: number;
  memory_kept?: number;
}

let extraPieces = new WeakMap<Task, { json: string; piece: Piece<OfflineSliceTask> }>();
/**
 * The row with its extras after the row's own fields, as assigning them onto the row writes it.
 * Kept per row while its extras read the same.
 */
export function taskPieceWith(t: Task, extras: TaskExtras | null): Piece<OfflineSliceTask> {
  const base = taskPiece(t);
  if (!extras) return base;
  const json = JSON.stringify(extras);
  const kept = extraPieces.get(t);
  if (kept && kept.json === json) return kept.piece;
  // The row's text always has fields (an id), so its extras go before its closing brace.
  const piece = json === '{}' ? base : { obj: { ...base.obj, ...extras } as OfflineSliceTask, json: `${base.json.slice(0, -1)},${json.slice(1)}` };
  extraPieces.set(t, { json, piece });
  return piece;
}

/** What a session's row says beside the store row: its due notice and its reply tail (host-slice.ts). */
export interface SessionExtras {
  routing: { policy: string; due: string } | null;
  tail: string | null;
  listable: boolean;
}

let sessionPieces = new WeakMap<SessionRecord, { policy?: string; due?: string; tail: string | null; listable: boolean; piece: Piece<OfflineSliceSession> }>();
/** A session's row in a copy; kept per store row while its notice, tail and listing read the same. */
export function sessionPiece(s: SessionRecord, x: SessionExtras): Piece<OfflineSliceSession> {
  const kept = sessionPieces.get(s);
  if (kept && kept.policy === x.routing?.policy && kept.due === x.routing?.due && kept.tail === x.tail && kept.listable === x.listable) return kept.piece;
  const obj = {
    sid: s.claudeSessionId,
    ...(x.routing ? { taskRoutingPolicy: x.routing.policy, taskRoutingDue: x.routing.due } : {}),
    ...(x.tail ? { replyTail: x.tail } : {}),
    ...(s.taskId ? { taskId: s.taskId } : {}),
    ...(s.title ? { title: s.title } : {}),
    // An ACP session's `walnut` names itself by its worker's runtime id (acp-caller-sid.ts).
    ...(s.acpRuntimeId && s.acpRuntimeId !== s.claudeSessionId ? { runtimeId: s.acpRuntimeId } : {}),
    ...hostSessionFlags(s, x.listable),
    // A person stopped it: this host writes nothing into it but their own words (sessions/person-stop.ts).
    ...(s.personStop ? { personStop: s.personStop.id } : {}),
  } as OfflineSliceSession;
  made.sessions += 1;
  const piece = { obj, json: JSON.stringify(obj) };
  sessionPieces.set(s, { policy: x.routing?.policy, due: x.routing?.due, tail: x.tail, listable: x.listable, piece });
  return piece;
}

/** A Board as getBoardView gives it (frozen, the same object while its file is unchanged). */
export interface BoardViewLike {
  html: string;
  version: number;
  updated_at: string;
  updated_by: unknown;
  threads?: Record<string, readonly unknown[]>;
  marks?: Record<string, { state?: unknown; note?: unknown }>;
  projects?: unknown;
  choices?: unknown;
}

let boardPieces = new WeakMap<object, { taskId: string; piece: Piece<OfflineSliceBoard> }>();
/** A team Board's row in a copy, per Board view. */
export function boardPiece(taskId: string, b: BoardViewLike): Piece<OfflineSliceBoard> {
  const kept = boardPieces.get(b);
  if (kept && kept.taskId === taskId) return kept.piece;
  const obj = {
    taskId,
    html: b.html,
    version: b.version,
    updated_at: b.updated_at,
    updated_by: b.updated_by,
    threads: Object.fromEntries(Object.entries(b.threads ?? {}).map(([k, list]) => [k, list.slice(-THREAD_TAIL)])),
    marks: Object.fromEntries(Object.entries(b.marks ?? {}).map(([k, m]) => [k, { ...(m.state ? { state: m.state } : {}), ...(m.note ? { note: m.note } : {}) }])),
    projects: b.projects as unknown as Record<string, Record<string, unknown>>,
    choices: b.choices as unknown as Record<string, Record<string, unknown>>,
  } as OfflineSliceBoard;
  made.boards += 1;
  const piece = { obj, json: JSON.stringify(obj) };
  boardPieces.set(b, { taskId, piece });
  return piece;
}

/** Two lists of rows that write out the same text, in the same order. */
export function samePieces(a: readonly Piece<unknown>[], b: readonly Piece<unknown>[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && a[i]!.json !== b[i]!.json) return false;
  return true;
}

/** `[row,row,...]` as JSON.stringify writes an array of these rows. */
export function piecesJson(list: readonly Piece<unknown>[]): string {
  let out = '[';
  for (let i = 0; i < list.length; i++) out += (i ? ',' : '') + list[i]!.json;
  return `${out}]`;
}

/** Tests: copy rows made so far; and forget every kept row (the next build makes all of them again). */
export function _hostSlicePiecesMadeForTesting(): Readonly<typeof made> { return { ...made }; }
export function _forgetHostSlicePiecesForTesting(): void {
  taskPieces = new WeakMap();
  extraPieces = new WeakMap();
  sessionPieces = new WeakMap();
  boardPieces = new WeakMap();
}
