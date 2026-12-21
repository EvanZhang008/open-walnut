/**
 * Where the sweep's batches are kept for their Undo (thread-sweep-batch.ts: what a batch is and how
 * it is taken back): `WALNUT_HOME/local/sweep-batches.json`, compact JSON `{ v: 1, batches: SweepBatch[] }`,
 * oldest first, read and written under the file's lock (withFileLock) and replaced atomically
 * (writeJsonText: a temp file renamed in). On disk so an Undo inside its 15 minutes still works after
 * the server restarted (a deploy restarts it up to once an hour; kept in memory only, 2026-12, a
 * pending Undo answered 410 after one).
 *
 * The file holds only batches still in reach: each write drops the expired ones, an Undo takes its
 * batch out once its last node is written (whole until then: one read and one write of the file per
 * Undo, however many nodes), and the file is removed when none is left. No file (a data home an older release wrote,
 * or nothing pending) reads as no batch. Text that is not JSON reads as no batch and is replaced by the
 * next batch kept (said once in the log). A file a newer release wrote (a `v` above ours, or JSON of a
 * shape this release does not know) and a file that cannot be read are NEVER written over: a release
 * gone back to must not destroy what the newer one kept (compare card-seen-store.ts, `newer_store`).
 * A batch whose rows are not this release's shape makes the whole file a newer release's (isBatch), so
 * an Undo never runs on rows it cannot read and no write drops them.
 *
 * Whenever the file is not to be written, or the disk would not take a write, the batch is kept in
 * this process's memory instead (`unsaved`): the cards it read are read already, so the act still
 * answers and its Undo works until a restart, as before the file existed. No read error makes an Undo
 * fail: it answers from memory, else that no batch by that id is kept.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { withFileLock } from '../../utils/file-lock.js';
import { ensureDir, writeJsonText } from '../../utils/fs.js';
import { SWEEP_BATCHES_MAX, SWEEP_BATCH_MS, type SweepBatch, type SweepRead } from './thread-sweep-batch.js';

/**
 * Under `local/`, the data home's per-machine folder: 15 minutes of one server's state, which git-sync
 * never commits (`/local/` in its ignore rules) and a move of the leader's data never carries
 * (home-manifest: `local.sweep-batches`, machine). Not under `org/`, which is the leader's data.
 */
export const sweepBatchesFile = (): string => path.join(WALNUT_HOME, 'local', 'sweep-batches.json');
/** The store's shape version (`v`). */
export const SWEEP_BATCHES_VERSION = 1;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A press record as its Undo reads it (thread-ack-undo.ts validAckUndo's shape, without its age limit: the batch has its own). */
const isRecord = (r: unknown): boolean => isObject(r) && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at))
  && Array.isArray(r.boxes) && r.boxes.every((b: unknown) => typeof b === 'string') && isObject(r.fields)
  && (r.messages === undefined || isObject(r.messages));
/** One row as undoOlderIn reads it: the node, the thread, what it named, the press record and what stood. */
const isRead = (v: unknown): boolean => isObject(v) && typeof v.task === 'string' && typeof v.thread === 'string' && Array.isArray(v.acks) && isRecord(v.record) && isObject(v.stood);
const isBatch = (v: unknown): v is SweepBatch => {
  const b = v as Partial<SweepBatch> | null;
  return !!b && typeof b === 'object' && typeof b.id === 'string' && typeof b.at === 'number' && Number.isFinite(b.at) && typeof b.by === 'string' && Array.isArray(b.read) && b.read.every(isRead);
};

/** The batches the disk would not take, by id: in reach of their Undo while this process lives. */
const unsaved = new Map<string, SweepBatch>();

/**
 * The file is not this process's to write: a newer release wrote it (`newer`: a `v` above ours, or JSON
 * of a shape this release does not know), or it cannot be read at all (`unreadable`: a read error
 * other than "no file"). It is left exactly as it is, and this process keeps its batches in memory.
 */
class StoreClosed extends Error {
  constructor(readonly why: 'newer' | 'unreadable', detail: string) { super(`the kept batches are not this release's to write (${why}): ${detail}`); }
}

const said = new Set<string>();
/** One warning per kind in a process: every ack and every Undo reads the file. */
function sayOnce(kind: string, message: string, data: Record<string, unknown>): void {
  if (said.has(kind)) return;
  said.add(kind);
  log.task.warn(message, data);
}

/**
 * The batches the file holds, oldest first. None when there is no file. Text that is not JSON (a write
 * cut off by a full disk) reads as none and is replaced by the next write, said once. Anything else
 * this release cannot read throws StoreClosed and is never written over.
 */
async function readBatches(file: string): Promise<SweepBatch[]> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return [];
    // Not a file this process can ever read (a folder in its place, no permission): closed. Anything
    // else (too many files open, a failing read) passes: thrown on, and the caller tries again.
    if (code === 'EISDIR' || code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR') throw new StoreClosed('unreadable', err instanceof Error ? err.message : String(err));
    throw err;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    sayOnce('corrupt', 'threads sweep: the kept batches are not JSON, none is in reach and the next batch replaces the file', { file });
    return [];
  }
  // A batch of another shape under our version is a newer release's too: dropping it here would write the file back without it.
  if (isObject(data) && data.v === SWEEP_BATCHES_VERSION && Array.isArray(data.batches) && data.batches.every(isBatch)) return data.batches;
  throw new StoreClosed('newer', isObject(data) && typeof data.v === 'number' && data.v !== SWEEP_BATCHES_VERSION ? `store version ${data.v}` : 'another shape');
}

/** A store this process may not write, or could not: said once, and the caller answers from memory. */
function closedSaid(err: unknown, file: string): void {
  const why = err instanceof StoreClosed ? err.why : 'failed';
  sayOnce(why, 'threads sweep: the kept batches\' file is left as it is, batches are kept in memory until a restart', { file, why, error: err instanceof Error ? err.message : String(err) });
}

/** One locked read-change-write of the file: `fn` answers the batches to keep (undefined: as they are). */
async function changeBatches<T>(fn: (batches: SweepBatch[]) => { keep?: SweepBatch[]; out: T }, timeoutMs?: number, tidy = false): Promise<T> {
  const file = sweepBatchesFile();
  await ensureDir(path.dirname(file));
  return withFileLock(file, async () => {
    const cur = await readBatches(file);
    const { keep, out } = fn(cur);
    try {
      if (keep && keep.length) await writeJsonText(file, `${JSON.stringify({ v: SWEEP_BATCHES_VERSION, batches: keep })}\n`, { always: true });
      else if (keep) await fs.rm(file, { force: true });
    } catch (err) {
      // `tidy`: the write only drops what ran out, and the answer read stands without it (a full disk).
      if (!tidy) throw err;
      sayOnce('tidy', 'threads sweep: the expired batches could not be dropped from the file, they stay until a write goes through', { file, error: err instanceof Error ? err.message : String(err) });
    }
    return out;
  }, timeoutMs === undefined ? {} : { timeoutMs });
}

/** How long keeping a batch waits for the file's lock: the act's answer waits on it, and a batch not written is kept in memory. */
const KEEP_LOCK_MS = 1000;
/** How long an Undo waits for it before it says "try again". */
const FIND_LOCK_MS = 3000;

const inReach = (b: SweepBatch, now: number): boolean => now - b.at <= SWEEP_BATCH_MS;

/** Keep `batch` for its Undo; the expired ones go, and beyond SWEEP_BATCHES_MAX the oldest. */
export async function keepSweepBatch(batch: SweepBatch, now: number = Date.now()): Promise<void> {
  for (const [id, b] of unsaved) if (!inReach(b, now)) unsaved.delete(id);
  try {
    await changeBatches((cur) => {
      const keep = [...cur.filter((b) => b.id !== batch.id && inReach(b, now)), batch];
      return { keep: keep.slice(Math.max(0, keep.length - SWEEP_BATCHES_MAX)), out: undefined };
    }, KEEP_LOCK_MS);
    unsaved.delete(batch.id);
  } catch (err) {
    // The cards are read already: the act is not failed for its Undo's file. In reach until a restart.
    closedSaid(err, sweepBatchesFile());
    unsaved.set(batch.id, batch);
    while (unsaved.size > SWEEP_BATCHES_MAX) unsaved.delete(unsaved.keys().next().value as string);
  }
}

/** Why a batch cannot be taken back: its 15 minutes ran out, or no batch by that id is kept (taken back already, or never made). */
export type SweepBatchGone = 'expired' | 'unknown';

/**
 * The batch `id` while it is in reach at `now`, LEFT where it is kept; else why not (`gone`). An
 * expired batch is dropped by this call, so a second ask reads `unknown`.
 *
 * The Undo's writes go node by node, and the batch stays kept, whole, until they are done
 * (leaveSweepBatch): taken out before them, a restart after 3 of 10 nodes lost the other 7 and the
 * next try answered "nothing was changed" (review of 2026-12-21). A row tried twice is safe: an Undo
 * puts back only a mark that still stands as the batch left it (thread-sweep-batch.ts undoOlderIn).
 * Throws what is not an answer about the batch (the file's lock held, a failing disk): try again.
 */
export async function findSweepBatch(id: string, now: number = Date.now(), lockMs: number = FIND_LOCK_MS): Promise<{ batch: SweepBatch } | { gone: SweepBatchGone }> {
  const held = unsaved.get(id);
  if (held) {
    if (inReach(held, now)) return { batch: held };
    unsaved.delete(id);
    return { gone: 'expired' };
  }
  try {
    return await changeBatches<{ batch: SweepBatch } | { gone: SweepBatchGone }>((cur) => {
      const found = cur.find((b) => b.id === id);
      const live = found && inReach(found, now);
      const keep = cur.filter((b) => inReach(b, now));
      return { ...(keep.length !== cur.length ? { keep } : {}), out: live ? { batch: found } : { gone: found ? 'expired' as const : 'unknown' as const } };
    }, lockMs, true);
  } catch (err) {
    // A passing failure (the lock held, too many files open) is no answer about the batch: thrown on, so
    // the caller says "try again" and the Undo stays offered (a 410 took the key away for good).
    if (!(err instanceof StoreClosed)) throw err;
    // A file this process may not read holds no batch of its own (those are in memory, read above): none by that id.
    closedSaid(err, sweepBatchesFile());
    return { gone: 'unknown' };
  }
}

/**
 * What is left of batch `id` to take back (`read`: the rows not written yet); none left: the batch is
 * taken out (an Undo runs once). A batch no longer kept stays so. The route calls it once, with none,
 * when the Undo's last node is written: a try cut off before that leaves the batch whole, and the next
 * try writes every row again, which changes nothing of the rows already put back (undoOlderIn).
 */
export async function leaveSweepBatch(id: string, read: SweepRead[]): Promise<void> {
  const held = unsaved.get(id);
  if (held) {
    if (read.length) unsaved.set(id, { ...held, read }); else unsaved.delete(id);
    return;
  }
  await changeBatches((cur) => {
    if (!cur.some((b) => b.id === id)) return { out: undefined };
    return { keep: read.length ? cur.map((b) => (b.id === id ? { ...b, read } : b)) : cur.filter((b) => b.id !== id), out: undefined };
  });
}

const undoing = new Map<string, Promise<unknown>>();

/** One Undo of batch `id` at a time in this process: a second press waits, then finds the batch taken back. */
export function oneSweepUndo<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (undoing.get(id) ?? Promise.resolve()).then(fn, fn);
  const settled = next.then(() => undefined, () => undefined);
  undoing.set(id, settled);
  void settled.then(() => { if (undoing.get(id) === settled) undoing.delete(id); });
  return next;
}

/** Tests only: every kept batch reads as made `ms` earlier. */
export async function ageSweepBatches(ms: number): Promise<void> {
  await changeBatches((cur) => ({ keep: cur.map((b) => ({ ...b, at: b.at - ms })), out: undefined }));
}

/** Tests only: no batch kept. */
export async function forgetSweepBatches(): Promise<void> {
  unsaved.clear();
  said.clear();
  await changeBatches(() => ({ keep: [], out: undefined }));
}
