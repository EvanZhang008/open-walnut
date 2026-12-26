/**
 * Where his cards' seen marks are kept (card-seen.ts: what a mark is, and the one rule that reads
 * it): `WALNUT_HOME/org/card-seen.json`, compact JSON, `{ v: 2, since, marks: StoredMark[] }`, under the
 * file lock updateJsonFile takes (withFileLock), so a reload, another browser and a restart read
 * them. Its own file beside the threads, never in them: a mark changes nothing of the thread
 * (2026-12-14, the user: Acknowledge only marks a card seen; it never closes the thread nor changes
 * its state). Ids and times only, never words. `since`: when the store began (its first write, or the
 * first read that found none); a card with no box to read drawn before it counts as seen "Earlier"
 * (card-seen.ts SeenFacts.earlier), so the upgrade that brings the store turns no old card white.
 *
 * Keyed by (thread, row, writer): a stored mark is a SeenMark plus `node`, the task it was written on,
 * and a card keeps one mark per writer, so a session's mark never replaces or takes off his (review r2
 * S1). `thread` is the id the card named (as it was drawn): a read for node X answers every mark whose
 * thread is one living on X now (not moved away, not merged away; threads-model.ts movedAway,
 * thread-merged-record.ts mergedAway) by its id or an id in its `was`, the thread as the card named it,
 * so a thread moved from A to B keeps its id and B reads the marks written on A.
 *
 * Pruned when a mark is written or taken off (never on a read), a lost mark only means a card white
 * again; the node's threads are read inside the lock, so a thread made meanwhile is never pruned as
 * unknown (review r2 S5):
 *  - a mark of a thread that lives on the node being written is that node's from then on, and a mark
 *    of a thread the written node holds a moved record of goes to the node it moved to (review r2 S3),
 *    so the sweep of that record a week later never takes it;
 *  - a mark written on the node being written whose thread is nowhere in that node's threads file
 *    any more (neither an id nor in a `was`: its record was swept);
 *  - a mark written on a task that no longer exists (task-manager.ts listTasksByIds, off the task
 *    cache; when the task store cannot be read, nothing is pruned this way);
 *  - beyond MAX_MARKS in all: a session's marks first, then his, the oldest (by `at`) first.
 *
 * A file this store cannot read (bad JSON, another shape, the hash-keyed `{ [taskId]: [...] }` that
 * never shipped) is set aside ONCE by the first write (`card-seen.json.bad-<time>`, a warning in the
 * log) and a fresh store starts; until then a read answers no marks. A file a newer release wrote (`v`
 * above CARD_SEEN_VERSION) is never touched: reads answer no marks, writes are refused clearly
 * (CardSeenNewer, the route's 409 newer_store); a stored mark of a `how` this release does not know is
 * kept as written (review r2 S4).
 *
 * A read answers from an in-memory copy kept by the file's inode, mtime and size (a write renames a new file in): one parse per change of
 * the file, however many chats and counts read it (review r2 S6; cardSeenOfMany reads several nodes at once).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { withFileLock } from '../../utils/file-lock.js';
import { ensureDir, writeJsonText } from '../../utils/fs.js';
import { listTasksByIds } from '../task-manager.js';
import { movedAway, type OrgThread } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { HUMAN_BY, normalizeSeenMark, seenWriterKeyOf, SEEN_UNDO_MS, type CardRef, type SeenMark } from './card-seen.js';

export const cardSeenFile = (): string => path.join(WALNUT_HOME, 'org', 'card-seen.json');
/** The store's shape version (`v`). */
export const CARD_SEEN_VERSION = 2;
/** The most marks the file keeps: a session's dropped first, then the oldest. */
export const MAX_MARKS = 5000;

/** A mark as the file keeps it: the node it was written on beside it. */
export interface StoredMark extends SeenMark { node: string }

/** A node's threads as its file holds them (threads-store.ts readThreads(...).threads), or how to read them inside the lock. */
type Threads = readonly OrgThread[];
type ThreadsNow = Threads | (() => Promise<Threads>);

/** The store was written by a newer release: left as it is, every write refused (409 newer_store, a coded refusal every door answers: src/lib/coded-refusal.ts). */
export class CardSeenNewer extends Error {
  readonly status = 409;
  readonly code = 'newer_store';
  constructor(readonly v: number) { super(`The seen marks were saved by a newer Walnut (store version ${v}); update Walnut to change them.`); }
}

const storedOf = (v: unknown): StoredMark | null => {
  const m = normalizeSeenMark(v);
  const node = (v as { node?: unknown } | null)?.node;
  return m && typeof node === 'string' && node ? { ...m, node } : null;
};
/** A stored entry of a `how` this release does not know: kept as written. */
const foreignOf = (v: unknown): boolean => !!v && typeof v === 'object' && typeof (v as { how?: unknown }).how === 'string' && (v as { how?: unknown }).how !== 'acknowledged';
const publicOf = (m: StoredMark): SeenMark => ({ thread: m.thread, row: m.row, how: m.how, at: m.at, by: m.by, ...(m.reply ? { reply: true } : {}) });
const atOf = (m: { at: string }): number => Date.parse(m.at);

/** Each id a card on this node may name, to the thread living here it names now; a thread's own id wins over a `was`. */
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

/** The node each thread id this node holds a moved record of went to. */
function movedFrom(threads: Threads): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of threads) if (movedAway(t) && t.movedTo?.task) for (const id of [t.id, ...(Array.isArray(t.was) ? t.was : [])]) out.set(id, t.movedTo.task);
  return out;
}

/** The card's thread is one of the node's, by its id or in a `was` (the route's 404 unknown_thread). */
export const threadKnownOn = (threads: Threads, thread: string): boolean => idsOn(threads).has(thread);

type Read = { marks: StoredMark[]; foreign: unknown[]; since: string | null; text: string | null };
type StoreRead = Read | { bad: string } | { newer: number };

let parses = 0;
/** Tests: how many times the file was parsed. */
export const _cardSeenParsesForTesting = (): number => parses;

/** The file's text parsed: its marks, or why it holds no store of this shape. */
function parsed(text: string | null): StoreRead {
  if (text === null || !text.trim()) return { marks: [], foreign: [], since: null, text };
  parses += 1;
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { bad: 'not JSON' }; }
  const x = v as { v?: unknown; since?: unknown; marks?: unknown } | null;
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { bad: `not an object (${Array.isArray(x) ? 'a list' : String(x === null ? null : typeof x)})` };
  if (typeof x.v === 'number' && x.v > CARD_SEEN_VERSION) return { newer: x.v };
  if (x.v !== CARD_SEEN_VERSION || !Array.isArray(x.marks)) return { bad: `not version ${CARD_SEEN_VERSION} with a list of marks` };
  const since = typeof x.since === 'string' && Number.isFinite(Date.parse(x.since)) ? x.since : null;
  return { marks: x.marks.map(storedOf).filter((m): m is StoredMark => !!m), foreign: x.marks.filter(foreignOf), since, text };
}

async function readText(): Promise<string | null> {
  try {
    return await fs.readFile(cardSeenFile(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

/** The last parse of the file, by its inode, mtime and size (S6): a read parses again only when the file changed. */
let held: { ino: number; mtimeMs: number; size: number; file: string; r: StoreRead } | null = null;

async function readHeld(): Promise<StoreRead> {
  const file = cardSeenFile();
  let st: { ino: number; mtimeMs: number; size: number };
  try {
    st = await fs.stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') { held = null; return parsed(null); }
    throw err;
  }
  if (held && held.file === file && held.ino === st.ino && held.mtimeMs === st.mtimeMs && held.size === st.size) return held.r;
  const r = parsed(await readText());
  held = { ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, file, r };
  return r;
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

/** One locked read-change-write of the file; `marks` undefined: nothing written (except a store's first `since`). */
async function changeStore<T>(fn: (marks: StoredMark[]) => Promise<{ marks?: StoredMark[]; out: T }>, now = new Date()): Promise<T> {
  const file = cardSeenFile();
  await ensureDir(path.dirname(file));
  return withFileLock(file, async () => {
    const r = parsed(await readText());
    if ('newer' in r) throw new CardSeenNewer(r.newer);
    let cur: Read = { marks: [], foreign: [], since: null, text: null };
    if ('bad' in r) await setAside(file, r.bad);
    else cur = r;
    const { marks: next, out } = await fn(cur.marks);
    const since = cur.since ?? now.toISOString();
    if (next || !cur.since) {
      const text = `${JSON.stringify({ v: CARD_SEEN_VERSION, since, marks: [...(next ?? cur.marks), ...cur.foreign] })}\n`;
      if (text !== cur.text) await writeJsonText(file, text, { always: true });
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

/** The file's header rules: marks re-homed with their threads, the written node's marks of threads it no longer holds, marks of deleted tasks, the cap. */
async function pruned(marks: StoredMark[], node: string, threads: Threads): Promise<StoredMark[]> {
  const ids = idsOn(threads);
  // A thread moved here keeps its id: its marks written on the node it left are this node's now; and
  // one this node moved away is the other node's at once, so neither sweep of a moved record takes them.
  const names = namesHere(threads);
  const went = movedFrom(threads);
  let out = marks.map((m) => {
    if (m.node !== node && names.has(m.thread)) return { ...m, node };
    const to = m.node === node && !names.has(m.thread) ? went.get(m.thread) : undefined;
    return to ? { ...m, node: to } : m;
  });
  out = out.filter((m) => m.node !== node || ids.has(m.thread) || went.has(m.thread));
  const live = await tasksThatExist([...new Set(out.map((m) => m.node))].filter((n) => n !== node));
  if (live) out = out.filter((m) => m.node === node || live.has(m.node));
  if (out.length > MAX_MARKS) {
    // A session's marks go first, then his, the oldest first (Array.prototype.sort is stable).
    const rank = (m: StoredMark) => (m.by === HUMAN_BY ? 1 : 0);
    out = [...out].sort((a, b) => rank(a) - rank(b) || atOf(a) - atOf(b)).slice(-MAX_MARKS);
  }
  return out;
}

const threadsOf = async (t: ThreadsNow): Promise<Threads> => (typeof t === 'function' ? t() : t);

/** The seen marks of node `node`'s cards (its `threads` now), one per card and writer, oldest first, read from `r`. */
function marksOn(r: StoreRead, threads: Threads): SeenMark[] {
  if (!('marks' in r)) return [];
  const names = namesHere(threads);
  return r.marks.filter((m) => names.has(m.thread)).map(publicOf).sort((a, b) => atOf(a) - atOf(b));
}

/** What a read answers: a node's marks, and when the store began (null: unknown, so no card counts as earlier). */
export interface CardSeenRead { marks: SeenMark[]; since: string | null }

const readOrNone = (node: string) => readHeld().catch((err: unknown): StoreRead => {
  log.task.warn('card seen store: not read, no marks answered', { taskId: node, error: err instanceof Error ? err.message : String(err) });
  return { bad: 'not read' };
});

/** The seen marks of the cards of node `node` (its `threads` now), each named as its card named its thread, oldest first. Never throws. */
export async function cardSeenOf(node: string, threads: Threads): Promise<SeenMark[]> {
  return marksOn(await readOrNone(node), threads);
}

/**
 * A node's marks and the store's `since`. A store not begun yet begins now (its `since` written once,
 * so cards drawn before it stay seen "Earlier"); a store this release cannot write answers no `since`. Never throws.
 */
export async function cardSeenRead(node: string, threads: Threads): Promise<CardSeenRead> {
  let r = await readOrNone(node);
  if ('marks' in r && !r.since) {
    await changeStore(async () => ({ out: null })).catch((err: unknown) => log.task.warn('card seen store: its start not written', { taskId: node, error: err instanceof Error ? err.message : String(err) }));
    r = await readOrNone(node);
  }
  return { marks: marksOn(r, threads), since: 'marks' in r ? r.since : null };
}

/** Several nodes' marks from one read of the file (the counts across nodes), by node. Never throws. */
export async function cardSeenOfMany(nodes: ReadonlyArray<{ node: string; threads: Threads }>): Promise<Map<string, SeenMark[]>> {
  const r = await readOrNone(nodes[0]?.node ?? '');
  return new Map(nodes.map(({ node, threads }) => [node, marksOn(r, threads)]));
}

/** A write of a card's mark: the mark, or the card's thread is none of the node's. */
export type Marked = { mark: SeenMark } | { refused: 'unknown_thread' };

/**
 * An Acknowledge of one card of node `node` by `by`, its thread as the card names it, replacing only
 * that writer's older mark of the card. `threads`: the node's threads, or how to read them (read inside the lock).
 * `reply`: beside a press that names the card's reply (card-seen.ts SeenMark).
 */
export async function markCardSeen(node: string, card: CardRef, by: string, threads: ThreadsNow, now = new Date(), reply = false): Promise<Marked> {
  const mark: SeenMark = { thread: card.thread, row: card.row, how: 'acknowledged', at: now.toISOString(), by, ...(reply ? { reply: true } : {}) };
  const key = seenWriterKeyOf(mark);
  return changeStore<Marked>(async (marks) => {
    const ts = await threadsOf(threads);
    if (!threadKnownOn(ts, card.thread)) return { out: { refused: 'unknown_thread' } };
    const kept = marks.filter((m) => seenWriterKeyOf(m) !== key);
    kept.push({ ...mark, node });
    return { marks: await pruned(kept, node, ts), out: { mark } };
  }, now);
}

/** What an Undo of a card did: the mark it took off, or why it took none. */
export type Unmarked = { mark: SeenMark } | { refused: 'no_mark' | 'undo_gone' };

/**
 * The Undo of `by`'s own mark of a card, while it is within SEEN_UNDO_MS of `now` (the server's
 * clock); past it, refused and the mark stays. Another writer's mark of the card is never touched.
 */
export async function unmarkCardSeen(node: string, card: CardRef, by: string, threads: ThreadsNow, now = Date.now()): Promise<Unmarked> {
  const key = seenWriterKeyOf({ ...card, by });
  return changeStore<Unmarked>(async (marks) => {
    const mine = marks.find((m) => seenWriterKeyOf(m) === key);
    if (!mine) return { out: { refused: 'no_mark' } };
    if (now - atOf(mine) > SEEN_UNDO_MS) return { out: { refused: 'undo_gone' } };
    return { marks: await pruned(marks.filter((m) => m !== mine), node, await threadsOf(threads)), out: { mark: publicOf(mine) } };
  });
}
