/**
 * Host-side handle for the embedding worker: lazy spawn, one in-flight map,
 * deadline-aware query embedding, crash containment.
 *
 * The worker is a CHILD PROCESS, not a worker thread. Ending a thread while
 * onnxruntime is inside a run aborts the whole host process (Napi::Error,
 * exit 134): the production server on 2026-09-29, and a CI test process on
 * 2026-10-02 when a model load outlived the stop grace. Killing a child process
 * can only end that child, so a forced stop is always safe.
 *
 * Failure philosophy: embedding is an ENHANCEMENT. Every failure mode here —
 * model missing, worker crash, deadline blown — degrades to `null`, and the
 * caller returns keyword results as-is. Nothing in this file may throw into
 * the search path.
 */

import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { cosineInt8, type RecallRead } from './doc-vec-cosine.js';
import { createQueryElsewhere, embedSpaceOf, type EmbedElsewhere, type EmbedSpace, type PassageSource } from './embed-elsewhere.js';
import type { LogFn, WorkerLauncher } from './index.js';
import { withinMs, type VectorReads } from './vector-reads.js';

export { cosineInt8 };

export interface EmbedderRuntimeConfig {
  modelId: string;
  dims: number;
  queryPrefix?: string;
  passagePrefix?: string;
  /** transformers.js dtype (default 'q8'). */
  dtype?: string;
  cacheDir?: string;
  /** Pooling: 'mean' (default; e5 family) or 'last' (Qwen3-Embedding). */
  pooling?: 'mean' | 'last';
  /** Absolute path/URL of the compiled worker script. Defaults to the sibling
   *  embed-worker.js — correct when this library runs un-bundled; a bundling
   *  caller must pass where its build put the worker entry. */
  workerPath?: string | URL;
  /** Index db file for the worker's own READONLY connection (semantic recall
   *  lane and the rescore). Omitted for :memory: indexes — another process
   *  can't see them, and the embedder then has no rescore(). */
  dbPath?: string;
  /** How long a cached reply may still serve its RECALL list (default 20s).
   *  Test seam / tuning knob; the cached VECTOR has no expiry. */
  recallFreshMs?: number;
  /** Launcher that execs node in front of the passage worker (index.ts EmbedderConfig). */
  passageLauncher?: WorkerLauncher;
  /** Where the worker imports the model library from (index.ts EmbedderConfig). */
  moduleUrl?: () => string | null | undefined;
  /** Another machine that embeds for this one (index.ts EmbedderConfig). */
  elsewhere?: () => EmbedElsewhere | null;
  /** Niceness of the passage worker (index.ts EmbedderConfig). */
  passageNice?: number;
}

/** One semantic-recall candidate from the worker's doc-level KNN. */
export interface RecallHit {
  docId: number;
  cos: number;
}

export interface QueryEmbedding {
  vec: Int8Array;
  /** Doc-level KNN neighbours (empty when recall is disabled/unavailable). */
  recall: RecallHit[];
  /** How this reply was served — instrumentation only, never scoring input.
   *  'worker' = fresh inference; 'cache' = LRU hit, no worker round-trip;
   *  'cache-vec' = the worker missed its deadline and a cached vector rescued
   *  the rescore (recall dropped);
   *  'elsewhere' = another machine made the vector (embed-elsewhere.ts), `by` names it. */
  source?: 'worker' | 'cache' | 'cache-vec' | 'elsewhere';
  by?: string;
  /** Asked for and not read in time (a vector made elsewhere, or a worker still reading its first matrix):
   *  `recall` is empty for that, not because no doc is near. The same search again finds it read. */
  recallMissing?: boolean;
  /** The recall stopped at its time before reading every doc (a borrower's, borrowed-embedder.ts). */
  recallPartial?: boolean;
}

/**
 * How Embedder.rescore calls ended: answered, or why they fell back to keyword order. A worker
 * that cannot open the index (permissions, a build missing a file) answers every rescore with an
 * error, so semantic ranking would stay off without a word; these counts ride the server's
 * periodic sample line and each new reason warns once per process.
 */
export interface RescoreStats {
  ok: number;
  /** Memory pressure suspended the workers. */
  suspended: number;
  /** The embedder was stopped (shutdown). */
  disposed: number;
  /** No query worker could be started. */
  unavailable: number;
  /** The worker did not answer within the budget. */
  timeout: number;
  /** The worker answered an error (it could not open or read the index) or no answer. */
  failed: number;
}

/** What was embedded since the open, by who did it ('local', or a name of embed-elsewhere.ts): texts and the time they took. */
export interface EmbedCounts {
  query: Record<string, { texts: number; ms: number }>;
  passage: Record<string, { texts: number; ms: number }>;
}

export interface Embedder {
  /** Embed one query (optionally with doc-level KNN recall). Resolves null
   *  when the deadline expires or the worker is unavailable — callers degrade
   *  to keyword-only. */
  embedQuery(text: string, deadlineMs?: number, recallK?: number): Promise<QueryEmbedding | null>;
  /** Embed passages (backfill path, no deadline). Throws on worker failure so
   *  the backfill loop can stop instead of writing garbage. With `doc` (the doc they are of), the
   *  vectors of the first of them, at least one: another machine that may read the doc is asked
   *  first (embed-elsewhere.ts), else this machine's worker takes one. Without `doc` nothing leaves
   *  this machine. */
  embedPassages(texts: string[], doc?: PassageSource): Promise<Int8Array[]>;
  /** The semantic rescore's vector read, done by the QUERY worker on its own
   *  readonly connection so the host thread never pays its cold I/O: max
   *  cosine of `vec` per doc of `ids` (a doc with no usable vector is absent).
   *  Null when the worker is unavailable, suspended or disposed, it failed, or
   *  `budgetMs` ran out; the caller then keeps keyword order, never reading the
   *  vectors itself. Present only when the index is a file the worker can open
   *  (config.dbPath). `dbPath` reads another index file instead (a borrower's,
   *  borrowed-embedder.ts): ids are that file's doc ids. A vector made elsewhere, with no warm
   *  query worker here, is read through `reads` (default this index's own, vector-reads.ts). */
  rescore?(vec: Int8Array, ids: number[], budgetMs: number, dbPath?: string, reads?: VectorReads): Promise<Map<number, number> | null>;
  /** A borrower's own recall over its file (borrowed-embedder.ts), in the same worker: each doc's
   *  first passage only, the worker reading for at most `workMs` and answering what it has then
   *  (`partial`), yielding between statements to the jobs behind it. Null as rescore's is. */
  recallRead?(vec: Int8Array, ids: number[], budgetMs: number, workMs: number, dbPath: string, reads?: VectorReads): Promise<RecallRead | null>;
  /** How the rescores of this process ended (present with rescore). */
  rescoreStats?(): Readonly<RescoreStats>;
  /** Give the model memory back (machine memory pressure): stop both workers
   *  (a run in flight finishes first) and spawn none until resume(). Queries
   *  degrade to a cached vector or keyword order; passages reject. */
  suspend(): Promise<void>;
  resume(): void;
  isSuspended(): boolean;
  /** What another machine can embed for this one now (embed-elsewhere.ts), whatever runs here. */
  elsewhere(): { query: boolean; passages: boolean };
  embedCounts(): EmbedCounts;
  /** The space of its vectors. */
  readonly space: EmbedSpace;
  /** The model library is on this machine (config.moduleUrl did not answer null). */
  available(): boolean;
  /** The cold load a search counts on now: the longest of the last three timed (DEFAULT_COLD_LOAD_MS before one). */
  coldLoadMs(): number;
  /** Which workers run now (not suspended or disposed): a caller that must never start one
   *  (a send path) embeds only on a lane that is true here, in the same tick. */
  running(): { query: boolean; passage: boolean };
  /** Stop the passage worker now unless a run is in flight (end of a backfill
   *  pass). Resolves true when it stopped one. */
  releasePassageWorker(): Promise<boolean>;
  dispose(): Promise<void>;
}

/** How long the query worker gets to read a set of docs' vectors (Embedder.rescore). Its own budget,
 *  not the embed deadline: that one (150 ms) is already spent by the query embed (~140 ms), and the
 *  read is cold I/O (two random page reads per vector, 800-2200 vectors) measured at 80-145 ms on a
 *  cold copy and 270-480 ms in production under memory pressure. The host loop is free while it
 *  waits, so a wait costs only this query's latency; 1 s covers the worst measured read twice over
 *  and still bounds a stuck worker. */
export const RESCORE_BUDGET_MS = 1000;

/** Truncation budget per text: ~500 tokens for the e5 family's 512 cap. The
 *  chunker keeps passages under this anyway; queries are always tiny. */
export const MAX_EMBED_CHARS = 2000;

const MAX_CONSECUTIVE_CRASHES = 3;

/** How long a stopping worker may take to finish its run and exit before it is
 *  forced. One passage embeds in well under this even on a loaded machine. */
export const WORKER_STOP_GRACE_MS = 10_000;

/** Environment variable carrying the worker's config (JSON) into the child. */
export const EMBED_WORKER_CONFIG_ENV = 'HYBRID_SEARCH_EMBED_WORKER_CONFIG';

/**
 * Why a passage embed failed. Only the last two can be the INPUT's fault, and
 * even then only if a healthy worker fails on it again (the backfill's blame
 * rule, index.ts):
 *  - unavailable  no worker could run it (disposed, suspended, not built, or
 *                 the lane disabled after repeated crashes)
 *  - terminated   a stop ended the run (shutdown, memory pressure, idle reap)
 *  - crashed      the worker process died while the job was in flight
 *  - replied      the worker answered with an error for this job
 *  - busy         another machine embeds for this one and has no room now (nothing was tried here)
 *  - kept         the model is away here, and no other machine that answers may read this doc
 */
export type EmbedFailureKind = 'unavailable' | 'terminated' | 'crashed' | 'replied' | 'busy' | 'kept';

function embedError(message: string, kind: EmbedFailureKind): Error {
  return Object.assign(new Error(message), { embedFailure: kind });
}

export function embedFailureKind(err: unknown): EmbedFailureKind | undefined {
  return (err as { embedFailure?: EmbedFailureKind } | null)?.embedFailure;
}

interface WorkerMessage {
  id: number;
  buf?: ArrayBuffer;
  dims?: number;
  error?: string;
  recall?: RecallHit[];
  recallMissing?: boolean;
  /** A rescore job's answer (embed-worker.ts protocol). */
  rescore?: { ids: number[]; cos: number[]; partial?: boolean };
  /** With `error`: 'load' when the model did not load (the worker is up without one), not this job's text. */
  stage?: 'load';
}

/**
 * Query-embedding LRU (per embedder instance, i.e. per index handle).
 *
 * Why it pays: ONE /api/search fans out into three lanes (tasks, sessions,
 * files) and every lane embeds the SAME query string, serially, each with its
 * own deadline — three model round-trips for one keystroke. Repeated/overlapping
 * queries land within seconds of each other too (debounced typing, the AI-search
 * child re-asking).
 *
 * What may be reused, and for how long, differs by field:
 *  - `vec` is deterministic for a fixed model+prefix → no expiry.
 *  - `recall` is a SNAPSHOT of index state (the worker's level-0 KNN over
 *    doc_vec, which the paced backfill rewrites continuously), so it may only
 *    be served while fresh. After that the worker runs again; if THAT blows its
 *    deadline the cached vector still rescues the cosine rescore, with recall
 *    dropped rather than served stale (a doc id freed by a delete can be reused
 *    by a later insert, and a wrong doc entering the page as a "neighbour" is
 *    worse than no recall at all).
 */
export const QUERY_CACHE_CAP = 200;
export const DEFAULT_RECALL_FRESH_MS = 20_000;

interface CachedQuery {
  vec: Int8Array;
  recall: RecallHit[];
  /** When the recall snapshot was taken. */
  at: number;
}

interface WorkerReply {
  rows: Int8Array[];
  recall: RecallHit[];
  recallMissing?: boolean;
}

interface Pending {
  resolve: (msg: WorkerMessage) => void;
  reject: (err: Error) => void;
}

/** An embed job's reply as rows, one per text it sent. */
function embedReply(msg: WorkerMessage, count: number): WorkerReply {
  if (!msg.buf || !msg.dims) throw embedError('embed worker returned no data', 'replied');
  const flat = new Int8Array(msg.buf);
  const rows: Int8Array[] = [];
  for (let i = 0; i < count; i++) rows.push(flat.slice(i * msg.dims, (i + 1) * msg.dims));
  return { rows, recall: msg.recall ?? [], ...(msg.recallMissing ? { recallMissing: true } : {}) };
}

/**
 * Workers alive in this process. A host that exits takes them with it: an
 * orphaned worker would otherwise finish whatever batch it was in (minutes, on
 * a loaded machine) for an answer nobody will read. Killing a child process
 * cannot reach the host, and the host is exiting anyway.
 */
const liveWorkers = new Set<ChildProcess>();
let exitHookArmed = false;
function trackWorker(w: ChildProcess): void {
  liveWorkers.add(w);
  if (exitHookArmed) return;
  exitHookArmed = true;
  process.once('exit', () => {
    for (const child of liveWorkers) child.kill('SIGKILL');
  });
}

/** One worker + its in-flight bookkeeping. The embedder runs TWO of these —
 *  a QUERY lane and a PASSAGE lane, each reaped when idle, so an
 *  interactive query embed can never queue behind a backfill/re-embed
 *  inference (measured: one 2KB passage is ~0.5-1s on a busy machine, which
 *  alone eats an interactive deadline; a batch used to be 22s). */
interface Lane {
  /** Send one job (embed-worker.ts protocol); resolves with the worker's
   *  reply, rejects on an error reply or a worker gone. Null: no worker. */
  submit(job: object): { id: number; promise: Promise<WorkerMessage> } | null;
  /** Drop a job the caller stopped waiting for: its late reply is ignored,
   *  and nothing of it stays behind. */
  forget(id: number): void;
  /** No job in flight. */
  idle(): boolean;
  /** A worker (with its model) exists right now. */
  running(): boolean;
  /** Deliberate shutdown (idle reap / dispose) — never counted as a crash. */
  terminate(): Promise<void>;
}

export interface EmbedderOptions {
  /** Test seam: how long a stopping worker gets before it is forced. */
  stopGraceMs?: number;
  /** Test seam: how long the passage lane may sit idle before it is reaped. */
  passageIdleMs?: number;
  /** How long the query lane may sit idle before it is reaped (default
   *  DEFAULT_QUERY_IDLE_MS; 0 keeps it resident). */
  queryIdleMs?: number;
  /** Test seam: the clock of the cold-load timing and its retry (default Date.now). */
  now?: () => number;
  /** Test seam: the cold load counted before this embedder has timed one (default DEFAULT_COLD_LOAD_MS). */
  coldLoadMs?: number;
  /** Cold loads timed by an earlier process on this machine, oldest first (the index keeps them). */
  coldLoads?: readonly number[];
  /** Told the kept cold loads, oldest first, each time a cold load is timed. */
  onColdLoad?: (loads: number[]) => void;
  /** Reads of this index's vectors without an embed worker (vector-reads.ts), for vectors made elsewhere. */
  vectorReads?: VectorReads;
}

/**
 * How long a cold query worker takes to answer (start, model load, first embed), counted before
 * this machine has timed a load: the longest of the 18 cold loads read in production logs (3.4 to
 * 5.0 s). A caller whose wait is shorter than the rest of the load is answered at once (see
 * embedQuery). Counted long on purpose, see coldLoadEstimate.
 */
export const DEFAULT_COLD_LOAD_MS = 5_000;
/** After a cold load fails, the next is tried after this long, doubling up to COLD_LOAD_RETRY_MAX_MS (a crash
 *  also counts toward the three-crash rule: 30 s, 60 s, then the lane is off for the process). */
export const COLD_LOAD_RETRY_MS = 30_000;
const COLD_LOAD_RETRY_MAX_MS = 10 * 60_000;
/** Cold loads kept for the estimate (see coldLoadEstimate). */
const COLD_LOADS_KEPT = 3;

/**
 * The query worker is released after this long without a query. Measured
 * 2026-10-02: one lane of the default model is +2.2 GB of footprint, and the
 * production server saw queries in 54 of 1314 minutes over 22 hours, so a
 * resident query worker held that memory almost entirely for nothing. At 10
 * minutes the worker is absent about 72% of the time, and about 25 queries a
 * day arrive to a cold worker: those rank by keyword (the model loads in the
 * background, 3.4 to 5.0 s in production in 2026-12, and the next query is
 * semantic again). A query that starts a load but did not wait for it counts:
 * the release is timed from the end of its job.
 */
export const DEFAULT_QUERY_IDLE_MS = 10 * 60_000;

/** The one place the worker process starts: the embedder's lanes and the selftest probe below. */
function forkEmbedWorker(file: string, workerConfig: object, launcher: WorkerLauncher | undefined, captureStderr = false): ChildProcess {
  return fork(file, [], {
    // 'advanced' carries the ArrayBuffer replies; JSON would not.
    serialization: 'advanced',
    // The worker is compiled JS: a host's loader or inspector flags
    // (tsx, vitest, --inspect) must not follow it. A launcher (a
    // scheduling clamp that execs node) goes in front of it instead.
    ...(launcher ? { execPath: launcher.execPath, execArgv: [...launcher.execArgv] } : { execArgv: [] }),
    env: { ...process.env, [EMBED_WORKER_CONFIG_ENV]: JSON.stringify(workerConfig) },
    stdio: ['ignore', 'inherit', captureStderr ? 'pipe' : 'inherit', 'ipc'],
  });
}

/**
 * `walnut __selftest`: start the worker exactly as a lane does, have it import
 * the library from `moduleUrl` and run `model` (a one-node ONNX graph, no model
 * download) on that library's onnxruntime, then stop it. Resolves with the
 * output; throws with what failed.
 */
export async function probeEmbedWorker(opts: {
  workerPath: string; moduleUrl: string; model: Uint8Array; launcher?: WorkerLauncher; timeoutMs?: number;
}): Promise<{ pipeline: string; y: number[] }> {
  const child = forkEmbedWorker(opts.workerPath, { moduleUrl: opts.moduleUrl, modelId: 'selftest', dims: 2 }, opts.launcher, true);
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
  const said = () => (stderr.trim() ? `: ${stderr.trim()}` : '');
  try {
    return await new Promise<{ pipeline: string; y: number[] }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the embed worker did not answer in ${opts.timeoutMs ?? 60_000} ms${said()}`)), opts.timeoutMs ?? 60_000);
      child.once('message', (m: { probe?: { pipeline: string; y: number[] }; error?: string }) => {
        clearTimeout(timer);
        if (m.probe) resolve(m.probe);
        else reject(new Error(`the embed worker failed: ${m.error ?? JSON.stringify(m)}`));
      });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`the embed worker exited (${code})${said()}`)); });
      child.send({ id: 1, probe: { model: opts.model } });
    });
  } finally {
    // Ends between runs on its own (embed-worker.ts); this is its own child, killed only if it does not.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      if (child.connected) child.send({ stop: true });
      const force = setTimeout(() => { child.kill(); }, WORKER_STOP_GRACE_MS);
      await exited;
      clearTimeout(force);
    }
  }
}

export function createEmbedder(config: EmbedderRuntimeConfig, log: LogFn, options: EmbedderOptions = {}): Embedder {
  const stopGraceMs = options.stopGraceMs ?? WORKER_STOP_GRACE_MS;
  /** The library's location now; a throwing resolver counts as not there. */
  const moduleUrlNow = (): string | null | undefined => {
    if (!config.moduleUrl) return undefined;
    try { return config.moduleUrl(); } catch { return null; }
  };
  let disposed = false;
  // Suspended: no lane may spawn a worker (each holds a full model copy).
  let suspended = false;

  /** holdOpen: a job in flight keeps the host process alive. The passage lane
   *  does (its callers await every job); the query lane does not, because its
   *  caller's deadline timer already holds the host for as long as it waits,
   *  and a one-shot CLI that gave up on a query must not then wait for the
   *  model to load. */
  function makeLane(role: string, holdOpen: boolean): Lane {
    let worker: ChildProcess | null = null;
    let nextId = 1;
    let crashes = 0;
    // Workers asked to stop. A stopping worker can outlive the next one's
    // spawn (it finishes its run first), so its exit must neither clear the
    // new worker's slot nor count as a crash.
    const stopped = new WeakSet<ChildProcess>();
    // Settles once a worker is gone for good (closed, or never started).
    const closedOf = new WeakMap<ChildProcess, Promise<void>>();
    const pending = new Map<number, Pending>();

    function failAllPending(reason: string, kind: EmbedFailureKind): void {
      for (const [, p] of pending) p.reject(embedError(reason, kind));
      pending.clear();
      if (worker) hold(worker, false);
    }

    /** An idle worker never keeps the host alive (see holdOpen). */
    function hold(w: ChildProcess, on: boolean): void {
      // bun's IPC channel has no ref()/unref() (1.4.4): the call is optional there.
      if (on) { w.ref(); w.channel?.ref?.(); } else { w.unref(); w.channel?.unref?.(); }
    }

    function getWorker(): ChildProcess | null {
      if (disposed || crashes >= MAX_CONSECUTIVE_CRASHES) return null;
      if (worker) return worker;
      if (suspended) return null;
      // Not on this machine yet (a component still to download): no worker, no crash.
      const moduleUrl = moduleUrlNow();
      if (moduleUrl === null) return null;
      const scriptPath = config.workerPath ?? new URL('./embed-worker.js', import.meta.url);
      const workerConfig = {
        ...(moduleUrl ? { moduleUrl } : {}),
        modelId: config.modelId,
        dims: config.dims,
        dtype: config.dtype,
        cacheDir: config.cacheDir,
        pooling: config.pooling,
        dbPath: config.dbPath,
        // The worker sizes onnxruntime per lane (embed-worker.ts ORT_LANE_OPTIONS).
        lane: role,
      };
      let w: ChildProcess;
      try {
        const file = scriptPath instanceof URL || scriptPath.startsWith('file:') ? fileURLToPath(scriptPath) : scriptPath;
        // Not built: no process to start (it would only print a stack and exit).
        if (!fs.existsSync(file)) throw new Error(`no worker script at ${file}`);
        // A search waits for the query worker, so it runs where the host does.
        w = forkEmbedWorker(file, workerConfig, role === 'passage' ? config.passageLauncher : undefined);
      } catch (err) {
        crashes++;
        // Which process: every Walnut process writes the same day's log, and a missing script is
        // usually a process that outlived its own build's tree (2026-12-14: three lines naming an
        // older build's tree, from a process the line did not name).
        log('warn', 'hybrid-search: embed worker failed to spawn', {
          role,
          error: err instanceof Error ? err.message : String(err),
          scriptPath: String(scriptPath),
          pid: process.pid,
          entry: process.argv[1], // the program alone: no argument a person typed
        });
        return null;
      }
      worker = w;
      // Passages for another machine never take the CPU from what this one is for (its threads inherit it).
      if (role === 'passage' && config.passageNice && w.pid !== undefined) {
        try { os.setPriority(w.pid, config.passageNice); } catch { /* it runs at the host's own priority */ }
      }
      let markClosed!: () => void;
      closedOf.set(w, new Promise<void>((resolve) => { markClosed = resolve; }));
      w.on('message', (msg: WorkerMessage) => {
        // Only a SUCCESSFUL EMBED reply proves health. Resetting on error
        // replies (or counting any reply) lets a worker that answers a few
        // batches and then dies on a poison input reload the model forever
        // without ever tripping the 3-strike containment; a rescore answer
        // needs no model, so it proves nothing about one either.
        if (msg.error === undefined && msg.buf) crashes = 0;
        const p = pending.get(msg.id);
        if (!p) return; // terminated, or forgotten by a caller that gave up
        pending.delete(msg.id);
        if (pending.size === 0 && worker === w) hold(w, false);
        if (msg.error !== undefined) {
          // A worker asked to stop refuses new jobs: that is the stop, not the input.
          const err = embedError(msg.error, msg.error === 'embed worker stopping' ? 'terminated' : 'replied');
          p.reject(msg.stage === 'load' ? Object.assign(err, { modelLoad: true }) : err);
          return;
        }
        p.resolve(msg);
      });
      let gone = false;
      const onGone = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (gone) return;
        gone = true;
        liveWorkers.delete(w);
        markClosed();
        if (worker === w) worker = null;
        if (disposed || stopped.has(w)) return;
        crashes++;
        failAllPending(`embed worker exited (${signal ?? `code ${code}`})`, 'crashed');
        if (crashes >= MAX_CONSECUTIVE_CRASHES) {
          log('error', 'hybrid-search: embed worker crashed repeatedly — semantic lane disabled for this process', {
            role,
            crashes,
          });
        }
      };
      w.on('error', (err) => {
        log('warn', 'hybrid-search: embed worker error', {
          role,
          error: err instanceof Error ? err.message : String(err),
        });
        // A process that never started emits no exit of its own.
        if (w.pid === undefined) onGone(null, null);
      });
      // 'close' comes after the IPC channel has delivered every message the
      // worker sent before it exited; 'exit' can come before them.
      w.on('close', onGone);
      // An idle worker keeps no host alive: a one-shot CLI exits when its own
      // work is done, and the worker follows (it exits when its channel
      // closes, embed-worker.ts).
      hold(w, false);
      trackWorker(w);
      return w;
    }

    return {
      submit(job) {
        const w = getWorker();
        if (!w) return null;
        const id = nextId++;
        const promise = new Promise<WorkerMessage>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          if (holdOpen) hold(w, true);
          w.send({ ...job, id }, (err) => {
            if (!err || !pending.has(id)) return;
            pending.delete(id);
            if (pending.size === 0 && worker === w) hold(w, false);
            reject(embedError(err.message, 'unavailable'));
          });
        });
        return { id, promise };
      },
      forget(id) {
        if (!pending.delete(id)) return;
        if (pending.size === 0 && worker) hold(worker, false);
      },
      idle() {
        return pending.size === 0;
      },
      running() {
        return worker !== null;
      },
      async terminate() {
        const w = worker;
        if (!w) return;
        stopped.add(w);
        worker = null;
        failAllPending('embed worker terminated', 'terminated');
        // The worker finishes its run and exits on its own, so a model load or
        // an inference is never cut short for nothing; only a run that outlives
        // the grace is killed, which ends the worker process and nothing else.
        // The worker is ref'd again from here on, so a shutdown that awaits
        // this cannot exit before the worker has (the unref'd handles would
        // let a one-shot host's loop end with this promise still pending).
        hold(w, true);
        const closed = closedOf.get(w) ?? Promise.resolve();
        // A worker already gone answers through its callback; nothing to do.
        w.send({ stop: true }, () => {});
        let timer: ReturnType<typeof setTimeout> | undefined;
        const exited = await Promise.race([
          closed.then(() => true),
          new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), stopGraceMs); }),
        ]);
        clearTimeout(timer);
        if (exited) return;
        log('warn', 'hybrid-search: embed worker did not stop in time — killing it', { role, graceMs: stopGraceMs });
        w.kill('SIGKILL');
        await closed;
      },
    };
  }

  // Each lane holds its own model copy. The query lane stays while queries
  // keep coming (released after DEFAULT_QUERY_IDLE_MS without one) and never
  // waits behind backfill; the passage lane exists only while embedding work
  // exists (released when a pass drains, or after its idle timer).
  const queryLane = makeLane('query', false);
  const passageLane = makeLane('passage', true);
  const PASSAGE_IDLE_KILL_MS = options.passageIdleMs ?? 5 * 60_000;
  const QUERY_IDLE_KILL_MS = options.queryIdleMs ?? DEFAULT_QUERY_IDLE_MS;
  let queryIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastQueryAt = 0;
  // Re-armed after every query that reached the worker. When it fires with no
  // job in flight, the worker goes (with its model); the next query respawns it.
  function armQueryReaper(): void {
    if (QUERY_IDLE_KILL_MS <= 0 || disposed) return;
    lastQueryAt = Date.now();
    if (queryIdleTimer) clearTimeout(queryIdleTimer);
    queryIdleTimer = setTimeout(function reap() {
      queryIdleTimer = undefined;
      if (disposed || suspended) return;
      if (!queryLane.idle() || inflight.size > 0) {
        queryIdleTimer = setTimeout(reap, QUERY_IDLE_KILL_MS);
        queryIdleTimer.unref?.();
        return;
      }
      if (!queryLane.running()) return;
      log('info', 'hybrid-search: query embed worker released after idle', {
        idleMs: Date.now() - lastQueryAt,
      });
      void queryLane.terminate();
    }, QUERY_IDLE_KILL_MS);
    queryIdleTimer.unref?.();
  }
  let passageIdleTimer: ReturnType<typeof setTimeout> | undefined;
  function armPassageReaper(): void {
    if (passageIdleTimer) clearTimeout(passageIdleTimer);
    passageIdleTimer = setTimeout(() => {
      // A job that started after this timer was armed is still running (after
      // a sleep every timer fires at once): reaping now would fail it for
      // nothing. Look again later.
      if (!passageLane.idle()) { armPassageReaper(); return; }
      void passageLane.terminate();
    }, PASSAGE_IDLE_KILL_MS);
    passageIdleTimer.unref?.();
  }

  // See CachedQuery: insertion-ordered Map used as the LRU (re-set on hit
  // moves an entry to the young end; the oldest key is evicted at the cap).
  const queryCache = new Map<string, CachedQuery>();
  const recallFreshMs = config.recallFreshMs ?? DEFAULT_RECALL_FRESH_MS;
  const inflight = new Map<string, Promise<WorkerReply>>();
  /** The recall depths asked so far: a text's cached vector is under any of them. */
  const recallDepths = new Set<number>();
  const keyOf = (depth: number, prefixed: string): string => `${depth}\u0000${prefixed}`;
  const counts: EmbedCounts = { query: {}, passage: {} };
  const count = (role: keyof EmbedCounts, by: string, texts: number, ms: number): void => {
    const c = (counts[role][by] ??= { texts: 0, ms: 0 });
    c.texts += texts;
    c.ms += ms;
  };
  function remember(key: string, entry: CachedQuery): void {
    queryCache.delete(key);
    queryCache.set(key, entry);
    if (queryCache.size > QUERY_CACHE_CAP) {
      // Map iteration is insertion order → the first key is the oldest.
      for (const oldest of queryCache.keys()) { queryCache.delete(oldest); break; }
    }
  }

  // ── the query worker's cold load: timed on this machine, so a caller is never made to wait out a
  // deadline the load cannot meet (2026-12: a cold load took 3.4 to 5.0 s, the agents' searches
  // waited 2.5 s for it and then ranked by keyword anyway, two thirds of the searches) ──
  const clock = options.now ?? Date.now;
  /**
   * The last COLD_LOADS_KEPT cold loads' times, start to first answer, oldest first. The estimate is
   * the longest of them (DEFAULT_COLD_LOAD_MS before the first), so a caller waits only when the
   * model will very probably be there in time. The two mistakes do not cost the same: a wrong skip
   * costs one keyword-only answer, and the model is there for the next search; a wrong wait costs
   * the caller's whole deadline and still answers keyword-only (2026-12, with the shortest load as
   * the estimate: a search 1 s into a load waited 2.5 s, the load took longer, and it timed out).
   */
  const coldLoads: number[] = (options.coldLoads ?? []).slice(-COLD_LOADS_KEPT);
  const coldLoadEstimate = (): number =>
    (coldLoads.length > 0 ? Math.max(...coldLoads) : options.coldLoadMs ?? DEFAULT_COLD_LOAD_MS);
  /** When the load in progress began (a job submitted to a stopped query lane, not answered yet). */
  let loadingSince: number | null = null;
  let loadToken = 0;
  let loadFailures = 0;
  /** After a failed load, no query worker is started before this. */
  let loadRetryAt = 0;
  /** Inside the wait after a failed load with no worker up: no search, and no rescore, may start one. */
  const holdingOff = (): boolean => !queryLane.running() && clock() < loadRetryAt;
  /** Time the load `job` starts: its answer is one more cold load's time. */
  function timeLoad(job: Promise<unknown>): void {
    const token = ++loadToken;
    const since = clock();
    loadingSince = since;
    job.then(() => {
      if (token !== loadToken) return;
      coldLoads.push(clock() - since);
      if (coldLoads.length > COLD_LOADS_KEPT) coldLoads.shift();
      loadingSince = null;
      loadFailures = 0;
      try { options.onColdLoad?.([...coldLoads]); } catch { /* keeping them is best effort */ }
    }, () => {
      if (token === loadToken) loadingSince = null;
    });
  }
  /**
   * A query job failed. A model that did not load (the worker says so, and stays up without one)
   * ends the worker, so the next search finds it cold; that, or a worker that crashed or could not
   * be reached while it loaded, starts the wait before the next load: COLD_LOAD_RETRY_MS, doubling
   * up to COLD_LOAD_RETRY_MAX_MS. A crash also counts toward MAX_CONSECUTIVE_CRASHES, so for crashes
   * the steps are 30 s, 60 s, then the lane is off for the process. A text that failed to embed, or a
   * release (idle, memory pressure, shutdown), starts no wait.
   */
  function noteQueryFailure(err: unknown, whileLoading: boolean): void {
    const kind = embedFailureKind(err);
    const modelLoad = (err as { modelLoad?: boolean } | null)?.modelLoad === true;
    if (!modelLoad && !(whileLoading && (kind === 'crashed' || kind === 'unavailable'))) return;
    if (modelLoad) void queryLane.terminate();
    // The other jobs of the same load fail with it: one failure.
    if (clock() < loadRetryAt) return;
    loadFailures++;
    const retryMs = Math.min(COLD_LOAD_RETRY_MAX_MS, COLD_LOAD_RETRY_MS * 2 ** (loadFailures - 1));
    loadRetryAt = clock() + retryMs;
    log('warn', 'hybrid-search: the query embed worker did not load; searches rank by keyword until it is tried again', {
      error: err instanceof Error ? err.message : String(err), kind: modelLoad ? 'model-load' : kind, failures: loadFailures, retryMs,
    });
  }
  /**
   * The model is loading and will not answer within `deadlineMs`: the rest of the load (the
   * estimate less the time it has run) is longer, or there is no rest left. A load that has run
   * past the estimate is later than any load timed here, so how much longer it takes is not known,
   * and a caller that waited for it would wait out its whole deadline as often as not.
   */
  const loadOutlasts = (deadlineMs: number): boolean => {
    if (loadingSince === null) return false;
    const rest = coldLoadEstimate() - (clock() - loadingSince);
    return rest <= 0 || rest > deadlineMs;
  };
  /**
   * In-flight jobs a caller was answered at once for, because the load would not answer it in time.
   * The lanes of one search (tasks, sessions, memory: src/core/search.ts) embed the same text one
   * after another, so they share one job: the first lane's verdict holds for the lanes after it,
   * and a search answers all its lanes by keyword together rather than one at once and the next
   * after a wait the load has come to fit. A later search of the same text during that load is
   * answered at once too; one of another text judges the load afresh.
   */
  const lateJobs = new WeakSet<Promise<WorkerReply>>();

  const space = embedSpaceOf(config);
  const elsewhereNow = (): EmbedElsewhere | null => (disposed ? null : config.elsewhere?.() ?? null);
  const away = config.elsewhere ? createQueryElsewhere({
    elsewhere: elsewhereNow,
    space,
    reads: config.dbPath ? options.vectorReads : undefined,
    cachedVec: (prefixed) => {
      for (const depth of recallDepths) {
        const hit = queryCache.get(keyOf(depth, prefixed));
        if (hit) return hit.vec;
      }
      return undefined;
    },
    remember: (key, entry) => { if (!disposed) remember(key, entry); },
    counted: (by, ms) => count('query', by, 1, ms),
  }) : null;
  /** The query worker holds a loaded model: it answers in its usual time. */
  const queryWarm = (): boolean => queryLane.running() && loadingSince === null;

  const rescoreStats: RescoreStats = { ok: 0, suspended: 0, disposed: 0, unavailable: 0, timeout: 0, failed: 0 };
  /** Fallback reasons already warned about (a failure by its message, at most a few kept). */
  const rescoreWarned = new Set<string>();
  function rescoreMiss(reason: Exclude<keyof RescoreStats, 'ok'>, error?: string): null {
    rescoreStats[reason] += 1;
    const key = reason === 'failed' ? `failed:${error ?? ''}` : reason;
    if (!rescoreWarned.has(key) && rescoreWarned.size < 16) {
      rescoreWarned.add(key);
      log('warn', 'hybrid-search: semantic rescore fell back to keyword order', {
        reason, ...(error ? { error } : {}), counts: { ...rescoreStats },
      });
    }
    return null;
  }

  /** Embedder.rescore: one job on the query lane, given up at budgetMs. */
  async function rescore(vec: Int8Array, ids: number[], budgetMs: number, dbPath?: string, reads?: VectorReads): Promise<Map<number, number> | null> {
    if (ids.length === 0 && !disposed && !suspended) return new Map();
    return (await vecReadJob(vec, ids, budgetMs, dbPath, undefined, reads))?.best ?? null;
  }

  /** Embedder.recallRead: the same job, told to read first passages until its stop time. */
  function recallRead(vec: Int8Array, ids: number[], budgetMs: number, workMs: number, dbPath: string, reads?: VectorReads): Promise<RecallRead | null> {
    return vecReadJob(vec, ids, budgetMs, dbPath, { stopAt: Date.now() + workMs }, reads);
  }

  /** A vector read on the query lane (rescore, or a borrower's recall), given up at budgetMs. */
  async function vecReadJob(
    vec: Int8Array, ids: number[], budgetMs: number, dbPath?: string, recall?: { stopAt: number },
    reads: VectorReads | undefined = dbPath ? undefined : options.vectorReads,
  ): Promise<RecallRead | null> {
    if (disposed) return rescoreMiss('disposed');
    // No warm worker here and another machine embeds: read without one, so a search by meaning
    // neither ends for a suspended worker nor starts one.
    if (reads && !queryWarm() && (away?.madeElsewhere(vec) || away?.ready(Infinity))) {
      if (ids.length === 0) return { best: new Map(), partial: false };
      const read = await reads.cosines(vec, ids, budgetMs, recall ? Math.max(0, recall.stopAt - Date.now()) : undefined);
      if (disposed) return rescoreMiss('disposed');
      if (!read) return rescoreMiss('timeout');
      rescoreStats.ok += 1;
      return read;
    }
    if (suspended) return rescoreMiss('suspended');
    // Waiting after a failed load: a rescore starts no worker either (it would load the model untimed).
    if (holdingOff()) return rescoreMiss('unavailable');
    if (ids.length === 0) return { best: new Map(), partial: false };
    // A copy: the vector may be a view into a larger buffer (a cached reply).
    const job = queryLane.submit({ rescore: { vec: vec.slice().buffer, ids, ...(dbPath ? { dbPath } : {}), ...(recall ? { recall } : {}) } });
    if (!job) return rescoreMiss('unavailable');
    job.promise.catch(() => {}); // settled after the budget ran out ≠ unhandled
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // REF'd for the same reason as embedQuery's deadline timer.
      const msg = await Promise.race([
        job.promise,
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); }),
      ]);
      if (disposed) return rescoreMiss('disposed');
      if (msg === null) return rescoreMiss('timeout');
      if (!msg.rescore) return rescoreMiss('failed', 'the worker answered no rescore');
      const best = new Map<number, number>();
      msg.rescore.ids.forEach((id, i) => best.set(id, msg.rescore!.cos[i]));
      rescoreStats.ok += 1;
      return { best, partial: msg.rescore.partial === true };
    } catch (err) {
      return rescoreMiss('failed', err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
      queryLane.forget(job.id);
      armQueryReaper();
    }
  }

  return {
    async embedQuery(text, deadlineMs = 150, recallK) {
      const prefixed = (config.queryPrefix ?? '') + text.slice(0, MAX_EMBED_CHARS);
      // Recall requires a real db file the worker can open on its own.
      const wantRecall = config.dbPath ? recallK : undefined;
      recallDepths.add(wantRecall ?? 0);
      const cacheKey = keyOf(wantRecall ?? 0, prefixed);
      const cached = queryCache.get(cacheKey);
      if (cached && Date.now() - cached.at < recallFreshMs) {
        queryCache.delete(cacheKey);
        queryCache.set(cacheKey, cached); // touch: youngest
        return { vec: cached.vec, recall: cached.recall, source: 'cache' };
      }
      /** Cached vector as the fallback when the worker can't answer in time. */
      const rescue = (): QueryEmbedding | null =>
        (cached ? { vec: cached.vec, recall: [], source: 'cache-vec' } : null);
      // No warm worker here: another machine first, inside this caller's own wait. Suspended, nothing
      // here can answer, so it is asked even when its answer will only serve the next search.
      if (!disposed && away && !queryWarm() && away.ready(suspended ? Infinity : deadlineMs)) {
        const until = Date.now() + deadlineMs;
        const ask = away.ask(cacheKey, text.slice(0, MAX_EMBED_CHARS), prefixed, wantRecall);
        let answered = false;
        const got = await withinMs(ask.then((r) => { answered = true; return r; }), deadlineMs);
        if (disposed) return null;
        if (got) return got;
        // Late: its answer lands in the cache for the next lane or search; no model is loaded here for it.
        if (!answered) {
          const vec = (queryCache.get(cacheKey) ?? cached)?.vec;
          return vec ? { vec, recall: [], source: 'cache-vec', ...(wantRecall ? { recallMissing: true } : {}) } : null;
        }
        // Refused: this machine's own worker, as when nobody else embeds, in the time left.
        deadlineMs = Math.max(0, until - Date.now());
      }
      // One inference per text in flight. A caller that gives up at its
      // deadline leaves the job running and its answer still lands in the
      // cache, so the next lane of the same request (and the next request)
      // finds it there. Abandoning it instead made every lane of one
      // /api/search submit the same text again: three inferences racing for
      // the CPU, each slower for the others, and in production 104 of 117
      // queries on 2026-09-28 lost the 150ms deadline.
      const cold = !queryLane.running();
      // A load failed a moment ago: none is started again before its retry (each search would).
      if (holdingOff()) return rescue();
      let promise = inflight.get(cacheKey);
      if (!promise) {
        const job = queryLane.submit({ texts: [prefixed], ...(wantRecall ? { recallK: wantRecall, recallBy: Date.now() + deadlineMs / 2 } : {}) });
        if (!job) return rescue();
        if (cold) timeLoad(job.promise);
        const since = Date.now();
        job.promise.catch((err: unknown) => noteQueryFailure(err, cold));
        promise = job.promise.then((msg) => {
          const reply = embedReply(msg, 1);
          count('query', 'local', 1, Date.now() - since);
          if (!disposed) remember(cacheKey, { vec: reply.rows[0], recall: reply.recall, at: reply.recallMissing ? 0 : Date.now() });
          return reply;
        });
        const settled = promise.finally(() => {
          if (inflight.get(cacheKey) === promise) inflight.delete(cacheKey);
          armQueryReaper();
        });
        settled.catch(() => {}); // settled after we gave up ≠ unhandled
        inflight.set(cacheKey, promise);
      }
      // The model is loading and will not answer within this caller's wait: answered now, as a
      // missed deadline is (the same 'timeout' for the search), and the load goes on for the next.
      if (loadingSince !== null && (lateJobs.has(promise) || loadOutlasts(deadlineMs))) {
        lateJobs.add(promise);
        return rescue();
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // The deadline timer stays REF'd: it is short-lived, cleared in
        // finally, and it is the only thing guaranteeing this race settles —
        // an unref'd timer plus the (deliberately) unref'd worker let a
        // one-shot CLI process exit before the race resolved.
        const reply = await Promise.race([
          promise,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), deadlineMs);
          }),
        ]);
        if (!reply) return rescue();
        return { vec: reply.rows[0], recall: reply.recall, source: 'worker', ...(reply.recallMissing ? { recallMissing: true } : {}) };
      } catch {
        return rescue();
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    async embedPassages(texts, doc) {
      const from = doc && !disposed ? elsewhereNow() : null;
      let kept = false;
      if (doc && from) {
        const since = Date.now();
        const got = await from.passages(texts.map((t) => t.slice(0, MAX_EMBED_CHARS)), doc, space);
        if (disposed) throw embedError('embed worker unavailable', 'unavailable');
        if (got === 'busy') throw embedError('the machine that embeds for this one has no room now', 'busy');
        kept = got === 'kept';
        if (got && got !== 'kept') {
          const ms = Date.now() - since;
          count('passage', got.by, got.rows.length, ms);
          doc.embedded?.(got.by, got.rows.length, ms);
          return got.rows;
        }
      }
      // A doc's passages one at a time here: a batch buys nothing on a CPU, and a query waits behind it.
      if (doc) texts = texts.slice(0, 1);
      const since = Date.now();
      // Only this doc waits (its model is away, or not installed): the docs after it may go elsewhere.
      const away = () => (kept ? embedError('no model here now, and no other machine may read this doc', 'kept') : embedError('embed worker unavailable', 'unavailable'));
      const prefixed = texts.map((t) => (config.passagePrefix ?? '') + t.slice(0, MAX_EMBED_CHARS));
      if (doc?.notHere && !kept) throw embedError('no other machine took it, and this one may not run the model now', 'busy');
      const job = kept && (suspended || doc?.notHere) ? null : passageLane.submit({ texts: prefixed });
      if (!job) throw away();
      try {
        const { rows } = embedReply(await job.promise, prefixed.length);
        const ms = Date.now() - since;
        count('passage', 'local', rows.length, ms);
        doc?.embedded?.('local', rows.length, ms);
        return rows;
      } finally {
        armPassageReaper();
      }
    },

    ...(config.dbPath ? { rescore, recallRead, rescoreStats: () => ({ ...rescoreStats }) } : {}),

    async releasePassageWorker() {
      if (disposed || !passageLane.running() || !passageLane.idle()) return false;
      if (passageIdleTimer) clearTimeout(passageIdleTimer);
      await passageLane.terminate();
      return true;
    },

    async suspend() {
      if (suspended || disposed) return;
      suspended = true;
      if (passageIdleTimer) clearTimeout(passageIdleTimer);
      if (queryIdleTimer) clearTimeout(queryIdleTimer);
      await Promise.all([queryLane.terminate(), passageLane.terminate()]);
    },

    resume() {
      suspended = false;
    },

    isSuspended() {
      return suspended;
    },

    elsewhere() {
      const from = elsewhereNow();
      return { query: from?.queryReady(Infinity) === true, passages: from?.passagesReady() === true };
    },

    embedCounts: () => structuredClone(counts),

    space,

    coldLoadMs: coldLoadEstimate,

    available() {
      return moduleUrlNow() !== null;
    },

    running() {
      const up = !suspended && !disposed;
      return { query: up && queryLane.running(), passage: up && passageLane.running() };
    },

    async dispose() {
      disposed = true;
      queryCache.clear();
      if (passageIdleTimer) clearTimeout(passageIdleTimer);
      if (queryIdleTimer) clearTimeout(queryIdleTimer);
      await Promise.all([queryLane.terminate(), passageLane.terminate()]);
    },
  };
}
