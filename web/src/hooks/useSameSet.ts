import { useRef } from 'react';

/** True when both sets hold exactly the same members. */
export function sameMembers<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/**
 * The set a render computed, or the one the last render returned when it holds the same
 * members. A set derived from a list (open column ids, the projects the tasks name) is a new
 * object on every recompute; handed to a memo'd component or an effect's deps, that alone
 * re-ran them. On Home it re-drew the whole task list for every task update
 * and every column change, Cmd+N included (2026-11-16, task 9bceb9f2).
 */
export function useSameSet<S extends ReadonlySet<unknown>>(next: S): S {
  const kept = useRef(next);
  if (kept.current !== next && !sameMembers(kept.current, next)) kept.current = next;
  return kept.current;
}

/**
 * The value a render computed, or the one the last render returned when both have the same
 * `key`: for a value rebuilt on every draw whose meaning a short key states (a list of ids). A
 * memo'd callback or an effect keyed on it then runs only when the key changes. The composer's
 * controls row re-measured itself in a layout effect on every draw of its panel, because the
 * panel builds the controls array anew each time, and so forced, inside the send's commit, the
 * style and layout everything else in that commit needed (2026-11-29, ComposerControlsBar.tsx).
 */
export function useSameByKey<T>(next: T, key: string): T {
  const kept = useRef({ key, value: next });
  if (kept.current.key !== key) kept.current = { key, value: next };
  return kept.current.value;
}

/** True when both lists hold the same items in the same order. */
export function sameOrder<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The list a render computed, or the one the last render returned when it holds the same items
 * in the same order: for a list of ids derived from the tasks, a new array each time the tasks
 * change and often on every draw. An item added, one removed or a new order hands on the new
 * array (components/common/SameOrderSortableContext.tsx).
 */
export function useSameOrder<L extends readonly unknown[]>(next: L): L {
  const kept = useRef(next);
  if (kept.current !== next && !sameOrder(kept.current, next)) kept.current = next;
  return kept.current;
}
