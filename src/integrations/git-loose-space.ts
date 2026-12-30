/**
 * The space a repo's loose objects take: how much, and giving it back without rewriting the big
 * packs. git-maintenance.ts runs it between the weekly gcs, and while a gc waits for disk space.
 */

import fs from 'node:fs';
import path from 'node:path';
import { log } from '../logging/index.js';
import { GitStopped, execGitArgsGroup, execGitGroup } from './git-sync.js';
import { BRAKE_POLL_MS, GC_TIMEOUT_MS, execRepack, readDisk, repackBrake, reserveForRepack, type ReadDisk } from './git-repack-room.js';

/** The fan-out dirs estimateLooseBytes reads: 16 of the 256, spread across the hash space. */
export const LOOSE_SAMPLE_DIRS: readonly string[] = Array.from({ length: 16 }, (_, i) => (i * 16 + 7).toString(16).padStart(2, '0'));

/** Disk space a file takes (its blocks, as `git count-objects` counts it); its length where blocks are not reported. */
function diskBytes(st: fs.Stats): number {
  return st.blocks > 0 ? st.blocks * 512 : st.size;
}

/** The loose objects of one fan-out dir and the disk space each takes; a dir it cannot read is empty. */
async function looseObjectsIn(gitDir: string, fanout: string): Promise<{ name: string; bytes: number }[]> {
  const dir = path.join(gitDir, 'objects', fanout);
  // Object files only: a crashed write's tmp_obj_* is debris, not an object.
  const names = (await fs.promises.readdir(dir).catch(() => [] as string[])).filter((n) => /^[0-9a-f]{38,62}$/.test(n));
  const out: { name: string; bytes: number }[] = [];
  for (let i = 0; i < names.length; i += 256) {
    out.push(...await Promise.all(names.slice(i, i + 256).map((name) =>
      fs.promises.stat(path.join(dir, name)).then((st) => ({ name, bytes: diskBytes(st) }), () => ({ name, bytes: 0 })))));
  }
  return out;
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
  for (const d of sampleDirs) for (const o of await looseObjectsIn(gitDir, d)) sampled += o.bytes;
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
  const prune = (): Promise<string> => execGitGroup('nice -n 10 git prune --expire=1.hour.ago', { cwd: repoDir, timeout: GC_TIMEOUT_MS, background: true });
  const needBytes = await estimateLooseBytes(gitDir);
  if (needBytes < packFrom) { await prune(); return; }
  const room = await reserveForRepack({ gitDir, needBytes, label: 'packing the data repo\'s loose objects', lastResort: true, readDisk: read });
  if (room.ok) {
    try {
      const ask = repackBrake(gitDir, await (read ?? readDisk)(gitDir), read);
      await execRepack('nice -n 10 git -c pack.threads=1 -c pack.windowMemory=256m repack -d -q', repoDir, room.reservation, { ask, everyMs: BRAKE_POLL_MS });
      await prune();
      return;
    } catch (err) {
      // Someone else filled the disk meanwhile: on as if there had been no room, it is needed more now.
      if (!(err instanceof GitStopped)) throw err;
      log.git.warn('git-maintenance: packing the loose objects in pieces instead', { repo: repoDir, why: err.message });
    } finally {
      await room.reservation.release();
    }
  }
  await prune();
  await packLooseInPieces(repoDir, gitDir, read ?? readDisk);
}

/**
 * `repack -d` for a disk that may not hold the whole pile twice: some of the loose objects at a time,
 * each piece at most a quarter of what is free then, its loose copies dropped before the next. An
 * object too large for a piece of its own stays loose. Several smaller packs instead of one; the next
 * gc joins them.
 */
async function packLooseInPieces(repoDir: string, gitDir: string, read: ReadDisk): Promise<void> {
  // Sync is paused meanwhile: what is left after this waits for the next pass.
  const deadline = Date.now() + GC_TIMEOUT_MS;
  const room = async (): Promise<number> => ((await read(gitDir))?.freeBytes ?? 0) / 4;
  let limit = await room();
  let ids: string[] = [];
  let bytes = 0;
  let tooLarge = 0;
  const packPiece = async (): Promise<void> => {
    if (ids.length > 0) {
      await execGitArgsGroup(
        ['-c', 'pack.threads=1', '-c', 'pack.windowMemory=256m', 'pack-objects', '-q', '--incremental', '--non-empty', path.join(gitDir, 'objects', 'pack', 'pack')],
        { cwd: repoDir, timeout: GC_TIMEOUT_MS, input: ids.join('\n') + '\n', nice: true, background: true },
      );
      await execGitGroup('nice -n 10 git prune-packed -q', { cwd: repoDir, timeout: GC_TIMEOUT_MS, background: true });
    }
    ids = [];
    bytes = 0;
    limit = await room();
  };
  for (let i = 0; i < 256; i++) {
    const d = i.toString(16).padStart(2, '0');
    const objects = await looseObjectsIn(gitDir, d);
    for (const o of objects) {
      if (bytes + o.bytes > limit) await packPiece();
      if (Date.now() > deadline) return;
      if (o.bytes > limit) { tooLarge++; continue; }
      ids.push(d + o.name);
      bytes += o.bytes;
    }
  }
  await packPiece();
  if (tooLarge) log.git.warn('git-maintenance: loose objects left loose, each too large to pack in the free disk space', { repo: repoDir, objects: tooLarge });
}
