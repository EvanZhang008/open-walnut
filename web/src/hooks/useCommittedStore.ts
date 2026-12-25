import { useLayoutEffect, useState } from 'react';

/** A value that changes, read where it is needed: `get` as of the last commit, `subscribe` for who draws from it. */
export interface CommittedStore<T> { get: () => T; subscribe: (fn: () => void) => () => void }

/**
 * `value` as a store that stays the same object, told each new value in the layout phase of the commit
 * that made it. For a context whose value is new at every update while each reader needs a part of it, or
 * needs it only at times: the store goes in the context, and a reader draws only when what it reads changed
 * (`useSyncExternalStore(store.subscribe, () => part of store.get())`). A handler reads `get()` when it runs.
 */
export function useCommittedStore<T>(value: T): CommittedStore<T> {
  const [box] = useState(() => committedStore(value));
  useLayoutEffect(() => { box.set(value); }, [box, value]);
  return box.store;
}

/** Built here, so it holds no render of the component that keeps it (useLeanCallback.ts). */
function committedStore<T>(first: T): { store: CommittedStore<T>; set: (next: T) => void } {
  let now = first;
  const subs = new Set<() => void>();
  return {
    store: { get: () => now, subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; } },
    set: (next) => { if (Object.is(next, now)) return; now = next; for (const fn of [...subs]) fn(); },
  };
}
