/**
 * A task has ONE ACTIVE session at a time, and a session belongs to at most one
 * task. Over its life a task may hold several: switching engines inside the task
 * (engine-switch.ts, 2026-10-29) ends the active session and starts a new one,
 * and the earlier session stays linked as history, archived with an
 * `engine_switched:` reason (engine-switch-marker.ts). Such a row is not "the
 * task's session" for any guard here. A move to another host or folder stays in the
 * task too (task_move, task_transfer); work the user wants as a new task is a fork.
 *
 * The rule lives on the session store, the source of truth: every write that
 * would give a task a second row is refused in code, and SQLite triggers
 * (armed once the legacy data is split) refuse it too. Triggers, not a unique
 * index: the store writes a row it does not hold with INSERT OR REPLACE, which settles a unique
 * conflict by DELETING the other row, so an index would turn any write that
 * slips past the guard into a silent loss of the task's conversation. A trigger
 * aborts the write instead. Task-side fields (`session_id`, the legacy
 * plan/exec slots, `session_ids`) are a cache that names that one session.
 *
 * The triggers are TEMP: they belong to this build's connection, never to the
 * file. A Walnut from before the rule (0.6.17, the Node release a user rolls
 * back to) still gives a task a second session when it executes a plan or
 * starts one for an existing task; with the triggers in the file that write
 * aborted after the CLI had started, so the session ran unrecorded. Without
 * them the old build works as it always did, and the next start of this build
 * splits the task again (split-multi-session-tasks.ts). Files that carry the
 * triggers from an earlier build lose them on the next open.
 */
import type { Database as DatabaseType } from '../../lib/sqlite.js';
import { START_NOT_SENT, type SessionRecord } from '../types.js';
import { ENGINE_SWITCHED_PREFIX } from './engine-switch-marker.js';

export const ONE_SESSION_PER_TASK_TRIGGERS = ['sessions_one_per_task_insert', 'sessions_one_per_task_update'] as const;
/** The unique index an earlier build of this change created; dropped on sight. */
const RETIRED_INDEX = 'sessions_one_per_task';
/** The message SQLite raises when a write would give a task a second session. */
export const ONE_SESSION_PER_TASK_ABORT = 'one session per task';

/** ACP identity migration keeps the old row as an archived pointer to the new
 *  one for a moment (session-tracker stageAcpSessionIdMigration); it is not a
 *  second conversation. */
export const ACP_REDIRECT_PREFIX = 'acp_identity_replaced:';

/** The rows that count as a task's (active) session. Kept as SQL so the guard and
 *  the triggers can never disagree. An engine switch's earlier session is history. */
function taskRowSql(t: string): string {
  const not = (prefix: string) => `COALESCE(substr(${t}archive_reason, 1, ${prefix.length}), '') <> '${prefix}'`;
  return `${t}task_id IS NOT NULL AND ${t}task_id <> '' AND ${not(ACP_REDIRECT_PREFIX)} AND ${not(ENGINE_SWITCHED_PREFIX)}`;
}
export const TASK_SESSION_ROW_SQL = taskRowSql('');

export class TaskSessionTakenError extends Error {
  readonly status = 409;
  readonly code = 'task_has_session';
  constructor(
    readonly taskId: string,
    readonly existingSessionId: string,
    readonly attemptedSessionId: string,
  ) {
    super(
      `Task ${taskId} already has its active session ${existingSessionId}; a task has one active session at a time. `
      + 'Continue it with task_send, switch its engine with task_switch_engine, or start new work as a new task (task_create).',
    );
    this.name = 'TaskSessionTakenError';
  }
}

/**
 * A start of a task that already has its live session: the refusal's first sentence and the
 * whole answer (task-start.ts alreadyStarted, and a host's own start while the leader is away,
 * replica/away-starts.ts, which answers it the same way).
 */
export function sessionExistsWords(task: { id: string; title?: string }): { head: string; message: string } {
  const head = `Task "${task.title ?? ''}" is already started or starting.`;
  return { head, message: `${head} Continue with task_send {"to":"${task.id}","text":"..."}.` };
}

/** What a person who pressed Start reads after the head, in place of the send: the answer carries the session to open. */
export const SESSION_EXISTS_PERSON = 'Nothing more was started. Open it to read it or write to it.';

/** The session id that already belongs to `taskId`, other than `sessionId`. */
export function otherTaskSessionId(handle: DatabaseType, taskId: string, sessionId: string): string | null {
  if (!taskId) return null;
  const row = handle
    .prepare(`SELECT claude_session_id FROM sessions WHERE task_id = ? AND claude_session_id <> ? AND ${TASK_SESSION_ROW_SQL} LIMIT 1`)
    .get(taskId, sessionId) as { claude_session_id: string } | undefined;
  return row?.claude_session_id ?? null;
}

export function assertTaskSessionFree(handle: DatabaseType, taskId: string, sessionId: string): void {
  const other = otherTaskSessionId(handle, taskId, sessionId);
  if (other) throw new TaskSessionTakenError(taskId, other, sessionId);
}

/** How many tasks still hold more than one session row. */
export function countTasksWithSeveralSessions(handle: DatabaseType): number {
  const row = handle.prepare(SEVERAL_SESSIONS_SQL).get() as { n: number };
  return row.n;
}

/** countTasksWithSeveralSessions's statement (`n`), for a read off the loop thread. */
export const SEVERAL_SESSIONS_SQL = `SELECT COUNT(*) AS n FROM (SELECT task_id FROM sessions WHERE ${TASK_SESSION_ROW_SQL} GROUP BY task_id HAVING COUNT(*) > 1)`;

const TRIGGER_NAMES_SQL = ONE_SESSION_PER_TASK_TRIGGERS.map(() => '?').join(', ');

/**
 * Remove the guard triggers an earlier build stored in the file itself, where a
 * Walnut from before the rule meets them after a rollback. Returns how many went.
 */
export function dropFileGuardTriggers(handle: DatabaseType): number {
  const names = handle
    .prepare(`SELECT name FROM main.sqlite_master WHERE type = 'trigger' AND name IN (${TRIGGER_NAMES_SQL})`)
    .pluck()
    .all(...ONE_SESSION_PER_TASK_TRIGGERS) as string[];
  for (const name of names) handle.exec(`DROP TRIGGER IF EXISTS main."${name}"`);
  return names.length;
}

/**
 * Arm the guard triggers on this connection once no task holds two rows.
 * Returns false (and arms nothing) while legacy duplicates remain: the in-code
 * guard still refuses every new duplicate, and the split migration removes the
 * old ones. TEMP triggers, so the file never carries them (see the header).
 */
export function ensureOneSessionPerTaskGuard(handle: DatabaseType, several?: number): boolean {
  handle.exec(`DROP INDEX IF EXISTS ${RETIRED_INDEX}`);
  dropFileGuardTriggers(handle);
  const present = handle
    .prepare(`SELECT COUNT(*) AS n FROM temp.sqlite_master WHERE type = 'trigger' AND name IN (${TRIGGER_NAMES_SQL})`)
    .get(...ONE_SESSION_PER_TASK_TRIGGERS) as { n: number };
  if (present.n === ONE_SESSION_PER_TASK_TRIGGERS.length) return true;
  // `several`: the caller counted already (off the loop).
  if ((several ?? countTasksWithSeveralSessions(handle)) > 0) return false;
  const clash = `${taskRowSql('NEW.')} AND EXISTS (SELECT 1 FROM main.sessions s WHERE s.task_id = NEW.task_id
    AND s.claude_session_id <> NEW.claude_session_id AND ${taskRowSql('s.')})`;
  const abort = `BEGIN SELECT RAISE(ABORT, '${ONE_SESSION_PER_TASK_ABORT}'); END`;
  handle.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${ONE_SESSION_PER_TASK_TRIGGERS[0]} BEFORE INSERT ON main.sessions WHEN ${clash} ${abort}`);
  handle.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${ONE_SESSION_PER_TASK_TRIGGERS[1]} BEFORE UPDATE OF task_id, archive_reason ON main.sessions WHEN ${clash} ${abort}`);
  return true;
}

const LOST_CONVERSATION_REASONS = new Set(['conversation_never_persisted', 'remote_conversation_lost']);
const FAILED_START_REASONS = new Set(['awaiting_spawn', 'api_error']);
/** What an engine switch writes on the session it makes or resumes (engine-switch.ts). */
export const ENGINE_SWITCH_MARKS = ['engineSwitch', 'resumedBySwitch', 'switchContext'] as const satisfies ReadonlyArray<keyof SessionRecord>;

/**
 * Proof that no CLI ever ran under this session: its start never reached its host (START_NOT_SENT,
 * cleared at its first init), whatever a later reconcile wrote as its reason. 2026-12-30: four such
 * rows were relabelled, so the retry went into them and ran in the failed start's mode and folder.
 * Not one restart recovery took on: that one holds the start's words and starts it again itself.
 */
export function startNeverReachedHost(record: SessionRecord): boolean {
  return record.startRefused?.kind === START_NOT_SENT && !record.firstTurnAt && !record.pid && !record.restartLoss
    && record.process_status !== 'running' && record.process_status !== 'idle'
    && !ENGINE_SWITCH_MARKS.some((mark) => record[mark]);
}

/**
 * True only when the session never held a conversation worth continuing: its
 * transcript is known lost, or its start failed before a single turn ran. Such
 * a row may be replaced by a new session on the same task (the old row is
 * deleted, so the task still has one). Anything uncertain counts as a
 * conversation: the start resumes it, and a resume that finds nothing archives
 * it as lost, after which the next start replaces it.
 */
export function sessionHasNoConversation(record: SessionRecord): boolean {
  if (record.archive_reason && LOST_CONVERSATION_REASONS.has(record.archive_reason)) return true;
  // An engine switch made it (or resumed it) with the task's conversation in its first message:
  // it holds that conversation even when its first turn failed (2026-11-24: a failed Pi session
  // counted as empty, so the next switch started a bare session and the carried context was lost).
  // So a start continues it, never replaces it; an engine that keeps failing is left by switching
  // engines, which carries that conversation on.
  if (ENGINE_SWITCH_MARKS.some((mark) => record[mark])) return false;
  if (startNeverReachedHost(record)) return true;
  if (!record.status_reason || !FAILED_START_REASONS.has(record.status_reason)) return false;
  if (record.process_status === 'running' || record.process_status === 'idle') {
    return record.status_reason === 'awaiting_spawn' && !record.pid;
  }
  return record.contextTokens == null
    && !record.lastCompactUuid
    && !record.summary
    && (record.messageCount ?? 0) <= 1;
}
