/** The same JSON: a re-read that brought nothing new keeps the held object, so nothing redraws
 *  (2026-11-16, task 9bceb9f2: each re-read of a chat's session record redrew its panel). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `prev` when `next` is the same JSON (a re-read that brought nothing new): set as state, nothing draws. */
export function keptJson<T>(prev: T, next: T): T {
  return sameJson(prev, next) ? prev : next;
}

/** `prev` when it is already empty, else a new empty list: clearing an empty list draws nothing. */
export function keptEmpty<T>(prev: T[]): T[] {
  return prev.length === 0 ? prev : [];
}
