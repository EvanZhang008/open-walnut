import { createContext, startTransition, use, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { RouteShownSignalContext } from './RouteShownContext';
import { useHandedWorkFeed } from '@/components/org/handed-work-feed';
import { useTasks, type CreateHooks, type FolderMeta } from '@/hooks/useTasks';
import { useTyping } from '@/hooks/useHeldWhileTyping';
import type { Task } from '@open-walnut/core';
import type { BatchTaskOutcome, CreateTaskInput, PluginFieldRef, UpdateTaskInput } from '@/api/tasks';
import { setTaskLabelFetcher, syncTasks as syncEntityLabels } from '@/stores/entity-label-store';
import { fetchTasksBulk } from '@/api/tasks';
import { userStateOf } from '@open-walnut/org-tree';
import type { UserState } from '@open-walnut/user-status';
import { startTaskPillStatus } from '@/utils/task-pill-status';
import { afterPaintOrSoon } from '@/utils/after-paint';
import { countRender } from '@/utils/render-count';

/** The shape exposed by TasksContext — mirrors useTasks() return. */
export interface TasksContextValue {
  tasks: Task[];
  /** The list as the store holds it, for a write or a check that works from the whole list; see useTasks. */
  liveTasks: () => Task[];
  /** How many of this page's own writes the list holds; see useTasks. */
  ownWrites: number;
  loading: boolean;
  /** Completed tasks older than the recent window not loaded yet; see useTasks. */
  completedHidden: number;
  ensureAllTasks: () => void;
  error: string | null;
  operationError: string | null;
  clearOperationError: () => void;
  showOperationError: (msg: string) => void;
  refetch: () => void;
  create: (input: CreateTaskInput, hooks?: CreateHooks) => Promise<Task>;
  /** Each resolves whether the server took the write (it is optimistic either way). */
  update: (id: string, updates: UpdateTaskInput) => Promise<boolean>;
  /** The other side of what the caller's row showed (`drawnDone`); see useTasks. */
  toggleComplete: (id: string, drawnDone: boolean) => Promise<boolean>;
  /** `onError`: the caller words a refusal itself (the Board's toast); the store reports nothing. */
  complete: (id: string, opts?: { onError?: (err: Error) => void }) => Promise<boolean>;
  /** Resolves true once the server took the write, false when it refused (already reported). */
  /** `row`: the caller's copy of a row the list does not hold yet; its first answer keeps the new phase. */
  setPhase: (id: string, phase: string, opts?: { undoOf?: string; unread?: boolean; row?: Task; onError?: (err: Error) => void }) => Promise<boolean>;
  /** Reorder within ONE project group. `project: ''` = Inbox. `drawnIds`: its rows as the caller
   *  drew them, in their new order; the store works the whole order out from its own list. */
  reorder: (project: string, drawnIds: string[]) => void;
  /** Move a task to another project ('' = Inbox), optionally next to a sibling. */
  moveTask: (taskId: string, project: string, insertNearTaskId?: string) => void;
  reparentTask: (taskId: string, newParentId: string | null, opts?: { insertAfterId?: string }) => void;
  /** Optimistic remove + DELETE (`force` gets past the active-session guard).
   *  Resolves TRUE when the server accepted it; never rejects. */
  deleteTask: (id: string, opts?: { force?: boolean }) => Promise<boolean>;
  /** Hide rows while their delete can still be undone (no server write). */
  hideTasks: (ids: string[]) => void;
  unhideTasks: (ids: string[]) => void;
  /** Write a plugin-declared task field optimistically. `donor` = the caller's
   *  richest copy of the row (the list payload carries no `ext`). */
  setPluginField: (
    id: string,
    field: PluginFieldRef,
    value: string | null,
    donor?: { sprint?: string; ext?: Record<string, unknown> },
  ) => void;
  /** One plugin field on many tasks in one request; resolves with what did not apply. */
  batchSetPluginField: (ids: string[], field: PluginFieldRef, value: string | null) => Promise<BatchTaskOutcome[]>;
  /** Multi-select batch ops — one round-trip; resolve with the per-task `failed` list. */
  batchSetPhase: (ids: string[], phase: string) => Promise<BatchTaskOutcome[]>;
  batchDelete: (ids: string[], opts?: { force?: boolean }) => Promise<BatchTaskOutcome[]>;
  bakeOrder: (drawnIds: string[]) => void;
  /** Local-only batch patch (no API call) — for optimistic flows (Focus Bar pin/tier).
   *  `pending` holds it over list reads until the returned settle runs (a write still out). */
  patchTasksLocal: (patches: Record<string, Partial<Task>>, opts?: { pending?: boolean; server?: boolean }) => () => void;
  /** Show the status a change will derive to on every surface now, until the server's own
   *  arrives (hooks/status-prediction.ts). Returns the undo for a write the server refused. */
  predictStatus: (id: string, make: (row: Task) => import('@open-walnut/user-status').UserStatus | undefined, opts?: import('@/hooks/status-prediction').PredictOptions) => () => void;
  /** Suppress the next WS echo for a key (e.g. `update:<id>`) — pair with own API call. */
  guardEcho: (key: string) => void;
  taskGroups: Record<string, string>;
  hiddenGroups: Set<string>;
  folderMeta: Record<string, FolderMeta>;
  groupTasks: (taskIds: string[], label?: string, opts?: { moveInto?: string }) => void;
  addToGroup: (groupId: string, taskIds: string[], opts?: { moveInto?: string }) => void;
  ungroupTasks: (taskIds: string[]) => void;
  renameGroup: (groupId: string, label: string) => void;
  setGroupHidden: (groupId: string, hidden: boolean) => void;
  createFolder: (label: string, project: string, parentId?: string) => void;
  deleteFolder: (groupId: string) => void;
  setFolderParent: (groupId: string, parentId: string | null) => void;
  /** Move a folder to another project ('' = Inbox): subfolders + members come
   *  along. Resolves true only when the server accepted the move. */
  moveFolderToProject: (groupId: string, project: string) => Promise<boolean>;
}

const TasksContext = createContext<TasksContextValue | null>(null);

/** A list read is on its way (useTasks `refreshing`). Apart from the rows: it flips twice on every
 *  read, a reconnect's too, and as a value of the task context it drew every reader of the rows
 *  twice for a read that brought nothing new.
 *  tests/web/reconnect-keeps-unchanged.test.ts. */
const TasksRefreshingContext = createContext(false);

/**
 * Whether a list read is on its way, while `watch` holds; false otherwise. React's `use` reads a
 * context only in the draws that call it, so a component is drawn for the flag only while it
 * watches, and the value is the one of its own draw (the rows of that draw go with it).
 */
export function useTasksRefreshing(watch: boolean): boolean {
  return watch ? use(TasksRefreshingContext) : false;
}

/**
 * The same list, read one row at a time. TasksContext changes with every task update, so a
 * component that reads it re-renders for every task anywhere: each open chat column drew its
 * whole panel and history again for every agent's status write (about 13 a minute on the
 * user's Mac, 2026-11-16). A surface that shows ONE task reads it here
 * (useStoreTask) and re-renders only when that row changes. The object is the provider's for
 * its whole life; `latest` is the list on screen (set at commit, in a layout effect, never
 * during a render that may be thrown away), and the subscribers hear of it in the same effect,
 * before the frame paints.
 */
interface TaskRows {
  latest: readonly Task[];
  /** The list's own state beside it (useTaskListSelect), set with `latest`. */
  loading: boolean;
  error: string | null;
  indexed: readonly Task[] | null;
  byId: Map<string, Task>;
  listeners: Set<() => void>;
  /** The provider's newest value: for event handlers (update, has), never read during render. */
  store: TasksContextValue | null;
  /** Reads `store`, made once with the rows (useTaskStoreLatest). */
  latestStore: () => TasksContextValue | null;
  /** Made once with the rows, so a hook hands React the same function every render. */
  subscribe: (listener: () => void) => () => void;
  actions: TaskStoreActions;
}

/**
 * The store's writes without its rows: a hook or a panel that only WRITES (a thread acted on, a
 * Board card's phase) reads these, never the whole context, so a task write elsewhere does not
 * draw it again (2026-11-20: an open chat's panel drew once per agent status write because its
 * Threads hook read the full context for predictStatus; app-responsiveness-budget.spec.ts).
 */
export interface TaskStoreActions {
  has: (taskId: string) => boolean;
  /** Every row the store holds, on screen yet or not, for a check or a write in an event handler or
   *  an effect: the list shown waits while the person types (useHeldWhileTyping.ts), so a task
   *  missing from it is not yet a task that does not exist. Never draw from it. */
  storedTasks: () => readonly Task[];
  /** The row now, for an event handler: reading it subscribes to nothing. */
  get: (taskId: string) => Task | null;
  /** Rejects when there is no store (and, as the store's own create, when the server refuses). */
  create: TasksContextValue['create'];
  update: TasksContextValue['update'];
  setPhase: TasksContextValue['setPhase'];
  complete: TasksContextValue['complete'];
  predictStatus: TasksContextValue['predictStatus'];
  /** A worker leaves its leader (null) or joins one; nothing happens when there is no store. */
  reparentTask: TasksContextValue['reparentTask'];
  /** The store's operation error line; nothing happens when there is no store. */
  showOperationError: (msg: string) => void;
}

/** Module level on purpose: its closures hold the rows, never a render (useLeanCallback.ts). */
function makeTaskRows(tasks: readonly Task[], loading: boolean, error: string | null): TaskRows {
  const rows: TaskRows = {
    latest: tasks, loading, error, indexed: null, byId: new Map(), listeners: new Set(), store: null,
    subscribe: (listener) => { rows.listeners.add(listener); return () => { rows.listeners.delete(listener); }; },
    latestStore: () => rows.store,
    actions: {
      has: (taskId) => rowOf(rows, taskId) !== null,
      storedTasks: () => rows.store?.liveTasks() ?? rows.latest,
      get: (taskId) => rowOf(rows, taskId),
      create: (input, hooks) => (rows.store ? rows.store.create(input, hooks) : Promise.reject(new Error('No task list here'))),
      update: (id, updates) => (rows.store ? rows.store.update(id, updates) : Promise.resolve(false)),
      setPhase: (id, phase, opts) => (rows.store ? rows.store.setPhase(id, phase, opts) : Promise.resolve(false)),
      complete: (id, opts) => (rows.store ? rows.store.complete(id, opts) : Promise.resolve(false)),
      predictStatus: (id, make, opts) => (rows.store ? rows.store.predictStatus(id, make, opts) : () => {}),
      reparentTask: (id, parent, opts) => { rows.store?.reparentTask(id, parent, opts); },
      showOperationError: (msg) => { rows.store?.showOperationError(msg); },
    },
  };
  return rows;
}

const TaskRowsContext = createContext<TaskRows | null>(null);

/** Tests only: the list's provider and rows with no fetch (tests/web/task-list-select-kept.test.ts). */
export const TaskRowsProviderForTests = TaskRowsContext.Provider;
export const makeTaskRowsForTests = makeTaskRows;

function rowOf(rows: TaskRows, id: string): Task | null {
  if (rows.indexed !== rows.latest) {
    rows.byId = new Map(rows.latest.map((t) => [t.id, t] as const));
    rows.indexed = rows.latest;
  }
  return rows.byId.get(id) ?? null;
}

/** Provider that wraps useTasks() into a shared context — one fetch for all consumers. */
const taskStates = new WeakMap<Task, UserState>();
function stateOfTask(task: Task): UserState {
  let state = taskStates.get(task);
  if (state === undefined) { state = userStateOf(task); taskStates.set(task, state); }
  return state;
}

export function TasksProvider({ children }: { children: ReactNode }) {
  countRender('TasksProvider');
  const t = useTasks();

  // Feed the entity-label store (task-ref pill titles). Every mutation path
  // (REST refetch, WS events, optimistic edits) funnels into t.tasks, so this
  // one effect covers them all. The loading guard matters: the pre-fetch []
  // would otherwise wipe the registry on boot.
  useEffect(() => {
    if (!t.loading) syncEntityLabels(t.tasks);
  }, [t.tasks, t.loading]);

  // A task a message names that the list does not hold is looked up (one
  // batched call, entity-label-store.ts), and every pill on the page shows its
  // task's live status (task-pill-status.ts).
  const statesRef = useRef<{ list: ReadonlyMap<string, UserState>; fetched: Map<string, UserState> }>({ list: new Map(), fetched: new Map() });
  const pillStatus = useRef<{ refresh(): void } | null>(null);
  useEffect(() => {
    setTaskLabelFetcher(async (tokens) => {
      const rows = await fetchTasksBulk(tokens, ['title', 'project', 'org_role', 'phase', 'user_status'], { timeoutMs: 8_000 });
      return tokens.map((token, i) => {
        const row = rows[i];
        if (!row || row.error || typeof row.title !== 'string') return { token };
        statesRef.current.fetched.set(row.id, userStateOf(row as Pick<Task, 'phase' | 'user_status'>));
        return { token, task: { id: row.id, title: row.title, project: row.project, org_role: row.org_role } };
      });
    });
    const status = startTaskPillStatus(document.body, (id) => statesRef.current.list.get(id) ?? statesRef.current.fetched.get(id));
    pillStatus.current = status;
    return () => { setTaskLabelFetcher(null); status.stop(); pillStatus.current = null; };
  }, []);
  useEffect(() => {
    if (t.loading) return;
    // A task object never changes: its state is worked out once (stateOfTask), not for every task on every update.
    statesRef.current.list = new Map(t.tasks.map((task) => [task.id, stateOfTask(task)] as const));
    pillStatus.current?.refresh();
  }, [t.tasks, t.loading]);

  // Stabilize context value: useMemo prevents new object identity on every render.
  // useTasks callbacks are already stable (useCallback), so only data fields trigger
  // updates. EVERY data field must be listed — folderMeta was missing, so a folder's
  // project/parent change (create, re-parent, move to another project) reached the
  // context only when some OTHER field happened to change in the same render. `refreshing` is not
  // one of them: it has its own context (TasksRefreshingContext).
  const value = useMemo<TasksContextValue>(() => t,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t's callbacks are stable via useCallback
    [t.tasks, t.ownWrites, t.taskGroups, t.hiddenGroups, t.folderMeta, t.loading, t.completedHidden, t.error, t.operationError]);

  const rows = useState<TaskRows>(() => makeTaskRows(t.tasks, t.loading, t.error))[0];
  // Every reader of a thread's reply clock asks which handed tasks work from this list (core/org/thread-at-work.ts).
  useHandedWorkFeed(rows);
  useLayoutEffect(() => {
    rows.store = value;
  }, [rows, value]);
  // The rows take a list only once it is on screen. A list adopted in a transition (the task
  // list's fetch) is rendered next to urgent renders that still hold the old one; written during
  // render, `latest` flipped between the two, and a row read in between came and went (2026-11-26:
  // a phone session's top bar kebab mounted, vanished and mounted again while the first list
  // arrived, phone-session.spec C64).
  useLayoutEffect(() => {
    if (rows.latest === t.tasks && rows.loading === t.loading && rows.error === t.error) return;
    rows.latest = t.tasks;
    rows.loading = t.loading;
    rows.error = t.error;
    for (const listener of [...rows.listeners]) listener();
  }, [rows, t.tasks, t.loading, t.error]);

  return (
    <TaskRowsContext.Provider value={rows}>
      <TasksContext.Provider value={value}>
        <TasksRefreshingContext.Provider value={t.refreshing}>{children}</TasksRefreshingContext.Provider>
      </TasksContext.Provider>
    </TaskRowsContext.Provider>
  );
}

/** How many times a held list was let go (TasksHeldWhileAway): changes in the draw that takes the live list again. */
const HeldReleasesContext = createContext(0);

/** The count of held lists let go above this component: a list change that comes with a new count was held while its page was away. */
export function useHeldReleases(): number {
  return useContext(HeldReleasesContext);
}

/** The list a held surface draws from: the store's list and its state, as its page passes them in. */
export interface HeldList {
  tasks: TasksContextValue['tasks'];
  loading: boolean;
  loadError: string | null;
  taskGroups: TasksContextValue['taskGroups'];
  hiddenGroups: TasksContextValue['hiddenGroups'];
  folderMeta: TasksContextValue['folderMeta'];
}

const sameList = (a: HeldList, b: HeldList) => a.tasks === b.tasks && a.loading === b.loading && a.loadError === b.loadError
  && a.taskGroups === b.taskGroups && a.hiddenGroups === b.hiddenGroups && a.folderMeta === b.folderMeta;

/**
 * Home's task list (TodoPanel), held while Home is away: App.tsx keeps Home mounted behind every
 * other route, and RouteShownSignalContext says when it is away. `list` (the page's list props) and
 * the task context below are held as they stood when the page went away; once the page is on show
 * and has painted, the live ones follow as a transition, never inside the commit that shows it (the
 * page switch's budget), and not during typing: they follow when the typing ends, or with the
 * page's next own write, which shows at once here as everywhere. Until they do, the
 * list reads as refreshing (useTasksRefreshing). A list still on its first load is never held.
 *
 * Without the hold, every task write on another route (the Org page, say) draws hidden Home's whole
 * task list, TodoPanel and its rows, which is main thread time spent on a page that is not on show.
 * tests/web/home-away-holds-tasks.test.ts.
 *
 * A reader of the whole context below the list still draws for every write, held or not: React 19
 * schedules each reader of a context whose outer provider changed, past an inner provider of the
 * same context (react-dom propagateParentContextChanges). So a task row's pieces read their own
 * rows (useStoreTask, useTaskRowsSelect) and write through useTaskStoreActions
 * (tests/web/tasks-context-readers-ratchet.test.ts).
 *
 * This hold keeps Home's list only, never the page. Hidden Home's controllers act on the page's own
 * list while he is elsewhere, and a list held for minutes would make each of them wrong (the sweep
 * of 2026-12-11, before this stayed this narrow): the ask slot resets a pick it cannot find to Main
 * (AskWalnutSlot.tsx), a task located on Home opens outside the list (MainPage main:locate-task),
 * the dock skips its focus (dock:activate-task), a refused completion is never put back
 * (useColumnCompleteClose.ts), the first draft is decided from an old count, and a Cards board loads
 * the archive (useKanbanBoard.ts). Widen it only with each of those moved onto the store's rows first.
 *
 * The typing hold is another one, and wider: while he types, the store itself shows the list as it
 * was when he started (useTasks, useHeldWhileTyping.ts). That is every reader, the page and those
 * controllers too: the whole context, the store's rows (useStoreTask, the selects, the actions' get
 * and has), the pills, the labels and the handed work feed, all up to one typing burst behind (a
 * second after his last key; TYPING_HOLD_MAX_MS when he never stops). The six controllers under it
 * (read one by one, review r1 of 2026-12-18): the ask slot keeps a pick the store holds and the
 * list does not show yet; a locate reads a missing task by id and waits for the list when the task
 * is under a minute old; the dock draws from the same list it acts on; a refused write's rows show
 * at once, as the write did; the first draft is decided once, on a first load, which is never held;
 * the Cards board looks in the store's own list before it loads the archive. A check or a write
 * that must not miss what the server just wrote reads `liveTasks()` (a handler: `storedTasks()`).
 */
export function TasksHeldWhileAway({ list, children }: { list: HeldList; children: (list: HeldList) => ReactNode }) {
  const live = useContext(TasksContext);
  const refreshing = use(TasksRefreshingContext);
  const releases = useContext(HeldReleasesContext);
  const signal = useContext(RouteShownSignalContext);
  const [away, setAway] = useState(() => !!signal && !signal.shown);
  useLayoutEffect(() => {
    if (!signal) return;
    let turn = 0;
    const moved = (shown: boolean) => {
      const at = ++turn;
      if (!shown) { setAway(true); return; }
      afterPaintOrSoon(() => { if (at === turn) startTransition(() => setAway(false)); });
    };
    // Mounted in the commit that shows the page, its setter ran first: catch up either way (review r1).
    if (!signal.shown) setAway(true);
    else moved(true);
    const unwatch = signal.watch(moved);
    return () => { turn++; unwatch(); };
  }, [signal]);
  // What was drawn last; whether it is older than the live list (held); how many held ones were let
  // go; and, while it waits for his typing, the store's own-write count when that wait began.
  const [held, setHeld] = useState(() => ({ ctx: live, list, holding: false, released: 0, waitFrom: null as number | null }));
  // What was held for the page being away stays held while he types: a key drops the draw that
  // lets it go and starts it again, the list's body once more for each key (useHeldWhileTyping.ts).
  // The page's own write ends that wait: it shows with the write.
  const typing = useTyping();
  const waits = !away && typing && held.holding;
  const own = live?.ownWrites ?? 0;
  const wrote = waits && held.waitFrom !== null && held.waitFrom !== own;
  const take = !(away || (waits && !wrote)) || held.list.loading !== list.loading;
  const changed = held.ctx !== live || !sameList(held.list, list);
  const stale = !take && changed;
  // Set while rendering, as React allows: each settles in one more pass of this component alone.
  if (stale && !held.holding) setHeld((h) => ({ ...h, holding: true }));
  if (waits && held.waitFrom === null) setHeld((h) => ({ ...h, waitFrom: own }));
  if (!waits && held.waitFrom !== null) setHeld((h) => ({ ...h, waitFrom: null }));
  if (take && changed) setHeld((h) => ({ ctx: live, list, holding: false, released: h.released + Number(h.holding), waitFrom: null }));
  return (
    <TasksContext.Provider value={take ? live : held.ctx}>
      <TasksRefreshingContext.Provider value={refreshing || stale}>
        <HeldReleasesContext.Provider value={releases + held.released}>{children(take ? list : held.list)}</HeldReleasesContext.Provider>
      </TasksRefreshingContext.Provider>
    </TasksContext.Provider>
  );
}

/**
 * Consume shared tasks from TasksContext.
 * Must be used within a TasksProvider (AppShell wraps the entire app).
 */
export function useTasksContext(): TasksContextValue {
  const ctx = useContext(TasksContext);
  if (!ctx) throw new Error('useTasksContext must be used within a TasksProvider');
  return ctx;
}

/**
 * Same store, but null outside a TasksProvider (pop-out windows mount none).
 *
 * The rule this enables: inside one browser the task store is the ONLY truth
 * for a task row. A surface that shows a task reads it from here and writes
 * through the store's optimistic mutators, so every other surface (board row,
 * session header, detail pane) changes in the same frame. The REST round-trip
 * and its WS echo only confirm. A component may keep a private REST copy only
 * as the fallback for when this returns null or the row is not in the list.
 */
export function useTasksContextSafe(): TasksContextValue | null {
  return useContext(TasksContext);
}

/**
 * useTasksContextSafe only while `shown` (a menu open on screen): closed, its component neither
 * reads the store nor draws for a task write. `use` reads a context only in the renders that call
 * it, so the subscription comes and goes with `shown`. A project header's right-click menu needs
 * the rows only while it shows them; mounted in every header of the task list, the whole store drew
 * all 72 headers of the user's page weight on each task write.
 */
export function useTasksContextWhile(shown: boolean): TasksContextValue | null {
  return shown ? use(TasksContext) : null;
}

const NO_SUBSCRIPTION = () => () => {};
const NO_ROWS: readonly Task[] = [];

/**
 * The store's row for `taskId`, or null when there is no store or no row. Re-renders only
 * when that row changes (TaskRows): a task object is replaced on every change and kept
 * otherwise, so its identity is the change.
 */
export function useStoreTask(taskId: string | null | undefined): Task | null {
  const rows = useContext(TaskRowsContext);
  const read = () => (rows && taskId ? rowOf(rows, taskId) : null);
  return useSyncExternalStore(rows ? rows.subscribe : NO_SUBSCRIPTION, read, read);
}

/** The store's rows of `ids`, those it has, in that order: read by id, never by a walk of the list
 *  (a list of cards asks for each card's tasks). The same array while its rows are the same. */
export function useStoreTasks(ids: readonly string[]): readonly Task[] {
  const rows = useContext(TaskRowsContext);
  const kept = useRef<readonly Task[]>(NO_ROWS);
  const read = () => {
    const next = rows ? ids.flatMap((id) => rowOf(rows, id) ?? []) : NO_ROWS;
    const prev = kept.current;
    if (prev.length === next.length && prev.every((x, i) => x === next[i])) return prev;
    kept.current = next;
    return next;
  };
  return useSyncExternalStore(rows ? rows.subscribe : NO_SUBSCRIPTION, read, read);
}

/**
 * One value worked out from the whole list (a count, a flag), re-rendering only when it
 * changes: a select that builds a new object each time it runs draws its component on every
 * list change, so return a primitive or an object it keeps. Null outside a provider.
 *
 * `deps`: everything the select reads besides the list (as useMemo's). The answer is kept while
 * the list, its loading and error and the deps are the same: React asks for it on every draw of
 * the component, and a select that walks the whole list (8,856 tasks on the user's machine) ran
 * on every draw of every chat that holds one (2026-12-10: the working line under each chat,
 * workers-working.ts, 35 ms of one Home to Org). tests/web/task-list-select-kept.test.ts.
 */
export function useTaskListSelect<T>(
  select: (list: { tasks: readonly Task[]; loading: boolean; error: string | null }) => T,
  deps: readonly unknown[],
): T | null {
  const rows = useContext(TaskRowsContext);
  const kept = useRef<KeptSelect<T> | null>(null);
  const read = () => (rows ? readKept(kept, rows, select, deps) : null);
  return useSyncExternalStore(rows ? rows.subscribe : NO_SUBSCRIPTION, read, read);
}

/**
 * Some rows of the list (a leader's open workers), drawing again only when one of them changes: the
 * same array while its rows are the same objects (a row is replaced on every change). Empty outside
 * a provider. For a task row's own pieces, which must not read the whole context: every reader of it
 * draws for every task write anywhere (tests/web/tasks-context-readers-ratchet.test.ts).
 */
export function useTaskRowsSelect(select: (tasks: readonly Task[]) => readonly Task[], deps: readonly unknown[]): readonly Task[] {
  const rows = useContext(TaskRowsContext);
  const kept = useRef<KeptSelect<readonly Task[]> | null>(null);
  const shown = useRef<readonly Task[]>(NO_ROWS);
  const pick = ({ tasks }: { tasks: readonly Task[] }) => {
    const next = select(tasks);
    const prev = shown.current;
    if (next.length === prev.length && next.every((t, i) => t === prev[i])) return prev;
    shown.current = next.length ? next : NO_ROWS;
    return shown.current;
  };
  const read = () => (rows ? readKept(kept, rows, pick, deps) : NO_ROWS);
  return useSyncExternalStore(rows ? rows.subscribe : NO_SUBSCRIPTION, read, read);
}

export interface KeptSelect<T> { tasks: readonly Task[]; loading: boolean; error: string | null; deps: readonly unknown[]; value: T }

/** useTaskListSelect's answer: the one kept while the list, its loading and error and the deps are the same. */
export function readKept<T>(
  kept: { current: KeptSelect<T> | null },
  rows: { latest: readonly Task[]; loading: boolean; error: string | null },
  select: (list: { tasks: readonly Task[]; loading: boolean; error: string | null }) => T,
  deps: readonly unknown[],
): T {
  const k = kept.current;
  if (k && k.tasks === rows.latest && k.loading === rows.loading && k.error === rows.error && sameDeps(k.deps, deps)) return k.value;
  const value = select({ tasks: rows.latest, loading: rows.loading, error: rows.error });
  // A cache, not a mirror for handlers (committed-ref-guard.test.ts): only this function reads it,
  // and only for the same list and deps, so a render React drops leaves a right answer behind.
  const entry: KeptSelect<T> = { tasks: rows.latest, loading: rows.loading, error: rows.error, deps, value };
  kept.current = entry;
  return value;
}

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
}

/**
 * The store's writers and a row lookup for event handlers, without subscribing to the list
 * (useTasksContextSafe re-renders on every task update). Null outside a TasksProvider.
 */
export function useTaskStoreActions(): TaskStoreActions | null {
  return useContext(TaskRowsContext)?.actions ?? null;
}

const NO_STORE = (): TasksContextValue | null => null;

/**
 * The whole store as it is now, for an event handler (a menu opened, a name typed), without
 * subscribing to it: call the answer in the handler, never while drawing. A hook every project
 * header of the task list mounts (its right-click menu) took the store with useTasksContextSafe,
 * so all 72 headers of the user's page weight drew again on each task write. The same function
 * every render; it answers null outside a TasksProvider.
 */
export function useTaskStoreLatest(): () => TasksContextValue | null {
  return useContext(TaskRowsContext)?.latestStore ?? NO_STORE;
}
