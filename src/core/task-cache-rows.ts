/**
 * The task store's cached rows are immutable, so a whole-store write can tell by itself which tasks
 * its caller changed (task-manager.ts writeStore).
 *
 * writeStore takes the whole store and used to encode every task (rowFingerprint) to find the few
 * that changed: 150 ms of CPU in its transaction for the user's 8.9k tasks (2026-12-12). Here:
 *  - every task object in the canonical cache is deep-frozen as it enters it (a load, a row patch,
 *    a write's re-seed), and remembers the fingerprint of the row it was decoded from or written as
 *    (storedFingerprint). Nothing can change a cached object afterwards, so that stays true;
 *  - readStore hands a writer shallow clones (cloneOf): a clone shares its nested values with the
 *    cached object, and those are frozen, so a nested value changed in place throws at that line;
 *    a field set or deleted on the clone shows as a field that is not `===` the cached one;
 *  - so a clone with every own field `===` its source's, whose source's stored fingerprint is the
 *    one the committed shadow holds for the id, is that row as stored (unchangedFingerprint).
 * No caller names what it changed: there is nothing for it to get wrong. Under vitest every write
 * also encodes each row this let it skip and throws on a difference (verifySkippedRows).
 *
 * `WALNUT_STORE_FREEZE=0` turns all of it off: no freeze, and every write encodes every task, as
 * before (docs/reference/production-server.md).
 */
import { log } from '../logging/index.js';
import type { Task } from './types.js';

/** A row's bound values in INSERT_COLS order (task-manager.ts RowFingerprint). */
export type RowFingerprint = readonly unknown[];

export const STORE_FREEZE_ENABLED = process.env.WALNUT_STORE_FREEZE !== '0';
const UNDER_VITEST = !!(process.env.VITEST || process.env.VITEST_WORKER_ID);

const storedFingerprintOf = new WeakMap<object, RowFingerprint>();
const cloneSourceOf = new WeakMap<object, Task>();
/** A cached task's own keys and values in order, taken as it is frozen (they never change). */
const shapeOf = new WeakMap<object, { keys: string[]; values: unknown[] }>();

function isPlain(v: object): boolean {
  if (Array.isArray(v)) return true;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Freeze `v` and every plain object and array in it. False when it holds any other object (a Date, a
 *  Map), which freezing does not make immutable. */
function freezeDeep(v: object): boolean {
  if (!isPlain(v)) return false;
  if (Object.isFrozen(v)) return true;
  let plain = true;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (x !== null && typeof x === 'object' && !freezeDeep(x)) plain = false;
    }
  } else {
    for (const k in v) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== null && typeof x === 'object' && !freezeDeep(x)) plain = false;
    }
  }
  Object.freeze(v);
  return plain;
}

/**
 * A task entering the cache: frozen, top level and nested, and known to encode to `fingerprint`
 * (the row it was decoded from, or the bound values a write just committed for it). Returns it.
 */
export function freezeCachedTask(task: Task, fingerprint: RowFingerprint | undefined): Task {
  if (!STORE_FREEZE_ENABLED || task === null || typeof task !== 'object') return task;
  // A task holding a value freezing cannot hold still (a Date, a Map) is never judged unchanged.
  if (!freezeDeep(task)) return task;
  if (fingerprint !== undefined) storedFingerprintOf.set(task, fingerprint);
  // Taken now, with the object just decoded, so the first write after a load does not take 8.9k of them.
  shapeOf.set(task, { keys: Object.keys(task), values: Object.values(task) });
  return task;
}

function copyNested(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(copyNested);
  if (!isPlain(v)) {
    try { return structuredClone(v); } catch { return v; }
  }
  const out: Record<string, unknown> = {};
  for (const k in v) out[k] = copyNested((v as Record<string, unknown>)[k]);
  return out;
}

/**
 * The cache's own copy of a task a write just committed: its nested values copied, so freezing it
 * never freezes the caller's objects (a caller may go on changing its store and write it again).
 */
export function cachedCopyOf(task: Task, fingerprint: RowFingerprint): Task {
  if (!STORE_FREEZE_ENABLED) return { ...task };
  const out: Record<string, unknown> = {};
  for (const k in task) out[k] = copyNested((task as unknown as Record<string, unknown>)[k]);
  return freezeCachedTask(out as unknown as Task, fingerprint);
}

/**
 * A task for code outside the task store that may change it in place (a plugin's sync call, its
 * event handler, a migration): its own copy, nested values included, so none of it is a frozen
 * cached value. `task` itself is left as it is.
 */
export function pluginTaskCopy<T extends object>(task: T): T {
  return ownNestedCopies({ ...task });
}

/** Give a task copy of the caller's (its top level its own) nested values of its own. Returns it. */
export function ownNestedCopies<T extends object>(task: T): T {
  for (const k in task) {
    const v = (task as Record<string, unknown>)[k];
    if (v !== null && typeof v === 'object') (task as Record<string, unknown>)[k] = copyNested(v);
  }
  return task;
}

/** A shallow clone of a cached task for a writer, remembered as a clone of it. */
export function cloneOf(source: Task): Task {
  const copy = { ...source };
  if (STORE_FREEZE_ENABLED) cloneSourceOf.set(copy, source);
  return copy;
}

/** The cached object `task` is a clone of, or `task` itself when it is one; undefined for any other. */
export function sourceOf(task: Task): Task | undefined {
  const source = cloneSourceOf.get(task);
  if (source !== undefined) return source;
  return storedFingerprintOf.has(task) ? task : undefined;
}

/** The fingerprint a cached object encodes to, when it is one. */
export function storedFingerprint(task: Task): RowFingerprint | undefined {
  return storedFingerprintOf.get(task);
}

/** Re-point a cached object at the shadow's array for its row (the same values, another array). */
export function noteStoredFingerprint(task: Task, fingerprint: RowFingerprint): void {
  if (STORE_FREEZE_ENABLED && storedFingerprintOf.has(task)) storedFingerprintOf.set(task, fingerprint);
}

/** The same own fields holding the same values (===): one object reads as the other. No allocation. */
export function sameShallow(a: object, b: object): boolean {
  if (a === b) return true;
  let n = 0;
  for (const k in b) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) continue;
    if (!Object.prototype.hasOwnProperty.call(a, k) || (a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
    n += 1;
  }
  for (const k in a) if (Object.prototype.hasOwnProperty.call(a, k)) n -= 1;
  return n === 0;
}

/**
 * `prev` when `task` is its row as stored without encoding it: a clone of (or the very) cached
 * object whose stored fingerprint is `prev` (the committed shadow's array for the id), with every
 * own field `===` that object's. Undefined otherwise: the write encodes the task.
 */
export function unchangedFingerprint(task: Task, prev: RowFingerprint | undefined): RowFingerprint | undefined {
  if (!STORE_FREEZE_ENABLED || prev === undefined) return undefined;
  const source = sourceOf(task);
  if (source === undefined || storedFingerprintOf.get(source) !== prev) return undefined;
  return sameOwnFields(task, source) ? prev : undefined;
}

/**
 * sameShallow for a clone and its frozen source, in about half the time on the user's 8.9k tasks
 * (8.5 ms of CPU against 19.5 for every task, 2026-12-12): the clone's own values and keys, in
 * order, against the source's, which never change. A key deleted and another added with the same
 * value shows in the keys.
 */
function sameOwnFields(clone: Task, source: Task): boolean {
  if (clone === source) return true;
  let shape = shapeOf.get(source);
  if (shape === undefined) shapeOf.set(source, shape = { keys: Object.keys(source), values: Object.values(source) });
  const values = Object.values(clone);
  const was = shape.values;
  if (values.length !== was.length) return false;
  for (let i = 0; i < values.length; i++) if (values[i] !== was[i]) return false;
  const keys = Object.keys(clone);
  const named = shape.keys;
  for (let i = 0; i < keys.length; i++) if (keys[i] !== named[i]) return false;
  return true;
}

/**
 * Under vitest: each task a write skipped as unchanged must encode to the row as stored (`prev`),
 * or to that row once decoded and encoded again (`encodeStored`): a row may hold a form the decoder
 * normalizes (an older build's NULL that reads back as `[]`), which a write of the unchanged task
 * would only rewrite in its other form. Anything else is a change the write would have lost: it
 * throws, naming the task.
 */
export function verifySkippedRows(
  skipped: readonly { task: Task; prev: RowFingerprint }[],
  encode: (task: Task) => RowFingerprint,
  encodeStored: (prev: RowFingerprint) => RowFingerprint,
): void {
  if (!UNDER_VITEST) return;
  const same = (a: RowFingerprint, b: RowFingerprint) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (const { task, prev } of skipped) {
    const now = encode(task);
    if (!same(now, prev) && !same(now, encodeStored(prev))) {
      throw new Error(`frozen task store: writeStore skipped task ${task.id} as unchanged, but it changed`);
    }
  }
}

/** A TypeError from a write to a frozen object (V8 and JavaScriptCore wordings). */
export function isFrozenWriteError(err: unknown): boolean {
  if (!(err instanceof TypeError)) return false;
  return /read[- ]?only property|readonly property|not extensible|Cannot delete property|Unable to delete property|Attempted to assign to readonly/i.test(err.message);
}

/**
 * Log, as one line naming the frozen task store, a TypeError a write to a cached task threw (code
 * that changed a task or its nested value in place instead of on its own copy). Rethrown by the
 * caller: the operation fails; nothing is written half.
 */
export function noteFrozenWriteError(err: unknown, where: string): void {
  if (!STORE_FREEZE_ENABLED || !isFrozenWriteError(err)) return;
  const stack = (err as Error).stack ?? String(err);
  log.task.error('frozen task store: a cached task was changed in place (copy it before changing it)', {
    where, error: (err as Error).message, stack: stack.split('\n').slice(0, 8).join(' | '),
  });
}
