/**
 * A task does not close itself while its own work has not ended (2026-11-24 and 11-25, the Walnut
 * VP: three tasks completed with a land still running, a check of production still to come, or a
 * request still unanswered, and the VP reopened each with a forced send).
 *
 * The close gate (owed-to-user.ts admitSessionClose) asks this for a session closing its OWN task.
 * Three sources, each read from what Walnut itself knows:
 *   background  its session's own work that goes on after the turn (outliving-work.ts: a
 *               run_in_background command such as a land or a test run, a background subagent, an
 *               agent team, an armed wakeup), as the session's host reports it now (host-work.ts);
 *               not a /loop, whose cron a folder's other sessions share;
 *   subtask     a subtask of its own still open (2026-11-26, the Walnut VP: 713c0d39 closed with its
 *               review task still running and its commit not landed). A lead's team is no step of
 *               its work: Main and the leads are never asked this (admitSessionClose returns first);
 *   trigger     an armed trigger the task armed on its own work (`watches: "own"`, ownWork: the
 *               deploy watch a land leaves). A trigger someone else aimed at it is paused by the
 *               completion and resumed by a reopen (routines/trigger-completion-pause.ts).
 * The close's words are never read: until 2026-12-23 a list of phrases did, and it held results that
 * only described the product ("a spinner shows while the build is running").
 * `force` with a reason (REASON_MIN+ characters) closes past them: the reason is logged with the
 * close. A source Walnut cannot read (a host that does not answer) holds nothing.
 * Guard tests: tests/core/sessions/own-work-open.test.ts.
 */
import { log } from '../../logging/index.js';

export const OWN_WORK_REASON_MIN = 10;

export type OwnWorkSource = 'background' | 'subtask' | 'trigger';
export interface OwnWorkItem { source: OwnWorkSource; text: string }
export interface OwnWorkRefusal { ok: false; code: 'own_work_open'; message: string; items: OwnWorkItem[] }

export interface OwnWorkDeps {
  /** The closing session's own work that outlives its turn, named; null when its host cannot say. */
  outliving: (sessionId: string) => Promise<string[] | null>;
  /** Its own subtasks still open, as `"<title>" (<id>)`. */
  openSubtasks: (taskId: string) => Promise<string[]>;
  /** The armed triggers the task armed on its own work (watches: own). */
  armedTriggers: (taskId: string) => Promise<Array<{ id: string; name: string }>>;
}

async function liveDeps(): Promise<OwnWorkDeps> {
  return {
    outliving: async (sessionId) => {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const record = await getSessionByClaudeId(sessionId).catch(() => null);
      if (!record) return null;
      const { hostWorkOf } = await import('./host-work.js');
      const work = await hostWorkOf(record);
      if (!work?.alive) return null;
      const { OUTLIVING_SOURCES } = await import('./outliving-work.js');
      return (work.outliving ?? []).filter((s) => s !== 'loop').map((s) => OUTLIVING_SOURCES[s]);
    },
    openSubtasks: async (taskId) => {
      const { getChildTasks } = await import('../task-manager.js');
      return (await getChildTasks(taskId)).filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done').map((t) => `"${t.title}" (${t.id})`);
    },
    armedTriggers: async (taskId) => {
      const { triggersWatching } = await import('../task-wait-until.js');
      return (await triggersWatching(taskId)).filter((t) => t.state === 'armed' && t.ownWork === true).map((t) => ({ id: t.id, name: t.name ?? 'unnamed' }));
    },
  };
}

/**
 * Null when the task's own session may close it; else the refusal naming what still runs.
 * `task` is the task being closed by its own session `sessionId`.
 */
export async function admitOwnWorkEnded(
  task: { id: string },
  sessionId: string,
  opts: { force?: boolean; reason?: string } = {},
  deps?: OwnWorkDeps,
): Promise<OwnWorkRefusal | null> {
  const reason = (opts.reason ?? '').replace(/\s+/g, ' ').trim();
  const d = deps ?? await liveDeps();
  const items: OwnWorkItem[] = [];
  const outliving = await d.outliving(sessionId).catch(() => null);
  for (const what of outliving ?? []) items.push({ source: 'background', text: what });
  for (const sub of await d.openSubtasks(task.id).catch(() => [])) items.push({ source: 'subtask', text: sub });
  const triggers = await d.armedTriggers(task.id).catch(() => []);
  for (const t of triggers) items.push({ source: 'trigger', text: `trigger ${t.id} (${t.name})` });
  if (!items.length) return null;
  if (opts.force === true && reason.length >= OWN_WORK_REASON_MIN) {
    log.task.info('task closed by its own session past its own open work', { taskId: task.id, sessionId, reason, items: items.map((i) => `${i.source}: ${i.text}`) });
    return null;
  }
  const by = (s: OwnWorkSource) => items.filter((i) => i.source === s).map((i) => i.text);
  const parts: string[] = [];
  if (by('background').length) parts.push(`your own work still runs: ${by('background').join(', ')}. Wait for it to end (its notice wakes you), read its result and act on it; one that is not part of this task's result (a server left running), stop it (TaskStop)`);
  if (by('subtask').length) parts.push(`its own subtasks are still open: ${by('subtask').join(', ')}. Wait for each one's result (a review: read its findings and act on them), then complete; one you no longer need, stop it (task_stop) or complete it`)
  if (by('trigger').length) parts.push(`it still watches something: ${by('trigger').join('; ')}. Let it fire and do what it brings (a deploy watch: look at your change on production), or delete it with trigger_delete if it is no longer needed`);
  const message = `Not closed: ${parts.join('. Also, ')}. `
    + 'A task is complete when its work has ended and you saw the outcome, not when it is handed to a clock. '
    + (opts.force === true
      ? `force needs a reason of ${OWN_WORK_REASON_MIN}+ characters saying why it may close now.`
      : `If it really may close now (the work was dropped, or what runs is not this task's), complete again with force:true and a reason (${OWN_WORK_REASON_MIN}+ characters) saying why; the reason is kept with the close.`);
  return { ok: false, code: 'own_work_open', message, items };
}
