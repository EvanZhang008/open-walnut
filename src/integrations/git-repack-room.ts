/**
 * Room on the disk for a git command that writes a repo's packs anew.
 *
 * `git gc` (its `repack -A`/`--cruft`) writes the whole new pack before it deletes the old ones, so
 * for a while the repo takes its size twice. On 2026-12-23 the weekly gc of a data repo with 4.9 GiB
 * of packs started on a disk with 12 GiB free (98% used). So whoever starts one asks here first, and
 * waits when the answer is no; git-maintenance.ts keeps the wait and looks again every hour.
 *
 * The room is asked of the one ledger every heavy temporary writer uses (core/disk-reserve.ts), so a
 * restore drill or a test server that is writing now is counted too. Two things differ from those
 * writers, because a gc is also what GIVES space back, on disks of every size:
 *  - the floor is a share of a small disk, not 13 GiB of it (a 20 GB cloud box would never gc);
 *  - after a week of waiting the floor drops to what keeps the disk watermark out of its write
 *    block (core/disk-watermark.ts CRITICAL_*), so a disk that is always fairly full still gets one.
 *
 * Guard: tests/integrations/git-repack-room.test.ts lists every git command in src/ that packs a
 * repo, and fails on a new one that does not ask.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { reserveDisk, startFloorBytes, type ReserveResult } from '../core/disk-reserve.js';
import { CRITICAL_MIN_AVAIL_BYTES, CRITICAL_PCT, HYSTERESIS_AVAIL_BYTES, WARN_PCT } from '../core/disk-watermark.js';
import { execGitGroup } from './git-sync.js';

/** Hard budget for one gc or repack: group-killed past this (see execGitGroup). */
export const GC_TIMEOUT_MS = 30 * 60_000;

export interface DiskReading {
  freeBytes: number;
  totalBytes: number;
}
export type ReadDisk = (dir: string) => Promise<DiskReading | null>;

/** The file system `dir` is on; null when it does not say (then nothing is refused). */
export const readDisk: ReadDisk = async (dir) => {
  try {
    const st = await fsp.statfs(dir);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    return Number.isFinite(freeBytes) && Number.isFinite(totalBytes) ? { freeBytes, totalBytes } : null;
  } catch {
    return null;
  }
};

/** A write this small a share of the free space needs no floor: a small repo on a full disk is still maintained. */
const SMALL_SHARE = 0.05;
/** Points of the disk kept clear of the write block's own percent (used% is rounded, others write too). */
const CRITICAL_MARGIN_PCT = 2;

/**
 * Free bytes that must be left once `needBytes` are written. `lastResort`: only what keeps the disk
 * out of the write block, which needs BOTH a high used% and few free bytes, so either is enough.
 */
export function repackFloor(needBytes: number, disk: DiskReading, lastResort = false): number {
  if (needBytes <= disk.freeBytes * SMALL_SHARE) return 0;
  const usual = Math.min(startFloorBytes(), disk.totalBytes * (100 - WARN_PCT) / 100);
  if (!lastResort) return usual;
  return Math.min(usual, CRITICAL_MIN_AVAIL_BYTES + HYSTERESIS_AVAIL_BYTES, disk.totalBytes * (100 - CRITICAL_PCT + CRITICAL_MARGIN_PCT) / 100);
}

/** The most a full repack can write: every pack it replaces, with its index. A pack with a `.keep` is left alone. */
export function packBytesToRewrite(gitDir: string): number {
  const packDir = path.join(gitDir, 'objects', 'pack');
  let names: string[] = [];
  try { names = fs.readdirSync(packDir); } catch { return 0; }
  const kept = new Set(names.filter((n) => n.endsWith('.keep')).map((n) => n.slice(0, -'.keep'.length)));
  let total = 0;
  for (const n of names) {
    if (!n.startsWith('pack-') || kept.has(n.replace(/\.[^.]+$/, ''))) continue;
    try { total += fs.statSync(path.join(packDir, n)).size; } catch { /* raced */ }
  }
  return total;
}

/**
 * What a gc would really keep: the bytes of the objects a ref or the index reaches, without the
 * branches that gc drops first (`droppedBranches`). A repo that is mostly dead history needs far
 * less room than its packs take, and is the one whose gc matters most: 9.5 GB of packs held 1.7 GB
 * on the box that filled up on 2026-08-12. Read only. A walk of the whole history (the one gc makes
 * itself), so it is asked only when the packs' own size does not fit. Null: git could not say
 * (older than 2.31, or out of time).
 */
export async function reachableBytes(repoDir: string, droppedBranches: readonly string[]): Promise<number | null> {
  const excludes = droppedBranches
    .filter((b) => /^[\w.-]+$/.test(b))
    .map((b) => `--exclude=refs/heads/${b} `).join('');
  try {
    const out = await execGitGroup(
      `nice -n 10 git rev-list --objects --disk-usage --indexed-objects ${excludes}--all`,
      { cwd: repoDir, timeout: 15 * 60_000 },
    );
    const bytes = Number(out.trim());
    return out.trim() !== '' && Number.isFinite(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

/** Asks for the room to write `needBytes` of packs into `gitDir`. Release the reservation once git ended. */
export async function reserveForRepack(opts: {
  gitDir: string;
  needBytes: number;
  label: string;
  lastResort?: boolean;
  readDisk?: ReadDisk;
}): Promise<ReserveResult> {
  const read = opts.readDisk;
  const disk = await (read ?? readDisk)(opts.gitDir);
  return reserveDisk({
    path: opts.gitDir,
    needBytes: opts.needBytes,
    label: opts.label,
    floorBytes: disk ? repackFloor(opts.needBytes, disk, opts.lastResort) : 0,
    ...(read ? { freeBytes: async (dir: string) => (await read(dir))?.freeBytes ?? null } : {}),
  });
}
