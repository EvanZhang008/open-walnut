/**
 * The slow-call sampler: a watcher thread takes one OS stack sample while a timed
 * call holds the loop thread, and the loop logs where its main thread sat.
 *
 * macOS `sample` is not on the test hosts, so a stand-in script writes a real
 * report's shape to the -file path it is given; the watcher thread, the shared
 * "call running now" stamp, the rate limit and the log line are the real ones.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from '../../src/lib/sqlite.js';
import { log } from '../../src/logging/index.js';
import { enterCallLabel, installBlockingCallTiming, leaveCallLabel, _resetBlockingCallsForTesting } from '../../src/core/blocking-calls.js';
import { parseSampleMainThread, slowCallSamplerOnline, slowCallSamplerSkips, startSlowCallSampler, _stopSlowCallSamplerForTesting } from '../../src/core/slow-call-sampler.js';

const FIXTURE = path.join(__dirname, '../fixtures/stall-sample/sample-sqlite-wait.txt');

const dirs: string[] = [];
/** A temp dir of this test, removed after it. */
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slow-call-sampler-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await _stopSlowCallSamplerForTesting();
  _resetBlockingCallsForTesting();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for /usr/bin/sample: copies the fixture to the path after -file, and counts its runs. */
function fakeSampler(dir: string): { bin: string; runs: () => number } {
  const bin = path.join(dir, 'sample');
  const runs = path.join(dir, 'runs');
  fs.writeFileSync(bin, `#!/bin/sh\necho x >> '${runs}'\nwhile [ "$#" -gt 0 ]; do [ "$1" = -file ] && cp '${FIXTURE}' "$2"; shift; done\n`, { mode: 0o755 });
  return { bin, runs: () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n').length : 0) };
}

/** One transaction that keeps the loop thread about `ms` in SQLite (one timed call: the statements are inside it). */
function slowStatement(db: ReturnType<typeof Database>, ms: number): void {
  const step = db.prepare('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 20000) SELECT sum(x) FROM c');
  db.transaction(() => {
    const until = performance.now() + ms;
    while (performance.now() < until) step.get();
  })();
}

/** One read statement that keeps the loop thread about `ms` in SQLite (no transaction: a call that does not write). */
function slowRead(db: ReturnType<typeof Database>, ms: number): void {
  const sql = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT sum(x) FROM c';
  // A probe far under the sampler's threshold, then one call sized from it, run again longer while it
  // came out short (a probe preempted on a loaded machine sizes the call too small).
  const probe = 2_000;
  const t0 = performance.now();
  db.prepare(sql).get(probe);
  let rows = Math.ceil(ms / Math.max(1e-6, (performance.now() - t0) / probe));
  for (let i = 0; i < 4; i++) {
    const t = performance.now();
    db.prepare(sql).get(rows);
    const took = performance.now() - t;
    if (took >= ms) return;
    rows = Math.ceil(rows * (ms / Math.max(1, took)) * 1.2);
  }
}

describe('parseSampleMainThread', () => {
  it('names the main thread leaf frames, heaviest first, with the SQLite frame above each', () => {
    const top = parseSampleMainThread(fs.readFileSync(FIXTURE, 'utf8'));
    expect(top[0]).toEqual({ frame: 'pread (libsystem_kernel.dylib)', n: 790, sqlite: 'sqlite3BtreeInsert' });
    // The waits under a SQLite frame come first, then the loop's own idle wait.
    expect(top.map((t) => t.frame)).toEqual(['pread (libsystem_kernel.dylib)', 'fcntl (libsystem_kernel.dylib)', 'kevent64 (libsystem_kernel.dylib)']);
    // Another thread's frames are not the main thread's.
    expect(top.some((t) => t.frame.startsWith('__psynch_cvwait'))).toBe(false);
  });

  it('returns nothing for a report without a main thread', () => {
    expect(parseSampleMainThread('Call graph:\n    3 Thread_1: worker\n')).toEqual([]);
  });
});

describe('startSlowCallSampler', () => {
  it('does not start off macOS', () => {
    expect(startSlowCallSampler({ platform: 'linux' })).toBe(false);
  });

  it('samples the process while one SQLite call holds the loop, and logs the main thread frames with the call', async () => {
    const dir = tempDir();
    const fake = fakeSampler(dir);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    expect(startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0 })).toBe(true);
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 400);
    await vi.waitFor(() => {
      const line = warn.mock.calls.find((c) => c[0] === 'loop thread sampled in a slow call');
      expect(line).toBeDefined();
      const data = line![1] as { kind: string; heldMsAtSample: number; call?: string; callMs?: number; top: Array<{ frame: string }>; file: string };
      expect(data.kind).toBe('sqlite');
      expect(data.heldMsAtSample).toBeGreaterThanOrEqual(100);
      // The outer call (the transaction), not a statement inside it.
      expect(data.call).toBe('transaction');
      expect(data.callMs).toBeGreaterThanOrEqual(300);
      expect(data.top[0].frame).toBe('pread (libsystem_kernel.dylib)');
      expect(fs.existsSync(data.file)).toBe(true);
    }, { timeout: 10_000 });
    db.close();
  });

  it('names the section label and the store of the call it sampled', async () => {
    const dir = tempDir();
    const fake = fakeSampler(dir);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    expect(startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0 })).toBe(true);
    await slowCallSamplerOnline();
    const db = Database(path.join(dir, 'sampled.sqlite'));
    const outer = enterCallLabel('test.sampled-section');
    try { slowStatement(db, 400); } finally { leaveCallLabel(outer); }
    await vi.waitFor(() => {
      const line = warn.mock.calls.find((c) => c[0] === 'loop thread sampled in a slow call');
      expect(line?.[1]).toMatchObject({ call: 'transaction', label: 'test.sampled-section', store: 'sampled.sqlite' });
      expect(line?.[1]).not.toHaveProperty('otherCopy');
    }, { timeout: 10_000 });
    db.close();
  });

  it('holds its gap and its per-boot cap: a slow call past them is counted, not sampled', async () => {
    const dir = tempDir();
    const fake = fakeSampler(dir);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    const sampled = () => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a slow call').length;
    installBlockingCallTiming();
    // Its own budget off: the transactions below take the shared one, whose gap and cap this is about.
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 60_000, max: 5, writeMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // 800 ms calls: the watcher ticks every 50 ms on a thread a loaded machine can starve for a while.
    slowStatement(db, 800);
    // The line comes once the sample is done (the watcher looks again only then).
    await vi.waitFor(() => expect(sampled()).toBe(1), { timeout: 10_000 });
    slowStatement(db, 800);
    await vi.waitFor(() => expect(slowCallSamplerSkips().gap).toBe(1), { timeout: 10_000 });
    expect(fake.runs()).toBe(1);
    await _stopSlowCallSamplerForTesting();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, max: 0, writeMax: 0 });
    await slowCallSamplerOnline();
    slowStatement(db, 800);
    await vi.waitFor(() => expect(slowCallSamplerSkips().max).toBe(1), { timeout: 10_000 });
    expect(fake.runs()).toBe(1);
    db.close();
  });

  it('takes no sample for calls shorter than its threshold, and one for the first that is longer', async () => {
    const dir = tempDir();
    const fake = fakeSampler(dir);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    const sampledMs = () => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a slow call').map((c) => (c[1] as { callMs?: number }).callMs ?? 0);
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 150, gapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    for (let i = 0; i < 10; i++) slowStatement(db, 30);
    // The positive control: the watcher runs and does sample a call past the threshold.
    slowStatement(db, 800);
    await vi.waitFor(() => expect(sampledMs().some((ms) => ms >= 700)).toBe(true), { timeout: 10_000 });
    // Every sampled call ran past the threshold (on a loaded machine a 30 ms call can be stretched past it, and is then sampled rightly).
    for (const ms of sampledMs()) expect(ms).toBeGreaterThanOrEqual(150);
    expect(fake.runs()).toBe(sampledMs().length);
    expect(slowCallSamplerSkips()).toEqual({ gap: 0, max: 0, writes: 0 });
    db.close();
  });

  // 2026-12-13/14 on the Mac: 13 session row writes held the loop 150 to 445 ms with 1 to 2 ms of CPU,
  // and none of the 30 kept samples was of one: the first slow call of each 10 minutes took the sample.
  it('samples a write on its own budget once other calls used up the shared one, and caps that budget too', async () => {
    const dir = tempDir();
    const fake = fakeSampler(dir);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    const lines = () => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a slow call').map((c) => c[1] as {
      budget: string; call?: string; wait?: { cpuMs: number; majorFaults: number; minorFaults: number };
    });
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 60_000, max: 2, writeGapMs: 60_000, writeMax: 1 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // Reads take the shared budget: the first is sampled, the next is not.
    slowRead(db, 800);
    await vi.waitFor(() => expect(lines()).toHaveLength(1), { timeout: 10_000 });
    expect(lines()[0].budget).toBe('shared');
    slowRead(db, 800);
    // (A read that came out short is run again longer: each try past the threshold is one more skip.)
    await vi.waitFor(() => expect(slowCallSamplerSkips().gap).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
    expect(lines()).toHaveLength(1);
    // A write still is, on its own budget, its wait with the process's fault counts.
    slowStatement(db, 800);
    await vi.waitFor(() => expect(lines()).toHaveLength(2), { timeout: 10_000 });
    expect(lines()[1]).toMatchObject({ budget: 'write', call: 'transaction' });
    expect(typeof lines()[1].wait?.minorFaults).toBe('number');
    expect(typeof lines()[1].wait?.majorFaults).toBe('number');
    // Its budget has a cap of its own: the next write is counted, not sampled.
    slowStatement(db, 800);
    await vi.waitFor(() => expect(slowCallSamplerSkips().writes).toBe(1), { timeout: 10_000 });
    expect(fake.runs()).toBe(2);
    db.close();
  });

  it('lets a write use the shared budget when its own is spent', async () => {
    const dir = tempDir();
    const fake = fakeSampler(dir);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    const budgets = () => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a slow call').map((c) => (c[1] as { budget: string }).budget);
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, max: 5, writeGapMs: 0, writeMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 800);
    await vi.waitFor(() => expect(budgets()).toEqual(['shared']), { timeout: 10_000 });
    expect(fake.runs()).toBe(1);
    db.close();
  });
});
