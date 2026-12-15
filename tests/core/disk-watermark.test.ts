/**
 * Disk watermark monitor — threshold logic, hysteresis, safe-mode wiring, and
 * notification plumbing (2026-08-12 cloud ENOSPC outage regression suite).
 *
 * The statfs syscall is mocked via the module's injection hook, so every fill
 * level is exact and no test depends on the machine's real disk.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-diskwm-test'));

import {
  usedPercent,
  nextLevel,
  pollDiskWatermarkOnce,
  startDiskWatermarkMonitor,
  CRITICAL_POLL_INTERVAL_MS,
  getDiskWatermarkState,
  isDiskWriteBlocked,
  resetDiskWatermarkForTest,
  _setStatfsForTest,
  WARN_PCT,
  CRITICAL_PCT,
  HYSTERESIS_PCT,
  WARN_MIN_AVAIL_BYTES,
  CRITICAL_MIN_AVAIL_BYTES,
  inodeUsage,
  nextInodeLevel,
  INODE_WARN_PCT,
  INODE_CRITICAL_PCT,
  INODE_CRITICAL_MAX_FREE,
} from '../../src/core/disk-watermark.js';
import { isDiskPullOnly, resetSyncGuardForTest } from '../../src/integrations/git-sync.js';

const GiB = 1024 * 1024 * 1024;

/**
 * statfs stub for a 30GiB filesystem (the incident box's root size) at the
 * given used percent. Small on purpose: percent thresholds AND the
 * absolute-free gates must both trip, exactly like the real outage.
 */
function fakeFs(usedPct: number) {
  const blocks = 30 * 256; // 30GiB at 4MiB "blocks" — keeps numbers readable
  const bsize = 4 * 1024 * 1024;
  const bavail = Math.round(blocks * (100 - usedPct) / 100);
  return { bsize, blocks, bfree: bavail, bavail };
}

function stubUsedPct(pct: number): void {
  _setStatfsForTest(async () => fakeFs(pct));
}

beforeEach(() => {
  resetSyncGuardForTest();
  resetDiskWatermarkForTest();
});

afterEach(() => {
  _setStatfsForTest(null);
  resetDiskWatermarkForTest();
  resetSyncGuardForTest();
});

describe('usedPercent', () => {
  it('matches df semantics (root reserve counts as used)', () => {
    // 1000 blocks, 100 free but only 50 available to unprivileged users:
    // used=900, denom=950 → 95%
    expect(usedPercent({ bsize: 4096, blocks: 1000, bfree: 100, bavail: 50 })).toBe(95);
  });

  it('handles bigint fields and degenerate zero denominators', () => {
    expect(usedPercent({ bsize: 4096n, blocks: 1000n, bfree: 500n, bavail: 500n })).toBe(50);
    expect(usedPercent({ bsize: 4096, blocks: 0, bfree: 0, bavail: 0 })).toBe(0);
  });
});

describe('nextLevel thresholds + hysteresis', () => {
  const lowAvail = 1 * GiB; // low enough to satisfy both absolute-free gates

  it('enters warn at WARN_PCT and critical at CRITICAL_PCT', () => {
    expect(nextLevel(WARN_PCT - 1, lowAvail, 'ok')).toBe('ok');
    expect(nextLevel(WARN_PCT, lowAvail, 'ok')).toBe('warn');
    expect(nextLevel(CRITICAL_PCT - 1, lowAvail, 'ok')).toBe('warn');
    expect(nextLevel(CRITICAL_PCT, lowAvail, 'ok')).toBe('critical');
  });

  it('requires the absolute-free condition, not percent alone (APFS purgeable trap)', () => {
    // 92% used but 50GB genuinely available — a healthy large disk, not an emergency.
    expect(nextLevel(92, 50 * GiB, 'ok')).toBe('ok');
    expect(nextLevel(85, WARN_MIN_AVAIL_BYTES + GiB, 'ok')).toBe('ok');
    // And the entry cases just under the byte gates do trip.
    expect(nextLevel(85, WARN_MIN_AVAIL_BYTES, 'ok')).toBe('warn');
    expect(nextLevel(92, CRITICAL_MIN_AVAIL_BYTES, 'ok')).toBe('critical');
  });

  it('holds a level inside the hysteresis band instead of flapping', () => {
    // critical entered at 90; 89 stays critical (within 2 points), 87 drops.
    expect(nextLevel(CRITICAL_PCT - 1, lowAvail, 'critical')).toBe('critical');
    expect(nextLevel(CRITICAL_PCT - HYSTERESIS_PCT - 1, lowAvail, 'critical')).toBe('warn');
    // warn entered at 80; 79 stays warn, 77 drops to ok.
    expect(nextLevel(WARN_PCT - 1, lowAvail, 'warn')).toBe('warn');
    expect(nextLevel(WARN_PCT - HYSTERESIS_PCT - 1, lowAvail, 'warn')).toBe('ok');
  });

  it('never holds a level for a fresh (ok) reading', () => {
    expect(nextLevel(WARN_PCT - 1, lowAvail, 'ok')).toBe('ok');
  });
});

describe('pollDiskWatermarkOnce side effects', () => {
  it('warns before refusing uploads on a 100 GiB hub and retires both cards after cleanup', async () => {
    const notify = vi.fn();
    const recovered = vi.fn();
    const resumed = vi.fn();
    const free = (gib: number) => _setStatfsForTest(async () => ({
      bsize: GiB, blocks: 100, bfree: gib, bavail: gib,
    }));
    free(10);
    await pollDiskWatermarkOnce(notify, undefined, recovered, resumed);
    expect(getDiskWatermarkState().level).toBe('warn');
    expect(isDiskWriteBlocked()).toBe(false);
    expect(notify.mock.calls.map((c) => c[2])).toEqual(['disk:warn']);
    free(5);
    await pollDiskWatermarkOnce(notify, undefined, recovered, resumed);
    expect(isDiskWriteBlocked()).toBe(true);
    expect(notify.mock.calls.map((c) => c[2])).toEqual(['disk:warn', 'disk:critical']);
    free(35);
    await pollDiskWatermarkOnce(notify, undefined, recovered, resumed);
    expect(isDiskWriteBlocked()).toBe(false);
    expect(isDiskPullOnly()).toBe(false);
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(resumed).toHaveBeenCalledTimes(1);
    await pollDiskWatermarkOnce(notify, undefined, recovered, resumed);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(recovered).toHaveBeenCalledTimes(1);
  });

  it('fires ONE warn notification at 81% and none again while warn holds', async () => {
    const notify = vi.fn();
    stubUsedPct(81);
    await pollDiskWatermarkOnce(notify);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toBe('disk:warn');
    expect(getDiskWatermarkState().level).toBe('warn');
    expect(isDiskWriteBlocked()).toBe(false);
    expect(isDiskPullOnly()).toBe(false);

    // Steady state: same level, no repeat notification.
    await pollDiskWatermarkOnce(notify);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('at 92% blocks writes AND flips git-sync to disk pull-only', async () => {
    const notify = vi.fn();
    stubUsedPct(92);
    await pollDiskWatermarkOnce(notify);
    expect(getDiskWatermarkState().level).toBe('critical');
    expect(isDiskWriteBlocked()).toBe(true);
    expect(isDiskPullOnly()).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toBe('disk:critical');
  });

  it('recovery: critical → warn → ok releases the latch and write block', async () => {
    const notify = vi.fn();
    stubUsedPct(95);
    await pollDiskWatermarkOnce(notify);
    expect(isDiskPullOnly()).toBe(true);

    stubUsedPct(85); // below critical hysteresis, still warn
    await pollDiskWatermarkOnce(notify);
    expect(getDiskWatermarkState().level).toBe('warn');
    expect(isDiskWriteBlocked()).toBe(false);
    expect(isDiskPullOnly()).toBe(false);

    stubUsedPct(50);
    await pollDiskWatermarkOnce(notify);
    expect(getDiskWatermarkState().level).toBe('ok');
    // Notifications: 1 critical + 0 for recovery transitions (logs only).
    expect(notify.mock.calls.map((c) => c[2])).toEqual(['disk:critical']);
  });

  it('a FIRST measurement that reads ok is a recovery: the previous process\'s disk cards retire', async () => {
    // The level starts at 'ok' by assumption, so freeing space while the server
    // was down (or a restart after the fix) never crossed the edge: the cards sat.
    const notify = vi.fn();
    const recovered = vi.fn();
    stubUsedPct(50);
    await pollDiskWatermarkOnce(notify, undefined, recovered);
    expect(recovered).toHaveBeenCalledTimes(1);
    // Steady healthy polls afterwards stay silent; a later real edge fires again.
    await pollDiskWatermarkOnce(notify, undefined, recovered);
    await pollDiskWatermarkOnce(notify, undefined, recovered);
    expect(recovered).toHaveBeenCalledTimes(1);
    stubUsedPct(95);
    await pollDiskWatermarkOnce(notify, undefined, recovered);
    stubUsedPct(50);
    await pollDiskWatermarkOnce(notify, undefined, recovered);
    expect(recovered).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls.map((c) => c[2])).toEqual(['disk:critical']);
  });

  it('writes resuming (critical → warn or ok) fires once, so the tasks waiting on the disk retry', async () => {
    const resumed = vi.fn();
    stubUsedPct(50);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    stubUsedPct(85);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    // ok → warn never blocked writes: nothing resumed.
    expect(resumed).not.toHaveBeenCalled();
    stubUsedPct(95);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    expect(resumed).not.toHaveBeenCalled();
    stubUsedPct(85);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    expect(resumed).toHaveBeenCalledTimes(1);
    stubUsedPct(50);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    expect(resumed).toHaveBeenCalledTimes(1);
    // Straight from critical to ok is one resume too.
    stubUsedPct(95);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    stubUsedPct(40);
    await pollDiskWatermarkOnce(vi.fn(), undefined, undefined, resumed);
    expect(resumed).toHaveBeenCalledTimes(2);
  });

  // 2026-12-15: the Mac woke from hibernation with 175 MB free; the space came back within the minute,
  // but the next look was a minute later and two writes were refused 507 meanwhile.
  it('while critical the disk is looked at every 5 s, so writes resume within seconds of the space coming back; ok goes back to the minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let looks = 0;
    let pct = 95;
    _setStatfsForTest(async () => { looks++; return fakeFs(pct); });
    const resumed = vi.fn();
    const monitor = startDiskWatermarkMonitor({ notify: vi.fn(), onWritesResumed: resumed, intervalMs: 60_000 });
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(isDiskWriteBlocked()).toBe(true);
      expect(looks).toBe(1);
      await vi.advanceTimersByTimeAsync(CRITICAL_POLL_INTERVAL_MS);
      expect(looks).toBe(2);
      pct = 50;
      await vi.advanceTimersByTimeAsync(CRITICAL_POLL_INTERVAL_MS);
      expect(isDiskWriteBlocked()).toBe(false);
      expect(resumed).toHaveBeenCalledTimes(1);
      const atOk = looks;
      await vi.advanceTimersByTimeAsync(59_000);
      expect(looks).toBe(atOk);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(looks).toBe(atOk + 1);
    } finally {
      monitor.stop();
      vi.useRealTimers();
    }
  });

  it('a first measurement that reads warn or critical is NOT a recovery', async () => {
    const recovered = vi.fn();
    stubUsedPct(95);
    await pollDiskWatermarkOnce(vi.fn(), undefined, recovered);
    expect(recovered).not.toHaveBeenCalled();
  });

  it('fail-open: statfs errors keep the previous state and never block writes', async () => {
    stubUsedPct(50);
    await pollDiskWatermarkOnce();
    _setStatfsForTest(async () => { throw new Error('EIO'); });
    const state = await pollDiskWatermarkOnce();
    expect(state.level).toBe('ok');
    expect(isDiskWriteBlocked()).toBe(false);
    expect(isDiskPullOnly()).toBe(false);
  });

  it('fail-open from critical: a statfs outage does not silently clear the block', async () => {
    stubUsedPct(95);
    await pollDiskWatermarkOnce();
    _setStatfsForTest(async () => { throw new Error('EIO'); });
    const state = await pollDiskWatermarkOnce();
    // Previous (critical) state is KEPT — monitor blindness must not lift the
    // guard while the disk may still be full.
    expect(state.level).toBe('critical');
    expect(isDiskWriteBlocked()).toBe(true);
  });
});

/**
 * A disk out of inodes with bytes to spare (2026-12-07 clouddev: 524,288,000 of 524,288,000
 * used, 275 GB free; 2026-11-06 the same). Every new file fails with ENOSPC while a
 * bytes-only watermark reads ok, so the inode count is judged too.
 */
describe('inodes', () => {
  const TOTAL = 524_288_000;
  /** A disk with plenty of bytes free and `ffree` inodes left. */
  const inodesLeft = (ffree: number) => _setStatfsForTest(async () => ({
    bsize: GiB, blocks: 7_700, bfree: 275, bavail: 275, files: TOTAL, ffree,
  }));

  it('reads inode use, and none for a filesystem that reports no inode count', () => {
    expect(inodeUsage({ bsize: 1, blocks: 1, bfree: 1, bavail: 1, files: 1000, ffree: 10 })).toEqual({ usedPct: 99, free: 10 });
    expect(inodeUsage({ bsize: 1, blocks: 1, bfree: 1, bavail: 1, files: 0n, ffree: 0n })).toBeNull();
    expect(inodeUsage({ bsize: 1, blocks: 1, bfree: 1, bavail: 1 })).toBeNull();
    // A count with its free half missing is no count, never 0 free.
    expect(inodeUsage({ bsize: 1, blocks: 1, bfree: 1, bavail: 1, files: 1000 })).toBeNull();
    // 98.6% is not yet 99%.
    expect(inodeUsage({ bsize: 1, blocks: 1, bfree: 1, bavail: 1, files: 1000, ffree: 14 })?.usedPct).toBe(98);
  });

  it('the inode level keeps its own hysteresis: a byte level does not hold it', async () => {
    // Bytes critical, inodes 99.8% used with 1.1M free (inside the inode hold band, never past its entry).
    _setStatfsForTest(async () => ({ bsize: GiB, blocks: 100, bfree: 1, bavail: 1, files: TOTAL, ffree: 1_100_000 }));
    await pollDiskWatermarkOnce();
    expect(getDiskWatermarkState().level).toBe('critical');
    // The bytes recover; the inodes, never critical on their own, read warn, not a held critical.
    _setStatfsForTest(async () => ({ bsize: GiB, blocks: 100, bfree: 60, bavail: 60, files: TOTAL, ffree: 1_100_000 }));
    await pollDiskWatermarkOnce();
    expect(getDiskWatermarkState().level).toBe('warn');
    expect(isDiskWriteBlocked()).toBe(false);
  });

  it('needs both the percent and the absolute count, like bytes', () => {
    expect(nextInodeLevel(INODE_CRITICAL_PCT, 0, 'ok')).toBe('critical');
    expect(nextInodeLevel(INODE_WARN_PCT, 1_000, 'ok')).toBe('warn');
    // A small filesystem 99% used by percent still has more than the absolute count free: not critical.
    expect(nextInodeLevel(INODE_CRITICAL_PCT, INODE_CRITICAL_MAX_FREE + 1_000_000, 'ok')).toBe('warn');
    expect(nextInodeLevel(50, 0, 'ok')).toBe('ok');
  });

  it('the 2026-12-07 disk (bytes 97% with 275 GB free, inodes all used) blocks writes and says why', async () => {
    const notify = vi.fn();
    inodesLeft(0);
    await pollDiskWatermarkOnce(notify);
    const st = getDiskWatermarkState();
    expect(st).toMatchObject({ level: 'critical', freeInodes: 0, inodeUsedPct: 100 });
    expect(isDiskWriteBlocked()).toBe(true);
    expect(notify.mock.calls[0][2]).toBe('disk:critical');
    expect(notify.mock.calls[0][1]).toContain('file slots (inodes)');
  });

  it('recovers once the inodes are freed, and an untouched Mac (APFS, almost all free) reads ok', async () => {
    const recovered = vi.fn();
    inodesLeft(100);
    await pollDiskWatermarkOnce(undefined, undefined, recovered);
    expect(isDiskWriteBlocked()).toBe(true);
    inodesLeft(Math.round(TOTAL * 0.3));
    await pollDiskWatermarkOnce(undefined, undefined, recovered);
    expect(getDiskWatermarkState().level).toBe('ok');
    expect(recovered).toHaveBeenCalledTimes(1);
    _setStatfsForTest(async () => ({ bsize: 4096, blocks: 120_699_413, bfree: 10_063_677, bavail: 10_063_677, files: 403_005_811, ffree: 402_547_080 }));
    await pollDiskWatermarkOnce();
    expect(getDiskWatermarkState().level).toBe('ok');
  });
});
