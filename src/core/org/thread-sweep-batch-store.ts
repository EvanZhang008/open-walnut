/**
 * Where the sweep's batches are kept for their Undo (thread-sweep-batch.ts: what a batch is and how
 * it is taken back): `WALNUT_HOME/org/sweep-batches.json`, compact JSON `{ v: 1, batches: SweepBatch[] }`,
 * oldest first, read and written under the file's lock (withFileLock) and replaced atomically
 * (writeJsonText: a temp file renamed in). On disk so an Undo inside its 15 minutes still works after
 * the server restarted (a deploy restarts it up to once an hour; kept in memory only, 2026-12, a
 * pending Undo answered 410 after one).
 *
 * The file holds only batches still in reach: each write drops the expired ones, an Undo takes its
 * batch out, and the file is removed when none is left. No file (a data home an older release wrote,
 * or nothing pending) reads as no batch. A file this release cannot read (bad JSON, another shape, a
 * newer `v`) reads as no batch and is replaced by the next batch kept: a lost batch only means an
 * Undo that says it is too late, never a wrong write.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { withFileLock } from '../../utils/file-lock.js';
import { ensureDir, writeJsonText } from '../../utils/fs.js';
import { SWEEP_BATCHES_MAX, SWEEP_BATCH_MS, type SweepBatch } from './thread-sweep-batch.js';

export const sweepBatchesFile = (): string => path.join(WALNUT_HOME, 'org', 'sweep-batches.json');
/** The store's shape version (`v`). */
export const SWEEP_BATCHES_VERSION = 1;

const isBatch = (v: unknown): v is SweepBatch => {
  const b = v as Partial<SweepBatch> | null;
  return !!b && typeof b === 'object' && typeof b.id === 'string' && typeof b.at === 'number' && Number.isFinite(b.at) && typeof b.by === 'string' && Array.isArray(b.read);
};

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
  await changeBatches((cur) => {
    const keep = [...cur.filter((b) => b.id !== batch.id && inReach(b, now)), batch];
    return { keep: keep.slice(Math.max(0, keep.length - SWEEP_BATCHES_MAX)), out: undefined };
  });
}

/** Why a batch cannot be taken back: its 15 minutes ran out, or no batch by that id is kept (taken back already, or never made). */
export type SweepBatchGone = 'expired' | 'unknown';

/**
 * The batch `id` while it is in reach at `now`, taken out of the file (an Undo runs once); else why
 * not (`gone`). An expired batch is dropped by this call, so a second ask reads `unknown`.
 */
export async function takeSweepBatch(id: string, now: number = Date.now()): Promise<{ batch: SweepBatch } | { gone: SweepBatchGone }> {
  return changeBatches<{ batch: SweepBatch } | { gone: SweepBatchGone }>((cur) => {
    const found = cur.find((b) => b.id === id);
    const keep = cur.filter((b) => b.id !== id && inReach(b, now));
    const changed = keep.length !== cur.length;
    if (!found) return { ...(changed ? { keep } : {}), out: { gone: 'unknown' as const } };
    return { keep, out: inReach(found, now) ? { batch: found } : { gone: 'expired' as const } };
  });
}

/** Tests only: every kept batch reads as made `ms` earlier. */
export async function ageSweepBatches(ms: number): Promise<void> {
  await changeBatches((cur) => ({ keep: cur.map((b) => ({ ...b, at: b.at - ms })), out: undefined }));
}

/** Tests only: no batch kept. */
export async function forgetSweepBatches(): Promise<void> {
  await changeBatches(() => ({ keep: [], out: undefined }));
}
