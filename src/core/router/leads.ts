/** Who stands above a task, for an incoming item its owner should not or could not take. */
import type { Task } from '../types.js';

/** The lead of the task's project, then Main; finished ones left out, none while the org is off. */
export async function routerLeads(task: Pick<Task, 'project'> | undefined): Promise<Task[]> {
  const [{ isOrgEnabled }, { findMainTask, orgTasks }, { pickLead }] = await Promise.all([
    import('../org/org-enabled.js'), import('../org/org-store.js'), import('../org/org-tree.js'),
  ]);
  if (!await isOrgEnabled()) return [];
  const lead = task?.project ? pickLead(await orgTasks(), task.project) : undefined;
  const main = await findMainTask();
  return [lead, main].filter((one): one is Task => !!one && one.phase !== 'COMPLETE');
}
