/**
 * The loop's side of the search workers (search-worker-core.ts): a search index handle's every
 * search read, on worker threads it keeps, so the loop never runs an index statement for a search.
 *
 * Requests wait in one queue, in the order they came, and each worker takes one at a time. One
 * worker starts on the first read (or by warm()); a second starts only while a request waits behind
 * a busy one, as when he types past the search box's pause while the last search still runs (before
 * this, the loop ran one search while the kept reader read another's probes: two at once). After
 * SEARCH_WORKER_IDLE_MS without a request the first gives back its connection's page cache and its
 * garbage and stays (a start costs the next search about 100 ms); a second ends after
 * SEARCH_WORKER_SPARE_IDLE_MS.
 * A request whose signal aborts (the browser dropped the request) leaves the queue at once; one a
 * worker is reading stops at its next statement (search-worker-core.ts droppableDb), its answer dropped.
 *
 * A read never falls back to the loop: on a 22,000-doc index one bm25 lane is a single native call of
 * up to 393 ms, which no slicing can cut. Instead:
 *  - a worker crashes or exits under a request: the request goes back to the head of the queue, once;
 *  - a request is not answered within its deadline (from the call, so the time spent queued counts):
 *    it rejects, and the worker reading it is ended (a stuck read with it);
 *  - a worker cannot start (its file is missing from a build, the index file is gone), or is not open
 *    by a read's deadline: what waits rejects, and for SEARCH_WORKER_COOLDOWN_MS a read no running
 *    worker can take rejects at once instead of starting threads;
 *  - a worker's read fails (SQLITE_BUSY, a bad page): that read rejects, and the worker stays.
 * Each rejects with SearchWorkerError, which says why and how long it took; the caller answers without
 * the index (src/core/search.ts: its "index lane failed" path).
 *
 * An index no other thread can open (`:memory:`) is read in place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { trackWorker } from '../worker-census.js';
import { ReaderClosedError } from '../sqlite-read-worker.js';
import type { SearchDb } from './db.js';
import { answerSearchOp, type SearchOp, type SearchOpAnswer, type SearchWorkerReply } from './search-worker-core.js';

/** A request not answered by then (from the call) rejects, and ends the worker reading it. */
export const SEARCH_WORKER_DEADLINE_MS = 5_000;
/** The first worker gives back its page cache after this long without a request (PRAGMA shrink_memory), and stays. */
export const SEARCH_WORKER_IDLE_MS = 10 * 60_000;
/** A second worker, started while a request waited, ends after this long without one. */
export const SEARCH_WORKER_SPARE_IDLE_MS = 60_000;
/** Workers a handle runs at most: one, and a second while requests wait. */
export const SEARCH_WORKERS_MAX = 2;
/** After a worker failed to start, reads reject at once this long. */
export const SEARCH_WORKER_COOLDOWN_MS = 30_000;
/** A worker asked to close that has not closed by then is ended. */
const CLOSE_GRACE_MS = 2_000;

/** Why a search read did not answer: `late` (past its deadline), `failed` (its worker died twice, or its read failed), `unavailable` (no worker could start). */
export class SearchWorkerError extends Error {
  constructor(message: string, readonly reason: 'late' | 'failed' | 'unavailable', readonly ms: number) {
    super(message);
    this.name = 'SearchWorkerError';
  }
}

export interface SearchReader {
  /** `req`'s answer, read on a worker (see the module comment for a late, failed or aborted one). */
  read<O extends SearchOp>(req: O, opts?: { deadlineMs?: number; signal?: AbortSignal }): Promise<SearchOpAnswer<O>>;
  /** Start a worker and open its connection now (a first search then does not pay for it). False when it could not. */
  warm(): Promise<boolean>;
  /** Rejects what waits (ReaderClosedError) and ends the workers; an idle one closes its connection first. Later reads reject. */
  close(): void;
  /** For tests: the workers running, the requests not answered, the workers started, and until when reads are refused. */
  readonly state: { running: number; pending: number; started: number; coolingUntil: number };
  /** For tests: resolves once the last worker this reader ended has exited. */
  ended(): Promise<void>;
}

let workersStarted = 0;
let workerShrinks = 0;
/** For tests: the search workers started in this process, and the idle shrinks asked of them. */
export const _searchWorkersStartedForTesting = (): number => workersStarted;
export const _searchWorkerShrinksForTesting = (): number => workerShrinks;

/**
 * The file the worker thread runs (search-worker.ts), or null when this build has none. `main` is the
 * process's entry (Bun.main), `moduleUrl` this module's URL (tests pass both).
 *  - The compiled Walnut file: its second entries sit under bun's virtual root, beside the main one.
 *  - Run from source: the .ts file beside this one.
 *  - A tsup bundle (dist/cli.js, dist/web/server.js): dist/lib/hybrid-search/search-worker.js.
 */
export function searchWorkerEntry(
  main: string = (globalThis as { Bun?: { main?: string } }).Bun?.main ?? '',
  moduleUrl: string = import.meta.url,
): string | null {
  if (main.startsWith('/$bunfs/') || main.includes('~BUN')) {
    const root = main.slice(0, Math.max(main.lastIndexOf('/'), main.lastIndexOf('\\')));
    return `${root}/lib/hybrid-search/search-worker.ts`;
  }
  const here = fileURLToPath(moduleUrl);
  const dir = path.dirname(here);
  if (/\.ts$/.test(here)) return path.join(dir, 'search-worker.ts');
  const candidates = [
    path.join(dir, 'search-worker.js'),
    path.join(dir, 'lib', 'hybrid-search', 'search-worker.js'),
    path.join(dir, '..', 'lib', 'hybrid-search', 'search-worker.js'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

interface Request {
  id: number;
  req: SearchOp;
  /** Date.now() at the call. */
  at: number;
  /** Sends so far (a crash sends a request once more). */
  sends: number;
  /** Answered or rejected: a worker's later answer to it (it was aborted) is dropped. */
  settled: boolean;
  resolve: (answer: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface Slot {
  worker: Worker;
  /** It opened its connection (its `ready`): a failure after that is no failure to start. */
  ready: boolean;
  /** The request it reads now. */
  busy: Request | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** Slot 0: the id of the request it reads that the caller dropped (the worker checks it between statements). */
  drop: Int32Array;
  /** Its answer listener, on only while it reads: in Bun a 'message' listener keeps an unref()'d worker, and the process, alive. */
  onMessage: (m: SearchWorkerReply) => void;
  listening: boolean;
  /** Its thread's end: listened for from its start, since lost() runs from its own 'exit'. */
  exited: Promise<void>;
}

export function searchReader(
  db: SearchDb,
  /** `name`: what its errors call its workers (default 'search worker'; a copy's exports: 'export worker'). */
  opts: { entry?: string | null; idleMs?: number; spareIdleMs?: number; maxWorkers?: number; cooldownMs?: number; now?: () => number; name?: string } = {},
): SearchReader {
  const file = db.name;
  const theWorker = `the ${opts.name ?? 'search worker'}`;
  const inPlace = !file || file === ':memory:' || db.memory;
  const idleMs = opts.idleMs ?? SEARCH_WORKER_IDLE_MS;
  const spareIdleMs = Math.min(idleMs, opts.spareIdleMs ?? SEARCH_WORKER_SPARE_IDLE_MS);
  const maxWorkers = Math.max(1, opts.maxWorkers ?? SEARCH_WORKERS_MAX);
  const cooldownMs = opts.cooldownMs ?? SEARCH_WORKER_COOLDOWN_MS;
  const now = opts.now ?? Date.now;
  const queue: Request[] = [];
  const slots: Slot[] = [];
  let nextId = 0;
  let started = 0;
  let coolingUntil = 0;
  let closed = false;
  let ended: Promise<void> = Promise.resolve();

  const listen = (slot: Slot, on: boolean): void => {
    if (slot.listening === on) return;
    if (on) slot.worker.on('message', slot.onMessage);
    else slot.worker.off('message', slot.onMessage);
    slot.listening = on;
  };
  const clearIdle = (slot: Slot): void => {
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
  };
  const drop = (slot: Slot): void => {
    clearIdle(slot);
    listen(slot, false);
    const at = slots.indexOf(slot);
    if (at >= 0) slots.splice(at, 1);
  };
  /** Ends `slot`'s worker: asked to close its connection first when `gently` (no read in flight), else at once. */
  const end = (slot: Slot, gently: boolean): void => {
    const w = slot.worker;
    ended = Promise.all([ended, slot.exited]).then(() => undefined);
    if (!gently) { void w.terminate(); return; }
    const grace = setTimeout(() => void w.terminate(), CLOSE_GRACE_MS);
    grace.unref?.();
    w.on('message', (m: SearchWorkerReply) => {
      if (!('closed' in m)) return;
      clearTimeout(grace);
      void w.terminate();
    });
    try { w.postMessage({ close: true }); } catch { void w.terminate(); }
  };
  const armIdle = (slot: Slot): void => {
    clearIdle(slot);
    // The first worker shrinks after its idle time and stays (a start costs a search about 100 ms);
    // any other ends sooner.
    const ms = slots[0] === slot ? idleMs : spareIdleMs;
    if (ms <= 0) return;
    slot.idleTimer = setTimeout(() => {
      slot.idleTimer = null;
      if (slot.busy || !slots.includes(slot)) return;
      if (slots[0] === slot) {
        try { slot.worker.postMessage({ shrink: true }); workerShrinks++; } catch { /* it is going */ }
        return;
      }
      drop(slot);
      end(slot, true);
    }, ms);
    slot.idleTimer.unref?.();
  };

  /** Done with `r`: out of the queue, its abort listener gone, and its timer unless `keepTimer` (it
   *  was aborted while a worker reads it: the timer still ends that worker if the read is stuck). */
  const finish = (r: Request, keepTimer = false): void => {
    r.settled = true;
    if (!keepTimer) clearTimeout(r.timer);
    if (r.onAbort) r.signal?.removeEventListener('abort', r.onAbort);
    const at = queue.indexOf(r);
    if (at >= 0) queue.splice(at, 1);
  };
  const fail = (r: Request, err: Error, keepTimer = false): void => {
    if (r.settled) return;
    finish(r, keepTimer);
    r.reject(err);
  };
  const readingSlot = (r: Request): Slot | undefined => slots.find((s) => s.busy === r);

  /** `slot`'s worker is gone (crashed, exited, or ended for a late request): its request goes back to the queue once, or rejects. */
  const lost = (slot: Slot, why: string): void => {
    drop(slot);
    end(slot, false);
    const r = slot.busy;
    slot.busy = null;
    // Aborted while it was read: nobody waits for it.
    if (r?.settled) clearTimeout(r.timer);
    if (!slot.ready) {
      // It never opened (it failed, or did not open within a read's deadline): no other start would
      // either, for a while. What waits rejects (a late request rejected already).
      coolingUntil = now() + cooldownMs;
      const waiting = [...(r ? [r] : []), ...queue.filter(() => slots.length === 0)];
      for (const w of waiting) fail(w, new SearchWorkerError(`${theWorker} could not start: ${why}`, 'unavailable', now() - w.at));
    } else if (r && !r.settled) {
      if (r.sends < 2 && !closed) queue.unshift(r);
      else fail(r, new SearchWorkerError(`${theWorker} failed: ${why}`, 'failed', now() - r.at));
    }
    pump();
  };

  const start = (): Slot => {
    const entry = opts.entry !== undefined ? opts.entry : searchWorkerEntry();
    if (!entry) throw new SearchWorkerError(`${theWorker} is not in this build`, 'unavailable', 0);
    const drop = new SharedArrayBuffer(4);
    const worker = trackWorker('search-reader', new Worker(entry, {
      workerData: { file, drop, bundleUrl: (globalThis as Record<string, unknown>).__WALNUT_BUNDLE_URL__ },
    }));
    started++;
    workersStarted++;
    // Never what keeps the process alive.
    worker.unref();
    const exited = new Promise<void>((resolve) => { worker.once('exit', () => resolve()); });
    const slot: Slot = {
      worker, exited, ready: false, busy: null, idleTimer: null, listening: false, drop: new Int32Array(drop),
      onMessage: (m) => {
        if ('ready' in m) {
          slot.ready = true;
          if (!slot.busy) listen(slot, false);
          return;
        }
        if (!('id' in m)) return;
        const r = slot.busy;
        if (!r || r.id !== m.id) return;
        slot.busy = null;
        listen(slot, false);
        clearTimeout(r.timer);
        // An aborted request left already: its answer is dropped.
        if (!r.settled) {
          finish(r);
          if (m.ok) r.resolve(m.answer);
          // Its read failed (SQLITE_BUSY, a bad page): the search goes on without it, as for a crash.
          else r.reject(new SearchWorkerError(`${theWorker}'s read failed: ${m.message}`, 'failed', now() - r.at));
        }
        pump();
        if (!slot.busy) armIdle(slot);
      },
    };
    worker.on('error', (err) => { if (slots.includes(slot)) lost(slot, err instanceof Error ? err.message : String(err)); });
    worker.on('exit', (code) => { if (slots.includes(slot)) lost(slot, `it exited with code ${code}`); });
    slots.push(slot);
    return slot;
  };

  /** Hands waiting requests to free workers, starting a worker while one waits and fewer than maxWorkers run. */
  const pump = (): void => {
    while (queue.length > 0 && !closed) {
      let slot = slots.find((s) => !s.busy);
      if (!slot) {
        // A busy worker serves what waits; with none running, and none to start, what waits rejects.
        if (slots.length >= maxWorkers) return;
        if (now() < coolingUntil) {
          if (slots.length === 0) {
            for (const r of [...queue]) fail(r, new SearchWorkerError(`${theWorker} failed to start a moment ago`, 'unavailable', now() - r.at));
          }
          return;
        }
        try {
          slot = start();
        } catch (err) {
          coolingUntil = now() + cooldownMs;
          if (slots.length > 0) return;
          const why = err instanceof Error ? err.message : String(err);
          for (const r of [...queue]) {
            fail(r, err instanceof SearchWorkerError ? err : new SearchWorkerError(`${theWorker} could not start: ${why}`, 'unavailable', now() - r.at));
          }
          return;
        }
      }
      const r = queue.shift()!;
      clearIdle(slot);
      slot.busy = r;
      r.sends++;
      listen(slot, true);
      try {
        slot.worker.postMessage({ id: r.id, req: r.req });
      } catch (err) {
        // Arguments that cannot cross (a function in them): this read alone fails, the worker is fine.
        slot.busy = null;
        // Before its ready message, the listener stays for it (onMessage then takes it off).
        if (slot.ready) listen(slot, false);
        fail(r, err instanceof Error ? err : new Error(String(err)));
        armIdle(slot);
      }
    }
  };

  const reader: SearchReader = {
    read<O extends SearchOp>(req: O, { deadlineMs = SEARCH_WORKER_DEADLINE_MS, signal }: { deadlineMs?: number; signal?: AbortSignal } = {}): Promise<SearchOpAnswer<O>> {
      if (closed) return Promise.reject(new ReaderClosedError());
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (inPlace) return Promise.resolve().then(() => answerSearchOp(db, req));
      if (slots.length === 0 && now() < coolingUntil) {
        return Promise.reject(new SearchWorkerError(`${theWorker} failed to start a moment ago`, 'unavailable', 0));
      }
      return new Promise<SearchOpAnswer<O>>((resolve, reject) => {
        const r: Request = {
          id: ++nextId, req, at: now(), sends: 0, settled: false, resolve: resolve as (a: unknown) => void, reject, signal,
          timer: setTimeout(() => {
            const reading = readingSlot(r);
            fail(r, new SearchWorkerError(`${theWorker} did not answer in ${deadlineMs} ms`, 'late', now() - r.at));
            if (reading) { reading.busy = null; lost(reading, `a read was not answered in ${deadlineMs} ms`); }
          }, deadlineMs),
        };
        if (signal) {
          r.onAbort = () => {
            const reading = readingSlot(r);
            // Being read: the worker stops at its next statement, and its answer is dropped.
            if (reading) Atomics.store(reading.drop, 0, r.id);
            fail(r, signal.reason instanceof Error ? signal.reason : new Error('the search was abandoned'), reading !== undefined);
          };
          signal.addEventListener('abort', r.onAbort, { once: true });
        }
        queue.push(r);
        pump();
      });
    },
    async warm() {
      try {
        await reader.read({ op: 'cards', ids: [] });
        return !inPlace;
      } catch {
        return false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      for (const r of [...queue, ...slots.flatMap((s) => (s.busy ? [s.busy] : []))]) {
        fail(r, new ReaderClosedError());
        clearTimeout(r.timer);
      }
      // The close waits behind a read in flight: the worker ends that read (its COMMIT), closes its
      // connection and says so; one stuck past the grace is ended.
      for (const slot of [...slots]) {
        drop(slot);
        slot.busy = null;
        end(slot, true);
      }
    },
    get state() {
      return { running: slots.length, pending: queue.length + slots.filter((s) => s.busy).length, started, coolingUntil };
    },
    ended: () => ended,
  };
  return reader;
}
