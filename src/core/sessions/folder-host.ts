/**
 * The server's reader of a task's folder host (folder-record.ts recordedFolderHost), with the hosts
 * Settings has now and this machine's id: a recorded host that was removed or turned off, or a
 * '__local__' another machine wrote, is not known, and the reader resolves as for an older row. Every server reader of Task.cwd_place goes through here.
 */
import type { Task } from '../types.js';
import { recordedFolderHost } from './folder-record.js';

/** The host `task.cwd` lives on ('__local__' or a configured host), or undefined when it is not known. */
export async function folderHostNow(task: Pick<Task, 'cwd' | 'cwd_place'>): Promise<string | undefined> {
  if (!recordedFolderHost(task)) return undefined;
  // This machine's stable id: a '__local__' another machine wrote is not known (folder-record.ts).
  const here = await (await import('../machine-id.js')).readMachineId().catch(() => undefined);
  let hosts: Record<string, { enabled?: boolean } | undefined> | undefined;
  try {
    hosts = (await (await import('../config-manager.js')).getConfig()).hosts as typeof hosts;
  } catch {
    // No config to read: the record as it is.
    return recordedFolderHost(task, { here });
  }
  return recordedFolderHost(task, { here, usable: (h) => !!hosts?.[h] && hosts[h]!.enabled !== false });
}
