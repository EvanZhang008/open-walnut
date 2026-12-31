/**
 * A wake from hibernation no longer answers 507: macOS's hibernation image borrows the free space
 * before the sleep and gives it back within a couple of minutes of the wake, and the disk watermark
 * counts that space as free meanwhile (src/core/disk-hibernation-image.ts).
 *
 * RECORDED_WAKES holds wake patterns that would refuse writes if the image were ignored, as image and
 * free space sizes over time: each must read writable through its whole wake. A new pattern that
 * refuses writes joins the table with its numbers.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-diskimg-test'));

import {
  pollDiskWatermarkOnce,
  isDiskWriteBlocked,
  getDiskWatermarkState,
  resetDiskWatermarkForTest,
  _setStatfsForTest,
  _setHibernationImageReaderForTest,
  isDiskBulkWriteBlocked,
  startDiskWatermarkMonitor,
} from '../../src/core/disk-watermark.js';
import {
  stepImageCredit,
  EMPTY_IMAGE_TRACKER,
  IMAGE_CREDIT_WINDOW_MS,
  MIN_IMAGE_GROWTH_BYTES,
  REAL_FREE_FLOOR_BYTES,
} from '../../src/core/disk-hibernation-image.js';
import { isDiskPullOnly, resetSyncGuardForTest } from '../../src/integrations/git-sync.js';
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js';

const GiB = 1024 ** 3;
/** The Mac's data volume: 91% used with 43.6 GB free after the space came back (12-21 16:05:36Z). */
const DISK_BYTES = 484e9;
const BSIZE = 4096;

interface Look { at: string; image: number | null; free: number }

/** One wake: the look before the sleep, then the looks after the wake (UTC). */
interface RecordedWake { name: string; looks: Look[] }

const RECORDED_WAKES: RecordedWake[] = [
  {
    // Low Power Sleep: the image grows from 2147483648 to 39424360448 with 44793069568 free before
    // the sleep. After the wake the image is trimmed to 3929014272, not to its starting size, and the
    // free space comes back later than the trim.
    name: 'image trimmed above its starting size',
    looks: [
      { at: '2026-01-01T12:00:00Z', image: 2147483648, free: 44793069568 },
      { at: '2026-01-01T13:00:00Z', image: 39424360448, free: 189001728 },
      { at: '2026-01-01T13:00:05Z', image: 39424360448, free: 189001728 },
      { at: '2026-01-01T13:00:15Z', image: 39424360448, free: 200000000 },
      { at: '2026-01-01T13:00:25Z', image: 3929014272, free: 900000000 },
      { at: '2026-01-01T13:00:30Z', image: 3929014272, free: 3000000000 },
      { at: '2026-01-01T13:00:35Z', image: 3929014272, free: 6034309120 },
      { at: '2026-01-01T13:01:35Z', image: 3929014272, free: 43579183104 },
    ],
  },
  {
    // The image grows from 2147483648 to 33520877568 with 37815844864 free before the sleep. After the
    // wake it is trimmed back to its starting size, and the free space comes back later than the trim.
    name: 'image trimmed to its starting size',
    looks: [
      { at: '2026-01-02T12:00:00Z', image: 2147483648, free: 37815844864 },
      { at: '2026-01-02T12:16:00Z', image: 33520877568, free: 175000000 },
      { at: '2026-01-02T12:16:26Z', image: 33520877568, free: 175000000 },
      { at: '2026-01-02T12:16:44Z', image: 2147483648, free: 2500000000 },
      { at: '2026-01-02T12:16:49Z', image: 2147483648, free: 6721781760 },
      { at: '2026-01-02T12:17:49Z', image: 2147483648, free: 37291307008 },
    ],
  },
  {
    // The image grows from 2147483648 to 30474764288 with 33695989760 free before the sleep. The look
    // 34 s after the wake lands while macOS is still cutting it: 1472548864 free, and the image cut
    // by that much and no more (29.15e9: worked out from the free space, the log did not hold it).
    // Before the fix that look ended the episode, and writes were refused for the next 42 s.
    name: 'a look in the middle of the cut',
    looks: [
      { at: '2026-01-03T12:00:00Z', image: 2147483648, free: 33695989760 },
      { at: '2026-01-03T13:08:00Z', image: 30474764288, free: 147857408 },
      { at: '2026-01-03T13:08:34Z', image: 29150072832, free: 1472548864 },
      { at: '2026-01-03T13:09:16Z', image: 2147483648, free: 6722789376 },
      { at: '2026-01-03T13:10:16Z', image: 2147483648, free: 26733477888 },
      { at: '2026-01-03T13:11:16Z', image: 2147483648, free: 33000000000 },
    ],
  },
];

let current: Look = { at: '', image: null, free: DISK_BYTES };

function statfsOf(free: number) {
  const bavail = Math.floor(free / BSIZE);
  return { bsize: BSIZE, blocks: Math.floor(DISK_BYTES / BSIZE), bfree: bavail, bavail };
}

async function lookAt(l: Look) {
  current = l;
  vi.setSystemTime(new Date(l.at));
  return pollDiskWatermarkOnce();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  resetSyncGuardForTest();
  resetDiskWatermarkForTest();
  _setStatfsForTest(async () => statfsOf(current.free));
  _setHibernationImageReaderForTest(async () => current.image);
});

afterEach(() => {
  _setStatfsForTest(null);
  _setHibernationImageReaderForTest(null);
  resetDiskWatermarkForTest();
  vi.useRealTimers();
});

describe('a wake from hibernation keeps writes open', () => {
  it.each(RECORDED_WAKES)('$name: no look refuses writes, and the credit ends once the space is back', async (wake) => {
    for (const l of wake.looks) {
      const s = await lookAt(l);
      expect(isDiskWriteBlocked(), `${l.at}: ${s.availBytes} free, credit ${s.imageCreditBytes}`).toBe(false);
      expect(s.availBytes).toBe(Math.floor(l.free / BSIZE) * BSIZE); // the real free count is reported as read
    }
    expect(getDiskWatermarkState().imageCreditBytes).toBe(0);
  });

  it.each(RECORDED_WAKES)('$name: without the image count, the same wake refuses writes (what the user saw)', async (wake) => {
    _setHibernationImageReaderForTest(async () => null);
    const blocked: string[] = [];
    for (const l of wake.looks) {
      await lookAt(l);
      if (isDiskWriteBlocked()) blocked.push(l.at);
    }
    expect(blocked.length).toBeGreaterThan(0);
  });

  it('real free space under the floor refuses writes whatever the image holds, for the rest of the episode', async () => {
    const [before, wake] = RECORDED_WAKES[0]!.looks;
    await lookAt(before!);
    await lookAt({ ...wake!, free: REAL_FREE_FLOOR_BYTES - 1 });
    expect(isDiskWriteBlocked()).toBe(true);
    expect(getDiskWatermarkState().imageCreditBytes).toBe(0);
    // Back above the floor a few seconds later: no flip back to writable (no card, latch or wake churn).
    await lookAt({ at: '2026-12-21T16:04:06Z', image: wake!.image, free: REAL_FREE_FLOOR_BYTES + 10_000_000 });
    expect(isDiskWriteBlocked()).toBe(true);
  });

  it('while only the credit keeps the disk out of critical, git sync and pushes stay paused', async () => {
    const [before, wake, , , , , atSix, back] = RECORDED_WAKES[0]!.looks;
    await lookAt(before!);
    await lookAt(wake!);
    expect(isDiskWriteBlocked()).toBe(false);
    expect(isDiskBulkWriteBlocked()).toBe(true);
    expect(isDiskPullOnly()).toBe(true);
    await lookAt(atSix!); // 6.0 GB really free: past the critical line on its own
    expect(isDiskBulkWriteBlocked()).toBe(false);
    await lookAt(back!);
    expect(isDiskBulkWriteBlocked()).toBe(false);
    expect(isDiskPullOnly()).toBe(false);
  });

  it('one failed read of the image loses no baseline: the wake after it is still counted', async () => {
    const [before, wake] = RECORDED_WAKES[0]!.looks;
    await lookAt(before!);
    await lookAt({ at: '2026-12-21T05:14:00Z', image: null, free: before!.free });
    await lookAt(wake!);
    expect(isDiskWriteBlocked()).toBe(false);
  });

  it('an image that never shrinks (a Mac keeping a full-size one) is counted for one window, then the disk is judged as read', async () => {
    const img = 40 * GiB;
    await lookAt({ at: '2026-12-21T00:00:00Z', image: 2 * GiB, free: 45 * GiB });
    await lookAt({ at: '2026-12-21T08:00:00Z', image: img, free: 0.2 * GiB });
    expect(isDiskWriteBlocked()).toBe(false);
    // The watermark looks every minute.
    for (const m of [1, 2, 3, 4]) {
      await lookAt({ at: `2026-12-21T08:0${m}:00Z`, image: img, free: 0.2 * GiB });
      expect(isDiskWriteBlocked()).toBe(false);
    }
    await lookAt({ at: '2026-12-21T08:05:01Z', image: img, free: 0.2 * GiB });
    expect(isDiskWriteBlocked()).toBe(true);
    // The image stays at its size: no growth, no credit, ever again, across sleeps too.
    await lookAt({ at: '2026-12-21T08:06:00Z', image: img, free: 0.2 * GiB });
    await lookAt({ at: '2026-12-21T19:00:00Z', image: img, free: 0.2 * GiB });
    expect(isDiskWriteBlocked()).toBe(true);
  });

  it('a server that starts after the wake knows no baseline and counts nothing', async () => {
    await lookAt({ at: '2026-12-21T16:04:01Z', image: 39424360448, free: 189001728 });
    expect(isDiskWriteBlocked()).toBe(true);
  });

  it('no image (Linux, or unreadable) changes nothing', async () => {
    _setHibernationImageReaderForTest(async () => { throw new Error('EACCES'); });
    await lookAt({ at: '2026-12-21T16:04:01Z', image: null, free: 1 * GiB });
    expect(isDiskWriteBlocked()).toBe(true);
    await lookAt({ at: '2026-12-21T16:05:01Z', image: null, free: 40 * GiB });
    expect(isDiskWriteBlocked()).toBe(false);
  });
});

/**
 * The class, not only the wakes seen: macOS may cut the image in any steps, and the space may show
 * as free with the cut, ahead of it or long after. Whatever the order, no look may refuse writes.
 */
describe('any way macOS gives the space back keeps writes open', () => {
  const GROWN = 28 * GiB;
  const LOW = 0.15 * GiB;
  const shapes: [string, (k: number) => number, (k: number) => number][] = [
    ['image and free move together', (k) => k, (k) => k],
    ['the image is cut at once, free follows', (k) => (k > 0 ? 1 : 0), (k) => k],
    ['free lags the cut', (k) => k, (k) => k * k * k],
    ['free leads the cut', (k) => k * k * k, (k) => k],
    ['the size never moves until the end', (k) => (k < 1 ? 0 : 1), (k) => k],
    ['the cut stops half way for a while', (k) => (k < 0.3 ? k : k < 0.7 ? 0.3 : k), (k) => (k < 0.3 ? k : k < 0.7 ? 0.3 : k)],
  ];
  it.each(shapes)('%s', async (_name, cut, back) => {
    const t0 = Date.parse('2026-01-04T12:00:00Z');
    await lookAt({ at: new Date(t0).toISOString(), image: 2 * GiB, free: 32 * GiB });
    const wake = t0 + 3600_000;
    const STEPS = 48; // 4 minutes of looks every 5 s
    for (let i = 0; i <= STEPS; i++) {
      const k = i / STEPS;
      const s = await lookAt({ at: new Date(wake + i * 5_000).toISOString(), image: 2 * GiB + GROWN * (1 - cut(k)), free: LOW + GROWN * back(k) });
      expect(isDiskWriteBlocked(), `look ${i}: ${s.availBytes} free, credit ${s.imageCreditBytes}`).toBe(false);
    }
    expect(getDiskWatermarkState().imageCreditBytes).toBe(0);
  });
});

describe('stepImageCredit', () => {
  const t0 = Date.parse('2026-12-21T00:00:00Z');

  it('a resting image that changes by less than a GiB is no episode', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 2 * GiB + MIN_IMAGE_GROWTH_BYTES - 1, 40 * GiB, t0 + 60_000);
    expect(s.credit).toBe(0);
    expect(s.tracker.episode).toBeNull();
    expect(s.tracker.baseline).toBe(2 * GiB + MIN_IMAGE_GROWTH_BYTES - 1);
  });

  it('the window is counted again after a sleep only once', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 40 * GiB, 0.2 * GiB, t0 + 60_000);
    // A Mac keeping its full-size image, dark wakes every 4 minutes through the night.
    let at = t0 + 60_000;
    let credited = 0;
    for (let i = 0; i < 100 && s.tracker.episode; i++) {
      at += 4 * 60_000;
      s = stepImageCredit(s.tracker, 40 * GiB, 0.2 * GiB, at);
      if (s.credit > 0) credited++;
    }
    expect(s.tracker.episode).toBeNull();
    expect(credited).toBeLessThanOrEqual(2);
    // Cut, then a sleep: no extension.
    s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 40 * GiB, 0.2 * GiB, t0 + 60_000);
    s = stepImageCredit(s.tracker, 4 * GiB, 1 * GiB, t0 + 120_000);
    s = stepImageCredit(s.tracker, 4 * GiB, 1 * GiB, t0 + 120_000 + IMAGE_CREDIT_WINDOW_MS);
    expect(s.tracker.episode).toBeNull();
  });

  it('a wake the sleep ledger saw counts as the sleep, however short the gap', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 4 * GiB, t0 + 10_000);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + IMAGE_CREDIT_WINDOW_MS, t0 + IMAGE_CREDIT_WINDOW_MS - 1_000);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + 2 * IMAGE_CREDIT_WINDOW_MS - 1_000);
    expect(s.credit).toBe(36 * GiB);
  });

  it('space taken while the image holds its peak (swap) is not owed back: the episode still ends', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 4 * GiB, t0 + 10_000);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + 60_000);
    s = stepImageCredit(s.tracker, 4 * GiB, 10 * GiB, t0 + 90_000);
    expect(s.credit).toBeCloseTo(24.2 * GiB, -3);
    s = stepImageCredit(s.tracker, 4 * GiB, 34.2 * GiB, t0 + 120_000);
    expect(s.ended).toBe(true);
  });

  it('a failed read in the middle of an episode keeps the credit, and the next episode grows from a real size', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + 60_000);
    s = stepImageCredit(s.tracker, null, 0.2 * GiB, t0 + 65_000);
    expect(s.credit).toBe(36 * GiB);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + 70_000);
    expect(s.credit).toBe(36 * GiB);
    s = stepImageCredit(s.tracker, 4 * GiB, 1 * GiB, t0 + 90_000);
    s = stepImageCredit(s.tracker, null, 40 * GiB, t0 + 120_000); // all back, on a look that cannot read it
    expect(s.ended).toBe(true);
    expect(s.tracker.baseline).toBe(4 * GiB);
    s = stepImageCredit(s.tracker, 4 * GiB, 40 * GiB, t0 + 180_000);
    expect(s.tracker.episode).toBeNull();
  });

  it('a disk something else fills after part of the space is back is not hidden', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + 60_000);
    s = stepImageCredit(s.tracker, 12 * GiB, 26.2 * GiB, t0 + 90_000);
    expect(s.credit).toBeCloseTo(10 * GiB, -3);
    s = stepImageCredit(s.tracker, 12 * GiB, 1.2 * GiB, t0 + 95_000); // a build wrote 25 GiB
    expect(s.credit).toBeCloseTo(10 * GiB, -3);
    s = stepImageCredit(s.tracker, 4 * GiB, 9.2 * GiB, t0 + 100_000);
    expect(s.credit).toBeLessThanOrEqual(10 * GiB);
  });

  it('a second hibernation before all the space is back is counted from its own wake', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, t0 + 3600_000);
    s = stepImageCredit(s.tracker, 20 * GiB, 10 * GiB, t0 + 3660_000);
    expect(s.tracker.episode).not.toBeNull();
    const second = t0 + 3 * 3600_000;
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, second);
    expect(s.started).toBe(true);
    expect(s.credit).toBe(36 * GiB);
    s = stepImageCredit(s.tracker, 30 * GiB, 8.2 * GiB, second + 30_000);
    expect(s.credit).toBeCloseTo(28 * GiB, -3);
  });

  it('a second, larger hibernation before any cut is counted from its own wake', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 25 * GiB, 0.2 * GiB, t0 + 3600_000); // the first wake
    s = stepImageCredit(s.tracker, 25 * GiB, 8.2 * GiB, t0 + 3610_000); // something gave 8 GiB back
    const second = t0 + 2 * 3600_000;
    s = stepImageCredit(s.tracker, 33 * GiB, 0.2 * GiB, second);
    expect(s.credit).toBe(31 * GiB);
    s = stepImageCredit(s.tracker, 33 * GiB, 0.2 * GiB, second + IMAGE_CREDIT_WINDOW_MS - 1);
    expect(s.credit).toBe(31 * GiB);
  });

  it('growth seen before the sleep is still counted at the wake: the sleep restarts the window', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 4 * GiB, t0 + 10_000); // a look during the sleep's entry
    expect(s.started).toBe(true);
    const wake = t0 + 11 * 3600_000;
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, wake);
    expect(s.credit).toBe(36 * GiB);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.2 * GiB, wake + IMAGE_CREDIT_WINDOW_MS - 1);
    expect(s.credit).toBe(36 * GiB);
  });

  it('space used by others while the image is still held lowers the effective free space with it', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 4 * GiB, t0 + 60_000);
    const before = 4 * GiB + s.credit;
    s = stepImageCredit(s.tracker, 38 * GiB, 2 * GiB, t0 + 65_000); // something else wrote 2 GiB
    expect(2 * GiB + s.credit).toBe(before - 2 * GiB);
  });

  it('after the cut, the credit shrinks as the space shows up, and ends when all of it has', () => {
    let s = stepImageCredit(EMPTY_IMAGE_TRACKER, 2 * GiB, 40 * GiB, t0);
    s = stepImageCredit(s.tracker, 38 * GiB, 0.25 * GiB, t0 + 60_000);
    s = stepImageCredit(s.tracker, 4 * GiB, 10.25 * GiB, t0 + 90_000);
    expect(s.credit).toBe(24 * GiB);
    s = stepImageCredit(s.tracker, 4 * GiB, 34.25 * GiB, t0 + 120_000);
    expect(s.ended).toBe(true);
    expect(s.credit).toBe(0);
    expect(s.tracker.baseline).toBe(4 * GiB);
  });
});

describe('the monitor looks when the machine wakes', () => {
  it('while the credit holds, the disk is looked at every few seconds', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-12-21T16:00:00Z'));
    let looks = 0;
    _setStatfsForTest(async () => { looks++; return statfsOf(current.free); });
    current = { at: '', image: 2 * GiB, free: 40 * GiB };
    const monitor = startDiskWatermarkMonitor({ intervalMs: 60_000 });
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(looks).toBe(1);
      current = { at: '', image: 38 * GiB, free: 0.2 * GiB };
      await vi.advanceTimersByTimeAsync(60_000);
      expect(looks).toBe(2);
      expect(isDiskWriteBlocked()).toBe(false);
      expect(getDiskWatermarkState().imageCreditBytes).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(looks).toBe(3);
    } finally {
      monitor.stop();
    }
  });

  it('a wake the sleep ledger sees brings a look within seconds, not at the next minute', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    let wall = Date.parse('2026-12-21T05:00:00Z');
    let mono = 0;
    vi.setSystemTime(wall);
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono });
    let looks = 0;
    _setStatfsForTest(async () => { looks++; return statfsOf(40e9); });
    const monitor = startDiskWatermarkMonitor({ intervalMs: 60_000 });
    const advance = async (ms: number) => { wall += ms; mono += ms; vi.setSystemTime(wall); await vi.advanceTimersByTimeAsync(ms); };
    try {
      await advance(5_000);
      expect(looks).toBe(1);
      await advance(20_000);
      expect(looks).toBe(1);
      wall += 11 * 3600_000; // asleep: the wall clock moves, the monotonic one and the timers do not
      vi.setSystemTime(wall);
      await advance(3_000);
      expect(looks).toBe(2);
      await advance(30_000);
      expect(looks).toBe(2); // the minute timer was started again from the wake's look
    } finally {
      monitor.stop();
      __resetSleepLedgerForTest(null);
    }
  });
});
