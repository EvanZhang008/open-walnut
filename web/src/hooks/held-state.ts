import { useRef, useState, type MutableRefObject } from 'react';
import { useLeanCallback } from './useLeanCallback';

/**
 * State a hook's own async work reads back through a ref: a read's answer writes it and the next
 * read builds on it. The setter writes the ref at once and the state for the next render, so code
 * that runs between a write and its render (a read an effect of the commit before starts, a later
 * answer) reads what was written.
 *
 * A ref mirrored at render (`ref.current = value` in the hook's body) lags its setter until that
 * render. 2026-12-17, useSessionHistory: a read's answer wrote the rows and the cursor; the next
 * read started before the rows were drawn, so it named the new cursor with the anchor of the rows
 * before, the server sent those rows again, the overlap rebuilt the whole history, and a Codex
 * retry notice's revision read never went out (tests/e2e/browser/codex-stream-retry.spec.ts).
 * Guard: tests/web/held-state-guard.test.ts.
 *
 * `keep(held, next)` picks what is stored (keepEqual keeps the rows equal to the ones held). Never
 * read the ref during render for what the page shows: it can be ahead of the render.
 */
export function useHeldState<T>(initial: T, keep?: (held: T, next: T) => T): [T, MutableRefObject<T>, (next: T) => void] {
  const [value, setValue] = useState<T>(initial);
  const ref = useRef<T>(initial);
  const set = useLeanCallback((next: T) => {
    const kept = keep ? keep(ref.current, next) : next;
    ref.current = kept;
    setValue(() => kept);
  }, []);
  return [value, ref, set];
}
