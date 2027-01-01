/**
 * What he answered on a card is answered in every place of this page at once. A question of a task is drawn by the thread that
 * holds it (src/core/org/thread-holds.ts), and by the task's own block wherever no thread does. His answer takes it off the
 * thread in that moment, and the task's status drops it only once the server has filed it: for a second or two the strip above
 * the chat asked him the same question again, with nothing picked. So his answer marks it in the task's own record of what was
 * answered here (actions/ask-pages.ts), which every such place reads.
 */
import type { Task } from '@open-walnut/core';
import type { ActionItem } from '@open-walnut/user-status';
import type { OrgThread } from '@/api/org-threads';
import { markAskAnswered } from '@/components/actions/ask-pages';
import { isLocalWords } from './thread-drawn-now';
import { HELD_BY_THREAD } from '../../../../src/core/org/thread-holds';

/**
 * The marks of one answer: `back`, it did not go; `check`, the thread as a read after it has it, which may hold the question still: true once
 * that is judged. A read can come back before the answer is filed: only one that holds a message filed since his press says so.
 */
export interface AnsweredHere { back(): void; check(now: OrgThread | undefined): boolean }

/** `t` asks him `it` now. It keeps the letter or Board choice it holds until that is settled, so of those the thread waiting on him says it. Pure. */
function asks(it: ActionItem, t: OrgThread): boolean {
  if (!HELD_BY_THREAD[it.kind]?.(it, t)) return false;
  if (it.kind === 'ask') return true;
  const its = it.kind === 'letter' ? t.letter : t.choice;
  return its?.id === it.id && !its.done && !its.off && t.state === 'needs' && !t.closed;
}

/** Marks what `was` asked of its task's questions and `now`, the same thread with his answer on it, asks no more; null: none. `task`: the task whose thread it is. */
export function answeredHere(task: Pick<Task, 'id' | 'user_status'> | null | undefined, was: OrgThread | undefined, now: OrgThread | undefined, said?: string): AnsweredHere | null {
  const items = task?.user_status?.actions ?? [];
  if (!task || !was || !now || now === was) return null;
  const held = items.filter((it) => asks(it, was) && !asks(it, now));
  if (!held.length) return null;
  const had = new Set(was.messages.map((m) => m.id));
  const marks = held.map((it) => ({ it, off: markAskAnswered(task.id, it, items, said) }));
  return {
    back: () => { for (const m of marks) m.off(); },
    check: (t) => {
      if (!t?.messages.some((m) => !had.has(m.id) && !isLocalWords(m))) return false;
      for (const { it, off } of marks) if (asks(it, t)) off();
      return true;
    },
  };
}
