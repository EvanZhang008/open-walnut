/**
 * The + menu's Pure leader row (experiment pure_leader; Task.pure_leader, src/core/org/pure-leader.ts):
 * Auto (the default: on while the task has PURE_LEADER_AUTO_SUBTASKS or more subtasks, one open), On, or
 * Off. On, the task plans, splits and hands the work the user gave it to subagents and subtasks, with
 * no command and no conclusion of its own, reminded and never stopped. Offered for any task but Main,
 * a VP or an ask, whatever its Threads are: in its chat and in the draft that makes it (2026-12-12, the
 * user: "包括 create session create task的时候都应该能选择这个 pure leader"). Kept apart from SessionPanel
 * so the rule is unit-testable.
 */
import type { Task } from '@open-walnut/core';
import { apiPatch } from '@/api/client';
import type { TaskStoreActions } from '@/contexts/TasksContext';
import { ICON_ORG_CHART } from '@/components/common/Icons';
import type { PlusMenuChoice } from '@/components/chat/plus-menu-actions';
import { log } from '@/utils/log';

/** The same line as the server's (src/core/org/leads-others.ts PURE_LEADER_AUTO_SUBTASKS). */
export const PURE_LEADER_AUTO_SUBTASKS = 3;

export type PureLeaderSetting = 'auto' | 'on' | 'off';

type PureLeaderRow = Pick<Task, 'org_role' | 'walnut_agent' | 'project' | 'pure_leader'>;

/** Does this task's + menu offer the row? Never Main or a VP (they always lead) nor an ask (its persona routes). */
export function pureLeaderOffered(task: PureLeaderRow | null | undefined): boolean {
  return !!task && !task.org_role && !task.walnut_agent && !/^Ask /.test(task.project ?? '');
}

/**
 * Does a draft's + menu offer the row? A New task draft (its task is made with the pick) and a New
 * session draft on a task the row is offered for; never a fork (its task is the source's), an ask, a
 * plain chat or an org lead's draft.
 */
export function pureLeaderDraftOffered(draft: { fork: boolean; walnut: boolean; plainChat: boolean; orgLead: boolean; bound: boolean }, boundTask: PureLeaderRow | null | undefined): boolean {
  if (draft.fork || draft.walnut || draft.plainChat || draft.orgLead) return false;
  return draft.bound ? pureLeaderOffered(boundTask) : true;
}

/** The task's setting as stored: true On, false Off, no value Auto. */
export function pureLeaderSettingOf(task: Pick<Task, 'pure_leader'> | null | undefined): PureLeaderSetting {
  return task?.pure_leader === true ? 'on' : task?.pure_leader === false ? 'off' : 'auto';
}

/**
 * Does Auto make the task a Pure leader now: PURE_LEADER_AUTO_SUBTASKS or more of `tasks` are its
 * direct subtasks, one still open (not COMPLETE). The server's own rule (src/core/org/leads-others.ts
 * subtaskCounts and autoLeads: exact parent id, phase), so the row's "Auto · On" says what the server
 * does. The task list's subtask index (tasks/subtask-index.ts) answers a nearby question with other
 * rules (legacy prefix ids, a done status), so it is not reused here.
 */
export function autoLeadsOf(tasks: readonly Pick<Task, 'parent_task_id' | 'phase'>[], taskId: string | null | undefined): boolean {
  if (!taskId) return false;
  let all = 0, open = 0;
  for (const t of tasks) if (t.parent_task_id === taskId) { all += 1; if (t.phase !== 'COMPLETE') open += 1; }
  return all >= PURE_LEADER_AUTO_SUBTASKS && open > 0;
}

/**
 * The row (PlusMenuChoiceRow): its value now and the three, each with what it does. `autoOn` is what
 * Auto does for the task now (it reads "Auto · On" or "Auto · Off"), or null for a draft whose task is
 * not made yet (it reads "Auto").
 */
export function pureLeaderChoice(setting: PureLeaderSetting, autoOn: boolean | null, onPick: (setting: PureLeaderSetting) => void): PlusMenuChoice {
  const valueLabel = setting === 'on' ? 'On' : setting === 'off' ? 'Off' : autoOn === null ? 'Auto' : `Auto · ${autoOn ? 'On' : 'Off'}`;
  const line = `${PURE_LEADER_AUTO_SUBTASKS} or more subtasks, one still open`;
  const autoHint = autoOn === null ? `On once it has ${line}. The default.` : `On while it has ${line} (now ${autoOn ? 'on' : 'off'}). The default.`;
  return {
    id: 'pure-leader', label: 'Pure leader', icon: ICON_ORG_CHART,
    valueLabel,
    options: [
      { id: 'auto', label: 'Auto', hint: autoHint, picked: setting === 'auto' },
      { id: 'on', label: 'On', hint: 'Plans, splits and hands the work you gave it to subagents and subtasks; no command or conclusion of its own, each piece verified. Walnut reminds it, never stops it.', picked: setting === 'on' },
      { id: 'off', label: 'Off', hint: 'Does most work itself, as before, however many subtasks it has.', picked: setting === 'off' },
    ],
    onPick: (id) => onPick(id === 'on' ? 'on' : id === 'off' ? 'off' : 'auto'),
  };
}

/** What a setting writes (PATCH /api/tasks/:id, a quick start's taskMeta): true On, false Off, null Auto. */
export function pureLeaderValue(setting: PureLeaderSetting): boolean | null {
  return setting === 'on' ? true : setting === 'off' ? false : null;
}

/** Set a task's Pure leader: through the task list when it holds the row (it shows at once), else PATCH /api/tasks/:id. True when it saved. */
export async function setTaskPureLeader(taskId: string, setting: PureLeaderSetting, store?: TaskStoreActions | null): Promise<boolean> {
  const patch = { pure_leader: pureLeaderValue(setting) };
  try {
    const ok = store?.has(taskId)
      ? await store.update(taskId, patch)
      : await apiPatch(`/api/tasks/${encodeURIComponent(taskId)}`, patch).then(() => true);
    if (ok) log.info('pure-leader', 'pure leader set', { taskId, setting });
    return ok;
  } catch (err) {
    log.warn('pure-leader', 'pure leader did not save', { taskId, setting, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
