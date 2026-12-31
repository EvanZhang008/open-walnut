import { useEffect, useRef, type DependencyList } from 'react';

/**
 * `useEffect` for a dep that a draw can change by itself: one kept in a ref while drawing (useSameSet, a "last seen"), or read
 * then from the clock, the DOM or a module's variable.
 *
 * React drops a draw whose props and state all came out as they were, its effects with it, but keeps the deps that draw noted.
 * The next draw's deps are then the same as the dropped one's, so `useEffect` never runs for the change: a list of cards that need
 * the reader went from 36 to 35 in such a draw, and the tab beside it said 36 until the list changed again (2026-12-31, 7 of 301
 * presses). Here the deps are compared after each draw that reached the page, with those the effect last ran for, so a change made
 * in a dropped draw is told at the next one that is not.
 *
 * As useEffect: `effect` is the committed draw's, what it returned runs before the next one and when the component goes. A dep that
 * comes from props and state alone needs none of this. tests/web/kept-value-effect-guard.test.ts fails on what useSameSet, useSameByKey
 * or useSameOrder hands back in the deps of a plain effect.
 */
export function useCommittedEffect(effect: () => void | (() => void), deps: DependencyList): void {
  const ran = useRef<{ deps: DependencyList; stop: void | (() => void) } | null>(null);
  useEffect(() => {
    const was = ran.current;
    if (was && was.deps.length === deps.length && deps.every((d, i) => Object.is(d, was.deps[i]))) return;
    was?.stop?.();
    ran.current = { deps, stop: undefined };
    ran.current.stop = effect();
  });
  useEffect(() => () => { ran.current?.stop?.(); ran.current = null; }, []);
}
