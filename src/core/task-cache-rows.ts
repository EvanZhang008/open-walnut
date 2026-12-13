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
 * `WALNUT_STORE_FREEZE=0` turns all of it off (docs/reference/production-server.md): nothing is
 * frozen, a load builds no row shadow, every whole-store write encodes and compares every task (no
 * judgement, no sample), the slim list and the derivations read the table (listTasksSlim's SQL), and
 * plugins get the tasks as they did before (no copies, the old carry-back).
 */
import { log } from '../logging/index.js';
import { setLoggedProblemTap } from '../logging/subsystem.js';
import type { Task } from './types.js';

/** A row's bound values in INSERT_COLS order (task-row-shadow.ts). */
export type RowFingerprint = readonly unknown[];

/** `T` with every array and object in it read only, nested too: what a frozen value is. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown ? T
  : T extends readonly (infer U)[] ? readonly DeepReadonly<U>[]
  : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;
/** A task object of the store's cache itself: frozen, top level and nested. Copy it to change it. */
export type FrozenTask = DeepReadonly<Task>;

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

/**
 * Objects this module froze with everything in them. Object.isFrozen says nothing about an object's
 * children: a value frozen elsewhere only at its top (a shared constant) may hold a mutable child,
 * and a task holding it taken as deep-frozen would be judged unchanged after that child changed.
 */
const deepFrozen = new WeakSet<object>();

/** Freeze `v` and every plain object and array in it. False when it holds any other object (a Date, a
 *  Map), which freezing does not make immutable. */
function freezeDeep(v: object): boolean {
  if (!isPlain(v)) return false;
  if (deepFrozen.has(v)) return true;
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
  // Frozen before (at its top, or by someone else): its children are frozen above all the same.
  if (!Object.isFrozen(v)) Object.freeze(v);
  if (plain) deepFrozen.add(v);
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
 * Give `task` (an object of the caller's own, at least at its top level) nested values of its own:
 * every array and object in it is replaced by a copy, so none is a frozen cached value. The one rule
 * behind every copy here (pluginTaskCopy, cachedCopyOf), and used in place where the object's
 * identity must stay (a pull's listed tasks, server.ts). Returns it.
 */
export function ownNestedCopies<T extends object>(task: T): T {
  for (const k in task) {
    const v = (task as Record<string, unknown>)[k];
    if (v !== null && typeof v === 'object') (task as Record<string, unknown>)[k] = copyNested(v);
  }
  return task;
}

/**
 * A task for code outside the task store that may change it in place (a plugin's sync call, its
 * event handler, a migration): its own copy, nested values included, so none of it is a frozen
 * cached value. `task` itself is left as it is.
 */
export function pluginTaskCopy<T extends object>(task: T): T {
  return ownNestedCopies({ ...task });
}

/**
 * The cache's own copy of a task a write just committed: its nested values copied, so freezing it
 * never freezes the caller's objects (a caller may go on changing its store and write it again).
 */
export function cachedCopyOf(task: Task, fingerprint: RowFingerprint): Task {
  if (!STORE_FREEZE_ENABLED) return { ...task };
  return freezeCachedTask(pluginTaskCopy(task), fingerprint);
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

/**
 * The same own fields holding the same values (===): one object reads as the other. No allocation.
 * Against a frozen cached task (either argument) it compares the other's own values and keys, in
 * order, with the ones taken as the task was frozen: about half the time of a key-by-key lookup on
 * the user's 8.9k tasks (8.5 ms of CPU against 19.5, 2026-12-12). A key order that differs then
 * reads as a difference, which only costs an encode.
 */
export function sameShallow(a: object, b: object): boolean {
  if (a === b) return true;
  const shape = shapeOf.get(b) ?? shapeOf.get(a);
  if (shape !== undefined) {
    const other = shapeOf.has(b) ? a : b;
    const values = Object.values(other);
    const was = shape.values;
    if (values.length !== was.length) return false;
    for (let i = 0; i < values.length; i++) if (values[i] !== was[i]) return false;
    const keys = Object.keys(other);
    const named = shape.keys;
    for (let i = 0; i < keys.length; i++) if (keys[i] !== named[i]) return false;
    return true;
  }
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
  return sameShallow(task, source) ? prev : undefined;
}

function sameValues(a: RowFingerprint, b: RowFingerprint): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A task judged unchanged encodes to its row as stored (`prev`), or to that row once decoded and
 * encoded again (`encodeStored`): a row may hold a form the decoder normalizes (an older build's
 * NULL that reads back as `[]`), which a write of the unchanged task would only rewrite in its
 * other form. The check of the vitest pass below and of the sample every write takes in production.
 */
export function encodesAsStored(
  task: Task, prev: RowFingerprint,
  encode: (task: Task) => RowFingerprint, encodeStored: (prev: RowFingerprint) => RowFingerprint,
): boolean {
  const now = encode(task);
  return sameValues(now, prev) || sameValues(now, encodeStored(prev));
}

/**
 * Under vitest: each task a write skipped as unchanged (`known[i]` set) must encode as stored
 * (encodesAsStored). Anything else is a change the write would have lost: it throws, naming the
 * task. Outside vitest it returns at once and allocates nothing.
 */
export function verifySkippedRows(
  tasks: readonly Task[],
  known: readonly (RowFingerprint | undefined)[],
  encode: (task: Task) => RowFingerprint,
  encodeStored: (prev: RowFingerprint) => RowFingerprint,
): void {
  if (!UNDER_VITEST) return;
  for (let i = 0; i < tasks.length; i++) {
    const prev = known[i];
    if (prev !== undefined && !encodesAsStored(tasks[i], prev, encode, encodeStored)) {
      throw new Error(`frozen task store: writeStore skipped task ${tasks[i].id} as unchanged, but it changed`);
    }
  }
}

/**
 * What a write to a frozen object throws, in the wordings of both engines (written down from
 * `bun -e` on Bun 1.4.4, JavaScriptCore, which production runs, and from Node 24, V8, which some
 * tools run; tests/core/task-cache-rows.test.ts lists them): assign to a field or an array slot
 * (push, sort, splice, reverse, fill: the same), add a property, delete one (pop too), set an
 * array's length, redefine a property.
 */
const FROZEN_WRITE_WORDING = new RegExp([
  // JavaScriptCore (Bun).
  'Attempted to assign to readonly property',
  'Attempting to define property on object that is not extensible',
  'Attempting to change value of a readonly property',
  'Unable to delete property',
  'Array length is not writable',
  // V8 (Node).
  'Cannot assign to read only property',
  'Cannot add property .+, object is not extensible',
  'Cannot delete property',
  'Cannot redefine property',
].join('|'));

/** A TypeError from a write to a frozen object (JavaScriptCore's and V8's wordings). */
export function isFrozenWriteError(err: unknown): boolean {
  return err instanceof TypeError && FROZEN_WRITE_WORDING.test(err.message);
}

/** The first frame of a stack in our own code: the line that changed a frozen task. */
function firstProductFrame(stack: string): string | undefined {
  for (const line of stack.split('\n')) {
    const frame = line.trim();
    if (!frame.startsWith('at ')) continue;
    if (/node_modules|\(node:|\bnode:internal|\(native|\[native code\]|task-cache-rows\.[jt]s/.test(frame)) continue;
    return frame.slice(3);
  }
  return undefined;
}

/** Errors already logged as the named line: a lock's catch and then a route's handler log it once. */
const noted = new WeakSet<object>();
/** When each wording was last logged from an error, so a catch that kept only its message adds no second line. */
const notedMessages = new Map<string, number>();
const NAMED_LINE = 'frozen task store: a cached task was changed in place (copy it before changing it)';

/**
 * Log, as one line naming the frozen task store, a TypeError a write to a cached task threw (code
 * that changed a task or its nested value in place instead of on its own copy): where it was
 * caught, the line that did it (`frame`, the stack's first frame in our code) and the stack's top.
 * Once per error, whichever catches it pass it here. True when `err` is one (logged now or before).
 * The caller rethrows or reports it as it would any error: the operation fails; nothing is written half.
 */
export function noteFrozenWriteError(err: unknown, where: string): boolean {
  if (!STORE_FREEZE_ENABLED || !isFrozenWriteError(err)) return false;
  if (noted.has(err as object)) return true;
  noted.add(err as object);
  const message = (err as Error).message;
  notedMessages.set(message, Date.now());
  const stack = (err as Error).stack ?? String(err);
  log.task.error(NAMED_LINE, {
    where, error: message, frame: firstProductFrame(stack) ?? 'unknown', stack: stack.split('\n').slice(0, 8).join(' | '),
  });
  return true;
}

/**
 * The catches this module is never passed to (a timer's tick, a watcher's catch: dozens of them)
 * mostly log the error's message as a warn or an error. Every such line is looked at here
 * (src/logging/subsystem.ts): an Error in its meta goes to noteFrozenWriteError; a string in the
 * frozen-write wording that no error logged in the last minute carried gives the named line too,
 * naming the line it was seen in (its frame is gone: the catch kept only the message).
 */
function watchLoggedProblem(subsystem: string, message: string, meta: Record<string, unknown> | undefined): void {
  if (!meta || message === NAMED_LINE) return;
  const where = `${subsystem}: ${message}`;
  for (const key in meta) {
    const v = meta[key];
    if (v instanceof Error) { if (noteFrozenWriteError(v, where)) return; continue; }
    if (typeof v !== 'string' || v.length > 20_000) continue;
    const said = FROZEN_WRITE_WORDING.exec(v);
    if (!said) continue;
    const now = Date.now();
    for (const [m, at] of notedMessages) {
      if (now - at > 60_000) notedMessages.delete(m);
      else if (v.includes(m)) return;
    }
    log.task.error(NAMED_LINE, { where, error: said[0], frame: 'unknown (the catch logged only the message)' });
    return;
  }
}
if (STORE_FREEZE_ENABLED) setLoggedProblemTap(watchLoggedProblem);
