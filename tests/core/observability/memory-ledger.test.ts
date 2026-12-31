/**
 * Memory ledger: every cache that grows with stored data registers a budget,
 * the health tick warns when one is over it, and a new module-level cache cannot appear in
 * src/ without being put on the ledger or named here.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  registerMemoryHolder, readMemoryHolders, memoryReport, sampleMemory, stringCharsOf,
  memoryHolderNames, SAMPLE_EVERY_MS, sampledStringChars, nudgeGcUnderPressure, GC_NUDGE_EVERY_MS, GC_NUDGE_RISE_MB, GC_NUDGE_GARBAGE_MB, nudgeGcOnRise, _resetMemoryLedgerForTesting,
  writeHeapSnapshot, SNAPSHOT_EVERY_MS, copyCallerCounter, copyCallerKey,
  watchMemoryBurst, startMemoryBurstProbe, BURST_PROBE_EVERY_MS, BURST_HEAP_WALK_MB, BURST_FOOTPRINT_MB, BURST_FOOTPRINT_EVERY_MS, footprintCategories, _setFootprintRunnerForTesting, registerBurstContext, onMemoryBurst, BURST_RISE_MB, BURST_WINDOW_MS, BURST_EVERY_MS,
} from '../../../src/core/observability/memory-ledger.js';
import { log } from '../../../src/logging/index.js';
import { GC_NUDGE_HIGH_GAP_MS, GC_NUDGE_HIGH_MB } from '../../../src/core/observability/gc-nudge-gate.js';

const ROOT = path.resolve(__dirname, '../../..');

beforeEach(() => { _resetMemoryLedgerForTesting(); });

describe('readMemoryHolders', () => {
  it('counts chars as two bytes, sorts biggest first, flags over budget', () => {
    const offA = registerMemoryHolder({ name: 'test.a', budgetBytes: 100, read: () => ({ entries: 2, chars: 80 }) });
    const offB = registerMemoryHolder({ name: 'test.b', budgetBytes: 1000, read: () => ({ entries: 1, bytes: 10 }) });
    const offC = registerMemoryHolder({ name: 'test.c', budgetBytes: 1, read: () => { throw new Error('mid reset'); } });
    try {
      const rows = readMemoryHolders().filter((r) => r.name.startsWith('test.'));
      expect(rows.map((r) => [r.name, r.bytes, r.overBudget])).toEqual([
        ['test.a', 160, true], ['test.b', 10, false], ['test.c', 0, false],
      ]);
    } finally { offA(); offB(); offC(); }
  });
});

describe('sampleMemory', () => {
  it('logs one sample per interval and warns once an hour for a holder over budget', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const off = registerMemoryHolder({ name: 'test.over', budgetBytes: 1, read: () => ({ entries: 1, bytes: 10 * 1048576 }) });
    try {
      const t0 = 1_000_000_000;
      sampleMemory(t0);
      sampleMemory(t0 + 1000);
      expect(info.mock.calls.filter((c) => c[0] === 'memory sample')).toHaveLength(1);
      expect(warn.mock.calls.filter((c) => c[0] === 'memory holder over budget')).toHaveLength(1);
      sampleMemory(t0 + SAMPLE_EVERY_MS);
      expect(warn.mock.calls.filter((c) => c[0] === 'memory holder over budget')).toHaveLength(1);
      sampleMemory(t0 + 7 * SAMPLE_EVERY_MS);
      expect(warn.mock.calls.filter((c) => c[0] === 'memory holder over budget')).toHaveLength(2);
    } finally { off(); info.mockRestore(); warn.mockRestore(); }
  });
});

describe('copyCallerCounter', () => {
  it('names the readers that copy a store on the sample line, scaled back to calls', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const note = copyCallerCounter('testCopies', 4, 2);
    function copyWholeStore(): void { note(); }
    function boardReader(): void { copyWholeStore(); }
    function slowRoute(): void { boardReader(); }
    try {
      for (let i = 0; i < 16; i++) slowRoute();
      sampleMemory(2_000_000_000);
      const line = info.mock.calls.find((c) => c[0] === 'memory sample')?.[1] as Record<string, string>;
      expect(line.testCopiesBy).toBe('boardReader<slowRoute=16');
    } finally { info.mockRestore(); }
  });

  it('makes room for a new caller when full by dropping the rarest one', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const note = copyCallerCounter('fullCopies', 1, 1);
    function copyWholeStore(): void { note(); }
    const reader = (i: number): (() => void) => {
      const name = `reader${i}`;
      return ({ [name]: () => { copyWholeStore(); } })[name];
    };
    try {
      const frequent = reader(0);
      for (let i = 0; i < 5; i++) frequent();
      for (let i = 1; i < 100; i++) reader(i)();
      const late = reader(100);
      for (let i = 0; i < 3; i++) late();
      sampleMemory(3_000_000_000);
      const line = info.mock.calls.find((c) => c[0] === 'memory sample')?.[1] as Record<string, string>;
      expect(line.fullCopiesBy.split(' ').slice(0, 2)).toEqual(['reader0=5', 'reader100=3']);
    } finally { info.mockRestore(); }
  });

  it('names an unnamed caller by its file and line, in both stack styles', () => {
    // 2026-12-15: the top task store copier read `<anonymous>=1280` (a write section's arrow).
    const bun = ['Error', '    at note (/srv/app/ledger.ts:1:1)', '    at readStore (/srv/app/tasks.ts:2:2)',
      '    at <anonymous> (/srv/app/task-manager.ts:5549:30)', '    at run (native:1:1)', '    at async addNote (/srv/app/task-manager.ts:6127:5)'].join('\n');
    expect(copyCallerKey(bun, 3)).toBe('<anonymous>@task-manager.ts:5549<run<addNote');
    const v8 = ['Error', '    at note (/srv/app/ledger.ts:1:1)', '    at readStore (/srv/app/tasks.ts:2:2)',
      '    at async /srv/app/task-manager.ts:6183:19', '    at weird frame text'].join('\n');
    expect(copyCallerKey(v8, 2)).toBe('<anonymous>@task-manager.ts:6183<?');
  });
});

describe('memoryReport', () => {
  it('answers process numbers and every holder', async () => {
    const off = registerMemoryHolder({ name: 'test.r', budgetBytes: 1048576, read: () => ({ entries: 3, chars: 1048576 }) });
    try {
      const r = await memoryReport();
      expect(r.process.rssMb).toBeGreaterThan(0);
      expect(r.holders.find((h) => h.name === 'test.r')).toMatchObject({ entries: 3, mb: 2, budgetMb: 1, overBudget: true });
    } finally { off(); }
  });
});

describe('memoryReport heap walk', () => {
  it('walks the heap at most once a minute', async () => {
    const t0 = 5_000_000_000;
    const first = await memoryReport({ heap: true }, t0);
    const second = await memoryReport({ heap: true }, t0 + 1000);
    const third = await memoryReport({ heap: true }, t0 + 61_000);
    // Under Node there is no bun:jsc, so neither field appears; under Bun the second is refused.
    if (first.engine) {
      expect(first.heap?.objects).toBeGreaterThan(0);
      expect(second.heap).toBeUndefined();
      expect(second.heapSkipped).toMatch(/one walk a minute/);
      expect(third.heap?.objects).toBeGreaterThan(0);
    }
  });
});

describe('sampledStringChars', () => {
  it('scales a sample of every 8th row back up, and walks small lists whole', () => {
    const rows = Array.from({ length: 800 }, () => ({ t: 'x'.repeat(10) }));
    expect(sampledStringChars(rows)).toBe(800 * 11);
    expect(sampledStringChars([{ a: 'abc' }])).toBe(4);
    expect(sampledStringChars(null)).toBe(0);
  });
});

/** A JS heap with plenty of garbage over the last full collection, for the tests of when to ask. */
const HEAP = 10_000;

describe('nudgeGcUnderPressure', () => {
  // These say when the ledger wants an ask; whether it may (a person waiting, a wake, the gap since the
  // last) is tests/core/observability/gc-nudge-gate.test.ts's.

  it('asks for a full collection over the threshold, at most once per interval, and logs what it freed', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const gc = vi.fn();
    try {
      const t0 = 9_000_000_000;
      nudgeGcUnderPressure(t0, gc, GC_NUDGE_HIGH_MB - 1, HEAP);
      expect(gc).not.toHaveBeenCalled();
      nudgeGcUnderPressure(t0, gc, GC_NUDGE_HIGH_MB + 500, HEAP);
      expect(gc).toHaveBeenCalledTimes(1);
      expect(gc).toHaveBeenCalledWith();
      nudgeGcUnderPressure(t0 + 30_000, gc, GC_NUDGE_HIGH_MB + 100, HEAP);
      expect(gc).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith('memory gc nudge', expect.objectContaining({ beforeMb: GC_NUDGE_HIGH_MB + 500, afterMb: GC_NUDGE_HIGH_MB + 100, freedMb: 400 }));
      nudgeGcUnderPressure(t0 + GC_NUDGE_EVERY_MS, gc, GC_NUDGE_HIGH_MB + 100, HEAP);
      expect(gc).toHaveBeenCalledTimes(2);
    } finally { info.mockRestore(); }
  });

  it('asks again inside the interval while the footprint climbs GC_NUDGE_RISE_MB past the last nudge', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const gc = vi.fn();
    try {
      const t0 = 9_100_000_000;
      nudgeGcUnderPressure(t0, gc, 4700, HEAP);
      expect(gc).toHaveBeenCalledTimes(1);
      nudgeGcUnderPressure(t0 + 30_000, gc, 4700 + GC_NUDGE_RISE_MB - 1, HEAP);
      expect(gc).toHaveBeenCalledTimes(1);
      nudgeGcUnderPressure(t0 + 60_000, gc, 8000, HEAP);
      expect(gc).toHaveBeenCalledTimes(2);
      // Measured from the last nudge's reading, not the first one.
      nudgeGcUnderPressure(t0 + 90_000, gc, 8000 + GC_NUDGE_RISE_MB - 1, HEAP);
      expect(gc).toHaveBeenCalledTimes(2);
      // Falling back leaves the interval in charge.
      nudgeGcUnderPressure(t0 + 120_000, gc, 4700, HEAP);
      expect(gc).toHaveBeenCalledTimes(2);
      nudgeGcUnderPressure(t0 + 60_000 + GC_NUDGE_EVERY_MS, gc, 4700, HEAP);
      expect(gc).toHaveBeenCalledTimes(3);
    } finally { info.mockRestore(); }
  });

  it('the fast probe asks as soon as the footprint is GC_NUDGE_RISE_MB over its lowest reading since the last ask', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const gc = vi.fn();
    try {
      const t0 = 9_200_000_000;
      expect(nudgeGcOnRise(t0, gc, 4700, HEAP)).toBe(false);
      expect(nudgeGcOnRise(t0 + 2_000, gc, 4700 + GC_NUDGE_RISE_MB - 1, HEAP)).toBe(false);
      // 4 s into a climb, long before the 30 s tick (2026-11-23: 5.9 to 7.2 GB in 4 s).
      expect(nudgeGcOnRise(t0 + 4_000, gc, 4700 + GC_NUDGE_RISE_MB, HEAP)).toBe(true);
      expect(gc).toHaveBeenCalledWith();
      // Not again within GC_NUDGE_MIN_GAP_MS, however far it climbs.
      expect(nudgeGcOnRise(t0 + 6_000, gc, 6000, HEAP)).toBe(false);
      // The rise is measured from the lowest reading since the ask: down to 4650 MB, then up half a gigabyte.
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS + 2_000, gc, 4650, HEAP)).toBe(false);
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS + 4_000, gc, 4650 + GC_NUDGE_RISE_MB, HEAP)).toBe(true);
      expect(gc).toHaveBeenCalledTimes(2);
      // Under the floor nothing is asked, whatever the rise.
      _resetMemoryLedgerForTesting();
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS + 8_000, gc, 100, HEAP)).toBe(false);
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS + 10_000, gc, GC_NUDGE_HIGH_MB - 1, HEAP)).toBe(false);
      // What an ask gave back is logged at the next ask's reading, marked as the probe's.
      expect(info).toHaveBeenCalledWith('memory gc nudge', expect.objectContaining({ beforeMb: 4700 + GC_NUDGE_RISE_MB, via: 'rise' }));
    } finally { info.mockRestore(); }
  });

  it('asks only when the heap holds GC_NUDGE_GARBAGE_MB over what the last full collection left', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      _resetMemoryLedgerForTesting();
      // The collection says it left 1 GB reachable.
      const gc = vi.fn(() => 1024 * 1048576);
      const t0 = 9_300_000_000;
      nudgeGcUnderPressure(t0, gc, 4700, GC_NUDGE_GARBAGE_MB - 1);
      expect(gc).not.toHaveBeenCalled();
      nudgeGcUnderPressure(t0, gc, 4700, 2600);
      expect(gc).toHaveBeenCalledTimes(1);
      // An ask in the middle of a burst left 2.5 GB: the engine's own collection brings the heap back
      // to 1 GB, and from there half a gigabyte of garbage is enough again.
      gc.mockReturnValueOnce(2560 * 1048576);
      nudgeGcUnderPressure(t0 + GC_NUDGE_EVERY_MS, gc, 4700, 3200);
      expect(gc).toHaveBeenCalledTimes(2);
      nudgeGcUnderPressure(t0 + 2 * GC_NUDGE_EVERY_MS, gc, 4700, 1024);
      nudgeGcUnderPressure(t0 + 3 * GC_NUDGE_EVERY_MS, gc, 4700, 1024 + GC_NUDGE_GARBAGE_MB);
      expect(gc).toHaveBeenCalledTimes(3);
      // A footprint that climbs while the heap stays near what was left: no garbage to take.
      expect(nudgeGcOnRise(t0 + 3 * GC_NUDGE_EVERY_MS + GC_NUDGE_HIGH_GAP_MS, gc, 4700 + GC_NUDGE_RISE_MB, 1024 + GC_NUDGE_GARBAGE_MB - 1)).toBe(false);
      expect(nudgeGcOnRise(t0 + 3 * GC_NUDGE_EVERY_MS + GC_NUDGE_HIGH_GAP_MS + 2_000, gc, 4700 + GC_NUDGE_RISE_MB, 1024 + GC_NUDGE_GARBAGE_MB)).toBe(true);
      expect(info).toHaveBeenCalledWith('memory gc nudge', expect.objectContaining({ beforeMb: 4700, liveMb: 1024, gcMs: expect.any(Number) }));
    } finally { info.mockRestore(); }
  });

  it('a climb whose heap reading stands still asks on the rise: the reading is the heap after the last collection', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      _resetMemoryLedgerForTesting();
      const gc = vi.fn(() => 1297 * 1048576);
      const t0 = 9_400_000_000;
      // The live server, 2026-12-08 00:27 to 00:29: a tick's ask left 1297 MB reachable, the engine
      // collected once after it (heapUsed 1671), then the footprint climbed 2.3 to 5.9 GB in 12 s
      // with heapUsed at 1671 on every reading, 374 MB over what was left: under GC_NUDGE_GARBAGE_MB.
      nudgeGcUnderPressure(t0, gc, 4700, 2000);
      expect(gc).toHaveBeenCalledTimes(1);
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS, gc, 4764, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS + 2_000, gc, 4764 + GC_NUDGE_RISE_MB - 1, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + GC_NUDGE_HIGH_GAP_MS + 4_000, gc, 4764 + GC_NUDGE_RISE_MB, 1671)).toBe(true);
      expect(gc).toHaveBeenCalledTimes(2);
      // After an ask the reading starts over: the same number read again is no evidence by itself.
      expect(nudgeGcOnRise(t0 + 2 * GC_NUDGE_HIGH_GAP_MS + 10_000, gc, 4700, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + 2 * GC_NUDGE_HIGH_GAP_MS + 12_000, gc, 4700 + GC_NUDGE_RISE_MB - 1, 1671)).toBe(false);
      // A heap reading that moves is the engine collecting: the garbage check alone decides.
      expect(nudgeGcOnRise(t0 + 2 * GC_NUDGE_HIGH_GAP_MS + 40_000, gc, 5000, 1500)).toBe(false);
      expect(nudgeGcOnRise(t0 + 2 * GC_NUDGE_HIGH_GAP_MS + 42_000, gc, 5000 + GC_NUDGE_RISE_MB, 1501)).toBe(false);
      expect(gc).toHaveBeenCalledTimes(2);
    } finally { info.mockRestore(); }
  });

  it('a still-reading ask that gave nothing back holds the next ones for GC_NUDGE_EVERY_MS; one that freed does not', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      const gc = vi.fn(() => 1297 * 1048576);
      // Past the emergency line, where asks may come 30 s apart: under it GC_NUDGE_HIGH_GAP_MS is as long as the hold.
      const t0 = 9_500_000_000;
      const stillAsk = (at: number) => {
        _resetMemoryLedgerForTesting();
        gc.mockClear();
        nudgeGcUnderPressure(at, gc, 6150, 2000);
        expect(nudgeGcOnRise(at + 60_000, gc, 6160, 1671)).toBe(false);
        expect(nudgeGcOnRise(at + 64_000, gc, 6160 + GC_NUDGE_RISE_MB, 1671)).toBe(true);
        expect(gc).toHaveBeenCalledTimes(2);
      };
      // Growth outside the heap: the footprint never falls after the ask, and keeps climbing.
      stillAsk(t0);
      expect(nudgeGcOnRise(t0 + 70_000, gc, 6680, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + 100_000, gc, 6680 + GC_NUDGE_RISE_MB, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + 64_000 + GC_NUDGE_EVERY_MS - 1, gc, 6680 + GC_NUDGE_RISE_MB + 100, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + 64_000 + GC_NUDGE_EVERY_MS, gc, 6680 + GC_NUDGE_RISE_MB + 100, 1671)).toBe(true);
      expect(gc).toHaveBeenCalledTimes(3);
      // Garbage: the footprint fell half a gigabyte after the ask, so the next still climb asks again at once.
      stillAsk(t0 + 1_000_000);
      expect(nudgeGcOnRise(t0 + 1_070_000, gc, 6160, 1671)).toBe(false);
      expect(nudgeGcOnRise(t0 + 1_100_000, gc, 6160 + GC_NUDGE_RISE_MB, 1671)).toBe(true);
      expect(gc).toHaveBeenCalledTimes(3);
    } finally { info.mockRestore(); }
  });

  it.skipIf(typeof (globalThis as { Bun?: unknown }).Bun === 'undefined')('the nudge collects the old generation, where a young-only collection frees nothing', async () => {
    const jsc = await import('bun:jsc' as string) as { fullGC(): number; heapSize(): number };
    const src = fs.readFileSync(path.join(__dirname, '../../../src/core/observability/gc-nudge.ts'), 'utf8');
    // The nudge's collection is bun:jsc's full one, never Bun.gc (young-only when false, and
    // throwing away every compiled function when true).
    const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
    expect(code).toMatch(/fullGC!\(\)/);
    expect(code).not.toMatch(/\.gc\b/);
    jsc.fullGC();
    const before = jsc.heapSize();
    // Garbage old enough to have left the young generation: built across several turns.
    let junk: unknown[] = [];
    for (let r = 0; r < 4; r++) {
      junk = [];
      for (let i = 0; i < 300_000; i++) junk.push({ i, s: `junk ${r} ${i}`, a: [i] });
      await new Promise((res) => setTimeout(res, 20));
    }
    junk = [];
    (globalThis as { Bun: { gc(sync: boolean): void } }).Bun.gc(false);
    const afterYoung = jsc.heapSize();
    const left = jsc.fullGC();
    expect(afterYoung - before, 'a young-only collection left the old garbage').toBeGreaterThan(20 * 1048576);
    expect(jsc.heapSize() - before).toBeLessThan((afterYoung - before) / 2);
    expect(left).toBeGreaterThan(0);
  });

  it('does nothing when turned off', () => {
    const gc = vi.fn();
    process.env.WALNUT_GC_NUDGE = '0';
    try { nudgeGcUnderPressure(1, gc, 99_999); } finally { delete process.env.WALNUT_GC_NUDGE; }
    expect(gc).not.toHaveBeenCalled();
  });
});

describe('watchMemoryBurst', () => {
  it('a climb whose line was logged on the way up logs again as it passes 4 GB, however small the step', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    try {
      const logged: number[] = [];
      let at = 10_000_000;
      for (const mb of [3300, 3500, 3950, 4200, 4390]) if (await watchMemoryBurst(at += 2_000, mb)) logged.push(mb);
      expect(logged).toEqual([3950, 4200]);
    } finally { warn.mockRestore(); }
  });

  it('a climb over 4 GB always logs, one that fell back and climbed again below the last peak too', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    try {
      const t = 10_000_000;
      const climb = async (at: number, low: number, high: number) => { await watchMemoryBurst(t + at, low); return watchMemoryBurst(t + at + 8_000, high); };
      expect(await climb(0, 3000, 5200)).toBe(true);
      expect(await climb(20_000, 4185, 5098), 'within the minute').toBe(false);
      expect(await climb(80_000, 4185, 5098)).toBe(true);
      expect(await climb(160_000, 4800, 5100), 'the same height').toBe(false);
      expect(await climb(240_000, 3000, 4000), 'under 4 GB the hold-off stands').toBe(false);
    } finally { warn.mockRestore(); }
  });

  it('one climb warns once, whatever points it logs; memory that fell and climbed again warns again', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const lines = (of: typeof warn) => of.mock.calls.filter((c) => c[0] === 'memory burst').length;
    try {
      const t = 10_000_000;
      // One climb, 1 to 6 GB in steps: every step is a line, the first alone a warning.
      for (const [i, mb] of [1000, 1600, 2200, 3000, 4200, 6000].entries()) await watchMemoryBurst(t + i * 5_000, mb);
      expect([lines(warn), lines(info)]).toEqual([1, 4]);
      expect(info.mock.calls.filter((c) => c[0] === 'memory burst').every((c) => (c[1] as { sameClimb?: boolean }).sameClimb)).toBe(true);
      // It fell back and climbed again: a second climb, a second warning.
      await watchMemoryBurst(t + 60_000, 2000);
      expect(await watchMemoryBurst(t + 100_000, 5000)).toBe(true);
      expect([lines(warn), lines(info)]).toEqual([2, 4]);
      // The peak came after the line, so the fall is from the peak, not from the line's reading (2026-12-24 17:35Z).
      await watchMemoryBurst(t + 110_000, 5400);
      await watchMemoryBurst(t + 140_000, 4900);
      expect(await watchMemoryBurst(t + 170_000, 5500)).toBe(true);
      expect([lines(warn), lines(info)]).toEqual([3, 4]);
      // Level for longer than the window, then up again: a climb of its own.
      for (let i = 1; i <= 8; i++) await watchMemoryBurst(t + 170_000 + i * 30_000, 5500);
      expect(await watchMemoryBurst(t + 420_000, 6200)).toBe(true);
      expect([lines(warn), lines(info)]).toEqual([4, 4]);
    } finally { warn.mockRestore(); info.mockRestore(); }
  });

  it('logs what was in flight once the footprint rises past BURST_RISE_MB within the window, then holds off', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const off = registerBurstContext('test-context', () => [{ route: 'GET /api/example', ageMs: 1200 }]);
    try {
      const t = 10_000_000;
      expect(await watchMemoryBurst(t, 2000)).toBe(false);
      expect(await watchMemoryBurst(t + 30_000, 2000 + BURST_RISE_MB - 1)).toBe(false);
      expect(await watchMemoryBurst(t + 60_000, 2000 + BURST_RISE_MB * 1.5)).toBe(true);
      const line = warn.mock.calls.find((c) => c[0] === 'memory burst');
      expect(line?.[1]).toMatchObject({ lowMb: 2000, riseMb: BURST_RISE_MB * 1.5, context: { 'test-context': [{ route: 'GET /api/example' }] } });
      // Inside BURST_EVERY_MS a climb of less than BURST_RISE_MB past the last line logs nothing...
      expect(await watchMemoryBurst(t + 90_000, 2000 + BURST_RISE_MB * 2)).toBe(false);
      // ...and a new peak BURST_RISE_MB past it is logged, marked as one (2026-11-23: the line at
      // 3.1 GB held off the climb to 12.8 GB, and the peak named nothing).
      const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
      expect(await watchMemoryBurst(t + 120_000, 2000 + BURST_RISE_MB * 3)).toBe(true);
      expect(info.mock.calls.find((c) => c[0] === 'memory burst')?.[1]).toMatchObject({ newPeak: true, sameClimb: true, lowMb: 2000 });
      info.mockRestore();
      expect(await watchMemoryBurst(t + 150_000, 2000 + BURST_RISE_MB * 3.5)).toBe(false);
      // A rise against a low older than the window does not count.
      expect(await watchMemoryBurst(t + 150_000 + BURST_EVERY_MS + BURST_WINDOW_MS, 2000 + BURST_RISE_MB * 3)).toBe(false);
    } finally { off(); warn.mockRestore(); }
  });

  it('a peak past BURST_FOOTPRINT_MB names the region kinds holding the memory, once an hour', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const pids: number[] = [];
    _setFootprintRunnerForTesting(async (pid) => { pids.push(pid); return [
      '  Dirty      Clean  Reclaimable    Regions    Category',
      '    ---        ---          ---        ---    ---',
      '1500 MB        0 B       591 MB         11    app-specific tag 1',
      ' 689 KB        0 B          0 B          1    page table',
      '2.5 GB      16 KB          0 B         38    JS VM Gigacage',
    ].join('\n'); });
    try {
      const t = 30_000_000;
      await watchMemoryBurst(t, 2000);
      expect(await watchMemoryBurst(t + 30_000, BURST_FOOTPRINT_MB)).toBe(true);
      await vi.waitFor(() => expect(info.mock.calls.some((c) => c[0] === 'memory burst footprint')).toBe(true));
      expect(pids).toEqual([process.pid]);
      expect(info.mock.calls.find((c) => c[0] === 'memory burst footprint')?.[1]).toEqual({
        rssMb: BURST_FOOTPRINT_MB,
        categories: [['JS VM Gigacage', 2560, 0], ['app-specific tag 1', 1500, 591], ['page table', 1, 0]],
      });
      // Inside the hour a higher peak logs its burst line but reads no second footprint.
      expect(await watchMemoryBurst(t + 60_000, BURST_FOOTPRINT_MB + BURST_RISE_MB * 2)).toBe(true);
      expect(pids).toHaveLength(1);
      await watchMemoryBurst(t + 60_000 + BURST_FOOTPRINT_EVERY_MS, 2000);
      expect(await watchMemoryBurst(t + 90_000 + BURST_FOOTPRINT_EVERY_MS, BURST_FOOTPRINT_MB)).toBe(true);
      expect(pids).toHaveLength(2);
    } finally { _setFootprintRunnerForTesting(null); warn.mockRestore(); info.mockRestore(); }
  });

  it('reads a footprint table, skipping its headers', () => {
    expect(footprintCategories('  Dirty      Clean  Reclaimable    Regions    Category\n    0 B    5744 KB          0 B         48    __TEXT\n')).toEqual([['__TEXT', 0, 0]]);
    expect(footprintCategories('no table here')).toEqual([]);
  });

  it.runIf(!!process.versions.bun)('a peak past BURST_HEAP_WALK_MB says what the heap holds by type, once an hour', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      const t = 20_000_000;
      await watchMemoryBurst(t, 2000);
      expect(await watchMemoryBurst(t + 30_000, BURST_HEAP_WALK_MB)).toBe(true);
      const heap = (warn.mock.calls.find((c) => c[0] === 'memory burst')?.[1] as { heap?: { objects: number; topTypes: Array<[string, number]> } }).heap;
      expect(heap?.objects).toBeGreaterThan(0);
      expect(heap?.topTypes.length).toBeGreaterThan(0);
      info.mockClear();
      expect(await watchMemoryBurst(t + 60_000, BURST_HEAP_WALK_MB + BURST_RISE_MB)).toBe(true);
      expect(info.mock.calls.find((c) => c[0] === 'memory burst')?.[1]).not.toHaveProperty('heap');
      // Inside the hour, a peak twice the walked one walks again (2026-11-23: 6.7 GB, then 15.7 GB).
      info.mockClear();
      expect(await watchMemoryBurst(t + 90_000, BURST_HEAP_WALK_MB * 2)).toBe(true);
      expect(info.mock.calls.find((c) => c[0] === 'memory burst')?.[1]).toHaveProperty('heap');
    } finally { warn.mockRestore(); info.mockRestore(); }
  });

  it.runIf(!!process.versions.bun)('the heap walk waits while a person waits on the loop, and the next burst walks', async () => {
    // 2026-12-15 14:23:42Z on the Mac: the burst line's walk held the loop 279 ms at 3.4 GB while the person used Walnut.
    const { noteAppRequest } = await import('../../../src/core/background-turns.js');
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    try {
      const t = Date.now();
      await watchMemoryBurst(t, 2000);
      const end = noteAppRequest();
      expect(await watchMemoryBurst(t + 30_000, BURST_HEAP_WALK_MB)).toBe(true);
      const held = warn.mock.calls.find((c) => c[0] === 'memory burst')?.[1] as Record<string, unknown>;
      expect(held).not.toHaveProperty('heap');
      expect(held.heapSkipped).toBe('person');
      end();
      warn.mockClear();
      // Quiet again: the next burst takes the walk the skipped one did not.
      expect(await watchMemoryBurst(t + 60_000, BURST_HEAP_WALK_MB + BURST_RISE_MB)).toBe(true);
      const walked = info.mock.calls.find((c) => c[0] === 'memory burst')?.[1] as Record<string, unknown>;
      expect(walked).toHaveProperty('heap');
      expect(walked).not.toHaveProperty('heapSkipped');
    } finally { warn.mockRestore(); info.mockRestore(); }
  });

  it.runIf(!!process.versions.bun)('the heap walk waits while Walnut is in front of the person, even between two requests, and runs once they are gone', async () => {
    // 2026-12-19 to 12-22 on the Mac: 6 of 21 walks ran while a page or phone had just sent its 30 s heartbeat.
    const { noteUserActivity, resetUserActivityForTest } = await import('../../../src/core/self-update/idle-gate.js');
    const { __resetBackgroundTurnsForTest } = await import('../../../src/core/background-turns.js');
    const { PERSON_PRESENT_MS } = await import('../../../src/core/observability/gc-nudge-gate.js');
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const lines = (m: string) => [...warn.mock.calls, ...info.mock.calls].filter((c) => c[0] === m).map((c) => c[1] as Record<string, unknown>);
    __resetBackgroundTurnsForTest();
    try {
      const t = Date.now();
      noteUserActivity(t);
      await watchMemoryBurst(t, 2000);
      expect(await watchMemoryBurst(t + 30_000, BURST_HEAP_WALK_MB)).toBe(true);
      expect(lines('memory burst')[0]!.heapSkipped).toBe('person');
      expect(lines('memory burst')[0]).not.toHaveProperty('heap');
      await watchMemoryBurst(t + PERSON_PRESENT_MS - 1, BURST_HEAP_WALK_MB);
      expect(lines('memory burst heap')).toHaveLength(0);
      await watchMemoryBurst(t + PERSON_PRESENT_MS, BURST_HEAP_WALK_MB);
      expect(lines('memory burst heap')).toHaveLength(1);
    } finally { warn.mockRestore(); info.mockRestore(); resetUserActivityForTest(); }
  });

  it.runIf(!!process.versions.bun)('a walk put off for the person is taken at a later check nobody waits on, and dropped after BURST_HEAP_WALK_MAX_DEFER_MS', async () => {
    // 2026-12-16 05:58Z to 08:07Z on the Mac: every burst's walk was skipped for the app's polls while the live heap
    // grew 1.9 to 4.8 GB; walking anyway once the wait ran out held the loop for the person twice, 691 ms in all.
    const { noteAppRequest, __resetBackgroundTurnsForTest } = await import('../../../src/core/background-turns.js');
    const { __resetSleepLedgerForTest } = await import('../../../src/lib/sleep-ledger.js');
    const { BURST_HEAP_WALK_MAX_DEFER_MS } = await import('../../../src/core/observability/memory-ledger.js');
    let wall = Date.UTC(2026, 11, 16, 6, 0, 0);
    let mono = 0;
    // Earlier tests note app requests on the real clock, later than this fake one: forget them.
    __resetBackgroundTurnsForTest();
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono });
    const pass = (ms: number) => { wall += ms; mono += ms; return wall; };
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {});
    const lines = (m: string) => [...warn.mock.calls, ...info.mock.calls].filter((c) => c[0] === m).map((c) => c[1] as Record<string, unknown>);
    try {
      await watchMemoryBurst(pass(0), 2000);
      let end = noteAppRequest();
      expect(await watchMemoryBurst(pass(30_000), BURST_HEAP_WALK_MB)).toBe(true);
      expect(lines('memory burst')[0]!.heapSkipped).toBe('person');
      // A check while the person still waits: no walk.
      await watchMemoryBurst(pass(2_000), BURST_HEAP_WALK_MB);
      expect(lines('memory burst heap')).toHaveLength(0);
      // The request ends and its tail passes: the next check walks, once, beside no person.
      end();
      await watchMemoryBurst(pass(5_000), BURST_HEAP_WALK_MB);
      const walked = lines('memory burst heap');
      expect(walked).toHaveLength(1);
      expect(walked[0]).toHaveProperty('heap');
      await watchMemoryBurst(pass(5_000), BURST_HEAP_WALK_MB);
      expect(lines('memory burst heap')).toHaveLength(1);
      // A person who never stops waiting: the put-off walk is dropped, never forced.
      warn.mockClear(); info.mockClear();
      await watchMemoryBurst(pass(2 * 60 * 60_000), 2000);
      end = noteAppRequest();
      expect(await watchMemoryBurst(pass(30_000), BURST_HEAP_WALK_MB * 2)).toBe(true);
      expect(lines('memory burst')[0]!.heapSkipped).toBe('person');
      for (let t = 0; t < BURST_HEAP_WALK_MAX_DEFER_MS + 60_000; t += 30_000) { noteAppRequest(); await watchMemoryBurst(pass(30_000), BURST_HEAP_WALK_MB * 2); }
      end();
      await watchMemoryBurst(pass(5_000), BURST_HEAP_WALK_MB * 2);
      expect(lines('memory burst heap')).toHaveLength(0);
    } finally {
      warn.mockRestore(); info.mockRestore();
      __resetSleepLedgerForTest(null);
      __resetBackgroundTurnsForTest();
    }
  });

  it('every heap walk in src/ is the on-demand report or waits for the person', () => {
    // A heap walk (bun:jsc heapStats) holds the loop for every object on the heap: a new caller
    // either asks heapWalkWaitsOn first or is listed here with why a person asked for it.
    const sites: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.ts')) {
          const lines = fs.readFileSync(full, 'utf8').split('\n');
          lines.forEach((l, i) => {
            if (!/\.heapStats\(\)/.test(l)) return;
            const before = lines.slice(Math.max(0, i - 12), i).join('\n');
            const rel = path.relative(ROOT, full).split(path.sep).join('/');
            sites.push(`${rel}:${/opts\.heap/.test(before) ? 'asked' : /heapWalkWaitsOn|heapSkipped/.test(before) ? 'gated' : 'ungated'}`);
          });
        }
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(sites.sort()).toEqual([
      // GET /api/system/memory?heap=1: a person asked for the walk (one a minute).
      'src/core/observability/memory-ledger.ts:asked',
      'src/core/observability/memory-ledger.ts:gated',
    ]);
  });

  it('a context reader that throws is named, not fatal', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    const off = registerBurstContext('broken', () => { throw new Error('mid-reset'); });
    try {
      await watchMemoryBurst(0, 1000);
      expect(await watchMemoryBurst(1, 1000 + BURST_RISE_MB)).toBe(true);
      expect(warn.mock.calls.find((c) => c[0] === 'memory burst')?.[1]).toMatchObject({ context: { broken: 'unreadable: mid-reset' } });
    } finally { off(); warn.mockRestore(); }
  });
});

describe('onMemoryBurst', () => {
  it('hears each logged burst with its footprint and rise', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
    const heard: Array<{ rssMb: number; riseMb: number }> = []
    const off = onMemoryBurst((b) => { heard.push(b) })
    try {
      const t0 = 3_000_000_000
      await watchMemoryBurst(t0, 1000)
      await watchMemoryBurst(t0 + 2000, 1000 + BURST_RISE_MB + 500)
      expect(heard).toEqual([{ rssMb: 1000 + BURST_RISE_MB + 500, riseMb: BURST_RISE_MB + 500 }])
    } finally { off(); warn.mockRestore() }
  })
})

describe('startMemoryBurstProbe', () => {
  // 2026-11-23 17:09: the footprint went 0.9 to 5.8 GB and back within 30 s; the 30 s health
  // tick logged 3.2 GB after the peak. The probe must log the climb while it happens.
  it('logs a jump within one probe interval of it, between health ticks', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {});
    let rss = 900;
    const stop = startMemoryBurstProbe(BURST_PROBE_EVERY_MS, () => rss);
    try {
      await vi.advanceTimersByTimeAsync(BURST_PROBE_EVERY_MS * 3);
      expect(warn.mock.calls.some((c) => c[0] === 'memory burst')).toBe(false);
      rss = 900 + BURST_RISE_MB + 100;
      await vi.advanceTimersByTimeAsync(BURST_PROBE_EVERY_MS);
      const line = warn.mock.calls.find((c) => c[0] === 'memory burst');
      expect(line?.[1]).toMatchObject({ lowMb: 900, riseMb: BURST_RISE_MB + 100 });
    } finally { stop(); warn.mockRestore(); vi.useRealTimers(); }
  });

  it('stops when asked and stays off with WALNUT_MEMORY_PROBE=0', async () => {
    vi.useFakeTimers();
    const read = vi.fn(() => 900);
    try {
      const stop = startMemoryBurstProbe(BURST_PROBE_EVERY_MS, read);
      await vi.advanceTimersByTimeAsync(BURST_PROBE_EVERY_MS * 2);
      const n = read.mock.calls.length;
      expect(n).toBeGreaterThan(0);
      stop();
      await vi.advanceTimersByTimeAsync(BURST_PROBE_EVERY_MS * 5);
      expect(read.mock.calls.length).toBe(n);
      vi.stubEnv('WALNUT_MEMORY_PROBE', '0');
      startMemoryBurstProbe(BURST_PROBE_EVERY_MS, read)();
      await vi.advanceTimersByTimeAsync(BURST_PROBE_EVERY_MS * 5);
      expect(read.mock.calls.length).toBe(n);
    } finally { vi.unstubAllEnvs(); vi.useRealTimers(); }
  });
});

describe('writeHeapSnapshot', () => {
  it('writes the snapshot into the folder, then refuses another inside SNAPSHOT_EVERY_MS', async () => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'heap-snap-'));
    const snap = vi.fn(() => '{"snapshot":{}}');
    const first = await writeHeapSnapshot(dir, 1_000_000, snap);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(path.dirname(first.path)).toBe(dir);
      expect(fs.readFileSync(first.path, 'utf8')).toBe('{"snapshot":{}}');
    }
    const again = await writeHeapSnapshot(dir, 1_000_000 + SNAPSHOT_EVERY_MS - 1, snap);
    expect(again.ok).toBe(false);
    expect(snap).toHaveBeenCalledTimes(1);
    const later = await writeHeapSnapshot(dir, 1_000_000 + SNAPSHOT_EVERY_MS, snap);
    expect(later.ok).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('says so when the runtime has no snapshot', async () => {
    const r = await writeHeapSnapshot('/nonexistent', 0, null);
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('cannot') });
  });
});

describe('stringCharsOf', () => {
  it('sums strings and keys through arrays and objects, bounded by depth', () => {
    expect(stringCharsOf([{ a: 'xyz', b: [{ c: 'q' }] }])).toBe(1 + 3 + 1 + 1 + 1);
    expect(stringCharsOf({ a: { b: { c: { d: { e: 'deep' } } } } }, 2)).toBe(2);
    expect(stringCharsOf(null)).toBe(0);
  });
});

describe('the caches that grow with the user\'s data are on the ledger', () => {
  it('registers each of them when its module loads', async () => {
    await Promise.all([
      import('../../../src/core/session-history.js'),
      import('../../../src/core/session-changes.js'),
      import('../../../src/providers/acp-session-history.js'),
      import('../../../src/core/org/threads-sync.js'),
      import('../../../src/core/session-tracker.js'),
      import('../../../src/core/task-manager.js'),
      import('../../../src/core/org/threads-held.js'),
      import('../../../src/core/history-tail-window.js'),
      import('../../../src/core/sessions/instruction-text-cache.js'),
      import('../../../src/core/private-tasks/sync-exit-mask.js'),
      import('../../../src/core/org/thread-answer-row-cache.js'),
      import('../../../src/core/org/node-view.js'),
      import('../../../src/providers/claude-code-session-census.js'),
      import('../../../src/core/sessions/fork-prefix.js'),
    ]);
    expect(memoryHolderNames()).toEqual(expect.arrayContaining([
      'history-tail-window', 'instruction-diff.texts',
      'session-history.parsed', 'session-changes.diffs', 'acp-history.folds', 'threads.texts',
      'session-tracker.store', 'task-manager.store', 'threads-held.below', 'sync-exit-mask.exitCache',
      'thread-answer.rows', 'node-view.kept', 'claude-code-session.instances', 'fork-prefix.source-parts',
    ]));
    // Raising a cache's cap past this total is a decision, made here, not a side effect.
    // 1100 since 2026-11-30: the tail windows (192 MB, held all along) joined the ledger, and the
    // parsed windows (96 MB) load with session-history.ts, which now sheds them.
    // 1130 the same day: the instruction diff's parsed prompts and their hashes (48 MB) joined it. They
    // were held off it all along (up to 200 parses and 128 prompts); their caps now fit the working set.
    // 1150 on 2026-12-06: the prompt texts record decodes hand out again (session-db.ts, 16 MB) and the
    // wire meter's buckets (wire-text.ts, 1 MB) joined it. The prompt cache replaced reading the same
    // texts as new strings, 354 MB in ten minutes on the Mac server.
    // 1158 on 2026-12-08: the sync exit's masked copies (sync-exit-mask.ts, 8 MB) joined it. Keyed by a
    // hash, they replaced running the credential rule over every task each sync poll (1.8 s of loop).
    // 1182 the same day: the whole records of the one-row session lookups (session-whole-records.ts,
    // 24 MB) joined it. They replaced reading the same rows whole again, 716 MB in 31 minutes on the Mac.
    // 1205 on 2026-12-12: the answer reader's kept chat rows (thread-answer-row-cache.ts, 23 MB) joined it.
    // They replaced paging the same leads' chats back again at each turn end, 56 pages and 293 MB in one pass.
    // 1567 on 2026-12-16: memory held all along and never counted joined it, no cap raised: the kept Threads
    // views and the task lists they pin (node-view.kept, 192 MB), the session objects' own fields
    // (claude-code-session.instances, 96 MB), and the threads' views now counted by their cells too
    // (threads.texts, 64 to 128 MB), and about 10 MB of a holder node-view.ts's imports load. The live heap grew 1 to 2 GB an hour while the holders stayed flat.
    // 1911 the same day: the holders that register only once their module runs count here too, by their
    // budgets: the kept op calls (op-calls.calls, 128 MB, at the first call) and the in-process process
    // manager's four (216 MB, when it starts in this process).
    // 1927 on 2026-12-24: the parts of a fork's sources read at the fork point (fork-prefix.ts, 16 MB:
    // at most 8 parts of 1M characters) joined it. They replaced asking the source's host for the same
    // part at every turn's end of a fork whose source is too long to read whole.
    // 2055 on 2026-12-31: the kept JSON files (json-kept.ts, 128 MB) joined it: held all along by a running
    // server, no cap raised, they load here since config-manager.ts takes its deepFreeze from that file.
    const { OP_CALLS_BUDGET_BYTES } = await import('../../../src/ops/op-calls.js');
    const { BUDGETS: DAEMON_BUDGETS } = await import('../../../src/providers/in-process-daemon-memory.js');
    const late = new Map<string, number>([['op-calls.calls', OP_CALLS_BUDGET_BYTES], ...Object.entries(DAEMON_BUDGETS)]);
    const held = readMemoryHolders().filter((r) => !r.name.startsWith('test.'));
    const total = held.filter((r) => !late.has(r.name)).reduce((n, r) => n + r.budgetBytes, 0)
      + [...late.values()].reduce((n, b) => n + b, 0);
    expect(total / 1048576).toBeLessThanOrEqual(2055);
  });
});

/**
 * Module-level caches found before the ledger existed, not on it yet (small or keyed by a
 * bounded set). A NEW one fails below: put it on the ledger (registerMemoryHolder with a
 * budget) or, if it truly cannot grow with the user's data, add it here with that reason.
 */
const NOT_ON_LEDGER: readonly string[] = [
  'src/core/agents/engine-probe.ts',
  'src/core/agents/host-engines.ts',
  'src/core/ai/ai-conversations.ts',
  'src/core/attachment-replica.ts',
  'src/core/changes/stage-detail.ts',
  'src/core/components/index.ts',
  'src/core/diff-summary.ts',
  'src/core/drawings/list.ts',
  'src/core/host-replica-extras.ts',
  'src/core/host-replica.ts',
  'src/core/hosts/fleet.ts',
  'src/core/hosts/host-loads.ts',
  'src/core/leader/switch/home-paths.ts', // compiled globs of the path-rule table: one per glob in the static rules
  'src/core/link-tags.ts',
  'src/core/memory-safety.ts',
  'src/core/mention-sources/run.ts',
  'src/core/org/reflection/guidance-file.ts', // the guidance.md text of at most 64 leads (GUIDANCE_TEXTS_KEPT), each at most 64 KB (GUIDANCE_TEXT_KEPT_MAX_BYTES; a larger file is never kept)
  'src/core/org/reply-thread-index.ts',
  'src/core/peers/capability-router.ts',
  'src/core/plugins/plugin-web-module.ts',
  'src/core/private-tasks/private-words.ts',
  'src/core/replication/kinds/boards.ts',
  'src/core/replication/kinds/conversation-bodies.ts',
  'src/core/replication/kinds/inbox.ts',
  'src/core/router/github-run-owner.ts', // GitHub runs the router read, at most 500, each kept a day
  'src/core/session-git-status.ts',
  'src/core/sessions/acp-caller-sid.ts',
  'src/core/sessions/delivery-ledger.ts', // a session's task for a ledger step, at most 2,000 sessions, each kept 10 minutes
  'src/core/sessions/instruction-diff.ts',
  'src/core/sessions/op-call-log.ts',
  'src/core/sessions/session-extras.ts',
  'src/core/sessions/session-find.ts',
  'src/core/sessions/session-record-recovery.ts',
  'src/core/ssh-config-scanner.ts',
  'src/core/task-search-agent.ts',
  'src/integrations/microsoft-todo.ts',
  'src/lib/hybrid-search/stored-typos.ts', // each index's spelling verdicts for an hour, at most 20,000 words
  'src/lib/linear-regex/unicode-property.ts',
  // One compiled statement per connection and fixed SQL text (no text is built from data), dropped with its connection.
  'src/lib/sqlite-prepared.ts',
  'src/model/providers/registry.ts',
  'src/providers/codex-endpoint-models.ts',
  'src/providers/daemon-connection.ts',
  'src/providers/desktop-app.ts',
  'src/providers/engine-model-probe.ts',
  'src/providers/session-cost-core.ts',
  'src/web/routes/chat-history.ts',
  'src/web/routes/org-avatars-v1.ts',
  'src/web/terminal/dtach-provision.ts',
  'src/web/ws/bridge-read-history.ts',
];

describe('ratchet: a new module-level cache goes on the ledger', () => {
  it('finds no unregistered cache outside the known list, and the list has no stale entry', () => {
    const decl = /^(const|let) [A-Za-z0-9_]*[Cc]ache[A-Za-z0-9_]*( *: *[^=]+)? *= *new (Map|Set|WeakMap)/m;
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (!/\.tsx?$/.test(e.name) || /\.test\./.test(e.name)) continue;
        const rel = path.relative(ROOT, p).split(path.sep).join('/');
        // The daemon runs in another process; its caches are the daemon's own.
        if (rel === 'src/providers/daemon-standalone.ts') continue;
        const text = fs.readFileSync(p, 'utf8');
        if (decl.test(text) && !text.includes('registerMemoryHolder(')) found.push(rel);
      }
    };
    walk(path.join(ROOT, 'src'));
    const known = new Set(NOT_ON_LEDGER);
    expect(found.filter((f) => !known.has(f)), 'new cache modules not on the memory ledger').toEqual([]);
    expect(NOT_ON_LEDGER.filter((f) => !found.includes(f)), 'stale entries: remove them from NOT_ON_LEDGER').toEqual([]);
  });
});
