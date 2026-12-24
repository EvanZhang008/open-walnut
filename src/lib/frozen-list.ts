/**
 * Whether a list is frozen, asked once per list. Bun's Object.isFrozen walks every element of a
 * frozen array (4 ms for 9,000 rows on a Linux dev box, 2026-12-22; the same array not frozen, under
 * a microsecond), and the store's frozen task list (task-manager.ts taskStoreSnapshot) is asked on
 * every status pass and every tree read. A frozen object can never be unfrozen, so a yes is kept;
 * a no is never kept (the list may be frozen later). A list sealedList handed out is a yes too.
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

/**
 * Hands out a list nobody edits any more, without paying Object.freeze for it: Bun changes how a
 * frozen array is stored (1.4 ms for 9,500 rows on the Mac, 2026-12-24, and each later walk 5 times
 * slower), and a list made per node on every new task list paid it hundreds of times in one hold.
 * isFrozenList answers yes for it. Under tests it is really frozen, so a reader that edits one throws there.
 */
export function sealedList<T>(list: T[]): readonly T[] {
  if (process.env.VITEST) Object.freeze(list);
  frozenLists.add(list);
  return list;
}
