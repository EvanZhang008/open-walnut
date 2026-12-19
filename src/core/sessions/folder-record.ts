/**
 * A task's folder and the host it lives on (Task.cwd_place): the one writer, and the one reader.
 * Every addTask / updateTask / updateTaskRaw that sets `cwd` spreads folderRecord, or names
 * `cwd_place` itself; tests/core/sessions/task-cwd-host-guard.test.ts fails on a write that does
 * neither. Every reader of the host goes through recordedFolderHost (the server's wrapper with the
 * configured hosts: folder-host.ts folderHostNow; the web: workspace-text.ts taskStartPlace).
 *
 * 2026-12-19: a move of a task to another host ran its new session there, but task.cwd named no
 * host, so the task's next fresh start went back to the old host's folder. The user's lead decided:
 * the host is recorded with the folder. It is bound to the folder it was recorded with: a host is
 * trusted only while `cwd_place.cwd` is still `task.cwd`, so a folder an older Walnut (or any writer
 * that names no host) puts in `cwd` never pairs with another folder's host.
 *
 * No imports: the web console reads it too.
 */

/** The machine the Walnut server runs on, as every host field names it. */
const LOCAL = '__local__';

/** Task.cwd_place: the folder `cwd` names, on `host` ('__local__' or a config.hosts key). */
export interface FolderPlace { host: string; cwd: string }

/** '', 'local' and '__local__' name this machine (transfer/planner.ts normalizeHost). */
function hostKey(host: string): string {
  return !host || host === 'local' ? LOCAL : host;
}

function trimDir(dir: string): string {
  return dir.replace(/\/+$/, '') || '/';
}

/**
 * `{ cwd, cwd_place }` for a task write. `host`: the host the folder lives on, named always
 * ('__local__' for this machine: a missing host is never read as this machine here); `null` = not
 * known (a person picked a folder with no host): no place is recorded, and a start finds the host
 * as for an older row. A raw write (updateTaskRaw) runs none of updateTask's folder rules: it
 * clears `cwd_missing` itself.
 */
export function folderRecord(cwd: string, host: string | null): { cwd: string; cwd_place: FolderPlace | null } {
  return { cwd, cwd_place: host === null ? null : { host: hostKey(host), cwd } };
}

/**
 * The host the task's folder lives on, or undefined when it is not known: no place recorded (an
 * older row), a place recorded for another folder than `cwd` (bound: written before the folder
 * changed), or a host `usable` says is gone (removed or turned off in Settings). This machine is
 * always usable.
 */
export function recordedFolderHost(
  task: { cwd?: string | null; cwd_place?: FolderPlace | null },
  usable?: (host: string) => boolean,
): string | undefined {
  const place = task.cwd_place;
  if (!task.cwd || !place || typeof place !== 'object' || typeof place.cwd !== 'string' || typeof place.host !== 'string') return undefined;
  if (trimDir(place.cwd) !== trimDir(task.cwd)) return undefined;
  const host = hostKey(place.host);
  return host === LOCAL || !usable || usable(host) ? host : undefined;
}
