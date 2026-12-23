import { EmptyState, UnavailableState } from '@/components/common/EmptyState';
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer, type OverlayCloseReason } from '@/hooks/useOverlayLayer';
import { log } from '@/utils/log';
import { projectDisplayName } from '@/utils/project-display';
import { adoptCandidates, resolveParent } from './adopt-candidates';
import '@/styles/subtask-pill.css';
import '@/styles/pick-and-nav.css';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { ICON_CHECK } from '@/components/common/Icons';
import { MicInput } from '@/components/common/BoxMic';

/** Rows drawn at once; the filter narrows a longer list (the store can hold thousands). */
const SHOWN_ROWS = 100;

/**
 * "Adopt a worker…": pick an open task to become a worker (subtask) of
 * `leader`. Opened from the task kebab and from the Leader pill's flyout.
 *
 * Candidates come from the browser's task store (adopt-candidates.ts: never the
 * leader, its ancestors, its team, or finished work), newest first, filtered by
 * the box at the top. A pick is the store's own `reparentTask`, the same
 * optimistic write a drag onto the leader makes, so every pill on the page
 * follows in the same frame.
 *
 * Overlay rules (web/src/AGENTS.md): placed by useMenuPlacement, portalled to
 * <body>, root stops pointerdown (task rows are dnd-kit draggables), and a host
 * menu's outside-click closer must exempt `.adopt-worker-flyout`.
 */
type AdoptWorkerFlyoutProps = {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  /** Anchor at a viewport point instead (keep it in state: it is a hook dep). */
  anchorPoint?: { x: number; y: number } | null;
  align?: 'right' | 'left' | 'center' | 'start';
  leader: Pick<Task, 'id' | 'title'>;
  /** Fired after a pick and on every dismiss (outside click, Escape, lost anchor). */
  onClose: () => void;
  /** A pick landed (before onClose): a host menu closes itself too. */
  onPicked?: (worker: Task) => void;
};

/** Mounted on every leader pill, open or not: the whole list is read only while it is open (a closed
 *  one read it, and indexed it, on every task write anywhere: tests/web/tasks-context-readers-ratchet.test.ts). */
export function AdoptWorkerFlyout(props: AdoptWorkerFlyoutProps) {
  return props.open ? <OpenAdoptWorkerFlyout {...props} /> : null;
}

function OpenAdoptWorkerFlyout({ open, anchorRef, anchorPoint, align, leader, onClose, onPicked }: AdoptWorkerFlyoutProps) {
  const store = useTasksContextSafe();
  const [error, setError] = useState<string | null>(null);
  const tasks = store?.tasks;
  const byId = useMemo(() => new Map((tasks ?? []).map((t) => [t.id, t] as const)), [tasks]);
  const candidates = useCallback((all: readonly Task[], query: string) => adoptCandidates(all, leader.id, query), [leader.id]);
  const pick = (candidate: Task) => {
    if (!store) { setError('The task list is not loaded here.'); return; }
    // The store may have moved on since the list rendered (another tab adopted it).
    if (!adoptCandidates(store.tasks, leader.id).some((t) => t.id === candidate.id)) {
      setError(`“${orgDisplayTitle(candidate)}” can no longer join this team.`);
      return;
    }
    log.info('tasks', 'worker adopted', { leaderTaskId: leader.id, workerTaskId: candidate.id, previousLeader: candidate.parent_task_id ?? '' });
    store.reparentTask(candidate.id, leader.id);
    onPicked?.(candidate);
    onClose();
  };
  return (
    <TaskPickFlyout
      open={open} anchorRef={anchorRef} anchorPoint={anchorPoint} align={align} onClose={() => onClose()}
      testId="adopt-worker"
      label={`Adopt a worker for ${orgDisplayTitle(leader)}`}
      title={<>Adopt a worker for &ldquo;{orgDisplayTitle(leader)}&rdquo;</>}
      none="No open task to adopt"
      candidates={candidates}
      rowHint={(t) => `Make "${orgDisplayTitle(t)}" a worker of "${orgDisplayTitle(leader)}"`}
      rowNote={(t) => {
        const currentLeader = resolveParent(tasks ?? [], byId, t.parent_task_id);
        return currentLeader ? `Worker of ${orgDisplayTitle(currentLeader)}` : '';
      }}
      error={error && <span role="alert">{error}</span>} onType={() => setError(null)}
      onPick={pick}
    />
  );
}

/**
 * The picker itself: a filter over the loaded tasks and the rows it leaves. What may be picked, what a
 * row says and what a pick does are the caller's: "Adopt a worker..." above, and a thread card's
 * "+ Task" (org/ThreadTaskChips.tsx), which marks the attached rows (`picked`) and stays open. Mount it
 * only while it is open: it reads the whole task list.
 */
export function TaskPickFlyout({ open, anchorRef, anchorPoint, align, onClose, testId, label, title, none, candidates, rowHint, rowNote, picked, error, onType, onPick }: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  anchorPoint?: { x: number; y: number } | null | undefined;
  align?: AdoptWorkerFlyoutProps['align'] | undefined;
  /** Dismissed, by which act; none: its anchor is gone. */
  onClose: (why?: OverlayCloseReason) => void;
  /** Its test ids: `<testId>-flyout`, `<testId>-row`. */
  testId: string;
  /** Its name to a screen reader. */
  label: string;
  title: ReactNode;
  /** Said when nothing can be picked, with no filter typed. */
  none: string;
  /** Which tasks it lists for the typed filter; one function while nothing it reads changes (useCallback). */
  candidates: (tasks: readonly Task[], query: string) => Task[];
  rowHint: (t: Task) => string;
  /** A word after the row's project. */
  rowNote?: (t: Task) => string;
  /** The rows already picked, each with a check: a press takes one off. None given: no row has one. */
  picked?: ReadonlySet<string>;
  /** What went wrong with a pick, over the rows (it carries its own alert role). */
  error: ReactNode;
  /** He typed in the filter. */
  onType?: () => void;
  onPick: (t: Task) => void;
}) {
  const store = useTasksContextSafe();
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, anchorRef, rootRef, {
    minHeight: 200,
    align,
    anchorPoint,
    onAnchorLost: () => onClose(),
  });
  // One close policy with every popover (useOverlayLayer): Escape closes only this
  // flyout, so a host menu under it stays open; an outside press closes it.
  useOverlayLayer({ passOutsideClick: true, open, refs: [rootRef, anchorRef], onClose });

  const tasks = store?.tasks;
  const found = useMemo(() => (tasks ? candidates(tasks, filter) : []), [tasks, candidates, filter]);

  if (!open || typeof document === 'undefined') return null;

  const shown = found.slice(0, SHOWN_ROWS);
  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, Math.max(shown.length - 1, 0))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const target = shown[Math.min(active, shown.length - 1)];
      if (target) onPick(target);
    }
  };

  return createPortal(
    <div
      ref={rootRef}
      className="adopt-worker-flyout wn-overlay wn-menu"
      role="dialog"
      aria-label={label}
      data-testid={`${testId}-flyout`}
      style={menuPlacementStyle(placement)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="adopt-worker-title wn-title">{title}</div>
      <MicInput fieldClassName="adopt-worker-filter-field mic-field-compact" data-no-draft="search"
        className="adopt-worker-filter is-sm"
        placeholder="Filter tasks…"
        value={filter}
        setText={(text) => { setFilter(text); setActive(0); onType?.(); }}
        onKeyDown={onFilterKey}
        aria-label="Filter tasks"
        autoFocus
      />
      {error && <div className="adopt-worker-error">{error}</div>}
      {!store && <UnavailableState size="row" title="The task list is not loaded here" />}
      {store && shown.length === 0 && (
        <EmptyState size="row" title={filter.trim() ? 'No open task matches “' + filter.trim() + '”' : none} />
      )}
      <ul className="adopt-worker-list" role="listbox" aria-multiselectable={picked ? true : undefined}>
        {shown.map((t, i) => {
          const on = picked?.has(t.id);
          const note = rowNote?.(t);
          return (
            <li key={t.id} role="option" aria-selected={picked ? !!on : i === active}>
              <button
                type="button"
                className={`adopt-worker-row wn-pick-row${picked ? ' has-check' : ''}`}
                data-active={i === active ? 'true' : undefined}
                data-picked={on ? 'true' : undefined}
                data-testid={`${testId}-row`}
                data-peek-row="" data-task-id={t.id}
                title={rowHint(t)}
                onMouseEnter={() => setActive(i)}
                onClick={() => onPick(t)}
              >
                <span className="adopt-worker-row-title wn-title">{orgDisplayTitle(t)}</span>
                <span className="adopt-worker-row-meta wn-meta">
                  {projectDisplayName(t.project)}
                  {note ? ` · ${note}` : ''}
                </span>
                {on && <span className="adopt-worker-row-check" aria-hidden="true">{ICON_CHECK}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {found.length > shown.length && (
        <div className="adopt-worker-more">Showing {shown.length} of {found.length}. Type to narrow.</div>
      )}
    </div>,
    document.body,
  );
}
