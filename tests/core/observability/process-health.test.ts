/**
 * Process fd-health tripwire (inc-1783406628291: ~16k leaked fds made every
 * ssh spawn fail EBADF; the leak was invisible until the process died).
 */
import fsp from 'node:fs/promises';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getFdCount,
  fdBand,
  checkProcessFdHealth,
  processHealthSnapshot,
  _resetFdHealthState,
} from '../../../src/core/observability/process-health.js';

beforeEach(() => {
  _resetFdHealthState();
});

describe('getFdCount', () => {
  it('returns a plausible count for this process', async () => {
    const n = await getFdCount();
    expect(n).not.toBeNull();
    expect(n!).toBeGreaterThan(2); // stdin/stdout/stderr at minimum
    expect(n!).toBeLessThan(100_000);
  });
});

describe('fdBand', () => {
  it('classifies healthy / warn / error bands', () => {
    expect(fdBand(100)).toBe(0);
    expect(fdBand(999)).toBe(0);
    expect(fdBand(1_000)).toBe(1);
    expect(fdBand(3_999)).toBe(1);
    expect(fdBand(4_000)).toBe(2);
    expect(fdBand(16_380)).toBe(2); // the incident's actual count
  });
});

describe('checkProcessFdHealth', () => {
  it('does not throw on a healthy process (smoke — real fd table)', async () => {
    await expect(checkProcessFdHealth()).resolves.toBeUndefined();
  });

  // The health tick does not wait for the count (session-health-monitor.ts): a tick while the
  // last count is still out (a slow pool) must not start another readdir on the pool.
  it('counts one at a time: a tick while the last count is still out asks nothing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const real = fsp.readdir.bind(fsp);
    const spy = vi.spyOn(fsp, 'readdir').mockImplementation((async (...a: Parameters<typeof fsp.readdir>) => { await gate; return real(...a); }) as never);
    try {
      const first = checkProcessFdHealth();
      const second = checkProcessFdHealth();
      await new Promise((r) => setImmediate(r));
      expect(spy).toHaveBeenCalledTimes(1);
      release();
      await Promise.all([first, second]);
      // Once it is back, the next tick counts again.
      await checkProcessFdHealth();
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      release();
      spy.mockRestore();
    }
  });
});

describe('processHealthSnapshot', () => {
  it('produces parseable JSON with the fields bundles rely on', async () => {
    const snap = JSON.parse(await processHealthSnapshot());
    expect(snap.pid).toBe(process.pid);
    expect(typeof snap.fdCount).toBe('number');
    expect(typeof snap.rssMb).toBe('number');
    expect(typeof snap.uptimeSec).toBe('number');
  });
});
