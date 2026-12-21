/**
 * Where the sweep's batches are kept for their Undo (thread-sweep-batch.ts: what a batch is and how
 * it is taken back): `WALNUT_HOME/org/sweep-batches.json`, compact JSON `{ v: 1, batches: SweepBatch[] }`,
 * oldest first, read and written under the file's lock (withFileLock) and replaced atomically
 * (writeJsonText: a temp file renamed in). On disk so an Undo inside its 15 minutes still works after
 * the server restarted (a deploy restarts it up to once an hour; kept in memory only, 2026-12, a
 * pending Undo answered 410 after one).
 *
 * The file holds only batches still in reach: each write drops the expired ones, an Undo takes its
 * batch out once its last node is written (the rows not written yet stay kept meanwhile), and the
 * file is removed when none is left. No file (a data home an older release wrote,
 * or nothing pending) reads as no batch. A file this release cannot read (bad JSON, another shape, a
 * newer `v`) reads as no batch and is replaced by the next batch kept: a lost batch only means an
 * Undo that says it is too late, never a wrong write. A batch whose rows are not this release's shape
 * is left out the same way (isBatch), so an Undo never runs on rows it cannot read.
 *
 * A batch the disk would not take (a full disk, a file that cannot be written) is kept in this
 * process's memory instead (`unsaved`): the cards it read are read already, so the act still answers
 * and its Undo works until a restart, as before the file existed.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { withFileLock } from '../../utils/file-lock.js';
import { ensureDir, writeJsonText } from '../../utils/fs.js';
import { SWEEP_BATCHES_MAX, SWEEP_BATCH_MS, type SweepBatch, type SweepRead } from './thread-sweep-batch.js';

export const sweepBatchesFile = (): string => path.join(WALNUT_HOME, 'org', 'sweep-batches.json');
/** The store's shape version (`v`). */
export const SWEEP_BATCHES_VERSION = 1;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** One row as undoOlderIn reads it: the node, the thread, what it named, the press record and what stood. */
const isRead = (v: unknown): boolean => isObject(v) && typeof v.task === 'string' && typeof v.thread === 'string' && Array.isArray(v.acks) && isObject(v.record) && isObject(v.stood);
const isBatch = (v: unknown): v is SweepBatch => {
  const b = v as Partial<SweepBatch> | null;
  return !!b && typeof b === 'object' && typeof b.id === 'string' && typeof b.at === 'number' && Number.isFinite(b.at) && typeof b.by === 'string' && Array.isArray(b.read) && b.read.every(isRead);
};

/** The batches the disk would not take, by id: in reach of their Undo while this process lives. */
const unsaved = new Map<string, SweepBatch>();

/** The batches the file holds, oldest first; none when it is missing or not this release's shape. */
async function readBatches(file: string): Promise<SweepBatch[]> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const data = JSON.parse(text) as { v?: unknown; batches?: unknown };
    if (data?.v === SWEEP_BATCHES_VERSION && Array.isArray(data.batches)) return data.batches.filter(isBatch);
  } catch { /* said below */ }
  log.task.warn('threads sweep: the kept batches could not be read, none is in reach', { file });
  return [];
}

/** One locked read-change-write of the file: `fn` answers the batches to keep (undefined: as they are). */
async function changeBatches<T>(fn: (batches: SweepBatch[]) => { keep?: SweepBatch[]; out: T }): Promise<T> {
  const file = sweepBatchesFile();
  await ensureDir(path.dirname(file));
  return withFileLock(file, async () => {
    const cur = await readBatches(file);
    const { keep, out } = fn(cur);
    if (keep && keep.length) await writeJsonText(file, `${JSON.stringify({ v: SWEEP_BATCHES_VERSION, batches: keep })}\n`, { always: true });
    else if (keep) await fs.rm(file, { force: true });
    return out;
  });
}

const inReach = (b: SweepBatch, now: number): boolean => now - b.at <= SWEEP_BATCH_MS;

/** Keep `batch` for its Undo; the expired ones go, and beyond SWEEP_BATCHES_MAX the oldest. */
export async function keepSweepBatch(batch: SweepBatch, now: number = Date.now()): Promise<void> {
  for (const [id, b] of unsaved) if (!inReach(b, now)) unsaved.delete(id);
  try {
    await changeBatches((cur) => {
      const keep = [...cur.filter((b) => b.id !== batch.id && inReach(b, now)), batch];
      return { keep: keep.slice(Math.max(0, keep.length - SWEEP_BATCHES_MAX)), out: undefined };
    });
    unsaved.delete(batch.id);
  } catch (err) {
    // The cards are read already: the act is not failed for its Undo's file. In reach until a restart.
    log.task.warn('threads sweep: a batch could not be kept on disk, its Undo is in reach until a restart', { batch: batch.id, error: err instanceof Error ? err.message : String(err) });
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
 * The Undo's writes go node by node, and the batch stays kept until they are done
 * (leaveSweepBatch): taken out before them, a restart after 3 of 10 nodes lost the other 7 and the
 * next try answered "nothing was changed" (review of 2026-12-21). A row tried twice is safe: an Undo
 * puts back only a mark that still stands as the batch left it (thread-sweep-batch.ts undoOlderIn).
 */
export async function findSweepBatch(id: string, now: number = Date.now()): Promise<{ batch: SweepBatch } | { gone: SweepBatchGone }> {
  const held = unsaved.get(id);
  if (held) {
    if (inReach(held, now)) return { batch: held };
    unsaved.delete(id);
    return { gone: 'expired' };
  }
  return changeBatches<{ batch: SweepBatch } | { gone: SweepBatchGone }>((cur) => {
    const found = cur.find((b) => b.id === id);
    const live = found && inReach(found, now);
    const keep = cur.filter((b) => inReach(b, now));
    return { ...(keep.length !== cur.length ? { keep } : {}), out: live ? { batch: found } : { gone: found ? 'expired' as const : 'unknown' as const } };
  });
}

/**
 * What is left of batch `id` to take back (`read`, the rows of the nodes not written yet), after each
 * node's write; none left: the batch is taken out (an Undo runs once). A batch no longer kept stays so.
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
  await changeBatches(() => ({ keep: [], out: undefined }));
}
