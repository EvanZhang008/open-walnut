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
const GIT_MS = 60_000, LOG_MAX = 8 * 1024 * 1024, NAMES_MAX = 128 * 1024 * 1024, SHOW_MAX = 128 * 1024 * 1024, TANGLE_MAX = 500_000;
/** A version may be committed a moment after the write it holds. */
export const COMMIT_LATE_MS = 2 * 60_000;
/**
 * The versions that can tell what a card held when it was merged at `upTo`, the newest first: those committed a little late, where it may still stand, and the
 * last one before. That one decides: where the card does not stand there, no older one is read, for its words may have been changed or taken out since.
 */
export const versionsOfMerge = <V extends { at: number }>(all: readonly V[], upTo: number): V[] => { const last = all.findIndex((v) => v.at <= upTo); return (last < 0 ? [...all] : all.slice(0, last + 1)).filter((v) => v.at <= upTo + COMMIT_LATE_MS); };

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

/**
 * Each commit, given the newest first and none before what came of it, with its stretch: one ends at a commit every other one comes before or
 * after, so two that stand beside each other are in one stretch.
 */
function stretchesOf(commits: ReadonlyMap<string, readonly string[]>): Map<string, { stretch: number; of: readonly string[] }> {
  const out = new Map<string, { stretch: number; of: readonly string[] }>(), ahead = new Set<string>();
  let stretch = 0;
  for (const [sha, of] of commits) {
    ahead.delete(sha);
    if (!ahead.size) stretch++;
    out.set(sha, { stretch, of });
    const next = of.filter((p) => commits.has(p) && !out.has(p));
    for (const p of next) ahead.add(p);
    // A side with a beginning of its own stands beside all that follows here.
    if (!of.some((p) => commits.has(p))) ahead.add(sha);
  }
  return out;
}
/** Every commit that came before `sha`, or of that one stretch alone. */
function beforeIt(sha: string, all: ReadonlyMap<string, { stretch: number; of: readonly string[] }>, stretch?: number): Set<string> {
  const out = new Set<string>(), todo = [sha];
  for (let c = todo.pop(); c !== undefined; c = todo.pop()) for (const p of all.get(c)?.of ?? []) if (!out.has(p) && all.has(p) && (stretch === undefined || all.get(p)!.stretch === stretch)) { out.add(p); todo.push(p); }
  return out;
}

export interface HistoryCounts { here: boolean; logs: number; versions: number; failed: number }
type ById = Map<unknown, Raw>;
export interface ThreadsHistory {
  counts: HistoryCounts;
  /** Every node that ever had a file, one gone since too, by one log for all; their versions are known then. Empty when the log cannot be read (`failed`). */
  nodes(): Promise<string[]>;
  /** Every version of the node's file, the newest first. */
  versionsOf(node: string): Promise<ReadonlyArray<{ sha: string; at: number }>>;
  /** The versions of the node's file (once `nodes` read the log) that stand beside another one: two machines wrote it at the same time, and a merge made one of both, or one's were put after the other's with the times they had. The latest by time may be the older text then. */
  beside(node: string): ReadonlySet<string>;
  /** Whether the commit `a` came before `b` (or is it), once `nodes` read the log. */
  cameBefore(a: string, b: string): boolean;
  /** Whether that version was asked for and could not be read: what it gave is none, which says nothing of what it holds. */
  unreadable(node: string, sha: string): boolean;
  /** A copy `threadsIn` could not read. */
  unreadableCopy(file: string): boolean;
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
  const failed = new Set<string>();
  let parents: ReadonlyMap<string, { stretch: number; of: readonly string[] }> = new Map();
  /** What came before the commit asked for last. */
  let line: { of: string; before: ReadonlySet<string> } | null = null;
  const sizes = new Map<number, number>(), order = new Map<string, number>();
  const read = async (key: string, text: () => Promise<string | null>): Promise<ById> => {
    if (held?.key === key) return held.threads;
    held = null;
    let threads: Raw[] = [];
    try {
      const is: unknown = JSON.parse(await text() ?? '');
      if (!isRaw(is)) throw new Error('no threads file');
      threads = threadsOf(is);
    } catch { counts.failed++; failed.add(key); }
    held = { key, threads: new Map(threads.map((t) => [t.id, t])) };
    return held.threads;
  };
  return {
    counts,
    unreadableCopy: (file) => failed.has(file),
    unreadable: (node, sha) => failed.has(`${node}@${sha}`),
    async nodes() {
      if (!counts.here) return [];
      counts.logs++;
      const text = await git(folder, ['log', '--no-color', '--topo-order', '--parents', '--full-history', '-m', '--no-renames', '--name-status', '--format=@%H %ct %P', '--', 'org/threads/'], NAMES_MAX);
      if (text === null) { counts.failed++; return []; }
      const by = new Map<string, Array<{ sha: string; at: number }>>(), had = new Set<string>(), commits = new Map<string, readonly string[]>();
      let sha = '', at = 0;
      for (const l of text.split('\n')) {
        if (l.startsWith('@')) { const [h, ct, ...of] = l.slice(1).split(' '); sha = h!; at = Number(ct) * 1000; commits.set(sha, of.filter(Boolean)); continue; }
        const [, how, node] = /^([A-Z])\torg\/threads\/([^/"]+)\.json$/.exec(l) ?? [];
        if (!node) continue;
        const its = by.get(node) ?? [];
        by.set(node, its);
        // A commit that took the file away has no version of it. A merge is told once for each parent.
        if (how !== 'D' && !had.has(`${node} ${sha}`)) { had.add(`${node} ${sha}`); its.push({ sha, at }); }
      }
      for (const [node, its] of by) logs.set(node, its.sort((a, b) => b.at - a.at));
      parents = stretchesOf(commits);
      sizes.clear(); order.clear(); line = null;
      return [...by.keys()].sort();
    },
    beside(node) {
      const by = new Map<number, string[]>(), out = new Set<string>();
      if (!sizes.size) for (const [sha, { stretch }] of parents) { sizes.set(stretch, (sizes.get(stretch) ?? 0) + 1); order.set(sha, order.size); }
      // In the order of the history, the newest first: one that came after another and has an earlier time.
      const its = [...(logs.get(node) ?? [])].sort((a, b) => (order.get(a.sha) ?? 0) - (order.get(b.sha) ?? 0));
      let before = Infinity, after = -Infinity;
      for (const v of its) { if (v.at > before) out.add(v.sha); before = Math.min(before, v.at); }
      for (const v of its.reverse()) { if (v.at < after) out.add(v.sha); after = Math.max(after, v.at); }
      for (const { sha } of its) { const s = parents.get(sha)?.stretch; if (s !== undefined) by.set(s, [...(by.get(s) ?? []), sha]); }
      for (const [stretch, its] of by) {
        if (its.length < 2) continue;
        // Told apart by what came before each; a tangle too long for that is taken whole.
        if (its.length * (sizes.get(stretch) ?? 0) > TANGLE_MAX) { for (const sha of its) out.add(sha); continue; }
        const was = new Map(its.map((sha) => [sha, beforeIt(sha, parents, stretch)] as const));
        for (const a of its) if (its.some((b) => a !== b && !was.get(a)!.has(b) && !was.get(b)!.has(a))) out.add(a);
      }
      return out;
    },
    cameBefore(a, b) {
      if (line?.of !== b) line = { of: b, before: beforeIt(b, parents) };
      return a === b || line.before.has(a);
    },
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
