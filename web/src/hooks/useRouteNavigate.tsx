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
 * Here an absolute path goes through the stable navigate. Any other path mounts a part for that
 * one call (`outlet`, which the caller renders anywhere in what it returns), drawn at once: it
 * reads `useNavigate()` where the caller sits and makes the move before the call returns, as the
 * router's own does. So the result is the router's for every path, and nothing of the route is
 * read until a relative path is asked for.
 */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, type NavigateOptions, type To } from 'react-router-dom';
import { useLeanCallback } from './useLeanCallback';
import { useStableNavigate } from './useStableNavigate';

interface Ask { to: To; options?: NavigateOptions; n: number; made: boolean }

/** Whether the route a path is asked from changes nothing of where it leads. */
export function isAbsoluteTo(to: To): boolean {
  return (typeof to === 'string' ? to : to.pathname ?? '').startsWith('/');
}

let asks = 0;

export function useRouteNavigate(): { navigate: (to: To, options?: NavigateOptions) => void; outlet: ReactNode } {
  const stable = useStableNavigate();
  const [ask, setAsk] = useState<Ask | null>(null);
  const navigate = useLeanCallback((to: To, options?: NavigateOptions) => {
    if (isAbsoluteTo(to)) { stable(to, options); return; }
    // Drawn and run inside this call: the address has moved when it returns.
    flushSync(() => setAsk({ to, ...(options ? { options } : {}), n: ++asks, made: false }));
  }, [stable]);
  const done = useLeanCallback(() => setAsk(null), []);
  return { navigate, outlet: ask ? <RouteNavigateOnce key={ask.n} ask={ask} done={done} /> : null };
}

/** Makes one move with the router's navigate of the place it is mounted in, then goes. */
function RouteNavigateOnce({ ask, done }: { ask: Ask; done: () => void }): null {
  const navigate = useNavigate();
  useLayoutEffect(() => {
    // Once: StrictMode runs an effect twice, and the navigate is new after its own move.
    if (ask.made) return;
    ask.made = true;
    navigate(ask.to, ask.options);
    done();
  }, [ask, navigate, done]);
  return null;
}
