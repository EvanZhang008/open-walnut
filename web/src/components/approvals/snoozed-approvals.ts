/**
 * The approvals the person snoozed on their task's row (Action needed, core/action-needed.ts): no
 * corner card, count or list raises them until the snooze runs out. Read from the tasks' own
 * statuses (user_status.actions[].snoozedUntil), the one record of an item's snooze.
 */
import { useMemo } from 'react';
import { useTaskListSelect } from '@/contexts/TasksContext';

type Rows = ReadonlyArray<{ user_status?: { actions?: ReadonlyArray<{ kind: string; id: string; snoozedUntil?: string }> } }>;

/** Every approval snooze on the list, `id<TAB>until` a line, sorted: the clock is not read here,
 *  so the list's select keeps it while the list is the same (useTaskListSelect). */
export function approvalSnoozes(tasks: Rows): string {
  const lines: string[] = [];
  for (const t of tasks) {
    for (const a of t.user_status?.actions ?? []) {
      if (a.kind === 'approval' && a.snoozedUntil) lines.push(`${a.id}\t${a.snoozedUntil}`);
    }
  }
  return lines.sort().join('\n');
}

/** The ids still snoozed at `now`, as one sorted key, so a list change that snoozes nothing draws nothing. */
export function snoozedApprovalKey(tasks: Rows, now = Date.now()): string {
  return snoozedAt(approvalSnoozes(tasks), now);
}

function snoozedAt(snoozes: string, now: number): string {
  if (!snoozes) return '';
  const ids: string[] = [];
  for (const line of snoozes.split('\n')) {
    const tab = line.indexOf('\t');
    if (Date.parse(line.slice(tab + 1)) > now) ids.push(line.slice(0, tab));
  }
  return ids.sort().join(',');
}

/** Read at each draw of its component (ApprovalPrompts draws every second): a snooze that ran out shows again. */
export function useSnoozedApprovalIds(): ReadonlySet<string> {
  const snoozes = useTaskListSelect(({ tasks }) => approvalSnoozes(tasks), []) ?? '';
  const key = snoozedAt(snoozes, Date.now());
  return useMemo(() => new Set(key ? key.split(',') : []), [key]);
}
