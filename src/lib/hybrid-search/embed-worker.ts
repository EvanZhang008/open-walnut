/**
 * hybrid-search embedding worker (a child process the host forks over IPC).
 *
 * Lives in its own process because model load (~10s cold) and tokenization are
 * synchronous JS — running them on the host thread would freeze every route
 * in a web process (the exact incident class that killed the old engine's
 * reranker). ONNX inference itself runs in onnxruntime's native pool, but the
 * process boundary makes the whole path unable to hurt the caller, a forced
 * stop included (embedder.ts says why it is not a worker thread).
 *
 * Config arrives as JSON in the EMBED_WORKER_CONFIG_ENV variable.
 * Protocol (host side: embedder.ts):
 *   in  : { id, texts: string[], recallK?, recallBy? }  texts arrive prefixed + truncated;
 *         recallBy (epoch ms): how long the answer may wait for a read of the recall's matrix
 *   out : { id, buf: ArrayBuffer, dims, recall?, recallMissing? }  Int8Array rows, one per text;
 *         recallMissing: the matrix was not read by then (the next recall finds it)
 *         { id, error: string }
 *   in  : { id, rescore: { vec: ArrayBuffer, ids: number[] } }  the semantic
 *         rescore (query lane): vec is the query's Int8 vector, ids the pool's docs
 *   out : { id, rescore: { ids: number[], cos: number[] } }  max cosine per doc
 *         over its doc_vec rows (rows of another length skipped; a doc with no
 *         usable vector is absent), or { id, error }
 *   in  : { id, rescore: { vec, ids, dbPath, recall: { stopAt } } }  a borrower's
 *         recall (borrowed-embedder.ts): each doc's seq 0 vector only, read until
 *         stopAt (epoch ms), yielding between statements to the jobs behind it
 *   out : { id, rescore: { ids, cos, partial } }  partial: it stopped at stopAt
 *   in  : { id, probe: { model } }  `walnut __selftest`: load the library the way
 *         a job does and run `model` (a one-node ONNX graph) on its onnxruntime
 *   out : { id, probe: { pipeline, y } }
 *
 * Vectors are mean-pooled, L2-normalized, then quantized to int8
 * (round(v*127)): 384 bytes per vector, and cosine survives quantization to
 * ~1e-3, far below ranking noise.
 *
 * Semantic recall (recallK set): after embedding texts[0], brute-force cosine
 * over every doc's LEVEL-0 vector (12k docs ≈ 12MB, ~10-20ms) and attach the
 * top-K docIds. Runs HERE because the scan is sync CPU the host event loop
 * must never pay; the worker reads the index through its own READONLY
 * connection, and a search never waits for the matrix to be read again (doc-matrix.ts).
 *
 * Semantic rescore (rescore job): the pool's vectors are read HERE for the same
 * reason. On a big index every doc_vec row spills to an overflow page, so the
 * read is ~2 random page reads per vector, 800 to 2200 vectors per query: cold
 * I/O that measured 270-480 ms per call on the host thread in production. It
 * never loads the model, and reuses one readonly connection.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database, { type Database as SqliteDb } from '../sqlite.js';
import { createDocMatrix, matrixWaitMs } from './doc-matrix.js';
import { readMaxCosines, readRecallCosines } from './doc-vec-cosine.js';

const requireModule = createRequire(import.meta.url);

interface WorkerConfig {
  /** A downloaded copy of @huggingface/transformers (file URL of its entry); absent: the package. */
  moduleUrl?: string;
  modelId: string;
  dims: number;
  /** transformers.js dtype, default 'q8'. */
  dtype?: string;
  cacheDir?: string;
  /** 'mean' (default; e5 family) or 'last' (Qwen3-Embedding family — the
   *  pipeline API doesn't support last-token pooling, so that path drops to
   *  AutoTokenizer/AutoModel and pools by attention mask manually). */
  pooling?: 'mean' | 'last';
  /** Index db file for the recall lane and the rescore; absent = both disabled. */
  dbPath?: string;
  /** Which embedder lane started this worker (embedder.ts makeLane). */
  lane?: 'query' | 'passage';
  /** onnxruntime's threads, default 2. */
  threads?: number;
}

interface Job {
  id: number;
  texts: string[];
  recallK?: number;
  recallBy?: number;
}

// Twin of EMBED_WORKER_CONFIG_ENV in embedder.ts (this entry imports nothing
// from the host side, so its bundle stays the worker alone).
const config = JSON.parse(process.env.HYBRID_SEARCH_EMBED_WORKER_CONFIG ?? '{}') as WorkerConfig;

/** A reply to the host; dropped when the host has gone. */
function reply(msg: object): void {
  if (process.connected) process.send?.(msg, undefined, undefined, () => {});
}

/**
 * onnxruntime session thread caps. Left to its default, ort-node sizes its
 * intra-op pool to the machine's cores — measured on a 14-core Mac as SEVEN
 * threads pinned at ~45% CPU each for the hours a vector backfill runs,
 * starving every other process (and the server's own event loop) of cores.
 * Embedding is a background lane; two threads keep it far off the interactive
 * path while only ~2x-ing per-batch latency. The host asks for fewer where it
 * has fewer cores (embedder.ts, usable-cores.ts).
 */
const ORT_THREADS = { intraOpNumThreads: config.threads ?? 2, interOpNumThreads: 1 };

/**
 * Per-lane session options. The passage lane turns weight prepacking off:
 * onnxruntime keeps a packed copy of every quantized weight beside the
 * original, about 390 MB on the default model, measured 2026-10-25 on
 * qwen3-0.6b q8 (footprint after load 1.55 GB with it, 1.17 GB without). It
 * costs the background backfill about 5% more CPU per passage, and the vectors
 * are byte-identical. The query lane keeps it: a short query embeds in 143 ms
 * with packed weights and 253 ms without (p50), and the search path gives the
 * semantic rescore 150 ms.
 */
const ORT_LANE_OPTIONS = {
  query: ORT_THREADS,
  passage: { ...ORT_THREADS, extra: { session: { disable_prepacking: '1' } } },
};
const ORT_SESSION_OPTIONS = ORT_LANE_OPTIONS[config.lane ?? 'query'];

/**
 * The model outputs to fetch. A decoder export (Qwen3-Embedding) also returns
 * its key/value cache, two tensors per layer (56 on qwen3-0.6b, up to 117 MB
 * for one 512-token passage), which transformers.js copies into JS on every
 * run and this worker never reads; that churn held the passage worker about
 * 600 MB above its loaded size. Asking onnxruntime for the hidden state alone
 * leaves the vectors byte-identical.
 */
const FETCH_ONLY = ['last_hidden_state'];

/** Make every run of `session` fetch only `outputs` (the session belongs to
 *  transformers.js, which calls run(feeds) and reads the outputs it gets). */
function fetchOnly(session: unknown, outputs: string[]): void {
  const s = session as { outputNames?: string[]; run?: (feeds: unknown, ...rest: unknown[]) => Promise<unknown> } | undefined;
  if (!s?.run || !outputs.every((name) => s.outputNames?.includes(name))) return;
  const run = s.run.bind(s);
  s.run = (feeds: unknown) => run(feeds, outputs);
}

type Extractor = (
  texts: string[],
  opts: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

let extractorPromise: Promise<Extractor> | null = null;

/** The model library: the downloaded component's copy when the host named one, else the package. */
async function importTransformers(): Promise<typeof import('@huggingface/transformers')> {
  return config.moduleUrl ? await import(config.moduleUrl) : await import('@huggingface/transformers');
}

function loadExtractor(): Promise<Extractor> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const transformers = await importTransformers();
      if (config.cacheDir) {
        (transformers.env as { cacheDir?: string }).cacheDir = config.cacheDir;
      }
      if (config.pooling === 'last') return loadLastTokenExtractor(transformers);
      const pipe = await transformers.pipeline('feature-extraction', config.modelId, {
        dtype: (config.dtype ?? 'q8') as 'q8',
        device: 'cpu',
        session_options: ORT_SESSION_OPTIONS,
      });
      fetchOnly((pipe as unknown as { model?: { sessions?: Record<string, unknown> } }).model?.sessions?.model, FETCH_ONLY);
      return pipe as unknown as Extractor;
    })();
    // A transient first-load failure (network blip during the model fetch)
    // must not be cached as a permanent rejection — clear so the next job
    // retries the load. The current job still sees the error.
    extractorPromise.catch(() => { extractorPromise = null; });
  }
  return extractorPromise;
}

/** Last-token pooling via the low-level API: run the encoder, take each
 *  sequence's last attention-masked token, L2-normalize. Returns the same
 *  shape contract the pipeline path produces. */
/**
 * The tokenizer silently truncates at this length, and because this path pools
 * on the LAST token a truncated passage produces a vector describing only its
 * prefix — no error, no shorter output, nothing downstream can notice.
 * chunk.ts sizes passages to stay under it; this is the check that the estimator
 * actually succeeded, and it is the authoritative detector for that invariant.
 */
const TOKENIZER_MAX_LENGTH = 512;
let truncatedPassages = 0;
let truncationWarnedAt = 0;
/** Throttle: one line per 100 truncations, so a systematic estimator failure is
 *  loud once and never floods an hours-long backfill. */
const TRUNCATION_WARN_EVERY = 100;

function reportIfTruncated(inputs: unknown): void {
  const ids = (inputs as { input_ids?: { dims?: number[] } }).input_ids;
  const seqLen = ids?.dims?.[1];
  // Padding makes every row in the batch the same length, so `seqLen` at the cap
  // means AT LEAST one passage was truncated. Counting rows exactly would need
  // the attention mask; "at least one" is what the invariant cares about.
  if (typeof seqLen !== 'number' || seqLen < TOKENIZER_MAX_LENGTH) return;
  truncatedPassages++;
  if (truncatedPassages - truncationWarnedAt < TRUNCATION_WARN_EVERY
    && truncationWarnedAt !== 0) return;
  truncationWarnedAt = truncatedPassages;
  console.warn(
    `[embed-worker] passage hit the ${TOKENIZER_MAX_LENGTH}-token cap and was `
    + `truncated (${truncatedPassages} batch(es) so far). The passage policy in `
    + `chunk.ts is meant to prevent this — its token estimator is under-counting `
    + `for some script, and those vectors describe only the start of their text.`,
  );
}

async function loadLastTokenExtractor(
  transformers: typeof import('@huggingface/transformers'),
): Promise<Extractor> {
  const tokenizer = await transformers.AutoTokenizer.from_pretrained(config.modelId);
  const model = await transformers.AutoModel.from_pretrained(config.modelId, {
    dtype: (config.dtype ?? 'q8') as 'q8',
    device: 'cpu',
    session_options: ORT_SESSION_OPTIONS,
  });
  fetchOnly((model as unknown as { sessions?: Record<string, unknown> }).sessions?.model, FETCH_ONLY);
  return (async (texts: string[]) => {
    const inputs = await tokenizer(texts, { padding: true, truncation: true, max_length: TOKENIZER_MAX_LENGTH });
    reportIfTruncated(inputs);
    const out = await model(inputs);
    const hidden = out.last_hidden_state as { dims: number[]; data: Float32Array };
    const [batch, seq, dim] = hidden.dims;
    const mask = inputs.attention_mask as { data: ArrayLike<number | bigint> };
    const data = new Float32Array(batch * dim);
    for (let b = 0; b < batch; b++) {
      let last = 0;
      for (let s = 0; s < seq; s++) {
        if (Number(mask.data[b * seq + s]) === 1) last = s;
      }
      const row = hidden.data.subarray((b * seq + last) * dim, (b * seq + last + 1) * dim);
      let norm = 0;
      for (let i = 0; i < dim; i++) norm += row[i] * row[i];
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < dim; i++) data[b * dim + i] = row[i] / norm;
    }
    return { data, dims: [batch, dim] };
  }) as Extractor;
}

function quantize(row: Float32Array): Int8Array {
  const out = new Int8Array(row.length);
  for (let i = 0; i < row.length; i++) {
    const q = Math.round(row[i] * 127);
    out[i] = q > 127 ? 127 : q < -127 ? -127 : q;
  }
  return out;
}

// ── semantic recall (doc-matrix.ts) ──

const matrix = createDocMatrix(config.dims);

/**
 * The worker's READONLY connections, one per index file, kept open across jobs:
 * WAL supports readers in other processes, and this worker must never be able
 * to write or lock the host's handle. config.dbPath is its own index; a rescore
 * job may name another (an index borrowing this embedder, borrowed-embedder.ts).
 * Reopened when the file at a path is no longer the one it opened (a rebuilt or
 * replaced index), and after any error.
 */
const indexConns = new Map<string, { db: SqliteDb; dev: number; ino: number }>();

function indexDb(dbPath = config.dbPath): SqliteDb | null {
  if (!dbPath) return null;
  const st = fs.statSync(dbPath);
  let conn = indexConns.get(dbPath);
  if (conn && (conn.dev !== st.dev || conn.ino !== st.ino)) {
    dropIndexDb(dbPath);
    if (dbPath === config.dbPath) matrix.forget();
    conn = undefined;
  }
  if (!conn) {
    conn = { db: new Database(dbPath, { readonly: true, fileMustExist: true }), dev: st.dev, ino: st.ino };
    indexConns.set(dbPath, conn);
  }
  return conn.db;
}

function dropIndexDb(dbPath = config.dbPath): void {
  if (!dbPath) return;
  try { indexConns.get(dbPath)?.db.close(); } catch { /* reopened on the next job either way */ }
  indexConns.delete(dbPath);
}

interface RescoreJob { id: number; rescore: { vec: ArrayBuffer; ids: number[]; dbPath?: string; recall?: { stopAt: number } } }

/** A turn of the event loop: the IPC messages that arrived meanwhile are handled first. */
const yieldToMessages = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/** A borrower's recall job (protocol above): async, so a search job that arrives mid-read goes first. */
async function recallRead(job: RescoreJob & { rescore: { recall: { stopAt: number } } }): Promise<object> {
  try {
    const db = indexDb(job.rescore.dbPath);
    if (!db) return { id: job.id, error: 'no index db for the rescore' };
    const read = await readRecallCosines(db, new Int8Array(job.rescore.vec), job.rescore.ids, job.rescore.recall.stopAt, async () => {
      await yieldToMessages();
      if (stopping) throw new Error('embed worker stopping');
    });
    return { id: job.id, rescore: { ids: [...read.best.keys()], cos: [...read.best.values()], partial: read.partial } };
  } catch (err) {
    dropIndexDb(job.rescore.dbPath);
    return { id: job.id, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The rescore job's reply (protocol above). Synchronous: no model, no await. */
function rescore(job: RescoreJob): object {
  if (stopping) return { id: job.id, error: 'embed worker stopping' };
  try {
    const db = indexDb(job.rescore.dbPath);
    if (!db) return { id: job.id, error: 'no index db for the rescore' };
    const best = readMaxCosines(db, new Int8Array(job.rescore.vec), job.rescore.ids);
    return { id: job.id, rescore: { ids: [...best.keys()], cos: [...best.values()] } };
  } catch (err) {
    dropIndexDb(job.rescore.dbPath);
    return { id: job.id, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Start reading the recall's matrix when it is due, beside the inference. Resolves false when it could not be read. */
function matrixUpToDate(): Promise<boolean> {
  try {
    if (!config.dbPath) return Promise.resolve(false);
    const db = indexDb();
    if (!db) return Promise.resolve(false);
    if (!matrix.due()) return Promise.resolve(true);
    return matrix.refresh(db, async () => {
      await yieldToMessages();
      if (stopping) throw new Error('embed worker stopping');
    }).then(() => true, () => {
      // Only the connection this read used: the index may be another file, on another one, by now.
      if (config.dbPath && indexConns.get(config.dbPath)?.db === db) dropIndexDb();
      return false;
    });
  } catch {
    dropIndexDb();
    return Promise.resolve(false);
  }
}

/** The nearest docs of this worker's own index; null when its matrix is not read yet.
 *  Recall is an enhancement: no index, or a failed read, is no recall. */
async function recallTopK(queryVec: Int8Array, k: number, upToDate: Promise<boolean>, by: number): Promise<Array<{ docId: number; cos: number }> | null> {
  const waitMs = matrixWaitMs(matrix.ready(), by, Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = await Promise.race([
    upToDate,
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); }),
  ]);
  clearTimeout(timer);
  return matrix.nearest(queryVec, k) ?? (read === false ? [] : null);
}

/**
 * How this worker ends. Exiting while onnxruntime is inside a run aborts the
 * process ("libc++abi: terminating due to uncaught exception of type
 * Napi::Error", exit 134); when this was a worker thread, that took the host
 * with it (the production server, 2026-09-29). So the worker still ends only
 * between runs: the host sends { stop: true }, and a host that died without
 * killing its workers on the way out (embedder.ts) closes the IPC channel;
 * either way the worker exits once its jobs have finished. A run that never
 * finishes is the host's to kill or, with the host gone, ends at
 * ORPHAN_EXIT_MS.
 */
let activeJobs = 0;
let stopping = false;
const ORPHAN_EXIT_MS = 30_000;

function exitIfDrained(): void {
  if (stopping && activeJobs === 0) process.exit(0);
}

process.on('disconnect', () => {
  stopping = true;
  exitIfDrained();
  setTimeout(() => process.exit(0), ORPHAN_EXIT_MS).unref();
});

interface Probe { id: number; probe: { model: Uint8Array } }

type Ort = {
  InferenceSession: { create(model: Uint8Array): Promise<{ run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>> }> };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
};

/** The library loads here as a job loads it, and its onnxruntime runs a model in this process. */
async function probe(job: Probe): Promise<void> {
  try {
    const transformers = await importTransformers();
    // The onnxruntime next to the library: the component's own copy when it is one.
    const req = config.moduleUrl ? createRequire(fileURLToPath(config.moduleUrl)) : requireModule;
    const ort = req('onnxruntime-node') as Ort;
    const session = await ort.InferenceSession.create(job.probe.model);
    const out = await session.run({ x: new ort.Tensor('float32', Float32Array.from([1.5, -2]), [2]) });
    reply({ id: job.id, probe: { pipeline: typeof transformers.pipeline, y: Array.from(out.y.data) } });
  } catch (err) {
    reply({ id: job.id, error: err instanceof Error ? err.message : String(err) });
  } finally {
    activeJobs--;
    exitIfDrained();
  }
}

process.on('message', (msg: Job | Probe | RescoreJob | { stop: true }) => {
  if ('stop' in msg) {
    stopping = true;
    exitIfDrained();
    return;
  }
  if ('rescore' in msg) {
    const { recall } = msg.rescore;
    if (!recall || stopping) {
      reply(rescore(msg));
      return;
    }
    activeJobs++;
    void recallRead({ ...msg, rescore: { ...msg.rescore, recall } }).then(reply).finally(() => {
      activeJobs--;
      exitIfDrained();
    });
    return;
  }
  if ('probe' in msg) {
    activeJobs++;
    void probe(msg);
    return;
  }
  const job = msg;
  if (stopping) {
    reply({ id: job.id, error: 'embed worker stopping' });
    return;
  }
  activeJobs++;
  void (async () => {
    try {
      const upToDate = job.recallK ? matrixUpToDate() : null;
      // A model that does not load (a failed download, a bad file) is said apart from a text
      // that fails to embed: the host ends this worker and waits before it loads again.
      const extractor = await loadExtractor().catch((err: unknown) => {
        throw Object.assign(err instanceof Error ? err : new Error(String(err)), { modelLoad: true });
      });
      const result = await extractor(job.texts, { pooling: 'mean', normalize: true });
      const dims = result.dims[result.dims.length - 1];
      const out = new Int8Array(job.texts.length * dims);
      for (let row = 0; row < job.texts.length; row++) {
        out.set(quantize(result.data.subarray(row * dims, (row + 1) * dims) as Float32Array), row * dims);
      }
      const recall = job.recallK && upToDate
        ? await recallTopK(out.subarray(0, dims), job.recallK, upToDate, job.recallBy ?? Infinity)
        : undefined;
      reply({ id: job.id, buf: out.buffer, dims, ...(recall === null ? { recall: [], recallMissing: true } : { recall }) });
    } catch (err) {
      reply({
        id: job.id,
        error: err instanceof Error ? err.message : String(err),
        ...((err as { modelLoad?: boolean } | null)?.modelLoad ? { stage: 'load' } : {}),
      });
    } finally {
      activeJobs--;
      exitIfDrained();
    }
  })();
});
