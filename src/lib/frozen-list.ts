/**
 * Whether a list is frozen, asked once per list. Bun's Object.isFrozen walks every element of a
 * frozen array (4 ms for 9,000 rows on a Linux dev box, 2026-12-22; the same array not frozen, under
 * a microsecond), and the store's frozen task list (task-manager.ts taskStoreSnapshot) is asked on
 * every status pass and every tree read. A frozen object can never be unfrozen, so a yes is kept;
 * a no is never kept (the list may be frozen later).
 */
const frozenLists = new WeakSet<readonly unknown[]>();

/** Object.isFrozen(list), kept for a list found frozen. Anything not an object answers as Object.isFrozen does (true), never throws. */
export function isFrozenList(list: readonly unknown[]): boolean {
  if (typeof list !== 'object' || list === null) return Object.isFrozen(list);
  if (frozenLists.has(list)) return true;
  if (!Object.isFrozen(list)) return false;
  frozenLists.add(list);
  return true;
}
