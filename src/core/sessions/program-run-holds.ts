/**
 * What still holds a program's run open when its stored status reads the program-run wait
 * (user-status.ts isProgramRunWait): the importer's idle sweep completes a plugin's run only when
 * none of these holds (sessions/external-session-import.ts sweepIdleImports). The wait is also what
 * a run reads when its report says done, or needs with nothing asked, while it still has work open
 * (user-status.ts returns it before a reply it waits on or its subtasks are read), so each hold is
 * read from its own source, never from the status sentence:
 *   - running: a turn of its session is in flight;
 *   - open-subtask: a subtask of it is not COMPLETE;
 *   - open-request: it asked another task a request nobody answered yet (session-requests.ts);
 *   - outliving-work: its live session's work runs on after its turn (a background command, a
 *     subagent, a wakeup), or this server cannot see whether it does (sessions/outliving-work.ts,
 *     read from the session runner here, with no host call);
 *   - wakes-it: an enabled job delivers into it: a trigger that still stands (the status's own
 *     filters, user-status-sync.ts standingTriggers: a one-shot that already did its job does not
 *     count), or a plain scheduled routine aimed at it;
 *   - open-action: something waits on the user there (a prompt, an approval, a letter, a review, a
 *     Board choice, or an action item on its stored status).
 * Read for the few due runs of one sweep, through the status sync's own input builder.
 */
import type { CronJob } from '../cron/types.js';
import { log } from '../../logging/index.js';

export type ProgramRunHold = 'not-open' | 'running' | 'open-subtask' | 'open-request' | 'outliving-work' | 'wakes-it' | 'open-action';

/** The routine's target task, for a routine that wakes a task (routine-wake-target.ts), whatever it watches. */
function targetOf(job: Pick<CronJob, 'executor'>): string | null {
  const target = (job.executor?.config as { target?: unknown } | undefined)?.target;
  return typeof target === 'string' ? target : null;
}

/**
 * Each task's holds (empty: nothing holds it open), or null when a source could not be read: the
 * trigger store or the request store (unknown is not none, so the sweep completes no program run).
 * A task that is not open reads 'not-open'.
 */
export async function programRunHolds(ids: readonly string[]): Promise<Map<string, ProgramRunHold[]> | null> {
  const out = new Map<string, ProgramRunHold[]>();
  if (!ids.length) return out;
  const { statusInputsOf, standingTriggers, triggerFactsNow } = await import('../user-status-sync.js');
  const { wakesTask } = await import('../routines/routine-wake-target.js');
  // One try for every read: a source that throws is a source that could not be read, and the caller's
  // sweep of plain imports must go on.
  try {
    const { listRoutines } = await import('../routines/routines-core.js');
    const jobs = (await listRoutines(true, { kept: true })).jobs as CronJob[];
    const { listPendingRequests } = await import('../session-requests.js');
    const requests: Array<{ fromSessionId: string; toTaskId?: string | null }> = await listPendingRequests();
    const inputs = await statusInputsOf(new Set(ids));
    for (const id of ids) {
      const got = inputs.get(id);
      if (!got) { out.set(id, ['not-open']); continue; }
      const { task, input, sessions, actions, openChildren } = got;
      const holds: ProgramRunHold[] = [];
      const running = input.processStatus === 'running';
      if (running) holds.push('running');
      if (openChildren > 0) holds.push('open-subtask');
      if (requests.some((r) => sessions.includes(r.fromSessionId) && !!r.toTaskId && r.toTaskId !== id)) holds.push('open-request');
      if ((input.outliving ?? []).length > 0 || input.outlivingUnknown) holds.push('outliving-work');
      const triggers = await triggerFactsNow(id);
      if (triggers === null) return null;
      const scheduled = jobs.some((j) => j.enabled && !j.check && wakesTask(j) && targetOf(j) === id);
      if (standingTriggers(task, triggers, running).length > 0 || scheduled) holds.push('wakes-it');
      if (actions > 0 || input.openLetter || input.openReview || input.openChoice || input.pendingPermissionTool || (task.user_status?.actions ?? []).length > 0) {
        holds.push('open-action');
      }
      out.set(id, holds);
    }
    return out;
  } catch (err) {
    log.session.debug('program run holds: a source could not be read', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
