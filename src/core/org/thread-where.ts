/**
 * Where in the org the work of a thread sits: its VP, its project and the leader of its team. The filter over a
 * node's Threads offers these level by level (a VP, then a project, then a leader), so a list that gathers every
 * project below a node can be narrowed to one of them.
 *
 * The Org chart lists only open work, so a filter that read the chart left a quarter of the CEO's threads with no
 * project; this reads the task's own record instead. Pure.
 */
import { orgDisplayTitle } from './org-tree.js';
import { isNode, type FollowTask, type OrgPlaces } from './thread-follow.js';

export interface WhereNamed { id: string; title: string }

export interface ThreadWhere {
  /** The project of the work; '' is the Inbox. Absent on a VP's own threads, which are of no single project. */
  project?: string;
  /** The VP the project is under. */
  vp?: WhereNamed;
  /** The top task of the team that does it: the task itself when it has none above it. Absent on an Org node's own threads. */
  leader?: WhereNamed;
}

const named = (t: FollowTask): WhereNamed => ({ id: t.id, title: orgDisplayTitle(t) });
/** A lead that answers for projects besides its own. */
const isVp = (t: FollowTask | undefined): t is FollowTask => t?.org_role === 'lead' && !!t.org_leads?.length;

/** Where the work of `task` sits. */
export function whereOf(task: FollowTask, p: OrgPlaces): ThreadWhere {
  if (task.org_role === 'main') return {};
  if (isVp(task)) return { vp: named(task) };
  let top = task;
  const seen = new Set([task.id]);
  for (let id = task.parent_task_id; id && !seen.has(id); id = top.parent_task_id) {
    seen.add(id);
    const parent = p.byId.get(id);
    if (!parent || isNode(parent)) break;
    top = parent;
  }
  const vp = p.leadOf(top.project);
  return { project: top.project ?? '', ...(isVp(vp) ? { vp: named(vp) } : {}), ...(isNode(task) ? {} : { leader: named(top) }) };
}

/** The same for every task the threads of one list name, by task id; one that is not on this machine is left out. */
export function wheresOf(threads: ReadonlyArray<{ owner?: { task_id: string }; tasks?: readonly string[] }>, p: OrgPlaces): Record<string, ThreadWhere> {
  const out: Record<string, ThreadWhere> = {};
  for (const t of threads) {
    for (const id of t.owner ? [t.owner.task_id] : t.tasks ?? []) {
      const task = out[id] ? undefined : p.byId.get(id);
      if (task) out[id] = whereOf(task, p);
    }
  }
  return out;
}
