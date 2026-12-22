/**
 * Which way a message goes in the org, for the expect_reply default (session-send-core.ts). A note
 * up the org (to the sender's own leader, the VP of its project, or Main) reports; it asks for no
 * reply unless the sender passes expect_reply=true. Work handed down or across still asks for one.
 *
 * 2026-10-27, the org's reflection: "X is live, nothing for you to do" reached Main with a request
 * id, so Main answered five such notices with "received", and a VP that did not answer was told it
 * "ended WITHOUT an explicit reply" and read its history four times over.
 */
import type { Task } from '../types.js';

/** `to` is above `from`: Main, an ancestor of `from` (its leader, its leader's leader), or the VP leading `from`'s team. */
export async function goesUp(fromTaskId: string | undefined, toTaskId: string | undefined): Promise<boolean> {
  if (!fromTaskId || !toTaskId || fromTaskId === toTaskId) return false;
  const { listTasks } = await import('../task-manager.js');
  return goesUpIn(await listTasks(), fromTaskId, toTaskId);
}

/**
 * The same rule over a task list the caller read: a host's own Walnut server passes its copy with
 * this host's journal folded in (replica/away-sends.ts), so a task made there walks up too.
 */
export async function goesUpIn(tasks: readonly Task[], fromTaskId: string | undefined, toTaskId: string | undefined): Promise<boolean> {
  if (!fromTaskId || !toTaskId || fromTaskId === toTaskId) return false;
  const from = tasks.find((t) => t.id === fromTaskId);
  const to = tasks.find((t) => t.id === toTaskId);
  if (!from || !to) return false;
  if (to.org_role === 'main') return from.org_role !== 'main';
  return (await chainAbove(tasks, from.id, { withMain: false })).some((t) => t.id === to.id);
}

/**
 * The tasks above a task, nearest first: its leaders up the tree (however far; a cycle in bad data
 * stops at the first repeat, a legacy short parent id is followed), the VP leading its team, then
 * Main. The one walk for every rule that asks who is above a task: goesUpIn, and who takes a request
 * its stopped target cannot (stopped-target.ts, `openOnly`: a COMPLETE one hears nothing from below).
 */
export async function chainAbove(
  tasks: readonly Task[], taskId: string, opts: { openOnly?: boolean; withMain?: boolean } = {},
): Promise<Task[]> {
  const self = tasks.find((t) => t.id === taskId);
  if (!self) return [];
  const { matchParentRef } = await import('../../lib/id-ref.js');
  const known = new Set(tasks.map((t) => t.id));
  const seen = new Set<string>([self.id]);
  const out: Task[] = [];
  const add = (t: Task | undefined) => {
    if (!t || seen.has(t.id)) return false;
    seen.add(t.id);
    if (!opts.openOnly || t.phase !== 'COMPLETE') out.push(t);
    return true;
  };
  for (let t: Task | undefined = self; t;) {
    const parent: Task | undefined = matchParentRef(tasks, t, { knownIds: known });
    if (!add(parent)) break;
    t = parent;
  }
  if (self.org_role !== 'main') {
    const { teamOf } = await import('../org/team-asks.js');
    add(teamOf(tasks, self)?.lead);
    if (opts.withMain !== false) add(tasks.find((t) => t.org_role === 'main' && (!opts.openOnly || t.phase !== 'COMPLETE')));
  }
  return out;
}
