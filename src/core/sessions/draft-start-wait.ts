/**
 * A draft's start of an existing task that has to wait for the cloud companion's machine
 * (offline-merge/companion-start-wait.ts) is kept as the task page keeps its own: in the start queue,
 * where the task says why, Start now runs it at once and Cancel gives it up. The draft built its first
 * message already (its cards, its hints, its images), so the entry carries it beside the plain words.
 */

import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js';
import { COMPANION_WAIT_REASON } from '../offline-merge/companion-start-wait.js';
import type { SessionEffort, SessionEngine, Task } from '../types.js';
import { resolveEngine } from '../agents/engine-registry.js';

export interface DraftStart {
  /** The words the person wrote, and the first message built from them. */
  words: string;
  built: string;
  host?: string;
  cwd: string;
  cwdChosen?: boolean;
  model?: string;
  mode?: string;
  effort?: SessionEffort;
  engine?: SessionEngine;
  callerSid?: string;
  callerUnproven?: boolean;
  source: string;
}

/** Keep it, and answer with the task as it waits. A start that waits there already with other words refuses this one: neither is lost unsaid. */
export async function keepDraftStart(task: Task, draft: DraftStart): Promise<Task> {
  const [{ queueStart }, { getTask }, { QuickStartError }] = await Promise.all([import('./start-queue.js'), import('../task-manager.js'), import('./quick-start.js')]);
  await queueStart({
    taskIdPrefix: task.id, message: draft.words, builtMessage: draft.built,
    // The draft named its machine: no host in it is this one, never one a placement picks.
    host: draft.host ?? '__local__', ...(draft.cwd ? { cwd: draft.cwd } : {}), ...(draft.cwdChosen ? { cwdChosen: true } : {}),
    model: draft.model, mode: draft.mode, effort: draft.effort, engine: resolveEngine(draft.engine),
    callerSid: draft.callerSid, callerUnproven: draft.callerUnproven, expectReply: false, source: draft.source,
    // It runs in the folder it names; a task with a workspace keeps that one.
    ...(task.workspace ? {} : { noWorkspace: true }),
  }, task.id, { host: CLOUD_BOX_HOST_ALIAS, reason: COMPANION_WAIT_REASON, wait: 'companion' });
  const kept = await getTask(task.id);
  if (kept.start_queue?.params.message !== draft.words) {
    throw new QuickStartError(`Task ${task.id} already waits to start with other words. Its page has Start now and Cancel.`, 409);
  }
  return kept;
}
