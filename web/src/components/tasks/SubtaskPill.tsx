import { resolveTaskToken } from '@/stores/entity-label-store';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { binaryPhaseIcon } from '@/components/common/Icons';
import { useStoreTask, useTaskListSelect, useTaskRowsSelect, useTaskStoreActions } from '@/contexts/TasksContext';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useKeyboardOpenFocus } from '@/hooks/useKeyboardOpenFocus';
import { useOpenTask } from '@/hooks/useOpenTask';
import { useLabelReader } from '@/hooks/useEntityLabels';
import { resolveTaskSessionId, taskCircleClass, taskStatusLabel, taskUserState } from '@/utils/session-status';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { openSubtasksOf, parentOf, subtaskPlaceLabel } from './subtask-index';
import { leaderWord } from './team-menu-model';
import { TeamUnlinkButton, leaveTitle, releaseTitle } from './TeamUnlinkButton';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { log } from '@/utils/log';
import '@/styles/subtask-pill.css';

/**
 * "Worker" pill: this task is a subtask (it has a parent_task_id), a worker of its
 * leader. (It read "Sub" until the Board made the pair a team: a leader and its
 * workers share one board.)
 *
 * Work a session files is that session's subtask wherever it lands (see
 * caller-placement.ts): beside it, in another project, or from a Personal AI
 * conversation. The main list indents a subtask under its parent only inside one
 * project; everywhere else (the pinned tiers show every task as a flat card, a
 * subtask in another project is a top-level row there) the pill is the only sign.
 *
 * A click opens the team, not the leader (2026-11-03, the user: "worker when click
 * should not directly jump, should show a list of leader and all worker"): the
 * leader first, then every open worker of that leader, this one marked; a row is
 * the same locate a chat task reference does. The leader's row and this task's own
 * row end in the unlink icon (TeamUnlinkButton.tsx; 2026-12-01, the user: a worker's
 * list had no way out of the team): either releases this task from its leader, the
 * kebab's "Leave leader". Every other worker's row ends in it too and releases that
 * worker, as the leader's own list does (2026-12-02: every row of a team can leave
 * it). The flyout is the Leader pill's
 * (LeaderPill.tsx), with the same overlay rules (web/src/AGENTS.md): placed by
 * useMenuPlacement, portalled to <body>, its root stops pointerdown (the rows are
 * dnd-kit draggables), Escape and an outside click close it.
 */
export function subtaskPillTitle(parentTitle: string | undefined): string {
  return parentTitle
    ? `Worker of "${parentTitle}". Click to see its team.`
    : 'Worker of another task. Click to see its team.';
}

export function SubtaskPill({ task, className }: { task: { id?: string; parent_task_id?: string }; className?: string }) {
  const openTask = useOpenTask();
  const store = useTaskStoreActions();
  // A leader outside the list is named when its lookup answers, and no other name draws this pill.
  const labels = useLabelReader();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const markOpen = useKeyboardOpenFocus(open, menuRef);
  const placement = useMenuPlacement(open, triggerRef, menuRef, {
    align: 'start',
    preferSide: 'down',
    minHeight: 120,
    onAnchorLost: () => setOpen(false),
  });

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // One close policy with every popover (useOverlayLayer, capture phase: see LeaderPill.tsx).
  useOverlayLayer({ passOutsideClick: true, open, refs: [menuRef, triggerRef], onClose: (reason) => close(reason === 'escape') });

  const parentId = task.parent_task_id;
  // Its own leader and team only, from the store's rows: a task row's piece never reads the whole
  // list (a write to any task would draw it again: useTaskRowsSelect). parent_task_id may be a short
  // prefix (legacy data): the store's rule everywhere (parentOf).
  const parent = useTaskListSelect(({ tasks }) => (parentId ? parentOf(tasks, { id: task.id ?? '', parent_task_id: parentId }) ?? null : null), [parentId, task.id]) ?? null;
  const resolved = !parent && parentId ? labels.read(() => resolveTaskToken(parentId)) : undefined;
  const leaderId = parent?.id ?? resolved?.id ?? parentId ?? '';
  // The team is read only while the list is open: a board draws this pill on every worker row.
  const workers = useTaskRowsSelect((tasks) => (open && leaderId ? openSubtasksOf(tasks, leaderId) : []), [open, leaderId]);
  const self = useStoreTask(open ? task.id : null);
  // The link went while the list was open (released here, or from another window): the pill goes,
  // and its list must not stay open behind it, holding Escape and Tab for a list nobody sees.
  useEffect(() => {
    if (open && !parentId) setOpen(false);
  }, [open, parentId]);
  if (!parentId) return null;
  const parentTitle = parent ? orgDisplayTitle(parent) : resolved?.label.title;
  // A finished worker is not in its leader's open list, but its own pill still lists it.
  const team = self && !workers.some((w) => w.id === self.id) ? [self, ...workers] : workers;

  // The unlink icon: this task leaves its leader and keeps running where it is (the same store
  // write as the kebab's "Leave leader"). The pill goes with the link, so the list closes first.
  const canLeave = !!store && !!task.id;
  const leaderName = parentTitle ?? 'its leader';
  // One sentence on both rows: the two icons do the same thing.
  const leaveWords = leaveTitle(leaderName);
  const leave = () => {
    if (!store || !task.id) return;
    log.info('tasks', 'worker left its leader', { workerTaskId: task.id, leaderTaskId: leaderId, from: 'worker-pill' });
    close(false);
    store.reparentTask(task.id, null);
  };
  // A fellow worker's icon releases that worker, as the leader's own list does; the list stays
  // open on the rest (2026-12-02: every row of a team can leave it, not only this task's two).
  const release = (w: Task) => {
    if (!store) return;
    log.info('tasks', 'worker released', { leaderTaskId: leaderId, workerTaskId: w.id, from: 'worker-pill' });
    store.reparentTask(w.id, null);
  };

  const goTo = (id: string, t: Task | null | undefined) => {
    close(false);
    const sid = t ? resolveTaskSessionId(t) : null;
    openTask(id, sid ? { sessionId: sid } : undefined);
  };

  const row = (t: Task, role: 'leader' | 'worker') => {
    const isSelf = t.id === task.id;
    const place = role === 'worker' && parent ? subtaskPlaceLabel(t, parent.project) : null;
    return (
      <button
        type="button"
        className={`leader-sub-row${isSelf ? ' is-self' : ''}`}
        data-testid={role === 'leader' ? 'worker-team-leader' : 'worker-team-row'}
        data-peek-row="" data-task-id={t.id}
        aria-current={isSelf ? 'true' : undefined}
        title={`Go to "${orgDisplayTitle(t)}"`}
        onClick={() => goTo(t.id, t)}
      >
        <span className={`task-phase-icon-btn leader-sub-phase ${taskCircleClass(t, null)}`} aria-hidden="true">
          {binaryPhaseIcon(false, t.phase, taskUserState(t))}
        </span>
        <span className="leader-sub-title wn-title">{orgDisplayTitle(t)}</span>
        {place && <span className="leader-sub-place wn-meta" title={`In project ${place}`}>{place}</span>}
        <span className="leader-sub-phase-label">
          {role === 'leader' ? leaderWord(t) : isSelf ? 'This task' : taskStatusLabel(t)}
        </span>
      </button>
    );
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`badge task-team-pill task-row-pill todo-item-subtask-pill${className ? ` ${className}` : ''}`}
        title={subtaskPillTitle(parentTitle)}
        aria-label="Worker"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="subtask-pill"
        data-parent-task-id={leaderId}
        // A narrow task column shows this letter instead of the word (CSS only; the
        // text stays for readers and tests).
        data-short="W"
        onPointerDown={(e) => e.stopPropagation()}
        // WebKit never focuses a button on click, so the mousedown would focus the row
        // around the pill, which scrolls itself into view before mouseup (the Leader
        // pill's trap). Keyboard focus is unaffected.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          // The pill sits inside a clickable, draggable row: this click is the pill's alone.
          e.preventDefault();
          e.stopPropagation();
          markOpen(e);
          setOpen((v) => !v);
        }}
      >
        {/* The word alone (2026-11-23, the user: the leader's name is too long, a worker shows
            only "Worker"): the hover and the click's team list name the leader. */}
        <span className="task-pill-long">Worker</span>
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              className="leader-subtasks-flyout worker-team-flyout wn-overlay wn-menu"
              role="dialog"
              aria-label="This task's team"
              data-testid="worker-team-flyout"
              style={menuPlacementStyle(placement)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              // The list is portalled to <body>, but React still hands its key presses up to the
              // row the pill sits in, and a task row opens its task on Enter (a pinned card also
              // cancels the key). A key pressed in the list stays in it; Escape goes on and closes it.
              onKeyDown={keepKeysInside}
            >
              <div className="leader-subtasks-title wn-title">Team</div>
              <ul className="leader-subtasks-list">
                <li className="leader-sub-item">
                  {parent ? row(parent, 'leader') : (
                    <button type="button" className="leader-sub-row" data-testid="worker-team-leader" data-task-id={leaderId} onClick={() => goTo(leaderId, null)}>
                      <span className="leader-sub-title wn-title">{parentTitle ?? 'The leader task'}</span>
                      <span className="leader-sub-phase-label">Leader</span>
                    </button>
                  )}
                  {canLeave && (
                    <TeamUnlinkButton
                      testId="worker-team-unlink"
                      taskId={leaderId}
                      title={leaveWords}
                      label={`Leave ${leaderName}`}
                      onRelease={leave}
                    />
                  )}
                </li>
              </ul>
              {team.length > 0 && (
                <>
                  <div className="leader-subtasks-title wn-title">
                    {team.length === 1 ? 'Worker' : `${team.length} workers`}
                  </div>
                  <ul className="leader-subtasks-list">
                    {team.map((w) => (
                      <li key={w.id} className="leader-sub-item">
                        {row(w, 'worker')}
                        {canLeave && (w.id === task.id ? (
                          <TeamUnlinkButton
                            testId="worker-team-unlink"
                            taskId={w.id}
                            title={leaveWords}
                            label={`Leave ${leaderName} (this task)`}
                            onRelease={leave}
                          />
                        ) : (
                          <TeamUnlinkButton
                            testId="worker-team-release"
                            taskId={w.id}
                            title={releaseTitle(orgDisplayTitle(w))}
                            label={`Release ${orgDisplayTitle(w)} from ${leaderName}`}
                            onRelease={() => release(w)}
                          />
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
