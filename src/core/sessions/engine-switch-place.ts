/**
 * Where a task runs once a switch handed it to another session: what the task row records,
 * one rule for every write that marks a switch done (handOver, resumeEarlier, and the boot
 * watch that finishes a run a restart cut short).
 *
 * 2026-12-19, a release rehearsal: a transfer in the same task from folder-b to folder-c ran
 * the new session in folder-c, but task.cwd still named folder-b, so a later fresh start of
 * the task (task-start.ts recordedPlace) went back to folder-b.
 *
 * - Another folder on the same host (`to.cwd`, not a move): task.cwd becomes that folder, unless it
 *   is inside the isolated workspace the task keeps (the workspace is its place then).
 * - A move to another host leaves task.cwd as it is: task.cwd names no host, and the starts
 *   that name none (the console's Start, an unnamed task_start) read it on this machine or the
 *   project's default host, never on the host the task moved to.
 * - The task's isolated workspace on the host it ran on is left when the task no longer runs
 *   in it (a move, or another folder outside it): kept as a record (its cleanup still sees it),
 *   and no start, placement or prompt reads it (workspaces/launch.ts).
 */
import type { EngineSwitchState, Task, TaskRawPatch } from '../types.js';
import { insideRoot, isLaunchReady } from '../workspaces/decisions.js';
import { normalizeHost } from '../transfer/planner.js';

/** The workspace the task leaves with this switch, or undefined (`fromHost`: where the old session ran). */
export function workspaceLeftBy(task: Pick<Task, 'workspace'>, state: Pick<EngineSwitchState, 'move' | 'to'>, fromHost: string | undefined): (NonNullable<Task['workspace']> & { cwd: string }) | undefined {
  const ws = task.workspace;
  if (!isLaunchReady(ws) || ws.left || normalizeHost(ws.host) !== normalizeHost(fromHost)) return undefined;
  if (state.move) return ws;
  const to = state.to.cwd;
  return to && !insideRoot(ws.root ?? ws.cwd, to) ? ws : undefined;
}

/** The task row's part of a switch done: its folder, and the workspace it leaves. `state.to.cwd`: the
 *  folder the session that took over runs in (a resume passes its earlier session's). */
export function takeoverPlace(cur: Pick<Task, 'workspace'>, state: Pick<EngineSwitchState, 'move' | 'to'>, fromHost: string | undefined, toHost: string): TaskRawPatch {
  const left = workspaceLeftBy(cur, state, fromHost);
  // A folder inside a workspace the task keeps is the workspace's (recordedPlace reads the workspace
  // first): task.cwd keeps the folder it had, which outlives the worktree's cleanup.
  const inKept = !left && isLaunchReady(cur.workspace) && !cur.workspace.left && insideRoot(cur.workspace.root ?? cur.workspace.cwd, state.to.cwd);
  return {
    ...(!state.move && state.to.cwd && !inKept ? { cwd: state.to.cwd, cwd_missing: null } : {}),
    // A start it held, or a resume it owed after a remake, would run there: they go with the task, not to it.
    ...(left ? { workspace: { ...left, pending_start: undefined, remade: left.remade ? { ...left.remade, resume: false } : undefined, left: { to_host: toHost, at: new Date().toISOString() } } } : {}),
  };
}
