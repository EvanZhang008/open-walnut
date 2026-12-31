/**
 * Whether a task keeps what it holds from other agents: the one rule that the private threads' reads and writes, the
 * live socket and the titles ask (org/thread-kept-from.ts keptFrom). Keeping a task off an outside service and keeping
 * it private from other agents are two things: a hold says the first, and only some holds say the second.
 *
 * - No hold, or one that only keeps the task local (its create's plain Local pick, a project's step: hold-owner.ts
 *   onlyStaysLocal): other tasks read it.
 * - The model found it unfit for an outside service (`state: 'private', by: 'model'`): kept, until the task's own
 *   session says it holds nothing private (`outside_only`, POST /tasks/:id/outside-only), while its title and
 *   description are as they were then (judgedTextHash). Its words change, and it is kept again.
 * - Taken from its parent (`from_parent`, or `follows_parent` on a choice that only followed it): its parent's verdict,
 *   up the chain. A parent gone or moved away leaves its own hold, which keeps it.
 * - Every other hold (his words, a person's or an agent's Local, a check under way or with no answer, an older
 *   Walnut's local mark): kept. Only his own words release it.
 *
 * An older Walnut that does not know `outside_only` reads any hold as kept: it keeps more, never less.
 */
import { createHash } from 'node:crypto';
import type { SyncHold, Task } from '../types.js';
import { onlyStaysLocal } from './hold-owner.js';

export type AgentsKeptTask = Pick<Task, 'id' | 'parent_task_id' | 'title' | 'description'> & { sync_hold?: SyncHold | null };

/** The text the gate judges a task by, as a hash: an `outside_only` holds while it is the same. */
export const judgedTextHash = (t: Readonly<Pick<Task, 'title' | 'description'>>): string =>
  createHash('sha256').update(JSON.stringify([t.title, t.description ?? ''])).digest('hex').slice(0, 32);

/** Whether `hold` was the model's own finding, the one hold its task may say holds nothing private. */
export const modelFoundPrivate = (hold: Pick<SyncHold, 'state' | 'by'>): boolean => hold.state === 'private' && hold.by === 'model';

/** Whether task `t` keeps what it holds from other agents (see the head of this file). Pure. */
export function keptFromAgents(t: AgentsKeptTask, byId: ReadonlyMap<string, AgentsKeptTask>): boolean {
  const seen = new Set<string>();
  for (let cur: AgentsKeptTask | undefined = t; cur && !seen.has(cur.id);) {
    seen.add(cur.id);
    const hold = cur.sync_hold;
    if (!hold) return false;
    if (hold.from_parent || hold.follows_parent) {
      const parent: AgentsKeptTask | undefined = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined;
      if (!parent) return true;
      cur = parent;
      continue;
    }
    if (onlyStaysLocal(hold)) return false;
    if (modelFoundPrivate(hold)) return !(hold.outside_only && hold.outside_only.hash === judgedTextHash(cur));
    return true;
  }
  // A chain that comes back on itself names no parent's verdict: kept.
  return true;
}
