/**
 * What of a task's files a move to `host` would carry and what would stay, asked before the move
 * (GET /tasks/:id/move-files). The same decision as the move's own (work-plan.ts), with nothing packed
 * and nothing written on either host. The conversation and the target's own state are not in it.
 */
import type { SessionRecord } from '../types.js';
import type { MoveFiles } from './move-files.js';
import { normalizeHost } from './planner.js';
import { hostLabel, planFiles, planWork, trimDir } from './work-plan.js';
import { livesInDataFolder } from '../sessions/folder-record.js';

export type MoveFilesLook =
  | ({ known: true; from: string; to: string; notes: string[] } & MoveFiles)
  /** The old host cannot say: it is away, or its Walnut server is too old to look without packing. */
  | { known: false; from: string; to: string; code: 'host_offline' | 'host_too_old' | 'same_host'; error: string };

export async function lookAtMoveFiles(taskId: string, toHost: string): Promise<MoveFilesLook> {
  const { getTask } = await import('../task-manager.js');
  const { taskConversation } = await import('../sessions/task-session-claim.js');
  const task = await getTask(taskId);
  const to = normalizeHost(toHost);
  const session = await taskConversation(task.id);
  // One with no session yet moves from where it would start now, with what its directory and workspace hold (move-unstarted.ts).
  const from = session ? normalizeHost(session.host) : (await (await import('./move-unstarted.js')).placeNow(task)).host;
  const no = (code: Extract<MoveFilesLook, { known: false }>['code'], error: string): MoveFilesLook => ({ known: false, from, to, code, error });
  if (from === to) return no('same_host', `The task ${session ? 'already runs' : 'starts already'} on ${hostLabel(to)}`);
  const client = await import('./daemon-transfer-client.js');
  try {
    if (!(await client.hostPacksWhole(from))) return no('host_too_old', `The Walnut server on ${hostLabel(from)} is too old to say; it updates by itself`);
    const { taskDirForHost } = await import('../sessions/task-dir-place.js');
    const { isLaunchReady } = await import('../workspaces/decisions.js');
    const ws = task.workspace;
    const root = isLaunchReady(ws) && !ws.left && normalizeHost(ws.host) === from ? ws.root ?? ws.cwd : undefined;
    const plan = await planWork({
      client, session: session ?? { claudeSessionId: '', cwd: root ?? '' } as SessionRecord, sourceHost: from, targetHost: to, moveId: 'look', sourceTaskDir: await taskDirForHost(task.id, from), targetTaskDir: 'the task directory',
      existing: [], targetMoves: true, canInto: false, look: true, ...(root ? { ownRoots: [trimDir(root)] } : {}), ...(livesInDataFolder(task) ? { elsewhereStays: true } : {}),
    });
    return { known: true, from, to, ...planFiles(plan), notes: plan.notes };
  } catch (err) {
    if (err instanceof client.TransferServerStoppingError) throw err;
    if (err instanceof client.TransferHostOfflineError) return no('host_offline', `${hostLabel(from)} cannot be reached, so its files cannot be looked at`);
    throw err;
  }
}

