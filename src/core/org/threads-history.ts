/**
 * What a node's threads were at an earlier time, read only: the versions of org/threads/<node>.json in a git repository
 * (the data folder's own, or one a caller names), and any copy read the same way. For the repairs of what an older
 * release lost (thread-merged-lost.ts, thread-questions-lost.ts). One version in memory at a time.
 */
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { execFile } from '../../lib/spawn-off-thread.js';
import { readCopy } from './thread-copies-file.js';
import { isRaw, type Raw } from './thread-one-shape.js';

const run = promisify(execFile);
const GIT_MS = 60_000, LOG_MAX = 8 * 1024 * 1024, SHOW_MAX = 128 * 1024 * 1024;
/** A version may be committed a moment after the write it holds. */
export const COMMIT_LATE_MS = 2 * 60_000;

/** The threads of a node's file as stored. */
export const threadsOf = (stored: unknown): Raw[] => { const t = (stored as { threads?: unknown } | null)?.threads; return Array.isArray(t) ? t.filter(isRaw) : []; };

/** A named repository's own config never runs a program here (a signature check), nor fetches what it lacks. */
const git = async (cwd: string, args: string[], maxBuffer: number): Promise<string | null> => {
  try { return String((await run('git', args, { cwd, timeout: GIT_MS, maxBuffer, encoding: 'utf-8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'log.showSignature', GIT_CONFIG_VALUE_0: 'false' } })).stdout); } catch { return null; }
};
/** Only a repository of its own, bare or not: one the folder merely stands in holds nobody's threads. */
async function hasHistory(folder: string): Promise<boolean> {
  const top = (await git(folder, ['rev-parse', '--show-toplevel'], LOG_MAX))?.trim() ?? (await git(folder, ['rev-parse', '--absolute-git-dir'], LOG_MAX))?.trim();
  if (!top) return false;
  const [a, b] = await Promise.all([top, folder].map((p) => fs.realpath(p).catch(() => p)));
  return a === b;
}

export interface HistoryCounts { here: boolean; logs: number; versions: number; failed: number }
type ById = Map<unknown, Raw>;
export interface ThreadsHistory {
  counts: HistoryCounts;
  /** Every version of the node's file, the newest first. */
  versionsOf(node: string): Promise<ReadonlyArray<{ sha: string; at: number }>>;
  /** The node's threads by id, as in its version `sha`. */
  threadsAt(node: string, sha: string): Promise<ById>;
  /** The same of a copy on the disk. */
  threadsIn(file: string): Promise<ById>;
  /** The lists of versions read so far are let go. */
  forget(): void;
}

export async function threadsHistory(folder: string): Promise<ThreadsHistory> {
  const counts: HistoryCounts = { here: await hasHistory(folder), logs: 0, versions: 0, failed: 0 };
  const logs = new Map<string, Array<{ sha: string; at: number }>>();
  let held: { key: string; threads: ById } | null = null;
  const read = async (key: string, text: () => Promise<string | null>): Promise<ById> => {
    if (held?.key === key) return held.threads;
    held = null;
    let threads: Raw[] = [];
    try { threads = threadsOf(JSON.parse(await text() ?? 'null')); } catch { counts.failed++; }
    held = { key, threads: new Map(threads.map((t) => [t.id, t])) };
    return held.threads;
  };
  return {
    counts,
    async versionsOf(node) {
      const had = logs.get(node);
      if (had || !counts.here) return had ?? [];
      counts.logs++;
      const text = await git(folder, ['log', '--no-color', '--format=%H %ct', '--', `org/threads/${node}.json`], LOG_MAX);
      if (text === null) counts.failed++;
      const list = (text ?? '').split('\n').flatMap((l) => { const [sha, ct] = l.split(' '); return sha && ct ? [{ sha, at: Number(ct) * 1000 }] : []; }).sort((a, b) => b.at - a.at);
      logs.set(node, list);
      return list;
    },
    threadsAt: (node, sha) => read(`${node}@${sha}`, () => { counts.versions++; return git(folder, ['show', `${sha}:org/threads/${node}.json`], SHOW_MAX); }),
    threadsIn: (file) => read(file, () => readCopy(file).then((b) => b?.toString('utf8') ?? null, () => null)),
    forget: () => { logs.clear(); },
  };
}
