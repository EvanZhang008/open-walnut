/**
 * The tasks a card names, said to the agent that keeps it each time a write of its own put one on: he
 * reads that row as who is on it, and only the agent can tell which still are (2026-12-28, the user, of a
 * card with 12: "is it even right?"; until then nobody was shown the row, and it only grew). Asked by the
 * hand-off (thread-handoff-run.ts handOne) and thread_update's route (org-threads-v1.ts).
 */
import { THREAD_TASKS_MAX, type OrgThread, type ThreadWriter } from './threads-model.js';
import { listLine, type CardList } from './thread-handoff-line.js';

type Listed = Pick<OrgThread, 'tasks'> | undefined;

/** What the card lists after a write that put a task on it (`was`: before it). Undefined: none was put on, or that task stands alone. */
export async function cardListOf(was: Listed, now: Listed): Promise<CardList | undefined> {
  const before = was?.tasks ?? [], ids = now?.tasks ?? [];
  if (!ids.some((id) => !before.includes(id))) return undefined;
  // One gone from a card with room was taken off by a write beside this one, never for want of room.
  const gone = ids.length >= THREAD_TASKS_MAX ? before.filter((id) => !ids.includes(id)) : [];
  if (ids.length < 2 && !gone.length) return undefined;
  const { listTasksByIds } = await import('../task-manager.js');
  const byId = new Map((await listTasksByIds([...ids, ...gone]).catch(() => [])).map((x) => [x.id, x]));
  const row = (id: string) => ({ id, title: byId.get(id)?.title ?? '', ...(byId.get(id)?.phase === 'COMPLETE' ? { done: true as const } : {}) });
  return { tasks: ids.map(row), ...(gone.length ? { gone: gone.map(row) } : {}) };
}

/** The same in words, for an agent's thread_update. One that gave the whole list itself has just looked it over. */
export async function listedNote(was: Listed, now: Pick<OrgThread, 'id' | 'tasks'>, by: ThreadWriter, wrote: { tasks?: string[] }): Promise<string | undefined> {
  const list = by === 'human' || wrote.tasks ? undefined : await cardListOf(was, now);
  return list && listLine(now.id, list);
}
