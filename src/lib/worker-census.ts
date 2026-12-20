/**
 * Which worker threads the process runs now, and which ended in the last minute, by label.
 *
 * Each worker is a JS engine of its own: its heap is in the process footprint but in none of the
 * main thread's readings (heapUsed, the CPU profile, the memory ledger's holders). When the Mac's
 * server climbed 400 to 750 MB in a few seconds with its loop nearly idle (12-19/20), nothing in
 * the log said whether a worker was running. The memory burst line reads this census
 * (memory-ledger.ts, `workers`). Every worker thread src/ starts goes through trackWorker
 * (tests/lib/worker-census.test.ts).
 */

type Endable = {
  once?: (ev: 'exit', fn: () => void) => unknown;
  addEventListener?: (ev: 'close', fn: () => void) => void;
  threadId?: number;
};
type Live = { label: string; at: number; worker: WeakRef<Endable> };
type Ended = { label: string; at: number; endedAt: number };
type Census = { live: Set<Live>; ended: Ended[]; endedDropped: Map<string, number> };

/** How long an ended worker stays in the census. */
export const WORKER_RECENT_MS = 60_000;
const ENDED_MAX = 512;

// One census per process, also when a bundle carries its own copy of this module (the process
// manager's runtime bundle loaded beside a dist server: build-daemon.sh).
const KEY = Symbol.for('walnut.workerCensus');
function census(): Census {
  const g = globalThis as Record<symbol, Census | undefined>;
  return (g[KEY] ??= { live: new Set(), ended: [], endedDropped: new Map() });
}

/** Count `worker` under `label` until it exits; answers it, so a construction can be wrapped. */
export function trackWorker<W extends object>(label: string, worker: W, now: () => number = Date.now): W {
  const c = census();
  const w = worker as Endable;
  const entry: Live = { label, at: now(), worker: new WeakRef(w) };
  c.live.add(entry);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    c.live.delete(entry);
    pushEnded(c, { label, at: entry.at, endedAt: now() });
  };
  // node:worker_threads emits 'exit'; a web Worker (spawn-pool.ts) dispatches 'close'.
  if (typeof w.once === 'function') w.once('exit', end);
  else if (typeof w.addEventListener === 'function') w.addEventListener('close', end);
  return worker;
}

function pushEnded(c: Census, e: Ended): void {
  c.ended.push(e);
  if (c.ended.length <= ENDED_MAX) return;
  for (const old of c.ended.splice(0, c.ended.length - ENDED_MAX)) c.endedDropped.set(old.label, (c.endedDropped.get(old.label) ?? 0) + 1);
}

export interface WorkerCensus {
  /** Running now, by label: how many and the oldest one's age. */
  live: Record<string, { n: number; oldestSec: number }>;
  /** Ended in the last WORKER_RECENT_MS, by label: how many and the longest run. */
  ended: Record<string, { n: number; maxRanSec: number }>;
}

/** The census now. A node worker that exited with its exit listener taken off (threadId -1) leaves it here. */
export function workersNow(now = Date.now()): WorkerCensus {
  const c = census();
  const sec = (ms: number) => Math.round(ms / 1000);
  const live: WorkerCensus['live'] = {};
  for (const e of [...c.live]) {
    const w = e.worker.deref();
    if (!w || w.threadId === -1) { c.live.delete(e); pushEnded(c, { label: e.label, at: e.at, endedAt: now }); continue; }
    const row = (live[e.label] ??= { n: 0, oldestSec: 0 });
    row.n++;
    row.oldestSec = Math.max(row.oldestSec, sec(now - e.at));
  }
  const ended: WorkerCensus['ended'] = {};
  const keep = c.ended.findIndex((e) => now - e.endedAt <= WORKER_RECENT_MS);
  c.ended.splice(0, keep === -1 ? c.ended.length : keep);
  for (const e of c.ended) {
    const row = (ended[e.label] ??= { n: 0, maxRanSec: 0 });
    row.n++;
    row.maxRanSec = Math.max(row.maxRanSec, sec(e.endedAt - e.at));
  }
  // Ended ones past ENDED_MAX are still counted (their run time is not kept).
  for (const [label, n] of c.endedDropped) (ended[label] ??= { n: 0, maxRanSec: 0 }).n += n;
  c.endedDropped.clear();
  return { live, ended };
}

/** Tests only. */
export function _resetWorkerCensusForTesting(): void {
  const c = census();
  c.live.clear();
  c.ended.length = 0;
  c.endedDropped.clear();
}
