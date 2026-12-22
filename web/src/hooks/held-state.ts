import { useRef, useState, type MutableRefObject } from 'react';
import { useLeanCallback } from './useLeanCallback';

/**
 * State a hook's own async work reads back through a ref: a read's answer writes it and the next
 * read builds on it. The setter writes the ref at once and the state for the next render, so code
 * that runs between a write and its render (a read an effect of the commit before starts, a later
 * answer) reads what was written.
 *
 * A ref mirrored at render (`ref.current = value` in the hook's body, or in an effect) lags its
 * setter until that render. 2026-12-17, useSessionHistory, found in a trace of
 * tests/e2e/browser/codex-stream-retry.spec.ts (whose own red was its selector, a separate cause):
 * a read's answer wrote the cursor at once and the rows through the state; a read started before
 * the rows were drawn named the new cursor with the anchor of the rows before, the server sent
 * those rows again, the overlap rebuilt the whole history, and the held unsettled row's revise id
 * was not asked. Tests: tests/web/history-read-before-render.test.ts (the race),
 * tests/web/held-state-guard.test.ts (the class).
 *
 * `keep(held, next)` picks what is stored (keepEqual keeps the rows equal to the ones held). Never
 * read the ref during render for what the page shows: it can be ahead of the render. `initial` is
 * a value or, as for React's own state, a function that works it out once.
 *
 * A write of the value held does nothing. React starts no render for a setter called with the
 * value its state holds, but it keeps the call in the hook's queue with the priority it was made
 * at; the component's next render at another priority passes over the call, and React then runs
 * the component once more for that call alone (react-dom: dispatchSetStateInternal queues an equal
 * update all the same, and updateReducerImpl marks the fiber with the lane of every update it
 * passes over). The hook knows the value last written, so it can tell (2026-12-22, read on a chat
 * panel as it mounts; tests/web/held-state.test.ts).
 */
export function useHeldState<T>(initial: T | (() => T), keep?: (held: T, next: T) => T): [T, MutableRefObject<T>, (next: T) => void] {
  const [value, setValue] = useState<T>(initial);
  // What the state starts with, a lazy start worked out by React once: a ref reads its argument at mount alone.
  const ref = useRef<T>(value);
  const set = useLeanCallback((next: T) => {
    const kept = keep ? keep(ref.current, next) : next;
    if (Object.is(kept, ref.current)) return;
    ref.current = kept;
    setValue(() => kept);
  }, []);
  return [value, ref, set];
}
