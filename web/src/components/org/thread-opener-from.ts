/**
 * Where a thread the node opened came from, in the words of its first post's line
 * (core/org/threads-model.ts ThreadOpener: `from` and `ref`): "Mail: <subject>", "A letter: lt-...".
 *
 * A thread a task opened names that task by its NAME, whatever its phase, never by its id (QA recheck
 * 2026-12-09: "A task: " and the full id of a task that existed, parked in WAITING). The name comes
 * from the one id-to-name store (stores/entity-label-store.ts): the task list first, which holds every
 * open task in any phase and the recently completed, else one batched read of the server, which knows
 * every task kept. Only a task nobody can read (removed, or not on this machine) reads "a task below",
 * the words a popped card says for it (thread-origin.ts ownerName).
 */
import { useLabelReader } from '@/hooks/useEntityLabels';
import { resolveTaskToken } from '@/stores/entity-label-store';
import { isTaskLookupToken } from '@/utils/task-id-shape';
import { useCardIds } from './card-ids';

/** Where a thread the node opened came from (core/org/threads-model.ts THREAD_SOURCES). */
const FROM_LABEL: Record<string, string> = { mail: 'Mail', task: 'A task', letter: 'A letter', trigger: 'A trigger', node: 'Its own finding' };
/** The words of the node's own first post that points at nothing he can read. */
export const NODE_FROM = FROM_LABEL.node!;

/** What a line says for a task that cannot be read: never its id. */
export const TASK_NOT_FOUND = 'From a task below';

export interface OpenerLike { from: string; ref?: string; by?: string }

/**
 * The opener's task id, when it names one (`from: 'task'`): an id-shaped ref, else the writer
 * `task:<id>` (the thread Walnut opens for a task's question stores no ref, only its writer:
 * threads-store.ts openAskThreadIn); null otherwise.
 */
export function openerTaskId(o: OpenerLike): string | null {
  if (o.from !== 'task') return null;
  const ref = o.ref?.trim();
  if (ref && isTaskLookupToken(ref)) return ref;
  const writer = o.by?.startsWith('task:') ? o.by.slice('task:'.length).trim() : '';
  return !ref && writer && isTaskLookupToken(writer) ? writer : null;
}

/**
 * The opener's words. A task's: "From <its name>" when `taskName` is known, else "From a task below"
 * (an id is never shown); every other source: its label, then what it points at. Pure.
 */
export function openerFrom(o: OpenerLike, taskName?: string | null, words: (text: string) => string = (s) => s): string {
  if (openerTaskId(o)) { const name = taskName?.trim(); return name ? `From ${name}` : TASK_NOT_FOUND; }
  // `words`: the card's (card-id-words.tsx useCardIds): a ref that is only a thread's id says nothing he can read, the source alone.
  const ref = words(o.ref?.trim() ?? '').trim();
  return `${FROM_LABEL[o.from] ?? FROM_LABEL.node}${ref ? `: ${ref}` : ''}`;
}

/**
 * The opener's words for a component, its task named once the store knows it: the hook reads the
 * name through its own label reader, so a name the server answers later draws in place. Render path:
 * the read records the id and queues its lookup, never notifies (entity-label-store.ts contract).
 */
export function useOpenerFrom(o: OpenerLike | undefined | null): string | null {
  const labels = useLabelReader();
  const words = useCardIds();
  return o ? labels.read(() => openerFromStore(o, words)) : null;
}

/**
 * The task whose write a card shows, by its name, when it is not the card's own (`own`: the task that keeps
 * the thread, or the task below a popped card is of): "another task" while nobody can read its name. Null
 * for him, for Walnut, for the card's own task and for a write with no writer kept. Render path.
 */
export function useOtherWriter(by: string | undefined, own: string | undefined): string | null {
  const labels = useLabelReader();
  const id = by?.startsWith('task:') ? by.slice('task:'.length) : '';
  if (!id || id === own) return null;
  return labels.read(() => resolveTaskToken(id)?.label.title)?.trim() || 'another task';
}

/** The opener's words with its task's name as the store knows it now (the list, else the server's answer). Render path. */
export function openerFromStore(o: OpenerLike, words?: (text: string) => string): string {
  const id = openerTaskId(o);
  return openerFrom(o, id ? resolveTaskToken(id)?.label.title : null, words);
}
