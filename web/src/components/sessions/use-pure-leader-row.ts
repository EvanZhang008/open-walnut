/**
 * The Pure leader row's hooks (pure-leader-choice.ts holds its rules): the live session's + menu row
 * and the draft's. Kept out of SessionPanel and DraftSessionPanel, which have size caps
 * (tests/web/draft-v6-guards.test.ts).
 */
import { useMemo } from 'react';
import type { Task } from '@open-walnut/core';
import { useTaskListSelect, type TaskStoreActions } from '@/contexts/TasksContext';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { PlusMenuChoice } from '@/components/chat/plus-menu-actions';
import type { QuickStartTaskMeta } from './SessionPathSelector';
import { autoLeadsOf, pureLeaderChoice, pureLeaderDraftOffered, pureLeaderOffered, pureLeaderSettingOf, setTaskPureLeader, type PureLeaderSetting } from './pure-leader-choice';

/** Auto's On or Off for a task now, read from the task list only while `on` (the walk is the list's). */
function useAutoLeads(on: boolean, taskId: string | null | undefined): boolean {
  return useTaskListSelect((l) => (on ? autoLeadsOf(l.tasks, taskId) : false), [on, taskId]) ?? false;
}

/** The live session's row, or null where it is not offered (an inset chat, a slot not live, Main, a VP, an ask). */
export function usePureLeaderRow(task: Task | null | undefined, shown: boolean, store: TaskStoreActions | null | undefined): PlusMenuChoice | null {
  const row = useExperimental('pure_leader') && shown && pureLeaderOffered(task);
  const setting = pureLeaderSettingOf(task);
  const autoOn = useAutoLeads(row, task?.id);
  const pick = useLeanCallback(async (s: PureLeaderSetting) => {
    if (task?.id) await setTaskPureLeader(task.id, s, store);
  }, [task?.id, store]);
  return useMemo(() => (row ? pureLeaderChoice(setting, autoOn, pick) : null), [row, setting, autoOn, pick]);
}

/**
 * The draft's row, so pure leader can also be chosen while a session or a task is being created
 * (2026-12-12): a plain draft starts on Auto and sends what is picked with the create; a bound one reads
 * its task's setting and writes a change as its session starts. A pick keeps the draft's own
 * touched mark, so it still follows a folder's remembered engine and model.
 */
export function useDraftPureLeaderChoices(draft: { id: string; meta: QuickStartTaskMeta; metaTouched?: boolean; orgLead?: boolean }, kind: { fork: boolean; walnut: boolean; plainChat: boolean }, boundTask: Task | null | undefined, bound: boolean,
  onMetaChange: (draftId: string, updater: (m: QuickStartTaskMeta) => QuickStartTaskMeta, opts?: { touched?: boolean }) => void): PlusMenuChoice[] | undefined {
  const row = useExperimental('pure_leader') && pureLeaderDraftOffered({ ...kind, orgLead: !!draft.orgLead, bound }, boundTask);
  const autoOn = useAutoLeads(row && bound, boundTask?.id);
  const picked: PureLeaderSetting = draft.meta.pureLeader ?? (bound ? pureLeaderSettingOf(boundTask) : 'auto');
  const touched = !!draft.metaTouched;
  return useMemo(() => (row
    ? [pureLeaderChoice(picked, bound ? autoOn : null, (setting) => onMetaChange(draft.id, (m) => ({ ...m, pureLeader: setting }), { touched }))]
    : undefined), [row, picked, bound, autoOn, onMetaChange, draft.id, touched]);
}
