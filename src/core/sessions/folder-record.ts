/**
 * A task's folder and the host it lives on (Task.cwd_place): the one writer, and the one reader;
 * and where an own-folder org node itself runs (Task.node_place: nodeRecord, recordedNodeHost).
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

/**
 * Task.cwd_place: the folder `cwd` names, on `host` ('__local__' or a config.hosts key). `machine`:
 * for '__local__', the stable id of the machine that wrote it (task-manager.ts placeOf stamps it).
 */
export interface FolderPlace { host: string; cwd: string; machine?: string }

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
 * changed), a host `usable` says is gone (removed or turned off in Settings), or this machine's
 * name written on another machine (`machine` differs from `here`: a leader switch an older Walnut
 * made kept '__local__' while it came to name another machine). A '__local__' with no machine
 * stamped, or with no `here` given (the web), is taken as written.
 */
export function recordedFolderHost(
  task: { cwd?: string | null; cwd_place?: FolderPlace | null },
  opts: { usable?: (host: string) => boolean; here?: string } = {},
): string | undefined {
  const place = task.cwd_place;
  if (!task.cwd || !place || typeof place !== 'object' || typeof place.cwd !== 'string' || typeof place.host !== 'string') return undefined;
  if (trimDir(place.cwd) !== trimDir(task.cwd)) return undefined;
  const host = hostKey(place.host);
  if (host === LOCAL) return !opts.here || typeof place.machine !== 'string' || place.machine === opts.here ? host : undefined;
  return !opts.usable || opts.usable(host) ? host : undefined;
}

/**
 * Task.node_place: where a VP, lead or router node itself runs (its own task directory on that
 * host, org-own-folder.ts), apart from `cwd`, the folder its subtasks inherit; also where Main or an
 * ask runs once it was moved off the machine that holds Walnut's data folder. `machine` as for a
 * FolderPlace. Written on a move and on its starts; read only for such a task, never inherited.
 */
export interface NodePlace { host: string; machine?: string }

/** `{ node_place }` for a task write: the node runs on `host` ('__local__' for this machine). */
export function nodeRecord(host: string): { node_place: NodePlace } {
  return { node_place: { host: hostKey(host) } };
}

/**
 * Main, or an ask of a Walnut agent: a session whose folder is Walnut's data folder, on the machine
 * that holds it (ask-launch-plan.ts ASK_LAUNCH_CWD). A VP or lead is none, however it was made.
 */
export function livesInDataFolder(task: { org_role?: string; walnut_agent?: boolean } | null | undefined): boolean {
  if (!task) return false;
  return task.org_role === 'main' || (task.walnut_agent === true && task.org_role !== 'lead' && task.org_role !== 'router');
}

/**
 * The host an own-folder node (org_role lead or router: a VP is a lead), Main or an ask runs on, or
 * undefined when not known: no place recorded, not such a task, a host `usable` says is gone, or this machine's
 * name written on another machine (the same rules as recordedFolderHost).
 */
export function recordedNodeHost(
  task: { org_role?: string; walnut_agent?: boolean; node_place?: NodePlace | null },
  opts: { usable?: (host: string) => boolean; here?: string } = {},
): string | undefined {
  const place = task.node_place;
  if (task.org_role !== 'lead' && task.org_role !== 'router' && !livesInDataFolder(task)) return undefined;
  if (!place || typeof place !== 'object' || typeof place.host !== 'string') return undefined;
  const host = hostKey(place.host);
  if (host === LOCAL) return !opts.here || typeof place.machine !== 'string' || place.machine === opts.here ? host : undefined;
  return !opts.usable || opts.usable(host) ? host : undefined;
}
