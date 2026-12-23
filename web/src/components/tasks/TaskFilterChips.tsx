/**
 * TaskFilterChips: the strip of applied filters under the /tasks toolbar, for the
 * shared task query model.
 *
 * Each condition is the home filter row's chip (`StaticFilterChip`: `Status: To Do`,
 * a divider, the cross that removes it), so an applied filter looks the same on
 * both surfaces (tests/web/filter-chip-one-look.test.ts). The words are not a key
 * here: /tasks changes a value in its View panel. Clear resets them all.
 *
 * One chip = ONE removable condition. A multi-value dimension gets one chip per
 * value, so a user can drop a single project without losing the rest of the OR
 * group. A tag is a chip like the rest (`Tag: urgent`), as on the home row. A
 * yes or no condition and a time window read alone, in the home row's words
 * (`Not blocked`, `Updated in 24h`).
 */

import type { TaskPhase, TaskPriority } from '@open-walnut/core';
import type { TaskCompletion } from '@open-walnut/task-query';
import { useEffect, useRef } from 'react';
import { StaticFilterChip } from './FilterOverflowMenu';
import { projectDisplayName } from '../../utils/project-display';
import { sourceDisplayName } from './task-move-project';
import '@/styles/view-menu-choices.css';
import {
  COMPLETION_OPTIONS,
  DEFAULT_TASK_QUERY_FILTER_STATE,
  PHASE_FILTER_OPTIONS,
  QUERY_PRIORITY_OPTIONS,
  timeWindowLabel,
  toggleQueryValue,
  type SourceName,
  type TaskQueryFilterState,
} from './ViewDropdown';

interface TaskFilterChip {
  key: string;
  /** Dimension label, e.g. "Status". */
  label: string;
  /** Display value, e.g. "To Do". */
  value: string;
  /** The value reads alone (a time window, a yes or no condition), as on the home filter row. */
  valueOnly?: boolean;
  onRemove: () => void;
}

interface Props {
  query: TaskQueryFilterState;
  onQueryChange: (next: TaskQueryFilterState) => void;
  /** Called after a Clear all, so a surface can also reset its own view state. */
  onClearAll?: () => void;
  /** How a source is named (the surface knows the installed plugins); the built-in names when left out. */
  sourceName?: SourceName;
}

function labelOf<T extends string>(options: { value: T; label: string }[], value: T): string {
  return options.find((o) => o.value === value)?.label ?? value;
}

/** Build the chip list for a query state (one chip per removable condition). */
export function buildTaskFilterChips(
  query: TaskQueryFilterState,
  onQueryChange: (next: TaskQueryFilterState) => void,
  sourceName: SourceName = (id) => sourceDisplayName(id),
): TaskFilterChip[] {
  const chips: TaskFilterChip[] = [];
  const patch = (p: Partial<TaskQueryFilterState>) => onQueryChange({ ...query, ...p });

  for (const value of query.completion) {
    chips.push({
      key: `completion:${value}`,
      label: 'Status',
      value: labelOf<TaskCompletion>(COMPLETION_OPTIONS, value),
      onRemove: () => patch({ completion: toggleQueryValue(query.completion, value) }),
    });
  }
  for (const value of query.phases) {
    chips.push({
      key: `phase:${value}`,
      // The /tasks panel merged Completion and Phase into one Status section.
      label: 'Status',
      value: labelOf<TaskPhase>(PHASE_FILTER_OPTIONS, value),
      onRemove: () => patch({ phases: toggleQueryValue(query.phases, value) }),
    });
  }
  for (const value of query.projects) {
    chips.push({
      key: `project:${value}`,
      label: 'Project',
      // '' is a real, selectable value (the Inbox bucket), not an empty chip.
      value: projectDisplayName(value),
      onRemove: () => patch({ projects: toggleQueryValue(query.projects, value) }),
    });
  }
  for (const value of query.priorities) {
    chips.push({
      key: `priority:${value}`,
      label: 'Priority',
      value: labelOf<TaskPriority>(QUERY_PRIORITY_OPTIONS, value),
      onRemove: () => patch({ priorities: toggleQueryValue(query.priorities, value) }),
    });
  }
  for (const value of query.sources) {
    chips.push({
      key: `source:${value}`,
      label: 'Source',
      value: sourceName(value),
      onRemove: () => patch({ sources: toggleQueryValue(query.sources, value) }),
    });
  }
  for (const value of query.sprints) {
    chips.push({
      key: `sprint:${value}`,
      label: 'Sprint',
      value,
      onRemove: () => patch({ sprints: toggleQueryValue(query.sprints, value) }),
    });
  }
  for (const value of query.tagsAny) {
    chips.push({
      key: `tag:${value}`,
      label: 'Tag',
      value,
      onRemove: () => patch({ tagsAny: toggleQueryValue(query.tagsAny, value) }),
    });
  }

  for (const [field, label] of [['pinned', 'Pinned'], ['blocked', 'Blocked']] as const) {
    const value = query[field];
    if (value === undefined) continue;
    chips.push({
      key: field,
      label,
      // false is an ACTIVE condition ("not pinned"), not an absent one. The home row's words.
      value: value ? label : `Not ${label.toLowerCase()}`,
      valueOnly: true,
      onRemove: () => patch({ [field]: undefined } as Partial<TaskQueryFilterState>),
    });
  }

  const time = timeWindowLabel(query);
  if (time) {
    chips.push({
      key: 'time',
      label: 'Time',
      value: time,
      valueOnly: true,
      onRemove: () => patch({ timePreset: null }),
    });
  }

  return chips;
}

export function TaskFilterChips({ query, onQueryChange, onClearAll, sourceName }: Props) {
  const chips = buildTaskFilterChips(query, onQueryChange, sourceName);
  const listRef = useRef<HTMLDivElement>(null);
  // A chip removed by a key: focus goes to the cross that took its place (the next chip's, or
  // the last one's), so a second Delete removes the next condition. The home row does the same.
  const focusAt = useRef<number | null>(null);
  useEffect(() => {
    const at = focusAt.current;
    if (at === null) return;
    focusAt.current = null;
    const crosses = listRef.current?.querySelectorAll<HTMLElement>('.fb-chip-x');
    if (crosses?.length) crosses[Math.min(at, crosses.length - 1)].focus({ preventScroll: true });
  });
  if (chips.length === 0) return null;

  const clearAll = () => {
    // Keep the chosen sort: it is the view's ordering, not one of the conditions
    // the user just cleared (matching toTaskQuery, where sort is never a filter).
    onQueryChange({ ...DEFAULT_TASK_QUERY_FILTER_STATE, sort: query.sort });
    onClearAll?.();
  };

  return (
    <div className="task-filter-chips">
      <div className="task-filter-chips-list" ref={listRef}>
        {chips.map((c, i) => (
          <StaticFilterChip
            key={c.key}
            chipKey={c.key}
            label={c.label}
            value={c.value}
            valueOnly={c.valueOnly}
            onRemove={(how) => {
              if (how === 'keyboard') focusAt.current = i;
              c.onRemove();
            }}
          />
        ))}
      </div>
      {/* The tail stands beside the chips, as on the home row, so Clear never wraps alone.
          Offered from the FIRST chip: with one condition set, Clear is the only control that
          also resets the surface's own view state (onClearAll), so hiding it until a second
          chip appears made the single-condition case need two different gestures for the
          same intent. The home row's word and name. */}
      <span className="task-filter-chips-tail">
        <button type="button" className="btn btn-link btn-sm" aria-label="Clear all filters" onClick={clearAll}>Clear</button>
      </span>
    </div>
  );
}
