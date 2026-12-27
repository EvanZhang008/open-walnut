import { isFrozenList } from '../lib/frozen-list.js';

const idMaps = new WeakMap<readonly object[], ReadonlyMap<string, unknown>>();

/**
 * A part of the board by id. It answers from the board's own places (`pos`, one map per board shape) and
 * two bytes per board row, where a Map of the part held about 60 per row: every node with Threads reads
 * its own part (task-tree-index.ts treeAroundTasks), nearly the whole area each (2026-12-26: about 100
 * such maps and the indexes made from them were 70 MB of the server's heap). It holds its own rows and
 * never the board: a kept view keeps its part for minutes, and would keep every old board with it.
 */
export class PartById<T extends { id: string }> implements ReadonlyMap<string, T> {
  /** By place in the board: where the task stands in `rows`, from 1 (0: not in the part). */
  private readonly slots: Uint16Array | Uint32Array;
  constructor(private readonly rows: readonly T[], at: Int32Array, private readonly pos: ReadonlyMap<string, number>) {
    this.slots = rows.length < 0xffff ? new Uint16Array(pos.size) : new Uint32Array(pos.size);
    for (let i = 0; i < at.length; i++) this.slots[at[i]!] = i + 1;
  }
  /** Where the task stands in the part (-1: not in it). */
  placeOf(id: string): number { const p = this.pos.get(id); return p === undefined ? -1 : this.slots[p]! - 1; }
  get size(): number { return this.rows.length; }
  has(id: string): boolean { return this.placeOf(id) >= 0; }
  get(id: string): T | undefined { return this.rows[this.placeOf(id)]; }
  *entries(): MapIterator<[string, T]> { for (const t of this.rows) yield [t.id, t]; }
  *keys(): MapIterator<string> { for (const t of this.rows) yield t.id; }
  values(): MapIterator<T> { return this.rows.values(); }
  [Symbol.iterator](): MapIterator<[string, T]> { return this.entries(); }
  forEach(fn: (value: T, key: string, map: ReadonlyMap<string, T>) => void, self?: unknown): void { for (const t of this.rows) fn.call(self, t, t.id, this); }
}

const parts = new WeakMap<readonly object[], { at: Int32Array; pos: ReadonlyMap<string, number> }>();
/** Makes a PartById what tasksByIdOf answers for `rows`, a sealed list of the rows at the places `at` of a
 *  board of `boardRows` rows. Built when first asked for. A board with one id twice (`pos` has one place
 *  for both) keeps the plain map. */
export function keepPartOf(rows: readonly { id: string }[], at: Int32Array, pos: ReadonlyMap<string, number>, boardRows: number): void {
  if (pos.size === boardRows) parts.set(rows, { at, pos });
}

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
  const part = parts.get(everything);
  if (part) {
    const byId = new PartById(everything, part.at, part.pos);
    idMaps.set(everything, byId);
    parts.delete(everything);
    return byId;
  }
  const byId = new Map<string, T>();
  // A loop, not map(): the pairs were more garbage than the map itself.
  for (const t of everything) byId.set(t.id, t);
  if (isFrozenList(everything)) idMaps.set(everything, byId);
  return byId;
}
