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
 *   up the chain. A parent gone leaves its own hold, which keeps it. Kept follows the task, not its place: a move
 *   never opens it (holdMoved).
 * - Every other hold (his words, a person's or an agent's Local, a check under way or with no answer, an older
 *   Walnut's local mark): kept. Only his own words release it.
 *
 * An older Walnut that does not know `outside_only` reads any hold as kept: it keeps more, never less.
 */
import { createHash } from 'node:crypto';
import type { SyncHold, Task } from '../types.js';
import { asChecking, onlyStaysLocal } from './hold-owner.js';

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
    // A parent with no hold left that this task took its hold from: kept until the task is judged on its own
    // (hold-tending.ts), as its own text never was.
    if (!hold) return cur !== t;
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

const utcMinute = (d: Date): string => d.toISOString().slice(0, 16).replace('T', ' ');
const inherited = (h: SyncHold): boolean => !!(h.from_parent || h.follows_parent);

/**
 * The task up `t`'s chain whose hold decides whether it is kept (the first not taken from a parent) and that hold; a
 * parent with no hold: that task and none; null: a parent is gone or the chain loops.
 */
function decidingOf(t: AgentsKeptTask, byId: ReadonlyMap<string, AgentsKeptTask>): { id: string; hold: SyncHold | null } | null {
  const seen = new Set<string>();
  for (let cur: AgentsKeptTask | undefined = t; cur && !seen.has(cur.id); cur = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined) {
    seen.add(cur.id);
    if (!cur.sync_hold || !inherited(cur.sync_hold)) return { id: cur.id, hold: cur.sync_hold ?? null };
  }
  return null;
}

/**
 * The hold task `t` keeps when its parent changes to `to` (it moves, or its parent is merged into another), `t` and
 * `byId` as they stand before. Private follows the task, not its place: no move opens what its parent kept, whoever
 * moves it. Without it, one move under an open task opened a private task's subtask to every agent.
 *
 * - Kept by a hold that is private itself (his words, a choice, an ask, a check with no answer, a parent gone): its
 *   hold becomes its own, as that one decided it, with the reason saying where it came from; only a person sends it.
 * - Kept by the model's finding, or by a parent whose hold is gone: judged on its own text, as any subtask that leaves
 *   its parent (hold-tending.ts), and kept while it is (`checking`) unless the same task decides at its new place; the
 *   gate's finding is its own then.
 * - Read by other tasks (its parent's session said it holds nothing private): the same hold, judged as before.
 * - A `follows_parent` that only followed the model's finding: that mark goes, its own choice keeps it.
 */
export function holdMoved(t: AgentsKeptTask, byId: ReadonlyMap<string, AgentsKeptTask>, to: string | undefined, now = new Date()): SyncHold | null | undefined {
  const hold = t.sync_hold;
  if (!hold || !inherited(hold)) return hold;
  // As a move left it before (task-manager.ts updateTask): judged on its own text, and where nothing judges, a person's.
  const left: SyncHold = hold.from_parent ? { ...hold, asked: hold.asked ?? 'unknown' } : hold;
  if (!keptFromAgents(t, byId)) return left;
  const decides = decidingOf(t, byId);
  // Kept by the model's finding, or by a parent whose hold is gone: judged on its own text. It follows its new place
  // only where the same task decides there (moved within the tree under it); anywhere else another task's session
  // would decide for it, so it is kept while it is judged.
  if (decides && (!decides.hold || modelFoundPrivate(decides.hold))) {
    if (!hold.from_parent) { const { follows_parent: _f, ...own } = hold; return own; }
    return decidingOf({ ...t, parent_task_id: to, sync_hold: left }, byId)?.id === decides.id ? left : asChecking(left);
  }
  const { from_parent: _p, follows_parent: _f, outside_only: _o, at_birth: _b, via: _v, ...own } = hold;
  const was = t.parent_task_id ? `task ${t.parent_task_id}` : 'its parent';
  return {
    ...own, ...(decides?.hold ? { state: decides.hold.state, ...(decides.hold.by ? { by: decides.hold.by } : {}) } : {}),
    asked: 'unknown', at: now.toISOString(), reason: `Kept private as it was under ${was}, which it left at ${utcMinute(now)} UTC.`,
  };
}
