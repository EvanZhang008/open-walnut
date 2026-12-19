/**
 * One read, as a scope: what a read asks the file system for once, it gets once.
 *
 * A read of Main's Threads (GET /api/v1/tasks/:id/threads) asked about the same few files again
 * and again: each node's threads file about 25 times quiet and 48 under load (threads-sync.ts
 * syncFromJson, its stat), config.yaml 9 to 12 times (config-store.ts readConfigDoc, an open, a
 * stat and a close each). Every one of those is a trip to the thread pool and back, and on a loaded
 * host each way back waits for a CPU again: about 1.1 s of a 1.3 s read (2026-12-15, his data).
 *
 * Inside a scope, `onceInRead(key, gen, read)` runs `read` once per key and generation and hands
 * every later caller in the same scope the same promise; `forgetInRead` drops a value no later caller
 * should start from (a bad or half-saved config.yaml). The generation is the caller's count of the
 * changes it knows of to what the key names: for a node's threads file, this process's writes of it
 * or of its mark (threads-sync.ts moved); for config.yaml, this process's writes and an outside edit
 * config-file-watch.ts announced (config-store.ts announceConfigWritten). Such a change makes the
 * next ask in the scope read again. Outside a scope, and once the scope's function has ended (a
 * timer or a promise it left behind still runs in its async context), `read` runs every time:
 * nothing is shared across reads, so a file changed outside is what the next read sees.
 *
 * Scopes: a GET of the Threads routes (web/routes/org-threads-v1.ts), one pass of the status sync
 * (user-status-sync.ts derivePass), a node's view (node-view.ts nodeThreadsView) a caller asks for
 * outside either, and the passes over every node: the thread follow pass (thread-follow.ts), the
 * choice and letter thread syncs (boards/choice-threads.ts, human-inbox/letter-threads.ts), the
 * reply sweep (thread-reply.ts) and each group of the thread index sync (search/thread-index.ts).
 * Also the hints a send composes (hints/hint-send.ts prepareHintedSend), until they are ready.
 * A scope inside a live one is the outer one.
 *
 * A scope can last a whole pass (a follow pass: about 0.1 s quiet, seconds under load). For that
 * long, a threads file another process changes after the pass's first stat of it is read as it was
 * (the database's copy) until this process writes that node or the next pass begins; a config.yaml
 * edited outside is read as it was until the watcher announces the edit (about 2.5 s).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Scope { live: boolean; memo: Map<string, { gen: string | number; value: Promise<unknown> }> }

const ambient = new AsyncLocalStorage<Scope>();

function liveScope(): Scope | undefined {
  const scope = ambient.getStore();
  return scope?.live ? scope : undefined;
}

/** Run `fn` as one read (to its promise's end), or inside the read already running. */
export function withReadScope<T>(fn: () => Promise<T>): Promise<T> {
  if (liveScope()) return fn();
  const scope: Scope = { live: true, memo: new Map() };
  let out: Promise<T>;
  try {
    out = ambient.run(scope, fn);
  } catch (err) {
    scope.live = false;
    throw err;
  }
  return out.finally(() => { scope.live = false; scope.memo.clear(); });
}

/** `read()`, once per `key` and `gen` in the read running now; every time outside one. */
export function onceInRead<T>(key: string, gen: string | number, read: () => Promise<T>): Promise<T> {
  const scope = liveScope();
  if (!scope) return read();
  const hit = scope.memo.get(key);
  if (hit && hit.gen === gen) return hit.value as Promise<T>;
  const value = read();
  scope.memo.set(key, { gen, value });
  return value;
}

/** Make `value` the read running now's answer for `key` and `gen` too: a later ask for `key` takes it. */
export function shareInRead(key: string, gen: string | number, value: Promise<unknown>): void {
  liveScope()?.memo.set(key, { gen, value });
}

/** Drop `value` if the read running now keeps it for `key`: the next ask reads again (a bad read not to be shared). */
export function forgetInRead(key: string, value: Promise<unknown>): void {
  const scope = liveScope();
  if (scope?.memo.get(key)?.value === value) scope.memo.delete(key);
}

/** Whether a read scope is running here (tests, and a caller deciding whether to batch). */
export function inReadScope(): boolean {
  return !!liveScope();
}
