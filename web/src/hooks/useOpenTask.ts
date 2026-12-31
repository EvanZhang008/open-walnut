/**
 * THE way a click on a task reference opens that task: on the Org page, beside the node's chat in
 * Org's own columns; on every other page, Home, with the task's session open in its column (or the
 * task selected in the list when it has none). One decision, in `openTaskHere`. A task-ref
 * pill in agent text, a chip in a details popup, a thread, the Brief, a Board card, a letter, a
 * search result, an Org rail row: every one calls the function this hook returns.
 *
 * Seen 2026-11-13: a click on a task reference opened a task detail instead of going to the task's
 * session in Home, and the same fault had turned up in many places. The class of bug was a
 * task-open callback threaded
 * through props (`onTaskClick`, `onOpenTask`, `onFocusChild`, ...): each page that hosted a
 * surface picked its own action for it (a second details popup, an Org side panel, a Board
 * column), so the same chip did different things in different places. There is no such prop any
 * more; tests/web/task-ref-click-guard.test.ts fails on one.
 *
 * A window that is not the app (the browser extension's panel) has no Home of its own and hands
 * the open to its own host through TaskOpenerContext; only web/src/popout/ may provide it.
 */
import { createContext, useContext, useEffect } from 'react';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { openTaskHere, PAGE_OPEN_EVENT, TASK_OPEN_EVENT, type OpenTaskOptions } from '@/utils/open-session';

export type { OpenTaskOptions };
export type OpenTask = (taskId: string, opts?: OpenTaskOptions) => void;

/** A non-app window's own way to Home (the extension panel). Provided only under web/src/popout/. */
export const TaskOpenerContext = createContext<OpenTask | null>(null);

/**
 * A layer over the page (a dialog, a sheet, a details popup a component keeps itself) closes when a
 * task opens from anywhere, a pill inside it included: the task is what the person asked to see,
 * and the page under the layer is where it opens. `openTaskHere` sends TASK_OPEN_EVENT. A link a
 * plugin opens (plugins/LinkCaptureHost.tsx) is the same case: it sends PAGE_OPEN_EVENT.
 */
export function useYieldsToTaskOpen(close: () => void, active = true): void {
  useEffect(() => {
    if (!active) return;
    // Called bare: a close that takes an optional argument must not read the event as one.
    const onOpen = () => close();
    const events = [TASK_OPEN_EVENT, PAGE_OPEN_EVENT];
    for (const name of events) window.addEventListener(name, onOpen);
    return () => { for (const name of events) window.removeEventListener(name, onOpen); };
  }, [close, active]);
}

/** Stable: one identity for the component's life, so memoized children keep theirs. */
export function useOpenTask(): OpenTask {
  const navigate = useStableNavigate();
  const host = useContext(TaskOpenerContext);
  // Lean: runs the latest render's navigate and host, holds no render alive.
  return useLeanCallback((taskId: string, opts?: OpenTaskOptions) => {
    if (host) host(taskId, opts);
    else openTaskHere(taskId, navigate, opts);
  }, []);
}
