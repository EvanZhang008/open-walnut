import { useState, useMemo, useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTasksContext } from '@/contexts/TasksContext';
import { isHiddenFromTaskLists } from '@open-walnut/org-tree';
import { useOrdering } from '@/hooks/useOrdering';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { useFavorites } from '@/hooks/useFavorites';
import { useShowPriority } from '@/hooks/useShowPriority';
import { useIntegrations } from '@/hooks/useIntegrations';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { sourceDisplayName } from '@/components/tasks/task-move-project';
import { createProject } from '@/api/projects';
import { TasksPageRail, type RailProjectItem } from '@/components/tasks/TasksPageRail';
import { TasksPageTable } from '@/components/tasks/TasksPageTable';
import { TaskForm, type TaskFormData } from '@/components/tasks/TaskForm';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import type { TpSort } from '@/components/tasks/tasks-page-sort';
import { openCountsByProject, railProjectNames, tasksOfRailSelection } from '@/components/tasks/tasks-page-sort';
import {
  LS_TASKS_PAGE_COLUMNS, parseColumns, serializeColumns, type TpColumnId,
} from '@/components/tasks/tasks-table-columns';
import {
  readActiveProject, writeActiveProject, readQuery, writeQuery, readSearch, writeSearch, readSort, writeSort,
  TASKS_PAGE_DEFAULT_SORT,
} from '@/components/tasks/tasks-page-persist';
import {
  ViewDropdown,
  DEFAULT_TASK_QUERY_FILTER_STATE,
  logTaskQueryChange,
  toTaskQuery,
  type TaskQueryFilterState,
} from '@/components/tasks/ViewDropdown';
import { TaskFilterChips } from '@/components/tasks/TaskFilterChips';
import { useAskMainAbout } from '@/components/org/main-quick-menus';
import { foldQueryStatus } from '@/components/tasks/filter-bar-model';
import { ICON_COLLAPSE, ICON_EXPAND, ICON_FOLDER_OUTLINE, ICON_PHASE_COMPLETE, ICON_PLUS, ICON_PHASE_TODO } from '@/components/common/Icons';
import { FitButton, HeaderFitMore, useHeaderFit } from '@/components/common/HeaderFit';
import {
  buildTaskQueryContext,
  deriveSourceOptions,
  deriveSprintOptions,
  deriveTagOptions,
} from '@/components/tasks/task-query-state';
import { useTagDisplay } from '@/stores/tag-display-store';
import { useNormalizedTaskQuery } from '@/components/tasks/useNormalizedTaskQuery';
import {
  matchesTaskQuery,
  type TaskQueryContext,
} from '@open-walnut/task-query';
import type { Task } from '@open-walnut/core';
import { projectDisplayName, projectGroupKey } from '@/utils/project-display';
import { useUndoableTaskActions } from '@/undo/TaskUndoContext';
import '@/styles/tasks-page.css';
// .tp-btn: the toolbar's one-shot buttons (Collapse all).
import '@/styles/filter-toolbar-base.css';
import { Chip } from '@/components/controls';
import { SearchField } from '@/components/common/SearchField';
import { useFocusView } from '@/focus-spaces/useFocusView';
import { FocusBanner } from '@/focus-spaces/FocusBanner';

const LS_GROUPED = 'walnut-tasks-page-grouped';
const LS_COLLAPSED = 'walnut-tasks-page-collapsed';

function readGrouped(): boolean {
  try { return localStorage.getItem(LS_GROUPED) !== '0'; } catch { return true; }
}

function readCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(LS_COLLAPSED);
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch { /* ignore */ }
  return new Set();
}

function readColumns(): TpColumnId[] {
  try { return parseColumns(localStorage.getItem(LS_TASKS_PAGE_COLUMNS)); } catch { return parseColumns(null); }
}

/** /tasks: dense two-pane workspace: project rail (left) + task table (right). */
export function DashboardPage() {
  const navigate = useNavigate();
  // A project's ⋮ menu asks Main about it; the answer is read in Main's chat.
  const openMainChat = useCallback(() => navigate('/org?node=main&tab=chat'), [navigate]);
  const askMainAbout = useAskMainAbout(openMainChat);
  const { tasks: storeTasks, loading, error, refetch, create, update, completedHidden, ensureAllTasks } = useTasksContext();
  const { toggleComplete, deleteTask } = useUndoableTaskActions();
  // Main and project leads are the org's own nodes: hidden here as on the home board (the org chart shows them).
  // A focus space shows only its tasks here too (experiment focus_workspace; null = no focus).
  const focusView = useFocusView();
  const tasks = useMemo(() => {
    const listed = storeTasks.filter((t) => !isHiddenFromTaskLists(t));
    return focusView ? focusView.filter(listed) : listed;
  }, [storeTasks, focusView]);
  const { projectOrder, reorderProjects } = useOrdering();
  const { projectNames, sourceByName, favoriteByName, refresh: refreshRegistry } = useProjectRegistry();
  const { toggleFavoriteProject } = useFavorites();
  const showPriority = useShowPriority();

  // null = All Tasks, '' = Inbox, otherwise a project name. The rail NAVIGATES,
  // so it is deliberately not a query condition: the query panel's own `projects`
  // chips are the refinement, and mixing the two would make "clear all filters"
  // silently move the board off the project the user was looking at.
  //
  // Project, query and search are read back from localStorage: this route unmounts
  // on every navigation, and a detour to a session must not reset the page to
  // "All Tasks, no filter, empty search" and lose the user's place. Written by the
  // effects below, so every setter path (rail click, project create/rename/delete,
  // chip removal) persists without each one remembering to.
  const [activeProject, setActiveProject] = useState<string | null>(readActiveProject);
  const [search, setSearch] = useState(readSearch);
  const [showForm, setShowForm] = useState(false);
  // The toolbar is on the header rule: its words fold to icons, then into More, before the title cuts.
  const toolbarRef = useHeaderFit();

  // The SAME canonical query state the home panel uses. The persisted default is
  // seeded with completion: ['todo','in_progress'] to preserve this page's shipped
  // default (Todo on, Done off): hiding completed tasks is an explicit choice a
  // surface makes, never a rule buried inside the shared evaluator.
  const [query, setQuery] = useState<TaskQueryFilterState>(readQuery);

  useEffect(() => { writeActiveProject(activeProject); }, [activeProject]);
  useEffect(() => { writeQuery(query); }, [query]);
  useEffect(() => { writeSearch(search); }, [search]);

  const handleQueryChange = useCallback((next: TaskQueryFilterState) => {
    setQuery(next);
    logTaskQueryChange('tasks-page', next);
  }, []);

  // The two toolbar status chips read the ONE status set the View panel's Status
  // section writes (phases, or a legacy completion list folded into phases). No
  // status condition means show everything, so both chips read as ON there,
  // matching what the table actually shows.
  const statusSet = foldQueryStatus(query);
  const noStatusCondition = !statusSet || statusSet.length === 0;
  const showTodoChip = noStatusCondition || statusSet.some((p) => p !== 'COMPLETE');
  const showDoneChip = noStatusCondition || statusSet.includes('COMPLETE');
  // Completed rows on this page mean the whole archive, not the recent window.
  useEffect(() => { if (showDoneChip) ensureAllTasks(); }, [showDoneChip, ensureAllTasks]);

  // Both chip handlers compute the next state with the CURRENT `query` rather
  // than a setQuery updater: logging is a side effect, and an updater callback
  // can run twice (StrictMode) or be replayed, which would double-log. They're
  // click handlers on a single state field, so there is no batching race to lose.
  const toggleCompletionChip = useCallback((which: 'todo' | 'done') => {
    let todo = which === 'todo' ? !showTodoChip : showTodoChip;
    let done = which === 'done' ? !showDoneChip : showDoneChip;
    // At least one side stays on; an empty status set would show nothing and
    // read as data loss (this page's long-standing rule).
    if (!todo && !done) { if (which === 'todo') done = true; else todo = true; }
    const completion: TaskQueryFilterState['completion'] = [];
    if (todo) completion.push('todo', 'in_progress');
    if (done) completion.push('complete');
    // Both on = no condition at all, so the chips stop showing up as filters.
    // The chip owns the whole status condition: an exact phase set from the
    // panel is replaced, never AND-ed with the chip's completion list.
    handleQueryChange({ ...query, completion: todo && done ? [] : completion, phases: [] });
  }, [query, handleQueryChange, showTodoChip, showDoneChip]);

  const togglePriorityChip = useCallback((value: 'immediate' | 'important') => {
    handleQueryChange({
      ...query,
      priorities: query.priorities.includes(value)
        ? query.priorities.filter((p) => p !== value)
        : [...query.priorities, value],
    });
  }, [query, handleQueryChange]);

  // ── table view state (persisted) ──
  const [sort, setSort] = useState<TpSort | null>(readSort);
  const [grouped, setGrouped] = useState(readGrouped);
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);

  const handleSortChange = useCallback((s: TpSort | null) => {
    setSort(s);
    writeSort(s);
  }, []);

  const [columns, setColumns] = useState<TpColumnId[]>(readColumns);

  const handleColumnsChange = useCallback((next: TpColumnId[]) => {
    setColumns(next);
    try { localStorage.setItem(LS_TASKS_PAGE_COLUMNS, serializeColumns(next)); } catch { /* ignore */ }
    // Hiding the column the table is sorted by would leave an invisible sort with
    // no header to turn it off from; fall back to the shipped order instead. (Sort
    // keys and column ids coincide except for Title, which cannot be hidden.)
    if (sort && sort.key !== 'title' && !next.includes(sort.key as TpColumnId)) {
      handleSortChange({ ...TASKS_PAGE_DEFAULT_SORT });
    }
  }, [sort, handleSortChange]);

  const handleGroupedToggle = useCallback(() => {
    setGrouped((v) => {
      try { localStorage.setItem(LS_GROUPED, v ? '0' : '1'); } catch { /* ignore */ }
      return !v;
    });
  }, []);

  const persistCollapsed = (next: Set<string>) => {
    try { localStorage.setItem(LS_COLLAPSED, JSON.stringify([...next])); } catch { /* ignore */ }
  };

  const handleToggleGroup = useCallback((project: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(project)) next.delete(project);
      else next.add(project);
      persistCollapsed(next);
      return next;
    });
  }, []);

  // ── rail data: registry projects (incl. zero-task ones) ∪ task-derived names,
  //    ordered projectOrder-first then alphabetical. Inbox is separate/last. ──
  const openCountByProject = useMemo(() => openCountsByProject(tasks), [tasks]);

  const railProjects = useMemo<RailProjectItem[]>(() => {
    // In a focus the rail lists only the projects the focus shows (its own and its tasks').
    const focusProjects = focusView ? new Set([...(focusView.active.scope.projects ?? []), ...tasks.map((t) => t.project ?? '')].map((p) => p.toLowerCase())) : null;
    return railProjectNames(focusProjects ? projectNames.filter((n) => focusProjects.has(n.toLowerCase())) : projectNames, tasks, projectOrder).map((name) => ({
      name,
      source: sourceByName.get(name.toLowerCase()),
      favorite: favoriteByName.has(name.toLowerCase()),
      openCount: openCountByProject.get(name.toLowerCase()) ?? 0,
    }));
  }, [projectNames, tasks, projectOrder, sourceByName, favoriteByName, openCountByProject, focusView]);

  const allOpenCount = useMemo(
    () => tasks.filter((t) => t.status !== 'done').length,
    [tasks],
  );

  // All projects currently visible in the grouped table ('' excluded); the
  // Collapse-all target set and the reorder baseline.
  const visibleProjectKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const t of tasks) keys.add(projectGroupKey(t.project));
    return keys;
  }, [tasks]);

  // `every` is vacuously true on an empty set, so with ZERO tasks loaded the
  // toolbar claimed everything was collapsed and offered "Expand all"; clicking
  // it then wrote an empty set over the user's persisted per-project collapse
  // state. No visible groups means nothing is collapsed.
  const allGroupsCollapsed = useMemo(
    () => visibleProjectKeys.size > 0 && [...visibleProjectKeys].every((k) => collapsed.has(k)),
    [visibleProjectKeys, collapsed],
  );

  const handleCollapseExpandAll = useCallback(() => {
    setCollapsed(() => {
      const next = allGroupsCollapsed ? new Set<string>() : new Set(visibleProjectKeys);
      persistCollapsed(next);
      return next;
    });
  }, [allGroupsCollapsed, visibleProjectKeys]);

  // ── right pane data ──
  const inScope = useMemo(() => tasksOfRailSelection(tasks, activeProject), [tasks, activeProject]);

  const stats = useMemo(() => ({
    todo: inScope.filter((t) => t.status !== 'done').length,
    // Archive rows not loaded yet still count; they are only counted board-wide.
    done: inScope.filter((t) => t.status === 'done').length + (activeProject === null ? completedHidden : 0),
  }), [inScope, completedHidden, activeProject]);

  // Value lists for the query panel; registry names union task-derived ones, so
  // a zero-task project is still selectable. '' (Inbox) leads: it's a real value.
  const queryProjectOptions = useMemo(
    () => ['', ...railProjects.map((p) => p.name)],
    [railProjects],
  );
  const querySourceOptions = useMemo(() => deriveSourceOptions(tasks), [tasks]);
  // A source by its name, as on Home: the plugin's own name once the list is in.
  const integrations = useIntegrations();
  const sourceName = useLeanCallback((id: string) => sourceDisplayName(id, integrations), [integrations]);
  const querySprintOptions = useMemo(() => deriveSprintOptions(tasks), [tasks]);
  const tagDisplay = useTagDisplay().compiled;
  const queryTagOptions = useMemo(() => deriveTagOptions(tasks, tagDisplay.shown), [tasks, tagDisplay]);

  // ── the shared evaluator ──
  //
  // Identical model to the home panel (src/core/task-query.ts): the only reason
  // /tasks and / can agree on "project X, updated in the last 24h" is that this
  // is literally the same predicate. Presentation (column sort, grouping,
  // collapse) stays in TasksPageTable, which is still a pure display component.

  // The query against the clock, matching the home panel: read again when the clock moves a task
  // across a relative window's edge or the list changes, never once a minute for the whole page
  // (useNormalizedTaskQuery). ONE captured `now` per evaluation, so a window can't slide mid-pass.
  const taskQuery = useMemo(() => toTaskQuery(query), [query]);
  const normalized = useNormalizedTaskQuery(tasks, taskQuery);

  // Same context builder the home panel uses.
  const queryContext = useMemo<TaskQueryContext>(
    () => buildTaskQueryContext(tasks, query.blocked !== undefined),
    [tasks, query.blocked],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inScope.filter((t: Task) => {
      if (normalized && !matchesTaskQuery(t, normalized, queryContext)) return false;
      // Local title/project text match; the candidate role search plays here
      // (this page has no semantic search service). It ANDs with the query.
      if (q && !t.title.toLowerCase().includes(q) && !(t.project ?? '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [inScope, normalized, queryContext, search]);

  const handleGhostCreate = useCallback(async (title: string, project?: string) => {
    // Grouped ghost rows pass their own project; the top ghost falls back to
    // the rail selection. '' stays '' (Inbox).
    const target = project !== undefined ? project : (activeProject || '');
    await create({ title, priority: 'none', project: target || undefined });
  }, [create, activeProject]);

  const handleCreateProject = useCallback(async (name: string, source?: string) => {
    // Select the CANONICAL spelling: project identity is case-insensitive and an
    // existing row's spelling wins, so selecting the raw input could highlight
    // nothing in the rail and file ghost-created tasks under the wrong casing.
    const res = await createProject(name, source);
    refreshRegistry();
    setActiveProject(res.name);
  }, [refreshRegistry]);

  const handleFormCreate = useCallback(async (data: TaskFormData) => {
    await create({
      title: data.title,
      priority: data.priority,
      project: data.project || undefined,
      due_date: data.due_date || undefined,
      // In the create itself: one write, so the words are saved or the form stays open with them.
      description: data.description || undefined,
    });
    setShowForm(false);
  }, [create]);

  const handleReorderProjects = useCallback((order: string[]) => {
    // The rail only shows NAMED projects, but ordering.projects may hold other
    // entries; notably '' (Inbox), placed by the home panel's tier-label drag.
    // A wholesale replace would silently drop them; re-insert each missing
    // entry at its old index so a rail drag never rewrites slots it can't see.
    const railSet = new Set(order.map((n) => n.toLowerCase()));
    const merged = [...order];
    projectOrder.forEach((entry, oldIdx) => {
      if (!railSet.has(entry.toLowerCase())) {
        merged.splice(Math.min(oldIdx, merged.length), 0, entry);
        railSet.add(entry.toLowerCase());
      }
    });
    void reorderProjects(merged);
  }, [reorderProjects, projectOrder]);

  const handleToggleFavorite = useCallback((project: string) => {
    // Registry rows fold the favorite flag in server-side, so refresh after.
    void toggleFavoriteProject(project).then(refreshRegistry).catch(() => {});
  }, [toggleFavoriteProject, refreshRegistry]);

  // Rail/table project menu renamed or deleted a project: refresh the registry
  // and follow the rename (or fall back to All Tasks) so the board doesn't
  // point at a name that no longer exists.
  const handleProjectChanged = useCallback((kind: 'rename' | 'delete', project: string, newName?: string) => {
    refreshRegistry();
    setActiveProject((prev) => {
      if (prev === null || prev.toLowerCase() !== project.toLowerCase()) return prev;
      return kind === 'rename' && newName ? newName : null;
    });
  }, [refreshRegistry]);

  if (loading) return <LoadingState size="pane" title="Loading tasks…" />;
  if (error) return <UnavailableState size="pane" title="Couldn't load tasks" detail={error} onRetry={refetch} />;

  const boardTitle = activeProject === null ? 'All Tasks' : projectDisplayName(activeProject);
  const isAll = activeProject === null;

  return (
    <div className="tasks-page">
      <TasksPageRail
        projects={railProjects}
        allOpenCount={allOpenCount}
        inboxOpenCount={openCountByProject.get('') ?? 0}
        // In a focus the rail lists only what it shows: the Inbox only when it holds Inbox tasks.
        showInbox={!focusView || (openCountByProject.get('') ?? 0) > 0 || (focusView.active.scope.projects ?? []).some((p) => !p || p.toLowerCase() === 'inbox')}
        activeKey={activeProject}
        onSelect={setActiveProject}
        onCreateProject={handleCreateProject}
        onReorderProjects={handleReorderProjects}
        onToggleFavorite={handleToggleFavorite}
        onProjectChanged={handleProjectChanged}
        // Main tidies one project from its ⋮ menu; all of them from the "+" in Main's chat.
        titleAction={askMainAbout.status}
        projectMenuExtras={askMainAbout.itemsFor}
      />

      <main className="tp-board">
        {/* In a focus: its name, what waits outside, and Leave (the list shows only the focus). */}
        <FocusBanner />
        <div className="tp-toolbar pane-head is-lined" ref={toolbarRef} data-fit-header="">
          <span className="tp-title wn-title" data-fit-title="">{boardTitle}</span>
          <span className="tp-stats" data-fit-sub="">{stats.todo} open · {stats.done} complete</span>
          {/* The high-frequency conditions stay one click away as chips; every
              other dimension lives in the shared View panel next to them. Both
              write the SAME query state, so a chip and a panel chip can never
              disagree. */}
          <Chip
            className="tp-chip"
            pressed={showTodoChip}
            data-fit-button="1"
            title="Open tasks"
            leading={<span className="tp-chip-icon" aria-hidden="true">{ICON_PHASE_TODO}</span>}
            onClick={() => toggleCompletionChip('todo')}
          >
            <span data-fit-label="">Open</span>
          </Chip>
          <Chip
            className="tp-chip"
            pressed={showDoneChip}
            data-fit-button="1"
            title="Complete tasks"
            leading={<span className="tp-chip-icon" aria-hidden="true">{ICON_PHASE_COMPLETE}</span>}
            onClick={() => toggleCompletionChip('done')}
          >
            <span data-fit-label="">Complete</span>
          </Chip>
          {showPriority && (
            <>
              <Chip
                className="tp-chip"
                pressed={query.priorities.includes('immediate')}
                data-fit-button="3"
                title="P0 tasks"
                leading={<span className="tp-p-dot p0" data-fit-icon="" aria-hidden="true" />}
                onClick={() => togglePriorityChip('immediate')}
              >
                P0
              </Chip>
              <Chip
                className="tp-chip"
                pressed={query.priorities.includes('important')}
                data-fit-button="3"
                title="P1 tasks"
                leading={<span className="tp-p-dot p1" data-fit-icon="" aria-hidden="true" />}
                onClick={() => togglePriorityChip('important')}
              >
                P1
              </Chip>
            </>
          )}
          <ViewDropdown
            onClearAll={() => handleQueryChange({ ...DEFAULT_TASK_QUERY_FILTER_STATE, sort: query.sort })}
            query={query}
            onQueryChange={handleQueryChange}
            queryProjectOptions={queryProjectOptions}
            querySourceOptions={querySourceOptions}
            querySourceName={sourceName}
            querySprintOptions={querySprintOptions}
            queryTagOptions={queryTagOptions}
          />
          {isAll && (
            <>
              <Chip
                className="tp-chip"
                pressed={grouped}
                data-fit-button="1"
                aria-label="Group"
                title={grouped ? 'Grouped by project: click for a flat list' : 'Flat list: click to group by project'}
                leading={<span className="tp-chip-icon" aria-hidden="true">{ICON_FOLDER_OUTLINE}</span>}
                onClick={handleGroupedToggle}
              >
                <span data-fit-label="">Group</span>
              </Chip>
              {grouped && (
                <FitButton
                  icon={allGroupsCollapsed ? ICON_EXPAND : ICON_COLLAPSE}
                  label={allGroupsCollapsed ? 'Expand all' : 'Collapse all'}
                  step={1}
                  title={allGroupsCollapsed ? 'Expand all projects' : 'Collapse all projects'}
                  onClick={handleCollapseExpandAll}
                />
              )}
            </>
          )}
          <HeaderFitMore testId="tp-toolbar-more" />
          <SearchField small fieldClassName="tp-search-field" data-no-draft="search"
            className="tp-search"
            type="search"
            placeholder="Search tasks…"
            aria-label="Search tasks"
            value={search}
            setText={setSearch}
            onClear={() => setSearch('')}
          />
          <button type="button" className="btn btn-sm btn-primary tp-newtask-btn" data-fit-button="2" data-fit-keep="" aria-label="New task" title="New task" onClick={() => setShowForm(true)}>
            <span className="header-fit-icon" aria-hidden="true">{ICON_PLUS}</span><span data-fit-label="">New task</span>
          </button>
        </div>

        {/* The home filter row's chip, one removable chip per value. */}
        <TaskFilterChips query={query} onQueryChange={handleQueryChange} sourceName={sourceName} />

        <TasksPageTable
          tasks={filtered}
          activeProject={activeProject}
          sourceByName={sourceByName}
          onToggleComplete={toggleComplete}
          onDelete={deleteTask}
          onCreate={handleGhostCreate}
          onUpdate={update}
          favoriteByName={favoriteByName}
          onToggleFavorite={handleToggleFavorite}
          onProjectChanged={handleProjectChanged}
          projectMenuExtras={askMainAbout.itemsFor}
          sort={sort}
          onSortChange={handleSortChange}
          columns={columns}
          onColumnsChange={handleColumnsChange}
          grouped={grouped}
          collapsed={collapsed}
          onToggleGroup={handleToggleGroup}
          projectOrder={projectOrder}
        />
      </main>

      {showForm && (
        <TaskForm
          initial={activeProject ? { project: activeProject } : undefined}
          projects={railProjects.map((p) => p.name)}
          onSubmit={handleFormCreate}
          onCancel={() => setShowForm(false)}
        />
      )}
    </div>
  );
}
