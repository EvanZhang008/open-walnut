/**
 * The one shape of a write of a task's folder: the folder and the host it lives on (Task.cwd_host).
 * Every addTask / updateTask / updateTaskRaw that sets `cwd` spreads this, or names `cwd_host`
 * itself; tests/core/sessions/task-cwd-host-guard.test.ts fails on a write that does neither.
 *
 * 2026-12-19: a move of a task to another host ran its new session there, but task.cwd named no
 * host, so the task's next fresh start went back to the old host's folder. The user's lead decided:
 * the host is recorded with the folder.
 */
import { normalizeHost } from '../transfer/planner.js';

/**
 * `{ cwd, cwd_host }` for a task write. `host`: the host the folder lives on ('' / undefined /
 * 'local' / '__local__' = the machine this server runs on); `null` = not known (a person picked a
 * folder with no host): cwd_host is cleared, and a start finds the host as for an older row.
 * A raw write (updateTaskRaw) runs none of updateTask's folder rules: it clears `cwd_missing` itself.
 */
export function folderRecord(cwd: string, host: string | null | undefined): { cwd: string; cwd_host: string | null } {
  return { cwd, cwd_host: host === null ? null : normalizeHost(host) };
}

