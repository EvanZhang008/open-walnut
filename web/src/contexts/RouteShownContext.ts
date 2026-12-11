import { createContext, useLayoutEffect, useState } from 'react';

/**
 * Whether the page this subtree belongs to is on show. App.tsx keeps the home
 * page mounted behind every other route and hides it, so its panels stay alive
 * while the person is elsewhere; inside it this is false off Home. Everything
 * else is always on show: null there (the default) says "not in the home page".
 */
export const RouteShownContext = createContext<boolean | null>(null);

/**
 * The same, read and watched without a render: for code that must only stop reading while its page
 * is away and act once it shows again, in a component that must not draw for it (2026-12-10: the
 * task list's scroll keeper read the context, so every Home to Org and back drew the whole list
 * again, org-home-redraw-budget.spec.ts). Its value is the page as last committed; null outside the
 * home page.
 */
export interface RouteShownSignal {
  readonly shown: boolean;
  /** Called with each change, once the page is shown or hidden on screen; returns the unwatch. */
  watch(fn: (shown: boolean) => void): () => void;
}

export const RouteShownSignalContext = createContext<RouteShownSignal | null>(null);

/** Whether the page is on show, as last committed; null (not in the home page) always is. */
export function isShown(signal: RouteShownSignal | null): boolean {
  return signal?.shown !== false;
}

/**
 * Runs `start` while the page is on show: now when it is, and again each time it shows. The stop it
 * returns runs each time the page hides, and in the cleanup this returns (an effect's): for an effect
 * that must not run while its page is away, in a component that must not draw for it (2026-12-11:
 * the chat history read the context, so every move to and from Home drew every row of a big chat
 * again, 108 ms a return). `afterCommit`: a flip acts a task later, as a passive effect did: a
 * layout read sees the page as its commit left it, and state set draws after that commit, never in it.
 */
export function whileShown(signal: RouteShownSignal | null, start: () => (() => void) | void, { afterCommit = false } = {}): () => void {
  let running = false;
  let stop: (() => void) | void;
  const apply = (shown: boolean) => {
    if (shown === running) return;
    running = shown;
    if (shown) { stop = start(); return; }
    const s = stop;
    stop = undefined;
    s?.();
  };
  apply(isShown(signal));
  if (!signal) return () => apply(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hid = false;
  const unwatch = signal.watch((shown) => {
    if (!afterCommit) { apply(shown); return; }
    // The page as it stands then: a show and a hide in one task do nothing. A hide and a show start
    // it again, as the two passive effects did: what was held back for the hide waits for a start.
    if (!shown) hid = true;
    timer ??= setTimeout(() => {
      timer = undefined;
      if (hid && running && signal.shown) apply(false);
      hid = false;
      apply(signal.shown);
    }, 0);
  });
  return () => { unwatch(); clearTimeout(timer); apply(false); };
}

/** Whether a page is on show, as a hook takes it: a value its caller draws for, or the page's
 *  signal, watched without a draw (null: not in the home page, always shown). */
export type ShownSource = boolean | RouteShownSignal | null;

/** `source` as a signal: a value is moved in the caller's commit, before its passive effects. */
export function useShownSignal(source: ShownSource): RouteShownSignal {
  const own = useRouteShownSignal(source !== false);
  useLayoutEffect(() => { if (typeof source === 'boolean') own.set(source); }, [own, source]);
  return source !== null && typeof source === 'object' ? source : own;
}

interface OwnedSignal extends RouteShownSignal { set(shown: boolean): void }

/** The owner's signal (App.tsx): one object for the page's life, so a reader never draws for it. */
export function useRouteShownSignal(shown: boolean): OwnedSignal {
  const [signal] = useState(() => {
    const watchers = new Set<(shown: boolean) => void>();
    const s: OwnedSignal = {
      shown,
      watch(fn) {
        watchers.add(fn);
        return () => { watchers.delete(fn); };
      },
      set(next) {
        if (s.shown === next) return;
        (s as { shown: boolean }).shown = next;
        // A watcher runs in App's layout effect, outside the error boundary of the column it serves:
        // its error is thrown again on its own, so the page stays up and the rest still hear the change.
        for (const fn of [...watchers]) {
          try { fn(next); } catch (e) { queueMicrotask(() => { throw e; }); }
        }
      },
    };
    return s;
  });
  return signal;
}

/**
 * Moves the signal in the commit that shows or hides the page. Rendered BEFORE the page it speaks
 * for, as its sibling: React runs a commit's layout effects in tree order, so the page's own layout
 * effects already read the new value (a keeper's layout read of a page just hidden, a jump made on
 * a page just shown). The page's class is on the DOM by then (the mutation phase comes first).
 */
export function RouteShownSignalSetter({ signal, shown }: { signal: OwnedSignal; shown: boolean }): null {
  useLayoutEffect(() => { signal.set(shown); }, [signal, shown]);
  return null;
}
