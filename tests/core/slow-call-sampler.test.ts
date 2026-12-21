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
import {
  LONG_CALL_AFTER_MS, LONG_CALL_GAP_MS, LONG_CALL_MAX, LONG_CALL_SAMPLE_INTERVAL_MS, LONG_CALL_SAMPLE_SECONDS,
  longCallProbeSkips, longSampleVerdict, parseSampleMainThread, sampleMainThreadStacks, sampleReportStart, slowCallSamplerOnline,
  slowCallSamplerSkips, startSlowCallSampler, statementWord, _stopSlowCallSamplerForTesting,
} from '../../src/core/slow-call-sampler.js';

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
    // Its own budget off: the transactions below take the shared one, whose gap and cap this is about (the long-call probe off too).
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 60_000, max: 5, writeMax: 0, longMax: 0 });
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
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, max: 0, writeMax: 0, longMax: 0 });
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
    // The long-call probe off: this counts the 120 ms budgets' samples.
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 150, gapMs: 0, longMax: 0 });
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
    // The long-call probe off: this counts the 120 ms budgets' samples (a read run again longer can pass 1 s).
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 60_000, max: 2, writeGapMs: 60_000, writeMax: 1, longMax: 0 });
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
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, max: 5, writeGapMs: 0, writeMax: 0, longMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 800);
    await vi.waitFor(() => expect(budgets()).toEqual(['shared']), { timeout: 10_000 });
    expect(fake.runs()).toBe(1);
    db.close();
  });
});

// ── The long-call probe ──
//
// 2026-12-18 on the Mac: COMMITs of 1 to 5 s held the loop and none got a stack, because a 180 ms and a
// 163 ms call minutes earlier had spent both budgets, and the 163 ms one was sampled after it ended
// (heldMsAtSample 172 > callMs 163, top frame kevent64: the idle loop).

/** A report in `sample`'s shape that began at `at` (Date.now() ms): the main thread in SQLite, or idle in kevent64. */
function report(at: number, idle: boolean): string {
  const iso = new Date(at).toISOString();
  const main = idle
    ? ['    40 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)', '    + 40 start  (in dyld) + 6992  [0x1]', '    +   40 kevent64  (in libsystem_kernel.dylib) + 8  [0x2]']
    : ['    40 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)', '    + 40 start  (in dyld) + 6992  [0x1]',
      '    +   40 sqlite3_step  (in libsqlite3.dylib) + 120  [0x3]', '    +     40 pread  (in libsystem_kernel.dylib) + 8  [0x4]'];
  return ['Analysis of sampling walnut (pid 1) every 5 milliseconds', `Date/Time:       ${iso.slice(0, 10)} ${iso.slice(11, 23)} +0000`, '', 'Call graph:', ...main, ''].join('\n');
}

type FakeMode = 'instant' | 'until-stopped' | 'late';
interface FakeRun { args: string[]; startedAt: number; stoppedAt?: number }
/**
 * A stand-in for /usr/bin/sample: a shell that takes SIGINT from its first moment (it marks a stop
 * file) and runs a helper on the runtime the tests run on, which begins when it has started, like
 * `sample` after its attach. `instant` writes a report and exits; `until-stopped` writes its report
 * once stopped (else after 30 s); `late` begins 1 s after its start (a slow attach), writes an
 * idle report and exits, stopped or not. The helper takes a few hundred ms to start on a loaded
 * machine, so the calls these sample run well past that after the probe's threshold.
 */
function fakeLongSampler(dir: string, mode: FakeMode): { bin: string; runs: () => FakeRun[] } {
  const bin = path.join(dir, `sample-${mode}`);
  const runsFile = path.join(dir, `runs-${mode}`);
  const helper = `const fs = require('node:fs');
const stop = process.argv[2];
const args = process.argv.slice(3);
const out = args[args.indexOf('-file') + 1];
const report = ${report.toString()};
const run = { args, startedAt: Date.now() };
const write = (at, idle) => { fs.writeFileSync(out, report(at, idle)); fs.appendFileSync(${JSON.stringify(runsFile)}, JSON.stringify(run) + '\\n'); process.exit(0); };
const mode = ${JSON.stringify(mode)};
if (mode === 'instant') write(run.startedAt, false);
if (mode === 'until-stopped') {
  setInterval(() => { if (fs.existsSync(stop)) { run.stoppedAt = Date.now(); write(run.startedAt, false); } }, 5);
  setTimeout(() => write(run.startedAt, false), 30_000);
}
if (mode === 'late') setTimeout(() => { if (fs.existsSync(stop)) run.stoppedAt = Date.now(); write(Date.now(), true); }, 1_000);
`;
  fs.writeFileSync(`${bin}.js`, helper);
  fs.writeFileSync(bin, `#!/bin/sh
stop="$0.stop-$$"
trap ': > "$stop"' INT
'${process.execPath}' "$0.js" "$stop" "$@" &
pid=$!
while kill -0 "$pid" 2>/dev/null; do wait "$pid"; done
`, { mode: 0o755 });
  return { bin, runs: () => (fs.existsSync(runsFile) ? fs.readFileSync(runsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as FakeRun) : []) };
}

type LongLine = {
  kind: string; budget: string; heldMsAtLaunch: number; heldMsAtSampleStart: number; sampleStartFrom: string; callRunning: string;
  callMsInSample: number; sampleMs: number; stopMs?: number; mainStacks?: number; statement?: string; callMs?: number; top?: Array<{ frame: string }>; report: string;
};
const longLines = (warn: ReturnType<typeof vi.spyOn>) => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a long call').map((c) => c[1] as LongLine);
const shortBudgets = (warn: ReturnType<typeof vi.spyOn>) => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a slow call').map((c) => (c[1] as { budget: string }).budget);

describe('longSampleVerdict', () => {
  it('judges the 2026-12-18 sample, begun at 172 ms of a 163 ms call, as begun after the call ended', () => {
    // The watcher saw the call running at the launch (a stale stamp); the ledger's length says it had ended.
    const v = longSampleVerdict({ callStartAt: 0, launchAt: 172, sampleStartAt: null, lastRunningAt: 172, endedAt: 177, exitAt: 1_250 }, 163);
    expect(v).toMatchObject({ heldMsAtSampleStart: 172, sampleStartFrom: 'launch', callRunning: 'ended before sample', callMsInSample: 0 });
  });

  it('judges a call the watcher last saw running before the report began as ended before the sample', () => {
    const v = longSampleVerdict({ callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_400, lastRunningAt: 1_390, endedAt: 1_395, exitAt: 2_400 });
    expect(v).toMatchObject({ heldMsAtSampleStart: 1_400, sampleStartFrom: 'report', callRunning: 'ended before sample', callMsInSample: 0 });
  });

  it('says how long the call ran in a sample it was stopped at, and how long the stop took', () => {
    const v = longSampleVerdict({ callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_060, lastRunningAt: 3_400, endedAt: 3_405, exitAt: 3_420 }, 3_402);
    expect(v).toEqual({ heldMsAtSampleStart: 1_060, sampleStartFrom: 'report', callRunning: 'until stopped', callMsInSample: 2_340, sampleMs: 2_360, stopMs: 15 });
  });

  it('says a call still running when the sampler exited ran throughout it', () => {
    const v = longSampleVerdict({ callStartAt: 0, launchAt: 1_020, sampleStartAt: 1_070, lastRunningAt: 11_080, endedAt: null, exitAt: 11_080 });
    expect(v).toEqual({ heldMsAtSampleStart: 1_070, sampleStartFrom: 'report', callRunning: 'throughout', callMsInSample: 10_010, sampleMs: 10_010 });
  });

  it('reads the sampler start and the main thread stack count from a report', () => {
    const text = 'Process: x\nDate/Time:       2026-12-15 07:02:57.409 -0800\nLaunch Time:     2026-12-15 06:32:00.622 -0800\n\nCall graph:\n    759 Thread_525802365   DispatchQueue_1: com.apple.main-thread  (serial)\n';
    expect(sampleReportStart(text)).toBe(Date.UTC(2026, 11, 15, 15, 2, 57, 409));
    expect(sampleMainThreadStacks(text)).toBe(759);
    expect(sampleReportStart('Call graph:\n')).toBeNull();
    expect(sampleMainThreadStacks(fs.readFileSync(FIXTURE, 'utf8'))).toBe(812);
  });

  it('names a statement by its first word only', () => {
    expect(statementWord('COMMIT')).toBe('COMMIT');
    expect(statementWord("INSERT INTO t (a) VALUES ('secret')")).toBe('INSERT');
    expect(statementWord('transaction')).toBe('transaction');
  });
});

describe('the long-call probe', () => {
  it('starts at 1 s by default, at most once a minute and a few times a boot, for 10 s at most at 5 ms a stack', () => {
    expect(LONG_CALL_AFTER_MS).toBe(1_000);
    expect(LONG_CALL_GAP_MS).toBe(60_000);
    expect(LONG_CALL_MAX).toBeGreaterThan(0);
    expect(LONG_CALL_MAX).toBeLessThanOrEqual(12);
    expect(LONG_CALL_SAMPLE_SECONDS).toBe(10);
    expect(LONG_CALL_SAMPLE_INTERVAL_MS).toBe(5);
  });

  it('samples a call from its threshold until it returns, and says how long it had run and that it ran in the sample', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'until-stopped');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    // The other budgets off: this is the probe alone.
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 1_200);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expect(line).toMatchObject({ kind: 'sqlite', budget: 'long', sampleStartFrom: 'report', callRunning: 'until stopped', statement: 'transaction', mainStacks: 40 });
    expect(line.heldMsAtLaunch).toBeGreaterThanOrEqual(300);
    expect(line.heldMsAtSampleStart).toBeGreaterThanOrEqual(line.heldMsAtLaunch);
    expect(line.heldMsAtSampleStart).toBeLessThan(line.callMs!);
    expect(line.callMsInSample).toBeGreaterThan(0);
    expect(line.stopMs).toBeGreaterThanOrEqual(0);
    expect(line.top![0].frame).toBe('pread (libsystem_kernel.dylib)');
    // The sampler was asked for its longest run at the long interval, and stopped by the call's return, not by its duration.
    const runs = fake.runs();
    expect(runs).toHaveLength(1);
    expect(runs[0].args.slice(1, 3)).toEqual([String(LONG_CALL_SAMPLE_SECONDS), String(LONG_CALL_SAMPLE_INTERVAL_MS)]);
    expect(runs[0].stoppedAt).toBeGreaterThanOrEqual(runs[0].startedAt);
    // Names, ms and counts: no SQL text and no path.
    const text = JSON.stringify(line);
    expect(text).not.toMatch(/RECURSIVE|sum\(x\)/);
    expect(text).not.toContain(dir);
    expect(line.report).toMatch(/^sample-[^/]+\.txt$/);
    db.close();
  });

  it('names a long read by its first word, never its SQL text', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'until-stopped');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowRead(db, 1_200);
    await vi.waitFor(() => expect(longLines(warn).length).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expect(line.statement).toBe('WITH');
    expect(JSON.stringify(line)).not.toMatch(/RECURSIVE|sum\(x\)/);
    db.close();
  });

  it('never logs the frames of a sample that began after its call ended as the call\'s (2026-12-18: kevent64, the idle loop)', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'late');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // Launched at about 300 ms, the stand-in begins 1 s later: after this call returned.
    slowStatement(db, 800);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expect(line.callRunning).toBe('ended before sample');
    expect(line.heldMsAtSampleStart).toBeGreaterThan(line.callMs!);
    expect(line.callMsInSample).toBe(0);
    expect(line).not.toHaveProperty('top');
    expect(JSON.stringify(line)).not.toContain('kevent64');
    db.close();
  });

  it('samples a long call when the 120 ms budgets are spent', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'instant');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, max: 0, writeGapMs: 0, writeMax: 0, longAfterMs: 400, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 900);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    // The 120 ms budgets had nothing left for it.
    await vi.waitFor(() => expect(slowCallSamplerSkips().max).toBe(1), { timeout: 10_000 });
    expect(shortBudgets(warn)).toEqual([]);
    expect(longLines(warn)[0]).toMatchObject({ budget: 'long', statement: 'transaction' });
    expect(longLines(warn)[0].heldMsAtLaunch).toBeGreaterThanOrEqual(400);
    expect(fake.runs()).toHaveLength(1);
    db.close();
  });

  it('leaves the 120 ms budgets whole once it sampled, and holds its own gap', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'instant');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    // One sample each a minute. The 120 ms threshold is put past the first call, so only the probe takes it.
    startSlowCallSampler({
      platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 1_000, gapMs: 60_000, max: 1, writeGapMs: 60_000, writeMax: 1,
      longAfterMs: 200, longGapMs: 60_000, longMax: 5,
    });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 700);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    expect(shortBudgets(warn)).toEqual([]);
    // A write and then a read still get their own samples; the probe, inside its minute, counts them only.
    slowStatement(db, 1_500);
    await vi.waitFor(() => expect(shortBudgets(warn)).toEqual(['write']), { timeout: 10_000 });
    slowRead(db, 1_500);
    await vi.waitFor(() => expect(shortBudgets(warn)).toEqual(['write', 'shared']), { timeout: 10_000 });
    // (A read that came out short is run again longer: each try past the threshold is one more skip.)
    expect(longCallProbeSkips().gap).toBeGreaterThanOrEqual(2);
    expect(longCallProbeSkips().max).toBe(0);
    expect(longLines(warn)).toHaveLength(1);
    expect(fake.runs()).toHaveLength(3);
    db.close();
  });

  it('holds its per-boot cap: a long call past it is counted, not sampled', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'instant');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0, longMax: 2 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // 900 ms calls: the watcher ticks every 50 ms on a thread a loaded machine can starve for a while.
    for (let i = 0; i < 2; i++) {
      slowStatement(db, 900);
      await vi.waitFor(() => expect(longLines(warn)).toHaveLength(i + 1), { timeout: 10_000 });
    }
    slowStatement(db, 900);
    await vi.waitFor(() => expect(longCallProbeSkips()).toEqual({ gap: 0, max: 1 }), { timeout: 10_000 });
    expect(longLines(warn)).toHaveLength(2);
    expect(fake.runs()).toHaveLength(2);
    db.close();
  });

  it('by default leaves a call under 1 s alone and samples one past it from 1 s', async () => {
    const dir = tempDir();
    const fake = fakeLongSampler(dir, 'until-stopped');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 600);
    slowStatement(db, 2_000);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    expect(longLines(warn)[0].heldMsAtLaunch).toBeGreaterThanOrEqual(LONG_CALL_AFTER_MS);
    expect(longLines(warn)[0].callMs).toBeGreaterThanOrEqual(1_900);
    expect(fake.runs()).toHaveLength(1);
    db.close();
  });
});
