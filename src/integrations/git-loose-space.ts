/**
 * The space a repo's loose objects take: how much, and giving it back without rewriting the big
 * packs. git-maintenance.ts runs it between the weekly gcs, and while a gc waits for disk space.
 */

import fs from 'node:fs';
import path from 'node:path';
import { log } from '../logging/index.js';
import { execGitArgsGroup, execGitGroup } from './git-sync.js';
import { GC_TIMEOUT_MS, readDisk, reserveForRepack, type ReadDisk } from './git-repack-room.js';

/** The fan-out dirs estimateLooseBytes reads: 16 of the 256, spread across the hash space. */
export const LOOSE_SAMPLE_DIRS: readonly string[] = Array.from({ length: 16 }, (_, i) => (i * 16 + 7).toString(16).padStart(2, '0'));

/** Disk space a file takes (its blocks, as `git count-objects` counts it); its length where blocks are not reported. */
function diskBytes(st: fs.Stats): number {
  return st.blocks > 0 ? st.blocks * 512 : st.size;
}

/**
 * Loose-object bytes, estimated from a sample of the fan-out dirs, the way git's own
 * `gc --auto` counts (it reads objects/17 alone): object ids are uniform hashes, so 16 of the
 * 256 dirs hold a sixteenth of the objects. Bytes are disk space, as count-objects reports.
 * Async reads only, a sixteenth of the pile, and a dir it cannot read counts as empty.
 *
 * Never `git count-objects -v`: it stats every loose file, the larger the pile the slower,
 * and its timeout read as "nothing loose". On 2026-11-28 the Mac's 906k loose objects took
 * it two minutes, past its 60 s budget, so the repack never ran while they grew to 7.2 GiB,
 * and the slow repo then timed out the size sentinel's other measurement (a false alarm).
 */
export async function estimateLooseBytes(gitDir: string, sampleDirs: readonly string[] = LOOSE_SAMPLE_DIRS): Promise<number> {
  if (sampleDirs.length === 0) return 0;
  let sampled = 0;
  for (const d of sampleDirs) {
    const dir = path.join(gitDir, 'objects', d);
    let names: string[];
    try { names = await fs.promises.readdir(dir); } catch { continue; }
    // Object files only: a crashed write's tmp_obj_* is debris, not an object.
    const objects = names.filter((n) => /^[0-9a-f]{38,62}$/.test(n));
    for (let i = 0; i < objects.length; i += 256) {
      const sizes = await Promise.all(objects.slice(i, i + 256).map((n) =>
        fs.promises.stat(path.join(dir, n)).then(diskBytes, () => 0)));
      for (const size of sizes) sampled += size;
    }
  }
  return Math.round((sampled * 256) / sampleDirs.length);
}

/**
 * Free what the loose objects hold, without touching the big packs: pack them into one new pack and
 * drop the loose copies (`repack -d`, no `-a`), then drop the ones nothing reaches, with the weekly
 * gc's own expiry (1 hour, so an object a sync tick or a push is writing now is kept; reflogs and
 * the index still count as reaching). The repack alone cannot shrink such a pile: on 2026-11-28 the
 * Mac held 839k unreachable commits, the rewritten chains of compaction attempts that failed and
 * rolled back, and without the prune the loose trigger would fire every day on a pile it never
 * touches. Below `packFrom` loose bytes only the prune runs.
 *
 * It must work on a full disk, because it is what empties one (2026-11-16: 2.5 GB loose became
 * 20 MB, on a disk at 99%). So no room for the whole pile at its worst (nothing compresses further)
 * is no refusal: the prune goes first, it writes nothing, and the rest is packed in pieces.
 */
export async function freeLooseSpace(repoDir: string, gitDir: string, packFrom: number, read: ReadDisk | undefined): Promise<void> {
  const prune = (): Promise<string> => execGitGroup('nice -n 10 git prune --expire=1.hour.ago', { cwd: repoDir, timeout: GC_TIMEOUT_MS });
  const needBytes = await estimateLooseBytes(gitDir);
  if (needBytes < packFrom) { await prune(); return; }
  const room = await reserveForRepack({ gitDir, needBytes, label: 'packing the data repo\'s loose objects', lastResort: true, readDisk: read });
  if (room.ok) {
    try {
      await execGitGroup('nice -n 10 git -c pack.threads=1 -c pack.windowMemory=256m repack -d -q', { cwd: repoDir, timeout: GC_TIMEOUT_MS });
    } finally {
      await room.reservation.release();
    }
    await prune();
    return;
  }
  await prune();
  await packLooseInPieces(repoDir, gitDir, read ?? readDisk);
}

/**
 * `repack -d` for a disk that may not hold the whole pile twice: the loose objects of a few fan-out
 * dirs at a time, each piece at most a quarter of what is free then, its loose copies dropped before
 * the next. Several smaller packs instead of one; the next gc joins them.
 */
async function packLooseInPieces(repoDir: string, gitDir: string, read: ReadDisk): Promise<void> {
  const dirs = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
  const deadline = Date.now() + GC_TIMEOUT_MS;
  const perDir = Math.max(1, await estimateLooseBytes(gitDir) / dirs.length);
  for (let at = 0; at < dirs.length;) {
    // Sync is paused meanwhile: what is left waits for the next pass.
    if (Date.now() > deadline) return;
    const count = Math.floor(((await read(gitDir))?.freeBytes ?? 0) / 4 / perDir);
    if (count < 1) {
      log.git.warn('git-maintenance: no room to pack even a piece of the loose objects', { repo: repoDir, packedDirs: at });
      return;
    }
    const ids: string[] = [];
    for (const d of dirs.slice(at, at + count)) {
      const names = await fs.promises.readdir(path.join(gitDir, 'objects', d)).catch(() => [] as string[]);
      for (const n of names) if (/^[0-9a-f]{38,62}$/.test(n)) ids.push(d + n);
    }
    at += count;
    if (ids.length === 0) continue;
    await execGitArgsGroup(
      ['-c', 'pack.threads=1', '-c', 'pack.windowMemory=256m', 'pack-objects', '-q', '--incremental', '--non-empty', path.join(gitDir, 'objects', 'pack', 'pack')],
      { cwd: repoDir, timeout: GC_TIMEOUT_MS, input: ids.join('\n') + '\n' },
    );
    await execGitGroup('nice -n 10 git prune-packed -q', { cwd: repoDir, timeout: GC_TIMEOUT_MS });
  }
}
