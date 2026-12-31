/**
 * The space macOS's hibernation image borrows, counted as free while macOS gives it back.
 *
 * Before a Mac hibernates (standby, or a "Low Power Sleep" on a flat battery) the kernel grows
 * /var/vm/sleepimage to hold the RAM image, as large as the free space allows. 2026-12-20 21:14
 * local, its log: "setfilemax 50838110208 ... mp free 44793069568", then "Opened file
 * /var/vm/sleepimage, size 39424360448": 39.4 GB of the 44.8 GB that was free. On the wake the
 * Walnut server's first look found 0.19 GB free, so the disk watermark read critical and every
 * write answered 507; 28 s after the wake macOS cut the image back to 3.9 GB (its ctime, 08:04:22),
 * and the space came back over the next minute. Three wakes from hibernation, 12-15, 12-21 04:16Z
 * and 12-21 16:03Z, refused writes for 35 to 49 s each; no other wake did.
 *
 * So the watermark asks this module how much of the missing space is the image's: an EPISODE
 * starts when the image is found at least MIN_IMAGE_GROWTH_BYTES larger than at the look before
 * (its BASELINE). While it lasts the credit is what the image grew by, less the free space that has
 * come back since the image was at its peak. It is never judged by the image's size on the way down:
 * macOS cuts the image over tens of seconds, extent by extent (554,917 of them on 2026-12-30), and
 * each cut shows as free space at the same time. 2026-12-31 00:52:21Z: a look 34 s after the wake
 * found the image cut by its first 1.3 GB and 1.3 GB more free, read that as "all it let go is
 * back", ended the episode with 27 GB still held, and refused 19 writes for 42 s.
 *
 * The credit only ever goes down in an episode, so space something else fills afterwards is never
 * taken for the image's. Space freed elsewhere is: the effective number is about what free would be
 * with no other writer, for at most the window, over the real-free floor. Once the image is cut to
 * within REST_ABOVE_BYTES of its baseline, what it still holds is its resting size and is not
 * credited. An image that grows again after a cut is the next hibernation: a fresh episode. The
 * episode ends once nothing more is to come back, or IMAGE_CREDIT_WINDOW_MS after it began
 * (counted again once, from the wake, when the growth was seen as the machine went to sleep): a Mac
 * that keeps a full-size image for good (older Intel Macs) gets the credit once, for that window,
 * and none after, since its image never grows again. A server that starts after the wake has no
 * baseline and counts nothing. Under any credit stays a floor of real free space
 * (REAL_FREE_FLOOR_BYTES), and while the credit is what keeps the disk out of critical the big
 * writers (git sync, pushes) stay paused: only the small writes the 507 refuses go through.
 *
 * The watermark looks at once when the machine wakes (disk-watermark.ts), well before macOS trims
 * the image (28 s after the wake on 12-21): a first look after the trim would find a small image
 * and count nothing.
 *
 * Only the image is counted: swap files grow at the same moment, but they do not shrink back on
 * their own, and the image alone covers the whole drop seen (37 GB of credit at 0.19 GB free).
 */

import fsp from 'node:fs/promises';
import path from 'node:path';

const GiB = 1024 * 1024 * 1024;

/** The default hibernation file (`pmset -g`: hibernatefile; sysctl kern.hibernatefile). */
export const HIBERNATION_IMAGE_PATH = '/private/var/vm/sleepimage';
/** Growth smaller than this is the image's own resting-size change, not a hibernation. */
export const MIN_IMAGE_GROWTH_BYTES = 1 * GiB;
/** An image cut to this close to its baseline is at rest (2.0 and 3.7 GiB seen after a 2.0 GiB start). */
export const REST_ABOVE_BYTES = 3 * GiB;
/** How long an episode's credit may last, counted again once after the sleep that follows it. */
export const IMAGE_CREDIT_WINDOW_MS = 5 * 60_000;
/** A gap this long between two looks is the machine asleep (the watermark looks every minute). */
export const SLEEP_GAP_MS = 3 * 60_000;
/**
 * Real free space under any credit: below it the credit is off for the rest of the episode (once,
 * so a count hovering at it never flips writes on and off). The wakes that showed the image's loan
 * had 175 MB and 189 MB really free; the writes the 507 guards are kilobytes of JSON, and the big
 * ones (git sync, pushes) stay paused while the credit is what keeps the disk out of critical
 * (disk-watermark.ts isDiskBulkWriteBlocked).
 */
export const REAL_FREE_FLOOR_BYTES = 64 * 1024 * 1024;

interface Episode {
  /** The image's size at the look before it grew. */
  baseline: number;
  /** Its largest size seen in this episode. */
  peak: number;
  /** The least free space seen while the image was at its peak. */
  freeAtPeak: number;
  deadline: number;
  /** The deadline was counted again after a sleep (only once per episode). */
  extended: boolean;
  /** Real free space fell under REAL_FREE_FLOOR_BYTES in this episode: no more credit. */
  floorHit: boolean;
  /** The image's size at the last look that could read it. */
  lastSize: number;
  /** What was still to come back at the last look: it never goes up. */
  pending: number;
}

function newEpisode(baseline: number, size: number, free: number, now: number): Episode {
  return {
    baseline, peak: size, freeAtPeak: free, deadline: now + IMAGE_CREDIT_WINDOW_MS,
    extended: false, floorHit: false, lastSize: size, pending: size - baseline,
  };
}

export interface ImageTracker {
  /** The image's size at the last look, outside an episode; null before the first look. */
  baseline: number | null;
  episode: Episode | null;
  lastLookAt: number | null;
}

export const EMPTY_IMAGE_TRACKER: ImageTracker = { baseline: null, episode: null, lastLookAt: null };

export interface ImageStep {
  tracker: ImageTracker;
  /** Bytes to count as free on this look. */
  credit: number;
  /** This look began an episode (for one log line). */
  started: boolean;
  /** This look ended one. */
  ended: boolean;
}

/**
 * One look. `image` is the image's allocated bytes (null: no image, or unreadable, or on another
 * disk), `free` the filesystem's real free bytes, `wokeAt` the machine's last wake as the sleep
 * ledger saw it (src/lib/sleep-ledger.ts lastWokeAt). Pure, for tests.
 */
export function stepImageCredit(t: ImageTracker, image: number | null, free: number, now: number, wokeAt?: number): ImageStep {
  const slept = t.lastLookAt !== null
    && (now - t.lastLookAt > SLEEP_GAP_MS || (wokeAt !== undefined && wokeAt > t.lastLookAt));
  let ep = t.episode ? { ...t.episode } : null;
  if (!ep && image === null) {
    // Nothing to read now: keep what the last look knew, so one failed read loses no baseline.
    return { tracker: { ...t, lastLookAt: now }, credit: 0, started: false, ended: false };
  }
  // In an episode, a look that cannot read the image keeps its last size: one failed read neither
  // ends the credit nor leaves a baseline of 0 for the next episode to grow from.
  const size = image ?? ep?.lastSize ?? 0;
  let started = false;
  if (!ep) {
    if (t.baseline === null || size < t.baseline + MIN_IMAGE_GROWTH_BYTES) {
      return { tracker: { baseline: size, episode: null, lastLookAt: now }, credit: 0, started: false, ended: false };
    }
    ep = newEpisode(t.baseline, size, free, now);
    started = true;
  } else if (ep.lastSize < ep.peak && size >= ep.lastSize + MIN_IMAGE_GROWTH_BYTES) {
    // Cut, and grown again: the next hibernation, before this one's space was all back.
    ep = newEpisode(ep.baseline, size, free, now);
    started = true;
  } else {
    // The hibernation's own sleep (a look that saw the image grow as the machine went to sleep):
    // count the window from the wake, once. A later sleep, or one after a cut, never extends it.
    if (slept && !ep.extended && size === ep.peak) {
      ep.deadline = now + IMAGE_CREDIT_WINDOW_MS;
      ep.extended = true;
    }
    if (size > ep.peak) {
      // Still growing (a look while the Mac goes to sleep): count from here.
      ep.peak = size;
      ep.freeAtPeak = free;
      ep.pending = size - ep.baseline;
    } else {
      // Space taken since the peak (swap grows at the same moment) is not the image's and never
      // comes back with it.
      ep.freeAtPeak = Math.min(ep.freeAtPeak, free);
    }
  }
  ep.lastSize = size;
  if (free < REAL_FREE_FLOOR_BYTES) ep.floorHit = true;
  const atRest = size < ep.peak && size - ep.baseline < REST_ABOVE_BYTES;
  const owed = atRest ? ep.peak - size : ep.peak - ep.baseline;
  ep.pending = Math.max(0, Math.min(ep.pending, owed - (free - ep.freeAtPeak)));
  if (now > ep.deadline || ep.pending === 0) {
    return { tracker: { baseline: size, episode: null, lastLookAt: now }, credit: 0, started: false, ended: true };
  }
  return { tracker: { baseline: t.baseline, episode: ep, lastLookAt: now }, credit: ep.floorHit ? 0 : ep.pending, started, ended: false };
}

/** The watched filesystem's size, so the image is counted only where it takes the same space. */
export interface WatchedFs { blocks: number; bsize: number }

/**
 * The image's allocated bytes, or null where there is none (every OS but macOS), it is unreadable,
 * or it sits in another APFS container than the watched path (WALNUT_HOME on an external disk).
 * The image lives on the VM volume, a different device from the data volume, but the volumes of
 * one container share its free space and statfs reports the container's blocks for each.
 */
export type ImageReader = (watched: WatchedFs) => Promise<number | null>;

export const readHibernationImage: ImageReader = async (watched) => {
  if (process.platform !== 'darwin') return null;
  try {
    const [s, f] = await Promise.all([fsp.stat(HIBERNATION_IMAGE_PATH), fsp.statfs(path.dirname(HIBERNATION_IMAGE_PATH))]);
    if (Number(f.blocks) !== watched.blocks || Number(f.bsize) !== watched.bsize) return null;
    // Allocated, not logical, size: the space it takes is what the free count misses.
    return s.blocks * 512;
  } catch {
    return null;
  }
};
