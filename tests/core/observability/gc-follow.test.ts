/**
 * After each forced full collection the footprint is read when it ends and 1, 2 and 5 s later, on
 * one `memory gc after` line: the nudge line's afterMb comes at no fixed time, so it could not say
 * whether a climb right after an ask (Mac, 12-20 02:51:08Z: 1,670 to 2,130 MB within 2 s) was the
 * collection's doing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { nudgeGcUnderPressure, _resetMemoryLedgerForTesting } from '../../../src/core/observability/memory-ledger.js';
import { GC_FOLLOW_AT_MS, _setGcFollowReadForTesting } from '../../../src/core/observability/gc-nudge.js';
import { log } from '../../../src/logging/index.js';
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js';

beforeEach(() => { _resetMemoryLedgerForTesting(); vi.useFakeTimers(); });
afterEach(() => { _setGcFollowReadForTesting(null); __resetSleepLedgerForTest(null); vi.useRealTimers(); });

describe('memory gc after', () => {
  it('logs the readings when the collection ends and 1, 2 and 5 s after, with how far they rose', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      const readings = [1670, 1700, 2130, 2050];
      _setGcFollowReadForTesting(() => readings.shift() ?? 0);
      const gc = vi.fn(() => 1024 * 1048576);
      nudgeGcUnderPressure(9_400_000_000, gc, 5000, 2600);
      expect(gc).toHaveBeenCalledTimes(1);
      const after = () => info.mock.calls.filter(([m]) => m === 'memory gc after');
      vi.advanceTimersByTime(GC_FOLLOW_AT_MS[GC_FOLLOW_AT_MS.length - 1]! - 1);
      expect(after()).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(after()).toEqual([['memory gc after', { beforeMb: 5000, endMb: 1670, at1sMb: 1700, at2sMb: 2130, at5sMb: 2050, roseMb: 460, gcMs: expect.any(Number) }]]);
    } finally { info.mockRestore(); }
  });

  it('drops the line when the machine slept inside the follow-up', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      // The monotonic clock stops in a sleep: here it stands 60 s behind the wall clock by the end.
      let slept = 0;
      __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() - slept });
      _setGcFollowReadForTesting(() => 1600);
      nudgeGcUnderPressure(9_600_000_000, vi.fn(() => 1024 * 1048576), 5000, 2600);
      vi.advanceTimersByTime(2_000);
      slept = 60_000;
      vi.advanceTimersByTime(3_000);
      expect(info.mock.calls.filter(([m]) => m === 'memory gc after')).toEqual([]);
    } finally { info.mockRestore(); }
  });

  it('takes no reading when no collection was asked', () => {
    const read = vi.fn(() => 1000);
    _setGcFollowReadForTesting(read);
    nudgeGcUnderPressure(9_500_000_000, vi.fn(), 4000, 2600);
    vi.advanceTimersByTime(10_000);
    expect(read).not.toHaveBeenCalled();
  });
});
