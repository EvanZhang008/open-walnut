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
import type { ThreadWhere, WhereNamed } from './thread-types.js';

export type { ThreadWhere, WhereNamed } from './thread-types.js';

const named = (t: FollowTask): WhereNamed => ({ id: t.id, title: orgDisplayTitle(t) });
/** A lead that answers for projects besides its own. */
const isVp = (t: FollowTask): boolean => t.org_role === 'lead' && !!t.org_leads?.length;

/** Where the work of `task` sits, as the Threads of `viewer` read it: under a task that leads others, the leader is the one right below it. */
export function whereOf(task: FollowTask, p: OrgPlaces, viewer?: string): ThreadWhere {
  if (task.org_role === 'main') return {};
  if (isVp(task)) return { vp: named(task) };
  let top = task, over: FollowTask | undefined;
  const seen = new Set([task.id]);
  for (let id = task.parent_task_id; id && !seen.has(id); id = top.parent_task_id) {
    seen.add(id);
    const parent = p.byId.get(id);
    if (parent && isNode(parent)) over = parent;
    if (!parent || over || id === viewer) break;
    top = parent;
  }
  // The VP of its project; a project nobody leads is of the VP the work stands under.
  const vp = [p.leadOf(top.project), over].find((t) => t && isVp(t));
  return { project: top.project ?? '', ...(vp ? { vp: named(vp) } : {}), ...(isNode(task) ? {} : { leader: named(top) }) };
}

/**
 * Where one thread sits: a thread from below by the task holding it, a node's own by the tasks it names, when they
 * all sit in one project; undefined when its tasks are of several, it names none, or none can be read here.
 */
export function threadWhere(t: { owner?: { task_id: string }; tasks?: readonly string[] }, p: OrgPlaces, viewer?: string): ThreadWhere | undefined {
  const found = (t.owner ? [t.owner.task_id] : t.tasks ?? []).flatMap((id) => { const task = p.byId.get(id); return task && id !== viewer ? [whereOf(task, p, viewer)] : []; });
  const first = found[0];
  if (!first || found.some((w) => w.project !== first.project || w.vp?.id !== first.vp?.id)) return undefined;
  // Several leaders of one project: the project is what they share.
  if (found.every((w) => w.leader?.id === first.leader?.id)) return first;
  const { leader: _several, ...shared } = first;
  return shared;
}
