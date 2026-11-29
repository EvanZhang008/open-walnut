/**
 * TodoFilterEmpty: what the list says when the filters hide something.
 *  - the empty state when chips are set and nothing matches (spec 5.3); its
 *    button runs the same Clear as the filter row (undoable through the toast);
 *  - the focus-override line on a row the filters would hide (5.12), in the
 *    chips' own words with one Show per reason, or the `Outside filters` pill
 *    on a task created moments ago (5.11);
 *  - the note on a task opened from outside that the tab the user is on does not
 *    draw: the panel never changes the tab by itself, the note's button does.
 */
import { memo, type PointerEvent, type MouseEvent } from 'react';
import type { FilterDim } from './filter-bar-types';
import { hiddenByText, type HiddenReason } from './filter-predicate';
import { EmptyState } from '../common/EmptyState';
import { NoticeClose } from '../common/NoticeClose';
import { useLineClose } from '@/utils/notice-dismiss';

/** Why a row past the filters is drawn: the task is open, or was just created here. */
export type ShownPastFilters = 'opened' | 'created';

export interface TodoFilterEmptyProps {
  onClear(): void;
  /** A task the filters hide is drawn below (5.12): the state is one line that says why. */
  beside?: ShownPastFilters;
}

// No "below" (in a tier tab the row sits above the list's own state) and no "only" (By project
// may draw a shown parent's rows beside it).
const BESIDE_HINT: Record<ShownPastFilters, string> = {
  opened: 'The task you opened stays in view.',
  created: 'The task you just created stays in view.',
};

export const TodoFilterEmpty = memo(function TodoFilterEmpty({ onClear, beside }: TodoFilterEmptyProps) {
  // A whole empty list above a row reads as a contradiction (2026-11-29, the user: "No tasks
  // match" over a "Needs you (1)" row). Beside a row it is one quiet line, the row's own words.
  return (
    <EmptyState
      testId="todo-filter-empty"
      size={beside ? 'row' : 'section'}
      data={{ beside }}
      title="No tasks match these filters"
      hint={beside ? BESIDE_HINT[beside] : 'Clear them to see every task in this tab.'}
      action={{ label: 'Clear filters', onClick: onClear }}
    />
  );
});

/** "No tasks in this view", or, beside a row past the filters, why that one row is there. */
export const TodoListEmpty = memo(function TodoListEmpty({ beside }: { beside?: ShownPastFilters }) {
  return beside
    ? <EmptyState size="row" testId="todo-list-empty" data={{ beside }} title="No tasks in this view" hint={BESIDE_HINT[beside]} />
    : <EmptyState testId="todo-list-empty" title="No tasks in this view" />;
});

/** A task this new was just created here: its override reads `Outside filters` (5.11). */
export const JUST_CREATED_MS = 2 * 60_000;

export function isJustCreated(createdAt: string | undefined, now = Date.now()): boolean {
  const at = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(at) && now - at >= -5_000 && now - at < JUST_CREATED_MS;
}

export interface FilterOverrideReasonsProps {
  reasons: readonly HiddenReason[];
  created: boolean;
  onShow(dim: FilterDim): void;
}

const stop = (e: PointerEvent | MouseEvent) => e.stopPropagation();

/** The line and the pill go with their × at once (the row stays where it is); a new override, or
 *  other words, shows again. */
export const FilterOverrideReasons = memo(function FilterOverrideReasons({ reasons, created, onShow }: FilterOverrideReasonsProps) {
  const title = hiddenByText(reasons);
  const line = useLineClose(`${created ? 'created' : 'hidden'}|${title}`);
  if (!line.shown) return null;
  // A press on it never reaches the row (its open or its drag), as the Show links.
  const close = (testId: string) => (
    <span onPointerDown={stop}><NoticeClose onClose={line.close} label="Hide this line: the task stays in the list" testId={testId} className="task-filter-override-close" /></span>
  );
  if (created) {
    return (
      <div className="task-filter-override-row">
        <span className="badge task-filter-outside-pill" data-testid="filter-outside-pill" title={title}>Outside filters</span>
        {close('filter-outside-close')}
      </div>
    );
  }
  return (
    <div className="task-filter-override-row" data-testid="filter-override-reasons" title={title}>
      {/* Quiet words, as the row's other metadata: one reason and its Show link each. */}
      {reasons.map((r, i) => (
        <span key={r.dim} className="task-filter-override-reason" data-reason-dim={r.dim}>
          {i > 0 && <span aria-hidden="true">, </span>}
          <span>{r.text}</span>
          <button
            type="button"
            className="btn btn-link btn-sm task-filter-override-show"
            aria-label={r.ariaLabel}
            onPointerDown={stop}
            onClick={(e) => { stop(e); onShow(r.dim); }}
          >
            Show
          </button>
        </span>
      ))}
      {close('filter-override-close')}
    </div>
  );
});

export interface OffViewNoteProps {
  title: string;
  /** The tab the user is on, and the one that draws the task. */
  here: string;
  there: string;
  onShow(): void;
  onDismiss(): void;
}

/** A task opened from outside (a chat reference, Locate, a new task) that this tab does not draw. */
export const OffViewNote = memo(function OffViewNote({ title, here, there, onShow, onDismiss }: OffViewNoteProps) {
  return (
    <div className="todo-offview-note" data-testid="todo-offview-note" role="status" title={`${title} is not in ${here}.`}>
      {/* Only the title shortens; "is not in <tab>." always shows. A narrow panel puts the
          buttons on a line of their own rather than cut the sentence. */}
      <span className="todo-offview-text">
        <span className="todo-offview-title wn-title">{title}</span>
        <span className="todo-offview-where">{` is not in ${here}.`}</span>
      </span>
      <span className="todo-offview-actions">
        <button type="button" className="btn btn-sm todo-offview-show" data-testid="todo-offview-show" onPointerDown={stop} onClick={(e) => { stop(e); onShow(); }}>
          Show in {there}
        </button>
        <span className="todo-offview-dismiss" onPointerDown={stop}><NoticeClose onClose={onDismiss} testId="todo-offview-dismiss" /></span>
      </span>
    </div>
  );
});
