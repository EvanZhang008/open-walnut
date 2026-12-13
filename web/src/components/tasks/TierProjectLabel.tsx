/**
 * TierProjectLabelRow — the slim project label above each project run inside a
 * pinned tier ("By project" view). It is the tier's counterpart to the main
 * list's project header, and since 2026-09 it behaves like one: a click anywhere
 * on the row folds/unfolds that project's run, and a right-click opens the shared
 * project menu (ProjectContextMenu).
 *
 * Its OWN component rather than inline JSX in TodoPanel's tier loop for the same
 * reason FolderHeaderRow is: the right-click menu needs hooks, and the menu node
 * has to be a SIBLING of this row — one hook instance per rendered label is the
 * only shape that gives both without duplicating the menu node.
 *
 * Three constraints this row lives under, all of them load-bearing:
 *
 *  · The row is an HTML5 drag handle for project REORDERING (`dragProps`, owned
 *    by the caller — the drop splices `ordering.projects`). Chromium does not
 *    fire a click after a completed native drag, which is what lets the same row
 *    be both a fold target and a drag handle without a "did we just drag" flag.
 *  · `inert` = a dnd-kit CARD drag is live. The label stays visible (hiding the
 *    labels mid-drag collapsed the tier into a flat list, 2026-08-13) but every
 *    gesture is refused, fold included: folding a run out from under a pointer
 *    that is dragging a card into it is how indices shift.
 *  · The "+" lives in `.tier-project-label-actions`, which stops click and
 *    pointerdown itself — that IS the mechanism that keeps pressing "+" from
 *    folding the project. A press that began on any control and ended on the row
 *    is also kept from folding it (`useControlPress`).
 */
import { type CSSProperties, type HTMLAttributes, type PointerEvent as ReactPointerEvent, useRef } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import * as ICONS from '../common/Icons';
import { useProjectContextMenu } from './ProjectContextMenu';
import { projectDisplayName } from '../../utils/project-display';
import { DisclosureButton } from '@/components/controls';

/**
 * A control on the label (the chevron, the "···") turns the label's native drag off while the
 * pointer is on it: Chromium's drag detection on the draggable ANCESTOR eats the click once a press
 * slips past its threshold (measured; React's `draggable={false}` on the child does not stop it,
 * toggling the DOM property does). The drag stays off until a press that began on the control ends,
 * wherever the pointer is by then: turned back on as the pointer left, a press that slipped off the
 * 13px chevron onto the row became a project drag, the browser sent no click, and nothing folded
 * (2026-12-01, tab-press-reflow.spec.ts in CI, where earlier specs had left a tier holding two
 * projects). Toggled on the DOM node directly: no re-render mid-press, and a later render
 * re-applies React's value harmlessly.
 */
export function rowDragOffOnControl(inert: boolean): Pick<HTMLAttributes<HTMLElement>, 'onPointerEnter' | 'onPointerLeave'> {
  return {
    onPointerEnter: (e) => { const row = e.currentTarget.parentElement; if (row) row.draggable = false; },
    onPointerLeave: (e) => {
      const row = e.currentTarget.parentElement;
      if (!row) return;
      // `!inert`: the row is a drag handle only while no card drag is live; a bare `true` would
      // re-arm it mid-drag.
      if ((e.buttons & 1) === 0) { row.draggable = !inert; return; }
      const end = () => {
        document.removeEventListener('pointerup', end, true);
        document.removeEventListener('pointercancel', end, true);
        window.removeEventListener('blur', end);
        row.draggable = !inert;
      };
      document.addEventListener('pointerup', end, true);
      document.addEventListener('pointercancel', end, true);
      window.addEventListener('blur', end);
    },
  };
}

/** What counts as a control on the label: a press that began on one is the control's, never the row's. */
const LABEL_CONTROL = 'button, a, input, select, textarea, [role="button"]';

/**
 * A press that began on a control of the label never acts as a click on the label row. The browser
 * sends the click for a press that went down on a small control (the chevron, the "···") and came up
 * beside it to the nearest element holding both, the row, which folds the project (2026-12-01).
 * The row learns of the press in the capture phase (a control may stop its own pointerdown), and
 * `controlPressed()` answers true through the click that follows the release, then clears.
 * One check for every control on the label, so a new one cannot bring the bug back.
 */
export function useControlPress(): {
  onPointerDownCapture: (e: ReactPointerEvent<HTMLElement>) => void;
  controlPressed: () => boolean;
} {
  const pressed = useRef(false);
  const onPointerDownCapture = (e: ReactPointerEvent<HTMLElement>) => {
    const target = e.target instanceof Element ? e.target.closest(LABEL_CONTROL) : null;
    pressed.current = !!target && target !== e.currentTarget && e.currentTarget.contains(target);
    if (!pressed.current) return;
    // The click comes right after the release, in the same task: clear once it has passed. A
    // cancel, a blur or the next press clears it too, so no later click is ever taken.
    const end = () => {
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', end, true);
      window.removeEventListener('blur', end);
      window.setTimeout(() => { pressed.current = false; }, 0);
    };
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
    window.addEventListener('blur', end);
  };
  return { onPointerDownCapture, controlPressed: () => pressed.current };
}

export interface TierProjectLabelRowProps {
  /** '' = Inbox (a legal drag participant and a legal fold target; it just has
   *  no registry row, so the menu's rename/delete/detail rows drop out). */
  project: string;
  /** Its id in the tier's sortable items (tierLabelId). The row is displaced with
   *  the cards during a card drag and measured as a drop target, but it is never a
   *  dnd-kit drag source: project reordering stays the native drag below. */
  sortableId: string;
  /** Cards this project has in THIS tier. Tier-local on purpose, same rule as the
   *  folder chip's badge: a number counting rows the tier can't show at all would
   *  jump around for no visible reason. Rows hidden by a COLLAPSED folder still
   *  count, and a folded run keeps its full number, which is the point: the count
   *  is what tells you how much is behind the fold. */
  count: number;
  collapsed: boolean;
  /** A pinned card drag is live — read-only separator until the drop lands. */
  inert: boolean;
  /** Which edge to draw the project-reorder insertion line on (null = not a
   *  drop target right now). */
  dropIndicator: 'above' | 'below' | null;
  /** `draggable` + the five HTML5 drag handlers, built by the caller so the
   *  reorder logic stays in one place with `ordering.projects`. */
  dragProps: HTMLAttributes<HTMLDivElement> & { draggable: boolean };
  onToggleCollapse: (project: string) => void;
  /** Open this project's inline "add task" row in this tier. */
  onAddTask: (project: string) => void;
  /** Absent while the tier is sorted: lines divide a hand order. */
  onAddSeparator?: (project: string) => void;
  onAddFolder?: (project: string) => void;
  /** Named projects only (a launch seeds the project's default folder). */
  onAddSession?: (project: string) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (project: string) => void;
  onViewDetails?: (project: string) => void;
  onMoveUp?: (project: string) => void;
  onMoveDown?: (project: string) => void;
}

export function TierProjectLabelRow({
  project, sortableId, count, collapsed, inert, dropIndicator, dragProps,
  onToggleCollapse, onAddTask, onAddSeparator, onAddFolder, onAddSession,
  isFavorite, onToggleFavorite, onViewDetails, onMoveUp, onMoveDown,
}: TierProjectLabelRowProps) {
  // Only the node, the transform and the transition: no attributes or listeners, so
  // dnd-kit never starts a drag here and the native project drag keeps the row.
  const { setNodeRef, transform, transition } = useSortable({
    id: sortableId,
    data: { type: 'tier-project-label', project },
    disabled: { draggable: true, droppable: false },
  });
  const sortStyle: CSSProperties | undefined = transform
    ? { transform: CSS.Transform.toString(transform), transition }
    : transition ? { transition } : undefined;
  const projectMenu = useProjectContextMenu({
    onToggleCollapse,
    onNewTask: onAddTask,
    onNewFolder: onAddFolder,
    onNewSession: onAddSession,
    // Same verb the row's "+" carries: a right-click and the "+" must not offer
    // different actions on one row.
    onNewSeparator: onAddSeparator,
    onToggleFavorite,
    onViewDetails, onMoveUp, onMoveDown,
  });
  const controlPress = useControlPress();
  const className = [
    'tier-project-label',
    inert ? 'tier-project-label-inert' : 'tier-project-label-draggable tier-project-label-clickable',
    dropIndicator ? `tier-project-label-dropover dropover-${dropIndicator}` : '',
  ].filter(Boolean).join(' ');
  return (
    <>
      <div
        ref={setNodeRef}
        style={sortStyle}
        // The REAL project name, which the visible text isn't: Inbox renders as
        // "Inbox" but is stored as ''. Anything matching projects (a separator's
        // boundary, a test) needs the stored value.
        data-project={project}
        className={className}
        {...dragProps}
        onPointerDownCapture={controlPress.onPointerDownCapture}
        title={inert
          ? 'Project'
          : `Project: click to ${collapsed ? 'expand' : 'collapse'}, drag to reorder projects`}
        onClick={() => { if (!inert && !controlPress.controlPressed()) onToggleCollapse(project); }}
        onContextMenu={(e) => projectMenu.open(e, { project, collapsed, favorite: isFavorite })}
      >
        <DisclosureButton
          className="collapse-chevron"
          expanded={!collapsed}
          onClick={(e) => { e.stopPropagation(); if (!inert) onToggleCollapse(project); }}
          // A slip off this 13px glyph onto the row must not start the row's drag.
          {...rowDragOffOnControl(inert)}
          title={collapsed ? 'Expand project' : 'Collapse project'}
          aria-label={collapsed ? 'Expand project' : 'Collapse project'}
        />
        {/* SOLID icon + kind-tag = project; folders inside render with the
            hollow icon + indent, so the two levels never read the same. */}
        <span className="tier-project-label-icon">{ICONS.ICON_FOLDER_SOLID}</span>
        <span className="tier-project-label-name wn-title">{projectDisplayName(project)}</span>
        <span className="badge project-kind-tag">project</span>
        {/* Same rule as the folder chip's badge: draw it only when there is
            something to count. */}
        {count > 0 && <span className="tier-project-label-count" aria-hidden="true">{count}</span>}
        {/* Project "+" (GAP-2) — the same control the All-view project header
            carries, so a by-project tier reads and behaves the same way: new
            task / new task with session / new folder / add separator.
            The label is an HTML5 drag handle, so a dragstart originating on the
            button is swallowed here — otherwise pressing "+" and twitching would
            arm a project reorder. */}
        <span
          className="tier-project-label-actions"
          draggable={false}
          onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
          // The row folds on click: the actions area must never reach it (the
          // buttons stop their own clicks, this covers the padding around them).
          onClick={(e) => e.stopPropagation()}
          // The same for the "···" (a 16x12 target on a trackpad slips often).
          {...rowDragOffOnControl(inert)}
        >
          <button type="button" className="btn btn-icon btn-sm navigation-more" aria-label={`${projectDisplayName(project)} menu`} aria-haspopup="menu" aria-expanded={projectMenu.isOpen}
            onPointerDown={event => event.stopPropagation()}
            onClick={event => projectMenu.open(event, { project, collapsed, favorite: isFavorite })}>{ICONS.ICON_MORE}</button>
        </span>
      </div>
      {/* Sibling, not child — see the note in ProjectContextMenu.tsx. */}
      {projectMenu.node}
    </>
  );
}
