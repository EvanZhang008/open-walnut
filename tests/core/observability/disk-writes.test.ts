/**
 * What the server writes to disk, and to which files (src/core/observability/disk-writes.ts).
 * 2026-12-09: 89 GiB in a day on the maintainer's Mac, and nothing in the server said so.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetDiskWritesForTesting, _setDiskWrittenReaderForTesting, appendDiskCost, diskTopNote, diskWriteKind, diskWritesSince,
  lastDiskReadingWasFirst, noteDiskAppend, noteDiskWrite, noteDiskWriteSkipped, processDiskBytesWritten, processDiskBytesWrittenSinceLast,
  VM_PAGE_BYTES,
} from '../../../src/core/observability/disk-writes.js';

beforeEach(() => _resetDiskWritesForTesting());
afterEach(() => _setDiskWrittenReaderForTesting(undefined));

describe('processDiskBytesWritten', () => {
  it.runIf(process.platform === 'linux' || (process.platform === 'darwin' && !!(globalThis as { Bun?: unknown }).Bun))(
    'reads the kernel\'s count for this process, and it never falls', async () => {
      const a = await processDiskBytesWritten();
      // A container may hide /proc/self/io: then there is no reading, never a wrong one.
      if (a === null) return;
      expect(a).toBeGreaterThanOrEqual(0);
      const b = await processDiskBytesWritten();
      expect(b!).toBeGreaterThanOrEqual(a);
    });

  it('is null where it cannot be read, or reads nonsense', async () => {
    _setDiskWrittenReaderForTesting(null);
    expect(await processDiskBytesWritten()).toBeNull();
    _setDiskWrittenReaderForTesting(() => { throw new Error('gone'); });
    expect(await processDiskBytesWritten()).toBeNull();
    _setDiskWrittenReaderForTesting(() => -1);
    expect(await processDiskBytesWritten()).toBeNull();
    _setDiskWrittenReaderForTesting(async () => 4096);
    expect(await processDiskBytesWritten()).toBe(4096);
  });
});

describe('processDiskBytesWrittenSinceLast', () => {
  it('has one baseline for the process: a second reader goes on from the first one\'s reading', async () => {
    // A health monitor started again in the same process must not count the process's whole life again.
    let total = 500;
    _setDiskWrittenReaderForTesting(() => total);
    expect(await processDiskBytesWrittenSinceLast()).toBe(500);
    total += 30;
    expect(await processDiskBytesWrittenSinceLast()).toBe(30);
    expect(await processDiskBytesWrittenSinceLast()).toBe(0);
    _setDiskWrittenReaderForTesting(null);
    expect(await processDiskBytesWrittenSinceLast()).toBeNull();
  });
});

describe('which files', () => {
  it('a kind of file is its last two segments with ids taken out', () => {
    expect(diskWriteKind('/home/u/.open-walnut/cache/projections/tasks.json')).toBe('projections/tasks.json');
    expect(diskWriteKind('/home/u/.open-walnut/cache/history/views/37d2d0b2-494d-4e66-b771-136a20a38378.json')).toBe('views/<id>.json');
    expect(diskWriteKind('/home/u/.open-walnut/org/threads/mszd2bes-d426.json')).toBe('threads/<id>.json');
    expect(diskWriteKind('/home/u/.open-walnut/tmp/offline-host/slice-a26217e859f01fe9.json')).toBe('offline-host/slice-<id>.json');
    expect(diskWriteKind('/home/u/.open-walnut/local/health-monitor/minutes-2026-12-09.jsonl')).toBe('health-monitor/minutes-<date>.jsonl');
    expect(diskWriteKind('/home/u/.open-walnut/sessions.sqlite')).toBe('.open-walnut/sessions.sqlite');
    // The process manager's files in this process: its registry, and its log named by pid and instance.
    expect(diskWriteKind('/home/u/.cache/open-walnut/sessions.json')).toBe('open-walnut/sessions.json');
    expect(diskWriteKind('/home/u/.cache/open-walnut/daemon-d-36203-926671b7.log')).toBe('open-walnut/daemon-d-<id>.log');
  });

  it('an append that opens and closes the file is noted at the memory page its close writes', () => {
    // 2026-12-19, the Mac: 300 appends of 200 bytes to a 5 MB file cost 16.2 KB each by the kernel's count.
    expect(appendDiskCost(0)).toBe(0);
    expect(appendDiskCost(200)).toBe(VM_PAGE_BYTES);
    expect(appendDiskCost(VM_PAGE_BYTES + 1)).toBe(2 * VM_PAGE_BYTES);
    noteDiskAppend('/h/.cache/open-walnut/daemon-d-1234-0badcafe.log', 200);
    noteDiskAppend('/h/.cache/open-walnut/daemon-d-1234-0badcafe.log', 300);
    expect(diskWritesSince()).toEqual([{ kind: 'open-walnut/daemon-d-<id>.log', bytes: 2 * VM_PAGE_BYTES, writes: 2 }]);
  });

  it('sums bytes and writes per kind, most bytes first', () => {
    noteDiskWrite('/h/cache/history/views/37d2d0b2-494d-4e66-b771-136a20a38378.json', 1000);
    noteDiskWrite('/h/cache/history/views/4e26aa5a-88f5-477e-900d-10ee96638599.json', 2000);
    noteDiskWrite('/h/x/cron-state.json', 500);
    noteDiskWrite('/h/x/cron-state.json', 0);
    expect(diskWritesSince()).toEqual([
      { kind: 'views/<id>.json', bytes: 3000, writes: 2 },
      { kind: 'x/cron-state.json', bytes: 500, writes: 1 },
    ]);
  });

  it('the sample line\'s note covers what was written since the note before it', () => {
    const MB = 1024 * 1024;
    noteDiskWrite('/h/cache/projections/tasks.json', 3 * MB);
    noteDiskWrite('/h/cache/projections/tasks.json', 3 * MB);
    noteDiskWriteSkipped(2 * MB);
    expect(diskTopNote()).toBe('all=6MB same=2MB/1 projections/tasks.json=6MB/2');
    noteDiskWrite('/h/a/b/sessions.sqlite', 1.5 * MB);
    expect(diskTopNote()).toBe('all=1.5MB same=0MB/0 b/sessions.sqlite=1.5MB/1');
    expect(diskTopNote()).toBe('all=0MB same=0MB/0');
  });

  it('the note says what the kernel counted beside what was named, so writes nothing names show', async () => {
    // 2026-12-11: diskTop named 7.5 GB of the 21 GB the kernel counted in 13 hours, and no line said so.
    const MB = 1024 * 1024;
    let total = 0;
    _setDiskWrittenReaderForTesting(() => total);
    noteDiskWrite('/h/x/cron-state.json', 2 * MB);
    // Before the health monitor's readings there is no kernel count to give.
    expect(diskTopNote()).toBe('all=2MB same=0MB/0 x/cron-state.json=2MB/1');
    // The first reading is the process's whole life (its start): a baseline, never ten minutes' worth.
    total = 900 * MB;
    await processDiskBytesWrittenSinceLast();
    expect(lastDiskReadingWasFirst()).toBe(true);
    expect(diskTopNote()).toBe('all=0MB same=0MB/0');
    total = 910 * MB;
    await processDiskBytesWrittenSinceLast();
    expect(lastDiskReadingWasFirst()).toBe(false);
    noteDiskWrite('/h/x/cron-state.json', 3 * MB);
    expect(diskTopNote()).toBe('kernel=10MB all=3MB same=0MB/0 x/cron-state.json=3MB/1');
    total = 914 * MB;
    await processDiskBytesWrittenSinceLast();
    expect(diskTopNote()).toBe('kernel=4MB all=0MB same=0MB/0');
  });

  it('the kinds kept are bounded: the rest count as one', () => {
    for (let i = 0; i < 1_200; i++) noteDiskWrite(`/h/dir${i}/name${i}.txt`, 10);
    const rows = diskWritesSince();
    expect(rows.length).toBe(1_001);
    expect(rows.find((r) => r.kind === '(other)')).toEqual({ kind: '(other)', bytes: 2_000, writes: 200 });
  });
});
