import { isFrozenList } from '../lib/frozen-list.js';

const idMaps = new WeakMap<readonly object[], ReadonlyMap<string, unknown>>();

/**
 * The list's tasks by id (the last of two with one id). A frozen list, as the store hands out after
 * every task write, has one map that all its readers share: each reader's own map of 9,400 tasks was
 * most of what a write left as garbage (2026-12-23). A list that can still change gets a map of its
 * own, as it is now. Never edit what it returns; tests/core/board-id-map-ratchet.test.ts keeps new
 * readers from making their own.
 */
export function tasksByIdOf<T extends { id: string }>(everything: readonly T[]): ReadonlyMap<string, T> {
  // Kept under the list itself, so what is there is a map of this list's own rows.
  const kept = idMaps.get(everything) as ReadonlyMap<string, T> | undefined;
  if (kept) return kept;
  const byId = new Map<string, T>();
  // A loop, not map(): the pairs were more garbage than the map itself.
  for (const t of everything) byId.set(t.id, t);
  if (isFrozenList(everything)) idMaps.set(everything, byId);
  return byId;
}
