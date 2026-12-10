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
        for (const fn of [...watchers]) fn(next);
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
