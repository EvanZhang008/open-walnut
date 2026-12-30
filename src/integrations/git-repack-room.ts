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
 * A rewrite of the big pack only saves space, so it also keeps to the line this machine sets for its
 * tests and builds (disk-reserve.ts testRunFloors) for that first week: on 2026-12-30 one took a Mac
 * from 29.4 to 23.4 GiB free, where those have to stop.
 *
 * Guard: tests/integrations/git-repack-room.test.ts lists every git command in src/ that packs a
 * repo, and fails on a new one that does not ask.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pidAlive } from '../core/self-update/install-lock.js';
import { reserveDisk, startFloorBytes, testRunFloors, type DiskReservation, type ReserveResult } from '../core/disk-reserve.js';
import { CRITICAL_MIN_AVAIL_BYTES, CRITICAL_PCT, HYSTERESIS_AVAIL_BYTES, WARN_PCT } from '../core/disk-watermark.js';
import { execGitArgsGroup, execGitGroup } from './git-sync.js';

/** Hard budget for one gc or repack, in time this machine was awake: group-killed past this (see execGitGroup). */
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
export const SMALL_SHARE = 0.05;
/** The last resort's floor: this percent of the disk (2 points clear of the write block's own), or these bytes when fewer. */
export const LAST_RESORT_PCT = 100 - CRITICAL_PCT + 2;
export const LAST_RESORT_MAX_BYTES = CRITICAL_MIN_AVAIL_BYTES + HYSTERESIS_AVAIL_BYTES;

/**
 * Free bytes that must be left once `needBytes` are written. `lastResort`: only what keeps the disk
 * out of the write block, which needs BOTH a high used% and few free bytes, so either is enough.
 * `line`: the free bytes this machine keeps in ordinary times.
 */
export function repackFloor(needBytes: number, disk: DiskReading, lastResort = false, line = startFloorBytes()): number {
  if (needBytes <= disk.freeBytes * SMALL_SHARE) return 0;
  const usual = Math.min(line, disk.totalBytes * (100 - WARN_PCT) / 100);
  if (!lastResort) return usual;
  return Math.min(usual, LAST_RESORT_MAX_BYTES, disk.totalBytes * LAST_RESORT_PCT / 100);
}

/** The packs a full repack replaces, with their indexes: what it writes when nothing is dropped. */
export function packBytesToRewrite(gitDir: string, onlyChangedSince = 0): number {
  const packDir = path.join(gitDir, 'objects', 'pack');
  let names: string[] = [];
  try { names = fs.readdirSync(packDir); } catch { return 0; }
  let total = 0;
  for (const n of names) {
    if (!n.startsWith('pack-')) continue;
    try {
      const pack = onlyChangedSince ? fs.statSync(path.join(packDir, n.replace(/\.[^.]+$/, '.pack'))) : null;
      if (pack && pack.mtimeMs < onlyChangedSince) continue;
      total += fs.statSync(path.join(packDir, n)).size;
    } catch { /* raced */ }
  }
  return total;
}

/** The packs a gc works on, largest first: complete ones, no temp file, none a `.keep` pins. */
export function gcPacks(gitDir: string): { name: string; bytes: number; cruft: boolean }[] {
  const packDir = path.join(gitDir, 'objects', 'pack');
  let names = new Set<string>();
  try { names = new Set(fs.readdirSync(packDir)); } catch { return []; }
  const packs: { name: string; bytes: number; cruft: boolean }[] = [];
  for (const n of names) {
    const base = n.replace(/\.pack$/, '');
    if (base === n || !n.startsWith('pack-') || !names.has(`${base}.idx`) || names.has(`${base}.keep`)) continue;
    try { packs.push({ name: base, bytes: fs.statSync(path.join(packDir, n)).size, cruft: names.has(`${base}.mtimes`) }); } catch { /* raced */ }
  }
  return packs.sort((a, b) => b.bytes - a.bytes);
}

/** How far back a gc keeps reflog entries no ref reaches (git-maintenance.ts runGc, reflogExpireUnreachable). */
const REFLOG_KEPT_MS = 24 * 60 * 60 * 1000;
/** Read from the end of each reflog: a day of a commit every 30 s is about 0.5 MB. */
const REFLOG_TAIL_BYTES = 2 * 1024 * 1024;

/** Commits the reflogs named in the last day: a gc keeps them although no ref does any more (a chain just rewritten away). */
async function youngReflogTips(gitDir: string, droppedBranches: readonly string[]): Promise<string[]> {
  const logs = path.join(gitDir, 'logs');
  const names = await fsp.readdir(logs, { recursive: true }).catch(() => [] as string[]);
  const since = (Date.now() - REFLOG_KEPT_MS) / 1000;
  const tips = new Set<string>();
  for (const name of names) {
    // A deleted branch's reflog goes with it.
    if (droppedBranches.some((b) => name === path.join('refs', 'heads', b))) continue;
    const fh = await fsp.open(path.join(logs, name), 'r').catch(() => null);
    if (!fh) continue;
    try {
      const st = await fh.stat();
      if (!st.isFile()) continue;
      const length = Math.min(st.size, REFLOG_TAIL_BYTES);
      const { buffer, bytesRead } = await fh.read(Buffer.alloc(length), 0, length, st.size - length);
      for (const line of buffer.toString('utf-8', 0, bytesRead).split('\n')) {
        const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) .*> (\d+) [+-]\d{4}(?:\t|$)/.exec(line);
        if (m && Number(m[3]) >= since) { tips.add(m[1]!); tips.add(m[2]!); }
      }
    } catch { /* raced with an expiry */ } finally {
      await fh.close();
    }
  }
  return [...tips].filter((t) => !/^0+$/.test(t));
}

/** A git that writes a pack touches its temp file all the time; one quieter than this is not writing. */
const PACK_WRITE_QUIET_MS = 2 * 60_000;
const PACK_WRITE_POLL_MS = 1_000;
/** git itself takes no notice of a gc.pid older than this. */
const GC_PID_STALE_MS = 12 * 60 * 60_000;

/**
 * The gc that holds git's own gc.pid, or null: read as git reads it, so ours never starts only to be
 * refused (which counts as a failed gc, a day's backoff). A pid file of another host name counts, a
 * dead pid or one 12 hours old does not, so it holds nothing up for ever.
 */
export async function liveGc(gitDir: string, now = Date.now()): Promise<string | null> {
  try {
    const file = path.join(gitDir, 'gc.pid');
    const [pid, host] = (await fsp.readFile(file, 'utf-8')).trim().split(/\s+/);
    if (!host || now - (await fsp.stat(file)).mtimeMs > GC_PID_STALE_MS) return null;
    return host !== os.hostname() || pidAlive(Number(pid)) ? `another gc is running (pid ${pid} on ${host})` : null;
  } catch {
    return null;
  }
}

/** The temp packs written to in the last two minutes, each with its state. */
async function freshTmpPacks(packDir: string): Promise<Map<string, string>> {
  const fresh = new Map<string, string>();
  let names: string[] = [];
  try { names = (await fsp.readdir(packDir)).filter((n) => n.startsWith('tmp_pack_')); } catch { /* no pack yet */ }
  for (const n of names) {
    try {
      const st = await fsp.stat(path.join(packDir, n));
      if (Math.abs(Date.now() - st.mtimeMs) < PACK_WRITE_QUIET_MS) fresh.set(n, `${st.size} ${st.mtimeMs}`);
    } catch { /* done meanwhile */ }
  }
  return fresh;
}

/**
 * What another git is doing in this repo that a repack must not run beside, or null: a live gc, or a
 * pack being written. The second one catches a `git repack` whose `git gc` was killed alone, which
 * leaves no gc.pid: on 2026-12-23 the weekly gc started beside such an orphan, so one 4.9 GiB repo
 * was written twice at once, and the second died when the first deleted the packs it was reading.
 * (One that still counts its objects writes nothing yet and is not seen: seconds, not minutes.)
 *
 * Ask it with sync paused, right before the repack: our own fetches write temp packs here too. A
 * fresh temp file alone proves nothing, a fetch killed a minute ago leaves one, and in a loop of
 * those a gc would wait as long as the loop lasts; so it is watched until it moves or is quiet.
 */
export async function packWriterAt(gitDir: string): Promise<string | null> {
  const packDir = path.join(gitDir, 'objects', 'pack');
  const seen = await freshTmpPacks(packDir);
  for (let now = seen; ; now = await freshTmpPacks(packDir)) {
    const gc = await liveGc(gitDir);
    if (gc) return gc;
    for (const [n, state] of now) if (seen.get(n) !== state) return `another git is writing a pack (${n})`;
    if (now.size === 0) return null;
    await new Promise<void>((resolve) => { setTimeout(resolve, PACK_WRITE_POLL_MS); });
  }
}

/**
 * What a gc would really keep: the bytes of the objects a ref, the index or a young reflog entry
 * reaches, without the branches that gc drops first (`droppedBranches`). A repo that is mostly dead
 * history needs far less room than its packs take, and is the one whose gc matters most: 9.5 GB of
 * packs held 1.7 GB on the box that filled up on 2026-08-12. Read only. A walk of the whole history
 * (the one gc makes itself), so it is asked only when the packs' own size does not fit, and once after
 * a gc that left the big pack alone. Null: git could not say this time. 'cannot': it never will (older
 * than 2.31).
 */
export async function reachableBytes(repoDir: string, gitDir: string, droppedBranches: readonly string[]): Promise<number | 'cannot' | null> {
  try {
    const tips = await youngReflogTips(gitDir, droppedBranches);
    const out = await execGitArgsGroup(
      ['rev-list', '--objects', '--disk-usage', '--ignore-missing', '--indexed-objects', ...droppedBranches.map((b) => `--exclude=refs/heads/${b}`), '--all', '--stdin'],
      { cwd: repoDir, timeout: 15 * 60_000, input: tips.map((t) => `${t}\n`).join(''), holdsNoLock: true, nice: true, background: true },
    );
    const bytes = Number(out);
    return out !== '' && Number.isFinite(bytes) ? bytes : null;
  } catch (err) {
    // 129: git's usage error, for an option it does not know.
    return err instanceof Error && err.message.startsWith('git exited 129') ? 'cannot' : null;
  }
}

/** How often the free space is read while a repack writes. */
export const BRAKE_POLL_MS = 3_000;

/**
 * Why a repack that is writing must stop now, or null. The room was asked for beforehand, but git can
 * write more than any estimate (dead deltas written out whole, dead objects made loose by git before
 * 2.37), and others write too. Stopped, it leaves the old packs as they were. The line is where the
 * disk's write block begins, or half of what was free at its start on a disk already under that.
 */
export function repackBrake(gitDir: string, start: DiskReading | null, read: ReadDisk = readDisk): () => Promise<string | null> {
  const line = start ? Math.min(CRITICAL_MIN_AVAIL_BYTES, start.totalBytes * (100 - CRITICAL_PCT) / 100, start.freeBytes / 2) : 0;
  return async () => {
    const now = await read(gitDir);
    if (!now || now.freeBytes >= line) return null;
    const gb = (b: number): string => `${(b / 1024 ** 3).toFixed(1)} GiB`;
    return `stopped: the disk fell to ${gb(now.freeBytes)} free while it ran, under ${gb(line)}`;
  };
}

/**
 * Runs a repack in `repoDir`, its room held in its own name: it goes on when this server stops, and a
 * deploy or a test that starts after the restart must still count what it has yet to write.
 */
export async function execRepack(
  command: string, repoDir: string, room: DiskReservation | null, stopWhen: { ask: () => Promise<string | null>; everyMs: number },
): Promise<void> {
  let handed: Promise<void> | undefined;
  try {
    await execGitGroup(command, { cwd: repoDir, timeout: GC_TIMEOUT_MS, background: true, stopWhen, onStart: (pid) => { handed = room?.handTo(pid); } });
  } finally {
    // Before the caller releases it, however short the repack was.
    await handed;
  }
}

/** Asks for the room to write `needBytes` of packs into `gitDir`. Release the reservation once git ended. */
export async function reserveForRepack(opts: {
  gitDir: string;
  needBytes: number;
  label: string;
  lastResort?: boolean;
  /** It can wait for a better day: keep to this machine's own line for its tests and builds. */
  yields?: boolean;
  readDisk?: ReadDisk;
}): Promise<ReserveResult> {
  const read = opts.readDisk;
  const disk = await (read ?? readDisk)(opts.gitDir);
  return reserveDisk({
    path: opts.gitDir,
    needBytes: opts.needBytes,
    label: opts.label,
    floorBytes: disk ? repackFloor(opts.needBytes, disk, opts.lastResort, opts.yields ? Math.max(startFloorBytes(), testRunFloors().startBytes) : startFloorBytes()) : 0,
    ...(read ? { freeBytes: async (dir: string) => (await read(dir))?.freeBytes ?? null } : {}),
  });
}
