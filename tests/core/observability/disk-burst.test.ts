/**
 * A minute that wrote a burst to disk says what it wrote (src/core/observability/disk-burst.ts).
 * 2026-12-11: 3.2 GB in four minutes on the maintainer's Mac, and no line named its writer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { log } from '../../../src/logging/index.js';
import { _resetDiskWritesForTesting, noteDiskWrite } from '../../../src/core/observability/disk-writes.js';
import {
  _setDiskBurstForTesting, burstKind, DISK_BURST_BYTES, DISK_BURST_QUIET_MS, grownFiles, noteDiskMinute, parseLsofWritable,
  type OpenSizes,
} from '../../../src/core/observability/disk-burst.js';

const MB = 1024 * 1024;

beforeEach(() => _resetDiskWritesForTesting());
afterEach(() => { _setDiskBurstForTesting(); vi.restoreAllMocks(); });

describe('the files open for writing', () => {
  it('lsof\'s regular files open for writing, with their sizes; read-only files, sockets and cwd are left out', () => {
    const out = [
      'p123',
      'fcwd', 'a ', 'tDIR', 'n/h',
      'f3', 'ar', 'tREG', 's900000000', 'n/h/.open-walnut/usage.sqlite',
      'f4', 'au', 'tREG', 's5000', 'n/h/.open-walnut/sessions.sqlite-wal',
      'f5', 'aw', 'tREG', 's70000000', 'n/h/.open-walnut/cache/out.bin',
      'f6', 'au', 'tIPv4', 'n*:3456',
      '',
    ].join('\n');
    expect([...parseLsofWritable(out)]).toEqual([
      ['/h/.open-walnut/sessions.sqlite-wal', 5000],
      ['/h/.open-walnut/cache/out.bin', 70_000_000],
    ]);
  });

  it('only the files that grew between the readings are named, most growth first, never a home folder\'s owner', () => {
    const before: OpenSizes = new Map([['/Users/someone/.open-walnut/search.sqlite', 1_400_000_000], ['/Users/someone/.open-walnut/x/a.log', 10 * MB]]);
    const after: OpenSizes = new Map([
      ['/Users/someone/.open-walnut/search.sqlite', 1_400_000_000],
      ['/Users/someone/.open-walnut/x/a.log', 12 * MB],
      ['/Users/someone/nohup.out', 30 * MB],
    ]);
    expect(grownFiles(before, after, 8, '/Users/someone')).toEqual([
      { kind: '~/nohup.out', bytes: 30 * MB },
      { kind: 'x/a.log', bytes: 2 * MB },
    ]);
    expect(burstKind('/Users/someone/nohup.out', '/Users/someone')).toBe('~/nohup.out');
  });
});

describe('noteDiskMinute', () => {
  it('a burst minute is told once per quiet window, naming what grew; a usual minute is not', async () => {
    const warn = vi.spyOn(log.obs, 'warn');
    let asked = 0;
    let size = 0;
    _setDiskBurstForTesting({ growLookMs: 1, openWritable: async () => { asked++; size += 300 * MB; return new Map([['/h/x/big.bin', size]]); } });
    const t0 = 1_800_000_000_000;
    expect(await noteDiskMinute(15 * MB, t0)).toBe(false);
    noteDiskWrite('/h/x/cron-state.json', 2 * MB);
    expect(await noteDiskMinute(DISK_BURST_BYTES, t0 + 60_000)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toEqual({
      writtenMb: 200, namedMb: 2, named: 'x/cron-state.json=2MB/1', grewWhileOpen: 'x/big.bin=+300MB',
    });
    // The next minutes of the same burst: told already.
    expect(await noteDiskMinute(DISK_BURST_BYTES * 4, t0 + 120_000)).toBe(false);
    expect(asked).toBe(2);
    // A later burst is told again.
    expect(await noteDiskMinute(DISK_BURST_BYTES * 2, t0 + 60_000 + DISK_BURST_QUIET_MS)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('a machine where lsof does not answer still tells the burst, and says the files are unknown', async () => {
    const warn = vi.spyOn(log.obs, 'warn');
    _setDiskBurstForTesting({ growLookMs: 1, openWritable: async () => { throw new Error('no lsof'); } });
    expect(await noteDiskMinute(DISK_BURST_BYTES * 3, 1_800_000_000_000)).toBe(true);
    expect(warn.mock.calls[0]![1]).toMatchObject({ grewWhileOpen: 'unknown (lsof did not answer)' });
  });

  it('the health monitor never hands in its first reading, the process\'s whole life', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'src', 'core', 'health-monitor', 'collect.ts'), 'utf8');
    expect(src).toMatch(/!lastDiskReadingWasFirst\(\)\) void noteDiskMinute\(bytes\)/);
  });
});
