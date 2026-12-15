/**
 * Full search-index build: walk all five doc sources and feed the hybrid-search
 * core. Used by the eval runner (temp-dir builds against live data) and by the
 * one-time backfill when the v2 index first appears on a host.
 *
 * NEVER pointed at the production search.sqlite by the eval runner — callers
 * pass an explicit dbPath.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  createSearchIndex,
  type Doc,
  type IndexStats,
  type LogFn,
  type SearchIndex,
} from '../../lib/hybrid-search/index.js';
import { GLOBAL_SKILLS_DIR, MEMORY_DIR } from '../../constants.js';
import { notesRoot } from '../notes/note-paths.js';
import { searchableNote } from '../notes/vault-files.js';
import { disconnectAllDaemons } from '../../providers/daemon-connection.js';
import { closeDb as closeSessionDb } from '../session-db.js';
import { listTasks, listTasksByIds } from '../task-manager.js';
import { requeueTaskSearch } from './task-requeue.js';
import { closeDb as closeTaskDb } from '../task-db.js';
import { listSessions } from '../session-tracker.js';
import { readSessionHistoryTail } from '../session-history.js';
import { buildIndexedContent } from '../session-content-indexer.js';
import { viaJudgingHost } from '../sessions/host-history-reads.js';
import { markdownToDoc, sessionToDoc, taskToDoc } from './serializers.js';
import type { SessionRecord, Task } from '../types.js';

export interface BuildOptions {
  dbPath: string;
  /** Read session JSONL bodies (the expensive part). Default true; the eval
   *  runner and tests can turn it off for metadata-only speed. */
  includeSessionContent?: boolean;
  /** Parallel session-content reads. Default 8. */
  concurrency?: number;
  /** Local-only tail read budget per session. */
  sessionTailBytes?: number;
  logger?: LogFn;
  onProgress?: (done: number, total: number, stage: string) => void;
}

export interface BuildResult {
  stats: IndexStats;
  inserted: number;
  ms: number;
}

const SESSION_CONTENT_TIMEOUT_MS = 20_000;

async function* walkMarkdown(root: string): AsyncGenerator<{ absPath: string; mtimeMs: number }> {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return; // missing root = empty kind
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      yield* walkMarkdown(absPath);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      try {
        const stat = await fsp.stat(absPath);
        yield { absPath, mtimeMs: stat.mtimeMs };
      } catch {
        // deleted mid-walk
      }
    }
  }
}

async function fileDoc(
  kind: 'memory' | 'note' | 'skill',
  absPath: string,
  mtimeMs: number,
): Promise<Doc | null> {
  try {
    const raw = await fsp.readFile(absPath, 'utf8');
    return markdownToDoc(kind, absPath, raw, mtimeMs);
  } catch {
    return null;
  }
}

/** Notes vault excludes global-notes.md (matches the old QMD collection). */

export function readSessionBody(
  session: SessionRecord,
  tailBytes?: number,
): Promise<{ body: string | null; commitShas?: string[] }> {
  // A session its host judges: the host reads and parses it and answers the text only.
  return viaJudgingHost(session.claudeSessionId, session.host, 'readSessionBody', [tailBytes], () => readSessionBodyHere(session, tailBytes));
}

async function readSessionBodyHere(
  session: SessionRecord,
  tailBytes?: number,
): Promise<{ body: string | null; commitShas?: string[] }> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const messages = await Promise.race([
      readSessionHistoryTail(
        session.claudeSessionId,
        session.cwd,
        session.host,
        session.outputFile,
        tailBytes,
      ),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('content read timeout')),
          SESSION_CONTENT_TIMEOUT_MS,
        );
      }),
    ]);
    if (!messages || messages.length === 0) return { body: null };
    const { body, commitShas } = buildIndexedContent(messages);
    return { body: body || null, commitShas };
  } catch {
    return { body: null };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** More calls for a text whose new words one call does not all count (stored-typos.ts STORED_COUNT_MAX_WORDS). */
const SPELLING_MORE_CALLS = 3;

/**
 * The common spellings of the words he mistyped in `words`, so a search spelled right finds what
 * he typed wrong ("permission" for his "permisison"). He types fast; the query side fixes only its
 * own typos.
 */
export async function spellingFixesOf(index: SearchIndex, words: string): Promise<string[]> {
  return (await spellingFixesWithState(index, words)).fixes;
}

/** spellingFixesOf, and whether every word was judged (false: a read failed or did not finish). */
async function spellingFixesWithState(index: SearchIndex, words: string): Promise<{ fixes: string[]; complete: boolean }> {
  if (!words) return { fixes: [], complete: true };
  // Its vocabulary reads run in a worker (stored-typos.ts), off the loop: a cold look at one text took up
  // to 0.7 s on his index (2026-11-19), and its slices on the loop still held it 1.5 s (2026-12-12).
  let result = await index.spellingCorrections(words);
  // A text with more new words than one call counts is judged over a few calls; a call that judged
  // nothing (a failed read) ends it.
  for (let i = 0; i < SPELLING_MORE_CALLS && !result.complete && result.learned > 0; i++) result = await index.spellingCorrections(words);
  return result;
}

/**
 * A task whose spelling lookup did not finish is indexed without its new fixes, and synced again
 * later: after 1, then 5, then 30 minutes, then left to its next write. Bounded: at most
 * SPELLING_RETRY_MAX_TASKS retries wait at once. A retry that fired keeps only its count (for the
 * next delay), and is forgotten an hour after: a task deleted meanwhile, or a process where no
 * queue takes the requeue (a follower's copy), never syncs again to clear it (review of 2026-12-12).
 */
const SPELLING_RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000];
const SPELLING_RETRY_MAX_TASKS = 1_000;
const SPELLING_RETRY_FORGET_MS = 60 * 60_000;
const spellingRetries = new Map<string, { tries: number; at: number; timer: ReturnType<typeof setTimeout> | null }>();
let spellingRetriesWaiting = 0;

function retrySpellingLater(taskId: string): void {
  const now = Date.now();
  const had = spellingRetries.get(taskId);
  clearRetry(taskId);
  const tries = (had && now - had.at < SPELLING_RETRY_FORGET_MS ? had.tries : 0) + 1;
  if (tries > SPELLING_RETRY_MS.length || spellingRetriesWaiting >= SPELLING_RETRY_MAX_TASKS) return;
  const entry: { tries: number; at: number; timer: ReturnType<typeof setTimeout> | null } = { tries, at: now, timer: null };
  entry.timer = setTimeout(() => {
    entry.timer = null;
    spellingRetriesWaiting--;
    requeueTaskSearch(taskId);
  }, SPELLING_RETRY_MS[tries - 1]);
  entry.timer.unref?.();
  spellingRetriesWaiting++;
  spellingRetries.set(taskId, entry);
  // The fired ones past their hour.
  if (spellingRetries.size > SPELLING_RETRY_MAX_TASKS) {
    for (const [id, r] of spellingRetries) if (!r.timer && now - r.at >= SPELLING_RETRY_FORGET_MS) spellingRetries.delete(id);
  }
}

function clearRetry(taskId: string): void {
  const had = spellingRetries.get(taskId);
  if (!had) return;
  if (had.timer) { clearTimeout(had.timer); spellingRetriesWaiting--; }
  spellingRetries.delete(taskId);
}

/** Tests: the retries known (waiting or fired within the hour), and how many wait. */
export function _spellingRetriesForTesting(): { known: number; waiting: number } {
  return { known: spellingRetries.size, waiting: spellingRetriesWaiting };
}

/** Tests: forget the scheduled spelling retries. */
export function _resetSpellingRetriesForTesting(): void {
  for (const id of [...spellingRetries.keys()]) clearRetry(id);
}

/** The task's document as every writer indexes it: with his words and their right spellings. */
export async function taskDocForIndex(index: SearchIndex, task: Task): Promise<Doc | null> {
  const { readPersonWords } = await import('../sessions/user-asks.js');
  const words = await readPersonWords(task.id);
  const { fixes, complete } = await spellingFixesWithState(index, words);
  if (!complete) retrySpellingLater(task.id);
  else clearRetry(task.id);
  return taskToDoc(task, words, fixes);
}

/**
 * A full build writes the tasks before the rest of the vocabulary is in, so his typos found no
 * right spelling then: write the tasks he wrote in once more, now that everything is indexed.
 * Each task is read after its spelling lookup (which awaits a worker, stored-typos.ts) and right
 * before its write, with nothing awaited between: a task edited while the pass ran is written as
 * edited. The pass used to clone every task first and write each from that copy, so an edit made
 * meanwhile was overwritten in the index until the task's next write.
 */
export async function refixPersonWords(index: SearchIndex, upsert: (doc: Doc) => void = (doc) => index.upsert(doc)): Promise<number> {
  const asks = await import('../sessions/user-asks.js');
  const wanted = new Set(await asks.listPersonWordsTasks());
  if (wanted.size === 0) return 0;
  let written = 0;
  for (const id of wanted) {
    const words = await asks.readPersonWords(id);
    const fixes = await spellingFixesOf(index, words);
    // By its exact id: getTask also answers a prefix of one.
    const [task] = await listTasksByIds([id]);
    if (!task || task.id !== id) continue; // gone meanwhile
    const doc = taskToDoc(task, words, fixes);
    if (doc) { upsert(doc); written++; }
  }
  return written;
}

/**
 * Stream every indexable doc. Session content reads (the slow part) run in
 * bounded-parallel chunks, and docs are YIELDED rather than collected — the
 * first full-corpus build held 3.2 GB RSS when everything sat in one array.
 */
export async function* iterateAllDocs(options: {
  includeSessionContent?: boolean;
  concurrency?: number;
  sessionTailBytes?: number;
  onProgress?: BuildOptions['onProgress'];
  /** The file names kept for a session (search/session-ledger.ts): a rebuild keeps them. */
  fileNamesOf?: (sessionId: string) => string[];
}): AsyncGenerator<Doc> {
  const onProgress = options.onProgress ?? (() => {});

  const tasks = await listTasks();
  const taskById = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  const personWords = await (await import('../sessions/user-asks.js')).readAllPersonWords();
  let taskCount = 0;
  for (const task of tasks) {
    const doc = taskToDoc(task, personWords.get(task.id));
    if (doc) { taskCount++; yield doc; }
  }
  onProgress(taskCount, taskCount, 'tasks');

  const sessions = await listSessions();
  const indexable = sessions.filter((s) => Boolean(s.claudeSessionId));
  const chunkSize = Math.max(1, options.concurrency ?? 8);
  for (let i = 0; i < indexable.length; i += chunkSize) {
    const chunk = indexable.slice(i, i + chunkSize);
    const docs = await Promise.all(chunk.map(async (session) => {
      const linkedTask = session.taskId ? taskById.get(session.taskId) : undefined;
      const content = options.includeSessionContent === false
        ? { body: null as string | null }
        : await readSessionBody(session, options.sessionTailBytes);
      return sessionToDoc({
        session,
        task: linkedTask,
        body: content.body,
        commitShas: (content as { commitShas?: string[] }).commitShas,
        fileNames: options.fileNamesOf?.(session.claudeSessionId),
      });
    }));
    for (const doc of docs) if (doc) yield doc;
    if ((i / chunkSize) % 25 === 0) onProgress(i, indexable.length, 'sessions');
  }

  for (const [kind, root, filter] of [
    ['memory', MEMORY_DIR, () => true],
    ['note', notesRoot(), searchableNote],
    ['skill', GLOBAL_SKILLS_DIR, () => true],
  ] as Array<['memory' | 'note' | 'skill', string, (p: string) => boolean]>) {
    let count = 0;
    for await (const file of walkMarkdown(root)) {
      if (!filter(file.absPath)) continue;
      const doc = await fileDoc(kind, file.absPath, file.mtimeMs);
      if (doc) { count++; yield doc; }
    }
    onProgress(count, count, kind);
  }
}

/**
 * A whole rebuild (started by hand, or an index file that was lost) reads every session's body
 * through readSessionBody, archived sessions included (24,315 of them, about 3.5 GB plain, on the
 * machine that showed it). It restores none of them: the process manager's file commands answer an
 * archived session's bytes straight from its archive (transcript-read-through.ts), so nothing
 * comes back to disk, for a rebuild or for a sync of one changed session. 2026-12-14, earlier the
 * same day, this cost was kept on purpose because three ways to skip archived bodies each either
 * showed a person "session not found" on an old session or lost history on a resume; reading
 * through answers the real content instead, so that decision is reversed. A body only remote
 * storage holds is read into memory from there (at most 16 MB compressed; a larger one, or a
 * storage out of reach, leaves that session's body out of the index until it is read again).
 */
export async function buildFullSearchIndex(options: BuildOptions): Promise<BuildResult> {
  const t0 = performance.now();
  const index = createSearchIndex({ dbPath: options.dbPath, logger: options.logger });
  try {
    const { ledgerNamesOf } = await import('./session-ledger.js');
    const { inserted } = await index.rebuildAll(iterateAllDocs({ ...options, fileNamesOf: (sid) => ledgerNamesOf(index, sid) }));
    await refixPersonWords(index);
    return {
      stats: index.stats(),
      inserted,
      ms: Math.round(performance.now() - t0),
    };
  } finally {
    // This entry point owns a standalone full build. Release production source
    // handles before the process returns so a completed backfill cannot block
    // the next server startup.
    closeTaskDb();
    closeSessionDb();
    try {
      index.close();
    } finally {
      disconnectAllDaemons();
    }
  }
}
