/**
 * DraftTaskMenuPopover: the ONE settings menu of a draft column's launch bar,
 * opened from the bar's More button or from any decision chip above it
 * (DraftDecisionRow owns the anchor, the open mode and the focus rules). It
 * edits the task the launch will create (project, pin tier, priority) before
 * anything exists server-side. The project comes first: it follows the folder,
 * and this is where the user overrides it (2026-09-24).
 *
 * Dates and "start unread" are not launch questions (user, 2026-09-25: nothing
 * to put there at launch). Their rows show only while a value is SET, for
 * instance a date Walnut read from the text, so its chip still leads somewhere
 * the value can be changed or cleared; once cleared the row goes away. Any set
 * date brings the Start and Due rows, and a start its End row.
 *
 * History: until 2026-09-24 this was a "⋮" in the draft HEADER. Walnut's own
 * decisions (the background parse) then became visible chips next to the folder
 * and project pills, and a menu in another corner of the column read as a
 * second, unrelated place; so the menu now opens from the chip being questioned.
 *
 * Same rows as the board's task kebab (TaskActionMenuItems, one definition),
 * with the draft's opt-in props: icon + label priority buttons (the chip's own
 * words), a lit priority that ACCEPTS on click, "Use Walnut's pick" rows, and
 * the chip's date format. The lit tier unpins on a second click, as on the board.
 * Every edit is one per-field patch (DraftTaskFieldPatch): the owner marks that
 * field the user's and never touches `metaTouched`.
 *
 * Menus rules (web/src/AGENTS.md): portalled to <body>, placed by
 * useMenuPlacement (upward, like the folder picker and project flyout beside it),
 * root pointerdown stopped so the strip's column drag never starts, no native
 * select. The inline calendars grow the menu: the clicked date row stays where
 * it was and the menu grows down from its top, capped to the viewport (C25b).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { TaskPriority } from '@open-walnut/core';
import { KebabDateRow, ProjectPickerFlyout, TaskActionMenuItems } from '@/components/tasks/TaskKebabMenu';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { projectDisplayName } from '@/utils/project-display';
import type { QuickStartTaskMeta } from './SessionPathSelector';
import type { DraftTaskField, DraftTaskFieldPatch } from './draft-column';
import { formatDraftDate } from './draft-decisions';
import { ICON_DOT, ICON_FOLDER_SOLID } from '@/components/common/Icons';
import { DisclosureChevron } from '@/components/controls';

/** Why the menu closed: DraftDecisionRow picks where focus goes from it. */
export type DraftMenuCloseReason =
  | 'select' | 'escape' | 'outside' | 'toggle' | 'scroll' | 'typing' | 'anchor-lost';

interface Props {
  open: boolean;
  /** The chip or More button the menu hangs from. Changing it re-anchors the
   *  open menu in place (no close, no remount). */
  anchorEl: HTMLElement | null;
  /** Owned by DraftDecisionRow: its outside-click closer tests against it. */
  menuRef: RefObject<HTMLDivElement | null>;
  meta: QuickStartTaskMeta;
  priorityVisible: boolean | 'unknown';
  /** Fields offering "Use Walnut's pick", with the label to show. */
  walnutPicks?: Partial<Record<DraftTaskField, string>>;
  onChange: (patch: DraftTaskFieldPatch) => void;
  onReturnToWalnut?: (field: DraftTaskField) => void;
  onClose: (reason: DraftMenuCloseReason) => void;
  /** The anchor stopped being placeable (useMenuPlacement onAnchorLost). */
  onAnchorLost: () => void;
  /** Bumped on every keyboard open: focus moves into the tier row (or the
   *  Project trigger when `focusTarget` says so). */
  focusNonce: number;
  /** Where a keyboard open puts focus: the Project chip opens on its own row. */
  focusTarget?: 'tier' | 'project';
  /** The Project section at the top (absent: Ask Walnut, whose project is a
   *  server fact). */
  project?: DraftMenuProject;
  /** The "Isolated workspace" row, right under the Project section (absent:
   *  Ask Walnut and forks, which run where they must). */
  workspace?: ReactNode;
  /** The v6 draft's "Task source" row (SyncChoiceMenuRow), after the workspace row. */
  taskSource?: ReactNode;
}

/** The task's project, as the menu's first section shows it. */
export interface DraftMenuProject {
  /** '' = Inbox. */
  value: string;
  /** Start will create it. */
  isNew: boolean;
  /** One line on where the value came from (draftProjectProvenance). */
  why: string;
  onPick: (project: string) => void;
}

export function DraftTaskMenuPopover({
  open, anchorEl, menuRef, meta, priorityVisible, walnutPicks,
  onChange, onReturnToWalnut, onClose, onAnchorLost, focusNonce, focusTarget = 'tier', project, workspace, taskSource,
}: Props) {
  // A fresh ref OBJECT per anchor: useMenuPlacement re-places (and re-decides
  // the side) when its ref identity changes, so a re-anchor moves the open menu.
  const anchorRef = useMemo(() => ({ current: anchorEl }), [anchorEl]);
  // Left edge on the anchor, clamped (not flipped) at the viewport's right edge,
  // like the engine settings popover from the same composer: the menu stays over
  // THIS column instead of spilling left across the task list.
  const pos = useMenuPlacement(open && !!anchorEl, anchorRef, menuRef, {
    onAnchorLost, preferSide: 'up', align: 'start', edgeOverflow: 'clamp',
  });
  const placed = pos !== null;

  // Placed upward, the menu's bottom edge sits on its anchor, so an inline
  // calendar growing the menu would push the clicked Start / Due row up by the
  // calendar's height. Once a date row is clicked the menu keeps the TOP it had
  // then and grows down over the anchor, capped to the viewport and scrolling
  // inside: the row stays put and its calendar opens right under it (C25b).
  const [frozenTop, setFrozenTop] = useState<number | null>(null);
  useEffect(() => { setFrozenTop(null); }, [open, anchorEl]);
  const onClickCapture = (e: ReactMouseEvent) => {
    const toggle = (e.target as Element).closest?.('.task-kebab-date-toggle');
    const menu = menuRef.current;
    if (!toggle || !menu || frozenTop !== null) return;
    setFrozenTop(menu.getBoundingClientRect().top);
  };
  // Reveal the opened calendar, but never by more than the row's own height:
  // the row the user just clicked must not run away from the pointer.
  useLayoutEffect(() => {
    if (frozenTop === null) return;
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const menu = menuRef.current;
        const block = menu?.querySelector<HTMLElement>('.task-kebab-date.open');
        const row = block?.querySelector<HTMLElement>('.task-kebab-date-toggle');
        if (!menu || !block || !row) return;
        const over = block.getBoundingClientRect().bottom - menu.getBoundingClientRect().bottom;
        if (over > 0) menu.scrollTop += Math.min(over, row.offsetHeight - 2);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [frozenTop, menuRef]);
  const style = menuPlacementStyle(pos);
  if (pos && frozenTop !== null) {
    style.top = frozenTop;
    style.maxHeight = Math.max(window.innerHeight - frozenTop - 8, 48);
  }

  // Keyboard open: focus the lit tier, else the first tier (C40). Waits for the
  // first measured placement so focus never lands on the off-screen shell.
  useEffect(() => {
    if (!open || !placed || !focusNonce) return;
    const menu = menuRef.current;
    const target = (focusTarget === 'project' ? menu?.querySelector<HTMLElement>('.draft-task-menu-project .task-kebab-project-current') : null)
      ?? menu?.querySelector<HTMLElement>('.task-kebab-tier-btn[aria-pressed="true"]')
      ?? menu?.querySelector<HTMLElement>('.task-kebab-tier-btn');
    target?.focus({ preventScroll: true });
  }, [open, placed, focusNonce, menuRef, focusTarget]);

  const walnutPick = useMemo(() => {
    if (!walnutPicks || !onReturnToWalnut) return undefined;
    const out: Partial<Record<DraftTaskField, { label: string; onPick: () => void }>> = {};
    for (const [field, label] of Object.entries(walnutPicks) as [DraftTaskField, string][]) {
      out[field] = { label, onPick: () => onReturnToWalnut(field) };
    }
    return out;
  }, [walnutPicks, onReturnToWalnut]);

  if (!open || !anchorEl) return null;
  const hasTier = !!meta.pinTier;
  // Dates are not launch questions: no row until one is set (Walnut read one
  // from the text). Once one is, the whole Start / End / Due set is here, as it
  // was in the folder picker's footer before the picker became folder + host
  // only (2026-10-29): add a due to a start, or move the end Walnut read.
  const hasDates = !!(meta.startDate || meta.endDate || meta.dueDate);
  return createPortal(
    <div
      ref={menuRef}
      className="task-kebab-menu draft-task-menu wn-overlay wn-menu"
      data-testid="draft-task-menu"
      role="dialog"
      aria-label="Task settings"
      style={style}
      onClickCapture={onClickCapture}
      // The strip's columns are reorderable; a pointerdown inside this portal
      // still bubbles through React's tree to the column, so kill it here.
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="task-kebab-item task-kebab-info draft-task-menu-title" aria-hidden="true">
        <span>The task this launch creates</span>
      </div>
      {project && <ProjectSection project={project} onDone={() => onClose('select')} />}
      {workspace}
      {taskSource}
      <TaskActionMenuItems
        task={{
          priority: (meta.priority ?? 'none') as TaskPriority,
          start_date: meta.startDate,
          due_date: meta.dueDate,
        }}
        isPinned={hasTier}
        pinnedTier={meta.pinTier ?? null}
        isDone={false}
        // One synchronous patch per pick: the tier rides the create, never the
        // row kebab's pin + delayed tier.
        onPinWithTier={(tier) => onChange({ pinTier: tier })}
        onUnpinTask={() => onChange({ pinTier: undefined })}
        onSetTier={(tier) => onChange({ pinTier: tier })}
        onSetPriority={priorityVisible === true
          ? (p) => onChange({ priority: p as QuickStartTaskMeta['priority'] })
          : undefined}
        onSetStartDate={hasDates ? (date) => onChange({ startDate: date ?? undefined }) : undefined}
        onSetDate={hasDates ? (date) => onChange({ dueDate: date ?? undefined }) : undefined}
        afterAction={() => onClose('select')}
        formatDate={(iso) => formatDraftDate(iso)}
        showPriorityLabels
        litClickAccepts
        walnutPick={walnutPick}
      />
      {meta.startDate && (
        <KebabDateRow
          label="End"
          testId="draft-task-menu-end"
          date={meta.endDate}
          display={meta.endDate ? formatDraftDate(meta.endDate) : ''}
          onChange={(date) => { onChange({ endDate: date ?? undefined }); onClose('select'); }}
        />
      )}
      {meta.unread && (
        <>
          <div className="task-kebab-divider" />
          <button
            type="button"
            className="task-kebab-item wn-pick-row draft-task-menu-unread"
            aria-pressed
            title="This task starts marked unread. Click to start it read."
            // The row goes away with the value, so the menu goes too.
            onClick={(e) => { e.stopPropagation(); onChange({ unread: false }); onClose('select'); }}
          >
            <span className="task-kebab-icon" aria-hidden="true">{ICON_DOT}</span>
            <span>Start unread</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

/**
 * "Project  [Walnut ▾]" and why. The value follows the folder, so this is where
 * the user overrides it; the list is the board kebab's (registry + Inbox).
 */
function ProjectSection({ project, onDone }: { project: DraftMenuProject; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  // The flyout is the top layer: one Escape closes it alone (the draft menu's own
  // Escape never sees that key) and focus goes back to the Project button. Focus is
  // not trapped: the flyout is a portal of TaskKebabMenu this file holds no ref to.
  useOverlayLayer({
    passOutsideClick: true,
    open,
    onClose: (reason) => {
      setOpen(false);
      if (reason === 'escape') btnRef.current?.focus({ preventScroll: true });
    },
    refs: [btnRef],
    exemptSelectors: ['.task-kebab-project-flyout'],
    trapFocus: false,
  });
  return (
    <>
      <div className="task-kebab-project draft-task-menu-project" data-testid="draft-menu-project">
        <span className="task-kebab-icon" aria-hidden="true">{ICON_FOLDER_SOLID}</span>
        <span className="task-kebab-project-label">Project</span>
        <button
          ref={btnRef}
          type="button"
          className="task-kebab-project-current" data-active={open ? 'true' : undefined}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        >
          <span className="task-kebab-project-current-name">{projectDisplayName(project.value)}</span>
          {project.isNew && <span className="badge qtc-confirm-new">new</span>}
          <DisclosureChevron open={open} className="task-kebab-project-caret" />
        </button>
        {project.why && <div className="draft-task-menu-project-why">{project.why}</div>}
      </div>
      <ProjectPickerFlyout
        open={open}
        anchorRef={btnRef}
        current={project.value}
        onPick={(name) => {
          // Re-picking the current value only closes, it writes nothing.
          if (name !== project.value) project.onPick(name);
          onDone();
        }}
        onClose={() => setOpen(false)}
      />
      <div className="task-kebab-divider" />
    </>
  );
}
