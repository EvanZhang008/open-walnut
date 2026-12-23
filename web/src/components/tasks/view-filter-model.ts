/**
 * view-filter-model: pure state model behind the [▾ View] filter panel.
 *
 * Everything here is React-free so the sentence builder and the cross-dimension
 * search index can be unit-tested without a DOM. `ViewDropdown.tsx` re-exports
 * the whole module, so existing importers (`TodoPanel`, `DashboardPage`,
 * `TaskFilterChips`) keep their import paths.
 */

// Relative import, NOT '@/utils/session-status': this module is imported by a
// unit test, and an aliased runtime import ties every consumer to configs that
// declare the alias; when one didn't (base vitest, before it gained the block),
// the test died at collection with zero assertions, invisible to the baseline gate.
import { PHASE_LABELS } from '../../utils/session-status';
import { projectDisplayName } from '../../utils/project-display';
import { sourceDisplayName } from './task-move-project';
import type { TaskPhase, TaskPriority } from '@open-walnut/core';
import { COMPLETION_TO_PHASES, QUERY_TASK_PHASES } from '@open-walnut/task-query';
import type {
  TaskCompletion,
  TaskQuery,
  TaskQuerySort,
  TaskQueryTime,
  TimeBasis,
} from '@open-walnut/task-query';

/**
 * A task source's name as the person reads it ("Microsoft To-Do", never "ms-todo"). A surface
 * passes one that knows the installed plugins (`sourceDisplayName(id, useIntegrations())`);
 * with none passed the built-in names answer. A source is never shown by its id: every builder
 * below that words a source takes one (tests/web/task-source-name.test.ts).
 */
export type SourceName = (id: string) => string;
const builtInSourceName: SourceName = (id) => sourceDisplayName(id);

// ── Canonical query filter state (shared by TodoPanel and DashboardPage) ──

/** Tri-state boolean control: `undefined` = "any", i.e. condition not applied. */
export type TriState = boolean | undefined;

/** Relative time window: a preset key, or a custom positive N + unit. */
export type TimePresetKey = '1h' | '6h' | '24h' | '7d' | '30d' | 'custom';

export interface TaskQueryFilterState {
  /** OR-ed within the field. Empty = no completion condition. */
  completion: TaskCompletion[];
  /** Exact phases, OR-ed. AND-ed with `completion` when both are set. */
  phases: TaskPhase[];
  /** Project names, matched case-insensitively. `''` is a valid entry = Inbox. */
  projects: string[];
  priorities: TaskPriority[];
  sources: string[];
  sprints: string[];
  tagsAny: string[];
  pinned: TriState;
  blocked: TriState;
  timeBasis: TimeBasis;
  /** `null` = no time window at all. */
  timePreset: TimePresetKey | null;
  /** Read only when `timePreset === 'custom'`. Must be a positive integer. */
  timeCustomValue: number;
  timeCustomUnit: 'hours' | 'days';
  sort: TaskQuerySort;
}

/**
 * Neutral default: nothing filtered, newest-updated first. Deliberately carries
 * NO implicit "hide completed": hiding completed tasks is an explicit choice a
 * surface makes (/tasks seeds `completion: ['todo','in_progress']`, the home
 * panel keeps its own Complete status), never a rule buried in the evaluator.
 */
export const DEFAULT_TASK_QUERY_FILTER_STATE: TaskQueryFilterState = {
  completion: [],
  phases: [],
  projects: [],
  priorities: [],
  sources: [],
  sprints: [],
  tagsAny: [],
  pinned: undefined,
  blocked: undefined,
  timeBasis: 'updated',
  timePreset: null,
  timeCustomValue: 24,
  timeCustomUnit: 'hours',
  sort: 'updated_desc',
};

/**
 * Each preset carries its own UNIT. A day preset must stay a day preset all the
 * way through: collapsing 7d/30d to 168/720 hours made the chip and the panel
 * summary read "Updated ≤ 720h", which nobody thinks in.
 */
const PRESET_WINDOWS: Record<Exclude<TimePresetKey, 'custom'>, { value: number; unit: 'hours' | 'days' }> = {
  '1h': { value: 1, unit: 'hours' },
  '6h': { value: 6, unit: 'hours' },
  '24h': { value: 24, unit: 'hours' },
  '7d': { value: 7, unit: 'days' },
  '30d': { value: 30, unit: 'days' },
};

export const COMPLETION_OPTIONS: { value: TaskCompletion; label: string }[] = [
  { value: 'todo', label: PHASE_LABELS.TODO },
  // Same words as the Status values (PHASE_LABELS): a legacy completion chip
  // read back from an older saved query must not show Doing or Done.
  { value: 'in_progress', label: PHASE_LABELS.IN_PROGRESS },
  { value: 'complete', label: PHASE_LABELS.COMPLETE },
];

/**
 * Full phase list, derived from QUERY_TASK_PHASES; don't restate the count
 * here, it goes stale on every phase-model change (was "7", then "5"; the set
 * is whatever the shared query model says). The legacy control showed only
 * TODO/COMPLETE.
 * Derived, not hand-written: the phase set comes from the shared query model and
 * the labels from the canonical PHASE_LABELS table, so a new phase or a relabel
 * lands here automatically instead of needing a third copy kept in step.
 */
export const PHASE_FILTER_OPTIONS: { value: TaskPhase; label: string }[] =
  QUERY_TASK_PHASES.map((value) => ({ value, label: PHASE_LABELS[value] }));

/** Merged Status (one /tasks section): open block, then Waiting, Complete. Pinned equal to
 *  STATUS_FILTER_ORDER by a unit test; restated because filter-bar-dims imports this module. */
export const QUERY_STATUS_ORDER: readonly TaskPhase[] = ['TODO', 'IN_PROGRESS', 'NEED_ACTION', 'WAITING', 'COMPLETE'];

export const QUERY_STATUS_OPTIONS: { value: TaskPhase; label: string }[] =
  QUERY_STATUS_ORDER.map((value) => ({ value, label: PHASE_LABELS[value] }));

/** The status set a query selects: exact phases, else completion folded into phases; [] = none.
 *  Agrees with foldQueryStatus in filter-bar-model.ts. */
export function queryStatusSet(state: Pick<TaskQueryFilterState, 'completion' | 'phases'>): TaskPhase[] {
  const raw: readonly TaskPhase[] = state.phases.length
    ? state.phases
    : state.completion.flatMap((c) => COMPLETION_TO_PHASES[c] ?? []);
  return QUERY_STATUS_ORDER.filter((p) => raw.includes(p));
}

/** Write a status set as THE status condition: exact phases, completion cleared ([] = no condition). */
export function withQueryStatus(state: TaskQueryFilterState, set: readonly TaskPhase[]): TaskQueryFilterState {
  return { ...state, phases: QUERY_STATUS_ORDER.filter((p) => set.includes(p)), completion: [] };
}

export const QUERY_PRIORITY_OPTIONS: { value: TaskPriority; label: string }[] = [
  { value: 'immediate', label: 'Immediate' },
  { value: 'important', label: 'Important' },
  { value: 'backlog', label: 'Backlog' },
  { value: 'none', label: 'None' },
];

export const TIME_BASIS_OPTIONS: { value: TimeBasis; label: string }[] = [
  { value: 'created', label: 'Created' },
  { value: 'updated', label: 'Updated' },
  { value: 'created_or_updated', label: 'Either' },
];

export const TIME_PRESET_OPTIONS: { value: TimePresetKey; label: string }[] = [
  { value: '1h', label: '1h' },
  { value: '6h', label: '6h' },
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: 'custom', label: 'Custom' },
];

export const QUERY_SORT_OPTIONS: { value: TaskQuerySort; label: string }[] = [
  { value: 'updated_desc', label: 'Updated' },
  { value: 'created_desc', label: 'Created' },
  { value: 'completed_desc', label: 'Completed' },
  { value: 'priority', label: 'Priority' },
  { value: 'title_asc', label: 'Title' },
];

/** Resolve the state's time selection into a `TaskQueryTime`, or undefined. */
export function taskQueryTime(state: TaskQueryFilterState): TaskQueryTime | undefined {
  if (state.timePreset === null) return undefined;
  if (state.timePreset === 'custom') {
    // A half-typed custom value ('' → NaN, or 0) means "no window yet", not an
    // error: normalizeTaskQuery would throw on it and blank the whole list.
    const value = Math.floor(state.timeCustomValue);
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return { basis: state.timeBasis, last: { value, unit: state.timeCustomUnit } };
  }
  const preset = PRESET_WINDOWS[state.timePreset];
  return { basis: state.timeBasis, last: { value: preset.value, unit: preset.unit } };
}

/**
 * Convert the UI state into the canonical `TaskQuery`. Empty arrays and
 * `undefined` tri-states are OMITTED: an empty array would mean "match nothing"
 * to the shared evaluator, the opposite of "no condition".
 *
 * `sort` always rides along: the shared comparator needs a key, and
 * 'updated_desc' is a default rather than an active filter.
 */
export function toTaskQuery(state: TaskQueryFilterState): TaskQuery {
  const query: TaskQuery = { sort: state.sort };
  if (state.completion.length) query.completion = [...state.completion];
  if (state.phases.length) query.phases = [...state.phases];
  if (state.projects.length) query.projects = [...state.projects];
  if (state.priorities.length) query.priorities = [...state.priorities];
  if (state.sources.length) query.sources = [...state.sources];
  if (state.sprints.length) query.sprints = [...state.sprints];
  if (state.tagsAny.length) query.tagsAny = [...state.tagsAny];
  if (state.pinned !== undefined) query.pinned = state.pinned;
  if (state.blocked !== undefined) query.blocked = state.blocked;
  const time = taskQueryTime(state);
  if (time) query.time = time;
  return query;
}

/** True when at least one real condition is set (`sort` alone doesn't count). */
export function hasActiveTaskQuery(state: TaskQueryFilterState): boolean {
  return Object.keys(toTaskQuery(state)).some((key) => key !== 'sort');
}

/** True when an explicit pinned condition is set; the surfaces use this to
 *  suppress the separate Focus/Pinned area so a pinned task can't appear twice. */
export function isPinnedFiltered(state: TaskQueryFilterState): boolean {
  return state.pinned !== undefined;
}

/** Toggle one value of an array dimension (OR-within-field semantics). */
export function toggleQueryValue<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
}

/** Chip word for a time basis: `Either` reads as `Active` on a chip. */
export function timeBasisWord(basis: TimeBasis): string {
  if (basis === 'created_or_updated') return 'Active';
  return TIME_BASIS_OPTIONS.find((o) => o.value === basis)?.label ?? String(basis);
}

/** A time window on a chip, the one text for both surfaces: `Updated in 24h`, `Created in 7d`, `Active in 30d`. */
export function timeWindowText(basis: TimeBasis, win: { value: number; unit: 'hours' | 'days' }): string {
  return `${timeBasisWord(basis)} in ${win.value}${win.unit === 'hours' ? 'h' : 'd'}`;
}

/** The /tasks chip of the active time window; null = no window. */
export function timeWindowLabel(state: TaskQueryFilterState): string | null {
  const time = taskQueryTime(state);
  if (!time?.last) return null;
  return timeWindowText(state.timeBasis, time.last);
}

// ── Filter sentence (Design "Receipt") ──
//
// The active query rendered as one plain-English line: word tokens between
// removable value chips. The panel shows it under the search bar so the whole
// filter state is readable at a glance; and every chip carries the patch that
// removes just that one condition.

export type SentenceToken =
  | { kind: 'word'; text: string }
  | {
      kind: 'chip';
      /** Dimension key, stable for tests/styling (e.g. 'projects'). */
      dim: string;
      /** Raw value inside the dimension (e.g. '' for Inbox). */
      value: string;
      /** Human label shown in the chip. */
      label: string;
      /** State with ONLY this condition removed. */
      removed: TaskQueryFilterState;
    };

function labelOf<T extends string>(options: { value: T; label: string }[], value: T): string {
  return options.find((o) => o.value === value)?.label ?? value;
}

/** The array-valued dimensions a sentence chip can remove one value from.
 *  Narrowed on purpose: a computed key in an object spread ({...state, [dim]: x})
 *  type-checks as `string` and would silently accept `'pinned'` or `'sort'`,
 *  corrupting the removed state; this union keeps the spread honest. */
type ArrayDim = 'completion' | 'phases' | 'priorities' | 'projects' | 'sources' | 'sprints' | 'tagsAny';

/** Append `lead` word(s), then one chip per value joined by `joiner` words. */
function pushGroup(
  tokens: SentenceToken[],
  state: TaskQueryFilterState,
  dim: ArrayDim | 'status',
  values: string[],
  labels: string[],
  lead: string,
  joiner: string,
  remove: (value: string) => TaskQueryFilterState = (value) => ({ ...state, [dim]: values.filter((v) => v !== value) }),
): void {
  if (!values.length) return;
  if (tokens.length > 1) tokens.push({ kind: 'word', text: ', ' });
  if (lead) tokens.push({ kind: 'word', text: `${lead} ` });
  values.forEach((value, i) => {
    if (i > 0) tokens.push({ kind: 'word', text: ` ${joiner} ` });
    tokens.push({
      kind: 'chip',
      dim,
      value,
      label: labels[i],
      removed: remove(value),
    });
  });
}

/**
 * Build the sentence for a query state. Always starts with "Showing"; an empty
 * query yields the neutral "Showing every task." line (word tokens only).
 * Sort is NOT part of the sentence: it's a presentation default, not a filter
 * (the panel footer shows it separately).
 */
export function buildFilterSentence(state: TaskQueryFilterState, sourceName: SourceName = builtInSourceName): SentenceToken[] {
  const tokens: SentenceToken[] = [{ kind: 'word', text: 'Showing ' }];

  // ONE Status group: exact phases, or a completion list folded into phases.
  const status = queryStatusSet(state);
  pushGroup(tokens, state, 'status', status, status.map((v) => PHASE_LABELS[v]), '', 'or',
    (value) => withQueryStatus(state, status.filter((v) => v !== value)));
  pushGroup(tokens, state, 'priorities', state.priorities,
    state.priorities.map((v) => labelOf(QUERY_PRIORITY_OPTIONS, v)), 'priority', 'or');
  pushGroup(tokens, state, 'projects', state.projects,
    state.projects.map((v) => projectDisplayName(v)), 'in', 'or');
  pushGroup(tokens, state, 'tagsAny', state.tagsAny, state.tagsAny, 'tagged', 'or');
  pushGroup(tokens, state, 'sources', state.sources, state.sources.map((v) => sourceName(v)), 'from', 'or');
  pushGroup(tokens, state, 'sprints', state.sprints, state.sprints, 'in sprint', 'or');

  if (state.pinned !== undefined) {
    if (tokens.length > 1) tokens.push({ kind: 'word', text: ', ' });
    tokens.push({
      kind: 'chip', dim: 'pinned', value: String(state.pinned),
      label: state.pinned ? 'pinned' : 'not pinned',
      removed: { ...state, pinned: undefined },
    });
  }
  if (state.blocked !== undefined) {
    if (tokens.length > 1) tokens.push({ kind: 'word', text: ', ' });
    tokens.push({
      kind: 'chip', dim: 'blocked', value: String(state.blocked),
      label: state.blocked ? 'blocked' : 'not blocked',
      removed: { ...state, blocked: undefined },
    });
  }

  const time = taskQueryTime(state);
  if (time?.last) {
    if (tokens.length > 1) tokens.push({ kind: 'word', text: ', ' });
    const basisWord = state.timeBasis === 'created' ? 'created in'
      : state.timeBasis === 'updated' ? 'updated in' : 'active in';
    tokens.push({ kind: 'word', text: `${basisWord} ` });
    tokens.push({
      kind: 'chip', dim: 'time', value: state.timePreset ?? '',
      label: `${time.last.value}${time.last.unit === 'hours' ? 'h' : 'd'}`,
      removed: { ...state, timePreset: null },
    });
  }

  if (tokens.length === 1) {
    tokens.push({ kind: 'word', text: 'every task.' });
  } else {
    tokens.push({ kind: 'word', text: '.' });
  }
  return tokens;
}

// ── Cross-dimension search index ──
//
// The panel's search box matches option labels AND dimension names across every
// query dimension, so "wal" finds project Walnut and "pin" finds Pinned · Yes
// without knowing which section they live in.

export interface FilterSearchOption {
  /** Owning rail-section id; the panel uses it to special-case single-select
   *  sections (picking an already-selected 'q-sort' option is skipped). */
  section: string;
  /** Dimension display name, e.g. "Project". */
  dimension: string;
  label: string;
  selected: boolean;
  /** State with this option toggled (on→off / off→on). */
  toggled: TaskQueryFilterState;
}

export interface FilterSearchGroup {
  dimension: string;
  options: FilterSearchOption[];
}

export interface FilterSearchLists {
  projectOptions: string[];
  sourceOptions: string[];
  /** How a source is named; the built-in names when left out. */
  sourceName?: SourceName;
  sprintOptions: string[];
  /** Pickable tags, most frequent first. Optional: a surface without tags omits it. */
  tagOptions?: string[];
}

/**
 * How many tag chips the Tags section draws before the rest are left to the
 * panel search. A board can carry hundreds of distinct tags (one per ticket id),
 * and the detail pane is a fixed box: an uncapped chip grid would be a wall.
 */
export const TAG_CHIP_CAP = 60;

/**
 * The tags offered for picking: the selected ones first (a selected tag must
 * always be toggleable off, even when no loaded task carries it any more, e.g.
 * restored from the URL), then the board's list, without duplicates.
 */
export function tagPickOptions(selected: readonly string[], list: readonly string[]): string[] {
  return [...new Set([...selected, ...list])];
}

/**
 * The Tags section's chips: `tagPickOptions` cut to `cap`, plus how many were
 * left out. The cap never drops a selected tag, so every active tag condition
 * stays one click from off.
 */
export function tagChipOptions(
  selected: readonly string[],
  list: readonly string[],
  cap: number = TAG_CHIP_CAP,
): { options: string[]; hidden: number } {
  const all = tagPickOptions(selected, list);
  const shown = all.slice(0, Math.max(cap, selected.length));
  return { options: shown, hidden: all.length - shown.length };
}

/** Case-insensitive substring match on the option label or its dimension name. */
function matches(query: string, dimension: string, label: string): boolean {
  return label.toLowerCase().includes(query) || dimension.toLowerCase().includes(query);
}

export function searchFilterOptions(
  state: TaskQueryFilterState,
  lists: FilterSearchLists,
  rawQuery: string,
): FilterSearchGroup[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const groups: FilterSearchGroup[] = [];
  const push = (dimension: string, options: FilterSearchOption[]) => {
    if (options.length) groups.push({ dimension, options });
  };

  const arrayDim = (
    section: string, dimension: string,
    dim: ArrayDim,
    options: { value: string; label: string }[],
  ) => {
    push(dimension, options
      .filter((o) => matches(query, dimension, o.label))
      .map((o) => ({
        section,
        dimension,
        label: o.label,
        selected: (state[dim] as string[]).includes(o.value),
        toggled: { ...state, [dim]: toggleQueryValue(state[dim] as string[], o.value) },
      })));
  };

  // The merged Status (one section, q-status): 'phase' still finds it.
  const status = queryStatusSet(state);
  push('Status', QUERY_STATUS_OPTIONS
    .filter((o) => matches(query, 'status phase', o.label))
    .map((o) => ({
      section: 'q-status',
      dimension: 'Status',
      label: o.label,
      selected: status.includes(o.value),
      toggled: withQueryStatus(state, toggleQueryValue(status, o.value)),
    })));
  arrayDim('q-priority', 'Priority', 'priorities', QUERY_PRIORITY_OPTIONS);
  arrayDim('q-project', 'Project', 'projects',
    lists.projectOptions.map((p) => ({ value: p, label: projectDisplayName(p) })));
  arrayDim('q-tags', 'Tag', 'tagsAny',
    tagPickOptions(state.tagsAny, lists.tagOptions ?? []).map((t) => ({ value: t, label: t })));
  arrayDim('q-source', 'Source', 'sources',
    lists.sourceOptions.map((s) => ({ value: s, label: (lists.sourceName ?? builtInSourceName)(s) })));
  arrayDim('q-sprint', 'Sprint', 'sprints',
    lists.sprintOptions.map((s) => ({ value: s, label: s })));

  const triDim = (dimension: string, key: 'pinned' | 'blocked') => {
    push(dimension, ([[true, 'Yes'], [false, 'No']] as const)
      .filter(([, l]) => matches(query, dimension, l))
      .map(([v, l]) => ({
        section: 'q-flags',
        dimension,
        label: l,
        selected: state[key] === v,
        toggled: { ...state, [key]: state[key] === v ? undefined : v },
      })));
  };
  triDim('Pinned', 'pinned');
  triDim('Blocked', 'blocked');

  // The haystack strings below are deliberate keyword ALIASES, wider than the
  // displayed dimension names, so "updated"/"sort" find these groups too.
  // 'custom' is excluded from search: a one-click toggle can't supply the
  // value+unit a custom window needs, so it would create an inactive condition.
  push('Time', TIME_PRESET_OPTIONS
    .filter((o) => o.value !== 'custom' && matches(query, 'updated time', o.label))
    .map((o) => ({
      section: 'q-time',
      dimension: 'Time',
      label: o.label,
      selected: state.timePreset === o.value,
      toggled: { ...state, timePreset: state.timePreset === o.value ? null : o.value },
    })));

  push('Order by', QUERY_SORT_OPTIONS
    .filter((o) => matches(query, 'order sort by', o.label))
    .map((o) => ({
      section: 'q-sort',
      dimension: 'Order by',
      label: o.label,
      selected: state.sort === o.value,
      // No "off" branch: the comparator always needs a key. The panel skips
      // picking an already-selected sort so this never fires a no-op change.
      toggled: { ...state, sort: o.value },
    })));

  return groups;
}
