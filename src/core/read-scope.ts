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
 * every later caller in the same scope the same promise. The generation is the caller's count of
 * its own writes of what the key names: a write here (a node's export, a config save) makes the next
 * ask in the scope read again. Outside a scope, and once the scope's function has ended (a timer or
 * a promise it left behind still runs in its async context), `read` runs every time: nothing is
 * shared across reads, so a file changed outside is what the next read sees.
 *
 * Scopes: a GET of the Threads routes (web/routes/org-threads-v1.ts), one pass of the status sync
 * (user-status-sync.ts derivePass), and a node's view (node-view.ts nodeThreadsView) a caller asks
 * for outside either. A scope inside a live one is the outer one.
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

/** Drop `value` if the read running now keeps it for `key`: the next ask reads again (a bad read not to be shared). */
export function forgetInRead(key: string, value: Promise<unknown>): void {
  const scope = liveScope();
  if (scope?.memo.get(key)?.value === value) scope.memo.delete(key);
}

/** Whether a read scope is running here (tests, and a caller deciding whether to batch). */
export function inReadScope(): boolean {
  return !!liveScope();
}
