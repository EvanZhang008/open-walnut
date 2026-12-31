/**
 * Disk watermark monitor — the guard the 2026-08-12 ENOSPC outage was missing.
 *
 * The cloud companion's root filesystem filled to 100% (un-gc'd git repos +
 * push-quarantine debris) and the first symptom anyone saw was a task write
 * dying mid-lock with ENOSPC. Nothing warned earlier, and nothing stopped
 * git-sync from appending pack files to a nearly-full disk.
 *
 * This module watches the data-dir filesystem with a cheap statfs (a syscall —
 * never a child process, so it can run forever on the event loop):
 *
 *   - WARN:     loud feed notification ("disk filling up") — same surface as
 *     git-sync's "Data Sync Paused" notification.
 *   - CRITICAL: git-sync flips to pull-only mode (no commits, no pushes — a
 *     push packs objects locally too) and mutating API routes answer
 *     507 Insufficient Storage instead of crashing with ENOSPC
 *     (see src/web/middleware/disk-guard.ts).
 *
 * Each level requires BOTH a high used-percent AND a low absolute free-byte
 * count. Percent alone is a trap: macOS APFS keeps purgeable snapshots, so a
 * healthy Mac reports 90%+ "used" while tens of GB are reclaimable — a
 * percent-only trigger would have put the primary box into write-block on the
 * day this shipped. Absolute-free alone is the opposite trap (a tiny dedicated
 * volume would trip while mostly empty). Requiring both matches the incident
 * (100% used, 0 bytes free) and nothing else.
 *
 * Thresholds carry hysteresis so a filesystem hovering at a boundary doesn't
 * flap notifications and safe mode on every poll.
 *
 * A disk can also run out of inodes (file slots) with bytes to spare: 2026-12-07 clouddev
 * used all 524,288,000 with 275 GB free, and every new file failed with ENOSPC while a
 * bytes-only watermark read 97% and stayed quiet (2026-11-06 the same). So the inode count
 * is judged the same way, by percent AND an absolute count, and the worse level wins. A
 * filesystem that reports no inode count (files 0: btrfs, some network disks) is judged by
 * bytes alone.
 *
 * A Mac's wake from hibernation reads nearly full for a minute or two: macOS's hibernation image
 * borrowed the free space and gives it back after the wake. That space counts as free meanwhile,
 * over a floor of real free space, while git sync and pushes stay paused (isDiskBulkWriteBlocked;
 * src/core/disk-hibernation-image.ts). The monitor looks at once when the machine wakes.
 *
 * Fail-open by design: if statfs itself errors, the previous state is kept and
 * writes are never blocked because of a monitoring failure.
 */

import fsp from 'node:fs/promises';
import { WALNUT_HOME } from '../constants.js';
import { setDiskPullOnly } from '../integrations/git-sync.js';
import { log } from '../logging/index.js';
import { lastWokeAt } from '../lib/sleep-ledger.js';
import {
  EMPTY_IMAGE_TRACKER, IMAGE_CREDIT_WINDOW_MS, readHibernationImage, stepImageCredit, type ImageReader, type ImageTracker,
} from './disk-hibernation-image.js';

export type WatermarkLevel = 'ok' | 'warn' | 'critical';

const GiB = 1024 * 1024 * 1024;

/** WARN when used% ≥ this AND free ≤ WARN_MIN_AVAIL_BYTES. */
export const WARN_PCT = 80;
export const WARN_MIN_AVAIL_BYTES = 10 * GiB;
/** CRITICAL (block writes, git pull-only) when used% ≥ this AND free ≤ CRITICAL_MIN_AVAIL_BYTES. */
export const CRITICAL_PCT = 90;
export const CRITICAL_MIN_AVAIL_BYTES = 5 * GiB;
/** Hysteresis: leave a level only once used% drops this many points below entry. */
export const HYSTERESIS_PCT = 2;
/** Hysteresis on the absolute-free condition (bytes must recover past this margin). */
export const HYSTERESIS_AVAIL_BYTES = 512 * 1024 * 1024;

/** Inodes: WARN when used% ≥ this AND free inodes ≤ INODE_WARN_MAX_FREE. */
export const INODE_WARN_PCT = 95;
export const INODE_WARN_MAX_FREE = 10_000_000;
/** Inodes: CRITICAL when used% ≥ this AND free inodes ≤ INODE_CRITICAL_MAX_FREE. */
export const INODE_CRITICAL_PCT = 99;
export const INODE_CRITICAL_MAX_FREE = 1_000_000;
/** Hysteresis on the inode conditions (percent points, and free inodes). */
export const INODE_HYSTERESIS_PCT = 1;
export const INODE_HYSTERESIS_FREE = 200_000;

const DEFAULT_POLL_INTERVAL_MS = 60_000;
/**
 * While writes answer 507 the disk is looked at this often, so they resume within seconds of the
 * space coming back, not up to a minute after. 2026-12-15: the Mac woke from hibernation at 06:29:23Z
 * with 175 MB free (its RAM image on disk); the space came back by itself within the minute, but
 * the next look was at 06:30:23Z, and a task_send and a trigger_delete at 06:30:14Z and 06:30:20Z
 * were refused 507 meanwhile. One statfs every 5 s, only while critical.
 */
export const CRITICAL_POLL_INTERVAL_MS = 5_000;
/** How often the monitor asks the sleep ledger whether the machine woke (a clock read, no syscall). */
const WAKE_WATCH_MS = 2_000;

export interface DiskWatermarkState {
  level: WatermarkLevel;
  /** df-style used percent of the data-dir filesystem (0–100, rounded). */
  usedPct: number;
  /** Bytes available to an unprivileged writer (statfs bavail × bsize). */
  availBytes: number;
  /** Used percent of the filesystem's inodes (0–100, rounded); null when it reports none. */
  inodeUsedPct: number | null;
  /** Free inodes (statfs ffree); null when the filesystem reports none. */
  freeInodes: number | null;
  /** Bytes counted as free because macOS's hibernation image holds them after a wake (0 most of the time). */
  imageCreditBytes: number;
  /** Path whose filesystem is being watched. */
  path: string;
  /** ISO timestamp of the last successful statfs. */
  checkedAt: string | null;
}

let state: DiskWatermarkState = {
  level: 'ok',
  usedPct: 0,
  availBytes: Number.MAX_SAFE_INTEGER,
  inodeUsedPct: null,
  freeInodes: null,
  imageCreditBytes: 0,
  path: WALNUT_HOME,
  checkedAt: null,
};

/** One warn per outage for statfs failures — a broken statfs must not spam. */
let statfsFailureLogged = false;

/**
 * Whether a poll has read the disk yet. The level starts at 'ok' by assumption,
 * not by measurement, so a first poll that measures 'ok' is a transition too:
 * the "filling up" / "critically full" cards left by the previous process (the
 * user freed space while the server was down, or the fix landed with a deploy)
 * have no other signal, and a steady 'ok' never crosses the edge below.
 */
let measured = false;

interface StatfsLike {
  bsize: number | bigint;
  blocks: number | bigint;
  bfree: number | bigint;
  bavail: number | bigint;
  /** Total and free inodes (absent from a stub or a runtime that leaves them out). */
  files?: number | bigint;
  ffree?: number | bigint;
}

// Injectable for tests/E2E: swap the statfs syscall for a fake that reports a
// chosen fill level. Production never touches this.
type StatfsFn = (dir: string) => Promise<StatfsLike>;
let statfsImpl: StatfsFn = (dir) => fsp.statfs(dir);

export function _setStatfsForTest(fn: StatfsFn | null): void {
  statfsImpl = fn ?? ((dir) => fsp.statfs(dir));
}

let imageReader: ImageReader = readHibernationImage;
let imageTracker: ImageTracker = EMPTY_IMAGE_TRACKER;

const NO_IMAGE: ImageReader = async () => null;

/** Test hook: swap the hibernation image's size reader (null: none, as on Linux). */
export function _setHibernationImageReaderForTest(fn: ImageReader | null): void {
  imageReader = fn ?? NO_IMAGE;
}

/** Test hook: reset to a clean 'ok' state (and release any pull-only latch). */
export function resetDiskWatermarkForTest(): void {
  state = { level: 'ok', usedPct: 0, availBytes: Number.MAX_SAFE_INTEGER, inodeUsedPct: null, freeInodes: null, imageCreditBytes: 0, path: WALNUT_HOME, checkedAt: null };
  imageTracker = EMPTY_IMAGE_TRACKER;
  // A test that stubs only statfs must not read the machine's real hibernation image.
  imageReader = NO_IMAGE;
  statfsFailureLogged = false;
  measured = false;
  inodeLevel = 'ok';
  setDiskPullOnly(false, { reason: 'test-reset' });
}

/**
 * df-compatible used percent: used / (used + available-to-unprivileged).
 * Uses bavail (not bfree) so root-reserved blocks count as used — matching
 * what `df` prints and what a non-root process can actually allocate.
 */
export function usedPercent(f: StatfsLike): number {
  const blocks = Number(f.blocks);
  const bfree = Number(f.bfree);
  const bavail = Number(f.bavail);
  const used = blocks - bfree;
  const denom = used + bavail;
  if (!Number.isFinite(denom) || denom <= 0) return 0;
  return Math.round((used / denom) * 100);
}

/**
 * Pure threshold logic with hysteresis — exported for direct unit testing.
 * A level is ENTERED when both its percent and absolute-free conditions hold;
 * it is LEFT only once either condition recovers past the hysteresis margin.
 */
export function nextLevel(usedPct: number, availBytes: number, prev: WatermarkLevel): WatermarkLevel {
  const critEnter = usedPct >= CRITICAL_PCT && availBytes <= CRITICAL_MIN_AVAIL_BYTES;
  const critHold = usedPct >= CRITICAL_PCT - HYSTERESIS_PCT
    && availBytes <= CRITICAL_MIN_AVAIL_BYTES + HYSTERESIS_AVAIL_BYTES;
  if (critEnter || (prev === 'critical' && critHold)) return 'critical';

  const warnEnter = usedPct >= WARN_PCT && availBytes <= WARN_MIN_AVAIL_BYTES;
  const warnHold = usedPct >= WARN_PCT - HYSTERESIS_PCT
    && availBytes <= WARN_MIN_AVAIL_BYTES + HYSTERESIS_AVAIL_BYTES;
  if (warnEnter || (prev !== 'ok' && warnHold)) return 'warn';

  return 'ok';
}

/** Inode used percent and free count, or null when the filesystem reports no inode count. */
export function inodeUsage(f: StatfsLike): { usedPct: number; free: number } | null {
  // Either count missing is no count: never a guess of 0 free that would block writes.
  if (f.files === undefined || f.ffree === undefined) return null;
  const files = Number(f.files);
  const ffree = Number(f.ffree);
  if (!Number.isFinite(files) || files <= 0 || !Number.isFinite(ffree) || ffree < 0) return null;
  const free = Math.min(ffree, files);
  // Floor: 98.6% used is not yet the 99% that blocks writes.
  return { usedPct: Math.floor(((files - free) / files) * 100), free };
}

/** The inode twin of nextLevel: the same entry and hysteresis rules on inode counts. */
export function nextInodeLevel(usedPct: number, free: number, prev: WatermarkLevel): WatermarkLevel {
  const critEnter = usedPct >= INODE_CRITICAL_PCT && free <= INODE_CRITICAL_MAX_FREE;
  const critHold = usedPct >= INODE_CRITICAL_PCT - INODE_HYSTERESIS_PCT
    && free <= INODE_CRITICAL_MAX_FREE + INODE_HYSTERESIS_FREE;
  if (critEnter || (prev === 'critical' && critHold)) return 'critical';

  const warnEnter = usedPct >= INODE_WARN_PCT && free <= INODE_WARN_MAX_FREE;
  const warnHold = usedPct >= INODE_WARN_PCT - INODE_HYSTERESIS_PCT
    && free <= INODE_WARN_MAX_FREE + INODE_HYSTERESIS_FREE;
  if (warnEnter || (prev !== 'ok' && warnHold)) return 'warn';

  return 'ok';
}

/** The inode count's own level, so its hysteresis never holds on a level the bytes set. */
let inodeLevel: WatermarkLevel = 'ok';

const RANK: Record<WatermarkLevel, number> = { ok: 0, warn: 1, critical: 2 };
const worse = (a: WatermarkLevel, b: WatermarkLevel): WatermarkLevel => (RANK[a] >= RANK[b] ? a : b);

export function getDiskWatermarkState(): Readonly<DiskWatermarkState> {
  return { ...state };
}

/** True while mutating routes must answer 507 (see disk-guard middleware). */
export function isDiskWriteBlocked(): boolean {
  return state.level === 'critical';
}

/**
 * True while writes of unbounded size (git sync, git pushes, bundle uploads) must wait: the disk is
 * critical, or only the hibernation image's credit keeps it out of critical (the space is still
 * coming back; the small writes the 507 guards may go, a pack of hundreds of MB may not).
 */
export function isDiskBulkWriteBlocked(): boolean {
  return state.level === 'critical' || (state.imageCreditBytes > 0 && state.availBytes <= CRITICAL_MIN_AVAIL_BYTES);
}

export type WatermarkNotify = (title: string, body: string, dedupScope: string) => void;

/**
 * Called when the disk drops back to 'ok', so the caller can retire the
 * "filling up" / "critically full" cards it published. A PARALLEL optional
 * callback rather than a new shape for WatermarkNotify: every existing caller
 * and test passes a 3-arg notify, and a recovery has no title/body to give it.
 * The condition key is the caller's ('disk') — this module only reports the edge.
 */
export type WatermarkRecovered = () => void;

function fmtGiB(bytes: number): string {
  return `${(bytes / GiB).toFixed(1)}GB`;
}

/**
 * One poll: statfs → level transition → side effects (notify + git pull-only).
 * Exported so tests/E2E can force an immediate evaluation instead of waiting
 * out the interval.
 */
export async function pollDiskWatermarkOnce(
  notify?: WatermarkNotify,
  dir = WALNUT_HOME,
  onRecovered?: WatermarkRecovered,
  /** Called once when the level leaves 'critical' (writes stop answering 507). */
  onWritesResumed?: () => void,
): Promise<DiskWatermarkState> {
  let usedPct: number;
  let availBytes: number;
  let inodes: { usedPct: number; free: number } | null;
  let fs: StatfsLike;
  try {
    fs = await statfsImpl(dir);
    usedPct = usedPercent(fs);
    availBytes = Number(fs.bavail) * Number(fs.bsize);
    inodes = inodeUsage(fs);
  } catch (err) {
    // Fail open: keep the previous state, never block writes on monitor failure.
    if (!statfsFailureLogged) {
      statfsFailureLogged = true;
      log.web.warn('disk-watermark statfs failed — monitor is blind (fail-open, writes stay allowed)', {
        dir,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return { ...state };
  }
  statfsFailureLogged = false;

  // The space macOS's hibernation image borrowed and is giving back after a wake counts as free,
  // over a floor of real free space (disk-hibernation-image.ts).
  const image = await imageReader({ blocks: Number(fs.blocks), bsize: Number(fs.bsize) }).catch(() => null);
  const step = stepImageCredit(imageTracker, image, availBytes, Date.now(), lastWokeAt());
  imageTracker = step.tracker;
  const imageCreditBytes = step.credit;
  if (step.started) {
    log.web.info('disk-watermark: macOS\'s hibernation image grew since the last look; its space counts as free until macOS gives it back', {
      imageCreditBytes, imageBytes: image, availBytes, windowMs: IMAGE_CREDIT_WINDOW_MS, dir,
    });
  } else if (step.ended) {
    log.web.info('disk-watermark: the hibernation image\'s space is back (or its window ended); free space is counted as statfs reads it', { availBytes, imageBytes: image, dir });
  }
  const creditBlocks = imageCreditBytes / Number(fs.bsize);
  const judgedPct = imageCreditBytes > 0
    ? usedPercent({ ...fs, bfree: Number(fs.bfree) + creditBlocks, bavail: Number(fs.bavail) + creditBlocks })
    : usedPct;

  const prev = state.level;
  const byInodes = inodes ? nextInodeLevel(inodes.usedPct, inodes.free, inodeLevel) : 'ok';
  inodeLevel = byInodes;
  const level = worse(nextLevel(judgedPct, availBytes + imageCreditBytes, prev), byInodes);
  const inodeUsedPct = inodes?.usedPct ?? null;
  const freeInodes = inodes?.free ?? null;
  state = { level, usedPct, availBytes, inodeUsedPct, freeInodes, imageCreditBytes, path: dir, checkedAt: new Date().toISOString() };
  // How full it is, in the words of whichever count drove the level.
  const fullness = byInodes === level && level !== 'ok' && inodes
    ? `${inodes.usedPct}% of its file slots (inodes) are used, ${inodes.free.toLocaleString('en-US')} left (${usedPct}% of the space, ${fmtGiB(availBytes)} free)`
    : `${usedPct}% full (${fmtGiB(availBytes)} free)`;
  const firstMeasurement = !measured;
  measured = true;

  if (level === prev && firstMeasurement && level === 'ok') {
    // Measured healthy on the first look: whatever disk cards the previous
    // process left behind describe a condition that is over.
    onRecovered?.();
  } else if (level !== prev) {
    if (level === 'critical') {
      // skipNotify: the notify() call below is this condition's card (keyed
      // 'disk', retired by onRecovered). Without it the bridge minted a second
      // card from this line with no key, which sat red long after the disk had
      // recovered (the live feed held one at count 4 for five days).
      log.web.error('disk-watermark CRITICAL — data disk nearly full; write routes answer 507, git-sync pull-only', {
        usedPct, availBytes, inodeUsedPct, freeInodes, dir, skipNotify: true,
      });
      notify?.(
        'Data Disk Critically Full',
        `The data disk is ${fullness}. Writes are paused (507) and data sync `
        + (byInodes === 'critical'
          ? 'is pull-only until files are removed. Delete many-file folders that can be rebuilt (build outputs, node_modules, caches) to resume.'
          : 'is pull-only until space is freed. Free disk space (old logs, git gc) to resume.'),
        'disk:critical',
      );
    } else if (level === 'warn') {
      // Covers both ok→warn (getting worse) and critical→warn (recovering).
      if (prev === 'ok') {
        log.web.warn('disk-watermark WARN — data disk filling up', { usedPct, availBytes, inodeUsedPct, freeInodes, dir });
        notify?.(
          'Data Disk Filling Up',
          `The data disk is ${fullness}. `
          + (byInodes === level
            ? `Below ${INODE_CRITICAL_MAX_FREE.toLocaleString('en-US')} free file slots, writes will pause to protect data integrity. `
            : `Below ${fmtGiB(CRITICAL_MIN_AVAIL_BYTES)} free, writes will pause to protect data integrity. `)
          + 'Free disk space soon.',
          'disk:warn',
        );
      } else {
        log.web.warn('disk-watermark recovered from critical — writes resume', { usedPct, availBytes, inodeUsedPct, freeInodes, dir });
      }
    } else {
      log.web.info('disk-watermark back to ok', { usedPct, availBytes, inodeUsedPct, freeInodes, dir });
      // The condition the warn/critical cards described is gone — tell the
      // caller so those notifications stop sitting red in the Errors rail. The
      // transition guard is the `level !== prev` branch itself, so this fires
      // once per recovery, never on a steady healthy poll.
      onRecovered?.();
    }
  }

  // Writes work again: whatever waited on them (src/core/sessions/machine-wake.ts) may retry.
  if (prev === 'critical' && level !== 'critical') onWritesResumed?.();

  // Idempotent (setDiskPullOnly no-ops on same value) — asserting it every poll
  // keeps git-sync honest even if some other code path cleared the flag.
  setDiskPullOnly(isDiskBulkWriteBlocked(), { usedPct, availBytes, inodeUsedPct, freeInodes, imageCreditBytes, dir });

  return { ...state };
}

export interface DiskWatermarkHandle {
  stop: () => void;
  /** Force an immediate poll (used by tests and manual diagnostics). */
  poll: () => Promise<DiskWatermarkState>;
}

/**
 * Start the periodic monitor. Cheap enough to run on every box (one statfs
 * per minute, every 5 s while critical); the caller supplies the notification sink so this module never
 * imports the web layer.
 */
export function startDiskWatermarkMonitor(opts: {
  notify?: WatermarkNotify;
  /** Called once when the level drops back to 'ok' (see WatermarkRecovered). */
  onRecovered?: WatermarkRecovered;
  /** Called once when the level leaves 'critical': writes stop answering 507. */
  onWritesResumed?: () => void;
  intervalMs?: number;
  /** The interval while critical (CRITICAL_POLL_INTERVAL_MS; at least 1 s, never longer than intervalMs). */
  criticalIntervalMs?: number;
  /** After each look (a wake brings one within seconds): what core/wake-reserve.ts decides on. */
  afterLook?: (look: { at: number; availBytes: number; imageCreditBytes: number; hibernates: boolean }) => void;
  dir?: string;
} = {}): DiskWatermarkHandle {
  const intervalMs = opts.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const dir = opts.dir ?? WALNUT_HOME;

  // First check shortly after boot (not instantly — let startup I/O settle).
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  const tick = async (): Promise<void> => {
    if (polling) return;
    polling = true;
    if (timer) clearTimeout(timer);
    const at = Date.now();
    try {
      const s = await pollDiskWatermarkOnce(opts.notify, dir, opts.onRecovered, opts.onWritesResumed);
      if (!stopped && s.checkedAt) opts.afterLook?.({ at, availBytes: s.availBytes, imageCreditBytes: s.imageCreditBytes, hibernates: imageTracker.baseline !== null });
    } finally {
      polling = false;
      if (!stopped) {
        // While critical, or while only the image's credit keeps it out of critical (real free can be
        // a few hundred MB), the disk is looked at every few seconds.
        const close = state.level === 'critical' || state.imageCreditBytes > 0;
        const next = close ? Math.min(intervalMs, Math.max(1_000, opts.criticalIntervalMs ?? CRITICAL_POLL_INTERVAL_MS)) : intervalMs;
        timer = setTimeout(() => { void tick(); }, next);
        timer.unref?.();
      }
    }
  };
  timer = setTimeout(() => { void tick(); }, Math.min(5_000, intervalMs));
  timer.unref?.();

  // Look at once when the machine wakes: the minute timer runs on a clock that stops in sleep
  // (Bun on macOS), so its next look could come after macOS trimmed its hibernation image, and a
  // look then cannot tell the image's space from a full disk (disk-hibernation-image.ts).
  let seenWake = lastWokeAt();
  const wakeWatch = setInterval(() => {
    const woke = lastWokeAt();
    // A poll still running began before the wake: look again once it ends.
    if (woke === undefined || woke === seenWake || polling) return;
    seenWake = woke;
    void tick();
  }, WAKE_WATCH_MS);
  wakeWatch.unref?.();

  log.web.info('disk-watermark monitor started', {
    dir,
    intervalMs,
    warnPct: WARN_PCT,
    criticalPct: CRITICAL_PCT,
    warnMinAvailBytes: WARN_MIN_AVAIL_BYTES,
    criticalMinAvailBytes: CRITICAL_MIN_AVAIL_BYTES,
  });

  return {
    stop() {
      stopped = true;
      clearInterval(wakeWatch);
      if (timer) clearTimeout(timer);
    },
    poll: () => pollDiskWatermarkOnce(opts.notify, dir, opts.onRecovered, opts.onWritesResumed),
  };
}
