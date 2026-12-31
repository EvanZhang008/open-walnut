/**
 * Where a task runs once a switch handed it to another session: what the task row records,
 * one rule for every write that marks a switch done (handOver, resumeEarlier, and the boot
 * watch that finishes a run a restart cut short).
 *
 * 2026-12-19, a release rehearsal: a transfer in the same task from folder-b to folder-c ran
 * the new session in folder-c, but task.cwd still named folder-b, so a later fresh start of
 * the task (task-start.ts recordedPlace) went back to folder-b. The same day a move to another
 * host kept task.cwd on the old host's folder (task.cwd named no host then), and the user's lead
 * decided the task records the host with its folder (Task.cwd_place).
 *
 * - A move to another host: task.cwd becomes the folder the new session runs in there, and
 *   task.cwd_place that host, so a later fresh start that names no host (the console's Start, an
 *   unnamed task_start) goes to it (launch-place.ts).
 * - Another folder on the same host (`to.cwd`, not a move): task.cwd becomes that folder, with
 *   its host, unless it is inside the isolated workspace the task keeps (the workspace is its
 *   place then).
 * - An engine switch in the same place writes no folder. A VP or lead runs in its own task
 *   directory while its task.cwd is the folder its subtasks inherit (org-own-folder.ts): a switch
 *   records only a folder it asked for (`to.cwd`), never the directory its session runs in; a move
 *   records the host it runs on now (Task.node_place), where its next fresh start goes. Main and an ask
 *   too: their folder is Walnut's data folder, or their task directory on another host.
 * - The task's isolated workspace on the host it ran on is left when the task no longer runs
 *   in it (a move, or another folder outside it): kept as a record (its cleanup still sees it),
 *   and no start, placement or prompt reads it (workspaces/launch.ts). A move that brings the task
 *   back into it (transfer/left-copies.ts) makes it the task's workspace again.
 */
import type { EngineSwitchState, SessionRecord, Task, TaskRawPatch } from '../types.js';
import { insideRoot, isLaunchReady } from '../workspaces/decisions.js';
import { normalizeHost } from '../transfer/planner.js';
import { folderRecord, nodeRecord } from './folder-record.js';
import { hasFolderRule } from './org-own-folder.js';

/** The folder `old` ran in; one that kept none: the task's recorded one, only when it lives on the session's host (launch-place.ts). */
export async function folderRunIn(task: Task, old: Pick<SessionRecord, 'cwd' | 'host'>): Promise<string | undefined> {
  if (old.cwd) return old.cwd;
  const [{ getProjectMetadata }, { recordedCwdOnHost }] = await Promise.all([import('../task-manager.js'), import('./launch-place.js')]);
  const meta = await getProjectMetadata(task.project || '').catch(() => null);
  return recordedCwdOnHost(task, normalizeHost(old.host), meta?.default_host);
}

/** The workspace the task leaves with this switch, or undefined (`fromHost`: where the old session ran). */
export function workspaceLeftBy(task: Pick<Task, 'workspace'>, state: Pick<EngineSwitchState, 'move' | 'to'>, fromHost: string | undefined): (NonNullable<Task['workspace']> & { cwd: string }) | undefined {
  const ws = task.workspace;
  if (!isLaunchReady(ws) || ws.left || normalizeHost(ws.host) !== normalizeHost(fromHost)) return undefined;
  if (state.move) return ws;
  const to = state.to.cwd;
  return to && !insideRoot(ws.root ?? ws.cwd, to) ? ws : undefined;
}

/** The task row's part of a switch done: its folder, and the workspace it leaves. `toHost`: the host the
 *  session that took over runs on; `ranIn`: the folder it runs in (its row's; a resume's earlier session's),
 *  else the folder the switch asked for (`state.to.cwd`). */
export function takeoverPlace(cur: Pick<Task, 'workspace' | 'org_role' | 'walnut_agent'>, state: Pick<EngineSwitchState, 'move' | 'to' | 'returned_into'>, fromHost: string | undefined, toHost: string, ranIn?: string | null): TaskRawPatch {
  // A move, or a folder the switch asked for: the task records where the new session runs. A VP or
  // lead runs in its own task directory whatever task.cwd says (org-own-folder.ts), so its session's
  // folder is never the task's: its task.cwd (the folder its subtasks inherit) takes only a folder
  // the switch asked for, on the host it runs on.
  const folder = hasFolderRule(cur) ? state.to.cwd : state.move || state.to.cwd ? ranIn || state.to.cwd : undefined;
  const left = workspaceLeftBy(cur, { move: state.move, to: { ...state.to, ...(folder ? { cwd: folder } : {}) } }, fromHost);
  // A folder inside a workspace the task keeps, on that workspace's host, is the workspace's
  // (recordedPlace reads the workspace first): task.cwd keeps the folder it had, which outlives
  // the worktree's cleanup.
  const ws = cur.workspace;
  const inWorkspace = !left && !!folder && isLaunchReady(ws) && normalizeHost(ws.host) === normalizeHost(toHost) && insideRoot(ws.root ?? ws.cwd, folder);
  const inKept = inWorkspace && !ws?.left;
  // Back in the workspace it left, or its work is while the session runs in the task directory: it is the task's again,
  // so the next move takes it along.
  const { left: wasLeft, ...again } = ws ?? {};
  const home = (ws?.root ?? ws?.cwd ?? '').replace(/\/+$/, '');
  const workBack = !!home && normalizeHost(ws?.host) === normalizeHost(toHost) && !!state.returned_into?.some((d) => d.replace(/\/+$/, '') === home);
  const returned = !!wasLeft && !!state.move && isLaunchReady(ws) && (inWorkspace || workBack);
  return {
    ...(folder && !inKept ? { ...folderRecord(folder, toHost), cwd_missing: null } : {}),
    // Such a node runs on the host it moved to: its next start that names no host goes there.
    ...(state.move && hasFolderRule(cur) ? nodeRecord(toHost) : {}),
    // A start it held, or a resume it owed after a remake, would run there: they go with the task, not to it.
    ...(left ? { workspace: { ...left, pending_start: undefined, remade: left.remade ? { ...left.remade, resume: false } : undefined, left: { to_host: toHost, at: new Date().toISOString() } } } : {}),
    ...(returned ? { workspace: again as NonNullable<Task['workspace']> } : {}),
  };
}

/** What a move off a host that did not answer writes of the files that stayed there (Task.owed_files). */
export function owedFrom(host: string, since: string): NonNullable<Task['owed_files']> {
  return { from_host: host, since, state: 'waiting', words: 'Its files are still on that computer. They come here by themselves once it answers.' };
}

/** Whether the task's record says already that it waits for files on `host` (one that arrived is about an earlier move). */
export function stillOwed(owed: Task['owed_files'], host: string): boolean {
  return owed?.from_host === host && (owed.state === 'waiting' || owed.state === 'copying');
}
