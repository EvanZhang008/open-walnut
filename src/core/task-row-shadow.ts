/**
 * The row shadow: what lets a whole-store write (task-manager.ts writeStore) write only the rows
 * that changed.
 *
 * writeStore takes a whole-store snapshot, so without this it re-INSERTs every task on every edit
 * (O(all tasks) per one-field change). The shadow records, for the last snapshot persisted, each
 * row's bound column values (its fingerprint) AND the row order, letting writeStore skip untouched rows.
 *
 * ORDER IS PART OF THE STATE, not just content. `store.tasks` array order is persisted implicitly as
 * SQLite rowid order: INSERT OR REPLACE deletes and re-inserts a row, giving it a fresh (highest)
 * rowid, and readStore() does a bare `SELECT * FROM tasks`. That's how reorderTasks() works: it
 * PERMUTES array slots without changing any field, so a content-only diff would see zero changes and
 * silently drop the reorder. Hence: any permutation of surviving rows forces a full ordered rewrite;
 * only removals and appends at the end (deleteTask, addTask) stay incremental. A row written in place
 * keeps its rowid (writeStore's upsert).
 *
 * Trust boundary: `PRAGMA data_version` changes when ANOTHER connection commits (our own commits
 * don't bump it), so a mismatch means someone else wrote the DB and the shadow may be stale: the
 * write reads the rows as stored and uses them as the shadow (shadowFromStoredRows), then re-seeds.
 * A stale shadow is a performance question, never a correctness one.
 *
 * The shadow's state (the committed one, its data_version, the one a transaction stages) stays in
 * task-manager.ts, next to the cache it describes; this module holds what is computed from it, and
 * the judgement a write makes with the frozen cache (task-cache-rows.ts) before its transaction.
 */
import { log } from '../logging/index.js';
import { noteRowJudgedUnchangedDiffered } from './blocking-calls.js';
import { dbGeneration, rowToTask, taskToFullRow, TASK_COLUMNS } from './task-db.js';
import { encodesAsStored, unchangedFingerprint, sameShallow, sourceOf, storedFingerprint, noteStoredFingerprint, cachedCopyOf, verifySkippedRows, type RowFingerprint } from './task-cache-rows.js';
import type { Task } from './types.js';

export type { RowFingerprint };

export interface RowShadow {
  /** taskId → bound column values as last persisted, in INSERT_COLS order. */
  fingerprints: Map<string, RowFingerprint>;
  /** Row order as last persisted (== SQLite rowid order). */
  order: string[];
}

/**
 * What a transaction stages, published only on commit: a whole new shadow, or what a write in place
 * changed, applied to the committed shadow it was judged against.
 */
export type PendingRowShadow = RowShadow | { patchOf: RowShadow; changes: Map<string, RowFingerprint>; ids: IdChange };

/** Every column writeStore binds, in bind order. `payload` is the spill column. */
export const INSERT_COLS: readonly string[] = [...TASK_COLUMNS, 'payload'];

/**
 * The bound values of one row, in INSERT_COLS order. Kept as an ARRAY and compared element-wise,
 * never joined into one JSON string: the joined form re-serialized every note on the board on every
 * whole-store write (measured 19.4MB of throwaway strings per write at 6.5k tasks, 160-320ms on the
 * event loop), and an unchanged `note` compares by pointer here because the task object still holds
 * the very string that was read.
 */
export function rowFingerprint(task: Task): RowFingerprint {
  const partial = taskToFullRow(task);
  const values = new Array<unknown>(INSERT_COLS.length);
  for (let i = 0; i < INSERT_COLS.length; i++) {
    const v = partial[INSERT_COLS[i]];
    values[i] = v === undefined ? null : v;
  }
  return values;
}

/** A stored row's values in INSERT_COLS order, as a fingerprint built from its task would bind them. */
export function storedRowFingerprint(row: Record<string, unknown>): RowFingerprint {
  const values = new Array<unknown>(INSERT_COLS.length);
  for (let i = 0; i < INSERT_COLS.length; i++) {
    const v = row[INSERT_COLS[i]];
    values[i] = v === undefined ? null : v;
  }
  return values;
}

export function sameFingerprint(a: RowFingerprint | undefined, b: RowFingerprint): boolean {
  if (a === b) return true;
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function boundRow(fingerprint: RowFingerprint): Record<string, unknown> {
  const bound: Record<string, unknown> = {};
  for (let i = 0; i < INSERT_COLS.length; i++) bound[INSERT_COLS[i]] = fingerprint[i];
  return bound;
}

/** The fingerprint a stored row's values read back as: decoded, then encoded again. */
function encodeStored(prev: RowFingerprint): RowFingerprint {
  return rowFingerprint(rowToTask(boundRow(prev) as Record<string, any>));
}

type SqliteHandle = Pick<import('../lib/sqlite.js').Database, 'pragma'>;

/**
 * The version the cache and the shadow are trusted at: which open of the database (a reopened
 * handle starts its own `data_version` count, so a match across opens means nothing) and
 * `PRAGMA data_version`.
 */
export function readDataVersion(handle: SqliteHandle): string | null {
  try {
    return `${dbGeneration()}:${handle.pragma('data_version', { simple: true }) as number}`;
  } catch {
    return null; // pragma unavailable: behave as if un-shadowed (full rewrite)
  }
}

/**
 * The shadow of the rows as stored (`SELECT * ... ORDER BY rowid`, read in the writing transaction,
 * or the rows a load read): each row's column values in INSERT_COLS order, as a fingerprint built
 * from the task would bind them. A value that reads back in another form than it was bound only
 * makes its row look changed, so the worst a mismatch costs is a write, never a lost one.
 */
export function shadowFromStoredRows(rows: Iterable<Record<string, unknown>>): RowShadow {
  const fingerprints = new Map<string, RowFingerprint>();
  const order: string[] = [];
  for (const row of rows) {
    const id = String(row.id);
    fingerprints.set(id, storedRowFingerprint(row));
    order.push(id);
  }
  return { fingerprints, order };
}

/**
 * True when `nextIds` keeps the shadow's relative order for every row that still exists, i.e. the
 * change is only removals and/or appends at the end. In that case surviving rows keep their rowid
 * ordering and need no positional rewrite. A genuine permutation (reorderTasks) returns false: the
 * caller does a full rewrite.
 */
export function preservesShadowOrder(shadow: RowShadow, nextIds: string[]): boolean {
  // The usual write: the same ids in the same order (no Set of every id).
  if (shadow.order.length <= nextIds.length && shadow.order.every((id, i) => nextIds[i] === id)) return true;
  const nextSet = new Set(nextIds);
  const survivors = shadow.order.filter((id) => nextSet.has(id));
  // survivors must be a PREFIX of nextIds (anything past it is newly appended).
  if (survivors.length > nextIds.length) return false;
  for (let i = 0; i < survivors.length; i++) {
    if (nextIds[i] !== survivors[i]) return false;
  }
  return true;
}

/** The store's tasks are these ids in this order. */
export function sameIdsAs(ids: readonly string[], tasks: readonly Task[]): boolean {
  if (ids.length !== tasks.length) return false;
  for (let i = 0; i < ids.length; i++) if (tasks[i]?.id !== ids[i]) return false;
  return true;
}

/** How a store's ids differ from the shadow's order when the rows keep their order: rows gone, and new rows at the end. */
export interface IdChange {
  removed: string[];
  appended: string[];
}

const NO_ID_CHANGE: IdChange = Object.freeze({ removed: [], appended: [] }) as unknown as IdChange;

export function noIdChange(ids: IdChange): boolean {
  return ids.removed.length === 0 && ids.appended.length === 0;
}

/**
 * The rows `tasks` removes from the shadow's order and the new ones it appends, when that is all it
 * does (addTask, deleteTask); null for anything else (a permutation, a row moved to the end, a
 * duplicate or malformed entry), which the write handles by its full path. One walk of both lists,
 * with no Set of every id: a write that adds or deletes one task then touches only its row.
 */
export function idChangeOf(shadow: RowShadow, tasks: readonly Task[]): IdChange | null {
  const { order, fingerprints } = shadow;
  if (sameIdsAs(order, tasks)) return NO_ID_CHANGE;
  const removed: string[] = [];
  let i = 0;
  let j = 0;
  for (; j < tasks.length; j++) {
    const t = tasks[j];
    if (!(t && typeof t === 'object' && typeof t.id === 'string')) return null;
    if (i < order.length && order[i] === t.id) { i++; continue; }
    // A new row: from here on every task must be one.
    if (!fingerprints.has(t.id)) break;
    // A row further on: the ones before it are gone. Not found ahead: it moved back, a permutation.
    while (i < order.length && order[i] !== t.id) removed.push(order[i++]);
    if (i === order.length) return null;
    i++;
  }
  while (i < order.length) removed.push(order[i++]);
  const appended: string[] = [];
  const seen = new Set<string>();
  for (; j < tasks.length; j++) {
    const t = tasks[j];
    if (!(t && typeof t === 'object' && typeof t.id === 'string')) return null;
    // A stored row moved to the end, or one id twice.
    if (fingerprints.has(t.id) || seen.has(t.id)) return null;
    seen.add(t.id);
    appended.push(t.id);
  }
  return { removed, appended };
}

/** Apply what a write in place changed to the committed shadow it was judged against. Returns it. */
export function patchShadow(pending: { patchOf: RowShadow; changes: Map<string, RowFingerprint>; ids: IdChange }): RowShadow {
  const { patchOf, changes, ids } = pending;
  for (const [id, fingerprint] of changes) patchOf.fingerprints.set(id, fingerprint);
  if (ids.removed.length > 0) {
    const gone = new Set(ids.removed);
    for (const id of ids.removed) patchOf.fingerprints.delete(id);
    patchOf.order = patchOf.order.filter((id) => !gone.has(id));
  }
  for (const id of ids.appended) patchOf.order.push(id);
  return patchOf;
}

/** Rows a write re-encodes from the ones it judged unchanged, walking through the store (judgeUnchanged). */
export const SAMPLED_ROWS_PER_WRITE = 8;
/** Where the next write's sample starts: it walks through the store, one write after another. */
let sampleCursor = 0;

export interface Judgement {
  /** Per task: the shadow's fingerprint when it is its row as stored. */
  known: (RowFingerprint | undefined)[];
  /** The indices of every other task, ascending: the ones a write in place visits. */
  visit: number[];
  /** How the store's ids differ from the shadow's order; null when not by removals and appends alone. */
  ids: IdChange | null;
  /** Rows of the sample re-encoded, and the ids of those that did not encode as stored. */
  sampled: number;
  differed: string[];
}

/**
 * For each task of a store about to be written, the committed shadow's fingerprint when the task is
 * its row as stored (unchangedFingerprint, no encoding), else undefined; and how its ids differ from
 * the shadow's order.
 *
 * The judgement rests on the cache being frozen. Production checks it on a sample: each write
 * re-encodes up to SAMPLED_ROWS_PER_WRITE of the tasks judged unchanged, walking through the store
 * (all 8.9k of the user's in about 1,100 writes, each row about 20 us). One that does not encode as
 * stored is logged by id and the names of the columns that differ (never their values), counted
 * (the 10-minute line in blocking-calls.ts), and visited: the write rewrites its row in the same
 * transaction. Under vitest every task judged unchanged is encoded too (verifySkippedRows).
 */
export function judgeUnchanged(tasks: readonly Task[], shadow: RowShadow): Judgement {
  const known = new Array<RowFingerprint | undefined>(tasks.length);
  const visit: number[] = [];
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const prev = t && typeof t === 'object' && typeof t.id === 'string'
      ? unchangedFingerprint(t, shadow.fingerprints.get(t.id)) : undefined;
    known[i] = prev;
    if (prev === undefined) visit.push(i);
  }
  const { sampled, differed } = sampleUnchanged(tasks, known, visit);
  verifySkippedRows(tasks, known, rowFingerprint, encodeStored);
  return { known, visit, ids: idChangeOf(shadow, tasks), sampled, differed };
}

/** The production sample of judgeUnchanged: a row that differs is unjudged and added to `visit`. */
function sampleUnchanged(tasks: readonly Task[], known: (RowFingerprint | undefined)[], visit: number[]): { sampled: number; differed: string[] } {
  const n = tasks.length;
  const differed: string[] = [];
  if (n === 0) return { sampled: 0, differed };
  let sampled = 0;
  let at = sampleCursor % n;
  // A store of mostly changed tasks is rare; a bounded look ahead keeps the cost bounded with it.
  for (let looked = 0; looked < n && looked < SAMPLED_ROWS_PER_WRITE * 4 && sampled < SAMPLED_ROWS_PER_WRITE; looked++) {
    const prev = known[at];
    if (prev !== undefined) {
      sampled += 1;
      if (!encodesAsStored(tasks[at], prev, rowFingerprint, encodeStored)) {
        known[at] = undefined;
        insertSorted(visit, at);
        differed.push(tasks[at].id);
        noteRowJudgedUnchangedDiffered();
        // Which columns, never their values (a task's text stays out of the log).
        const now = rowFingerprint(tasks[at]);
        const columns = INSERT_COLS.filter((_, i) => now[i] !== prev[i]);
        log.task.warn('task store: a row judged unchanged differs', { taskId: tasks[at].id, columns });
      }
    }
    at = at + 1 === n ? 0 : at + 1;
  }
  sampleCursor = at;
  return { sampled, differed };
}

function insertSorted(list: number[], v: number): void {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < v) lo = mid + 1; else hi = mid;
  }
  list.splice(lo, 0, v);
}

/**
 * The cache's tasks after a whole-store write, with the store frozen (task-cache-rows.ts): each task
 * the write judged unchanged is its cached object again (the replica's row hashes, the projections
 * and the tree index memoize per object), and so is a task whose own fields are its source's and
 * that encoded to its stored fingerprint; every other task enters as the cache's own frozen copy
 * (cachedCopyOf), unless it holds a value freezing cannot hold (a Date), which stays unfrozen and is
 * encoded by every write. A malformed entry, or one the shadow does not name, enters as a plain
 * shallow copy, not frozen.
 */
export function frozenReseedTasks(tasks: readonly Task[], known: readonly (RowFingerprint | undefined)[] | null, shadow: RowShadow): Task[] {
  return tasks.map((t, i) => {
    if (!(t && typeof t === 'object' && typeof t.id === 'string')) return { ...t };
    const source = sourceOf(t);
    if (known?.[i] !== undefined && source !== undefined) return source;
    const fingerprint = shadow.fingerprints.get(t.id);
    if (fingerprint === undefined) return { ...t };
    if (source !== undefined && sameShallow(t, source) && sameFingerprint(storedFingerprint(source), fingerprint)) {
      noteStoredFingerprint(source, fingerprint);
      return source;
    }
    return cachedCopyOf(t, fingerprint);
  });
}
