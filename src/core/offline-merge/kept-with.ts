/**
 * What the offline merge makes from a task's words (a second task, a letter) is at least as private as that
 * task and every task above it, from its first write: never public for a moment and local after.
 *
 * So is a task made while away of what is above it: its parent and its maker's task (aboveCreate).
 *
 * How private a task is, is asked of one rule (replication/host-private.ts: its own hold, or one above it).
 * Not read is not "public": a task is then made local, and a letter waits for the next drain (letter.ts).
 * tests/core/offline-merge/kept-with.test.ts lists every maker here.
 */

import type { AddTaskInput } from '../task-manager.js';
import type { Task } from '../types.js';
import { log } from '../../logging/index.js';
import type { ConflictEntry } from './conflict-log.js';
import type { JournalActorLike } from './journal-actor.js';
import { namesSession } from '../plugins/plugin-caller.js';
import { sameProject } from '../inbox-project.js';

/** The tasks kept local, by their own hold or one above them, and their sessions. Throws when that cannot be read. */
async function keptTasks(): Promise<{ tasks: ReadonlySet<string>; sessions: ReadonlySet<string> }> {
  return (await import('../replication/host-private.js')).hostPrivacyNow();
}

/**
 * The part of a create that carries `from`'s place and privacy: its parent, and local for good when it or
 * a task above it is kept local. A parent that is gone or is not one task leaves open what was above it.
 */
export async function bornOf(from: Pick<Task, 'id' | 'parent_task_id'>): Promise<Pick<AddTaskInput, 'source' | 'private_asked' | 'parent_task_id'>> {
  let kept = true;
  let parent: string | undefined;
  try {
    kept = (await keptTasks()).tasks.has(from.id);
    if (from.parent_task_id) {
      parent = await parentOf(from.parent_task_id);
      if (!parent) kept = true;
    }
  } catch (err) {
    kept = true;
    log.task.warn('offline handover: how private a task is could not be read; what is made from it is local', { taskId: from.id, error: err instanceof Error ? err.message : String(err) });
  }
  return { source: 'local', ...(kept ? { private_asked: true } : {}), ...(parent ? { parent_task_id: parent } : {}) };
}

/** The one task a parent ref names, as every reader resolves it; undefined for none or several. */
async function parentOf(ref: string): Promise<string | undefined> {
  const [{ taskStoreForReplica }, { matchIdRef }] = await Promise.all([import('../task-manager.js'), import('../../lib/id-ref.js')]);
  const hits = matchIdRef((await taskStoreForReplica()).tasks, ref);
  return hits.length === 1 ? hits[0].id : undefined;
}

/**
 * What is above a task a journal's record makes: its maker's task, the parent the record names, and every task
 * above those, by this server's own rows, whatever the writer said. `unknown`: a session or a task among them is not
 * here, and nothing orders the journal that brings it with this one. `missing`: which, for the person. Throws when
 * this server's own stores cannot be read.
 */
export async function aboveCreate(
  actor: JournalActorLike | undefined, parent: string | undefined, project: string | undefined,
): Promise<{ is: 'kept' | 'open' } | { is: 'unknown'; missing: string }> {
  const first = parent ? [parent] : [];
  if (actor?.kind === 'session' && namesSession(actor.sid)) {
    const made = await (await import('../session-tracker.js')).getSessionByClaudeId(actor.sid);
    if (!made) return { is: 'unknown', missing: `session ${actor.sid}, which made it` };
    if (made.taskId) first.unshift(made.taskId);
  }
  const { localAboveHere } = await import('../private-tasks/above.js');
  const is = await localAboveHere(first);
  if (is === 'kept' || is === 'open') return { is };
  // Beside a parent that is being checked it is born checked too, and follows what becomes of that one (sync-gate.ts).
  if (is === 'checking' && first[0] && await bornBeside(first[0], project)) return { is: 'open' };
  return { is: 'unknown', missing: is === 'checking' ? 'whether a task above it is private' : `a task above it (${first.join(', ')})` };
}

/** The task itself is the one being checked, and a subtask in `project` is filed in its project. */
async function bornBeside(id: string, project: string | undefined): Promise<boolean> {
  const { getTask } = await import('../task-manager.js');
  const t = await getTask(id);
  return t.sync_hold?.state === 'checking' && (project === undefined || sameProject(project, t.project));
}

/** Ids in a text: the runs a task or session id is made of. */
const ID_TOKEN = /[A-Za-z0-9][A-Za-z0-9-]{5,}/g;

/**
 * The tasks a letter about `entries` is of (`listed`: the ones it links), those kept local first: a letter
 * goes to no machine that lacks one of them (replication/kinds/inbox.ts), and a store keeps only so many. An
 * entry may name its task by its session alone, or by the folder of its note.
 */
export async function letterTasks(listed: readonly string[], entries: readonly ConflictEntry[], text: string): Promise<string[]> {
  const kept = await keptTasks();
  if (kept.tasks.size === 0 && kept.sessions.size === 0) return [...listed];
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const first = new Set<string>();
  const add = async (id: unknown): Promise<void> => {
    if (typeof id !== 'string') return;
    if (kept.tasks.has(id)) first.add(id);
    else if (kept.sessions.has(id)) { const of = (await getSessionByClaudeId(id))?.taskId; if (of) first.add(of); }
  };
  for (const id of listed) await add(id);
  for (const e of entries) {
    await add(e.taskId);
    await add(e.boardTaskId);
    await add((e.record as { sid?: unknown } | undefined)?.sid);
  }
  for (const m of text.matchAll(ID_TOKEN)) await add(m[0]);
  return [...first, ...listed.filter((id) => !first.has(id))];
}
