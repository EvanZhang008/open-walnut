import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { binaryPhaseIcon } from '@/components/common/Icons';
import { useTaskListSelect, useTaskRowsSelect, useTaskStoreActions } from '@/contexts/TasksContext';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useKeyboardOpenFocus } from '@/hooks/useKeyboardOpenFocus';
import { useOpenTask } from '@/hooks/useOpenTask';
import { resolveTaskSessionId, taskCircleClass, taskStatusLabel, taskUserState } from '@/utils/session-status';
import { log } from '@/utils/log';
import { AdoptWorkerFlyout } from './AdoptWorkerFlyout';
import { TeamUnlinkButton, releaseTitle } from './TeamUnlinkButton';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { doneSubtaskCount, leaderPillTitle, openSubtasksOf, subtaskPlaceLabel } from './subtask-index';
import '@/styles/subtask-pill.css';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { leaderWord } from './team-menu-model';

/**
 * "Leader · N" pill: this task has subtasks still open, and the pill lists them.
 * N counts the OPEN ones only, and the flyout lists only those: a finished
 * subtask is history, not work the leader is waiting on (2026-10-01: a leader
 * read `Leader · 8` and listed all eight while most were done). No open
 * subtask, no pill.
 *
 * The twin of the Sub pill (SubtaskPill.tsx). The board nests a subtask under
 * its leader only inside one project, and the pinned tiers show every task as
 * a flat card, so a leader whose work went to another project (or is pinned)
 * had nothing but a count. The flyout lists every open subtask, wherever it
 * lives (its project named when it is not the leader's), with its phase; a row is
 * the same locate a Sub pill does, so the user can walk the whole team from
 * the leader's row. The unlink icon at a row's end (TeamUnlinkButton.tsx) releases
 * that worker from the team (2026-10-05 user ask), without leaving the flyout.
 *
 * Overlay rules (web/src/AGENTS.md): placed by useMenuPlacement, portalled to
 * <body>, root stops pointerdown propagation (the rows are dnd-kit draggables),
 * closes through useOverlayLayer (outside press, Escape). The list's last row,
 * "Adopt a task…", swaps it for the AdoptWorkerFlyout on the same pill.
 */
export function LeaderPill({ task, className }: { task: Task; className?: string }) {
  const openTask = useOpenTask();
  const store = useTaskStoreActions();
  const [open, setOpen] = useState(false);
  const [adoptOpen, setAdoptOpen] = useState(false);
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

  // Its own team only, from the store's rows: a task row's piece never reads the whole list
  // (a write to any task would draw it again: useTaskRowsSelect).
  const subtasks = useTaskRowsSelect((tasks) => openSubtasksOf(tasks, task.id), [task.id]);
  const done = useTaskListSelect(({ tasks }) => doneSubtaskCount(tasks, task.id), [task.id]) ?? 0;

  // The last open subtask finished, deleted or re-parented while the flyout is
  // open takes the pill with it.
  useEffect(() => {
    if (open && subtasks.length === 0) setOpen(false);
  }, [open, subtasks.length]);

  // One close policy with every popover: the layer hears presses in the capture phase, so a
  // press on the next pill (which stops its own pointerdown) still closes this one.
  useOverlayLayer({ passOutsideClick: true, open, refs: [menuRef, triggerRef], onClose: (reason) => close(reason === 'escape') });

  if (subtasks.length === 0) return null;

  // The row's unlink icon: the worker leaves this team and keeps running where
  // it is (the same store write as Release a worker…). The flyout stays open on
  // the rest; the last one leaving takes the pill and the flyout with it.
  const release = (sub: Task) => {
    if (!store) return;
    log.info('tasks', 'worker released', { leaderTaskId: task.id, workerTaskId: sub.id, from: 'leader-pill' });
    store.reparentTask(sub.id, null);
  };

  const goTo = (sub: Task) => {
    close(false);
    const sid = resolveTaskSessionId(sub);
    openTask(sub.id, sid ? { sessionId: sid } : undefined);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`badge task-team-pill task-row-pill todo-item-leader-pill${className ? ` ${className}` : ''}`}
        title={leaderPillTitle(subtasks, done)}
        aria-label={open ? 'Leads subtasks. Hide them' : 'Leads subtasks. List them'}
        aria-haspopup="dialog"
        aria-expanded={open || adoptOpen}
        data-testid="leader-pill"
        data-subtask-count={subtasks.length}
        // A narrow session header or task column shows this letter instead of the
        // words (CSS only; the text stays for readers and tests); the count rides in
        // the hover text.
        data-short={leaderWord(task).charAt(0)}
        onPointerDown={(e) => e.stopPropagation()}
        // WebKit never focuses a button on click, so the mousedown would focus the
        // row around the pill, which scrolls itself into view before mouseup and
        // the click lands on whatever moved under the pointer (same trap as the
        // TRIGGER pill). Keyboard focus is unaffected.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          // An open picker is this pill's too: a click on the pill closes it.
          if (adoptOpen) { setAdoptOpen(false); return; }
          markOpen(e);
          setOpen((v) => !v);
        }}
      >
        <span className="task-pill-long">{leaderWord(task)} · {subtasks.length}</span>
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              className="leader-subtasks-flyout wn-overlay wn-menu"
              role="dialog"
              aria-label="Subtasks of this task"
              data-testid="leader-subtasks-flyout"
              style={menuPlacementStyle(placement)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              // The list is portalled to <body>, but React still hands its key presses up to the
              // row the pill sits in, and a task row opens its task on Enter (a pinned card also
              // cancels the key). A key pressed in the list stays in it; Escape goes on and closes it.
              onKeyDown={keepKeysInside}
            >
              <div className="leader-subtasks-title wn-title">
                {subtasks.length === 1 ? 'Open subtask' : `${subtasks.length} open subtasks`} of &ldquo;{orgDisplayTitle(task)}&rdquo;
              </div>
              <ul className="leader-subtasks-list">
                {subtasks.map((sub) => {
                  const place = subtaskPlaceLabel(sub, task.project);
                  return (
                    <li key={sub.id} className="leader-sub-item">
                      <button
                        type="button"
                        className="leader-sub-row"
                        data-testid="leader-sub-row"
                        data-peek-row="" data-task-id={sub.id}
                        title={`Go to "${orgDisplayTitle(sub)}"`}
                        onClick={() => goTo(sub)}
                      >
                        <span className={`task-phase-icon-btn leader-sub-phase ${taskCircleClass(sub, null)}`} aria-hidden="true">
                          {binaryPhaseIcon(false, sub.phase, taskUserState(sub))}
                        </span>
                        <span className="leader-sub-title wn-title">{orgDisplayTitle(sub)}</span>
                        {place && <span className="leader-sub-place" title={`In project ${place}`}>{place}</span>}
                        <span className="leader-sub-phase-label">{taskStatusLabel(sub)}</span>
                      </button>
                      <TeamUnlinkButton
                        testId="leader-sub-unlink"
                        taskId={sub.id}
                        title={releaseTitle(orgDisplayTitle(sub))}
                        label={`Release ${orgDisplayTitle(sub)} from ${orgDisplayTitle(task)}`}
                        onRelease={() => release(sub)}
                      />
                    </li>
                  );
                })}
              </ul>
              <div className="leader-adopt-row">
                <button
                  type="button"
                  className="leader-sub-row"
                  data-testid="leader-adopt"
                  aria-haspopup="dialog"
                  title={`Make another open task a worker of "${orgDisplayTitle(task)}"`}
                  onClick={() => { close(false); setAdoptOpen(true); }}
                >
                  <span className="leader-sub-title wn-title">Adopt a task…</span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
      <AdoptWorkerFlyout
        open={adoptOpen}
        anchorRef={triggerRef}
        align="start"
        leader={task}
        onClose={() => setAdoptOpen(false)}
      />
    </>
  );
}
