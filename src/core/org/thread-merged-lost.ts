/**
 * Replies of the node a merge took from him, found and counted (thread-one-shape-run.ts, step `merged_replies`; put back by
 * thread-merged-back.ts). Before 2026-12-25 a merge moved the messages and the first post of the thread that went, never the replies under that first
 * post: the newest stood in the kept thread's summary only, an older one nowhere.
 *
 * What such a thread held is read from the newest of the places that still have it as it was before its merge:
 *  - `record`: its closed record, when an Organize merge kept it whole (thread-merged-record.ts mergeKept);
 *  - `copy`: the node's copies in org/threads-before-wip/;
 *  - `git`: the node's file in the data folder's own git history, or in a repository of the same paths kept aside
 *    (`history`), read only: one log for a node, and only the versions just before each merge.
 * Also looked for in each: a message of his on the thread that went which stands on no thread now, and his act on a reply
 * that came along with only its old read mark.
 * One node at a time, one version in memory, a deadline over it all: what was not reached is counted, never guessed.
 * The report is ids, times and numbers, never a word of a thread; what is to be put back is handed over beside it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { WALNUT_HOME } from '../../constants.js';
import { execFile } from '../../lib/spawn-off-thread.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { isRaw, refOf, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { hisActIn, type Lost } from './thread-merged-back.js';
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
/** Why no place holds a thread that went. `never kept`: a version of the ten minutes before the merge lacks it, so it was opened after that one. */
const NO_SOURCE = ['no time of the merge', 'no version before the merge', 'never kept', 'the last versions before the merge lack it'] as const;
const CLOSE_MS = 10 * 60_000;
/** Where the words of a reply stand now, of all places on the kept thread. */
export const STANDS = ['a message', 'only the summary, an older answer or a first post', 'nowhere'] as const;
export interface LostReply { node: string; thread: string; closed: boolean; merged: string; reply: string; at: string; merged_at: string; unread: boolean; stands: (typeof STANDS)[number]; source: LostSource; /** When the version it was read from was written. */ version_at: string }
export interface LostReport {
  dry_run: true; at: string; ms: number; step: 'merged_replies';
  nodes: { all: number; with_merges: number; unreadable: number; /** Past the deadline: ask again with these. */ not_reached: string[] };
  /** Threads merged away: all, opened by a message of his (they had no first post to lose from), and by the place they were read from. `far`: read from a version over ten minutes older than the merge, which may lack its last replies. */
  merges: { all: number; opened_by_him: number; read: Record<LostSource, number>; far: number; no_source: { count: number; why: Record<string, number>; by_day: Record<string, number>; node_opened: number; first: Array<{ node: string; thread: string; merged: string; merged_at: string }> } };
  /** Replies that stood under those first posts, by where their words stand now. `told`: words that only told how the work goes, never his to read. */
  replies: Record<(typeof STANDS)[number], { unread: number; read: number; told: number }>;
  by_source: Record<LostSource, { unread: number; read: number }>;
  git: { here: boolean; logs: number; versions: number; failed: number };
  lost: { count: number; first: LostReply[]; more: number };
  /** His own messages on the threads that went, as the sources have them, and those that stand on no thread of any node now. */
  his_words: { looked_at: number; nowhere: { count: number; first: Array<{ node: string; thread: string; merged: string; message: string; at: string }> } };
  /** Replies with the old read mark on his message and no act on them: `given`, his act on it a source shows; `left`, none does. */
  old_marks: { count: number; given: number; left: Array<{ node: string; thread: string; reply: string; merged?: string }> };
}
/** What each kept thread gets back, by node and thread. */
export type LostOf = Record<string, Record<string, Lost>>;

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

/** His message `h` says read since that reply, and the reply holds no act: it asks him again. */
const oldMark = (h: Raw, r: Raw): boolean => r.acted === undefined && r.told !== true && r.kind !== 'ask' && isStr(h.readAt) && isStr(r.at) && h.readAt >= r.at && isRaw(h.answer) && h.answer.at === r.at;
const markKey = (node: string, h: Raw, r: Raw): string => JSON.stringify([node, h.id ?? null, refOf(r)]);

interface Version { source: LostSource; at: string; thread: Raw }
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

export interface LostInput {
  /** Every node, and those asked for. */
  all: readonly string[]; nodes: readonly string[];
  stored: (node: string) => Promise<unknown>;
  /** The node's copies in org/threads-before-wip/, each with when it was made. */
  copies: (node: string) => ReadonlyArray<{ file: string; at: string }>;
  deadline: number; stopping: () => void;
  /** A repository of the data folder's paths to read in place of the folder's own. */
  history?: string;
}

export async function mergedLost(o: LostInput): Promise<{ report: LostReport; lost: LostOf }> {
  const t0 = Date.now(), folder = o.history ?? WALNUT_HOME, lost: LostOf = {};
  const out: LostReport = {
    dry_run: true, at: new Date(t0).toISOString(), ms: 0, step: 'merged_replies', nodes: { all: o.nodes.length, with_merges: 0, unreadable: 0, not_reached: [] },
    merges: { all: 0, opened_by_him: 0, read: { record: 0, copy: 0, git: 0 }, far: 0, no_source: { count: 0, why: {}, by_day: {}, node_opened: 0, first: [] } },
    replies: Object.fromEntries(STANDS.map((s) => [s, { unread: 0, read: 0, told: 0 }])) as LostReport['replies'],
    by_source: { record: { unread: 0, read: 0 }, copy: { unread: 0, read: 0 }, git: { unread: 0, read: 0 } },
    git: { here: await hasHistory(folder), logs: 0, versions: 0, failed: 0 }, lost: { count: 0, first: [], more: 0 },
    his_words: { looked_at: 0, nowhere: { count: 0, first: [] } }, old_marks: { count: 0, given: 0, left: [] },
  };
  // Where an id was kept: a thread merged on another task of the tree left its record, or a pointer, on the node it was on.
  const homes = new Map<unknown, string[]>(), due: string[] = [], his = new Set<unknown>();
  const marks = new Map<string, LostReport['old_marks']['left'][number]>();
  for (const node of o.all) {
    o.stopping();
    try {
      const threads = threadsOf(await o.stored(node));
      for (const t of threads) {
        if (!isLive(t)) homes.set(t.id, [...(homes.get(t.id) ?? []), node]);
        withHeads(t, (h) => {
          if (h !== t.opener) his.add(h.id);
          if (isLive(t) && o.nodes.includes(node)) for (const r of repliesIn(h)) if (oldMark(h, r)) marks.set(markKey(node, h, r), { node, thread: String(t.id), reply: refOf(r), ...(isStr(h.mergedFrom) ? { merged: h.mergedFrom } : {}) });
          return h;
        });
      }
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
    const text = await git(folder, ['log', '--no-color', '--format=%H %ct', '--', `org/threads/${node}.json`], LOG_MAX);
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
  const found = async (m: Merge, record: Raw | undefined): Promise<Version | (typeof NO_SOURCE)[number]> => {
    const from = isRaw(record?.mergeKept) ? record.mergeKept.from : undefined;
    if (isRaw(from)) return { source: 'record', at: m.at, thread: from };
    const upTo = ms(m.at), places = [...new Set([m.node, ...(homes.get(m.id) ?? [])])];
    if (!Number.isFinite(upTo)) return NO_SOURCE[0];
    let best: Version | null = null, nearest = -Infinity;
    for (const node of places) {
      for (const c of [...o.copies(node)].filter((x) => ms(x.at) <= upTo).sort((a, b) => ms(b.at) - ms(a.at))) {
        const t = (await versionOf(c.file, () => fs.readFile(c.file, 'utf-8').catch(() => null))).get(m.id);
        if (t && isLive(t)) { if (!best || ms(c.at) > ms(best.at)) best = { source: 'copy', at: c.at, thread: t }; break; }
      }
      for (const v of (await logOf(node)).filter((x) => x.at <= upTo + COMMIT_LATE_MS).slice(0, VERSIONS)) {
        if (best && v.at <= ms(best.at)) break;
        if (v.at <= upTo) nearest = Math.max(nearest, v.at);
        const t = (await versionOf(`${node}@${v.sha}`, () => { out.git.versions++; return git(folder, ['show', `${v.sha}:org/threads/${node}.json`], SHOW_MAX); })).get(m.id);
        if (t && isLive(t)) { best = { source: 'git', at: new Date(v.at).toISOString(), thread: t }; break; }
      }
    }
    return best ?? NO_SOURCE[nearest === -Infinity ? 1 : upTo - nearest <= CLOSE_MS ? 2 : 3];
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
      const v = await found(m, record);
      if (isStr(v)) {
        if (opened === 'him') { out.merges.opened_by_him++; continue; }
        const none = out.merges.no_source, day = m.at.slice(0, 10) || 'undated';
        none.count++; none.why[v] = (none.why[v] ?? 0) + 1; none.by_day[day] = (none.by_day[day] ?? 0) + 1; if (opened === 'node') none.node_opened++;
        if (none.first.length < LISTED) none.first.push({ node, thread: String(m.into.id), merged: m.id, merged_at: m.at });
        continue;
      }
      const into = String(m.into.id), back = (lost[node] ??= {})[into] ??= { put: [], acts: [] };
      for (const h of Array.isArray(v.thread.messages) ? v.thread.messages.filter(isRaw) : []) {
        out.his_words.looked_at++;
        const gone = out.his_words.nowhere;
        if (!his.has(h.id)) { gone.count++; if (gone.first.length < LISTED) gone.first.push({ node, thread: into, merged: m.id, message: String(h.id), at: String(h.at ?? '') }); }
        const now = (Array.isArray(m.into.messages) ? m.into.messages.filter(isRaw) : []).find((x) => x.id === h.id);
        if (now) for (const r of repliesIn(now)) {
          const key = markKey(node, now, r), was = oldMark(now, r) && marks.has(key) ? repliesIn(h).find((x) => (r.id !== undefined && x.id !== undefined ? x.id === r.id : x.at === r.at && x.text === r.text)) : undefined;
          const acted = was && hisActIn(v.thread, h, was);
          if (acted) { back.acts.push({ message: String(h.id), reply: refOf(r), acted }); marks.delete(key); out.old_marks.given++; }
        }
      }
      const under = underFirstPost(v.thread);
      if (!under) { out.merges.opened_by_him++; continue; }
      out.merges.read[v.source]++;
      if (ms(m.at) - ms(v.at) > 10 * 60_000) out.merges.far++;
      for (const r of under) {
        const stands = standsNow(r, m.into, there), acted = isRaw(r.acted) ? r.acted : undefined, told = r.told === true || acted?.how === 'told' || r.kind === 'working', is = told ? 'told' : acted ? 'read' : 'unread';
        out.replies[stands][is]++;
        if (stands === STANDS[0]) continue;
        if (back.put.some((x) => x.reply.id !== undefined ? x.reply.id === r.id : x.reply.at === r.at && x.reply.text === r.text)) continue;
        back.put.push({ gone: m.id, ...(isRaw(v.thread.opener) && isStr(v.thread.opener.id) ? { first: v.thread.opener.id } : {}), merged_at: m.at, source: v.source, version_at: v.at, reply: r });
        if (told) continue;
        out.by_source[v.source][is as 'read' | 'unread']++; out.lost.count++;
        const one: LostReply = { node, thread: String(m.into.id), closed: isRaw(m.into.closed), merged: m.id, reply: String(r.id ?? r.name), at: String(r.at ?? ''), merged_at: m.at, unread: is === 'unread', stands, source: v.source, version_at: v.at };
        if (out.lost.first.length < LISTED) out.lost.first.push(one); else out.lost.more++;
      }
      await yieldLoopTurn();
    }
  }
  out.old_marks.left = [...marks.values()]; out.old_marks.count = out.old_marks.given + marks.size;
  out.ms = Date.now() - t0;
  for (const [node, threads] of Object.entries(lost)) { for (const [id, x] of Object.entries(threads)) if (!x.put.length && !x.acts.length) delete threads[id]; if (!Object.keys(threads).length) delete lost[node]; }
  return { report: out, lost };
}
