/**
 * Where his cards' seen marks are kept (card-seen.ts: what a mark is, and the one rule that reads
 * it): `WALNUT_HOME/org/card-seen.json`, compact JSON, `{ v: 2, marks: StoredMark[] }`, under the
 * file lock updateJsonFile takes (withFileLock), so a reload, another browser and a restart read
 * them. Its own file beside the threads, never in them: a mark changes nothing of the thread
 * (2026-12-14, the user: Acknowledge only marks a card seen; it never closes the thread nor changes
 * its state). Ids and times only, never words.
 *
 * Keyed by thread, not by node: a stored mark is a SeenMark plus `node`, the task it was written on.
 * A read for node X answers every mark whose thread is one living on X now (not moved away, not
 * merged away; threads-model.ts movedAway, thread-merged-record.ts mergedAway), by its id or an id
 * in its `was`, each named by the thread's id now: a mark written under th-a before th-a merged into
 * th-b reads as th-b, and a thread moved from A to B keeps its id, so B reads the marks written on A.
 * A write names the thread as threadIdNow does on X's file. A card keeps only its newest mark.
 *
 * Pruned when a mark is written or taken off (never on a read), a lost mark only means a card white
 * again:
 *  - a mark of a thread that lives on the node being written is that node's from then on (a thread
 *    moved from A to B: B's first write takes its marks over, so A sweeping its moved record never
 *    drops them; a mark B never wrote over before that sweep goes with it);
 *  - a mark written on the node being written whose thread is nowhere in that node's threads file
 *    any more (neither an id nor in a `was`: its record was swept);
 *  - a mark written on a task that no longer exists (task-manager.ts listTasksByIds, off the task
 *    cache; when the task store cannot be read, nothing is pruned this way);
 *  - beyond MAX_MARKS in all, the oldest (by `at`) first.
 *
 * A file this store cannot read (bad JSON, another shape, the hash-keyed `{ [taskId]: [...] }` that
 * never shipped) is set aside ONCE by the first write (`card-seen.json.bad-<time>`, a warning in the
 * log) and a fresh store starts; until then a read answers no marks. Never a refusal on every press.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { withFileLock } from '../../utils/file-lock.js';
import { ensureDir, writeJsonText } from '../../utils/fs.js';
import { listTasksByIds } from '../task-manager.js';
import { movedAway, threadIdNow, type OrgThread } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { normalizeSeenMark, seenKeyOf, SEEN_UNDO_MS, type CardRef, type SeenMark } from './card-seen.js';

export const cardSeenFile = (): string => path.join(WALNUT_HOME, 'org', 'card-seen.json');
/** The store's shape version (`v`). */
export const CARD_SEEN_VERSION = 2;
/** The most marks the file keeps, the oldest dropped first. */
export const MAX_MARKS = 5000;

/** A mark as the file keeps it: the node it was written on beside it. */
export interface StoredMark extends SeenMark { node: string }

/** A node's threads as its file holds them (threads-store.ts readThreads(...).threads). */
type Threads = readonly OrgThread[];

const storedOf = (v: unknown): StoredMark | null => {
  const m = normalizeSeenMark(v);
  const node = (v as { node?: unknown } | null)?.node;
  return m && typeof node === 'string' && node ? { ...m, node } : null;
};
const publicOf = (m: StoredMark, thread: string): SeenMark => ({ thread, row: m.row, how: m.how, at: m.at, by: m.by });
const atOf = (m: { at: string }): number => Date.parse(m.at);

/** Each id a card on this node is named by, to the thread living here it names now; a thread's own id wins over a `was`. */
function namesHere(threads: Threads): Map<string, string> {
  const here = threads.filter((t) => !movedAway(t) && !mergedAway(t));
  const out = new Map<string, string>();
  for (const t of here) for (const w of Array.isArray(t.was) ? t.was : []) if (!out.has(w)) out.set(w, t.id);
  for (const t of here) out.set(t.id, t.id);
  return out;
}

/** Every id the node's threads file holds: each thread's own and each in a `was`, records included. */
function idsOn(threads: Threads): Set<string> {
  const out = new Set<string>();
  for (const t of threads) {
    out.add(t.id);
    for (const w of Array.isArray(t.was) ? t.was : []) out.add(w);
  }
  return out;
}

/** The card's thread is one of the node's, by its id or in a `was` (the route's 404 unknown_thread). */
export const threadKnownOn = (threads: Threads, thread: string): boolean => idsOn(threads).has(thread);

/** The file's marks, or why it holds no store of this shape. Missing or empty: no marks. */
async function readStore(): Promise<{ marks: StoredMark[]; text: string | null } | { bad: string }> {
  let text: string;
  try {
    text = await fs.readFile(cardSeenFile(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { marks: [], text: null };
    throw err;
  }
  if (!text.trim()) return { marks: [], text };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { bad: 'not JSON' }; }
  const x = v as { v?: unknown; marks?: unknown } | null;
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { bad: `not an object (${Array.isArray(x) ? 'a list' : String(x === null ? null : typeof x)})` };
  if (x.v !== CARD_SEEN_VERSION || !Array.isArray(x.marks)) return { bad: `not version ${CARD_SEEN_VERSION} with a list of marks` };
  return { marks: x.marks.map(storedOf).filter((m): m is StoredMark => !!m), text };
}

async function setAside(file: string, why: string): Promise<void> {
  const aside = `${file}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    await fs.rename(file, aside);
    log.task.warn('card seen store: unreadable file set aside, a fresh store starts', { file, aside, why });
  } catch (err) {
    // The write below replaces it all the same.
    log.task.warn('card seen store: unreadable file could not be set aside, a fresh store replaces it', { file, why, error: err instanceof Error ? err.message : String(err) });
  }
}

/** One locked read-change-write of the file; `marks` undefined: nothing written. */
async function changeStore<T>(fn: (marks: StoredMark[]) => Promise<{ marks?: StoredMark[]; out: T }>): Promise<T> {
  const file = cardSeenFile();
  await ensureDir(path.dirname(file));
  return withFileLock(file, async () => {
    const r = await readStore();
    let before: string | null = null;
    let marks: StoredMark[] = [];
    if ('bad' in r) await setAside(file, r.bad);
    else ({ marks, text: before } = r);
    const { marks: next, out } = await fn(marks);
    if (next) {
      const text = `${JSON.stringify({ v: CARD_SEEN_VERSION, marks: next })}\n`;
      if (text !== before) await writeJsonText(file, text, { always: true });
    }
    return out;
  });
}

/** The ids among `nodes` of tasks that exist, or null when the task store cannot say. */
async function tasksThatExist(nodes: string[]): Promise<Set<string> | null> {
  if (!nodes.length) return new Set();
  try {
    return new Set((await listTasksByIds(nodes)).map((t) => t.id));
  } catch (err) {
    log.task.warn('card seen store: task store not read, marks of deleted tasks kept this time', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** The file's header rules: the written node's marks of threads it no longer holds, marks of deleted tasks, the cap. */
async function pruned(marks: StoredMark[], node: string, threads: Threads): Promise<StoredMark[]> {
  const ids = idsOn(threads);
  // A thread moved here keeps its id: its marks written on the node it left are this node's now, so
  // the sweep of the record left there never takes them (one left before this node writes goes with it).
  const names = namesHere(threads);
  let out = marks.map((m) => (m.node !== node && names.has(m.thread) ? { ...m, node } : m));
  out = out.filter((m) => m.node !== node || ids.has(m.thread));
  const live = await tasksThatExist([...new Set(out.map((m) => m.node))].filter((n) => n !== node));
  if (live) out = out.filter((m) => m.node === node || live.has(m.node));
  // Array.prototype.sort is stable: marks of one time keep their order.
  if (out.length > MAX_MARKS) out = [...out].sort((a, b) => atOf(a) - atOf(b)).slice(-MAX_MARKS);
  return out;
}

/** The marks of the card named `key` on this node, its thread as it is here now. */
const ofCard = (marks: StoredMark[], names: Map<string, string>, key: string) =>
  marks.filter((m) => seenKeyOf({ thread: names.get(m.thread) ?? m.thread, row: m.row }) === key);

/** The seen marks of the cards of node `node` (its `threads` now), each named by its thread now, oldest first. Never throws. */
export async function cardSeenOf(node: string, threads: Threads): Promise<SeenMark[]> {
  const r = await readStore().catch((err: unknown) => {
    log.task.warn('card seen store: not read, no marks answered', { taskId: node, error: err instanceof Error ? err.message : String(err) });
    return null;
  });
  if (!r || 'bad' in r) return [];
  const names = namesHere(threads);
  const best = new Map<string, SeenMark>();
  for (const m of r.marks) {
    const thread = names.get(m.thread);
    if (!thread) continue;
    const seen = publicOf(m, thread);
    const had = best.get(seenKeyOf(seen));
    if (!had || atOf(seen) >= atOf(had)) best.set(seenKeyOf(seen), seen);
  }
  return [...best.values()].sort((a, b) => atOf(a) - atOf(b));
}

/**
 * His Acknowledge of one card of node `node` (its `threads` now; the caller checked threadKnownOn),
 * by `by`: its thread named as threadIdNow names it, replacing any older mark of the card.
 */
export async function markCardSeen(node: string, card: CardRef, by: string, threads: Threads, now = new Date()): Promise<SeenMark> {
  const mark: SeenMark = { thread: threadIdNow({ threads: threads as OrgThread[] }, card.thread), row: card.row, how: 'acknowledged', at: now.toISOString(), by };
  const key = seenKeyOf(mark);
  const names = namesHere(threads);
  return changeStore(async (marks) => {
    const gone = new Set(ofCard(marks, names, key));
    const kept = marks.filter((m) => !gone.has(m));
    kept.push({ ...mark, node });
    return { marks: await pruned(kept, node, threads), out: mark };
  });
}

/** What his Undo of a card did: the mark it took off, or why it took none. */
export type Unmarked = { mark: SeenMark } | { refused: 'no_mark' | 'undo_gone' };

/**
 * His Undo of a card's mark: the card's marks taken off while its newest is within SEEN_UNDO_MS of
 * `now` (the server's clock); past it, refused and the mark stays.
 */
export async function unmarkCardSeen(node: string, card: CardRef, threads: Threads, now = Date.now()): Promise<Unmarked> {
  const thread = threadIdNow({ threads: threads as OrgThread[] }, card.thread);
  const key = seenKeyOf({ thread, row: card.row });
  const names = namesHere(threads);
  return changeStore<Unmarked>(async (marks) => {
    const mine = ofCard(marks, names, key);
    const newest = mine.reduce<StoredMark | null>((best, m) => (!best || atOf(m) >= atOf(best) ? m : best), null);
    if (!newest) return { out: { refused: 'no_mark' } };
    if (now - atOf(newest) > SEEN_UNDO_MS) return { out: { refused: 'undo_gone' } };
    const gone = new Set(mine);
    return { marks: await pruned(marks.filter((m) => !gone.has(m)), node, threads), out: { mark: publicOf(newest, thread) } };
  });
}
