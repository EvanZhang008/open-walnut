/**
 * Who has a question of his that a reply handed on (core/org/thread-handed-on.ts): drawn under that
 * answer by both card layouts (thread-reply-entries.tsx, thread-card-boxes.tsx), never twice.
 */
import { useMemo } from 'react';
import type { Task } from '@open-walnut/core';
import { userStateOf } from '@open-walnut/org-tree';
import { TaskChip } from './ThreadTaskChips';

/**
 * His message handed on: the row's words, then each task that has it as its own chip, inline (the
 * card's chip row leaves these out, OrgThreads.tsx: each task is named once). A task not loaded
 * here shows its chip by id. While one works, or none is known: "Waiting for the result from";
 * once none works, "Waiting for the result from ..., not running now" (2026-12-23: "Handed to ..., no
 * longer working" read as broken; the reply clock runs again then, and the
 * card's overdue line says the node owes the answer: core/org/thread-view.ts threadOverdue).
 */
export function HandedTo({ ids, tasks }: { ids: readonly string[]; tasks: readonly Task[] }) {
  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x] as const)), [tasks]);
  const known = ids.map((id) => byId.get(id)).filter((x): x is Task => !!x);
  const stopped = ids.length > 0 && known.length === ids.length && !known.some((x) => userStateOf(x) === 'working');
  return (
    <span className="org-thread-entry-handed" data-testid="org-thread-entry-handed" data-task-ids={ids.join(' ')} {...(stopped ? { 'data-stopped': '' } : {})}>
      {!ids.length ? 'Waiting for the result' : <>Waiting for the result from {ids.map((id) => <TaskChip key={id} id={id} task={byId.get(id)} />)}{stopped ? ', not running now' : null}</>}
    </span>
  );
}
