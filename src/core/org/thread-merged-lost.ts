/**
 * Replies of the node a merge took from him, counted (a dry run alone: thread-one-shape-run.ts findMergedReplies). Before
 * 2026-12-25 a merge moved the messages and the first post of the thread that went, never the replies under that first
 * post: the newest stood in the kept thread's summary only, an older one nowhere.
 *
 * What such a thread held is read from the newest of the places that still have it as it was before its merge:
 *  - `record`: its closed record, when an Organize merge kept it whole (thread-merged-record.ts mergeKept);
 *  - `copy`: the node's copies in org/threads-before-wip/;
 *  - `git`: the node's file in the data folder's own git history, read only: one log for a node, and only the versions
 *    just before each merge.
 * One node at a time, one version in memory, a deadline over it all: what was not reached is counted, never guessed.
 * The answer is ids, times and numbers, never a word of a thread.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { WALNUT_HOME } from '../../constants.js';
import { execFile } from '../../lib/spawn-off-thread.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { descriptionOf, earlierNoteOf } from './thread-reply-view.js';
import { standsIn } from './thread-text-stands.js';

const run = promisify(execFile);
const GIT_MS = 60_000, LOG_MAX = 8 * 1024 * 1024, SHOW_MAX = 128 * 1024 * 1024;
/** A version may be committed a moment after the write it holds. */
const COMMIT_LATE_MS = 2 * 60_000;
/** How many versions before a merge are looked into for the thread that went. */
const VERSIONS = 4;
const LISTED = 300;

export type LostSource = 'record' | 'copy' | 'git';
const NO_SOURCE = ['the node opened it', 'not known who opened it'] as const;
/** Where the words of a reply stand now, of all places on the kept thread. */
export const STANDS = ['a message', 'only the summary, an older answer or a first post', 'nowhere'] as const;
export interface LostReply { node: string; thread: string; closed: boolean; merged: string; reply: string; at: string; merged_at: string; unread: boolean; stands: (typeof STANDS)[number]; source: LostSource; /** When the version it was read from was written. */ version_at: string }
export interface LostReport {
  dry_run: true; at: string; ms: number; step: 'merged_replies';
  nodes: { all: number; with_merges: number; unreadable: number; /** Past the deadline: ask again with these. */ not_reached: string[] };
  /** Threads merged away: all, opened by a message of his (they had no first post to lose from), and by the place they were read from. `far`: read from a version over ten minutes older than the merge, which may lack its last replies. */
  merges: { all: number; opened_by_him: number; read: Record<LostSource, number>; far: number; no_source: { count: number; why: Record<string, number>; first: Array<{ node: string; thread: string; merged: string; merged_at: string }> } };
  /** Replies that stood under those first posts, by where their words stand now. `told`: words that only told how the work goes, never his to read. */
  replies: Record<(typeof STANDS)[number], { unread: number; read: number; told: number }>;
  by_source: Record<LostSource, { unread: number; read: number }>;
  git: { here: boolean; logs: number; versions: number; failed: number };
  lost: { count: number; first: LostReply[]; more: number };
}

const isStr = (x: unknown): x is string => typeof x === 'string';
const ms = (at: unknown): number => (isStr(at) ? Date.parse(at) : NaN);
const threadsOf = (stored: unknown): Raw[] => { const t = (stored as { threads?: unknown } | null)?.threads; return Array.isArray(t) ? t.filter(isRaw) : []; };

interface Merge { node: string; into: Raw; id: string; at: string }
/** The threads that went into those of `node`, at any depth (`was`), each with when. */
function mergesOf(node: string, threads: readonly Raw[]): Merge[] {
  const records = new Map(threads.filter((t) => isRaw(t.mergedInto)).map((t) => [t.id, t.mergedInto as Raw]));
  return threads.filter((t) => !isRaw(t.mergedInto)).flatMap((into) => (Array.isArray(into.was) ? into.was.filter(isStr) : []).map((id) => {
    const by = isRaw(into.wasBy) ? into.wasBy[id] : undefined, at = [isRaw(by) ? by.at : undefined, records.get(id)?.at].find(isStr) ?? '';
    return { node, into, id, at };
  }));
}
/** The replies under the first post of a thread as it was, its own copy left out; null when it had no first post. */
const underFirstPost = (t: Raw): Raw[] | null => (isRaw(t.opener) ? repliesIn(t.opener).filter((r) => r.from !== 'opener' && isStr(r.text) && !!r.text.trim()) : null);
const isLive = (t: Raw): boolean => !isRaw(t.mergedInto) && !isRaw(t.movedTo);

/** Where `r` stands on the kept thread. `there`: every reply of its node now, by id: one a split took along is not gone. */
function standsNow(r: Raw, into: Raw, there: ReadonlySet<unknown>): LostReply['stands'] {
  if (r.id !== undefined && there.has(r.id)) return STANDS[0];
  const messages: string[] = [], rest: unknown[] = [into.reply, descriptionOf(into), earlierNoteOf(into)];
  withHeads(into, (h) => { for (const x of repliesIn(h)) if (isStr(x.text)) messages.push(x.text); rest.push(isRaw(h.answer) ? h.answer.text : undefined, h === into.opener ? h.text : undefined); return h; });
  const text = r.text as string;
  return messages.some((x) => standsIn(text, x)) ? STANDS[0] : rest.some((x) => isStr(x) && standsIn(text, x)) ? STANDS[1] : STANDS[2];
}

interface Version { source: LostSource; at: string; thread: Raw }
const git = async (args: string[], maxBuffer: number): Promise<string | null> => {
  try { return String((await run('git', args, { cwd: WALNUT_HOME, timeout: GIT_MS, maxBuffer, encoding: 'utf-8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })).stdout); } catch { return null; }
};
/** Only the data folder's own repository: one it merely stands in holds nobody's threads. */
async function hasHistory(): Promise<boolean> {
  const top = (await git(['rev-parse', '--show-toplevel'], LOG_MAX))?.trim();
  if (!top) return false;
  const [a, b] = await Promise.all([top, WALNUT_HOME].map((p) => fs.realpath(p).catch(() => p)));
  return a === b;
}

export interface LostInput {
  /** Every node, and those asked for. */
  all: readonly string[]; nodes: readonly string[];
  stored: (node: string) => Promise<unknown>;
  /** The node's copies in org/threads-before-wip/, each with when it was made. */
  copies: (node: string) => ReadonlyArray<{ file: string; at: string }>;
  deadline: number; stopping: () => void;
}

export async function mergedLost(o: LostInput): Promise<LostReport> {
  const t0 = Date.now();
  const out: LostReport = {
    dry_run: true, at: new Date(t0).toISOString(), ms: 0, step: 'merged_replies', nodes: { all: o.nodes.length, with_merges: 0, unreadable: 0, not_reached: [] },
    merges: { all: 0, opened_by_him: 0, read: { record: 0, copy: 0, git: 0 }, far: 0, no_source: { count: 0, why: {}, first: [] } },
    replies: Object.fromEntries(STANDS.map((s) => [s, { unread: 0, read: 0, told: 0 }])) as LostReport['replies'],
    by_source: { record: { unread: 0, read: 0 }, copy: { unread: 0, read: 0 }, git: { unread: 0, read: 0 } },
    git: { here: await hasHistory(), logs: 0, versions: 0, failed: 0 }, lost: { count: 0, first: [], more: 0 },
  };
  // Where an id was kept: a thread merged on another task of the tree left its record, or a pointer, on the node it was on.
  const homes = new Map<unknown, string[]>(), due: string[] = [];
  for (const node of o.all) {
    o.stopping();
    try {
      const threads = threadsOf(await o.stored(node));
      for (const t of threads) if (!isLive(t)) homes.set(t.id, [...(homes.get(t.id) ?? []), node]);
      if (o.nodes.includes(node) && mergesOf(node, threads).length) due.push(node);
    } catch { if (o.nodes.includes(node)) out.nodes.unreadable++; }
    await yieldLoopTurn();
  }
  out.nodes.with_merges = due.length;

  const logs = new Map<string, Array<{ sha: string; at: number }>>();
  const logOf = async (node: string): Promise<Array<{ sha: string; at: number }>> => {
    const had = logs.get(node);
    if (had || !out.git.here) return had ?? [];
    out.git.logs++;
    const text = await git(['log', '--no-color', '--format=%H %ct', '--', `org/threads/${node}.json`], LOG_MAX);
    if (text === null) out.git.failed++;
    const list = (text ?? '').split('\n').flatMap((l) => { const [sha, ct] = l.split(' '); return sha && ct ? [{ sha, at: Number(ct) * 1000 }] : []; }).sort((a, b) => b.at - a.at);
    logs.set(node, list);
    return list;
  };
  // One version at a time is held: merges come in the order of their time, so near ones share it.
  let held: { key: string; threads: Map<unknown, Raw> } | null = null;
  const versionOf = async (key: string, text: () => Promise<string | null>): Promise<Map<unknown, Raw>> => {
    if (held?.key === key) return held.threads;
    held = null;
    let threads: Raw[] = [];
    try { threads = threadsOf(JSON.parse(await text() ?? 'null')); } catch { out.git.failed++; }
    held = { key, threads: new Map(threads.map((t) => [t.id, t])) };
    return held.threads;
  };
  const found = async (m: Merge, record: Raw | undefined): Promise<Version | null> => {
    const from = isRaw(record?.mergeKept) ? record.mergeKept.from : undefined;
    if (isRaw(from)) return { source: 'record', at: m.at, thread: from };
    const upTo = ms(m.at), places = [...new Set([m.node, ...(homes.get(m.id) ?? [])])];
    if (!Number.isFinite(upTo)) return null;
    let best: Version | null = null;
    for (const node of places) {
      for (const c of [...o.copies(node)].filter((x) => ms(x.at) <= upTo).sort((a, b) => ms(b.at) - ms(a.at))) {
        const t = (await versionOf(c.file, () => fs.readFile(c.file, 'utf-8').catch(() => null))).get(m.id);
        if (t && isLive(t)) { if (!best || ms(c.at) > ms(best.at)) best = { source: 'copy', at: c.at, thread: t }; break; }
      }
      for (const v of (await logOf(node)).filter((x) => x.at <= upTo + COMMIT_LATE_MS).slice(0, VERSIONS)) {
        if (best && v.at <= ms(best.at)) break;
        const t = (await versionOf(`${node}@${v.sha}`, () => { out.git.versions++; return git(['show', `${v.sha}:org/threads/${node}.json`], SHOW_MAX); })).get(m.id);
        if (t && isLive(t)) { best = { source: 'git', at: new Date(v.at).toISOString(), thread: t }; break; }
      }
    }
    return best;
  };

  for (const [i, node] of due.entries()) {
    o.stopping();
    if (Date.now() > o.deadline) { out.nodes.not_reached = due.slice(i); break; }
    logs.clear();
    const threads = threadsOf(await o.stored(node)), records = new Map(threads.filter((t) => isRaw(t.mergedInto)).map((t) => [t.id, t])), there = new Set<unknown>();
    for (const t of threads) withHeads(t, (h) => { for (const r of repliesIn(h)) if (r.id !== undefined) there.add(r.id); return h; });
    for (const m of mergesOf(node, threads).sort((a, b) => a.at.localeCompare(b.at))) {
      out.merges.all++;
      const record = records.get(m.id), opened = isRaw(record?.opened) ? record.opened.by : undefined;
      if (opened === 'him') { out.merges.opened_by_him++; continue; }
      const v = await found(m, record);
      if (!v) {
        const none = out.merges.no_source, why = NO_SOURCE[opened === 'node' ? 0 : 1];
        none.count++; none.why[why] = (none.why[why] ?? 0) + 1;
        if (none.first.length < LISTED) none.first.push({ node, thread: String(m.into.id), merged: m.id, merged_at: m.at });
        continue;
      }
      const under = underFirstPost(v.thread);
      if (!under) { out.merges.opened_by_him++; continue; }
      out.merges.read[v.source]++;
      if (ms(m.at) - ms(v.at) > 10 * 60_000) out.merges.far++;
      for (const r of under) {
        const stands = standsNow(r, m.into, there), acted = isRaw(r.acted) ? r.acted : undefined, told = r.told === true || acted?.how === 'told' || r.kind === 'working', is = told ? 'told' : acted ? 'read' : 'unread';
        out.replies[stands][is]++;
        if (told || stands === STANDS[0]) continue;
        out.by_source[v.source][is as 'read' | 'unread']++; out.lost.count++;
        const one: LostReply = { node, thread: String(m.into.id), closed: isRaw(m.into.closed), merged: m.id, reply: String(r.id ?? r.name), at: String(r.at ?? ''), merged_at: m.at, unread: is === 'unread', stands, source: v.source, version_at: v.at };
        if (out.lost.first.length < LISTED) out.lost.first.push(one); else out.lost.more++;
      }
      await yieldLoopTurn();
    }
  }
  out.ms = Date.now() - t0;
  return out;
}
