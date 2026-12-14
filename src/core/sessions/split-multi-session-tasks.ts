/**
 * One-time move to one-session-per-task (sessions/one-session-per-task.ts).
 *
 * Before 2026-10-21 a task could collect several sessions (plan then execute,
 * retries, rewinds into a copy, restarts after a lost conversation). Each such
 * task keeps ONE session: the one its `session_id` names when that row exists,
 * else its most recently active one. The others are detached: their row loses
 * the task link and records `legacyTaskId`, and the task lists them in
 * `legacy_session_ids` (history only). No task is created, so no sync plugin
 * sees a new item. Once no task holds two rows the guard triggers are created, and
 * from then on SQLite refuses a second session as well.
 *
 * Idempotent: a second run finds nothing to split and only re-checks the guard.
 */
import { getDb, readSessionRowsOffLoop } from '../session-db.js';
import { log } from '../../logging/index.js';
import { ensureOneSessionPerTaskGuard, SEVERAL_SESSIONS_SQL, TASK_SESSION_ROW_SQL } from './one-session-per-task.js';
import { ENGINE_SWITCHED_PREFIX } from './engine-switch-marker.js';

interface Row { claude_session_id: string; task_id: string; last_active_at: string | null; archived: number | null; message_count: number | null }

export interface SplitResult { tasks: number; detached: number; guardReady: boolean }

/**
 * Writes the split makes between two turns of the loop. Each write's awaits resolve at once, so
 * without a turn the whole split was one: a store with 6,258 rows to detach (4 sessions a task)
 * held the loop 30 to 36 s of CPU at a leader's start (tests/core/session-store-boot-budget.test.ts,
 * 2026-12-14).
 */
export const SPLIT_TURN_WRITES = 25;

function pickKeeper(rows: Row[], taskSessionId: string | undefined): Row {
  // A row with no messages (a warm session that took the link, a start that
  // never got a turn) never wins over one that holds the conversation.
  const talked = rows.filter((r) => (r.message_count ?? 0) > 0);
  const pool = talked.length > 0 ? talked : rows;
  const named = taskSessionId ? pool.find((r) => r.claude_session_id === taskSessionId) : undefined;
  if (named) return named;
  return [...pool].sort((a, b) => {
    const live = Number(!a.archived) - Number(!b.archived);
    if (live !== 0) return -live;
    return (b.last_active_at ?? '').localeCompare(a.last_active_at ?? '');
  })[0];
}

/**
 * A Walnut from before engine switches (0.6.19 to 0.6.21) splits a task's earlier
 * sessions off at its start, as it did any second session. After rolling forward
 * again they are the task's history once more: linked back, still archived.
 */
async function relinkSwitchedSessions(db: NonNullable<ReturnType<typeof getDb>>): Promise<number> {
  const rows = db.prepare(
    `SELECT claude_session_id AS sid, json_extract(payload, '$.legacyTaskId') AS task FROM sessions
       WHERE (task_id IS NULL OR task_id = '') AND substr(archive_reason, 1, ${ENGINE_SWITCHED_PREFIX.length}) = '${ENGINE_SWITCHED_PREFIX}'
       AND json_valid(payload) AND json_extract(payload, '$.legacyTaskId') IS NOT NULL`,
  ).all() as Array<{ sid: string; task: string }>;
  if (rows.length === 0) return 0;
  const { updateSessionRecord } = await import('../session-tracker.js');
  const { updateTaskRaw } = await import('../task-manager.js');
  for (const { sid, task } of rows) {
    await updateSessionRecord(sid, { taskId: task, legacyTaskId: undefined });
    await updateTaskRaw(task, (cur) => ({ legacy_session_ids: (cur.legacy_session_ids ?? []).filter((id) => id !== sid) }),
      { source: 'one-session-per-task', emitEvent: false, push: false }).catch(() => {});
  }
  log.session.info('engine switch: earlier sessions an older Walnut split off are linked back', { count: rows.length });
  return rows.length;
}

export async function splitMultiSessionTasks(): Promise<SplitResult> {
  const db = getDb();
  if (!db) return { tasks: 0, detached: 0, guardReady: false };
  await relinkSwitchedSessions(db).catch((err) => log.session.warn('engine switch: relinking earlier sessions failed', {
    error: err instanceof Error ? err.message : String(err),
  }));
  // Off the loop: once a start, and it reads every row (31 MB on a leader's cold start of the user's size, 2026-12-14).
  const rows = await readSessionRowsOffLoop(
    `SELECT claude_session_id, task_id, last_active_at, archived, message_count FROM sessions WHERE ${TASK_SESSION_ROW_SQL}
       AND task_id IN (SELECT task_id FROM sessions WHERE ${TASK_SESSION_ROW_SQL} GROUP BY task_id HAVING COUNT(*) > 1)`,
  ) as Row[];
  const byTask = new Map<string, Row[]>();
  for (const row of rows) byTask.set(row.task_id, [...(byTask.get(row.task_id) ?? []), row]);

  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  let writes = 0;
  const turn = async () => {
    if (++writes % SPLIT_TURN_WRITES === 0) await new Promise<void>((resolve) => { setImmediate(resolve); });
  };
  let detached = 0;
  for (const [taskId, group] of byTask) {
    const task = await getTask(taskId).catch(() => undefined);
    const keeper = pickKeeper(group, task?.session_id);
    const others: string[] = [];
    for (const r of group) {
      if (r === keeper) continue;
      // Judged again as the row stands when its turn comes: one moved to another task since the read keeps that.
      const moved = await updateSessionRecordConditionally(r.claude_session_id, { taskId: '', legacyTaskId: taskId }, (current) => current.taskId === taskId, { judgeStub: true });
      await turn();
      if (!moved) continue;
      others.push(r.claude_session_id);
      detached++;
    }
    if (task) {
      const keep = keeper.claude_session_id;
      await updateTaskRaw(task.id, (current) => {
        const legacy = new Set([...(current.legacy_session_ids ?? []), ...others,
          ...(current.session_ids ?? []).filter((id) => id !== keep)]);
        return {
          session_ids: [keep],
          legacy_session_ids: [...legacy],
          ...(current.session_id && current.session_id !== keep ? { session_id: keep } : {}),
          ...(current.plan_session_id && current.plan_session_id !== keep ? { plan_session_id: undefined } : {}),
          ...(current.exec_session_id && current.exec_session_id !== keep ? { exec_session_id: undefined } : {}),
        };
      }, { source: 'one-session-per-task', emitEvent: false, push: false });
      await turn();
    }
  }
  // A task's own list can still name sessions no row links to it any more (a row
  // moved to another task, or left with none): those are history too.
  const { listTasks } = await import('../task-manager.js');
  const ownerOf = db.prepare(`SELECT claude_session_id FROM sessions WHERE task_id = ? AND ${TASK_SESSION_ROW_SQL} ORDER BY last_active_at DESC LIMIT 1`).pluck();
  let listsTrimmed = 0;
  for (const task of await listTasks()) {
    if ((task.session_ids?.length ?? 0) <= 1 || byTask.has(task.id)) continue;
    const owned = ownerOf.get(task.id) as string | undefined;
    const keep = owned ?? task.session_id ?? task.session_ids![task.session_ids!.length - 1];
    await updateTaskRaw(task.id, (current) => ({
      session_ids: [keep],
      legacy_session_ids: [...new Set([...(current.legacy_session_ids ?? []), ...(current.session_ids ?? []).filter((id) => id !== keep)])],
      ...(owned && current.session_id !== owned ? { session_id: owned } : {}),
      ...(current.plan_session_id && current.plan_session_id !== keep ? { plan_session_id: undefined } : {}),
      ...(current.exec_session_id && current.exec_session_id !== keep ? { exec_session_id: undefined } : {}),
    }), { source: 'one-session-per-task', emitEvent: false, push: false });
    listsTrimmed++;
    await turn();
  }
  // The guard's own count of tasks with several rows, off the loop too (4.7 MB there). Between it and
  // the arming no task gains a second row (the in-code guard refuses one), so it can only be high.
  const several = Number((await readSessionRowsOffLoop(SEVERAL_SESSIONS_SQL))[0]?.n ?? 0);
  const guardReady = ensureOneSessionPerTaskGuard(db, several);
  if (byTask.size > 0 || listsTrimmed > 0 || !guardReady) {
    log.session.info('one session per task: legacy tasks split', { tasks: byTask.size, detached, listsTrimmed, guardReady });
  }
  return { tasks: byTask.size + listsTrimmed, detached, guardReady };
}
