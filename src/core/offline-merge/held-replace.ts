/**
 * A held write (offline-host-core.ts holdWrite) is replayed hours after it was made, and in the order
 * the hosts drain, not the order they wrote. Two rules keep that late run from doing harm:
 *
 * A whole-text replace is not applied over a newer change (round 1 review of the held own-task
 * writes: an org skill rewritten at 01:00 on one host would silently undo one rewritten at 02:00 on
 * another). As a queued task write whose task changed after it was queued (offline-handover.ts, "the
 * newer change wins"), it is skipped when its target was changed on this leader after the write was
 * made, and the session that made it is told.
 *
 *   target                  judged (a whole replace)                 only stamps (an edit form)
 *   a skill (its `at`)      agent_skill_write `content` or `delete`  `edits`, `description` alone
 *   the Brief (its `at`)    brief_write `content`                    brief_write `edits`
 *   the Board (updated_at)  board_set                                board_edit
 *
 * An edit form keeps its own check (its text must still be there). Any held write this leader applies
 * stamps its target with the replay's time, not the write's: the leader keeps, per target, the stamp
 * it left and the time of the write behind it (`applied`, in memory), so a later write made after it
 * still applies, whichever host drained first, and a session's own edit replayed before its own later
 * rewrite never makes the rewrite look stale (round 2 review). That time is never earlier than the
 * change the write was judged against: an edit replayed over a newer online change keeps that change
 * standing for the writes behind it (round 3 review). After a leader restart that memory is
 * gone: a later write is then judged against the replay's stamp and told, never applied over newer
 * words. A target that does not exist yet was changed by nobody.
 *
 * A time made the call's at hold (atCallTime) that is already past at replay does not sink the call
 * (round 2 review): a `thread_update` snooze is left out (it would have ended already), an
 * `org_report` scheduled for then goes on the report clock for a minute from the replay
 * (heldArgsAtReplay). On the clock, never sent at once: a node has one scheduled report, a new time
 * replacing the one it had (morning-report.ts scheduleReport), so several held reports of one node
 * that are all past at replay end as one letter, as online (2026-12-08: each sent its own).
 *
 * Arguments are read as the op reads them (parseOpArgs: its other names, `task_id` for `task`, `text`
 * for `content`), so the target judged is the one the op writes.
 */
import type { OfflineRecord } from '../../providers/offline-host-core.js';

type OpRecord = Extract<OfflineRecord, { kind: 'op' }>;

/** What a held write targets: a key, its words, its last change on this leader (ms; null: none yet), and whether it replaces it whole. */
interface Target { key: string; what: string; whole: boolean; changedAt: () => Promise<number | null> }

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const ms = (iso: unknown): number | null => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** The record's arguments as its op will read them (the executor's own parse); as given when they do not parse (the op refuses them then). */
async function opArgs(record: OpRecord): Promise<Record<string, unknown>> {
  const ops = await import('../../ops/index.js');
  const op = ops.getOp(record.op);
  if (!op) return record.args;
  const parsed = ops.parseOpArgs(op, record.args);
  return parsed.ok ? parsed.args : record.args;
}

/** The task a held call is about: its `task`, else the caller's own (GET /me online). */
async function taskOf(record: OpRecord, a: Record<string, unknown>): Promise<string | null> {
  const { getTask } = await import('../task-manager.js');
  const given = str(a.task);
  if (given) return (await getTask(given).catch(() => null))?.id ?? null;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  return (await getSessionByClaudeId(record.callerSid).catch(() => null))?.taskId ?? null;
}

async function targetOf(record: OpRecord): Promise<Target | null> {
  if (record.op !== 'agent_skill_write' && record.op !== 'brief_write' && record.op !== 'board_set' && record.op !== 'board_edit') return null;
  const a = await opArgs(record);
  if (record.op === 'agent_skill_write') {
    const taskId = await taskOf(record, a);
    const name = str(a.name);
    if (!taskId || !name) return null;
    const scope = a.scope === 'org' ? 'org' : 'own';
    return {
      key: `skill:${scope}:${scope === 'org' ? '' : taskId}:${name}`, what: `the skill "${name}"`,
      whole: typeof a.content === 'string' || a.delete === true,
      changedAt: async () => {
        const { listAgentSkills } = await import('../sessions/agent-skills.js');
        return ms((await listAgentSkills(scope, taskId)).find((s) => s.name === name)?.at);
      },
    };
  }
  if (record.op === 'brief_write') {
    const taskId = await taskOf(record, a);
    if (!taskId) return null;
    return {
      key: `brief:${taskId}`, what: 'the Brief', whole: typeof a.content === 'string',
      changedAt: async () => ms((await (await import('../task-manager.js')).getTask(taskId).catch(() => null))?.brief?.at),
    };
  }
  // board_set, board_edit: the board the op resolves, the task named, else the caller's team Board (board-team.ts).
  let boardId: string | null = null;
  if (str(a.task)) boardId = await taskOf(record, a);
  else {
    const own = await taskOf(record, a);
    if (own) boardId = (await (await import('../boards/board-team.js')).resolveTeamBoardTask(own).catch(() => null))?.taskId ?? own;
  }
  if (!boardId) return null;
  const id = boardId;
  return {
    key: `board:${id}`, what: 'the Board', whole: record.op === 'board_set',
    changedAt: async () => {
      const board = await (await import('../boards/board-store.js')).getBoard(id);
      return board && board.version > 0 ? ms(board.updated_at) : null;
    },
  };
}

/** Per target: the change time a held write this leader applied left on it, and when the newest write behind it was made. */
const applied = new Map<string, { stamp: number; madeAt: number }>();
const APPLIED_MAX = 500;

/**
 * A held write to a skill, a Brief or a Board, before its replay: `overridden`, why a whole replace
 * must not be applied (its target changed after `madeAt`, on this leader's clock); else `done`, to
 * call once it applied (an edit form only stamps); null: no such write.
 */
export async function judgeHeldReplace(record: OpRecord, madeAt: number): Promise<{ overridden: string } | { done: () => Promise<void> } | null> {
  if (record.held !== true) return null;
  const target = await targetOf(record);
  if (!target) return null;
  const now = (await target.changedAt()) ?? 0;
  const mine = applied.get(target.key);
  // The stamp a held replay left reads as the time of the newest write behind it.
  const changed = mine && mine.stamp === now ? mine.madeAt : now;
  if (target.whole && changed > madeAt) {
    return { overridden: `${target.what} changed after this write was held, and the newer change wins: read it again and write it once more if it is still needed` };
  }
  return {
    done: async () => {
      const stamp = await target.changedAt();
      applied.delete(target.key);
      if (stamp === null) return;
      // Never earlier than the change it was judged against: an edit made at 01:00 replayed over an
      // online change of 05:00 keeps 05:00, so the session's 01:10 rewrite is still skipped (round 3 review).
      applied.set(target.key, { stamp, madeAt: Math.max(changed, madeAt) });
      if (applied.size > APPLIED_MAX) applied.delete(applied.keys().next().value!);
    },
  };
}

/** How long after its replay a held report whose time passed is due: the report clock's next minute. */
export const HELD_REPORT_DUE_MS = 60_000;

/**
 * A held record's arguments as they run now: a time made the call's at hold that is already past is
 * not the call's undoing (see the top). Others as held.
 */
export function heldArgsAtReplay(record: OpRecord, now = Date.now()): Record<string, unknown> {
  if (record.held !== true) return record.args;
  const past = (v: unknown): boolean => { const t = ms(v); return t !== null && t <= now; };
  if (record.op === 'thread_update' && past(record.args.snooze)) {
    const { snooze: _ended, ...rest } = record.args;
    return rest;
  }
  if (record.op === 'org_report' && past(record.args.at)) {
    // Its time on the report clock, which keeps one per node: the next held one of that node replaces it.
    return { ...record.args, at: new Date(now + HELD_REPORT_DUE_MS).toISOString() };
  }
  return record.args;
}

/** Tests only: forget the replays applied. */
export function _resetHeldReplaceForTesting(): void { applied.clear(); }
