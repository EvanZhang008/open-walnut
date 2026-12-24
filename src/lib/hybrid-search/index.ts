/**
 * hybrid-search — self-contained hybrid (keyword + optional semantic) search
 * over SQLite FTS5 with an identifier-aware tokenizer.
 *
 * This directory is written as a standalone library: no imports outside
 * `node:*`, `../sqlite.js` (the SQLite module, on Node and on bun),
 * `@huggingface/transformers` and sibling files (enforced by
 * tests/lib/hybrid-search-boundary.test.ts). Publishing it later is: copy the
 * directory and ../sqlite.ts, add a package.json.
 *
 * Usage:
 *   const index = createSearchIndex({ dbPath: '/path/search.sqlite' });
 *   index.upsert({ kind: 'task', ref: 't1', title: '…', updatedAt: Date.now() });
 *   const hits = index.search('kind event operator');   // phase 2
 */

import { hostname } from 'node:os';
import {
  openSearchDb,
  collectStats,
  countDocs,
  deleteMeta,
  getMeta,
  hasAnyDoc,
  REBUILD_PENDING_META,
  stampFtsVersions,
  setMeta,
  writeWithoutWaiting,
  optimizeIndex,
  readStoredDoc,
  type DocCard,
  type SearchDb,
  type IndexStats,
  type StoredDoc,
} from './db.js';
import {
  createWriter,
  MISSING_VEC_SCAN_LIMIT,
  type Doc,
  type DocChangeListener,
  type MissingVecCursor,
  type UpsertResult,
  type Writer,
} from './writer.js';
import {
  createReplicaWriter,
  exportReplicaDocs,
  replicaDocsFromWorker,
  replicaStates,
  replicaStatesOf,
  replicaTags,
  replicaTagsOf,
  replicaTagsOfQuery,
  replicaTagsQuery,
  type ReplicaDoc,
  type ReplicaImportResult,
  type ReplicaStateRow,
  type ReplicaTagRow,
} from './replica.js';
import { TOKENIZER_VERSION, tokenize, type TokenStreams } from './tokenizer.js';
import {
  keywordHits,
  DEFAULT_DF_THRESHOLD,
  RECENCY_HALF_LIFE_DAYS,
  W_RECENCY,
  type KeywordHit,
} from './query.js';
import { forgetSpellingCorrections, saveConfirmedSpelling, spellingCorrections, spellingRowsSaved } from './stored-typos.js';
import { keptReader, readFallback, ReaderClosedError } from '../sqlite-read-worker.js';
import { searchReader as createSearchReader, SearchWorkerError } from './search-reader.js';
import { isSqliteBusy } from '../sqlite.js';
import { lateIndexBuild } from '../sqlite-late-index.js';
import { createEmbedder, embedFailureKind, RESCORE_BUDGET_MS, type EmbedCounts, type Embedder, type RescoreStats } from './embedder.js';
import type { EmbedElsewhere, EmbedSpace, PassageSource } from './embed-elsewhere.js';
import { createVectorReads } from './vector-reads.js';
import { sampleStoredPassages, type StoredPassage } from './stored-passages.js';
import { readMaxCosines } from './doc-vec-cosine.js';
import { borrowedEmbedder, embedderLoanOf, registerEmbedderLoan } from './borrowed-embedder.js';
import { SCOPED_RECALL_MAX_DOCS, scopedRecall } from './scoped-recall.js';
import { passageKey } from './vector-reuse.js';
import {
  fitsOnePassage,
  passagesForDoc,
  passagesFromStart,
  DEFAULT_PASSAGE_POLICY,
  PASSAGE_POLICY_VERSION,
  type PassagePolicy,
} from './chunk.js';

export type { Doc, DocChangeListener, MissingVecCursor, UpsertResult, IndexStats, TokenStreams };
export type { ReplicaDoc, ReplicaImportResult, ReplicaStateRow, ReplicaTagRow, ReplicaVecState } from './replica.js';
export { tokenize, TOKENIZER_VERSION, DEFAULT_DF_THRESHOLD, MISSING_VEC_SCAN_LIMIT };
export { cosineInt8, createEmbedder } from './embedder.js';
export type { EmbedCounts, RescoreStats } from './embedder.js';
export { MAX_EMBED_CHARS } from './embedder.js';
export type { EmbedElsewhere, EmbedSpace, PassagesElsewhere, PassageSource } from './embed-elsewhere.js';
export type { StoredPassage } from './stored-passages.js';
export { docStampsOfKind, writeWithoutWaiting } from './db.js';
export {
  passagesForDoc,
  estimateTokens,
  clipToTokenBudget,
  splitToBudget,
  DEFAULT_PASSAGE_POLICY,
  PASSAGE_POLICY_VERSION,
  PASSAGE_TOKEN_BUDGET,
  PASSAGE_MAX_CHARS,
  MAX_CHUNKS_PER_DOC,
  SEQ0_LEAD_SHARE,
} from './chunk.js';
export type { PassagePolicy, PassageSet, OverflowPolicy } from './chunk.js';

export type LogFn = (
  level: 'debug' | 'info' | 'warn' | 'error',
  msg: string,
  data?: Record<string, unknown>,
) => void;

export interface KindConfig {
  /** Final score multiplier for this kind (default 1.0). */
  weight?: number;
  /**
   * Passage-layout override. Omit for `DEFAULT_PASSAGE_POLICY`, which spreads
   * an over-cap body so both ends survive. Chronological bodies (session
   * transcripts) should pass `{ overflow: 'tail' }`.
   *
   * Replaces the old `chunkVectors` boolean: EVERY kind is chunked now, because
   * the unchunked branch embedded only a fixed prefix of the body and dropped
   * the rest without telling anyone.
   */
  passages?: Partial<PassagePolicy>;
  /**
   * How much a query term counts toward coverage when a doc of this kind holds it only in
   * its note while it has a summary that does not (0..1, default 1). See
   * KeywordSearchOptions.noteOnlyCoverage.
   */
  noteOnlyCoverage?: number;
}

export interface EmbedderConfig {
  /** Model id resolvable by @huggingface/transformers. */
  modelId: string;
  dims: number;
  /** Some models (e5 family) require asymmetric prefixes. */
  queryPrefix?: string;
  passagePrefix?: string;
  /** transformers.js dtype (default 'q8'). */
  dtype?: string;
  cacheDir?: string;
  /** Pooling: 'mean' (default; e5 family) or 'last' (Qwen3-Embedding). */
  pooling?: 'mean' | 'last';
  /** Compiled embed-worker.js location. Required when the caller bundles this
   *  library; defaults to the sibling file (correct un-bundled). */
  workerPath?: string | URL;
  /** Release the query worker (a full model copy) after this long without a
   *  query; the next query reloads it. Default 10 min; 0 keeps it resident. */
  queryIdleMs?: number;
  /** Start the passage worker through a launcher that execs node (for
   *  example a scheduling clamp): fork runs `execPath [...execArgv, worker]`,
   *  so execArgv must end with the node binary. Omitted: plain node. The query
   *  worker never takes it: a search waits for its answer. */
  passageLauncher?: WorkerLauncher;
  /** Where the worker imports @huggingface/transformers from, asked at every
   *  worker start: a URL (a downloaded copy), undefined (the bare package), or
   *  null (not on this machine yet: no worker starts, nothing counts as a
   *  crash, and the backfill holds its place until it is). */
  moduleUrl?: () => string | null | undefined;
  /** Another machine that embeds with this same model (embed-elsewhere.ts), asked at every use; null
   *  or omitted: everything is embedded here. It gives a query its vector while no warm worker is
   *  here, and passages before this machine's own passage worker. */
  elsewhere?: () => EmbedElsewhere | null;
  /** Niceness (0 to 19) of the passage worker's process. Omitted: the host's own. */
  passageNice?: number;
}

export interface WorkerLauncher {
  execPath: string;
  execArgv: string[];
}

export interface SearchIndexOptions {
  /** Absolute path, or ':memory:' for tests. */
  dbPath: string;
  /** Per-kind scoring/behavior config. Kinds are arbitrary caller strings;
   *  unknown kinds get defaults. */
  kinds?: Record<string, KindConfig>;
  /** Omit for a pure keyword engine (also the degraded/replica mode). */
  embedder?: EmbedderConfig;
  /** The search worker gives back its page cache after this long without a request (search-reader.ts,
   *  default SEARCH_WORKER_IDLE_MS; 0 never). */
  searchWorkerIdleMs?: number;
  /** Start the search worker this long after the open (unless a search started it first), so the
   *  first search does not pay for its start (about 100 ms). Unset: on the first search. */
  warmSearchWorkerAfterMs?: number;
  /** Embed with this other index's embedder instead of starting one (borrowed-embedder.ts):
   *  one model in memory for both, the same vector space, the lender's workers and lifecycle.
   *  Its recall lane is a capped scan of its own vectors (the newest BORROWED_RECALL_MAX_DOCS),
   *  read like the rescore, in the lender's query worker on this file. Ignored with `embedder`;
   *  keyword only when the lender has no embedder. */
  borrowEmbedder?: SearchIndex;
  /** Tokens with document frequency above this fraction of the corpus are
   *  excluded from the OR recall lane (kept in the AND lane). Default 0.15. */
  dfThreshold?: number;
  logger?: LogFn;
  /** Told the id of each doc whose text or vectors a write changed (null after
   *  a rebuild: any doc may have). Only take note here; it runs inside the
   *  write's transaction. Replicating hosts use it to keep a manifest current. */
  onDocChange?: DocChangeListener;
}

export interface SearchOptions {
  kinds?: string[];
  /** Only docs whose ref starts with one of these (one owner's docs inside a kind). Recall is over
   *  the scope itself, not the index's best filtered after: the keyword lanes match inside a small
   *  scope (query.ts SCOPED_LANE_MAX_IDS) and the recall by meaning reads the scope's own vectors
   *  (scoped-recall.ts). The same scoring. Absent: every doc, and none of this runs. */
  refPrefixes?: string[];
  limit?: number;
  /** Budget for the semantic rescore; on expiry keyword results return as-is.
   *  Default 150ms when an embedder is configured; 0 disables the rescore. */
  semanticDeadlineMs?: number;
  /** Told the semantic state of this search (the ScoredHit.semantic ladder)
   *  even when no hit came back: an empty answer from a lane whose worker was
   *  cold says nothing about what a warm one would find. */
  onSemantic?: (state: string) => void;
  /** Told when the recall by meaning stopped at its time before reading every doc (a borrower's,
   *  borrowed-embedder.ts): the answer's by-meaning half is partial. */
  onRecallPartial?: () => void;
  /** The caller no longer wants the answer (the browser dropped the request): a read still waiting
   *  for a search worker leaves its queue, and the search rejects with the signal's reason. */
  signal?: AbortSignal;
  /** The clock the recency term reads (default Date.now() at the search). A plain number, so it
   *  crosses to the search worker; a test over fixed dates pins it, or its order moves with the calendar. */
  now?: number;
}

export interface BackfillVectorsResult {
  embedded: number;
  /** True when this walk reached the end of the missing-vectors list. */
  drained: boolean;
  /** Pass back into the next call to resume the walk without re-scanning
   *  already-visited docs. Start a fresh pass with null/undefined. */
  cursor: MissingVecCursor | null;
  /** Doc rows the walk examined. Absent on the paths that never scanned (no
   *  embedder, suspended). */
  scanned?: number;
  /** Docs the walk handed this call (absent when it handed none). */
  docs?: number;
  /** Passage inferences this call ran. */
  passages?: number;
  /** Passages whose vector was a spare of their doc (vector-reuse.ts): no inference. */
  spares?: number;
  /** `passages` by the kind of their doc (absent when it ran none). */
  passagesByKind?: Record<string, number>;
  /** `passages` by who embedded them ('local', or another machine's name), with the time they took. */
  passagesBy?: Record<string, { passages: number; ms: number }>;
  /** Why the call stopped before its docs were done: a live query wanted the
   *  worker, the call used up `budgetMs`, or the machine that embeds for this one had no
   *  room (`busy`). The cursor is then the one passed
   *  in, and the next call resumes where this one stopped. */
  yielded?: 'query' | 'budget' | 'busy';
  /** Docs passed over: the model is away here and no other machine that answers may read them.
   *  They still miss vectors, though the walk went past them: the caller's next walk must reach
   *  down to `lowestUpdatedAt` again. */
  waiting?: { docs: number; lowestUpdatedAt: number };
  /** Docs passed over because they still change (BackfillVectorsOptions.stillChanging), by id. Like
   *  the ones `waiting`, they still miss vectors, and the next walk must reach `lowestUpdatedAt`. */
  settling?: { ids: number[]; lowestUpdatedAt: number };
  /** The embed worker is not working (it cannot start, or a probe after a
   *  failure did not answer). No doc was blamed; try again later. */
  stalled?: true;
}

export interface UpsertVectorCounts {
  docs: number;
  passages: number;
  reused: number;
  unsplit: number;
  /** Of `compared` passages (of upserts that knew the passages before), the ones whose text was there
   *  before: what the splitter kept, where `reused` also needs that text to have had its vector. */
  same: number;
  compared: number;
}

export interface BackfillVectorsOptions {
  batchDocs?: number;
  cursor?: MissingVecCursor | null;
  excludeKinds?: string[];
  /** Skip docs older than this — set it to a floor an earlier drained pass
   *  already cleared, so the steady-state walk is a range seek instead of a
   *  whole-table sweep. Omit for the periodic full self-heal pass. */
  minUpdatedAt?: number;
  /** Doc rows ONE call may examine (see MISSING_VEC_SCAN_LIMIT). */
  scanLimit?: number;
  /** Skip docs with a note longer than this — the light phase of a two-phase
   *  walk, so cheap single-passage docs are not starved behind whales. */
  maxNoteChars?: number;
  /**
   * Wall-clock budget for one call. Once it is spent, the call stops between
   * two passages (after at least one), keeps what it embedded and returns, so
   * a batch of whales hands control back to its caller's pacing every few
   * seconds instead of after minutes. The check is a clock read between
   * awaits: the inference itself runs in the worker process. Omitted: no limit.
   */
  budgetMs?: number;
  /** Only other machines may embed (EmbedderConfig.elsewhere): a doc none of them may read is passed
   *  over (BackfillVectorsResult.waiting), and this machine's worker is not started. */
  notHere?: boolean;
  /** Whether a doc is changing too fast to embed now: of more than one passage, it is passed over
   *  (BackfillVectorsResult.settling). A doc of one passage is not asked about. */
  stillChanging?: (doc: { id: number; kind: string; ref: string; updatedAt: number }) => boolean;
}

export type { StoredDoc } from './db.js';

/** One scored hit with every component exposed — scores must stay explainable. */
export interface ScoredHit {
  kind: string;
  ref: string;
  title: string;
  score: number;
  components: {
    bm25Strict: number;
    bm25Relaxed: number;
    coverage: number;
    exactIdent: number;
    /** Matched by the doc's OWN ref (exact 1.0 / prefix-discounted). */
    selfIdent: number;
    recency: number;
    cosine?: number;
  };
  updatedAt: number;
  /** State of the semantic blend: 'ok' (rescored), 'cold' (no candidate had
   *  vectors yet — backfill pending), 'timeout', 'skipped', 'disabled'. */
  semantic?: string;
}

/**
 * Per-query timing breakdown of the hybrid path, published to whoever registered
 * a `setQuerySegmentObserver`.
 *
 * Why an observer instead of a metrics import: this directory may not import
 * walnut code (see the header + tests/lib/hybrid-search-boundary.test.ts), so
 * the library measures and the HOST decides where the numbers go. Fields are
 * plain numbers/enums on purpose — a metrics label must stay low-cardinality,
 * so the raw query text is deliberately NOT part of this record (it only ever
 * reaches the slow-query log line, capped).
 */
export interface QuerySegments {
  /** Keyword lanes (FTS5 strict + relaxed + pool assembly). */
  keywordMs: number;
  /** Query embedding + doc-level KNN recall round-trip (0 when skipped). */
  embedMs: number;
  /** Vector fetch + cosine blend + demotion/slot caps. */
  rescoreMs: number;
  totalMs: number;
  /** Same ladder as ScoredHit.semantic: ok / cold / timeout / skipped / disabled. */
  semantic: string;
  /** How the embedding was served (see QueryEmbedding.source). 'none' = no
   *  vector was obtained at all: either the step was skipped or the worker
   *  missed its deadline — `semantic` says which ('skipped'/'disabled' vs
   *  'timeout'). */
  embedSource: 'worker' | 'cache' | 'cache-vec' | 'elsewhere' | 'none';
  /** Who embedded it, when another machine did. */
  embedBy?: string;
  /** Keyword pool size handed to the rescore (before the recall union). */
  poolSize: number;
  /** Docs the semantic recall union added to the pool. */
  recallAdded: number;
}

export type QuerySegmentObserver = (segments: QuerySegments) => void;

let segmentObserver: QuerySegmentObserver | null = null;

/** Host hook for query timings; pass null to detach. Never throws into the
 *  search path — an observer bug must not break a search. */
export function setQuerySegmentObserver(observer: QuerySegmentObserver | null): void {
  segmentObserver = observer;
}

/** A hybrid query slower than this logs ONE warn line with its segments. Under
 *  the 150ms embed deadline plus the keyword lanes, anything past half a second
 *  means the machine (or the pool) is the problem, and the split says which. A caller that gave its
 *  semantic half longer than this (an agent's 2.5 s) and got it within that time is not slow: those
 *  lines raised a health alarm for searches that did what they were asked (2026-12-24). One that
 *  waited and still went without is logged from here on, whatever it gave. */
export const SLOW_QUERY_LOG_MS = 500;
/**
 * Minimum gap between two slow-query warn lines.
 *
 * The threshold fires per LANE, not per request: one /api/search runs three legs
 * (task, session, memory) and the agent lane fans several query variants out in
 * parallel, so a single keystroke-debounced burst is already a dozen candidates.
 * It also fires precisely when the machine is loaded, which is the condition it
 * exists to detect — unthrottled, that means the log of the incident you are
 * trying to read is buried under the detector's own output. One line per gap,
 * carrying how many lines it stands for and the worst total among them.
 */
export const SLOW_QUERY_LOG_MIN_GAP_MS = 10_000;
/** The search worker's miss line (logWorkerMiss): at most one per reason this often. */
export const SEARCH_WORKER_LOG_GAP_MS = 10_000;
/** Query text is unbounded (agents paste paragraphs); the log keeps a handle,
 *  not the payload. */
const LOGGED_QUERY_CHARS = 80;

/** What one kind's upserts and removes did since the index opened. */
export interface KindWriteCounts {
  /** Its text changed: the doc row, its FTS row and its vectors were written. */
  changed: number;
  /** Only its time moved: the doc row's updated_at (five index pages). */
  touched: number;
  /** Nothing moved: nothing written. */
  same: number;
  removed: number;
}

export interface IndexWriteCounts {
  kinds: Record<string, KindWriteCounts>;
  /** Spelling verdict rows written (stored-typos.ts spelling_fix). */
  spellingRows: number;
}

export interface SearchIndex {
  upsert(doc: Doc): UpsertResult;
  remove(kind: string, ref: string): boolean;
  /** Each kind's writes since the open, by what they wrote (the memory sample names them). Counted
   *  through upsert and remove only (not rebuildAll, nor a copy's import), and an upsert inside a
   *  caller's transaction that rolls back still counts: a diagnostic, not a ledger. */
  writeCounts(): IndexWriteCounts;
  search(query: string, options?: SearchOptions): ScoredHit[];
  /** Async variant: keyword lanes + semantic rescore over the candidates when
   *  an embedder is configured. Degrades to the keyword order on deadline /
   *  worker failure. The deadline bounds only the EMBEDDING step; every index
   *  read runs on the search worker (search-reader.ts), never on this thread.
   *  A search worker that is late or fails rejects (SearchWorkerError), and so do
   *  database-level errors (closed handle, corruption): callers on a request path
   *  should catch. */
  searchSemantic(query: string, options?: SearchOptions): Promise<ScoredHit[]>;
  /** Embed one batch of vector-less docs (chunked kinds get per-passage
   *  vectors). Call repeatedly until drained, passing each result's `cursor`
   *  back in; safe to interleave with writes. A doc is quarantined with a zero
   *  vector only when it is the cause: its passage failed twice in a row, each
   *  time followed by a probe the worker answered. A failure the probe does
   *  not explain away is the worker's, and the call returns `stalled`. Each
   *  quarantine is retried once by the next process (or by a content change). */
  backfillVectors(options?: BackfillVectorsOptions): Promise<BackfillVectorsResult>;
  /** What the upserts since the last call did to vectors, by kind (and resets it): docs whose
   *  text changed, passages their new text lays out, and vectors placed again because the
   *  passage text did not change. `unsplit`: changed docs this upsert did not split (new, with no
   *  vectors yet, or past REUSE_MAX_TEXT_CHARS); a doc retried after a refused batch counts twice.
   *  The backfill embeds the rest; its batch line counts only the spares it placed itself. */
  takeUpsertVectorCounts(): Record<string, UpsertVectorCounts>;
  /** Stored raw text of a doc (snippet extraction, rescoring). */
  getDoc(kind: string, ref: string): StoredDoc | null;
  /** The same for each of `keys` (a search's hits), in order, read on the search worker
   *  (search-reader.ts): rejects with SearchWorkerError when it could not answer. */
  getDocs(keys: ReadonlyArray<{ kind: string; ref: string }>, opts?: { signal?: AbortSignal }): Promise<Array<StoredDoc | null>>;
  /** Start the search worker and open its connection now, so the next search does not pay for it.
   *  False with no worker (an in-memory index, a build without one, a closed handle). */
  warmSearchWorker(): Promise<boolean>;
  /** The common spellings of the misspelled words in `text` (stored-typos.ts), for a caller to store
   *  beside it. Its vocabulary reads run on a worker thread; complete:false when they failed or did
   *  not finish (a call again looks again; the words it judged, `learned` of them this call, are
   *  remembered for an hour). */
  spellingCorrections(text: string): Promise<{ fixes: string[]; complete: boolean; learned: number }>;
  rebuildAll(docs: Iterable<Doc> | AsyncIterable<Doc>): Promise<{ inserted: number }>;
  /** Every number below, `vectors` included: a COUNT over doc_vec reads every
   *  vector page (115 MB on a real index, 2.8 s cold), so callers on a live
   *  event loop use docCounts(). */
  stats(): IndexStats;
  /** Doc counts per kind, from the kind index alone (no vector pages). */
  docCounts(): { docs: number; byKind: Record<string, number> };
  /** The index holds at least one doc: one row read. */
  hasDocs(): boolean;
  /** A host-owned entry in the index's meta table (null = absent). It lives in
   *  the index file, so it goes wherever the file goes; a version gate that
   *  empties the index keeps it, so a reader checks it against hasDocs(). */
  readHostMeta(key: string): string | null;
  /** Store (or with null, delete) a host-owned meta entry. It never waits for the lock: refused
   *  for another connection's lock, it is held in memory (readHostMeta reads it) and written once
   *  the lock frees. A process that stops first loses it (createSearchIndex heldMeta says what that
   *  costs). */
  writeHostMeta(key: string, value: string | null): void;
  optimize(): void;
  close(): void;
  /** Stop the embedding workers and wait until they are gone: a run in flight
   *  finishes first, because a process that exits under one aborts. The
   *  semantic lane then degrades to keyword order. Call before exiting. */
  stopEmbedder(): Promise<void>;
  /** Release the embedding model while the machine is short of memory: the
   *  workers stop (a run in flight finishes), searches rank by keyword (or a
   *  cached query vector), and the vector backfill holds its place without
   *  counting anything as a failure. resumeEmbedder() lets them respawn. */
  suspendEmbedder(): Promise<void>;
  resumeEmbedder(): void;
  /** Stop the passage worker now if it has no run in flight (a backfill pass
   *  just drained and the next one is minutes away). True when it stopped. */
  releasePassageWorker(): Promise<boolean>;
  /** Have the query worker loaded (its model read, downloaded on first use)
   *  and restart its idle clock, so the next search does not pay for the load.
   *  False when there is no embedder, it is suspended, or it did not answer
   *  within `deadlineMs` (default 60 s). */
  warmQueryWorker(deadlineMs?: number): Promise<boolean>;
  /** How this process's semantic rescores ended (answered, or why keyword order), or null
   *  when the rescore runs in-thread (an index the worker cannot see) or no embedder. */
  rescoreStats(): RescoreStats | null;
  /** Write transactions refused at BEGIN because another connection held the lock (each is put
   *  off to its caller's next try, db.ts SEARCH_BEGIN_WAIT_MS), since the index opened. */
  beginBusyRefusals(): number;
  /** `write` now, and while another connection holds the write lock (it was refused at BEGIN),
   *  again a moment later off the loop, until it goes through; it throws what `write` threw for
   *  any other failure, or once the index is closed. */
  whenUnlocked<T>(write: () => T): Promise<T>;
  /** While this file's late indexes are built (sqlite-late-index.ts: the build holds the write
   *  lock, about 10 s once per file on a large index), settled when the build ends; else null. A
   *  write refused meanwhile can go again then, not on its caller's backoff. */
  lateIndexBuild(): Promise<void> | null;
  /** The semantic lane's model for a caller's own short texts, not docs of the index, on its
   *  workers ONLY while they already run: neither call ever starts one (a model copy is about
   *  2 GB). `running()` says which lane runs now; `query` answers a vector within `deadlineMs`
   *  (null past it, or with no query worker running), `passages` rejects with no passage worker
   *  running. Same model, same vector space as the index's own vectors. */
  embedShortTexts: {
    running(): { query: boolean; passage: boolean };
    query(text: string, deadlineMs: number): Promise<Int8Array | null>;
    passages(texts: string[]): Promise<Int8Array[]>;
  };
  /** This index's model for another machine's index of the same model (embed-elsewhere.ts, its
   *  other side). Unlike embedShortTexts it starts a worker; whether to is the caller's call. */
  embedForOthers: {
    /** Null: no model here (none configured, its library missing, closed). */
    space(): EmbedSpace | null;
    /** The model was given back for memory pressure: nothing here embeds. */
    suspended(): boolean;
    query(text: string, deadlineMs: number): Promise<Int8Array | null>;
    passage(text: string): Promise<Int8Array>;
    /** When a query last wanted the model here (epoch ms, 0: never), its own users' and others'. */
    lastQueryAt(): number;
  };
  /** What another machine can embed for this index now (both false without one). */
  elsewhere(): { query: boolean; passages: boolean };
  /** What was embedded since the open, by who did it; null without an embedder. */
  embedCounts(): EmbedCounts | null;
  /** Up to `limit` stored passages with their vectors, newest docs first, of docs `allow` takes: to
   *  compare another machine's vectors with (a few row reads, the loop's turn between them). */
  storedPassages(limit: number, allow: (doc: { kind: string; ref: string }) => boolean): Promise<StoredPassage[]>;
  /** Index-to-index copy (replica.ts): the source's states and exports, the
   *  copy's import and stamps. Writes go through the same change listener. */
  readonly replica: {
    states(afterId: number, limit: number): ReplicaStateRow[];
    statesOf(ids: number[]): ReplicaStateRow[];
    exportDocs(keys: Array<{ kind: string; ref: string }>): ReplicaDoc[];
    /** exportDocs, read on the export worker (exportOffLoop): the same docs. Never reads on the loop:
     *  rejects with CopyExportUnreadError when the worker cannot read them, and with ReaderClosedError
     *  once the handle closed. */
    exportDocsOffLoop(keys: Array<{ kind: string; ref: string }>): Promise<ReplicaDoc[]>;
    importDocs(docs: Array<ReplicaDoc & { tag: string }>): ReplicaImportResult;
    /** The copy's stamps, read off the loop (stampsOffLoop). Rejects with ReaderClosedError once the handle closed. */
    tags(afterId: number, limit: number): Promise<ReplicaTagRow[]>;
    tagsOf(ids: number[]): Promise<ReplicaTagRow[]>;
  };
  /** Escape hatch for the embedding worker and tests; not part of the
   *  stable surface. */
  readonly db: SearchDb;
  /** True when a version gate wiped the index at open — re-feed all docs. */
  readonly needsRebuild: boolean;
  /** True when doc_vec was emptied at open (embed-model swap or passage-policy
   *  bump) while doc rows survived: the caller should force a full backfill pass
   *  immediately instead of waiting for the periodic self-heal. */
  readonly vectorsWiped: boolean;
}

const noopLog: LogFn = () => {};

/** A tiny passage any healthy worker embeds: the control in the backfill's
 *  blame rule (see backfillVectors). */
export const EMBED_HEALTH_PROBE_TEXT = 'search index health check';

/** Passages of one doc handed to the embedder at once. This machine's worker takes the first alone;
 *  another machine takes as many as it likes (a request each would cost a round trip per passage). */
export const PASSAGES_PER_ASK = 8;

/** A stamp read (stampsOffLoop) not answered by then is read on the loop instead. */
const STAMP_READ_DEADLINE_MS = 10_000;
/** Stamps of the incremental read one call reads on the loop (stampsOfHere): about 18 ms cold. */
export const STAMPS_HERE_SLICE = 25;
/**
 * A copy's export read (exportOffLoop) not answered by then (from the call) rejects, and the worker
 * reading it is ended. A cold doc read on the loop took up to 572 ms on the Mac after a wake (its
 * stall lines of 2026-12-16), so a batch of search-replica.ts EXPORT_BATCH (16) docs is estimated
 * at up to 16 x 572 ms, about 9 s: an estimate, the export worker was not timed on the Mac.
 * Measured on clouddev: 16 cold docs in 0.4 to 0.6 s on the export worker (2026-12-16).
 */
const EXPORT_READ_DEADLINE_MS = 30_000;
/** The export worker gives back its page cache after this long without an export (a round is every 2 minutes). */
const EXPORT_WORKER_IDLE_MS = 60_000;

/**
 * A copy's export the search index could not read on its export worker (late, failed, or no worker
 * could start): this machine's fault, not the follower's. Nothing was read on the loop instead.
 */
export class CopyExportUnreadError extends Error {
  /** How a caller that imports no value of this module tells it from a follower's failure (search-replica.ts). */
  readonly localFault = true;
  constructor(message: string, readonly reason: SearchWorkerError['reason']) {
    super(message);
    this.name = 'CopyExportUnreadError';
  }
}

/** Host entries are namespaced so they can never shadow a version gate. */
const hostMetaKey = (key: string): string => `host:${key}`;

/**
 * The query worker's last timed cold loads (embedder.ts coldLoadEstimate), kept in the index's
 * meta table so the first search after a restart counts on this machine's loads, not the default.
 * Stored as {"host": <hostname>, "loads": [ms, ...]}, oldest first: the index file can go to
 * another machine (a replica's copy), whose loads are not these.
 */
export const COLD_LOADS_META_KEY = 'hybrid-search.cold-loads.v1';

/** The loads in a stored cold-load record written on `host`; none for another host's, or a bad one. */
export function storedColdLoads(raw: string | null, host: string): number[] {
  if (raw === null) return [];
  try {
    const rec = JSON.parse(raw) as { host?: unknown; loads?: unknown };
    if (rec.host !== host || !Array.isArray(rec.loads)) return [];
    // A load longer than ten minutes is no load this embedder timed.
    return rec.loads.filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= 600_000);
  } catch {
    return [];
  }
}

/** At most one line a minute for the writes refused at BEGIN (createSearchIndex's onBeginBusy). */
const BEGIN_BUSY_LOG_EVERY_MS = 60_000;
/** A write refused at BEGIN for the lock (SearchIndex.whenUnlocked) goes again after this long,
 *  and after WRITE_RETRY_SLOW_MS once it has waited WRITE_RETRY_SLOW_AFTER_MS: between turns of the
 *  event loop, never waiting on it, and with no count that gives up. A lock held for minutes (a
 *  backup, a stuck process) costs a timer a second; giving up would throw away the work the write
 *  carries (a big doc's vectors are minutes of inference). Only the index's close ends the wait. */
const WRITE_RETRY_MS = 100;
const WRITE_RETRY_SLOW_MS = 1_000;
const WRITE_RETRY_SLOW_AFTER_MS = 5_000;

export function createSearchIndex(options: SearchIndexOptions): SearchIndex {
  const log = options.logger ?? noopLog;
  const loan = !options.embedder && options.borrowEmbedder ? embedderLoanOf(options.borrowEmbedder) : undefined;
  /** The model this index's vectors are in (its own embedder's, or the lender's). */
  const model = options.embedder ?? loan;
  /** Write transactions refused at BEGIN for another connection's lock (db.ts SEARCH_BEGIN_WAIT_MS). */
  let beginBusy = 0;
  let beginBusyLogged = 0;
  let beginBusyLoggedAt = 0;
  const { db, needsRebuild, needsReindex, vectorsWiped } = openSearchDb({
    dbPath: options.dbPath,
    onBeginBusy: () => {
      beginBusy++;
      // One line a minute at most, with the count since the last: each is put off, not lost.
      const now = Date.now();
      if (now - beginBusyLoggedAt < BEGIN_BUSY_LOG_EVERY_MS) return;
      log('info', 'hybrid-search: a write found the index locked by another connection and was put off (its caller takes it again)', {
        dbPath: options.dbPath, refused: beginBusy - beginBusyLogged, total: beginBusy,
      });
      beginBusyLogged = beginBusy;
      beginBusyLoggedAt = now;
    },
    tokenizerVersion: TOKENIZER_VERSION,
    embedModel: model?.modelId,
    lateIndexReport: (built, error) => {
      if (error) log('warn', 'hybrid-search: an index built after the open stopped; the next open tries again', { dbPath: options.dbPath, built, error });
      else log('info', 'hybrid-search: indexes built after the open', { dbPath: options.dbPath, built });
    },
  });
  if (vectorsWiped) {
    log('warn', 'hybrid-search: doc_vec wiped at open — vectors re-embed in the background', {
      dbPath: options.dbPath,
      passagePolicyVersion: PASSAGE_POLICY_VERSION,
    });
  }
  if (needsRebuild) {
    log('warn', 'hybrid-search: version gate wiped the index — re-feed all docs', {
      dbPath: options.dbPath,
      tokenizerVersion: TOKENIZER_VERSION,
    });
  }
  const kindWeights: Record<string, number> = {};
  const noteOnlyCoverage: Record<string, number> = {};
  const kindPolicies = new Map<string, PassagePolicy>();
  for (const [kind, config] of Object.entries(options.kinds ?? {})) {
    if (typeof config.weight === 'number') kindWeights[kind] = config.weight;
    if (typeof config.noteOnlyCoverage === 'number') noteOnlyCoverage[kind] = config.noteOnlyCoverage;
    kindPolicies.set(kind, { ...DEFAULT_PASSAGE_POLICY, ...config.passages });
  }
  const passagesOf = (doc: { kind: string; title: string; summary: string; note: string }): string[] =>
    passagesForDoc(doc, kindPolicies.get(doc.kind)).passages;

  // With an embedder, a content change keeps the vectors of the passages whose
  // text it did not change (vector-reuse.ts), from the same passage function
  // the backfill embeds with.
  const writer: Writer = createWriter(db, {
    ...(model ? { passagesOf, keylessPassagesOf: (doc) => passagesFromStart(doc, kindPolicies.get(doc.kind)).passages } : {}),
    // A structured doc past the passage cap shows a different stride of its chunks after a change,
    // so a chunk it stops showing may come back: it keeps those vectors (vector-reuse.ts SpareStore).
    sparesKept: (kind, passages) => {
      const policy = kindPolicies.get(kind) ?? DEFAULT_PASSAGE_POLICY;
      return policy.overflow === 'spread' && passages >= policy.maxPassages;
    },
    // A chronological body (a session's tail) only grows at its end and loses its start: a passage
    // its window lost never comes back, so its vector is not spared (writer.ts).
    lostComesBack: (kind) => (kindPolicies.get(kind) ?? DEFAULT_PASSAGE_POLICY).overflow !== 'tail',
    ...(options.onDocChange ? { onChange: options.onDocChange } : {}),
  });
  const replicaWriter = createReplicaWriter(db, options.onDocChange);
  if (needsReindex) {
    // Tokenizer/FTS layout bump: doc rows survived, re-tokenize them locally.
    // Synchronous by design — an open index must be queryable-consistent.
    // (~0.5ms/doc; on a huge corpus open the index off the hot path.)
    // The stamps go in its last batch. Failed (the lock, past the batches' own wait), the open
    // leaves no connection behind and throws; the next open re-tokenizes.
    let reindexed: number;
    try {
      ({ reindexed } = writer.reindexFtsFromDocs(() => stampFtsVersions(db, TOKENIZER_VERSION)));
    } catch (err) {
      try { db.close(); } catch { /* already unusable */ }
      throw err;
    }
    log('info', 'hybrid-search: re-tokenized FTS from stored docs', { reindexed });
  }

  /** Reads of this file's vectors with no embed worker (vector-reads.ts); its thread starts with the first one. */
  const vectorReads = model && options.dbPath !== ':memory:' ? createVectorReads(db) : undefined;
  const embedder: Embedder | null = options.embedder
    ? createEmbedder({
      ...options.embedder,
      // The recall lane's worker opens its own readonly connection — only
      // possible for a real file (a :memory: db is invisible across threads).
      dbPath: options.dbPath !== ':memory:' ? options.dbPath : undefined,
    }, log, {
      vectorReads,
      queryIdleMs: options.embedder.queryIdleMs,
      coldLoads: storedColdLoads(getMeta(db, hostMetaKey(COLD_LOADS_META_KEY)) ?? null, hostname()),
      // Best effort, from the loop: another connection writing the file (the passage worker's
      // vector pass) skips it rather than holding the loop; the loads stay in memory, and the next
      // timed load writes them all.
      onColdLoad: (loads) => {
        if (closed) return;
        try {
          writeWithoutWaiting(db, () => setMeta(db, hostMetaKey(COLD_LOADS_META_KEY), JSON.stringify({ host: hostname(), loads })));
        } catch { /* busy, or closed: kept next time */ }
      },
    })
    : loan ? borrowedEmbedder(loan, options.dbPath !== ':memory:' ? options.dbPath : undefined, (max) => (
      // The borrower's recall candidates: its docs with vectors, newest first (two index reads, no vector).
      db.prepare('SELECT id FROM doc WHERE id IN (SELECT doc_id FROM doc_vec WHERE seq = 0) ORDER BY updated_at DESC LIMIT ?')
        .all(max) as Array<{ id: number }>).map((r) => r.id), vectorReads) : null;
  let closed = false;
  const whenUnlocked = async <T>(write: () => T): Promise<T> => {
    const since = Date.now();
    for (;;) {
      try {
        return write();
      } catch (err) {
        if (!isSqliteBusy(err) || closed) throw err;
      }
      const waitMs = Date.now() - since < WRITE_RETRY_SLOW_AFTER_MS ? WRITE_RETRY_MS : WRITE_RETRY_SLOW_MS;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  };
  /**
   * Host meta writes refused for another connection's lock (writeHostMeta): the latest value of
   * each meta key (null: delete it), written in one transaction once the lock frees. In memory
   * only: a process that stops while one is held loses it. That happens only when a stop meets
   * the lock, in practice a late index build (about 10 s once per index file), and the two keys
   * written outside a transaction then cost work, never a doc: without the vector pass's floor
   * (wiring.ts saveVectorPassSnapshot) the next start walks every doc for missing vectors once;
   * without his words' catch-up record (wiring.ts PERSON_WORDS_SEEN_META_KEY) it requeues the tasks
   * whose words changed since the record before. A file kept beside the index for them was
   * dropped: it sat in the data home, where git sync commits it, and a stale one wrote an older
   * value over a newer one (review of 2026-12-16).
   */
  const heldMeta = new Map<string, string | null>();
  let heldFlushing = false;
  const writeMetaRow = (key: string, value: string | null): void => {
    if (value === null) deleteMeta(db, key);
    else setMeta(db, key, value);
  };
  const flushHeldMeta = (): void => {
    if (heldMeta.size === 0) return;
    const writes = [...heldMeta];
    db.transaction(() => { for (const [key, value] of writes) writeMetaRow(key, value); })();
    for (const [key, value] of writes) if (heldMeta.get(key) === value) heldMeta.delete(key);
  };
  /** One flush at a time, until nothing is held: a write held while it ran (between its last write
   *  and its end) is taken by the same flush, never left waiting for the next hold. */
  const flushHeldMetaWhenUnlocked = async (): Promise<void> => {
    if (heldFlushing) return;
    heldFlushing = true;
    try {
      while (heldMeta.size > 0 && !closed) await whenUnlocked(flushHeldMeta);
    } catch (err) {
      // Closed, or a failure of the write itself: what is held stays held until the next hold.
      if (!closed) log('warn', 'hybrid-search: host meta writes held for the lock failed', { dbPath: options.dbPath, error: err instanceof Error ? err.message : String(err) });
    } finally {
      heldFlushing = false;
    }
  };
  const holdMeta = (key: string, value: string | null): void => {
    heldMeta.set(key, value);
    void flushHeldMetaWhenUnlocked();
  };
  /** stopEmbedder() was called (the host is shutting down): the workers are
   *  gone for good, which is no doc's fault. */
  let embedderStopped = false;
  /** Docs whose zero marker (quarantine, or no text) THIS process wrote or
   *  re-checked. Any other zero marker is retried once, so a quarantine lasts
   *  until the next process: what blamed the doc (a model file, a machine
   *  short of memory) is usually gone after a restart, and a doc that really
   *  breaks the worker costs two attempts per restart, not one per pass. */
  const zeroSettled = new Set<number>();
  async function workerAnswers(): Promise<boolean> {
    try {
      await embedder!.embedPassages([EMBED_HEALTH_PROBE_TEXT]);
      return true;
    } catch {
      return false;
    }
  }
  /**
   * The first of `texts` (one doc's passages; more when another machine takes them), with the blame
   * decision a failure needs. The doc is the cause
   * only when the SAME passage fails twice in a row and the worker answers a
   * probe after each failure: a worker that is down, crashing on everything
   * or unable to load the model fails the probe, and a run that was stopped or
   * could not start is never a doc's fault. A crash that does not repeat (an
   * unrelated kill) costs one probe and one retry, and the doc is embedded.
   */
  async function embedJudged(
    texts: string[],
    from: PassageSource,
  ): Promise<{ vecs: Int8Array[] } | { fault: 'doc' | 'worker' | 'busy' | 'kept'; error: string }> {
    let error = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return { vecs: await embedder!.embedPassages(texts, from) };
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        const kind = embedFailureKind(err);
        if (kind === 'busy' || kind === 'kept') return { fault: kind, error };
        if (kind !== 'crashed' && kind !== 'replied') return { fault: 'worker', error };
        if (!(await workerAnswers())) return { fault: 'worker', error };
      }
    }
    return { fault: 'doc', error };
  }
  /** Last time searchSemantic reached for the worker. The backfill yields the
   *  (single) worker whenever a query ran in the last quiet window — the human
   *  is searching NOW, passages can wait. */
  let lastQueryAt = 0;
  const BACKFILL_QUERY_QUIET_MS = 2_500;

  function keywordOptions(searchOptions: SearchOptions, limit?: number) {
    return {
      kinds: searchOptions.kinds,
      refPrefixes: searchOptions.refPrefixes,
      limit,
      dfThreshold: options.dfThreshold ?? DEFAULT_DF_THRESHOLD,
      kindWeights,
      noteOnlyCoverage,
      now: searchOptions.now,
    };
  }
  /** Every read on this thread (the synchronous `search`). */
  function runKeyword(query: string, searchOptions: SearchOptions, limit?: number): KeywordHit[] {
    return keywordHits(db, query, keywordOptions(searchOptions, limit));
  }
  /**
   * The workers every read of a search runs on (search-reader.ts): the keyword search whole (its
   * lanes, df gate, word forms, cards and coverage probes, in one read), the recall docs' cards and
   * the hits' texts. One, and a second while a read waits behind a busy one. Never the loop: a late
   * or failed worker rejects, and the caller answers without the index. Ended in close().
   */
  const searchReader = createSearchReader(db, options.searchWorkerIdleMs !== undefined ? { idleMs: options.searchWorkerIdleMs } : {});
  const warmTimer = options.warmSearchWorkerAfterMs !== undefined
    ? setTimeout(() => { if (!closed) void searchReader.warm(); }, options.warmSearchWorkerAfterMs)
    : null;
  warmTimer?.unref?.();
  /** The keyword hits of `query`, read on the search worker; with `scope`, the scope's doc ids too. */
  function keywordOffLoop(query: string, searchOptions: SearchOptions, limit: number, scope: boolean) {
    return searchReader.read({ op: 'keyword', typed: query, options: keywordOptions(searchOptions, limit), scope }, { signal: searchOptions.signal });
  }
  // A search the worker could not answer: one line per reason at most every SEARCH_WORKER_LOG_GAP_MS,
  // with how many it stands for, so a day's log counts them.
  const workerMissLog = new Map<string, { at: number; suppressed: number }>();
  function logWorkerMiss(err: SearchWorkerError, what: string, query: string, searchOptions: SearchOptions): void {
    const key = `${what}:${err.reason}`;
    const seen = workerMissLog.get(key) ?? { at: -Infinity, suppressed: 0 };
    const at = Date.now();
    if (at - seen.at < SEARCH_WORKER_LOG_GAP_MS) { seen.suppressed++; workerMissLog.set(key, seen); return; }
    log('warn', `hybrid-search: the search worker did not answer ${what}; answered without it`, {
      reason: err.reason,
      ms: Math.round(err.ms),
      error: err.message,
      kinds: searchOptions.kinds?.join(',') ?? 'all',
      query: query.slice(0, LOGGED_QUERY_CHARS),
      suppressed: seen.suppressed,
    });
    workerMissLog.set(key, { at, suppressed: 0 });
  }
  /**
   * The copy's stamps' worker (stampsOffLoop), kept between reads and ended in close(). Started only
   * by a follower's copy, whose stamps it reads: a leader's index never starts it.
   */
  const stampReader = keptReader(db);

  /** The stamp reads' fallback (sqlite-read-worker.ts readFallback). */
  const stampFallback = readFallback();
  /**
   * The worker a copy's exports read on: a search reader of its own with one worker, started by the
   * first export (a leader with followers), never shared with a search. On the search worker an
   * export took its warm worker for the batch, and the search that came meanwhile went to a second
   * one starting cold: on clouddev the first cold search after an eviction was 0.2 to 1.2 s slower
   * (2026-12-16). Searches now share only the disk with an export. On clouddev, 8 pairs of rounds
   * with and without an export showed no slowdown of a search, but each export overlapped only the
   * first search, for about 0.4 s, and 8 pairs cannot show a difference under about half a second;
   * on the Mac, where a cold batch is estimated at up to 9 s, it was not measured.
   * Once started, the worker stays until the handle closes: after EXPORT_WORKER_IDLE_MS it gives
   * back its page cache (the review of 2026-12-16 measured on clouddev: about 5 MB and one thread
   * stay, up to about 30 MB for the minute after a round), and a round every 2 minutes would start it again anyway.
   */
  const exportReader = createSearchReader(db, { maxWorkers: 1, idleMs: EXPORT_WORKER_IDLE_MS, name: 'export worker' });
  /**
   * The docs a copy asked for, read on exportReader (one request: one snapshot), never on the loop,
   * where one cold doc held it 49 ms at the median and up to 245 ms (the Mac's stall lines,
   * 2026-12-11 to 14; 216 to 572 ms after the 12-16 wake). A worker that is late, fails or cannot
   * start rejects with CopyExportUnreadError, and with it the copy round: nobody waits on a round,
   * the next one, 2 minutes on, asks again (search-replica.ts, round-outage.ts noteLocalFault). A late
   * read's worker is terminated, which lands between two statements: a long native statement holds
   * its read mark (and the WAL's checkpoint) until it returns; the export's statements are one doc's
   * rows each, so at most one cold statement later.
   */
  async function exportOffLoop(keys: Array<{ kind: string; ref: string }>): Promise<ReplicaDoc[]> {
    if (keys.length === 0) return [];
    try {
      return replicaDocsFromWorker(await exportReader.read({ op: 'export', keys: keys.map(({ kind, ref }) => ({ kind, ref })) }, { deadlineMs: EXPORT_READ_DEADLINE_MS }));
    } catch (err) {
      if (!(err instanceof SearchWorkerError)) throw err;
      throw new CopyExportUnreadError(`a copy's export could not be read on the export worker (${err.message}): nothing is read on the loop, the next round asks again`, err.reason);
    }
  }
  /**
   * A copy's stamps (replica.ts), read on the kept reader (stampReader; a search reads on the search
   * worker, never here): a host server reads them all after each start, when the copy's pages are out of the OS
   * cache, and on the loop that pass held a host's loop seconds in every 5 s (2026-12-13). Each read
   * is its own snapshot of committed rows, as a read here is. A worker that fails or is late (or
   * refuses during its backoff): read here, the same rows; the caller yields between its reads.
   */
  function stampsOffLoop(q: { sql: string; args: unknown[] }, here: () => ReplicaTagRow[] | Promise<ReplicaTagRow[]>): Promise<ReplicaTagRow[]> {
    return stampFallback.run(
      async () => ((await stampReader.read([q], { deadlineMs: STAMP_READ_DEADLINE_MS }))[0] ?? []) as unknown as ReplicaTagRow[],
      here,
      (error, failures) => log('warn', 'hybrid-search: a copy\'s stamps could not be read on a worker; read on the loop instead', { error, failures }),
    );
  }
  /**
   * The stamps of `ids` read here, STAMPS_HERE_SLICE at a time with the loop free between: the
   * incremental read asks for up to 500 at once, 364 ms in one call on a host's copy with its pages
   * out of the OS cache (about 0.7 ms an id), against the loop budget's 25 ms.
   */
  async function stampsOfHere(ids: number[]): Promise<ReplicaTagRow[]> {
    const out: ReplicaTagRow[] = [];
    for (let i = 0; i < ids.length; i += STAMPS_HERE_SLICE) {
      if (i > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (closed) throw new ReaderClosedError();
      }
      out.push(...replicaTagsOf(db, ids.slice(i, i + STAMPS_HERE_SLICE)));
    }
    return out;
  }

  function toScored(hit: KeywordHit, semantic: string): ScoredHit {
    return {
      kind: hit.kind,
      ref: hit.ref,
      title: hit.title,
      score: hit.score,
      components: hit.components,
      updatedAt: hit.updatedAt,
      semantic,
    };
  }

  /** Cosine blend weight — same additive stack as the keyword components. */
  const W_COSINE = 0.20;
  /** Doc-level KNN neighbours requested from the worker per query. */
  const RECALL_K = 30;
  /** Neighbours requested when the caller restricts kinds. The worker's KNN
   *  scans ALL kinds and the kind filter runs here AFTER the top-K cut, so a
   *  minority kind (notes in a session-heavy corpus) can lose every slot to
   *  neighbours the filter then discards. Overfetch so enough of the wanted
   *  kind survives; the scan itself is full-matrix either way. */
  const RECALL_K_KIND_FILTERED = 150;
  /** Score weight for a recall doc's KNN RANK. A keyword-less doc's only
   *  evidence is that it out-cosined ~12k others — rank is model-agnostic
   *  where raw cosine units are not. Linear decay to 0 at rank K keeps the
   *  tail harmless; the top neighbour (0.6 + cosine blend) beats weak keyword
   *  stacks but never a strong one (≥1.0), and the demotion cap already
   *  shields the keyword top-5. */
  const W_RECALL_RANK = 0.35;
  /** Share of the returned page that keyword-less recall docs may occupy
   *  while keyword-evidenced docs still compete (⌈limit/N⌉ slots). KNN rank
   *  is uncorroborated model opinion; bound its breadth the way the demotion
   *  cap bounds cosine demotion (2026-08-24: on typo/vague queries recall
   *  neighbours took every slot of the page and buried docs with real term
   *  coverage). When the keyword pool runs out the cap lifts — a
   *  cross-lingual query with zero term overlap still fills its page. */
  const RECALL_SLOT_SHARE = 4;
  /** Pool cosine span at which the rescore earns its full weight. Below this
   *  the candidates are semantically indistinguishable and the min-max
   *  stretch would amplify noise (measured: Qwen3 spans run 0.15-0.4 on
   *  mixed pools, well under 0.1 on same-topic near-duplicate pools). */
  const SPAN_REF = 0.15;


  // Slow-query warn throttle (see SLOW_QUERY_LOG_MIN_GAP_MS). Per index handle,
  // which is one per process — the fan-out this collapses is within one request.
  let slowLoggedAt = 0;
  let slowSuppressed = 0;
  let slowSuppressedMaxMs = 0;

  /** takeUpsertVectorCounts: what upserts did to vectors since it was last read, by kind. */
  let upsertCounts: Record<string, UpsertVectorCounts> = {};
  const kindCounts = new Map<string, KindWriteCounts>();
  const countOf = (kind: string): KindWriteCounts => {
    let c = kindCounts.get(kind);
    if (!c) { c = { changed: 0, touched: 0, same: 0, removed: 0 }; kindCounts.set(kind, c); }
    return c;
  };

  const index: SearchIndex = {
    upsert: (doc) => {
      const res = writer.upsert(doc);
      const c = countOf(doc.kind);
      if (res.changed) c.changed++;
      else if (res.touched) c.touched++;
      else c.same++;
      if (res.changed && embedder) {
        const v = (upsertCounts[doc.kind] ??= { docs: 0, passages: 0, reused: 0, unsplit: 0, same: 0, compared: 0 });
        v.docs++;
        if (res.passages === undefined) v.unsplit++;
        else {
          v.passages += res.passages;
          v.reused += res.reusedVectors ?? 0;
          if (res.same !== undefined) { v.same += res.same; v.compared += res.passages; }
        }
      }
      return res;
    },
    takeUpsertVectorCounts: () => {
      const out = upsertCounts;
      upsertCounts = {};
      return out;
    },
    remove: (kind, ref) => {
      const gone = writer.remove(kind, ref);
      if (gone) countOf(kind).removed++;
      return gone;
    },
    writeCounts: () => ({
      kinds: Object.fromEntries([...kindCounts].map(([k, v]) => [k, { ...v }])),
      spellingRows: spellingRowsSaved(db),
    }),
    search: (query, searchOptions = {}) => {
      const hits = runKeyword(query, searchOptions, searchOptions.limit);
      return hits.map((h) => toScored(h, embedder ? 'skipped' : 'disabled'));
    },
    searchSemantic: async (query, searchOptions = {}) => {
      const limit = searchOptions.limit ?? 20;
      const deadline = searchOptions.semanticDeadlineMs ?? 150;
      // Segment stopwatch. Every return below funnels through publish() so a
      // degraded path is measured too — a query that quietly fell back to
      // keyword order is exactly the one worth seeing in the tail.
      const t0 = performance.now();
      const seg = {
        keywordMs: 0,
        embedMs: 0,
        rescoreMs: 0,
        totalMs: 0,
        semantic: 'unknown',
        embedSource: 'none' as QuerySegments['embedSource'],
        embedBy: undefined as string | undefined,
        poolSize: 0,
        recallAdded: 0,
      };
      const publish = <T>(semantic: string, hits: T): T => {
        seg.semantic = semantic;
        seg.totalMs = performance.now() - t0;
        try {
          segmentObserver?.(seg);
        } catch { /* an observer bug must never break a search */ }
        try {
          searchOptions.onSemantic?.(semantic);
        } catch { /* same rule for the caller's hook */ }
        if (seg.totalMs > (seg.semantic === 'timeout' ? SLOW_QUERY_LOG_MS : Math.max(SLOW_QUERY_LOG_MS, deadline))) {
          const at = Date.now();
          if (at - slowLoggedAt < SLOW_QUERY_LOG_MIN_GAP_MS) {
            slowSuppressed++;
            slowSuppressedMaxMs = Math.max(slowSuppressedMaxMs, seg.totalMs);
          } else {
            log('warn', 'hybrid-search: slow query', {
              ...seg,
              keywordMs: Math.round(seg.keywordMs),
              embedMs: Math.round(seg.embedMs),
              rescoreMs: Math.round(seg.rescoreMs),
              totalMs: Math.round(seg.totalMs),
              deadlineMs: deadline,
              kinds: searchOptions.kinds?.join(',') ?? 'all',
              limit,
              query: query.slice(0, LOGGED_QUERY_CHARS),
              // How many equally-slow lanes this line stands for since the last
              // one got through, and the worst of them.
              suppressed: slowSuppressed,
              suppressedMaxMs: Math.round(slowSuppressedMaxMs),
            });
            slowLoggedAt = at;
            slowSuppressed = 0;
            slowSuppressedMaxMs = 0;
          }
        }
        return hits;
      };
      /** The keyword answer; a worker that could not answer rejects the search (logged). */
      const keyword = async (poolLimit: number, scope: boolean) => {
        try {
          return await keywordOffLoop(query, searchOptions, poolLimit, scope);
        } catch (err) {
          if (err instanceof SearchWorkerError) logWorkerMiss(err, 'the keyword search', query, searchOptions);
          throw err;
        }
      };
      if (!embedder || deadline <= 0) {
        const hits = (await keyword(limit, false)).hits
          .map((h) => toScored(h, embedder ? 'skipped' : 'disabled'));
        seg.keywordMs = performance.now() - t0;
        seg.poolSize = hits.length;
        return publish(embedder ? 'skipped' : 'disabled', hits);
      }
      // Overfetch: the rescore can only reorder what the keyword lanes hand
      // it, so give it headroom beyond the page the caller asked for. Floor
      // of 60: a doc reachable ONLY through the gated-pair phrase lane ranks
      // in the 40s of the keyword pool (coverage ~0.5, no rare-term bm25) —
      // a 30-deep pool never let the rescore see it. Never below the caller's
      // limit, so a large page is at worst unrescored, never truncated.
      const answer = await keyword(Math.max(limit, Math.min(100, Math.max(60, limit * 3))), !!searchOptions.refPrefixes);
      const pool = answer.hits;
      seg.keywordMs = performance.now() - t0;
      seg.poolSize = pool.length;
      // Dropped while the keyword search ran: no embedding for an answer nobody reads.
      if (searchOptions.signal?.aborted) throw searchOptions.signal.reason;
      /** Why no rescore: a suspended embedder (memory pressure) skipped it on purpose, unless another
       *  machine embeds for this one (then it was late, and the same search again finds its vector). */
      const missed = (): string => (embedder.isSuspended() && !embedder.elsewhere().query ? 'skipped' : 'timeout');
      /** Keyword order, labelled why the rescore did not run. */
      const keywordOrder = (why: string) => pool.slice(0, Math.min(limit, seg.poolSize)).map((h) => toScored(h, why));
      // Closed while the probes were read: nothing below may touch the handle.
      if (closed) return publish('skipped', keywordOrder('skipped'));
      const recallK = searchOptions.kinds?.length || searchOptions.refPrefixes ? RECALL_K_KIND_FILTERED : RECALL_K;
      // A scope (refPrefixes) small enough is recalled over its own docs (scoped-recall.ts), never
      // the index's nearest docs filtered after: the query embeds alone, without the index-wide recall.
      const scopeIds = answer.scopeIds;
      const scoped = scopeIds && scopeIds.length <= SCOPED_RECALL_MAX_DOCS ? scopeIds : null;
      lastQueryAt = Date.now();
      const tEmbed = performance.now();
      const reply = await embedder.embedQuery(query, deadline, scoped ? undefined : recallK);
      seg.embedMs = performance.now() - tEmbed;
      seg.embedSource = reply?.source ?? 'none';
      if (reply?.by) seg.embedBy = reply.by;
      lastQueryAt = Date.now();
      if (!reply || closed) {
        const why = missed();
        return publish(why, keywordOrder(why));
      }
      if (reply.recallPartial) {
        try { searchOptions.onRecallPartial?.(); } catch { /* the caller's hook never breaks a search */ }
      }
      const tRescore = performance.now();
      const queryVec = reply.vec;
      let recall = reply.recall;
      /** The scope's cosines (scoped-recall.ts): they answer the pool's rescore too. */
      let scopedCos: Map<number, number> | null = null;
      if (scoped) {
        const read = await scopedRecall(embedder, db, queryVec, scoped, recallK);
        lastQueryAt = Date.now();
        if (!read || closed) {
          seg.rescoreMs = performance.now() - tRescore;
          const why = missed();
          return publish(why, keywordOrder(why));
        }
        recall = read.hits;
        scopedCos = read.cos;
      }
      // Semantic recall union: docs the keyword lanes could not reach (zero
      // term overlap — cross-lingual queries, full paraphrases). They join the
      // pool as keyword-less candidates (recency only) and earn their place
      // through the cosine blend below; appended AFTER the keyword pool, the
      // demotion cap never forces them anywhere. This is deliberately NOT the
      // banned full-KNN: only level-0 doc vectors, scanned in the worker.
      const recallDocIds = new Set<number>();
      if (recall.length > 0) {
        const inPool = new Set(pool.map((h) => h.docId));
        const recallRank = new Map<number, number>();
        recall.forEach((r, i) => {
          if (!inPool.has(r.docId)) recallRank.set(r.docId, i);
        });
        if (recallRank.size > 0) {
          const addIds = [...recallRank.keys()];
          let rows: DocCard[] = [];
          try {
            rows = await searchReader.read({ op: 'cards', ids: addIds }, { signal: searchOptions.signal });
          } catch (err) {
            // The pool is rescored without the recall docs: they need their cards to be shown.
            if (!(err instanceof SearchWorkerError)) throw err;
            logWorkerMiss(err, 'the recall docs\' cards', query, searchOptions);
          }
          if (closed) return publish('skipped', keywordOrder('skipped'));
          const allowedKinds = searchOptions.kinds?.length ? new Set(searchOptions.kinds) : null;
          const now = searchOptions.now ?? Date.now();
          const prefixes = searchOptions.refPrefixes;
          for (const row of rows) {
            if (allowedKinds && !allowedKinds.has(row.kind)) continue;
            if (prefixes && !prefixes.some((p) => row.ref.startsWith(p))) continue;
            const recency = Math.exp(
              -Math.max(0, now - row.updated_at) / (RECENCY_HALF_LIFE_DAYS * 86_400_000),
            );
            const rankStrength = 1 - (recallRank.get(row.id) ?? recallK) / recallK;
            recallDocIds.add(row.id);
            pool.push({
              docId: row.id,
              kind: row.kind,
              ref: row.ref,
              title: row.title,
              updatedAt: row.updated_at,
              score: (kindWeights[row.kind] ?? 1)
                * (W_RECALL_RANK * rankStrength + W_RECENCY * recency),
              components: {
                // A recall-lane doc was found by VECTOR similarity alone: no
                // keyword lane retrieved it, so every keyword component is
                // genuinely zero rather than unmeasured.
                bm25Strict: 0, bm25Relaxed: 0, coverage: 0, bodyCoverage: 0,
                exactIdent: 0, selfIdent: 0, recency,
              },
            });
          }
        }
      }
      seg.recallAdded = recallDocIds.size;
      /** What a rescored answer says of itself: a recall not read in time leaves out docs that share no
       *  word with the query, so the caller must not keep this answer as the whole one. */
      const whole = reply.recallMissing && !scoped ? 'timeout' : 'ok';
      if (pool.length === 0) {
        seg.rescoreMs = performance.now() - tRescore;
        return publish(whole, [] as ScoredHit[]);
      }
      // Max cosine over a doc's chunk vectors: the best-matching passage
      // speaks for the doc. The query worker reads them when it can open the
      // index (a file); that read is cold I/O the host loop must never pay, so
      // a worker that cannot answer leaves keyword order, never a read here.
      // Only an index no other process can see (:memory:) reads in-thread.
      const poolIds = pool.map((h) => h.docId);
      let bestCos: Map<number, number>;
      if (scopedCos) {
        // Every pool doc is in the scope, so the scope's read already holds its cosine.
        bestCos = new Map();
        for (const id of poolIds) {
          const cos = scopedCos.get(id);
          if (cos !== undefined) bestCos.set(id, cos);
        }
      } else if (embedder.rescore) {
        const best = await embedder.rescore(queryVec, poolIds, RESCORE_BUDGET_MS);
        lastQueryAt = Date.now();
        if (!best || closed) {
          seg.rescoreMs = performance.now() - tRescore;
          const why = missed();
          return publish(why, keywordOrder(why));
        }
        bestCos = best;
      } else {
        bestCos = readMaxCosines(db, queryVec, poolIds);
      }
      if (bestCos.size === 0) {
        // No candidate has vectors yet (fresh index mid-backfill): keyword
        // order, honestly labelled — 'ok' here would make a cold rollout
        // indistinguishable from a working rescore.
        seg.rescoreMs = performance.now() - tRescore;
        return publish('cold', pool.slice(0, limit).map((h) => toScored(h, 'cold')));
      }
      // e5-family cosines live in a compressed band (~0.7-0.95), so the raw
      // value barely discriminates. Normalize within the candidate set, like
      // the bm25 components — relative order among THESE candidates is the
      // only thing a rescore needs.
      let min = Infinity;
      let max = -Infinity;
      for (const cos of bestCos.values()) {
        if (cos < min) min = cos;
        if (cos > max) max = cos;
      }
      const span = max - min;
      // Min-max normalization amplifies WHATEVER span the pool has to the
      // full blend weight — on a pool of near-duplicates (an exact-identifier
      // query where every candidate is about the same component) that
      // stretches semantic noise into ±W_COSINE and overrides recency, the
      // only signal that actually ranks such a pool. Scale the blend by how
      // much cosine information the pool really contains.
      const confidence = Math.min(1, span / SPAN_REF);
      const scored = pool.map((h, kwRank) => {
        const cos = bestCos.get(h.docId);
        // A missing vector means UNKNOWN similarity, not zero: a doc whose
        // vectors were just dropped by an upsert (i.e. the freshest doc in
        // the pool) must not be scored as maximally irrelevant. Neutral 0.5,
        // also used when every cosine ties (span 0 carries no information).
        const cosNorm = cos === undefined || span <= 0 ? 0.5 : (cos - min) / span;
        const out = toScored(h, 'ok');
        out.components = { ...h.components, cosine: cos };
        out.score = h.score + (kindWeights[h.kind] ?? 1) * W_COSINE * confidence * cosNorm;
        // A recall entry has NO keyword rank — its pool position is just the
        // append/SELECT order. Infinity keeps the demotion cap from ever
        // "protecting" one into the page ahead of scored keyword evidence.
        return {
          out,
          kwRank: recallDocIds.has(h.docId) ? Number.POSITIVE_INFINITY : kwRank,
          docId: h.docId,
        };
      });
      scored.sort((a, b) => b.out.score - a.out.score);
      // Demotion cap: the rescore is a tiebreaker, not a veto. It may promote
      // a doc any distance, but may not sink one more than limit/2 places
      // below its keyword rank (2026-08-24: a keyword-rank-5 doc fell out of
      // top-10 to a cosine opinion; the golden set says the keyword evidence
      // should have kept it visible). Earliest overdue keyword rank wins a slot.
      const cap = Math.max(3, Math.floor(limit / 2));
      const recallCap = Math.max(2, Math.ceil(limit / RECALL_SLOT_SHARE));
      let recallUsed = 0;
      const final: ScoredHit[] = [];
      const pending = [...scored];
      while (final.length < Math.min(limit, pending.length + final.length)) {
        let pick = -1;
        let bestDeadline = Infinity;
        for (let j = 0; j < pending.length; j++) {
          const deadline = pending[j].kwRank + cap;
          if (deadline <= final.length && deadline < bestDeadline) {
            pick = j;
            bestDeadline = deadline;
          }
        }
        if (pick === -1) {
          // No overdue keyword doc: highest score wins the slot — unless it
          // is a recall doc past the slot cap and a keyword doc still waits.
          pick = 0;
          if (recallUsed >= recallCap && recallDocIds.has(pending[0].docId)) {
            const kw = pending.findIndex((p) => !recallDocIds.has(p.docId));
            if (kw !== -1) pick = kw;
          }
        }
        if (recallDocIds.has(pending[pick].docId)) recallUsed++;
        final.push(pending.splice(pick, 1)[0].out);
      }
      seg.rescoreMs = performance.now() - tRescore;
      return publish(whole, final);
    },
    backfillVectors: async (backfillOptions = {}) => {
      if (!embedder || closed) return { embedded: 0, drained: true, cursor: null };
      // Suspended for memory pressure, or stopped for shutdown: hold the walk
      // where it is. Not drained, and no doc is touched, so nothing is
      // quarantined for a missing worker.
      const hold = () => ({ embedded: 0, drained: false, cursor: backfillOptions.cursor ?? null });
      const workerAway = () => embedderStopped
        || ((embedder.isSuspended() || !embedder.available()) && !embedder.elsewhere().passages);
      if (workerAway()) return hold();
      const batchDocs = backfillOptions.batchDocs ?? 16;
      const { docs, cursor, drained, scanned } = writer.listDocsMissingVectors(
        batchDocs, backfillOptions.cursor, backfillOptions.excludeKinds,
        {
          minUpdatedAt: backfillOptions.minUpdatedAt,
          scanLimit: backfillOptions.scanLimit,
          maxNoteChars: backfillOptions.maxNoteChars,
          retryZero: (docId) => !zeroSettled.has(docId),
        },
      );
      // No docs does NOT mean done: a bounded window may hold only already-
      // vectorized docs (or only excluded kinds) while the walk still has range
      // left. Only the writer's `drained` ends a pass.
      if (docs.length === 0) return { embedded: 0, drained, cursor, scanned };
      const startedAt = Date.now();
      const budgetMs = backfillOptions.budgetMs;
      let embedded = 0;
      let passagesRun = 0;
      /** Passages whose vector was a spare of their doc (no inference). */
      let sparesPlaced = 0;
      /** passagesRun by the kind of their doc. */
      const byKind: Record<string, number> = {};
      /** Passages handed to the worker in this call, embedded or not: what
       *  the budget counts, so a batch whose docs all fail still stops. */
      let judged = 0;
      const by: NonNullable<BackfillVectorsResult['passagesBy']> = {};
      /** Docs passed over because no machine that embeds now may read them (BackfillVectorsResult.waiting). */
      let waiting: BackfillVectorsResult['waiting'];
      const passOver = (updatedAt: number) => {
        waiting = { docs: (waiting?.docs ?? 0) + 1, lowestUpdatedAt: Math.min(waiting?.lowestUpdatedAt ?? Infinity, updatedAt) };
      };
      let settling: BackfillVectorsResult['settling'];
      const sourceOf = (doc: { kind: string; ref: string }): PassageSource => ({
        kind: doc.kind, ref: doc.ref,
        ...(backfillOptions.notHere ? { notHere: true } : {}),
        embedded: (who, passages, ms) => {
          const c = (by[who] ??= { passages: 0, ms: 0 });
          c.passages += passages;
          c.ms += ms;
          passagesRun += passages;
          byKind[doc.kind] = (byKind[doc.kind] ?? 0) + passages;
        },
      });
      const shape = () => ({
        scanned, docs: docs.length, passages: passagesRun,
        ...(sparesPlaced ? { spares: sparesPlaced } : {}),
        ...(passagesRun ? { passagesByKind: { ...byKind }, passagesBy: { ...by } } : {}),
        ...(waiting ? { waiting } : {}),
        ...(settling ? { settling } : {}),
      });
      // A yield hands back the INCOMING cursor: the next call re-lists the same
      // window, where the docs finished here are vectored (the probe skips them)
      // and a half-done doc resumes from its stored seqs.
      const yieldNow = (why: 'query' | 'budget' | 'busy') => ({
        embedded, drained: false, cursor: backfillOptions.cursor ?? null, ...shape(), yielded: why,
      });
      /** The worker is not working: stop here, blame no doc. */
      const stall = (error: string) => {
        // Given back in the middle of a batch (or no other machine took it just then): nothing is broken.
        if (workerAway() || embedder.isSuspended()) return { ...hold(), embedded, ...shape() };
        log('warn', 'hybrid-search: embed worker not working, backfill paused (no doc blamed)', { error });
        return {
          embedded, drained: false, cursor: backfillOptions.cursor ?? null, ...shape(), stalled: true as const,
        };
      };
      /** Checked before every inference: a live query wants the worker, or this
       *  call has used its budget (after at least one passage was tried, so it
       *  always moves forward). Measured by the r1 gate: a batch whose docs all
       *  failed ran 2.5 to 2.8 s past a 200 ms budget while the budget counted
       *  only embedded passages. */
      const mustYield = (): 'query' | 'budget' | null => {
        if (Date.now() - lastQueryAt < BACKFILL_QUERY_QUIET_MS) return 'query';
        if (budgetMs !== undefined && judged > 0 && Date.now() - startedAt >= budgetMs) return 'budget';
        return null;
      };
      const zero = () => new Int8Array(model!.dims);
      const quarantine = async (doc: (typeof docs)[number], error: string) => {
        // Zero vector = done, no boost. The next process retries it once, and
        // a content change clears it (upsert drops it with the old vectors).
        // Refused when the doc changed while its passage was judged: the new
        // text is listed again on its own, and nothing was quarantined.
        if (!(await whenUnlocked(() => writer.writeVectors(doc.id, [zero()], doc.hash)))) {
          log('info', 'hybrid-search: a failing passage\'s doc changed while it was judged: not quarantined', {
            kind: doc.kind, ref: doc.ref, error,
          });
          return;
        }
        zeroSettled.add(doc.id);
        log('warn', 'hybrid-search: doc quarantined: its passage failed twice on a working embed worker', {
          kind: doc.kind, ref: doc.ref, error,
        });
      };
      for (const doc of docs) {
        if (closed) return { embedded, drained: true, cursor, scanned };
        if (backfillOptions.stillChanging?.(doc) && !fitsOnePassage(doc)) {
          settling = { ids: [...(settling?.ids ?? []), doc.id], lowestUpdatedAt: Math.min(settling?.lowestUpdatedAt ?? Infinity, doc.updatedAt) };
          continue;
        }
        const { passages } = passagesForDoc(doc, kindPolicies.get(doc.kind));
        if (passages.length === 0) {
          // Mark empty docs done with one zero vector (cosine 0 = no boost);
          // otherwise they reappear in every missing-vectors scan forever.
          if (await whenUnlocked(() => writer.writeVectors(doc.id, [zero()], doc.hash))) zeroSettled.add(doc.id);
          continue;
        }
        // A quarantine from an earlier process: retry it from scratch.
        if (doc.zeroMarker) await whenUnlocked(() => writer.clearZeroMarker(doc.id, doc.hash));
        // Its next change reads these instead of splitting this text again
        // (one-passage docs are cheap to split and would only crowd them out).
        if (passages.length > 1) writer.notePassages(doc.id, doc.kind, doc.hash, passages);
        // Each vector is written with the key of its text, and a passage whose text the doc had a
        // vector for (a spare: vector-reuse.ts) takes it instead of an inference.
        const keys = passages.map(passageKey);
        // Vectors an older build left at its own splitter's positions: to slots, by their text.
        if (passages.length > 1 && await whenUnlocked(() => writer.relayOut(doc.id, doc.hash, keys))) { embedded++; continue; }
        const spare = writer.spareVectors(doc.id);
        const spareOf = (seq: number): Int8Array | undefined => {
          const vec = spare.get(keys[seq]!);
          return vec ? new Int8Array(vec.buffer, vec.byteOffset, vec.byteLength) : undefined;
        };
        // ONE passage per inference call. CPU inference is linear in total
        // tokens (measured: 1×2KB ≈ 540ms, 32×2KB ≈ 22s), so batching buys
        // no throughput: it only builds a 22s head-of-line block in the
        // single worker, behind which every interactive query embed blew its
        // deadline and silently degraded to keyword order. Between calls,
        // yield the worker to live queries.
        if (passages.length === 1) {
          // Single passage: nothing to resume, keep the simple path.
          const kept = spareOf(0);
          if (kept) {
            sparesPlaced++;
            if (await whenUnlocked(() => writer.writeVectors(doc.id, [kept], doc.hash, keys))) embedded++;
            continue;
          }
          const why = mustYield();
          if (why) return yieldNow(why);
          judged++;
          const out = await embedJudged([passages[0]!], sourceOf(doc));
          if (closed) return { embedded, drained: true, cursor, scanned };
          if ('fault' in out) {
            if (out.fault === 'busy') return yieldNow('busy');
            if (out.fault === 'kept') { passOver(doc.updatedAt); continue; }
            if (out.fault === 'worker') return stall(out.error);
            await quarantine(doc, out.error);
            continue;
          }
          // False: an upsert replaced the text meanwhile; its new text is
          // listed again on its own.
          if (await whenUnlocked(() => writer.writeVectors(doc.id, [out.vecs[0]!], doc.hash, keys))) embedded++;
          continue;
        }
        // Multi-passage: persist progress on every yield instead of throwing
        // it away, and write seq 0 LAST so its presence still means "this doc
        // is fully vectored under the current policy", the invariant the
        // missing-vectors probe and the recall lane both rely on. Stored seqs
        // are skipped: an earlier attempt's, or the ones a content change
        // kept because their text did not change (vector-reuse.ts).
        const done = writer.heldPassages(doc.id, keys);
        const computed = new Map<number, Int8Array>();
        let yielded: 'query' | 'budget' | 'busy' | null = null;
        let failure: { fault: 'doc' | 'worker' | 'kept'; error: string } | null = null;
        // Cover seqs first, digest last.
        const todo: number[] = [];
        for (const seq of [...passages.keys()].filter((s) => s !== 0).concat(0)) {
          if (done.has(seq)) continue;
          const kept = spareOf(seq);
          if (kept) {
            sparesPlaced++;
            computed.set(seq, kept);
          } else todo.push(seq);
        }
        const from = sourceOf(doc);
        while (todo.length > 0) {
          yielded = mustYield();
          if (yielded) break;
          judged++;
          const asked = todo.slice(0, PASSAGES_PER_ASK);
          const out = await embedJudged(asked.map((seq) => passages[seq]!), from);
          if ('fault' in out) {
            if (out.fault === 'busy') yielded = 'busy';
            else failure = { fault: out.fault, error: out.error };
            break;
          }
          out.vecs.forEach((vec, i) => computed.set(asked[i]!, vec));
          todo.splice(0, out.vecs.length);
        }
        if (closed) return { embedded, drained: true, cursor, scanned };
        // Keep what this attempt finished, whatever ended it: a deploy stops
        // the worker in the middle of a whale, and those minutes of inference
        // used to be thrown away with the error.
        const { complete } = await whenUnlocked(() => writer.writeVectorsResumable(
          doc.id, computed, passages.length, doc.hash, keys,
        ));
        if (complete) embedded++;
        if (yielded) return yieldNow(yielded);
        if (failure?.fault === 'worker') return stall(failure.error);
        if (failure?.fault === 'kept') { passOver(doc.updatedAt); continue; }
        if (failure) await quarantine(doc, failure.error);
      }
      return { embedded, drained, cursor, ...shape() };
    },
    spellingCorrections: (text) => spellingCorrections(db, text, log),
    getDoc: (kind, ref) => readStoredDoc(db, kind, ref),
    getDocs: async (keys, opts = {}) => {
      if (keys.length === 0) return [];
      try {
        return await searchReader.read({ op: 'docs', keys: keys.map(({ kind, ref }) => ({ kind, ref })) }, opts);
      } catch (err) {
        // The caller answers without the texts (titles for snippets): counted in the log as the rest.
        if (err instanceof SearchWorkerError) logWorkerMiss(err, 'the hits\' texts', '', {});
        throw err;
      }
    },
    rebuildAll: async (docs) => {
      const result = await writer.rebuildAll(docs, whenUnlocked);
      // Each a write outside a transaction, refused at once while another connection holds the lock.
      await whenUnlocked(() => forgetSpellingCorrections(db));
      await whenUnlocked(() => optimizeIndex(db));
      return result;
    },
    stats: () => collectStats(db),
    docCounts: () => countDocs(db),
    // A rebuild that stopped halfway (writer.ts rebuildAll) is no index yet: the next start builds it.
    hasDocs: () => hasAnyDoc(db) && getMeta(db, REBUILD_PENDING_META) === undefined,
    readHostMeta: (key) => {
      const k = hostMetaKey(key);
      return heldMeta.has(k) ? heldMeta.get(k) ?? null : getMeta(db, k) ?? null;
    },
    writeHostMeta: (key, value) => {
      const k = hostMetaKey(key);
      try {
        writeMetaRow(k, value);
      } catch (err) {
        // Inside the caller's transaction the lock is held: a failure there is the caller's.
        if (!isSqliteBusy(err) || db.inTransaction) throw err;
        holdMeta(k, value);
        return;
      }
      // Written: a value held for the key before is older.
      heldMeta.delete(k);
    },
    optimize: () => optimizeIndex(db),
    stopEmbedder: async () => { embedderStopped = true; await embedder?.dispose(); },
    rescoreStats: () => embedder?.rescoreStats?.() ?? null,
    beginBusyRefusals: () => beginBusy,
    whenUnlocked,
    lateIndexBuild: () => (closed || options.dbPath === ':memory:' ? null : lateIndexBuild(options.dbPath)),
    suspendEmbedder: async () => { await embedder?.suspend(); },
    releasePassageWorker: async () => (embedder ? embedder.releasePassageWorker() : false),
    resumeEmbedder: () => { embedder?.resume(); },
    warmQueryWorker: async (deadlineMs = 60_000) => {
      // Suspended: the worker that is warmed is the one of the machine that embeds for this one.
      if (!embedder || closed || ((embedder.isSuspended() || !embedder.available()) && !embedder.elsewhere().query)) return false;
      // A query cache entry older than its freshness window goes back to the
      // worker, so a periodic warm restarts the idle clock every time.
      // Another machine's is reached only by a text no cache holds, here or there.
      const text = embedder.elsewhere().query ? `${EMBED_HEALTH_PROBE_TEXT} ${Date.now()}` : EMBED_HEALTH_PROBE_TEXT;
      const reply = await embedder.embedQuery(text, deadlineMs);
      return reply?.source === 'worker' || reply?.source === 'cache' || reply?.source === 'elsewhere';
    },
    embedForOthers: {
      space: () => (embedder && !closed && !embedderStopped && embedder.available() ? embedder.space : null),
      suspended: () => embedder?.isSuspended() ?? false,
      query: async (text, deadlineMs) => {
        if (!embedder || closed || embedderStopped) return null;
        lastQueryAt = Date.now();
        const reply = await embedder.embedQuery(text, deadlineMs);
        lastQueryAt = Date.now();
        return reply?.vec ?? null;
      },
      passage: async (text) => {
        if (!embedder || closed || embedderStopped) throw new Error('no embedder');
        return (await embedder.embedPassages([text]))[0]!;
      },
      lastQueryAt: () => lastQueryAt,
    },
    elsewhere: () => (embedder && !closed ? embedder.elsewhere() : { query: false, passages: false }),
    embedCounts: () => embedder?.embedCounts() ?? null,
    storedPassages: async (limit, allow) => (closed || !model ? [] : sampleStoredPassages(db, passagesOf, model.dims, limit, allow, { closed: () => closed })),
    embedShortTexts: {
      running: () => (embedder && !closed && !embedderStopped ? embedder.running() : { query: false, passage: false }),
      // The check and the submit run in one tick (the embed calls submit before their first
      // await), so a worker reaped in between cannot be forked again here.
      query: async (text, deadlineMs) => {
        if (!embedder || closed || embedderStopped || !embedder.running().query) return null;
        return (await embedder.embedQuery(text, deadlineMs))?.vec ?? null;
      },
      passages: async (texts) => {
        if (!embedder || closed || embedderStopped || !embedder.running().passage) throw new Error('no passage worker running');
        return embedder.embedPassages(texts);
      },
    },
    replica: {
      states: (afterId, limit) => replicaStates(db, afterId, limit),
      statesOf: (ids) => replicaStatesOf(db, ids),
      exportDocs: (keys) => exportReplicaDocs(db, keys),
      exportDocsOffLoop: (keys) => exportOffLoop(keys),
      importDocs: (docs) => replicaWriter.importDocs(docs),
      tags: (afterId, limit) => stampsOffLoop(replicaTagsQuery(db, afterId, limit), () => replicaTags(db, afterId, limit)),
      tagsOf: (ids) => (ids.length === 0 ? Promise.resolve([]) : stampsOffLoop(replicaTagsOfQuery(db, ids), () => stampsOfHere(ids))),
    },
    warmSearchWorker: () => (closed ? Promise.resolve(false) : searchReader.warm()),
    close: () => {
      closed = true; // in-flight backfill/searches bail instead of touching a closed handle
      // Asked to close before the file's own connection closes: each worker ends a read in flight,
      // closes its own connection and exits a moment later (a stuck one is ended after a grace).
      if (warmTimer) clearTimeout(warmTimer);
      searchReader.close();
      exportReader.close();
      stampReader.close();
      vectorReads?.close();
      void embedder?.dispose();
      // The spelling verdicts confirmed since their rows were written: once, so a restart keeps them.
      saveConfirmedSpelling(db);
      db.close();
    },
    db,
    needsRebuild,
    vectorsWiped,
  };
  if (options.embedder && embedder) registerEmbedderLoan(index, { embedder, modelId: options.embedder.modelId, dims: options.embedder.dims });
  return index;
}
