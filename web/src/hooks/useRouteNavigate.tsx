/**
 * The router's own `navigate` for a path that may be relative, from a component that must not draw
 * for a move of the URL.
 *
 * `useNavigate()` resolves a relative path against the route its caller sits in (and, under the
 * hidden home page, Home's held address), and reads the router's location to do it, so its caller
 * draws on every move of the URL. `useStableNavigate()` reads none and resolves against the address
 * in the bar, which is the same for an absolute path only: a plugin slot in the layout of `/garden`
 * that asks for `settings` while `/garden/beds/3` shows would land on `/garden/beds/3/settings`,
 * not `/garden/settings`, and one in the home page while it is away behind `/org` on
 * `/org/settings`, not `/settings` (2026-12-18, review).
 *
 * Here a path is first read into the address it leads to (`resolve`), then moved to through the
 * stable navigate. An absolute path is that address already. Any other mounts a part for that one
 * call (`outlet`, which the caller renders anywhere in what it returns), drawn at once: it reads
 * the route where the caller sits, as the router's own navigate does (`useResolvedPath`), and the
 * call returns the address. So the result is the router's for every path, and nothing of the
 * route is read until a relative path is asked for.
 *
 * The reading needs the caller mounted; the move does not. A caller whose host closes as it
 * navigates (a slot in a popover, a menu, the task detail) reads the path first and moves after
 * the close, with what it read: `const to = resolve(path); close(); navigate(to)`. The router's
 * own navigate moved from a caller that was gone; a move asked through this hook in one call
 * after the close found no place left to read the path from and was dropped (2026-12-18, review).
 *
 * Call `resolve` and `navigate` from an event handler or a timer, as every caller does. Inside
 * React's own commit (an effect) the part cannot be drawn within the call, and after the caller
 * is gone there is no place to draw it: a relative path is then read against the address in the
 * bar, as the stable navigate reads it. The move is made either way.
 */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useResolvedPath, type NavigateOptions, type Path, type To } from 'react-router-dom';
import { useLeanCallback } from './useLeanCallback';
import { useStableNavigate } from './useStableNavigate';

type Relative = NavigateOptions['relative'];
interface Ask { to: To; relative?: Relative; n: number; path: Path | null }

/** Whether the route a path is asked from changes nothing of where it leads. */
export function isAbsoluteTo(to: To): boolean {
  return (typeof to === 'string' ? to : to.pathname ?? '').startsWith('/');
}

let asks = 0;

export interface RouteNavigate {
  /** Moves to `to`, read as the router's own navigate reads it from where the caller sits. The address has moved when it returns. */
  navigate: (to: To, options?: NavigateOptions) => void;
  /** `to` as the address it leads to from where the caller sits, read now; an absolute path as it came. */
  resolve: (to: To, options?: Pick<NavigateOptions, 'relative'>) => To;
  /** Rendered by the caller, anywhere in what it returns: where a relative path is read. Draws nothing. */
  outlet: ReactNode;
}

export function useRouteNavigate(): RouteNavigate {
  const stable = useStableNavigate();
  const [ask, setAsk] = useState<Ask | null>(null);
  const resolve = useLeanCallback((to: To, options?: Pick<NavigateOptions, 'relative'>): To => {
    if (isAbsoluteTo(to)) return to;
    const asked: Ask = { to, ...(options?.relative ? { relative: options.relative } : {}), n: ++asks, path: null };
    // Drawn inside this call: the part has read the route and written the path when it returns.
    flushSync(() => setAsk(asked));
    setAsk(null);
    // Not drawn (see above): the path as it came, which the stable navigate reads against the bar.
    return asked.path ?? to;
  }, []);
  const navigate = useLeanCallback((to: To, options?: NavigateOptions) => {
    stable(resolve(to, options), options);
  }, [stable, resolve]);
  return { navigate, resolve, outlet: ask ? <RouteResolveOnce key={ask.n} ask={ask} /> : null };
}

/** Reads one path with the route of the place it is mounted in, as the router's own navigate would. */
function RouteResolveOnce({ ask }: { ask: Ask }): null {
  const path = useResolvedPath(ask.to, { relative: ask.relative });
  // Written as it mounts: the ask is this one call's own, read back by the call that made it.
  useLayoutEffect(() => { ask.path = path; }, [ask, path]);
  return null;
}
