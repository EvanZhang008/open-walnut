/**
 * What a view that needs the session's task (Threads, Board) does while that task is not in
 * hand, so the column beside the chat never stands empty.
 *
 * A panel keeps its view per place (panel-view.ts) and shows it again after a reload. Threads
 * and Board draw from the session's task, which the page learns in two reads: the session's
 * record names it, then the board's list or the task's own record brings it. Until both are in
 * the view had nothing to draw and nothing said so: 2026-12-18, on a copy of the user's data,
 * a panel reopened on its Threads view showed a blank column beside the chat for over 16 s. A
 * failed read of the task was never tried again, so the column could stay blank for good.
 *
 * Every other view draws from the session alone and brings its own states: null here.
 */
import type { SessionSplitView } from './sessionSplitView';

/** draws: its pane; waits: a read is on its way; failed: a read gave up (Retry); closes: it can never draw here. */
export type TaskViewState = 'draws' | 'waits' | 'failed' | 'closes';

export interface TaskViewFacts {
  view: SessionSplitView | null;
  /** The session's record: on its way, read, or not readable. */
  record: 'reading' | 'read' | 'failed';
  /** The record names a task. */
  namesTask: boolean;
  /** The task itself (from the board's list or its own record): in hand, on its way, every try failed, or no such task (deleted). */
  task: 'read' | 'reading' | 'failed' | 'gone';
  /** Threads: the task keeps them, or their turn-on is on its way. */
  threadsKept: boolean;
  /** Threads: the page knows whether Threads are on at all (a first load reads them off until its config answers). */
  threadsKnown: boolean;
}

/** The views that draw from the session's task. */
export const TASK_VIEWS: readonly SessionSplitView[] = ['threads', 'board'];

export function taskViewState(f: TaskViewFacts): TaskViewState | null {
  if (f.view !== 'threads' && f.view !== 'board') return null;
  // No task named: by the fresh read, a session with no task has neither view, and one kept from
  // an earlier visit closes. A kept copy of the record may be a step behind, so it closes nothing
  // (and one that names the task is enough to go on with).
  if (!f.namesTask) return f.record === 'reading' ? 'waits' : f.record === 'failed' ? 'failed' : 'closes';
  // Board reads its page by the task's id alone (TaskBoardPane).
  if (f.view === 'board') return 'draws';
  if (f.task === 'reading') return 'waits';
  if (f.task === 'failed') return 'failed';
  // The task the record names is no more: nothing to wait for, and no Retry could bring it.
  if (f.task === 'gone') return 'closes';
  if (f.threadsKept) return 'draws';
  return f.threadsKnown ? 'closes' : 'waits';
}

/** What the column says while it waits: for the task a view draws from, or for the code of the view `name`. */
export const viewLoadingTitle = (name: string, waitsFor: 'task' | 'code'): string => (waitsFor === 'code' ? `Loading ${name}…` : 'Loading this task…');

/** The waits between tries of a task read that failed. */
export const TASK_READ_RETRY_MS: readonly number[] = [1000, 2000, 4000];

/** The server has no such task (a 404): asking again changes nothing. */
export const taskIsGone = (err: unknown): boolean => (err as { status?: unknown } | null)?.status === 404;

/**
 * Read a task's record, again after each of TASK_READ_RETRY_MS while the read fails. `onTask`
 * hears the record; `onFailed` hears that every try failed, or at once that there is no such
 * task (`gone`). Returns the stop: nothing is heard after it.
 */
export function readTaskRecord<T>(
  read: () => Promise<T>,
  onTask: (task: T) => void,
  onFailed: (err: unknown, gone: boolean) => void,
  wait: (fn: () => void, ms: number) => unknown = setTimeout,
  unwait: (timer: unknown) => void = (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
): () => void {
  let stopped = false;
  let timer: unknown;
  const attempt = (n: number): void => {
    read().then(
      (task) => { if (!stopped) onTask(task); },
      (err) => {
        if (stopped) return;
        const gone = taskIsGone(err);
        const ms = TASK_READ_RETRY_MS[n];
        if (gone || ms === undefined) { onFailed(err, gone); return; }
        timer = wait(() => { if (!stopped) attempt(n + 1); }, ms);
      },
    );
  };
  attempt(0);
  return () => { stopped = true; if (timer !== undefined) unwait(timer); };
}
