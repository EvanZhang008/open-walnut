/**
 * Search wiring: the walnut-side lifecycle of the hybrid-search index.
 *
 *   - one index handle per process (~/.open-walnut/search.sqlite)
 *   - event-bus driven incremental upserts (tasks + sessions) through the
 *     debounce/generation/cooldown queue
 *   - a startup backfill when the index is empty/gate-wiped, plus a periodic
 *     mtime-based sweep for the file kinds (memory/note/skill), with
 *     event-driven single-file upserts (upsertSearchV2File) in between
 *
 * Index writes are inline in the web process ON PURPOSE: single-doc upsert is
 * ~0.5ms and the tokenizer runs at ~48 Mchar/s, so there is nothing to fork
 * for. The one long operation — the first full backfill — streams via async
 * iterators, so the event loop breathes between batches.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSearchIndex,
  docStampsOfKind,
  MISSING_VEC_SCAN_LIMIT,
  PASSAGE_MAX_CHARS,
  type BackfillVectorsResult,
  type Doc,
  type DocChangeListener,
  type EmbedCounts,
  type EmbedderConfig,
  type IndexWriteCounts,
  type MissingVecCursor,
  type SearchIndex,
} from '../../lib/hybrid-search/index.js';
import { GLOBAL_SKILLS_DIR, IS_EPHEMERAL, MEMORY_DIR, WALNUT_HOME } from '../../constants.js';
import { notesRoot } from '../notes/note-paths.js';
import { searchableNote } from '../notes/vault-files.js';
import { isFollower } from '../server-role.js';
import { log } from '../../logging/index.js';
import { isSqliteBusy } from '../../lib/sqlite.js';
import { reopenIfWiped } from '../../lib/sqlite-wiped.js';
import { createIncrementalQueue, type IncrementalQueue } from './incremental-queue.js';
import { createTaskHeadWatch, newestTaskDoc, tasksLeftWaiting } from './task-doc-wait.js';
import type { Task } from '../types.js';
import { clearTaskSearchRequeue, requeueTaskSearch, setTaskSearchRequeue } from './task-requeue.js';
import { listPersonWordsTasks } from '../sessions/user-asks.js';
import { EventNames, type EventBus } from '../event-bus.js';
import { memoryPressureShedding, onMemoryPressureChange } from '../memory-pressure.js';
import { lastUserActivity } from '../self-update/idle-gate.js';
import { batchPauseMs, personActiveWaitMs } from './backfill-pacing.js';
import { registerSampleNote } from '../observability/memory-ledger.js';
import { taskStoreSnapshot } from '../task-manager.js';
import { listSessionsForTasks, sessionStoreView } from '../session-tracker.js';
import { markdownToDoc, sessionToDoc } from './serializers.js';
import { semanticLaneDecision, type SemanticLaneDecision } from './semantic-default.js';
import { ensureComponent, resolveComponent } from '../components/index.js';
import { iterateAllDocs, readSessionBody, taskDocForIndex } from './build.js';
import { advanceSessionLedger, dropSessionLedger, ledgerNamesOf, markLedgerPending } from './session-ledger.js';
import { createLedgerWalk, type LedgerWalk, type WalkSession } from './session-ledger-walk.js';
import { backfillBatchLogFields, crossedProgressMilestone } from './backfill-log.js';
import { startThreadIndexing } from './thread-index.js';
import { lendSharedSearchIndex } from './thread-search-index.js';
import { setSearchFirstPassPending } from './first-pass.js';
import { createRestedWalk } from './rested-walk.js';
import { docStillChanging } from './settle.js';
import { searchEmbedElsewhere } from './embed-elsewhere.js';
import { SEARCH_WORKER_WARM_AFTER_MS, searchLaneOn, type SearchLaneOptions, type SearchV2Hit } from './search-lane.js';

/**
 * Per-kind scoring weight and passage layout.
 *
 * EVERY kind is chunked now. The old `chunkVectors: true` on session alone meant
 * every other kind embedded `title + summary + note[:1400]` and dropped the
 * rest: measured on a real 12,188-doc index, 26% of tasks, 31% of notes, 74% of
 * memories and 84% of skills had body text that no vector could ever reach.
 *
 * The overflow side is what differs. A session body is a chronological
 * transcript and the serializer already feeds a tail window, so the newest turns
 * are the ones a query is about. A task note, a vault note and a skill are
 * structured documents: the goal sits at the top and the log at the bottom, so
 * `spread` (the default) keeps both ends and strides the middle.
 */
/**
 * Body-length bound of the vector backfill's LIGHT phase (see the two-phase walk
 * below). Exported so tests key off the same number production does: when the
 * light phase was keyed on kind instead, a policy change silently collapsed the
 * two phases into one and nothing failed.
 */
export const LIGHT_PHASE_MAX_NOTE_CHARS = PASSAGE_MAX_CHARS * 2;

/**
 * `noteOnlyCoverage` on task: a query term the task holds only in its note, while its summary does
 * not say it, counts half toward coverage, which the merge ranks by first (src/core/search.ts). A
 * task with no summary keeps full credit (its note is all it says). A task's summary says what it
 * delivers, while a very long note can hold every query word somewhere without being about any of
 * them. At full credit such a task would rank above the task whose summary names the subject.
 * Sessions, notes and memories keep full credit: their body IS their content.
 */
export const SEARCH_V2_KIND_WEIGHTS = {
  task: { weight: 1.0, noteOnlyCoverage: 0.5 },
  memory: { weight: 1.1 },
  session: { weight: 0.9, passages: { overflow: 'tail' as const } },
  note: { weight: 1.0 },
  skill: { weight: 1.0 },
} as const;

export function isSearchV2Enabled(): boolean {
  // WALNUT_DISABLE_SEARCH=1 means "don't index, don't download a model" —
  // callers degrade to in-process keyword scoring. A follower (the cloud
  // companion, a server on a host) never indexes or embeds passages itself:
  // its index, when it has one, is a copy of the leader's
  // (core/replication/search-replica-store.ts).
  return process.env.WALNUT_DISABLE_SEARCH !== '1'
    && !isFollower();
}

/** Known embedding models. Plan Q2 settled 2026-08-24 by the full golden-set
 *  A/B: qwen3-0.6b wins on human-realistic queries (recall@10 70%→80%, MRR
 *  0.56→0.62, 7 failures fixed) at an acceptable cost (24ms/query — well
 *  inside the rescore deadline; ~30x slower passage embedding, which only the
 *  paced background backfill pays). The env override flips models without
 *  code; the meta gate wipes doc_vec on a switch, so the backfill re-embeds. */
const EMBED_MODELS: Record<string, Omit<EmbedderConfig, 'workerPath'>> = {
  'e5-small': {
    modelId: 'Xenova/multilingual-e5-small',
    dims: 384,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
  'qwen3-0.6b': {
    modelId: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
    dims: 1024,
    queryPrefix: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ',
    passagePrefix: '',
    pooling: 'last',
  },
};
const DEFAULT_EMBED_MODEL = 'qwen3-0.6b';
/** Niceness of a follower's passage worker: it embeds for the leader, never for the box's own user. */
const FOLLOWER_PASSAGE_NICE = 10;

export function embedWorkerCandidates(
  here: string,
  argv1: string | undefined,
  cwd: string,
): string[] {
  // Bundled: this module lives inside a dist entry — dist/web/server.js (one
  // level up from dist/lib) or dist/cli.js (same level as dist/lib).
  // Un-bundled (tsx/vitest): under src/core/search/. Workers can't run .ts,
  // so every candidate points at the tsup-built dist file.
  // argv[1] is only the dist entry when node was given it directly; under an
  // npm global install it is the bin symlink (/opt/homebrew/bin/open-walnut),
  // which is why the `here`-relative candidates come first and cover both
  // entry files on their own.
  const entryDir = argv1 ? path.dirname(argv1) : undefined;
  return [
    path.join(here, 'lib', 'hybrid-search', 'embed-worker.js'),
    path.join(here, '..', 'lib', 'hybrid-search', 'embed-worker.js'),
    ...(entryDir ? [path.join(entryDir, 'lib', 'hybrid-search', 'embed-worker.js')] : []),
    path.join(here, '..', '..', '..', 'dist', 'lib', 'hybrid-search', 'embed-worker.js'),
    path.join(cwd, 'dist', 'lib', 'hybrid-search', 'embed-worker.js'),
  ];
}

function resolveEmbedWorkerPath(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return embedWorkerCandidates(here, process.argv[1], process.cwd()).find((p) => fs.existsSync(p));
}

let loggedSemanticOff: SemanticLaneDecision['reason'] | null = null;

/** Semantic lane on or off for this server (semantic-default.ts: off on isolated servers). */
export function currentSemanticLaneDecision(): SemanticLaneDecision {
  return semanticLaneDecision({ env: process.env, isEphemeral: IS_EPHEMERAL, walnutHome: WALNUT_HOME });
}

function buildEmbedderConfig(): EmbedderConfig | undefined {
  const lane = currentSemanticLaneDecision();
  if (!lane.on) {
    if (lane.reason !== 'opt-out' && loggedSemanticOff !== lane.reason) {
      loggedSemanticOff = lane.reason;
      log.memory.info('search-v2: semantic lane off on an isolated server (keyword search only; WALNUT_SEARCH_V2_SEMANTIC=1 loads the model)', {
        reason: lane.reason,
      });
    }
    return undefined;
  }
  const model = EMBED_MODELS[process.env.WALNUT_SEARCH_V2_EMBED_MODEL ?? DEFAULT_EMBED_MODEL];
  if (!model) return undefined;
  const workerPath = resolveEmbedWorkerPath();
  if (!workerPath) {
    log.memory.warn('search-v2: embed worker not built — keyword-only until next build');
    return undefined;
  }
  // Model cache OUTSIDE node_modules: the transformers.js default cache dir
  // lives inside the package, so every `npm ci` silently discarded the 129MB
  // model and the next search re-downloaded it inside the web server.
  // WALNUT_EMBED_QUERY_IDLE_MS: how long the query worker (a full model copy)
  // stays after the last query; 0 keeps it resident (embedder.ts).
  const rawIdle = process.env.WALNUT_EMBED_QUERY_IDLE_MS;
  const idle = rawIdle ? Number(rawIdle) : NaN;
  // Both workers run in the server's own band. The query worker: a search waits for it, and in the
  // utility band a query took 295 ms instead of 47 at a load of 100 (2026-12-24). The passage worker,
  // though its work is background work: it runs only while the person is away (backfill-pacing.ts) and
  // holds 1 to 2 GB until it is done. In the utility band, beside the agents, its two threads got 0.7
  // of a core and a passage took 2.7 s (35 batches at a load above 28, 2026-12-26); on a quiet Mac it
  // takes 0.7 s. How much of that the band gives back is read from the batch lines after this went live.
  return {
    ...model, workerPath, cacheDir: embedModelCacheDir(),
    moduleUrl: embeddingModuleUrl,
    // The leader's followers embed for it (core/replication/search-embed-leader.ts sets who), and on
    // a follower those passages run behind everything the box is for.
    ...(isFollower() ? { passageNice: FOLLOWER_PASSAGE_NICE } : { elsewhere: searchEmbedElsewhere }),
    ...(Number.isFinite(idle) && idle >= 0 ? { queryIdleMs: idle } : {}),
  };
}

/**
 * Where the embed worker imports the model library from, asked at each worker
 * start (src/core/components/): undefined when Walnut's own node_modules has it,
 * the downloaded copy's entry when the `embedding` component is installed (or an
 * older install, until the pinned one lands), null when neither. Asked only while
 * the semantic lane is on, so a missing library is fetched then, in the
 * background, on the primary and on a follower alike: until it lands, search is
 * keyword only. ensureComponent backs off after a failure and never retries one
 * that no retry can fix.
 */
export function embeddingModuleUrl(): string | null | undefined {
  const loaded = resolveComponent('embedding');
  if (loaded) return loaded.source === 'installed' ? loaded.entryUrl : undefined;
  // Looks at disk first (an install already there is used, nothing fetched); this ask stays keyword only.
  void ensureComponent('embedding', 'feature');
  return null;
}

/**
 * Where the embedding model lives: `<WALNUT_HOME>/cache/models`. `cache/` is
 * the data repo's one machine-local directory that git-sync already ignores,
 * so a re-downloadable 600MB model can never ride the 30s auto-commit into
 * history again (it did from a root-level `models/` for two weeks, 2026-09).
 * The old location is moved over once, so no re-download on upgrade.
 */
export function embedModelCacheDir(home = WALNUT_HOME): string {
  const dir = path.join(home, 'cache', 'models');
  const legacy = path.join(home, 'models');
  if (!fs.existsSync(dir) && fs.existsSync(legacy)) {
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.renameSync(legacy, dir);
      log.memory.info('search-v2: moved embedding model cache under cache/', { from: legacy, to: dir });
    } catch (err) {
      log.memory.warn('search-v2: could not move legacy model cache — using the old path', {
        from: legacy, to: dir, error: err instanceof Error ? err.message : String(err),
      });
      return legacy;
    }
  }
  return dir;
}

/** The model id this server's semantic lane embeds with; null when it has none. */
export function currentEmbedModelId(): string | null {
  if (!currentSemanticLaneDecision().on) return null;
  return EMBED_MODELS[process.env.WALNUT_SEARCH_V2_EMBED_MODEL ?? DEFAULT_EMBED_MODEL]?.modelId ?? null;
}

let handle: SearchIndex | null = null;
// How the semantic rescores of this process ended (the query worker reads the vectors, and a
// fallback leaves keyword order): on every `memory sample` line, so a rescore that keeps
// falling back (a worker that cannot open the index, timeouts, memory pressure) is seen.
registerSampleNote('searchRescore', () => {
  const s = handle?.rescoreStats();
  return s ? `ok=${s.ok} suspended=${s.suspended} disposed=${s.disposed} unavailable=${s.unavailable} timeout=${s.timeout} failed=${s.failed}` : '';
});
// What was embedded since the last sample, by who did it: `query companion=12/3400ms local=3/420ms`.
registerSampleNote('searchEmbeds', () => searchEmbedsSince());
let embedsMark: { of: SearchIndex | null; counts: EmbedCounts | null } = { of: null, counts: null };
export function searchEmbedsSince(): string {
  const counts = handle?.embedCounts() ?? null;
  const was = embedsMark.of === handle ? embedsMark.counts : null;
  embedsMark = { of: handle, counts };
  if (!counts) return '';
  const parts: string[] = [];
  for (const role of ['query', 'passage'] as const) {
    const by = Object.entries(counts[role])
      .map(([who, c]) => ({ who, texts: c.texts - (was?.[role][who]?.texts ?? 0), ms: c.ms - (was?.[role][who]?.ms ?? 0) }))
      .filter((c) => c.texts > 0);
    if (by.length > 0) parts.push(`${role} ${by.map((c) => `${c.who}=${c.texts}/${Math.round(c.ms)}ms`).join(' ')}`);
  }
  return parts.join(' ');
}
// What the index's writes did since the last sample, per kind: changed/touched/same/removed (touched:
// only its time moved, five pages; same: nothing written), and the spelling verdict rows written.
// 2026-12-19: search.sqlite wrote 163 to 309 MB an hour and nothing said which writes.
registerSampleNote('searchWrites', () => searchWritesSince());
let writesMark: { of: SearchIndex | null; counts: IndexWriteCounts | null } = { of: null, counts: null };
/** The writes since the last call, as `kind=changed/touched/same/removed ... fixRows=n`. */
export function searchWritesSince(): string {
  if (!handle) { writesMark = { of: null, counts: null }; return ''; }
  const now = handle.writeCounts();
  const was = writesMark.of === handle ? writesMark.counts : null;
  writesMark = { of: handle, counts: now };
  const parts: string[] = [];
  for (const [kind, c] of Object.entries(now.kinds)) {
    const p = was?.kinds[kind];
    const d = [c.changed - (p?.changed ?? 0), c.touched - (p?.touched ?? 0), c.same - (p?.same ?? 0), c.removed - (p?.removed ?? 0)];
    if (d.some((n) => n > 0)) parts.push(`${kind}=${d.join('/')}`);
  }
  const rows = now.spellingRows - (was?.spellingRows ?? 0);
  if (rows > 0) parts.push(`fixRows=${rows}`);
  return parts.join(' ');
}
/** The handle was opened with an embedder. Without one a pass "drains" at once
 *  (nothing can be embedded), so its floor proves nothing and is never saved. */
let handleEmbeds = false;
/** The file `handle` was opened on. */
let handlePath = '';

/** Writes that moved a doc's text or vectors, for the index copy's manifest
 *  (core/replication/search-replica*.ts). Called inside the write: take note only. */
const docChangeListeners = new Set<DocChangeListener>();

export function onSearchIndexDocChange(listener: DocChangeListener): () => void {
  docChangeListeners.add(listener);
  return () => { docChangeListeners.delete(listener); };
}

/**
 * The primary's own index, or, on the cloud companion, its copy of it
 * (core/replication/search-replica-store.ts opens it only while the copy is
 * on). The copy is machine-local like the model cache, so it sits in cache/.
 */
export function searchV2IndexPath(): string {
  return isFollower() ? path.join(WALNUT_HOME, 'cache', 'search-replica.sqlite') : path.join(WALNUT_HOME, 'search.sqlite');
}

export function searchV2IndexOpen(): boolean {
  return handle !== null;
}

export function getSearchV2Index(): SearchIndex {
  if (handle) {
    const live = reopenIfWiped(handlePath, handle, openSearchIndex, (old) => old.close());
    if (live === handle) return handle;
    // A fresh index for a wiped home: its vector pass starts over, as after resetSearchV2IndexForTests.
    vecPassSaved = false;
    vectorPass = createVectorPassPlanner();
    handle = live;
  } else {
    handle = openSearchIndex();
  }
  // A version gate emptied doc_vec (embed-model swap or passage-policy bump).
  // Arm a FULL pass now: the periodic self-heal would otherwise take up to an
  // hour to notice, during which the semantic lane has no vectors at all.
  if (handle.vectorsWiped) vectorPass.requireFullPass();
  return handle;
}

/** Open the index file (getSearchV2Index, and a test's reopen after a wipe). */
function openSearchIndex(): SearchIndex {
  const embedder = buildEmbedderConfig();
  const dbPath = searchV2IndexPath();
  const opened = createSearchIndex({
    dbPath,
    kinds: SEARCH_V2_KIND_WEIGHTS,
    embedder,
    logger: (level, msg, data) => log.memory[level](msg, data),
    onDocChange: (docId) => { for (const listener of docChangeListeners) listener(docId); },
    // A few seconds after the open, the search worker starts, so his first search does not pay for it.
    warmSearchWorkerAfterMs: SEARCH_WORKER_WARM_AFTER_MS,
  });
  handleEmbeds = embedder !== undefined;
  handlePath = dbPath;
  return opened;
}

/** Close the index and stop its embedding workers (the companion turning its
 *  copy off). The next getSearchV2Index() opens it again. */
export async function closeSearchV2Index(): Promise<void> {
  const h = handle;
  handle = null;
  if (!h) return;
  await h.stopEmbedder().catch(() => { /* already gone */ });
  try { h.close(); } catch { /* already closed */ }
}

/**
 * Put `next`, a whole database file in the same folder, in the place of the open index's file, and
 * open it. `still` is asked last, with nothing between its answer and the swap: false leaves the file
 * as it is. True when it was swapped. An index something else closed meanwhile stays closed.
 *
 * The close, the swap and the open are one turn of the loop, so no search opens the old file between
 * them. The old log goes before the rename (the other way round, a stop between the two would leave the
 * new file beside a log of the old one, which its next open would replay into it). A search worker that
 * still reads the old file keeps it until it ends: it opened it read-only, so it removes no log by name.
 */
export async function swapSearchV2IndexFile(next: string, still: () => boolean): Promise<boolean> {
  const h = handle;
  if (!h || !still()) return false;
  await h.stopEmbedder().catch(() => { /* already gone */ });
  if (handle !== h) return false;
  const file = handlePath;
  const swap = still();
  handle = null;
  try { h.close(); } catch { /* already closed */ }
  try {
    if (swap) {
      fs.rmSync(`${file}-wal`, { force: true });
      fs.rmSync(`${file}-shm`, { force: true });
      fs.renameSync(next, file);
    }
  } finally {
    getSearchV2Index();
  }
  return swap;
}

/** Test hook: drop the singleton so a fresh WALNUT_HOME gets a fresh index. */
export function resetSearchV2IndexForTests(): void {
  try { handle?.close(); } catch { /* already closed */ }
  handle = null;
  handleEmbeds = false;
  vecPassSaved = false;
  vectorPass = createVectorPassPlanner();
}

export type { SearchLaneOptions, SearchV2Hit } from './search-lane.js';

/** Hybrid lane for walnut callers: keyword lanes + deadline-bounded semantic
 *  rescore (degrades to keyword order), plus raw doc text for snippets. */
export async function searchV2Lane(
  query: string,
  options: SearchLaneOptions = {},
): Promise<SearchV2Hit[]> {
  return searchLaneOn(getSearchV2Index(), query, options);
}

// The thread index borrows this index's embedder and follows its on/off. It is handed these two
// here rather than importing this module, which imports it (no static import cycle).
lendSharedSearchIndex({ index: getSearchV2Index, enabled: isSearchV2Enabled });

/**
 * Event-driven single-file upsert for the file kinds (memory/note/skill).
 * The 10-min sweep remains the safety net; this keeps a just-saved note or
 * skill searchable within seconds instead of a sweep interval. Removes the
 * doc when the file is gone.
 */
export async function upsertSearchV2File(
  kind: 'memory' | 'note' | 'skill',
  absPath: string,
): Promise<void> {
  if (!isSearchV2Enabled()) return;
  // Mirror the sweep's exclusion — otherwise an event-driven upsert re-adds
  // the doc and the next sweep evicts it, forever.
  if (kind === 'note' && !searchableNote(absPath)) return;
  const index = getSearchV2Index();
  try {
    const [raw, stat] = await Promise.all([fsp.readFile(absPath, 'utf8'), fsp.stat(absPath)]);
    upsertDoc(index, markdownToDoc(kind, absPath, raw, stat.mtimeMs));
  } catch (err) {
    // Refused for another connection's lock: the file is there. During a late index build it is
    // written again the moment the build ends, and this call settles with that write's outcome (a
    // caller orders work on it: the locked note's residue wipe runs only once its stub is in, see
    // locked-note-residue.ts); else it throws and the sweep writes it.
    const built = isSqliteBusy(err) ? index.lateIndexBuild() : null;
    if (built) {
      await built;
      // The index this call wrote to is gone (closed, a wiped home): the refusal stands.
      if (handle !== index) throw err;
      return upsertSearchV2File(kind, absPath);
    }
    if (isSqliteBusy(err)) throw err;
    index.remove(kind, absPath);
  }
}

/**
 * A write refused for the lock while this index builds a late index (sqlite-late-index.ts: the
 * build holds the write lock, about 10 s once per file on a large index) is taken again through
 * `again` the moment the build ends. On a queue's backoff (1, 2, 4, 8 s) a task or session sync
 * landed about 15 s late, read the sessions again each try and logged a warn each (a note saved
 * meanwhile, upsertSearchV2File, waits for the build itself). True when it was taken so; false
 * (another failure, or no build runs): the caller's own retry takes it.
 */
export function takeAgainAfterBuild(index: SearchIndex, err: unknown, again: () => void): boolean {
  if (!isSqliteBusy(err)) return false;
  const built = index.lateIndexBuild();
  if (!built) return false;
  void built.then(again);
  return true;
}

/** A queue's sync refused for a late index build (syncOrAfterBuild): its queue tries again when the build ends. */
export class RefusedForLateIndexBuild extends Error {
  /** The queue's own retry, only should the build's end never come (retryAfterHint in incremental-queue.ts). */
  readonly retryAfterMs = 30_000;
  constructor(readonly refusal: unknown) {
    super(`refused for the lock while the index builds a late index: ${refusal instanceof Error ? refusal.message : String(refusal)}`);
    this.name = 'RefusedForLateIndexBuild';
  }
}

/** `sync` for `queue`; refused during a late index build, the queue flushes once the build ends, not on its backoff. */
export async function syncOrAfterBuild(index: SearchIndex, queue: () => IncrementalQueue, sync: () => Promise<void>): Promise<void> {
  try {
    await sync();
  } catch (err) {
    if (takeAgainAfterBuild(index, err, () => { void queue().flushNow(); })) throw new RefusedForLateIndexBuild(err);
    throw err;
  }
}

export interface SearchIndexStatus {
  enabled: boolean;
  model: string | null;
  docs: number;
  byKind: Record<string, number>;
  backfillRunning: boolean;
  error: string | null;
}

/** Status snapshot for /api/search-index (and the frozen /api/qmd/status forward). */
export function getSearchIndexStatus(): SearchIndexStatus {
  if (!isSearchV2Enabled()) {
    return { enabled: false, model: null, docs: 0, byKind: {}, backfillRunning: false, error: null };
  }
  const index = getSearchV2Index();
  // Doc counts only: the vector count walked every vector page of the index on
  // the event loop (3.3 s and 6.0 s stalls in production, 2026-10-23/24), and
  // nothing that reads this status shows it.
  const counts = index.docCounts();
  const embedder = buildEmbedderConfig();
  return {
    enabled: true,
    model: embedder?.modelId ?? null,
    docs: counts.docs,
    byKind: counts.byKind,
    backfillRunning: backfillState.running,
    error: backfillState.error,
  };
}

/** A backfill or rebuild is running (the in-memory flag; opens nothing). */
export function searchIndexBackfillRunning(): boolean {
  return backfillState.running;
}

/** Module-level backfill visibility for getSearchIndexStatus(). */
const backfillState: { running: boolean; error: string | null } = { running: false, error: null };

// ── vector backfill pass planning ──

/**
 * How often a pass ignores its floor and walks the whole table. This is the
 * safety net: it re-embeds a doc whose vectors went missing WITHOUT its
 * updated_at moving — which only the paths that bypass upsert can do (a model
 * swap clears doc_vec at open, rebuildAll re-feeds docs with their original
 * timestamps, and a second process may rebuild the file under us). Hourly, not
 * every cycle: the walk is the expensive half of the backfill.
 */
const VEC_FULL_PASS_INTERVAL_MS = 60 * 60_000;
/**
 * Slack subtracted from the floor a drained pass leaves behind. Every upsert
 * this process makes is reported exactly (observeUpsert), so this only covers
 * clock skew and writers outside the wiring; it costs nothing, because the floor
 * lands in a range seek either way.
 */
const VEC_FLOOR_MARGIN_MS = 5 * 60_000;

export interface VectorPassPlanner {
  /** Floor for the pass about to start; null = walk everything (self-heal). */
  beginPass(): number | null;
  /** The pass finished its whole range: everything at or above its floor now
   *  has vectors, so the next pass may start from here. */
  passDrained(): void;
  /** The pass stopped early (error / shutdown): its range was NOT cleared, so
   *  put its floor observations back for the retry. */
  passAborted(): void;
  /** A doc was written to the index. Its updated_at may be older than the wall
   *  clock (a note whose mtime predates the pass, a restored file), so the floor
   *  has to follow the DOC, not the clock. */
  observeUpsert(updatedAt: number): void;
  /** Every vector may have just gone away with timestamps untouched (rebuild,
   *  model swap): the next pass must be full, and no in-flight pass may re-arm
   *  the floor behind us. */
  requireFullPass(): void;
  /** Test/telemetry view. `fullWhy`: why the pass in flight walks the whole table (null: it has a floor). */
  state(): { floor: number | null; full: boolean; startedAt: number; lastFullPassAt: number; fullWhy: FullPassReason | null };
  /** What the next process needs to skip the full walk: the floor the last
   *  drained pass earned, when the last full pass ran, and the lowest doc
   *  timestamp written since (which the floor may be above). Null while no floor
   *  is trusted. Take it after passAborted() so an in-flight pass is counted. */
  snapshot(): VectorPassSnapshot | null;
  /** Start from a snapshot the previous process left (instead of a full pass). */
  restore(snap: VectorPassSnapshot): void;
  /** Where the running pass's walk is (the cursor its next call starts from). Kept for a FULL
   *  pass only, so a stop hands the walk to the next process (snapshot().pass). */
  passProgress(phase: 'light' | 'all', cursor: MissingVecCursor | null): void;
  /** Go on with the full pass a previous process was walking (snapshot().pass) instead of
   *  beginning one: its start time is the pass's, so its verdict covers what it did. */
  resumePass(pass: VectorPassInFlight): void;
}

/**
 * Why a pass walks the whole table, for its batch lines:
 *  - `no-record`: this process started with no restart record to take (a first run, a stop that
 *    did not write one, a record dropped as unusable);
 *  - `required`: a rebuild or a model swap dropped vectors under unchanged timestamps;
 *  - `no-floor`: no pass has drained since the start or the record, so no floor is earned (the
 *    full pass before was aborted: an error, a stalled worker; or the record carried none);
 *  - `hourly`: VEC_FULL_PASS_INTERVAL_MS since the last full pass drained;
 *  - `resumed`: the full pass the previous process was walking, taken on from its cursor.
 */
export type FullPassReason = 'no-record' | 'required' | 'no-floor' | 'hourly' | 'resumed';

/** A full pass that a stop cut short: when it began, and where its walk was. */
export interface VectorPassInFlight {
  startedAt: number;
  phase: 'light' | 'all';
  cursor: MissingVecCursor | null;
}

export interface VectorPassSnapshot {
  /** Null: no pass has drained yet, and `pass` is the full pass still owed. */
  floor: number | null;
  fullAt: number;
  low: number | null;
  /** The full pass in flight at the stop, for the next process to finish (absent: none). */
  pass?: VectorPassInFlight;
}

const lowerOf = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

export function createVectorPassPlanner(
  now: () => number = Date.now,
  fullPassIntervalMs: number = VEC_FULL_PASS_INTERVAL_MS,
): VectorPassPlanner {
  // null = "no floor can be trusted yet" → the next pass walks everything.
  let floorBase: number | null = null;
  /** Lowest updated_at written since the running pass began — belongs to the
   *  NEXT pass, because this walk may already be past that row. */
  let pendingLow: number | null = null;
  /** The same, folded into the RUNNING pass's floor. Dropped when it drains,
   *  handed back to pendingLow when it aborts. */
  let carriedLow: number | null = null;
  let lastFullPassAt = 0;
  let passStartedAt = 0;
  let full = true;
  let forceFull = true;
  /** Why forceFull is set: the start (no record restored yet) or requireFullPass. */
  let forcedBy: 'no-record' | 'required' = 'no-record';
  let fullWhy: FullPassReason | null = null;
  let floor: number | null = null;
  /** The full pass being walked and where its walk is; null for a floor pass or none. */
  let inFlight: VectorPassInFlight | null = null;
  return {
    beginPass() {
      passStartedAt = now();
      fullWhy = forceFull ? forcedBy
        : floorBase === null ? 'no-floor'
          : passStartedAt - lastFullPassAt >= fullPassIntervalMs ? 'hourly' : null;
      full = fullWhy !== null;
      forceFull = false;
      carriedLow = lowerOf(carriedLow, pendingLow);
      pendingLow = null;
      floor = full ? null : lowerOf(floorBase, carriedLow);
      inFlight = full ? { startedAt: passStartedAt, phase: 'light', cursor: null } : null;
      return floor;
    },
    passDrained() {
      inFlight = null;
      // A rebuild landed mid-pass: this walk's verdict covers a state that no
      // longer exists, so it may not arm a floor.
      if (forceFull) return;
      // The next full pass is an interval after this one DRAINED: a pass resumed across restarts
      // began long ago, and timed from its start every pass after it was full again. The floor
      // keeps the start, which is what its verdict covers.
      if (full) lastFullPassAt = now();
      carriedLow = null;
      floorBase = passStartedAt - VEC_FLOOR_MARGIN_MS;
    },
    passAborted() {
      pendingLow = lowerOf(pendingLow, carriedLow);
      carriedLow = null;
    },
    observeUpsert(updatedAt) {
      pendingLow = lowerOf(pendingLow, updatedAt);
    },
    requireFullPass() {
      forceFull = true;
      forcedBy = 'required';
      floorBase = null;
      pendingLow = null;
      carriedLow = null;
      inFlight = null;
    },
    state() { return { floor, full, startedAt: passStartedAt, lastFullPassAt, fullWhy }; },
    snapshot() {
      if (forceFull) return null;
      const low = lowerOf(pendingLow, carriedLow);
      if (inFlight) return { floor: floorBase, fullAt: lastFullPassAt, low, pass: { ...inFlight } };
      if (floorBase === null) return null;
      return { floor: floorBase, fullAt: lastFullPassAt, low };
    },
    restore(snap) {
      floorBase = snap.floor;
      lastFullPassAt = snap.fullAt;
      pendingLow = lowerOf(pendingLow, snap.low);
      forceFull = false;
    },
    passProgress(phase, cursor) {
      if (inFlight) inFlight = { startedAt: inFlight.startedAt, phase, cursor: cursor ? { ...cursor } : null };
    },
    resumePass(pass) {
      // As beginPass for a full pass, from the pass's own start. What was written since that start
      // stays the next pass's (pendingLow): this walk may be past those rows.
      passStartedAt = pass.startedAt;
      full = true;
      fullWhy = 'resumed';
      forceFull = false;
      floor = null;
      inFlight = { startedAt: pass.startedAt, phase: pass.phase, cursor: pass.cursor ? { ...pass.cursor } : null };
    },
  };
}

/**
 * The planner across a restart. A server that started with no floor walked the
 * whole table first: 194 bounded calls, 0.9 to 4.1 s of event-loop time on the
 * real index, single calls up to 270 ms, and at 17 deploys a day that was 17
 * extra full walks besides the hourly one.
 *
 * A full pass a stop cut short is in the record too (`pass`), and the next start
 * walks on from its cursor. Without it a full pass began again at the top after
 * every start: on the Mac (2026-12-14) a full walk paced behind 15 s batches took
 * longer than the 30 to 60 minutes between deploys, so no full pass drained in 10
 * hours, every pass of the day was full (1,055 batches with fullPass: true), and
 * the bottom of the table, its self-heal and its quarantine retries, was never
 * reached.
 *
 * The record is written by a stop, at its start and again after each write that
 * follows (saveVectorPassSnapshot), and consumed by the next start, so a crash
 * while the server runs leaves none and the next start walks everything, as
 * before; a crash during the stop leaves the record of the writes made until
 * then. An older build ignores the record;
 * if one ran in between, its writes with old timestamps are missed until the
 * next hourly full pass (the stored fullAt keeps that clock).
 */
const VEC_PASS_META_KEY = 'walnut.vec-pass.v1';
/** This process saved its record (stop()); a later write writes it again (noteUpserted). */
let vecPassSaved = false;

/**
 * Leave the planner's floor for the next process (a clean stop). Written at the stop's start and
 * again after each write that follows it (noteUpserted), so a stop the server cuts off at its step
 * budget (server.ts gives the search index 2.5 s, while the queues' last syncs may still run) still
 * leaves a record that covers every write made before the exit. Until 2026-12-19 it was written
 * once, after those syncs, and an overrun left none.
 */
export function saveVectorPassSnapshot(index: SearchIndex, planner: VectorPassPlanner): void {
  const snap = planner.snapshot();
  if (!snap) {
    // No floor to trust any more (a rebuild in the stop): a record saved earlier must go.
    if (vecPassSaved) index.writeHostMeta(VEC_PASS_META_KEY, null);
    vecPassSaved = false;
    return;
  }
  index.writeHostMeta(VEC_PASS_META_KEY, JSON.stringify(snap));
  vecPassSaved = true;
}

/** A record a stop already saved no longer holds (a rebuild began): it goes. */
function forgetSavedVectorPass(index: SearchIndex): void {
  if (!vecPassSaved) return;
  vecPassSaved = false;
  try { index.writeHostMeta(VEC_PASS_META_KEY, null); } catch { /* index closed */ }
}

/** Take (and remove) the record a clean stop left; null when there is none. */
export function takeVectorPassSnapshot(index: SearchIndex): VectorPassSnapshot | null {
  const raw = index.readHostMeta(VEC_PASS_META_KEY);
  if (raw === null) return null;
  index.writeHostMeta(VEC_PASS_META_KEY, null);
  try {
    const snap = JSON.parse(raw) as Partial<VectorPassSnapshot>;
    const pass = inFlightOf(snap.pass);
    if (snap.pass !== undefined && !pass) return null;
    if (typeof snap.floor !== 'number' && !(snap.floor === null && pass)) return null;
    if (typeof snap.fullAt !== 'number') return null;
    if (snap.low !== null && typeof snap.low !== 'number') return null;
    // Written under a clock that ran ahead: a floor or full-pass time in the
    // future would hold the walk off until the real clock caught up.
    const latest = Date.now() + 60_000;
    if ((snap.floor ?? 0) > latest || snap.fullAt > latest || (pass && pass.startedAt > latest)) return null;
    return { floor: snap.floor ?? null, fullAt: snap.fullAt, low: snap.low ?? null, ...(pass ? { pass } : {}) };
  } catch {
    return null;
  }
}

/** A recorded full pass in flight, or null when it is not one. */
function inFlightOf(raw: unknown): VectorPassInFlight | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const p = raw as Partial<VectorPassInFlight>;
  if (typeof p.startedAt !== 'number' || (p.phase !== 'light' && p.phase !== 'all')) return null;
  if (p.cursor === null) return { startedAt: p.startedAt, phase: p.phase, cursor: null };
  const c = p.cursor as Partial<MissingVecCursor> | undefined;
  if (!c || typeof c.updatedAt !== 'number' || typeof c.id !== 'number') return null;
  return { startedAt: p.startedAt, phase: p.phase, cursor: { updatedAt: c.updatedAt, id: c.id } };
}

/** One planner per process, beside the one index handle. Module scope so the
 *  manual re-index route can invalidate the floor it left behind. */
let vectorPass: VectorPassPlanner = createVectorPassPlanner();

/** Index a doc AND tell the vector pass planner about its timestamp. Every
 *  upsert in this file goes through here: a doc the planner never saw is a doc
 *  whose vectors only the hourly full pass would notice were missing. */
function upsertDoc(index: SearchIndex, doc: Doc): void {
  index.upsert(doc);
  noteUpserted(index, doc);
}

/** upsertDoc's second half, for a caller that wrote `doc` in a transaction of several (the file sweep). */
function noteUpserted(index: SearchIndex, doc: Doc): void {
  vectorPass.observeUpsert(doc.updatedAt);
  // A write after the stop saved its floor (a queue's last sync, a sweep or watcher still running
  // on the way out): write the record again, with this doc's timestamp in it.
  if (vecPassSaved) {
    try { saveVectorPassSnapshot(index, vectorPass); } catch {
      // Not written: the record without this doc may not stay.
      vecPassSaved = false;
      try { index.writeHostMeta(VEC_PASS_META_KEY, null); } catch { /* index closed */ }
    }
  }
}

// ── incremental sync ──

/** Called when a task batch of the queue ends (requeueInSlices waits for it). */
let taskBatchEnded: Array<() => void> = [];

async function syncTasks(taskIds: string[]): Promise<void> {
  try {
    await syncTaskBatch(taskIds);
  } finally {
    const ended = taskBatchEnded;
    taskBatchEnded = [];
    for (const fn of ended) fn();
  }
}

async function syncTaskBatch(taskIds: string[]): Promise<void> {
  const index = getSearchV2Index();
  const wanted = new Set(taskIds);
  const present = new Map(
    // Copies of the named tasks only (the loop below awaits between them).
    (await taskStoreSnapshot()).filter((t) => wanted.has(t.id)).map((t) => [t.id, { ...t }]),
  );
  for (const taskId of taskIds) {
    const task = present.get(taskId);
    const doc = task ? await taskDocForIndex(index, task) : null;
    // Deleted AND junk-classified tasks both leave the index.
    if (doc) upsertDoc(index, doc);
    else index.remove('task', taskId);
  }
}

/**
 * After a full build: the tasks he wrote in go through the task queue again, now that the
 * vocabulary is in (a build writes them before it is, so his typos found no right spelling then).
 * The queue is the one writer of task documents, in one order: a pass of its own that wrote each
 * document from a copy read before its spelling lookup (which awaits a worker) put back an edit's
 * old words, or a deleted task, until that task's next write (review of 2026-12-12).
 */
async function requeuePersonWordsTasks(): Promise<number> {
  const ids = await listPersonWordsTasks();
  void requeueInSlices(ids, requeueTaskSearch, () => new Promise<void>((resolve) => {
    taskBatchEnded.push(resolve);
    // A queue that stopped (or never ran here) ends no batch: the next slice goes anyway.
    setTimeout(resolve, REQUEUE_SLICE_WAIT_MS).unref?.();
  })).catch((err) => log.memory.warn('search: the requeue after a rebuild stopped', { error: err instanceof Error ? err.message : String(err) }));
  return ids.length;
}

/** Tasks a slice of the post-rebuild requeue holds: one batch of the queue, a few seconds of lookups. */
export const REQUEUE_SLICE = 10;
const REQUEUE_SLICE_WAIT_MS = 120_000;

/**
 * `ids` requeued a slice at a time, each once the queue's batch before it ended: a change he makes
 * meanwhile joins the next batch, behind at most one slice. All at once, one batch of about 155
 * cold spelling lookups held every later change for minutes (review of 2026-12-12).
 */
export async function requeueInSlices(ids: readonly string[], requeue: (id: string) => void, batchEnded: () => Promise<void>, slice = REQUEUE_SLICE): Promise<void> {
  for (let i = 0; i < ids.length; i += slice) {
    const ended = i + slice < ids.length ? batchEnded() : null;
    for (const id of ids.slice(i, i + slice)) requeue(id);
    if (ended) await ended;
  }
}

/** The walk that reads every session's whole transcript once for the files it touched (session-ledger.ts). */
let ledgerWalk: LedgerWalk | null = null;
/** A sync's ledger step did not reach the transcript's end: the walk takes it on from there. */
function ledgerBehind(sid: string): void {
  ledgerWalk?.behind(sid);
}

async function syncSessions(sessionIds: string[]): Promise<void> {
  const index = getSearchV2Index();
  // The named sessions only and the store's own task rows, both read only: this ran on
  // every session write and copied both whole stores (2026-11-24 sessionCopiesBy).
  const sessions = await listSessionsForTasks(new Set(), new Set(sessionIds));
  const taskById = new Map((await taskStoreSnapshot()).map((t) => [t.id, t]));
  const seen = new Set<string>();
  for (const session of sessions) {
    seen.add(session.claudeSessionId);
    const linkedTask = session.taskId ? taskById.get(session.taskId) : undefined;
    const content = await readSessionBody(session);
    const input = { session, task: linkedTask, body: content.body, commitShas: content.commitShas };
    // A session never indexed (a chat lane, junk) is never scanned, and keeps no ledger.
    if (!sessionToDoc(input)) {
      index.remove('session', session.claudeSessionId);
      dropSessionLedger(index, session.claudeSessionId);
      continue;
    }
    // One step of the files it touched over its whole transcript: its body holds only the end.
    const ledger = await advanceSessionLedger(index, session);
    if (ledger?.behind) ledgerBehind(session.claudeSessionId);
    const doc = sessionToDoc({ ...input, fileNames: ledger?.names ?? ledgerNamesOf(index, session.claudeSessionId) });
    if (doc) { upsertDoc(index, doc); markLedgerPending(index, session.claudeSessionId, false); }
  }
  for (const sessionId of sessionIds) {
    if (!seen.has(sessionId)) { index.remove('session', sessionId); dropSessionLedger(index, sessionId); }
  }
}

/** How long after its start a wiring runs its first pass (a build of an index that started empty, else a sweep): off the startup path. */
export const FIRST_PASS_DELAY_MS = 15_000;

/**
 * How long a restart's vector backfill waits after the first pass, when that pass built nothing.
 *
 * Why (2026-12-10): the Mac server restarted 25 times that day (one per deploy). Each start's
 * first vector pass came 15 s in, while the server itself rose to 2.2-2.8 GB, and started the
 * passage worker (1.7 GB, a full model copy) beside the query worker the first search loaded
 * (1.2 GB): about 3 GB more for a pass that embedded 11 documents. Five minutes later the boot
 * burst is over; the documents written since the last pass are still found by keyword meanwhile.
 * An index this pass just built has no vectors at all, so its pass starts at once.
 */
export const RESTART_VECTOR_PASS_DELAY_MS = 5 * 60_000;

/** The wait before the first vector pass of this start: see RESTART_VECTOR_PASS_DELAY_MS. */
export function firstVectorPassDelayMs(builtNow: boolean, pauseMs: number): number {
  return builtNow ? pauseMs : Math.max(pauseMs, RESTART_VECTOR_PASS_DELAY_MS);
}

/** The most documents, and the most text, a sweep writes in one transaction; and removals in one. */
export const SWEEP_BATCH_DOCS = 32;
const SWEEP_BATCH_BYTES = 256 * 1024;
export const SWEEP_BATCH_REMOVALS = 20;

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Documents written to the index a batch a transaction, with a yield to the event loop after each.
 *
 * Why (2026-12-10): a sweep of an index that held few of its files (a server on a copy of a data
 * dir) wrote each file in a transaction of its own, every one a full-text segment the next few
 * merged and wrote again: about 14 times the index's size in WAL, 720 MB for a 64 MB index. A
 * batch the index refuses is written again a document a transaction, so one bad document never
 * takes the others with it; that one is left out, as when each was its own write.
 */
function createDocBatch(index: SearchIndex, limits = { docs: SWEEP_BATCH_DOCS, bytes: SWEEP_BATCH_BYTES }) {
  let batch: Doc[] = [];
  let batchBytes = 0;
  let written = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const docs = batch;
    batch = [];
    batchBytes = 0;
    let done: Doc[] = docs;
    try {
      // Refused at BEGIN for another connection's lock (hybrid-search db.ts), nothing was written:
      // the batch goes again a moment later, off the loop, until the lock is free.
      await index.whenUnlocked(() => index.db.transaction(() => { for (const doc of docs) index.upsert(doc); })());
    } catch (err) {
      // Busy only once the index closed: its sweep ends with it.
      if (isSqliteBusy(err)) throw err;
      done = [];
      for (const doc of docs) {
        try { index.upsert(doc); done.push(doc); } catch { /* left out: the next sweep tries it again */ }
      }
      // Every document of a batch refused is the index's own failure (closed, a full disk), not a document's.
      if (done.length === 0 && docs.length > 1) throw err;
      log.memory.warn('search-v2: the index refused documents of a batch', {
        refused: docs.length - done.length, of: docs.length, error: err instanceof Error ? err.message : String(err),
      });
    }
    for (const doc of done) noteUpserted(index, doc);
    written += done.length;
    await yieldToLoop();
  };
  return {
    /** `bytes`: about how much text the document holds. */
    async add(doc: Doc, bytes: number): Promise<void> {
      batch.push(doc);
      batchBytes += bytes;
      if (batch.length >= limits.docs || batchBytes >= limits.bytes) await flush();
    },
    flush,
    written: (): number => written,
  };
}

/** mtime-based sweep of the file kinds. Stat-only when nothing changed. Its changed files are written a batch a transaction (createDocBatch). */
export async function sweepSearchV2Files(): Promise<{ changed: number; removed: number }> {
  const index = getSearchV2Index();
  let removed = 0;
  const docs = createDocBatch(index);
  for (const [kind, root] of [
    ['memory', MEMORY_DIR],
    ['note', notesRoot()],
    ['skill', GLOBAL_SKILLS_DIR],
  ] as Array<['memory' | 'note' | 'skill', string]>) {
    const stored = docStampsOfKind(index.db, kind);
    for await (const file of walkMd(root)) {
      if (kind === 'note' && !searchableNote(file.absPath)) continue;
      const prev = stored.get(file.absPath);
      stored.delete(file.absPath);
      if (prev !== undefined && Math.abs(prev - file.mtimeMs) < 1) continue;
      let doc: Doc;
      let bytes: number;
      try {
        const raw = await fsp.readFile(file.absPath, 'utf8');
        doc = markdownToDoc(kind, file.absPath, raw, file.mtimeMs);
        bytes = raw.length;
      } catch { continue; /* deleted mid-sweep: the next sweep removes it */ }
      await docs.add(doc, bytes);
    }
    await docs.flush();
    const stale = [...stored.keys()];
    for (let at = 0; at < stale.length; at += SWEEP_BATCH_REMOVALS) {
      const refs = stale.slice(at, at + SWEEP_BATCH_REMOVALS);
      try {
        // Refused at BEGIN for the lock: again a moment later, off the loop (as createDocBatch).
        await index.whenUnlocked(() => index.db.transaction(() => { for (const ref of refs) index.remove(kind, ref); })());
      } catch (err) {
        if (isSqliteBusy(err)) throw err;
        for (const ref of refs) { index.remove(kind, ref); await yieldToLoop(); }
      }
      removed += refs.length;
      if (refs.length === SWEEP_BATCH_REMOVALS) await yieldToLoop();
    }
  }
  return { changed: docs.written(), removed };
}

async function* walkMd(root: string): AsyncGenerator<{ absPath: string; mtimeMs: number }> {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absPath = path.join(root, entry.name);
    if (entry.isDirectory()) yield* walkMd(absPath);
    else if (entry.isFile() && entry.name.endsWith('.md')) {
      try {
        const stat = await fsp.stat(absPath);
        yield { absPath, mtimeMs: stat.mtimeMs };
      } catch { /* deleted mid-walk */ }
    }
  }
}

/** Full builds of the index this process finished (the manual one, a wiring's first pass). */
let fullBuilds = 0;

/**
 * Manual full rebuild (the Settings "Re-index" button). Rejects when a
 * backfill/rebuild is already running. Fire-and-forget from the route; state
 * is visible through getSearchIndexStatus().
 */
export async function rebuildSearchIndex(): Promise<{ inserted: number }> {
  if (backfillState.running) throw new Error('a rebuild is already in progress');
  backfillState.running = true;
  backfillState.error = null;
  // rebuildAll drops EVERY vector and re-feeds docs with their ORIGINAL
  // timestamps, so an incremental floor would step right over them. Invalidate
  // before (so a pass draining mid-rebuild cannot arm one) and after (so the
  // next pass is the full walk this needs).
  vectorPass.requireFullPass();
  try {
    const index = getSearchV2Index();
    // A stop that already handed its floor on (a rebuild asked for during it): that floor goes.
    forgetSavedVectorPass(index);
    const result = await index.rebuildAll(iterateAllDocs({ fileNamesOf: (sid) => ledgerNamesOf(index, sid) }));
    fullBuilds++;
    await requeuePersonWordsTasks();
    log.memory.info('search index manual rebuild complete', { inserted: result.inserted });
    return { inserted: result.inserted };
  } catch (err) {
    backfillState.error = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    backfillState.running = false;
    vectorPass.requireFullPass();
  }
}

// ── lifecycle ──

const FILE_SWEEP_INTERVAL_MS = 10 * 60_000;
/**
 * Wall-clock budget of one backfill batch (BackfillVectorsOptions.budgetMs).
 * One 2 KB passage embeds in about 0.5 s on an idle machine and several seconds
 * on a loaded one, so a batch of 16 whales (40 passages each) used to run for
 * minutes, once for about 110 minutes at load 150 to 390, and the load-aware
 * pause below only runs between batches. With the budget, a batch stops between
 * passages, keeps what it embedded, and the next one starts after that pause.
 */
export const VEC_BATCH_BUDGET_MS = 15_000;
/** Between two batches a follower embeds: this machine's event loop, and a turn for its writes. */
const ELSEWHERE_BATCH_PAUSE_MS = 250;
/** After a follower had no room (its own user searches, or it asked for a longer rest). */
const ELSEWHERE_BUSY_PAUSE_MS = 3_000;
const FOLLOWER_WARM_WAIT_MS = 20_000;
/**
 * The least time between two syncs of one session's document. Thirty minutes since 2026-12-11
 * (ten before): a session at work is read and indexed again each time this opens, a 50 KB
 * document whose rewrite costs about 600 KB in the index (its text, its keyword segments and
 * their merges, its vectors), and the index was the server's largest writer (26 session
 * documents in ten minutes, 278 MB an hour). A session that stops is synced when its wait is up,
 * so only the last half hour of a session still at work is found late.
 */
export const SESSION_REEMBED_MIN_INTERVAL_MS = 30 * 60_000;
/**
 * The same for a task's document (2026-12-31): each turn of its session ends with Walnut rewriting its
 * summary and note, 2 to 4 writes, so a task at work was written into the index as often as its session
 * would be without a cooldown: more documents a day than the sessions' own. Only those writes wait.
 * What a person looks a task up by goes at once (task-doc-wait.ts), and a new task always did.
 */
export const TASK_REINDEX_MIN_INTERVAL_MS = 30 * 60_000;
const DEBOUNCE_MS = 2_000;

/** This machine ran an inference for the batch: not every passage was a follower's. */
function ranHere(r: BackfillVectorsResult): boolean {
  const elsewhere = Object.entries(r.passagesBy ?? {}).reduce((n, [who, c]) => (who === 'local' ? n : n + c.passages), 0);
  return (r.passages ?? 0) > elsewhere;
}

export interface SearchV2Wiring {
  stop(): Promise<void>;
  /** Run the first pass now, once: a second call, or its timer after it, gets the same run. */
  firstPass(): Promise<void>;
}

export interface SearchV2WiringOptions {
  /**
   * How long after the start the first pass runs (default FIRST_PASS_DELAY_MS). null: no timer, the
   * caller runs it (firstPass). A test that must not race this wall clock says which: a first pass
   * that came 15 s into a slow test rebuilt the index from its sources and dropped the documents the
   * test had written into it directly (2026-12-15, thread-index-isolation).
   */
  firstPassDelayMs?: number | null;
  /** Between two writes of one task's document (default TASK_REINDEX_MIN_INTERVAL_MS). A test that writes them back to back says 0. */
  taskMinIntervalMs?: number;
}

/** When the last catch-up of his words finished (epoch ms, host meta of the index). */
export const PERSON_WORDS_SEEN_META_KEY = 'person-words-seen-at';

/**
 * The boot catch-up of his words: requeue the tasks whose file of his words was written since the
 * last catch-up began (every one when there is no valid record), and record when this one began
 * only once each of them has synced. A boot cut short keeps the old record, so the next boot takes
 * them again; a minute of slack covers an mtime behind the clock. A follower keeps no such files
 * and records nothing.
 */
export function createPersonWordsCatchUp(index: SearchIndex): {
  begin(requeue: (taskId: string) => void): Promise<void>;
  synced(taskIds: readonly string[]): void;
} {
  let left: Set<string> | null = null;
  let began = 0;
  const record = () => {
    left = null;
    try {
      index.writeHostMeta(PERSON_WORDS_SEEN_META_KEY, String(began - 60_000));
    } catch (err) {
      log.memory.warn('search-v2: person words catch-up not recorded', { error: err instanceof Error ? err.message : String(err) });
    }
  };
  return {
    async begin(requeue) {
      try {
        // Only the leader keeps his words (user-asks.ts): a follower records nothing.
        if (isFollower()) return;
        let raw: string | null = null;
        try { raw = index.readHostMeta(PERSON_WORDS_SEEN_META_KEY); } catch { /* unreadable: take every file */ }
        const seenAt = raw === null ? NaN : Number(raw);
        began = Date.now();
        // A record from a clock that ran ahead would skip files written before it.
        const since = Number.isFinite(seenAt) && seenAt <= began ? seenAt : undefined;
        const ids = await listPersonWordsTasks(since);
        if (ids.length === 0) { record(); return; }
        left = new Set(ids);
        for (const id of ids) requeue(id);
      } catch (err) {
        log.memory.warn('search-v2: person words catch-up failed', { error: err instanceof Error ? err.message : String(err) });
      }
    },
    synced(taskIds) {
      if (!left) return;
      for (const id of taskIds) left.delete(id);
      if (left.size === 0) record();
    },
  };
}

/** A start refused for the index's lock goes again after this, doubling up to the second. */
const START_RETRY_FIRST_MS = 1_000;
const START_RETRY_MAX_MS = 30_000;

/**
 * startSearchV2Wiring, and while its open is refused for another connection's lock, again a moment
 * later until it starts (`started` is given it). The index's connection does not wait for the
 * lock (db.ts openSearchDb), and an open writes when a version changed (the stamps, a re-tokenize):
 * refused once at boot, the server ran with no search until its next restart (review of
 * 2026-12-16). Any other failure throws (the first try) or is logged (a later one), as before.
 * `cancel` stops a start still waiting (the server stops first).
 */
export function startSearchV2WiringWhenUnlocked(
  bus: EventBus,
  opts: SearchV2WiringOptions,
  started: (wiring: SearchV2Wiring) => void,
  delays: { firstMs?: number; maxMs?: number } = {},
): { cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  let waitMs = delays.firstMs ?? START_RETRY_FIRST_MS;
  const attempt = (first: boolean): void => {
    timer = null;
    if (cancelled) return;
    let wiring: SearchV2Wiring;
    try {
      wiring = startSearchV2Wiring(bus, opts);
    } catch (err) {
      if (!isSqliteBusy(err)) {
        if (first) throw err;
        log.memory.warn('search-v2 startup failed', { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (first) log.memory.warn('search-v2 startup: the index is locked by another connection, it starts once the lock frees', { error: err instanceof Error ? err.message : String(err) });
      timer = setTimeout(() => attempt(false), waitMs);
      timer.unref?.();
      waitMs = Math.min(waitMs * 2, delays.maxMs ?? START_RETRY_MAX_MS);
      return;
    }
    if (!first) log.memory.info('search-v2 startup: started once the lock freed');
    started(wiring);
  };
  attempt(true);
  return { cancel: () => { cancelled = true; if (timer) clearTimeout(timer); timer = null; } };
}

/**
 * Subscribe incremental sync to the event bus and schedule backfill + sweeps.
 * Caller (server startup) checks isSearchV2Enabled() first.
 */
export function startSearchV2Wiring(bus: EventBus, opts: SearchV2WiringOptions = {}): SearchV2Wiring {
  const index = getSearchV2Index();
  // Until the delayed pass below has run: a rebuild of the notes index leaves the files to it (first-pass.ts).
  setSearchFirstPassPending(true);
  // Read now, before anything subscribed below can write: the first pass builds an index that
  // STARTED empty (a first run, a version gate's wipe, a server on a copy of a data dir). Read
  // when that pass ran, FIRST_PASS_DELAY_MS later, one task or session event or one saved note in
  // between made the index "not empty": the pass then only swept the files, and the index never
  // got its tasks and sessions (2026-12-10).
  const startedEmpty = !index.hasDocs();
  const buildsAtStart = fullBuilds;
  // Asked here for the same reason: the first task written after the start is newer than the last stop.
  const newestAtStart = newestTaskDoc(index.db);
  // Only the process that runs the backfill takes the record: a one-shot
  // process opening the index must not consume the next server's floor.
  const snap = takeVectorPassSnapshot(index);
  // A stop of an earlier wiring in this process saved one: its writes are not this wiring's to
  // record (a record written while it runs would outlive a crash).
  vecPassSaved = false;
  // A gate that dropped the vectors (vectorsWiped) or emptied the index needs
  // the full walk; a floor from the old content means nothing then.
  const resumed = snap && !index.vectorsWiped && !startedEmpty ? snap : null;
  if (resumed) vectorPass.restore(resumed);

  const personWords = createPersonWordsCatchUp(index);
  // A sync refused during a late index build goes again when it ends, and logs nothing: the index
  // logs its refusals (onBeginBusy, one line a minute).
  const taskIntervalMs = opts.taskMinIntervalMs ?? TASK_REINDEX_MIN_INTERVAL_MS;
  const taskQueue: IncrementalQueue = createIncrementalQueue({
    debounceMs: DEBOUNCE_MS,
    minIntervalMs: taskIntervalMs,
    // The document's own time (its task's last change when it was synced), as for a session below.
    lastSyncedAt: (id) => index.getDoc('task', id)?.updatedAt,
    dispatch: async (ids) => { await syncOrAfterBuild(index, () => taskQueue, () => syncTasks(ids)); personWords.synced(ids); },
    onError: (err, retryInMs) => {
      if (err instanceof RefusedForLateIndexBuild) return;
      log.memory.warn('search-v2 task sync failed; retry scheduled', { error: err instanceof Error ? err.message : String(err), retryInMs });
    },
  });
  // His words filed in a task's chat are in its document (serializers.ts taskToDoc).
  // At once: someone wrote them, and looks for them.
  const requeue = (taskId: string) => taskQueue.enqueue(taskId, 'sync', { now: true });
  setTaskSearchRequeue(requeue);
  // A document indexed before it held his words takes them now. A file written while this server
  // ran was requeued by its own write (user-asks.ts), so a boot takes only the files written since
  // the last finished catch-up began: building a task's document runs its spelling pass, and every
  // boot (about 50 a day) rebuilt all 155 of them, a fifth of the first minute's work (2026-12-03).
  void personWords.begin(requeue);
  // Cooldown: an active session fires session:result every turn and each
  // flush re-reads its transcript tail.
  const sessionQueue: IncrementalQueue = createIncrementalQueue({
    debounceMs: DEBOUNCE_MS,
    minIntervalMs: SESSION_REEMBED_MIN_INTERVAL_MS,
    // The document's own time (its session's last change when it was synced): never later than
    // that sync, so a restart holds a session back no longer than one more sync would have.
    lastSyncedAt: (id) => index.getDoc('session', id)?.updatedAt,
    dispatch: (ids) => syncOrAfterBuild(index, () => sessionQueue, () => syncSessions(ids)),
    onError: (err, retryInMs) => {
      if (err instanceof RefusedForLateIndexBuild) return;
      log.memory.warn('search-v2 session sync failed; retry scheduled', { error: err instanceof Error ? err.message : String(err), retryInMs });
    },
  });

  const headChanged = createTaskHeadWatch((id) => index.getDoc('task', id));
  bus.subscribe('search-v2-task-sync', (event) => {
    if (event.name === EventNames.TASK_CREATED
      || event.name === EventNames.TASK_UPDATED
      || event.name === EventNames.TASK_COMPLETED) {
      const data = event.data as { task?: Task | null; taskIds?: string[]; by?: { kind?: string } };
      if (data.task?.id) {
        const now = event.name !== EventNames.TASK_UPDATED || data.by?.kind === 'person' || headChanged(data.task);
        taskQueue.enqueue(data.task.id, 'sync', { now });
      } else for (const taskId of data.taskIds ?? []) if (taskId) taskQueue.enqueue(taskId, 'sync', { now: true });
    } else if (event.name === EventNames.TASK_DELETED) {
      const taskId = (event.data as { task?: { id?: string } })?.task?.id;
      if (taskId) taskQueue.enqueue(taskId, 'delete');
    }
  }, { global: true, interest: ['task:created', 'task:updated', 'task:completed', 'task:deleted'] });

  bus.subscribe('search-v2-session-sync', (event) => {
    if (event.name === EventNames.SESSION_DELETED) {
      for (const sessionId of (event.data as { sessionIds?: string[] })?.sessionIds ?? []) {
        sessionQueue.enqueue(sessionId, 'delete');
      }
    } else if (event.name === EventNames.SESSION_STARTED
      || event.name === EventNames.SESSION_CONTENT_UPDATED
      || event.name === EventNames.SESSION_RESULT
      || event.name === EventNames.SESSION_ERROR) {
      const sessionId = (event.data as { sessionId?: string })?.sessionId;
      if (sessionId) sessionQueue.enqueue(sessionId, 'sync');
    }
  }, {
    global: true,
    interest: ['session:started', 'session:content-updated', 'session:deleted', 'session:result', 'session:error'],
  });

  // Threads (experiment threads_search): a node's sync after each write of its threads, into the
  // thread index (thread-search-index.ts), never this one; their vectors at the end of each pass below.
  const threads = startThreadIndexing(bus);
  const sweepThreads = (force: boolean) => threads.sweep(force).then((c) => {
    if (c.written || c.removed) log.memory.info('search-v2 thread sweep', { ...c, force });
  });

  // Backfill when empty (first run / version-gate wipe); otherwise just sweep
  // files. Delayed off the startup critical path.
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let vecTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  // Vector backfill: paced batches so a fresh index (~12k docs) embeds over
  // minutes of idle capacity, never in one event-loop-adjacent burst. The
  // heavy work happens in the embed worker process; the host side rides the
  // keyset cursor (one index walk per DRAIN, not a full table scan per batch
  // — the batches run on the production server's one event loop). A fresh
  // pass (cursor null) starts after each drain: upsert() drops a changed
  // doc's vectors, so the periodic pass re-embeds whatever went missing.
  //
  // Which docs a pass asks about is the planner's call (createVectorPassPlanner
  // above). Steady state — everything already vectorized — used to cost a full
  // anti-join scan of `doc` per batch: 590-1006 ms of blocked event loop on the
  // real 11,894-doc index, twice per cycle, and growing with the doc count. The
  // planner hands the walk a floor an earlier drained pass already cleared, so
  // the same question becomes a range seek over the tail of doc_updated_id
  // (measured 0.05 ms). The whole table is still walked once an hour, chunked
  // into scanLimit-bounded steps, because that is the only thing that catches a
  // doc whose vectors vanished without its timestamp moving.
  // Load-aware pacing (2026-08-27, user request): the fixed 100ms pause had
  // two failure modes — an idle machine still dawdled through the ~12k-doc
  // backfill for hours, and a busy one still had CPU stolen from live work.
  // Sample real CPU busy-time deltas between batches (os.cpus() times, NOT
  // loadavg — wedged blocked processes inflate load average while the CPU
  // sits idle) and scale the inter-batch pause: idle → near-continuous,
  // busy → longer, never long (backfill-pacing.ts batchPauseMs). The busy fraction INCLUDES our own embed worker, so
  // the thresholds leave headroom by construction: full-speed embedding costs
  // ~2-3 cores, which keeps us under the 0.55 tier on an otherwise-idle box,
  // and anything pushing past it is someone else's work we yield to.
  let lastCpuSample = os.cpus();
  const cpuBusyFraction = (): number => {
    const now = os.cpus();
    let busy = 0;
    let total = 0;
    for (let i = 0; i < now.length && i < lastCpuSample.length; i++) {
      const a = lastCpuSample[i].times;
      const b = now[i].times;
      const idle = b.idle - a.idle;
      const all = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + idle;
      busy += all - idle;
      total += all;
    }
    lastCpuSample = now;
    return total > 0 ? busy / total : 0;
  };
  /** When the last backfill call that ran inference ended, the thread batches' included (none yet: the start). */
  let lastInferenceAt = Date.now();
  /** The passage worker may be up: a call ran inference here since it was last given back. */
  let passageWorkerUp = false;
  /** How long the next call still waits for the person at work (backfill-pacing.ts); the passage
   *  worker is given back for that time. Memory pressure keeps its own minute: the call goes on,
   *  holds, and its pause is that minute. */
  const personWaitMs = (): number => {
    if (memoryPressureShedding()) return 0;
    const now = Date.now();
    // A clock that went back: the gap counts from now, never from a batch "in the future".
    if (lastInferenceAt > now) lastInferenceAt = now;
    const wait = personActiveWaitMs(now, lastUserActivity(), lastInferenceAt);
    if (wait > 0 && passageWorkerUp) {
      passageWorkerUp = false;
      log.memory.info('search-v2 vector backfill waits: the person is at work', { passEmbedded: vecTotal });
      void index.releasePassageWorker().catch(() => { /* already gone */ });
    }
    return wait;
  };
  /** The thread batches' pacing (thread-index.ts ThreadBackfillPace): the walk's own pause, and the
   *  person's gap counts their inference as the walk's. */
  const threadPace = (last: BackfillVectorsResult | null): number => {
    if (last === null) return personWaitMs();
    if (ranHere(last)) { lastInferenceAt = Date.now(); passageWorkerUp = true; }
    return vecBatchPauseMs(last);
  };
  /** `last`: the batch before the pause (none: before the first). */
  const vecBatchPauseMs = (last?: BackfillVectorsResult): number => {
    // A follower embeds this index's passages: a batch costs this machine a request and a few row
    // writes, so neither its memory nor its CPU holds the walk; the follower's own pace does
    // (search-embed-leader.ts). A batch this machine ran part of (docs kept off the followers, the
    // threads) is paced as before.
    if (index.elsewhere().passages && !(last && ranHere(last))) return last?.yielded === 'busy' ? ELSEWHERE_BUSY_PAUSE_MS : ELSEWHERE_BATCH_PAUSE_MS;
    // Memory pressure: the model is released (below) and the walk holds its
    // place; look again in a minute instead of spinning on a suspended worker.
    if (memoryPressureShedding()) return 60_000;
    // The model library is not on this machine yet (a component the person has
    // not turned on): the walk holds its place, so a minute, not a 25 ms spin.
    if (resolveComponent('embedding') === null) return 60_000;
    return batchPauseMs({
      busy: cpuBusyFraction(), free: os.freemem() / os.totalmem(), cores: os.cpus().length, platform: process.platform, forQuery: last?.yielded === 'query',
    });
  };
  let vecTotal = 0;
  let vecCursor: MissingVecCursor | null = null;
  // Two-phase walk: cheap docs first, multi-passage whales after. In updated_at
  // order alone, ten thousand chunked sessions (minutes of inference each batch)
  // starved two thousand one-vector notes for a DAY — the cheap 95% of search
  // quality was hostage to the expensive tail.
  //
  // The split is on BODY LENGTH, not kind: every kind is chunked now, so a kind
  // split would exclude nothing and silently collapse this back to one phase.
  // The bound matches chunk.ts's per-passage character ceiling, so the light
  // phase is exactly "docs whose body fits one or two passages".
  let vecPhase: 'light' | 'all' = 'light';
  /** Floor for the pass in flight. Both phases of one pass share it. */
  let vecFloor: number | null = null;
  let vecScanned = 0;
  /** Docs this pass went past that still wait for their vectors (kept off every follower that answers). */
  let vecWaiting = 0;
  /** Docs this pass went past because they still change (settle.ts), by id: a batch that stopped early
   *  meets them again, and so does the second phase. */
  const vecSettling = new Set<number>();
  /** A pass is in flight. Tracked on its own: a yielded batch hands back a
   *  null cursor in the light phase too, and that is not a new pass. */
  let vecPassOpen = false;
  /** Docs that rested since the pass went past them, between its batches. */
  const restedWalk = createRestedWalk();
  // The full pass the last process was walking: this one walks on from its cursor.
  if (resumed?.pass) {
    vectorPass.resumePass(resumed.pass);
    restedWalk.passBegan(Date.now(), true);
    vecPassOpen = true;
    vecPhase = resumed.pass.phase;
    vecCursor = resumed.pass.cursor;
  }
  /** The pass stopped short (an error, or an embed worker that is not
   *  working): its range was not cleared, so its floor stays unearned and the
   *  docs it was told about go back on the next pass's account. The next try
   *  is a sweep interval away, so a dead worker never spins the walk. */
  const abortPass = () => {
    // The planner keeps a cut full pass's cursor (passProgress): this process begins its next pass
    // anew, and a stop before that hands the cursor on, which loses nothing either way (the rows
    // above it were walked, and writes since are the next pass's).
    vectorPass.passAborted();
    vecPassOpen = false;
    vecTotal = 0;
    vecCursor = null;
    vecPhase = 'light';
    void index.releasePassageWorker().catch(() => { /* already gone */ });
    scheduleVectorBackfill(FILE_SWEEP_INTERVAL_MS);
  };
  const scheduleVectorBackfill = (delayMs: number) => {
    if (stopped) return;
    vecTimer = setTimeout(() => {
      void (async () => {
        try {
          // The person is at work: no call until he is away.
          const forPerson = personWaitMs();
          // A follower that embeds for this machine is no load on it: the walk goes on with its help
          // alone, past the docs it may not read (`waiting`).
          const notHere = forPerson > 0 && index.elsewhere().passages;
          if (forPerson > 0 && !notHere) {
            scheduleVectorBackfill(forPerson);
            return;
          }
          if (!vecPassOpen) {
            vecFloor = vectorPass.beginPass();
            restedWalk.passBegan(Date.now());
            vecScanned = 0;
            vecSettling.clear();
            vecPassOpen = true;
          }
          const batchStartedAt = performance.now();
          const rested = restedWalk.next(Date.now(), vectorPass.state().startedAt);
          // It goes past every doc that still changes again, and counts them anew.
          if (rested?.opened) vecSettling.clear();
          const result = await index.backfillVectors({
            batchDocs: 16, cursor: rested ? rested.cursor : vecCursor,
            maxNoteChars: !rested && vecPhase === 'light' ? LIGHT_PHASE_MAX_NOTE_CHARS : undefined,
            minUpdatedAt: (rested ? rested.floor : vecFloor) ?? undefined,
            scanLimit: MISSING_VEC_SCAN_LIMIT,
            budgetMs: VEC_BATCH_BUDGET_MS,
            ...(notHere ? { notHere } : {}),
            stillChanging: (doc) => docStillChanging(doc, Date.now()),
          });
          const { embedded, drained, cursor, scanned } = result;
          const tookMs = performance.now() - batchStartedAt;
          // Only an inference on this machine is felt by the person at work on it.
          if (ranHere(result)) { lastInferenceAt = Date.now(); passageWorkerUp = true; }
          // Docs passed over (no machine that embeds now may read them): the next pass reaches down to them.
          if (result.waiting) {
            vectorPass.observeUpsert(result.waiting.lowestUpdatedAt);
            vecWaiting += result.waiting.docs;
          }
          // The same for the docs that still change.
          if (result.settling) {
            vectorPass.observeUpsert(result.settling.lowestUpdatedAt);
            for (const id of result.settling.ids) vecSettling.add(id);
          }
          const totalBefore = vecTotal;
          if (rested) {
            restedWalk.went(Date.now(), drained, cursor, tookMs);
          } else {
            restedWalk.passRan(tookMs);
            vecCursor = cursor;
            // Where a stop now would hand the walk on from (the light phase drained: the whole phase).
            if (drained && vecPhase === 'light') vectorPass.passProgress('all', null);
            else if (!drained) vectorPass.passProgress(vecPhase, cursor);
          }
          vecTotal += embedded;
          vecScanned += scanned ?? 0;
          const batchLine = backfillBatchLogFields(result, tookMs, {
            phase: rested ? 'rested' : vecPhase, passEmbedded: vecTotal, fullPass: vecFloor === null, fullWhy: vectorPass.state().fullWhy,
            settling: vecSettling.size,
          });
          if (batchLine) {
            // What the upserts since the last line did to vectors (reused at the write, laid out,
            // left to this backfill, and how many of the `compared` passages kept their text: `same`):
            // the batch's own `spares` count only what it placed itself.
            const upserts = index.takeUpsertVectorCounts();
            log.memory.info('search-v2 vector backfill batch', Object.keys(upserts).length ? { ...batchLine, upserts } : batchLine);
          }
          // No doc was blamed (the index logged why); try again later.
          if (result.stalled) {
            abortPass();
            return;
          }
          if (drained && !rested) {
            if (vecPhase === 'light') {
              // Short bodies done — move straight on to the whales.
              vecPhase = 'all';
              vecCursor = null;
              scheduleVectorBackfill(vecBatchPauseMs(result));
              return;
            }
            const full = vecFloor === null;
            const fullWhy = vectorPass.state().fullWhy;
            vectorPass.passDrained();
            vecPassOpen = false;
            if (vecTotal > 0 || full) {
              log.memory.info('search-v2 vector backfill drained', {
                embedded: vecTotal, docsScanned: vecScanned, fullPass: full, ...(full && fullWhy ? { fullWhy } : {}),
                ...(vecWaiting > 0 ? { waiting: vecWaiting } : {}),
                ...(vecSettling.size > 0 ? { settling: vecSettling.size } : {}),
              });
            }
            vecWaiting = 0;
            vecTotal = 0;
            vecCursor = null; // next pass starts fresh (floor decided by the planner)
            vecPhase = 'light';
            // Threads (an index of their own, borrowing this model) take the end of the pass, at
            // this walk's pacing, so the passage worker is released once for both.
            try {
              // They are embedded here only: beside the person they wait for a later pass.
              const t = notHere ? { embedded: 0 } : await threads.backfill(threadPace);
              if (t.embedded) log.memory.info('search-v2 thread vector backfill', { ...t });
            } catch (err) {
              log.memory.warn('search-v2 thread vector backfill failed', { error: err instanceof Error ? err.message : String(err) });
            }
            // The next pass is FILE_SWEEP_INTERVAL_MS away: give the passage
            // worker's model copy back now rather than after its 5 min idle
            // timer (passes run every ~10 min, so it used to stay half the time).
            void index.releasePassageWorker().catch(() => { /* already gone */ });
            scheduleVectorBackfill(FILE_SWEEP_INTERVAL_MS);
            return;
          }
          if (crossedProgressMilestone(totalBefore, vecTotal)) {
            log.memory.info('search-v2 vector backfill progress', { embedded: vecTotal });
          }
          scheduleVectorBackfill(vecBatchPauseMs(result));
        } catch (err) {
          log.memory.warn('search-v2 vector backfill failed — retrying next sweep interval', {
            error: err instanceof Error ? err.message : String(err),
          });
          abortPass();
        }
      })();
    }, delayMs);
    vecTimer.unref?.();
  };

  // Memory pressure: give the embedding model back (measured +2.2 GB of
  // footprint per worker lane on the default model, the largest thing this
  // server keeps; each lane is a child process, so a stop returns all of it).
  // Search ranks by keyword, or by a cached query vector, until the kernel
  // reads normal again for a while (memory-pressure.ts); the model reloads on
  // the next query.
  const unsubscribePressure = onMemoryPressureChange((shedding, level) => {
    // Keyword only (an isolated server, or opted out): no model to give back.
    if (stopped || !currentSemanticLaneDecision().on) return;
    if (shedding) {
      void index.suspendEmbedder().then(() => {
        log.memory.warn('search-v2: embedding model released under memory pressure', { level });
        // A follower that embeds the queries meanwhile loads its model now, not at the first search.
        void index.warmQueryWorker(FOLLOWER_WARM_WAIT_MS).catch(() => { /* the first search asks again */ });
      }).catch(() => { /* suspend never throws; a dispose race is fine */ });
    } else {
      index.resumeEmbedder();
      log.memory.info('search-v2: embedding model may load again (memory pressure cleared)');
    }
  });

  let firstPassRun: Promise<void> | null = null;
  const firstPass = (): Promise<void> => {
    if (backfillTimer) clearTimeout(backfillTimer);
    // A stopped wiring starts no first pass: what it leaves running (a sweep timer, a vector pass) would outlive it.
    if (stopped) return firstPassRun ?? Promise.resolve();
    if (!firstPassRun) firstPassRun = (async () => {
      // A manual rebuild under way, or finished since the start, is the full build already.
      const builtMeanwhile = backfillState.running || fullBuilds !== buildsAtStart;
      let builtNow = builtMeanwhile;
      try {
        try {
          backfillState.running = true;
          backfillState.error = null;
          // Empty now, or empty when this wiring started: the few documents written in the delay (an
          // event, a saved note) are no build. Until 2026-12-10 one such document sent this pass to
          // the file sweep, and the index never got its tasks and sessions. rebuildAll reads every
          // source again, those few included; an index that started empty has no vectors to keep.
          if (!builtMeanwhile && (startedEmpty || !index.hasDocs())) {
            log.memory.info('search-v2 backfill starting (empty index)', { startedEmpty });
            const t0 = Date.now();
            const { inserted } = await index.rebuildAll(iterateAllDocs({ fileNamesOf: (sid) => ledgerNamesOf(index, sid) }));
            fullBuilds++;
            builtNow = true;
            await requeuePersonWordsTasks();
            // Same reason as rebuildSearchIndex: docs came back with their own
            // timestamps and zero vectors, so the first pass must walk everything.
            vectorPass.requireFullPass();
            log.memory.info('search-v2 backfill complete', { inserted, ms: Date.now() - t0 });
          } else {
            const swept = await sweepSearchV2Files();
            if (swept.changed || swept.removed) {
              log.memory.info('search-v2 file sweep', swept);
            }
          }
        } catch (err) {
          backfillState.error = err instanceof Error ? err.message : String(err);
          log.memory.warn('search-v2 backfill/sweep failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        try {
          // Unless marked now, each goes when the cooldown its document's time opened is over.
          if (!builtNow && !stopped) for (const { id, now } of await tasksLeftWaiting(index.db, await taskStoreSnapshot(), newestAtStart, taskIntervalMs)) taskQueue.enqueue(id, 'sync', { now });
        } catch (err) {
          log.memory.warn('search-v2: the tasks left waiting at the last stop were not read', { error: err instanceof Error ? err.message : String(err) });
        }
        // Each of these runs whatever became of the build or sweep above: a sweep that failed
        // (another connection's lock past the index's close, a full disk) cost this process its ledger
        // walk until 2026-12-15, and the thread index its first sweep.
        try {
          // The thread index takes every thread now (switch on) or is deleted (off).
          await sweepThreads(true);
        } catch (err) {
          log.memory.warn('search-v2 thread sweep failed', { error: err instanceof Error ? err.message : String(err) });
        }
        try {
          // Every session's whole transcript once, for the files it touched: its body keeps only the end.
          if (!stopped && !ledgerWalk) {
            const walkRow = (s: Readonly<WalkSession>): WalkSession => ({ claudeSessionId: s.claudeSessionId, host: s.host, cwd: s.cwd, lastActiveAt: s.lastActiveAt, startedAt: s.startedAt });
            ledgerWalk = createLedgerWalk({
              index: () => getSearchV2Index(),
              // The fields a read needs, off the store's own rows (no copy of every record).
              sessions: async () => (await sessionStoreView()).map(walkRow),
              sessionOf: async (sid) => { const [s] = await listSessionsForTasks(new Set(), new Set([sid])); return s ? walkRow(s) : null; },
              indexed: (sid) => getSearchV2Index().db.prepare(`SELECT 1 FROM doc WHERE kind = 'session' AND ref = ?`).get(sid) !== undefined,
              resync: (sid) => sessionQueue.enqueue(sid, 'sync'),
              pauseMs: () => (memoryPressureShedding() ? 60_000 : 1_000),
            });
          }
        } catch (err) {
          log.memory.warn('search-v2 ledger walk failed to start', { error: err instanceof Error ? err.message : String(err) });
        }
      } finally {
        backfillState.running = false;
        setSearchFirstPassPending(false);
      }
      // Stopped while it ran (a server shutting down mid-build): no sweep timer and no vector pass outlive it.
      if (stopped) return;
      sweepTimer = setInterval(() => {
        void sweepSearchV2Files().then(() => sweepThreads(false)).catch((err) => {
          log.memory.warn('search-v2 file sweep failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }, FILE_SWEEP_INTERVAL_MS);
      sweepTimer.unref?.();
      scheduleVectorBackfill(firstVectorPassDelayMs(builtNow, vecBatchPauseMs()));
    })();
    return firstPassRun;
  };
  const firstPassDelayMs = opts.firstPassDelayMs === undefined ? FIRST_PASS_DELAY_MS : opts.firstPassDelayMs;
  const backfillTimer = firstPassDelayMs === null ? null : setTimeout(() => { void firstPass(); }, firstPassDelayMs);
  backfillTimer?.unref?.();

  return {
    firstPass,
    async stop() {
      stopped = true;
      setSearchFirstPassPending(false);
      unsubscribePressure();
      vectorPass.passAborted(); // a half-walked pass earns no floor
      if (backfillTimer) clearTimeout(backfillTimer);
      ledgerWalk?.stop();
      ledgerWalk = null;
      if (vecTimer) clearTimeout(vecTimer);
      if (sweepTimer) clearInterval(sweepTimer);
      clearTaskSearchRequeue(requeue);
      bus.unsubscribe('search-v2-task-sync');
      bus.unsubscribe('search-v2-session-sync');
      // Hand the floor to the next process, so a deploy does not cost a full walk. Before the
      // queues' last syncs, which can outlast the server's budget for this step: each of them
      // writes the record again (noteUpserted).
      if (handle === index && handleEmbeds) {
        try { saveVectorPassSnapshot(index, vectorPass); } catch { /* index closed */ }
      }
      await Promise.all([taskQueue.stop(), sessionQueue.stop(), threads.stop()]);
      // The server exits right after this: an embed run still in flight would
      // abort it (libc++abi, exit 134), so wait for the workers to finish and go.
      await handle?.stopEmbedder();
    },
  };
}
