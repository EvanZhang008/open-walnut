/**
 * The centered task popup: description and note on the left, sessions,
 * task relationships, dependencies and facts on the right. Both columns
 * scroll under one fixed header and above the complete/delete/open actions.
 * Narrow windows stack the columns without remounting either editor.
 * Every related task/session leaves the popup before opening on Home.
 */
import { LoadingState } from '@/components/common/EmptyState';
import { matchParentRef, refNamesId } from '../../../../src/lib/id-ref';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { Task as CoreTask, SessionRecord } from '@open-walnut/core';
import { taskMovedAt } from '@open-walnut/task-query';
import { fetchSessionsForTask } from '@/api/sessions';
import { fetchTask, updateDescription, updateNote, updateTask as apiUpdateTask, type TaskDetail } from '@/api/tasks';
import { fetchTriageHistory } from '@/api/chat';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { useSessionStatusEpoch } from '@/hooks/useSessionStatus';
import { useEvent } from '@/hooks/useWebSocket';
import { useShowPriority } from '@/hooks/useShowPriority';
import { useIntegrations, getIntegrationMeta } from '@/hooks/useIntegrations';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { keptLine, syncStanding } from './private-task-model';
import { PluginSlotFact, PluginSlots } from '@/plugins/PluginSlots';
import { resolveSessionRecordStatus, sessionStatusStore } from '@/stores/session-status-store';
import { fullTime, lineStart, timeAgo } from '@/utils/time';
import { taskStatusLabel, taskUserState } from '@/utils/session-status';
import { CopyableId } from '../common/CopyableId';
import { DatePicker } from '../common/DatePicker';
import { PluginFieldPills } from './PluginFieldPicker';
import { TagEditor } from './TagEditor';
import { WatchButton } from './WatchToggle';
import { TaskStatusBadge, formatWaitUntil } from './TaskStatusControl';
import { Fact, Section, SessionRow, TaskRow } from './TaskDetailRows';
import { EarlierSessions, taskSessionLayout } from './TaskSessionHistory';
import { hasTransferLinks, TransferLinks } from '../transfer/TransferLinks';
import { dateTags } from '../../../../src/core/tag-model';
import { useOpenTask, type OpenTaskOptions } from '@/hooks/useOpenTask';
import { taskProjectLabel } from '@/utils/project-display';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { TaskFieldEditor } from './TaskFieldEditor';
import { TeamUnlinkButton, leaveTitle, releaseTitle } from './TeamUnlinkButton';
import { log } from '@/utils/log';
import { TaskDependencies, TaskDetailActions, TaskNoteAdd } from './TaskDetailEdits';
import { PodStaysLine } from '@/components/pods/PodStaysLine';
import { StartQueueLine, refusedStartWords } from './StartQueueLine';
import { AnsweredForLine } from './AnsweredForLine';
import { badge, priorityTone } from '@/components/common/badge';
import '@/styles/task-detail-pane.css';
import { ICON_ARROW_OUT, ICON_CHEVRON_RIGHT, ICON_CLOSE } from '@/components/common/Icons';

type Task = CoreTask & { has_description?: boolean; has_summary?: boolean; has_ext?: boolean; has_note?: boolean };

const PRIORITY_TEXT: Record<string, string> = {
  immediate: '!! Immediate',
  important: '! Important',
  backlog: '~ Backlog',
};


interface TaskDetailPaneProps {
  task: Task;
  allTasks?: Task[];
  onClose?: () => void;
  onOpenTriageForTask?: (taskId: string) => void;
  /**
   * The host's way out of the details before a task or session opens from them: the popup closes
   * first, so it does not stay open over what was opened, and on a phone its history entry goes before the
   * session's layer comes. Absent: the open goes straight on.
   */
  onLeave?: (go: () => void) => void;
  style?: CSSProperties;
}

export function TaskDetailPane({ task, allTasks, onClose, onOpenTriageForTask, onLeave, style }: TaskDetailPaneProps) {
  const openTask = useOpenTask();
  const movedAt = taskMovedAt(task);
  const integrations = useIntegrations();
  // Re-render on live status changes (the session row reads the status store).
  useSessionStatusEpoch();
  const showPriority = useShowPriority();
  // The home list ships slim rows: has_* says a field exists when its text was stripped.
  const hasDescription = !!task.description || !!task.has_description;
  const hasNote = !!task.note || !!task.has_note;

  // One fetchTask per task rehydrates every stripped field together, and carries what only a
  // detail read has (the resolved dependencies and the dependents). `detailFor` keys it to the
  // task it was read for, so another task's detail is never shown or edited here.
  const [fullTask, setFullTask] = useState<(TaskDetail & { detailFor: string }) | null>(null);
  const [detailRev, setDetailRev] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetchTask(task.id).then((t) => { if (!cancelled) setFullTask({ ...t, detailFor: task.id }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [task.id, detailRev]);
  const detail = fullTask?.detailFor === task.id ? fullTask : null;
  const reloadDetail = () => setDetailRev((n) => n + 1);
  // The note and description are editable here, so a change from elsewhere (the AI's note
  // update, another window) is read again; an editor holding unsaved typing keeps it
  // (useFieldContent re-seeds only a clean editor).
  const onTaskEvent = (data: unknown) => {
    const changed = (data as { task?: { id?: string } } | undefined)?.task?.id;
    if (changed === task.id) reloadDetail();
  };
  useEvent('task:updated', onTaskEvent);
  useEvent('task:completed', onTaskEvent);
  const noteContent = task.note ?? detail?.note;
  const descriptionContent = task.description ?? detail?.description;
  // An editor starts only from the text the task really has: one seeded with '' while the
  // text loads would save that '' over it on the first keystroke.
  const descriptionReady = descriptionContent !== undefined || (!hasDescription && !!detail);
  const noteReady = noteContent !== undefined || (!hasNote && !!detail);
  const store = useTasksContextSafe();
  const reportError = (message: string) => { store?.showOperationError(message); };

  // Edits write through the shared task store when it has this row, so the board row
  // moves in the same frame; the REST call is the fallback.
  const inStore = () => !!store?.tasks.some((t) => t.id === task.id);
  const handleDateChange = async (date: string | null) => {
    if (inStore()) { store!.update(task.id, { due_date: date ?? '' }); return; }
    await apiUpdateTask(task.id, { due_date: date ?? '' });
  };
  const handleStartDateChange = async (date: string | null) => {
    if (inStore()) { store!.update(task.id, { start_date: date ?? '' }); return; }
    await apiUpdateTask(task.id, { start_date: date ?? '' });
  };
  const handleTags = (change: { add_tags?: string[]; remove_tags?: string[] }) => {
    if (inStore()) { store!.update(task.id, change); return; }
    void apiUpdateTask(task.id, change).catch(() => { /* the row keeps its tags; the pane re-reads on the next event */ });
  };

  // parent_task_id may be an id prefix.
  const childTasks = useMemo(
    () => {
      const list = allTasks ?? [];
      const ids = new Set(list.map((t) => t.id));
      return list.filter((t) => t.parent_task_id && refNamesId(t.parent_task_id, task.id, ids.has(t.parent_task_id), t.id));
    },
    [allTasks, task.id],
  );
  const parentTask = useMemo(
    () => (allTasks && task.parent_task_id ? matchParentRef(allTasks, task) ?? null : null),
    [allTasks, task],
  );
  // The unlink icon on the Parent row and on each open Subtasks row (TeamUnlinkButton.tsx): the
  // worker leaves the team and keeps running on its own, the same store write as the team lists.
  // Drawn only for a row the store holds, so the details follow the write in the same frame. A
  // finished subtask is history, not the team (the Leader pill lists the open ones only): its row
  // has none, and a leader with hundreds of finished subtasks does not read as hundreds of keys.
  const canRelease = (workerId: string) => !!store?.tasks.some((t) => t.id === workerId);
  const isOpen = (t: CoreTask) => t.status !== 'done' && t.phase !== 'COMPLETE';
  const release = (workerId: string, leaderId: string) => {
    if (!store) return;
    log.info('tasks', 'worker released', { leaderTaskId: leaderId, workerTaskId: workerId, from: 'task-details' });
    store.reparentTask(workerId, null);
  };
  // Every task or session opened from the details is the one task open (hooks/useOpenTask.ts):
  // Home, that session in its column, the details gone.
  const leaveTo = (taskId: string, opts?: OpenTaskOptions) => {
    const go = () => openTask(taskId, opts);
    if (onLeave) onLeave(go);
    else go();
  };

  // One session per task: the task's own session, then the ones it held before
  // that rule ("Earlier sessions", history only). The server's records for the
  // task (one after the split) count too, so nothing hides behind a stale field.
  const [sessionRecords, setSessionRecords] = useState<Map<string, SessionRecord>>(new Map());
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const { primary: primarySessionId, earlier: earlierSessionIds } = useMemo(
    () => taskSessionLayout(task, sessionRecords.keys()),
    [task.session_id, task.session_ids, task.plan_session_id, task.exec_session_id, task.legacy_session_ids, sessionRecords],
  );
  useEffect(() => {
    if (!primarySessionId) { setSessionRecords(new Map()); setSessionsLoading(false); return; }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setSessionsLoading(true);
    const apply = (sessions: SessionRecord[]) => {
      if (cancelled) return;
      setSessionRecords(new Map(sessions.map((s) => [s.claudeSessionId, s])));
      setSessionsLoading(false);
    };
    fetchSessionsForTask(task.id).then(apply).catch(() => {
      // Retry once: a transient error must not hide the session.
      if (cancelled) return;
      retryTimer = setTimeout(() => {
        if (cancelled) return;
        fetchSessionsForTask(task.id).then(apply).catch(() => { if (!cancelled) setSessionsLoading(false); });
      }, 1000);
    });
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [task.id, primarySessionId]);

  const primaryRecord = primarySessionId ? sessionRecords.get(primarySessionId) : undefined;
  const loadingRows = sessionsLoading && sessionRecords.size === 0;
  // A session row is one of this task's sessions: its own, or an earlier one it held.
  const openSession = (sid: string) => leaveTo(task.id, { sessionId: sid });

  const [triageTotal, setTriageTotal] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetchTriageHistory(1, task.id).then((resp) => { if (!cancelled) setTriageTotal(resp.total); }).catch(() => { /* non-critical */ });
    return () => { cancelled = true; };
  }, [task.id]);

  const source = getIntegrationMeta(integrations, task.source);
  const { sourceByName, loaded: registryLoaded } = useProjectRegistry();
  const keptText = keptLine(
    syncStanding(task, sourceByName.get((task.project ?? '').trim().toLowerCase()), registryLoaded),
    (s) => getIntegrationMeta(integrations, s)?.name ?? s,
  );
  // A session the server no longer has is not a row (it would read "Loading…" forever).
  const showPrimary = !!primarySessionId && (loadingRows || !!primaryRecord);
  // A queued or refused start's line holds the pane's main key (Start, Start now): Open session is the plain key beside it.
  const startLineLeads = !!task.start_queue || !!refusedStartWords(task);
  const hasSessions = showPrimary || earlierSessionIds.length > 0;

  return (
    // data-task-id: time spent in the popup counts for the task (utils/time-attribution.ts).
    <div className="todo-detail-pane tdp" style={style} data-task-id={task.id}>
      <header className="tdp-head todo-detail-meta">
        <div className="tdp-head-top">
          <span className="todo-detail-project">{taskProjectLabel(task)}</span>
          {/* Watch: keep it at the top of the task panel whatever its state. */}
          <WatchButton task={task} className="tdp-watch" />
          {onClose && (
            <button type="button" className="btn btn-icon btn-sm todo-detail-close" onClick={onClose} aria-label="Close detail panel" title="Close">{ICON_CLOSE}</button>
          )}
        </div>
        <h2 className="todo-detail-title">{orgDisplayTitle(task)}</h2>
        <div className="todo-detail-badges">
          <TaskStatusBadge task={task} quiet />
          {showPriority && task.priority && PRIORITY_TEXT[task.priority] && (
            <span className={`${badge(priorityTone(task.priority))} todo-detail-priority-pill`}><span>{PRIORITY_TEXT[task.priority]}</span></span>
          )}
          <PluginFieldPills task={task} />
          <TagEditor
            tags={task.tags ?? []}
            derived={dateTags(task)}
            placeholder="+ Tag"
            onAdd={(tag) => handleTags({ add_tags: [tag] })}
            onRemove={(tag) => handleTags({ remove_tags: [tag] })}
          />
        </div>
      </header>

      <div className="tdp-body">
        <div className="tdp-main">
          <TransferLinks task={task} className="tdp-transfer" />
          <StartQueueLine task={task} onError={reportError} />
          <PodStaysLine task={task} />
          <AnsweredForLine task={task} onError={reportError} />

          <Section label="Description" className="tdp-doc" testId="task-detail-description">
            {descriptionReady
              ? <TaskFieldEditor taskId={task.id} field="description" value={descriptionContent ?? ''} save={updateDescription} placeholder="What is this task about? Why does it exist?" />
              : <LoadingState size="row" title="Loading the description…" />}
          </Section>

          <Section label="Note" className="tdp-doc" testId="task-detail-note">
            {/* Empty note + a session: the AI's first self-report has not fired yet. Say so; a
                silent blank reads as "broken" (two incident reports, 2026-07-25). */}
            {noteReady && !(noteContent ?? '').trim() && (task.session_ids?.length ?? 0) > 0 && (
              <div className="tdp-row-sub">AI keeps this note updated after each working session.</div>
            )}
            {noteReady
              ? <TaskFieldEditor taskId={task.id} field="note" value={noteContent ?? ''} save={updateNote} placeholder="Working notes, findings, context…" />
              : <LoadingState size="row" title="Loading the note…" />}
            <TaskNoteAdd key={`note-add:${task.id}`} taskId={task.id} onAdded={() => reloadDetail()} onError={reportError} />
          </Section>
        </div>

        <aside className="tdp-rail" aria-label="Task relationships and facts">
          {hasSessions && (
            <Section label="Session">
              {showPrimary && primarySessionId && (() => {
                const record = primaryRecord ? resolveSessionRecordStatus(primaryRecord) : undefined;
                const live = record ?? sessionStatusStore.getStatus(primarySessionId) ?? task.session_status;
                return (
                  <SessionRow
                    sessionId={primarySessionId}
                    record={record}
                    processStatus={live?.process_status || 'stopped'}
                    isPlan={live?.mode === 'plan' || !!live?.planCompleted}
                    owner={task}
                    onOpen={openSession}
                  />
                );
              })()}
              <EarlierSessions ids={earlierSessionIds} owner={task} onOpen={openSession} />
            </Section>
          )}

          {parentTask && (
            <Section label="Parent">
              <div className="tdp-team-item" data-testid="tdp-parent-item">
                <TaskRow title={orgDisplayTitle(parentTask)} phase={parentTask.phase} done={parentTask.status === 'done'} status={taskStatusLabel(parentTask)} onOpen={() => leaveTo(parentTask.id)} />
                {canRelease(task.id) && (
                  <TeamUnlinkButton testId="tdp-parent-unlink" taskId={parentTask.id} title={leaveTitle(orgDisplayTitle(parentTask))} label={`Leave ${orgDisplayTitle(parentTask)}`} onRelease={() => release(task.id, parentTask.id)} />
                )}
              </div>
            </Section>
          )}

          {childTasks.length > 0 && (
            <Section label="Subtasks" count={childTasks.length}>
              {childTasks.map((child) => (
                <div key={child.id} className="tdp-team-item" data-testid="tdp-subtask-item">
                  <TaskRow title={orgDisplayTitle(child)} phase={child.phase} done={child.status === 'done'} status={taskStatusLabel(child)} onOpen={() => leaveTo(child.id)} />
                  {isOpen(child) && canRelease(child.id) && (
                    <TeamUnlinkButton testId="tdp-subtask-unlink" taskId={child.id} title={releaseTitle(orgDisplayTitle(child))} label={`Release ${orgDisplayTitle(child)} from this task's team`} onRelease={() => release(child.id, task.id)} />
                  )}
                </div>
              ))}
            </Section>
          )}

          {triageTotal > 0 && onOpenTriageForTask && (
            <button type="button" className="btn btn-link tdp-link" onClick={() => onOpenTriageForTask(task.id)}>
              Triage history ({triageTotal})<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
            </button>
          )}

          <TaskDependencies
            key={`deps:${task.id}`}
            task={task}
            detail={detail}
            onChanged={reloadDetail}
            onError={reportError}
          />

          <div className="tdp-facts" aria-label="Task facts">
          <Fact label="Start"><DatePicker date={task.start_date} onChange={handleStartDateChange} label="Start" bare /></Fact>
          <Fact label="Due"><DatePicker date={task.due_date} onChange={handleDateChange} label="Due" bare /></Fact>
          {task.phase === 'WAITING' && task.wait_until && (
            <Fact label={taskUserState(task) === 'working' ? 'Checks back' : 'Waiting until'} testId="task-detail-wait-until">{lineStart(formatWaitUntil(task.wait_until))}</Fact>
          )}
          {/* Plugin facts (walnut.ui.slot 'task.meta'), e.g. the time this task took. */}
          <PluginSlots
            target="task.meta"
            props={{ taskId: task.id }}
            onNavigate={onClose}
            wrap={(entry, node) => (
              <PluginSlotFact entry={entry} className="tdp-fact" labelClassName="tdp-fact-k" valueClassName="tdp-fact-v">{node}</PluginSlotFact>
            )}
          />
          <Fact label="Source">
            {task.external_url ? (
              <a className="tdp-source" href={task.external_url} target="_blank" rel="noopener noreferrer" title={`Open in ${source?.externalLinkLabel ?? source?.name ?? 'the source'}`}>
                {source?.name ?? 'Link'} <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_OUT}</span>
              </a>
            ) : (
              <span className="tdp-muted">{task.source && task.source !== 'local' ? (source?.name ?? task.source) : 'Local'}</span>
            )}
            {/* A task kept local in a project that syncs says why, in one line (core/private-tasks/). */}
            {keptText && <div className="tdp-row-sub tdp-kept-local" data-testid="task-detail-kept-local">{keptText}</div>}
          </Fact>
          {task.created_at && <Fact label="Created" title={fullTime(task.created_at)}>{timeAgo(task.created_at)}</Fact>}
          {movedAt && <Fact label="Updated" title={fullTime(movedAt)}>{timeAgo(movedAt)}</Fact>}
          <Fact label="ID"><CopyableId id={task.id} label="" /></Fact>
          </div>
        </aside>
      </div>
      <footer className="tdp-footer">
        <TaskDetailActions task={task} onDeleted={onClose} onError={reportError} />
        {showPrimary && primarySessionId && (
          <button type="button" className={`btn${startLineLeads ? '' : ' btn-primary'} tdp-open-session`} onClick={() => openSession(primarySessionId)}>Open session<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span></button>
        )}
      </footer>
    </div>
  );
}
