/**
 * Scheduled git maintenance for the data repos — the missing gc that let the
 * cloud companion's disk fill to 100% (2026-08-12 ENOSPC outage).
 *
 * What the incident forensics found, and what each sweep below answers:
 *
 *  - 28 packs / 9.5GB in the cloud worktree clone while only 1.7GB was live.
 *    `git gc` never consolidated them because 21 packs were pinned by orphaned
 *    `.keep` files — a fetch killed mid-transfer (our own 15s timeout group-kill)
 *    leaves its quarantine `.keep` behind forever. → sweep stale `.keep`.
 *  - 2.6GB of `tmp_pack_*` in objects/pack — pushes/fetches killed mid-pack.
 *    → sweep stale `tmp_pack_*` / `tmp_obj_*`.
 *  - 42 `tmp_objdir-incoming-*` quarantine dirs (~5.6GB) in the bare hub —
 *    every `git receive-pack` killed mid-push (client timeout, group-kill)
 *    strands its quarantine dir. → sweep stale quarantine dirs.
 *  - A stale `gc.log` ("Automatic cleanup will not be performed until the file
 *    is removed") which silently disabled EVERY `gc --auto` the post-push hook
 *    spawned — the hub had a gc trigger all along and it was a no-op for days.
 *    → remove stale gc.log before running gc.
 *  - 30k unreachable pre-compaction commits kept alive by 65k reflog entries
 *    and the self-replacing `pre-rewrite-backup` branch. → reflog expiry via
 *    gc config; age out `pre-rewrite-backup` after BACKUP_BRANCH_MAX_AGE_DAYS.
 *
 * CPU lessons (t4g.small, 2 vCPU) are baked into the gc invocation: `nice`d,
 * single-threaded (`pack.threads=1`), bounded window memory, and
 * `gc.autoDetach=false` so the child stays in our process group and the
 * group-kill timeout in execGitGroup can actually reap it.
 *
 * Scheduling: checked daily, run when the last completed maintenance is older
 * than MAINTENANCE_INTERVAL_DAYS *or* the pack dir has grown past
 * SIZE_TRIGGER_BYTES (size trigger — same philosophy as checkRepoSize, but
 * acting instead of just warning).
 *
 * How much a gc rewrites: the big pack is old history that hardly changes, so the weekly gc leaves it
 * as it is and joins only the packs beside it (`gc --keep-largest-pack`). Then it asks git what the
 * repo still holds, and only when a good part of the packs is dead is the big one written anew, on
 * its own ('dead'). On 2026-12-30 the weekly gc of a Mac wrote 5.5 GB of which all but 1% was alive.
 *
 * Disk room: a gc writes the new pack beside the old ones, so it starts only when the disk can hold
 * both (git-repack-room.ts). One that cannot start is remembered in the marker (`waiting`), with
 * its reason, and looked at again every hour until it ran. What frees space without rewriting the
 * packs never waits for it: the debris sweep, the prune of dead loose objects, and the packing of
 * loose ones, in pieces when the disk is tight (freeLooseSpace).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WALNUT_HOME } from '../constants.js';
import { bootPolicy } from '../core/boot-policy.js';
import {
  execGitGroup,
  GitStopped,
  setCompactionInProgress,
  waitForSyncSettled,
  isSyncPaused,
  measureRepoSize,
  judgeRepoSize,
  trackedUserFileBytes,
  setRewriteAdoptedListener,
  type RepoSizeVerdict,
} from './git-sync.js';
import { log } from '../logging/index.js';
import { hasCapability } from '../core/capabilities.js';
import type { DiskReservation, ReserveResult } from '../core/disk-reserve.js';
import { ensureHubGcHook } from './git-hub-gc.js';
import { estimateLooseBytes, freeLooseSpace } from './git-loose-space.js';
import { BRAKE_POLL_MS, GC_TIMEOUT_MS, execRepack, gcPacks, packBytesToRewrite, liveGc, packWriterAt, reachableBytes, readDisk, repackBrake, reserveForRepack, type ReadDisk } from './git-repack-room.js';
import { removeTreeSync } from '../utils/remove-tree.js';

/** Run at most once per this many days (unless the size trigger fires). */
export const MAINTENANCE_INTERVAL_DAYS = 7;
/** Pack-dir bytes above which maintenance runs regardless of the calendar. */
export const SIZE_TRIGGER_BYTES = 2 * 1024 * 1024 * 1024;
/** Debris (tmp packs, .keep, quarantine dirs, gc.log) older than this is swept. */
export const DEBRIS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** `pre-rewrite-backup` (old chain parked by a history-rewrite adoption) max age. */
export const BACKUP_BRANCH_MAX_AGE_DAYS = 14;
/**
 * Compaction's `backup-YYYYMMDD` branches max age. Each one is the WHOLE
 * pre-compaction chain (commit-tree rewrote every commit, so it shares no commit
 * with main), and while it exists gc can free nothing compaction dropped. One
 * compaction cycle is long enough to notice a bad rewrite; the tree-hash check
 * before the swap is the real safety net. 2026-09-10: two of these pinned 30,747
 * commits / 71GB of blobs (1.3GB of them half-downloaded model files) on a repo
 * whose live history was a third of that.
 */
export const COMPACTION_BACKUP_MAX_AGE_DAYS = 7;
/**
 * A size-triggered gc must have grown the pack dir by this much since the last
 * completed run to fire again. Once a repo sits above SIZE_TRIGGER_BYTES for
 * good (large tracked files, pinned history), "over the threshold" is true at
 * every check; without this, each server restart spent 11 minutes of niced
 * single-threaded repack that freed nothing (5 deploys → 3 gcs on 2026-09-10,
 * one of them killed at the 30-minute budget, leaving 856MB of tmp_pack).
 */
export const SIZE_REGROWTH_RATIO = 1.1;
/** Packs smaller than this together are simply rewritten whole: seconds, and one pack is the better repo. */
export const SMALL_PACKS_BYTES = 512 * 1024 * 1024;
/** The dead share of the packs from which writing the big one anew is worth its time and disk. */
export const DEAD_SHARE = 0.25;
/** How often the scheduler re-evaluates whether maintenance is due. */
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How often a gc that waits for free disk space is looked at again. */
export const WAITING_RECHECK_MS = 60 * 60 * 1000;
/** After this long a waiting gc takes the lower floor (git-repack-room.ts repackFloor, lastResort). */
export const WAIT_PATIENCE_MS = 7 * 24 * 60 * 60 * 1000;
/** While a gc waits: how often the loose objects are cleaned, and what it needs is measured again. */
const WAITING_WORK_MS = 24 * 60 * 60 * 1000;
/** The age runGc prunes dead objects at (`--prune=1.hour.ago`). */
const PRUNE_AGE_MS = 60 * 60 * 1000;
/** Room asked over the measured bytes: deltas whose base is dropped are written out whole. */
const MEASURED_MARGIN = 1.25;
/** Marker file (inside the git dir — per-repo, machine-local, never synced). */
const LAST_RUN_FILE = 'walnut-last-maintenance';
/** `<start ms> <end s>`, written by the gc's own shell once it succeeded: a gc that outlived its server is known to have run. */
const GC_DONE_FILE = 'walnut-gc-done';

/**
 * Wait this long after a rewrite adoption before the gc pass, so the sync tick
 * that adopted (and its push) settles first.
 */
export const REWRITE_MAINTENANCE_DELAY_MS = 60_000;

/** The reasons that end in a gc; 'loose' does not (freeLooseSpace). */
const GC_REASONS = ['interval', 'size', 'debris', 'backup', 'rewrite', 'dead', 'forced'] as const;
type GcReason = (typeof GC_REASONS)[number];
export type MaintenanceReason = GcReason | 'loose';

/**
 * Loose-object bytes past this are packed by an incremental repack between the weekly gcs.
 * git-sync turns `gc.auto` off and commits multi-MB JSON files all day, and packDirBytes never
 * sees loose objects: on 2026-11-16 the Mac's data repo held 2.5 GB of them while its disk sat
 * at 99%; one `repack -d` packed them into 20 MB.
 */
export const LOOSE_TRIGGER_BYTES = 1024 * 1024 * 1024;

export interface MaintenanceResult {
  repo: string;
  ran: boolean;
  reason?: MaintenanceReason;
  sweptFiles: number;
  packBytesBefore: number;
  packBytesAfter: number;
  /** Set when a gc is due and waits for free disk space: why, in words. */
  waiting?: string;
  error?: string;
}

/** Resolve the actual git dir: `.git` subdir for worktrees, the dir itself for bare repos. */
export function resolveGitDir(repoDir: string): string {
  const dotGit = path.join(repoDir, '.git');
  try {
    if (fs.statSync(dotGit).isDirectory()) return dotGit;
  } catch { /* fall through */ }
  return repoDir;
}

/** Total bytes of *.pack under objects/pack (mirror of checkRepoSize's measure). */
export function packDirBytes(gitDir: string): number {
  let total = 0;
  try {
    const packDir = path.join(gitDir, 'objects', 'pack');
    for (const e of fs.readdirSync(packDir, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      try { total += fs.statSync(path.join(packDir, e.name)).size; } catch { /* raced */ }
    }
  } catch { /* no pack dir */ }
  return total;
}

function isStale(p: string, now: number): boolean {
  try {
    return now - fs.statSync(p).mtimeMs > DEBRIS_MAX_AGE_MS;
  } catch {
    return false;
  }
}

/**
 * Sweep the debris a killed git process leaves behind. Everything here is
 * age-gated: anything younger than DEBRIS_MAX_AGE_MS may belong to an
 * in-flight fetch/push and must be left alone.
 * Exported for tests.
 */
export function sweepGitDebris(gitDir: string, now = Date.now(), opts: { scanLoose?: boolean } = {}): number {
  let swept = 0;
  const rm = (p: string, recursive = false): void => {
    try {
      if (recursive) removeTreeSync(p);
      else fs.unlinkSync(p);
      swept++;
      log.git.warn('git-maintenance swept stale debris', { path: p });
    } catch { /* best-effort */ }
  };

  // objects/pack: tmp_pack_* (killed pack transfer) + orphaned .keep (killed
  // fetch quarantine — pins its pack against every future repack).
  const packDir = path.join(gitDir, 'objects', 'pack');
  try {
    for (const e of fs.readdirSync(packDir)) {
      const p = path.join(packDir, e);
      if ((e.startsWith('tmp_pack_') || e.endsWith('.keep')) && isStale(p, now)) rm(p);
    }
  } catch { /* no pack dir */ }

  // objects/: tmp_objdir-incoming-* (killed receive-pack quarantine dirs — the
  // hub had 42 of them holding ~5.6GB) and loose tmp_obj_* files.
  const objDir = path.join(gitDir, 'objects');
  try {
    for (const e of fs.readdirSync(objDir, { withFileTypes: true })) {
      const p = path.join(objDir, e.name);
      if (e.isDirectory() && e.name.startsWith('tmp_objdir-') && isStale(p, now)) rm(p, true);
      else if (e.isFile() && e.name.startsWith('tmp_obj')) { if (isStale(p, now)) rm(p); }
    }
    // Loose-object fan-out dirs can also hold tmp_obj_* (crashed object writes).
    for (const e of opts.scanLoose === false ? [] : fs.readdirSync(objDir)) {
      if (!/^[0-9a-f]{2}$/.test(e)) continue;
      const fanout = path.join(objDir, e);
      let entries: string[] = [];
      try { entries = fs.readdirSync(fanout); } catch { continue; }
      for (const f of entries) {
        if (f.startsWith('tmp_obj')) {
          const p = path.join(fanout, f);
          if (isStale(p, now)) rm(p);
        }
      }
    }
  } catch { /* unreadable */ }

  // A stale gc.log permanently disables `gc --auto` ("Automatic cleanup will
  // not be performed until the file is removed") — the silent killer that made
  // the hub's post-push gc a no-op while the disk filled.
  const gcLog = path.join(gitDir, 'gc.log');
  if (isStale(gcLog, now)) rm(gcLog);
  // Left by a gc stopped in its first moments; with it there every later gc refuses to start.
  const gcLock = path.join(gitDir, 'gc.pid.lock');
  if (isStale(gcLock, now)) rm(gcLock);

  return swept;
}

/** What the marker remembers about the last runs. Exported for tests. */
export interface LastRun {
  /** Last COMPLETED run (0 = never). Drives the weekly interval. */
  at: number;
  /** Pack-dir bytes right after that run's gc; undefined for a pre-2026-09 marker. */
  packBytesAfter?: number;
  /** Last run that failed or was killed at its budget; undefined when the last run succeeded. */
  failedAt?: number;
  /** The last gc left the big pack alone, and what is dead in it is still to be measured (measureDead). */
  unmeasured?: true;
  /** A gc that is due and has not started for want of disk space. Gone once one started. */
  waiting?: WaitingGc;
}

export interface WaitingGc {
  since: number;
  /** Why it was due: an aged backup or an adopted rewrite would not be seen again otherwise. */
  reason: GcReason;
  /** When the loose objects were last cleaned meanwhile. */
  freedAt?: number;
  /** When reachableBytes was last asked, and its answer (absent: git could not say). */
  measuredAt?: number;
  reachableBytes?: number;
}

/** A failed gc holds the size trigger off for this long (the weekly interval still applies). */
export const FAILED_GC_BACKOFF_MS = 24 * 60 * 60 * 1000;

/**
 * The marker is JSON now, but older installs wrote a bare ISO timestamp: read
 * both, so an upgrade never looks like "never ran" and gcs on the spot. (The
 * reverse direction, an LKG rollback to a build that still expects the bare
 * string, parses the JSON as NaN → "never ran" and does ONE extra gc. Accepted.)
 */
export function readLastRun(gitDir: string): LastRun {
  const last = readMarker(gitDir);
  // A gc goes on when its server restarts, and that server never writes its end. Unknown, it was run
  // again from the start by the next one, and by the one after a restart in the middle of that.
  let done = [0, 0];
  try { done = fs.readFileSync(path.join(gitDir, GC_DONE_FILE), 'utf-8').trim().split(' ').map(Number); } catch { /* none yet */ }
  const [startedAt = 0, endedSec = 0] = done;
  if (!(endedSec * 1000 > last.at)) return last;
  return { at: endedSec * 1000, packBytesAfter: packBytesToRewrite(gitDir), unmeasured: true, waiting: waitingSince(last, startedAt) };
}

/** A wait noted after a gc started is not answered by it: it had already counted what is dead. */
function waitingSince(last: LastRun, startedAt: number): WaitingGc | undefined {
  return last.waiting && last.waiting.since > startedAt ? last.waiting : undefined;
}

function readMarker(gitDir: string): LastRun {
  try {
    const raw = fs.readFileSync(path.join(gitDir, LAST_RUN_FILE), 'utf-8').trim();
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { at?: unknown; packBytesAfter?: unknown; failedAt?: unknown; unmeasured?: unknown; waiting?: unknown };
      const at = typeof parsed.at === 'number' ? parsed.at : Date.parse(String(parsed.at));
      return {
        at: Number.isFinite(at) ? at : 0,
        packBytesAfter: typeof parsed.packBytesAfter === 'number' ? parsed.packBytesAfter : undefined,
        failedAt: typeof parsed.failedAt === 'number' ? parsed.failedAt : undefined,
        unmeasured: parsed.unmeasured === true ? true : undefined,
        waiting: readWaiting(parsed.waiting),
      };
    }
    const t = Date.parse(raw);
    return { at: Number.isFinite(t) ? t : 0 };
  } catch {
    return { at: 0 };
  }
}

function readWaiting(raw: unknown): WaitingGc | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const w = raw as Record<string, unknown>;
  const reason = GC_REASONS.find((r) => r === w.reason);
  if (typeof w.since !== 'number' || !reason) return undefined;
  const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
  return { since: w.since, reason, freedAt: num(w.freedAt), measuredAt: num(w.measuredAt), reachableBytes: num(w.reachableBytes), };
}

/** A gc someone else has a reason for (a compaction dropped an old backup): the next pass runs it, with its checks. */
export function noteGcWaiting(gitDir: string, reason: GcReason, now = Date.now()): void {
  const last = readLastRun(gitDir);
  // What was measured before the rewrite says nothing about the repo after it.
  const waiting: WaitingGc = { ...(last.waiting ?? { since: now, reason }), measuredAt: undefined, reachableBytes: undefined };
  writeLastRun(gitDir, { ...last, waiting });
}

function writeLastRun(gitDir: string, run: LastRun): void {
  const tmp = path.join(gitDir, `${LAST_RUN_FILE}.${process.pid}.tmp`);
  try {
    // Whole or not at all: written in place on a full disk it came out empty, and the wait it holds
    // (since when, what was done meanwhile) was lost.
    fs.writeFileSync(tmp, JSON.stringify(run), 'utf-8');
    fs.renameSync(tmp, path.join(gitDir, LAST_RUN_FILE));
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort */ }
  }
}

/**
 * Count stale receive-pack quarantine dirs — the debris class packDirBytes is
 * blind to. 2026-08-21 incident: 519 of them (30GB!) piled up in 9 days while
 * the pack dir sat at 1.3GB, so the size trigger never fired and the disk hit
 * the 90% write-block watermark. Counting is O(readdir), no du needed.
 */
export function staleQuarantineDirs(gitDir: string, now = Date.now()): number {
  let count = 0;
  try {
    const objDir = path.join(gitDir, 'objects');
    for (const e of fs.readdirSync(objDir, { withFileTypes: true })) {
      if (e.isDirectory() && e.name.startsWith('tmp_objdir-') && isStale(path.join(objDir, e.name), now)) count++;
    }
  } catch { /* unreadable */ }
  return count;
}

/** Stale quarantine dirs above this force a maintenance pass regardless of pack size. */
export const DEBRIS_COUNT_TRIGGER = 10;

/** Compaction's backup branch name → the UTC day it encodes, or null. */
function backupNameDate(name: string): number | null {
  const m = /^backup-(\d{4})(\d{2})(\d{2})$/.exec(name);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

/**
 * Names of compaction backup branches whose encoded date is past the max age.
 * Reads refs from disk (loose files, then packed-refs: gc packs them), so the
 * scheduler can ask this without spawning git. Exported for tests.
 */
export function staleCompactionBackups(gitDir: string, now = Date.now()): string[] {
  const names = new Set<string>();
  try {
    for (const e of fs.readdirSync(path.join(gitDir, 'refs', 'heads'))) {
      if (/^backup-\d{8}$/.test(e)) names.add(e);
    }
  } catch { /* no loose heads */ }
  try {
    for (const line of fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf-8').split('\n')) {
      const m = /^[0-9a-f]{40,64} refs\/heads\/(backup-\d{8})$/.exec(line.trim());
      if (m) names.add(m[1]);
    }
  } catch { /* no packed-refs */ }
  const maxAgeMs = COMPACTION_BACKUP_MAX_AGE_DAYS * 86_400_000;
  return [...names].filter((n) => {
    const d = backupNameDate(n);
    return d !== null && now - d > maxAgeMs;
  }).sort();
}

/**
 * Why maintenance should run now, or null if it shouldn't. Exported for tests.
 *
 * The size trigger fires on GROWTH past the line, not on being past it: a repo
 * the last gc left at 2.6GB has not changed at 2.6GB, and re-running the same
 * gc against it can only produce the same 2.6GB. A marker without a recorded
 * size (older build) counts as growth once, so the upgrade still gets one run.
 * A gc that failed or was killed holds the size trigger off for a day: retrying
 * the same doomed gc 10 minutes after every restart is the loop, not the fix.
 *
 * The backup trigger is the one cause of a too-large repo that is certain to be
 * fixable: an aged compaction backup is dead weight by definition.
 *
 * `afterRewrite`: the worktree just adopted a rewritten upstream, so the old
 * pack duplicates most of the new one whatever the totals say (a small repo
 * doubles without crossing SIZE_TRIGGER_BYTES).
 */
export function maintenanceDue(
  gitDir: string,
  now = Date.now(),
  opts: { afterRewrite?: boolean } = {},
): GcReason | null {
  const last = readLastRun(gitDir);
  // Due until it ran, whatever made it due then. A rewrite of the big pack that waits for room holds
  // up none of the others, which need far less.
  if (last.waiting && last.waiting.reason !== 'dead') return last.waiting.reason;
  // Finished packs only: the temp file of another git's repack is no growth (2026-12-23: an orphan's
  // read as 'size' and started a second gc beside it).
  const pack = packBytesToRewrite(gitDir);
  const recentlyFailed = last.failedAt !== undefined && now - last.failedAt < FAILED_GC_BACKOFF_MS;
  if (pack >= SIZE_TRIGGER_BYTES && !recentlyFailed) {
    const floor = last.packBytesAfter;
    if (floor === undefined || floor <= 0 || pack >= floor * SIZE_REGROWTH_RATIO) return 'size';
  }
  if (staleQuarantineDirs(gitDir, now) >= DEBRIS_COUNT_TRIGGER) return 'debris';
  if (staleCompactionBackups(gitDir, now).length > 0 && !recentlyFailed) return 'backup';
  if (opts.afterRewrite && !recentlyFailed) return 'rewrite';
  if (now - last.at >= MAINTENANCE_INTERVAL_DAYS * 86_400_000) return 'interval';
  return last.waiting?.reason ?? null;
}

function hasPackWithoutIndex(gitDir: string): boolean {
  try {
    const names = new Set(fs.readdirSync(path.join(gitDir, 'objects', 'pack')));
    return [...names].some((n) => n.endsWith('.pack') && !names.has(n.replace(/\.pack$/, '.idx')));
  } catch {
    return false;
  }
}

/**
 * The gc invocation, shaped by the CPU-starvation lessons:
 *  - `nice -n 10`: never compete with the web server for the 2 vCPUs.
 *  - `pack.threads=1` + bounded window memory: one repack thread peaks ~2GB
 *    less than the default all-cores behavior on a multi-GB repo.
 *  - `gc.autoDetach=false`: keep the child in OUR process group so the
 *    timeout group-kill in execGitGroup reaps it (a detached gc would be
 *    exactly the orphan-process storm of 2026-08-06 again).
 *  - `--prune=1.hour.ago` (not `now`): objects written by a concurrent
 *    push/commit in the last hour are never pruned from under it.
 *  - `gc.cruftPacks` (the default since git 2.41): dead objects too young to prune go into one pack.
 *    Before, each became a loose file of its own, 20 to 40 times its packed size. Left at git's own
 *    default beside a pack with no index (a git killed between the two files): 2.37 to 2.40 fail on it.
 *  - `keepBig`: the largest pack stays as it is (--keep-largest-pack).
 *  - reflog expiry via config: unreachable reflog entries (the adopted-away
 *    pre-compaction chain) age out after a day instead of git's default 30/90.
 */
async function runGc(repoDir: string, gitDir: string, read: ReadDisk | undefined, brakePollMs: number, startedAt: number, keepBig: boolean, room: DiskReservation | null): Promise<void> {
  const doneFile = path.resolve(gitDir, GC_DONE_FILE).replaceAll("'", `'\\''`);
  const ask = repackBrake(gitDir, await (read ?? readDisk)(gitDir), read);
  await execRepack(
    'nice -n 10 git '
    + `-c gc.autoDetach=false ${hasPackWithoutIndex(gitDir) ? '' : '-c gc.cruftPacks=true '}`
    + '-c pack.threads=1 -c pack.windowMemory=256m -c gc.bigPackThreshold=0 '
    + '-c gc.reflogExpire=7.days.ago -c gc.reflogExpireUnreachable=1.day.ago '
    + `gc --prune=1.hour.ago --quiet${keepBig ? ' --keep-largest-pack' : ''}`
    // The gc's own exit code is the answer; a done file a full disk refuses costs nothing.
    + `; code=$?; [ $code -ne 0 ] || echo "${startedAt} $(date +%s)" > '${doneFile}'; exit $code`,
    repoDir, room, { ask, everyMs: brakePollMs },
  );
}

/**
 * Whether this gc writes every pack anew, or leaves the big one as it is. Never while a pack of dead
 * objects is the largest: git before 2.41 takes that for the one to keep, and it would never go.
 */
function rewritesAll(gitDir: string, due: MaintenanceReason, smallPacksBytes: number): boolean {
  const packs = gcPacks(gitDir);
  return due === 'dead' || due === 'forced' || packs[0]?.cruft === true || livePackBytes(gitDir) < smallPacksBytes;
}

const livePackBytes = (gitDir: string): number => gcPacks(gitDir).reduce((n, p) => n + (p.cruft ? 0 : p.bytes), 0);

/**
 * After a gc that left the big pack alone, what is dead is in there: worth a rewrite ('dead', its own
 * pass at the next look, with its own room and its own sync pause) or not. The marker says it is still
 * to be asked until git answered, so a restart in between loses nothing.
 */
async function measureDead(repoDir: string, gitDir: string): Promise<void> {
  const packed = livePackBytes(gitDir);
  const alive = await reachableBytes(repoDir, gitDir, []);
  log.git.info('git-maintenance measured the packs', { repo: repoDir, packedBytes: packed, aliveBytes: alive });
  if (alive === null) return;
  const last = readLastRun(gitDir);
  const before = last.waiting?.reason === 'dead' ? last.waiting : undefined;
  // A git that cannot say rewrites, as it did before.
  const dead = alive === 'cannot' || packed - alive >= packed * DEAD_SHARE;
  const measured = alive === 'cannot' ? {} : { measuredAt: Date.now(), reachableBytes: alive };
  const waiting: WaitingGc | undefined = dead ? { ...(before ?? { since: Date.now(), reason: 'dead' }), ...measured } : undefined;
  writeLastRun(gitDir, { ...last, unmeasured: undefined, waiting: last.waiting && !before ? last.waiting : waiting });
}

/**
 * Age out `pre-rewrite-backup`: the pull parks the pre-compaction chain on it
 * when adopting a rewritten upstream, and while the branch exists gc can never
 * collect that chain (30k commits / most of the 9.5GB in the incident repo).
 * It is self-replacing on the next rewrite, so anything older than
 * BACKUP_BRANCH_MAX_AGE_DAYS has survived a full recovery window.
 */
async function expireBackupBranch(repoDir: string): Promise<void> {
  const ageDays = await agedRewriteBackup(repoDir);
  if (ageDays === null) return;
  try {
    await execGitGroup(`git branch -D ${REWRITE_BACKUP}`, { cwd: repoDir, timeout: 30_000 });
    log.git.warn('git-maintenance expired pre-rewrite-backup branch', { ageDays: Math.round(ageDays) });
  } catch { /* raced: the next pass sees it again */ }
}

const REWRITE_BACKUP = 'pre-rewrite-backup';

/** The age in days of `pre-rewrite-backup` when it is past its max age, else null (absent: the common case). */
async function agedRewriteBackup(repoDir: string): Promise<number | null> {
  try {
    const tipDate = await execGitGroup(`git log -1 --format=%ct ${REWRITE_BACKUP} --`, { cwd: repoDir, timeout: 30_000 });
    const ageDays = (Date.now() / 1000 - Number(tipDate.trim())) / 86_400;
    return Number.isFinite(ageDays) && ageDays > BACKUP_BRANCH_MAX_AGE_DAYS ? ageDays : null;
  } catch {
    return null;
  }
}

/**
 * Age out compaction's `backup-YYYYMMDD` branches (see
 * COMPACTION_BACKUP_MAX_AGE_DAYS). Compaction itself only trims by COUNT, so
 * without this the most recent pre-compaction chain lives forever on a repo
 * that stops compacting (nothing to compact, or a remote that stays away).
 *
 * Age comes from the DATE IN THE NAME, i.e. when the recovery point was made,
 * not from the tip's commit time: a repo idle for a week gets a backup whose
 * tip is already "old" on the day it is created, and the tip rule would delete
 * that recovery point at the very next pass. Same rule as the scheduler's
 * `staleCompactionBackups`, so a branch this refuses to delete can never keep
 * re-triggering a pass. Exported for tests.
 */
export async function expireCompactionBackups(repoDir: string, now = Date.now()): Promise<string[]> {
  const expired: string[] = [];
  for (const name of staleCompactionBackups(resolveGitDir(repoDir), now)) {
    try {
      await execGitGroup(`git branch -D ${name}`, { cwd: repoDir, timeout: 30_000 });
      expired.push(name);
      const ageDays = Math.round((now - (backupNameDate(name) ?? now)) / 86_400_000);
      log.git.warn('git-maintenance expired compaction backup branch', { branch: name, ageDays });
    } catch { /* raced with compaction deleting it — fine */ }
  }
  return expired;
}

/** `tmp_pack_*` names present in the pack dir right now. */
function tmpPackNames(gitDir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(path.join(gitDir, 'objects', 'pack')).filter((e) => e.startsWith('tmp_pack_')));
  } catch {
    return new Set();
  }
}

/**
 * Remove the tmp_pack_* files OUR gc left behind when it was group-killed at
 * its budget. The general sweep is age-gated at 24h because a young tmp_pack
 * may belong to an in-flight fetch or push; but a file that did not exist
 * before this gc started and appeared while it ran was written by that gc,
 * and the gc is dead. Leaving it for the age gate meant an 856MB ghost sat
 * in the pack dir for a day, counted by every size measurement (2026-09-10:
 * it was what tipped the 3GB repo-size alert). Exported for tests.
 */
export function sweepKilledGcPacks(gitDir: string, before: Set<string>): number {
  let swept = 0;
  for (const name of tmpPackNames(gitDir)) {
    if (before.has(name)) continue;
    const p = path.join(gitDir, 'objects', 'pack', name);
    try {
      fs.unlinkSync(p);
      swept++;
      log.git.warn('git-maintenance removed the tmp pack of a killed gc', { path: p });
    } catch { /* best-effort */ }
  }
  return swept;
}

/**
 * The disk room for one gc, or the wait for it. The packs' own size is asked for first (cheap, and
 * the most it can write); when that does not fit, what the repo really holds is measured, at most
 * once a day, without deleting anything for it.
 */
async function reserveForGc(
  repoDir: string, gitDir: string, reason: GcReason, read: ReadDisk | undefined, afterRewrite: boolean, keepBig: boolean,
): Promise<{ ok: true; reservation: DiskReservation } | { ok: false; why: string; waiting: WaitingGc }> {
  const now = Date.now();
  const last = readLastRun(gitDir);
  // A forced one that waits is not forced any more when it is looked at again.
  const waiting: WaitingGc = last.waiting ?? { since: now, reason: reason === 'forced' ? 'interval' : reason };
  if (last.waiting && reason !== 'forced' && last.failedAt !== undefined && now - last.failedAt < FAILED_GC_BACKOFF_MS) {
    return { ok: false, why: 'the last try was stopped or failed less than a day ago', waiting };
  }
  const ask = (needBytes: number): Promise<ReserveResult> => reserveForRepack({
    gitDir, needBytes, readDisk: read, label: 'the weekly repack of the data repo',
    lastResort: reason === 'forced' || now - waiting.since >= WAIT_PATIENCE_MS,
    yields: reason === 'dead',
  });
  const kept = keepBig ? gcPacks(gitDir)[0]?.bytes ?? 0 : 0;
  const most = packBytesToRewrite(gitDir) - kept + await estimateLooseBytes(gitDir);
  let room = await ask(most);
  if (room.ok) return room;
  // An adopted rewrite put a second copy of the history beside the measured one.
  if (afterRewrite || waiting.measuredAt === undefined || now - waiting.measuredAt >= WAITING_WORK_MS) {
    const dropped = staleCompactionBackups(gitDir, now);
    if (await agedRewriteBackup(repoDir) !== null) dropped.push(REWRITE_BACKUP);
    const alive = await reachableBytes(repoDir, gitDir, dropped);
    waiting.reachableBytes = typeof alive === 'number' ? alive : undefined;
    waiting.measuredAt = now;
  }
  if (waiting.reachableBytes !== undefined) {
    // A gc drops no dead object younger than an hour, and one in a pack is as young as the pack's
    // file, which git touches whenever something it already holds is added again. So such a pack
    // counts whole: every dead object in it is written once more.
    const young = packBytesToRewrite(gitDir, now - PRUNE_AGE_MS - 5 * 60_000);
    const measured = Math.ceil(waiting.reachableBytes * MEASURED_MARGIN) + young;
    if (measured < most) room = await ask(measured);
  }
  return room.ok ? room : { ok: false, why: room.reason, waiting };
}

/**
 * Maintain one repo: sweep debris → (worktree only) pause sync → gc → resume.
 *
 * `pauseSync` must be true for the WALNUT_HOME worktree — the 30s auto-commit
 * tick writing objects mid-gc is a corruption risk, and the pause reuses the
 * exact mechanism compaction uses (compactionInProgress + waitForSyncSettled).
 * The bare hub needs no pause: pushes land in quarantine dirs and
 * `--prune=1.hour.ago` keeps concurrent receive-packs safe.
 */
export async function maintainRepo(
  repoDir: string,
  opts: { pauseSync?: boolean; force?: boolean; afterRewrite?: boolean; looseTriggerBytes?: number; smallPacksBytes?: number; /** Tests: a fake disk. */ readDisk?: ReadDisk; brakePollMs?: number } = {},
): Promise<MaintenanceResult> {
  const gitDir = resolveGitDir(repoDir);
  const result: MaintenanceResult = {
    repo: repoDir,
    ran: false,
    sweptFiles: 0,
    packBytesBefore: 0,
    packBytesAfter: 0,
  };
  // Neither a work tree with its own `.git` nor a bare repo: git run here would
  // act on whatever repository the directory sits inside (git-sync isOwnRepoPrefix).
  if (gitDir === repoDir && !fs.existsSync(path.join(repoDir, 'HEAD'))) return result;

  const looseTrigger = opts.looseTriggerBytes ?? LOOSE_TRIGGER_BYTES;
  const last = readLastRun(gitDir);
  // A gc that outlived its server is written down once: the size it left is the floor from here on.
  if (last.at > readMarker(gitDir).at) writeLastRun(gitDir, last);
  if (last.unmeasured) await measureDead(repoDir, gitDir);
  let due: MaintenanceReason | null = opts.force ? 'forced' : maintenanceDue(gitDir, Date.now(), { afterRewrite: opts.afterRewrite });
  const looseBackoff = last.failedAt !== undefined && Date.now() - last.failedAt < FAILED_GC_BACKOFF_MS;
  if (!due && !looseBackoff && await estimateLooseBytes(gitDir) >= looseTrigger) due = 'loose';
  if (!due) return result;
  result.reason = due;
  result.packBytesBefore = packDirBytes(gitDir);

  // Debris sweep is cheap and safe regardless of what gc later does, or whether it has room to run.
  // The loose pass skips the fan-out dirs: their sync walk over a pile this large (906k names on
  // 2026-11-28) would hold the event loop; the weekly gc's sweep covers their tmp_obj_* debris. A gc
  // that waits skips them too, or it would walk them every hour.
  result.sweptFiles = sweepGitDebris(gitDir, Date.now(), { scanLoose: due !== 'loose' && !last.waiting });

  // Before a measurement that can take minutes; the whole question is asked right before the repack.
  const gc = await liveGc(gitDir);
  if (gc) {
    waitForWriter(repoDir, gitDir, due, gc, result);
    result.packBytesAfter = packDirBytes(gitDir);
    return result;
  }

  let room: DiskReservation | null = null;
  const keepBig = !rewritesAll(gitDir, due, opts.smallPacksBytes ?? SMALL_PACKS_BYTES);
  if (due !== 'loose') {
    const asked = await reserveForGc(repoDir, gitDir, due, opts.readDisk, opts.afterRewrite === true, keepBig);
    if (asked.ok) room = asked.reservation;
    else {
      result.waiting = asked.why;
      const freeNow = asked.waiting.freedAt === undefined || Date.now() - asked.waiting.freedAt >= WAITING_WORK_MS;
      writeLastRun(gitDir, { ...readLastRun(gitDir), waiting: asked.waiting });
      log.git[last.waiting ? 'info' : 'warn']('git-maintenance gc waits for free disk space', {
        repo: repoDir, reason: due, since: new Date(asked.waiting.since).toISOString(), why: asked.why,
      });
      if (!freeNow) {
        result.packBytesAfter = packDirBytes(gitDir);
        return result;
      }
    }
  }
  try {
    await maintainWithRoom(repoDir, gitDir, due, opts, looseTrigger, result, keepBig, room);
  } finally {
    await room?.release();
  }

  if (result.ran && due !== 'loose' && keepBig) await measureDead(repoDir, gitDir);

  result.packBytesAfter = packDirBytes(gitDir);
  if (result.ran) {
    log.git.info('git-maintenance complete', {
      repo: repoDir,
      reason: result.reason,
      sweptFiles: result.sweptFiles,
      packBytesBefore: result.packBytesBefore,
      packBytesAfter: result.packBytesAfter,
    });
  }
  return result;
}

/** One repack at a time, whoever started the other: a due gc is looked at again in an hour, a loose pass the next day. */
function waitForWriter(repoDir: string, gitDir: string, due: MaintenanceReason, writer: string, result: MaintenanceResult): void {
  result.waiting = writer;
  if (due !== 'loose') {
    const last = readLastRun(gitDir);
    writeLastRun(gitDir, { ...last, waiting: last.waiting ?? { since: Date.now(), reason: due === 'forced' ? 'interval' : due } });
  }
  log.git.info('git-maintenance waits: another git is repacking', { repo: repoDir, reason: due, why: writer });
}

/** The heavy half of maintainRepo, sync paused: the gc, or only the loose objects (a loose pass, a gc that waits). */
async function maintainWithRoom(
  repoDir: string, gitDir: string, due: MaintenanceReason, opts: { pauseSync?: boolean; readDisk?: ReadDisk; brakePollMs?: number },
  looseTrigger: number, result: MaintenanceResult, keepBig: boolean, room: DiskReservation | null,
): Promise<void> {
  const mustPause = opts.pauseSync === true;
  if (mustPause) {
    if (isSyncPaused()) {
      // Compaction (or an operator rewriting history under a pause marker)
      // owns the repo right now — stand down entirely rather than queueing a
      // second heavy rewrite or a gc against a repo mid-filter.
      log.git.info('git-maintenance skipped — history compaction or operator pause in progress');
      return;
    }
    setCompactionInProgress(true);
    await waitForSyncSettled();
  }
  const gcStarts = due !== 'loose' && !result.waiting;
  let tmpPacksBefore = tmpPackNames(gitDir);
  try {
    const writer = await packWriterAt(gitDir);
    if (writer) {
      waitForWriter(repoDir, gitDir, due, writer, result);
      return;
    }
    tmpPacksBefore = tmpPackNames(gitDir);
    if (gcStarts) {
      await expireBackupBranch(repoDir);
      await expireCompactionBackups(repoDir);
      const startedAt = Date.now();
      await runGc(repoDir, gitDir, opts.readDisk, opts.brakePollMs ?? BRAKE_POLL_MS, startedAt, keepBig, room);
      result.ran = true;
      const before = readMarker(gitDir);
      const waiting = keepBig && before.waiting?.reason === 'dead' ? before.waiting : waitingSince(before, startedAt);
      writeLastRun(gitDir, { at: Date.now(), packBytesAfter: packBytesToRewrite(gitDir), unmeasured: keepBig || undefined, waiting });
    } else {
      // Before the work, so one that fails or is cut short is not tried again every hour.
      const last = readLastRun(gitDir);
      if (last.waiting) writeLastRun(gitDir, { ...last, waiting: { ...last.waiting, freedAt: Date.now() } });
      // Not a gc: the weekly clock and the size trigger's floor stay as the last gc left them.
      await freeLooseSpace(repoDir, gitDir, looseTrigger, opts.readDisk);
      result.ran = due === 'loose';
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    log.git.warn(`git-maintenance ${gcStarts ? 'gc' : 'loose-object pass'} failed`, { repo: repoDir, error: result.error });
    // Remember the failure so the size trigger backs off (see maintenanceDue);
    // the completed-run fields are kept as they were.
    const last = readLastRun(gitDir);
    // One stopped for want of disk space waits like one that never started, and one that waited
    // before keeps its place; both are held off for a day (reserveForGc). A failed cleaning of the
    // loose objects while a gc waits does not hold the gc off.
    let waiting = last.waiting;
    // The rewrite of the big pack only saves space: one that fails is not tried every day, the next
    // weekly gc measures again.
    if (due === 'dead' && !(err instanceof GitStopped)) waiting = undefined;
    if (gcStarts && err instanceof GitStopped) {
      // The next cleaning in two hours: by then `git prune` takes the tmp pack it left on a hub too.
      waiting = { ...(waiting ?? { since: Date.now(), reason: due === 'forced' ? 'interval' : due as GcReason }), freedAt: Date.now() - WAITING_WORK_MS + 2 * PRUNE_AGE_MS };
      result.waiting = result.error;
    }
    writeLastRun(gitDir, { ...last, waiting, ...(gcStarts || !last.waiting ? { failedAt: Date.now() } : {}) });
    // Only where this process holds the repo alone. On the bare hub nothing
    // quiesces pushes, and an in-flight receive-pack writes tmp_pack_* under
    // the same prefix; deleting that would fail the push mid-transfer. There
    // `git prune` removes them once they are an hour old.
    if (mustPause) result.sweptFiles += sweepKilledGcPacks(gitDir, tmpPacksBefore);
  } finally {
    if (mustPause) setCompactionInProgress(false);
  }
}

/** The bare hub repo dir on a cloud box, or null elsewhere (mirrors git-http.ts). */
export function hubRepoDir(): string | null {
  if (!hasCapability('bridge-door')) return null;
  const root = process.env.WALNUT_GIT_HUB_DIR ?? '/var/lib/walnut/git';
  const repo = path.join(root, 'walnut-data.git');
  try {
    return fs.statSync(repo).isDirectory() ? repo : null;
  } catch {
    return null;
  }
}

// ── Deploy-bundle hygiene (cloud box) ────────────────────────────────────────
// Code deploys stage a git bundle + seed script in the system temp dir; a
// successful deploy never cleaned them up (~35MB each, forever). Swept on the
// same schedule as repo maintenance. Patterns are deliberately narrow — only
// artifacts our own deploy flow writes, and only when stale.

const DEPLOY_DEBRIS_RE = /^(?:wn[-.].*\.bundle(?:\.\w+)?|walnut-[\w.-]*\.(?:bundle|tar\.gz|tgz)|deploy-seed[\w.-]*\.sh|wn\.bundle)$/;
/** Deploy artifacts older than this are certainly not part of an in-flight deploy. */
const DEPLOY_DEBRIS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Sweep stale deploy bundles from `dir` (default: system temp). Exported for tests. */
export function sweepDeployBundles(dir = os.tmpdir(), now = Date.now()): number {
  let swept = 0;
  let entries: string[] = [];
  try { entries = fs.readdirSync(dir); } catch { return 0; }
  for (const name of entries) {
    if (!DEPLOY_DEBRIS_RE.test(name)) continue;
    const p = path.join(dir, name);
    try {
      if (now - fs.statSync(p).mtimeMs <= DEPLOY_DEBRIS_MAX_AGE_MS) continue;
      fs.unlinkSync(p);
      swept++;
      log.web.info('git-maintenance removed stale deploy artifact', { path: p });
    } catch { /* best-effort */ }
  }
  return swept;
}

// ── Scheduler ────────────────────────────────────────────────────────────────

export interface GitMaintenanceHandle {
  stop: () => void;
  /** Run one full maintenance pass now (ignores the daily check cadence, not the due-ness rules unless forced). */
  runOnce: (force?: boolean) => Promise<MaintenanceResult[]>;
}

/** The running scheduler's single-flight pass, for callers outside it. */
let activePass: ((force?: boolean) => Promise<MaintenanceResult[]>) | null = null;

/**
 * Run (or join) one maintenance pass under the running scheduler's due rules.
 * Null when no scheduler runs in this process.
 */
export function requestMaintenancePass(): Promise<MaintenanceResult[]> | null {
  return activePass ? activePass(false) : null;
}

/**
 * The size sentinel's verdict, after the fixer had its turn. Maintenance is
 * what shrinks a repo (duplicate packs, aged backups, killed-gc debris), and it
 * runs on its own clock (daily), so an "over" from the 6h sentinel used to be
 * reported before anything tried to fix it. Ask for a pass first: the due rules
 * (growth since the last gc, failure backoff) keep it from re-running a gc that
 * cannot help, and only a repo still over after that is worth a card.
 */
export async function settleRepoSize(verdict: RepoSizeVerdict): Promise<RepoSizeVerdict> {
  if (!verdict.over) return verdict;
  // The user's own files are not the repo growing: judge on top of them first
  // (2026-11-22: 3.9GB of attachments kept a healthy repo "over" for good).
  const userBytes = await trackedUserFileBytes(WALNUT_HOME);
  const judged = userBytes > 0 ? judgeRepoSize(verdict, userBytes) : verdict;
  if (!judged.over) return judged;
  const pass = requestMaintenancePass();
  if (!pass) return judged;
  const results = await pass;
  const worktree = results.find((r) => r.repo === WALNUT_HOME);
  if (!worktree?.ran) return judged;
  return measureRepoSize(WALNUT_HOME, Date.now(), userBytes);
}

/**
 * Start the daily scheduler. Covers, in order:
 *   1. the data worktree (WALNUT_HOME), where git sync writes it (the Mac); sync paused during gc;
 *   2. the bare hub repo — cloud box only;
 *   3. stale deploy bundles in the temp dir — cloud box only.
 *
 * First pass runs after a 10-minute start delay: far past the 30s sync-tick
 * boundary and the 75s compaction start, and past the lifetime of any test
 * server (several e2e suites run a real startServer for 2-4 minutes with a
 * real temp hub repo — a first pass inside that window would gc a fixture
 * mid-test). A rewrite adoption brings a pass forward to a minute after it.
 */
export function startGitMaintenance(
  opts: { startDelayMs?: number; rewriteDelayMs?: number; recheckMs?: number; /** Tests: a fake disk. */ readDisk?: ReadDisk } = {},
): GitMaintenanceHandle {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let rewriteTimer: ReturnType<typeof setTimeout> | null = null;
  // Set by an adoption, consumed by the next pass that starts after it.
  let rewritePending = false;
  let inflight: Promise<MaintenanceResult[]> | null = null;

  const pass = async (force = false): Promise<MaintenanceResult[]> => {
    const results: MaintenanceResult[] = [];
    const afterRewrite = rewritePending;
    rewritePending = false;
    // The data worktree only where git sync still writes it (the Mac): the companion
    // keeps its copies elsewhere and no longer pulls or commits there (stage 4d).
    if (bootPolicy('git-auto-commit')) try {
      const worktree = await maintainRepo(WALNUT_HOME, { pauseSync: true, force, afterRewrite, readDisk: opts.readDisk });
      results.push(worktree);
      // Stood down (compaction or an operator pause), failed, or in backoff: the
      // duplicates are still there, so the next pass must still see the rewrite.
      // (One that waits for disk space is remembered in the marker.)
      if (afterRewrite && !worktree.ran && !worktree.waiting) rewritePending = true;
    } catch (err) {
      if (afterRewrite) rewritePending = true;
      log.git.warn('git-maintenance worktree pass failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // A copy-reading box no longer gcs the legacy worktree, but interrupted
    // pulls from before the upgrade still left debris there. Sweep only the
    // age-gated temporary files, never refs, reflogs, or unique history.
    if (!bootPolicy('git-auto-commit') && hasCapability('bridge-door')) {
      const legacyGitDir = path.join(WALNUT_HOME, '.git');
      // The old clone can hold hundreds of thousands of loose objects. It no
      // longer writes them, so do not walk its fan-out dirs on the event loop.
      const sweptFiles = sweepGitDebris(legacyGitDir, Date.now(), { scanLoose: false });
      if (sweptFiles) log.git.info('git-maintenance swept retired worktree debris', { repo: WALNUT_HOME, sweptFiles });
    }
    const hub = hubRepoDir();
    if (hub) {
      await ensureHubGcHook(hub).catch((err: unknown) => log.git.warn('hub pre-auto-gc hook not written', { error: err instanceof Error ? err.message : String(err) }));
      try {
        results.push(await maintainRepo(hub, { pauseSync: false, force, readDisk: opts.readDisk }));
      } catch (err) {
        log.git.warn('git-maintenance hub pass failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (hasCapability('bridge-door')) {
      try { sweepDeployBundles(); } catch { /* best-effort */ }
    }
    return results;
  };

  // One pass at a time: the daily tick, an adoption and the size sentinel can
  // all ask at once, and two gcs on one repo only fight over its lock.
  const runPass = (force = false): Promise<MaintenanceResult[]> => {
    // A forced pass is a promise of a gc: queue it behind the running one.
    if (inflight && force) return inflight.then(() => runPass(true));
    if (inflight) return inflight;
    inflight = pass(force).finally(() => { inflight = null; });
    return inflight;
  };
  activePass = runPass;

  const onRewriteAdopted = (): void => {
    if (stopped) return;
    rewritePending = true;
    if (rewriteTimer) return;
    rewriteTimer = setTimeout(() => {
      rewriteTimer = null;
      void (async () => {
        // A pass already running started before this adoption: let it end, then
        // run the one that consumes the flag.
        if (inflight) await inflight;
        if (!stopped && rewritePending) await runPass();
      })();
    }, opts.rewriteDelayMs ?? REWRITE_MAINTENANCE_DELAY_MS);
    rewriteTimer.unref?.();
  };
  setRewriteAdoptedListener(onRewriteAdopted);

  // A wait can begin outside this tick (a compaction's old backup, an adoption, the size sentinel), so every
  // hour the markers are looked at, and a pass runs when one waits or the day is over.
  const gcWaits = (): boolean => {
    const hub = hubRepoDir();
    if (hub && readLastRun(hub).waiting) return true;
    if (!bootPolicy('git-auto-commit')) return false;
    const { waiting, failedAt } = readLastRun(resolveGitDir(WALNUT_HOME));
    // An adopted rewrite whose gc failed is the daily look's: tried every hour it would only fail again.
    return waiting !== undefined || (rewritePending && !(failedAt !== undefined && Date.now() - failedAt < FAILED_GC_BACKOFF_MS));
  };
  let lastDaily = 0;
  const tick = async (): Promise<void> => {
    try {
      const daily = Date.now() - lastDaily >= CHECK_INTERVAL_MS;
      if (daily) lastDaily = Date.now();
      if (daily || gcWaits()) await runPass();
    } finally {
      if (!stopped) {
        timer = setTimeout(() => { void tick(); }, opts.recheckMs ?? WAITING_RECHECK_MS);
        timer.unref?.();
      }
    }
  };
  timer = setTimeout(() => { void tick(); }, opts.startDelayMs ?? 10 * 60_000);
  timer.unref?.();

  log.git.info('git-maintenance scheduler started', {
    intervalDays: MAINTENANCE_INTERVAL_DAYS,
    sizeTriggerBytes: SIZE_TRIGGER_BYTES,
    hub: hubRepoDir() ?? undefined,
  });

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (rewriteTimer) clearTimeout(rewriteTimer);
      if (activePass === runPass) {
        activePass = null;
        setRewriteAdoptedListener(null);
      }
    },
    runOnce: (force = false) => runPass(force),
  };
}
