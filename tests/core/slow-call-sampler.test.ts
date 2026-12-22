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
  endedBeforeSamplerStart, LONG_CALL_AFTER_MS, LONG_CALL_GAP_MS, LONG_CALL_MAX, LONG_CALL_POLL_MS, LONG_CALL_SAMPLE_INTERVAL_MS,
  LONG_CALL_SAMPLE_SECONDS, LONG_CALL_STACKS_AFTER_STOP, longCallProbeSkips, longSampleVerdict, parseSampleMainThread,
  sampleMainThreadStacks, sampleReportStart, slowCallSamplerOnline, slowCallSamplerSkips, startSlowCallSampler, statementWord,
  topOutsideSqlite, _stopSlowCallSamplerForTesting,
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

/** A report in `sample`'s shape stamped at `at` (Date.now() ms) with `stacks` of the main thread (none: no main thread line). */
function report(at: number, stacks: number, idle: boolean): string {
  const iso = new Date(at).toISOString();
  const main = stacks === 0 ? [] : idle
    ? [`    ${stacks} Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)`, `    + ${stacks} start  (in dyld) + 6992  [0x1]`,
      `    +   ${stacks} kevent64  (in libsystem_kernel.dylib) + 8  [0x2]`]
    : [`    ${stacks} Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)`, `    + ${stacks} start  (in dyld) + 6992  [0x1]`,
      `    +   ${stacks} sqlite3_step  (in libsqlite3.dylib) + 120  [0x3]`, `    +     ${stacks} pread  (in libsystem_kernel.dylib) + 8  [0x4]`];
  return ['Analysis of sampling walnut (pid 1) every 5 milliseconds', `Date/Time:       ${iso.slice(0, 10)} ${iso.slice(11, 23)} +0000`, '', 'Call graph:', ...main, ''].join('\n');
}

/** How a stand-in behaves (each field off by default). */
interface FakeConfig {
  /** A long run's report at once with 40 stacks, without waiting to be stopped. */
  instant?: boolean;
  /** Before it stamps Date/Time (a slow start); SIGINT is not looked at before then. */
  startDelayMs?: number;
  /** From Date/Time to its first stack (the attach). */
  attachMs?: number;
  /** After its run, before it writes (symbolication); SIGINT then changes nothing. */
  symbMs?: number;
  /** The report holds this many stacks whatever the time. */
  stacks?: number;
  /** Idle frames (kevent64) instead of SQLite ones. */
  idle?: boolean;
  /** SIGINT is never looked at. */
  ignoreStop?: boolean;
  /** Its first run fails: exits with this code and writes no report. */
  failFirst?: number;
  /** A 120 ms sample's run (no interval argument): written after this long, Date/Time stamped after shortStartDelayMs. */
  shortMs?: number;
  shortStartDelayMs?: number;
}
interface FakeRun { kind: 'long' | 'short'; args: string[]; startedAt?: number; stoppedAt?: number; stacks?: number; how: string }

/**
 * A stand-in for /usr/bin/sample that does what the Mac's does (read 2026-12-21/22): it stamps Date/Time when it
 * has started, takes its first stack after an attach, and on SIGINT stops with what it has (no stack at all
 * while it attaches), exit 0; SIGINT while it symbolicates changes nothing. It is a shell that takes SIGINT from
 * its first moment (it marks a stop file) in front of a helper on the runtime the tests run on. Each step is
 * written to an events file ('launched long', 'began long', 'first-stack long', 'run-over long'), so a test's call
 * runs until the step it needs has happened instead of for a fixed time.
 */
function fakeSampler2(dir: string, name: string, cfg: FakeConfig): { bin: string; runs: () => FakeRun[]; events: () => string[] } {
  const bin = path.join(dir, `sample-${name}`);
  const runsFile = `${bin}.runs`;
  const eventsFile = `${bin}.events`;
  const helper = `const fs = require('node:fs');
const cfg = ${JSON.stringify(cfg)};
const stop = process.argv[2];
const args = process.argv.slice(3);
const out = args[args.indexOf('-file') + 1];
const kind = /^\\d+$/.test(args[2] ?? '') ? 'long' : 'short';
const report = ${report.toString()};
const ev = (e) => fs.appendFileSync(${JSON.stringify(eventsFile)}, e + ' ' + kind + '\\n');
const before = fs.existsSync(${JSON.stringify(runsFile)}) ? fs.readFileSync(${JSON.stringify(runsFile)}, 'utf8').trim().split('\\n').filter(Boolean).length : 0;
const run = { kind, args };
const done = (how, code) => { run.how = how; fs.appendFileSync(${JSON.stringify(runsFile)}, JSON.stringify(run) + '\\n'); process.exit(code); };
const stopped = () => !cfg.ignoreStop && fs.existsSync(stop);
const write = (n, idle) => { run.stacks = n; fs.writeFileSync(out, report(run.startedAt, n, idle)); };
if (cfg.failFirst !== undefined && before === 0) done('failed', cfg.failFirst);
else if (kind === 'short') {
  setTimeout(() => { run.startedAt = Date.now(); ev('began'); }, cfg.shortStartDelayMs ?? 0);
  setTimeout(() => { write(40, !!cfg.idle); done('short', 0); }, Math.max(cfg.shortMs ?? 0, cfg.shortStartDelayMs ?? 0) + 1);
} else {
  setTimeout(() => {
    run.startedAt = Date.now();
    ev('began');
    if (cfg.instant) { write(40, !!cfg.idle); done('instant', 0); }
    const interval = Number(args[2]);
    const first = run.startedAt + (cfg.attachMs ?? 0);
    const runEnd = first + Number(args[1]) * 1000;
    let firstSeen = false;
    const tick = setInterval(() => {
      const at = Date.now();
      if (!firstSeen && at >= first) { firstSeen = true; ev('first-stack'); }
      if (stopped()) {
        clearInterval(tick);
        run.stoppedAt = at;
        write(at < first ? 0 : cfg.stacks ?? Math.floor((at - first) / interval) + 1, !!cfg.idle);
        done(at < first ? 'stopped in attach' : 'stopped', 0);
      }
      if (at >= runEnd) {
        clearInterval(tick);
        ev('run-over');
        setTimeout(() => {
          if (fs.existsSync(stop)) run.stoppedAt = Date.now();
          write(cfg.stacks ?? Math.floor((runEnd - first) / interval) + 1, !!cfg.idle);
          done('ran out', 0);
        }, cfg.symbMs ?? 0);
      }
    }, 2);
  }, cfg.startDelayMs ?? 0);
}
`;
  fs.writeFileSync(`${bin}.js`, helper);
  fs.writeFileSync(bin, `#!/bin/sh
stop="$0.stop-$$"
trap ': > "$stop"' INT
k=long; case "$3" in -mayDie) k=short ;; esac
echo "launched $k" >> "$0.events"
'${process.execPath}' "$0.js" "$stop" "$@" &
pid=$!
wait "$pid"; rc=$?
while kill -0 "$pid" 2>/dev/null; do wait "$pid"; rc=$?; done
exit $rc
`, { mode: 0o755 });
  const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : []);
  return { bin, runs: () => lines(runsFile).map((l) => JSON.parse(l) as FakeRun), events: () => lines(eventsFile) };
}

/**
 * One transaction that keeps the loop thread in SQLite until `ready()` holds, then `tailMs` more: a stall of the
 * watcher or of the stand-in's start makes the call longer, never the test red. Past 20 s it throws (the step
 * never came).
 */
function holdUntil(db: ReturnType<typeof Database>, ready: () => boolean, tailMs: number): void {
  const step = db.prepare('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000) SELECT sum(x) FROM c');
  db.transaction(() => {
    const give = performance.now() + 20_000;
    while (!ready()) {
      step.get();
      if (performance.now() > give) throw new Error('the stand-in step never came');
    }
    const until = performance.now() + tailMs;
    while (performance.now() < until) step.get();
  })();
}
const count = (events: () => string[], e: string) => () => events().filter((l) => l === e).length;

type LongLine = Record<string, unknown> & {
  kind: string; budget: string; heldMsAtLaunch: number; heldMsAtSamplerStart: number; samplerStartFrom: string; callRunning: string;
  callMsAfterSamplerStart?: number; samplerMs?: number; stopMs?: number; callStacksAtMost?: number; topDropped?: string; mainStacks?: number; deferredByGap?: true;
  skippedSinceLastLine: { gap: number; max: number }; statement?: string; callMs?: number; site?: string; label?: string;
  top?: Array<{ frame: string; n: number; sqlite?: string }>; report: string; error?: string; signal?: string; exitCode?: number;
};
const longLines = (warn: ReturnType<typeof vi.spyOn>) => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a long call').map((c) => c[1] as LongLine);
const shortLines = (warn: ReturnType<typeof vi.spyOn>) => warn.mock.calls.filter((c) => c[0] === 'loop thread sampled in a slow call').map((c) => c[1] as Record<string, unknown>);
const shortBudgets = (warn: ReturnType<typeof vi.spyOn>) => shortLines(warn).map((l) => l.budget as string);

/** The long line's keys, every one; each value has its shape (names, ms and counts only: no SQL text, no path, no message). */
const LONG_KEYS = new Set(['kind', 'budget', 'heldMsAtLaunch', 'heldMsAtSamplerStart', 'samplerStartFrom', 'callRunning', 'callMsAfterSamplerStart', 'samplerMs', 'deferredByGap',
  'stopMs', 'callStacksAtMost', 'topDropped', 'mainStacks', 'skippedSinceLastLine', 'statement', 'callMs', 'site', 'label', 'wait', 'top', 'report',
  'error', 'signal', 'exitCode']);
function expectLongLineShape(line: LongLine): void {
  for (const k of Object.keys(line)) expect(LONG_KEYS.has(k), `key ${k}`).toBe(true);
  const ms = (v: unknown) => expect(Number.isInteger(v) && (v as number) >= 0, String(v)).toBe(true);
  for (const k of ['heldMsAtLaunch', 'heldMsAtSamplerStart', 'callMsAfterSamplerStart', 'samplerMs', 'stopMs', 'callStacksAtMost', 'mainStacks', 'callMs', 'exitCode']) {
    if (k in line) ms(line[k]);
  }
  expect(line.kind).toBe('sqlite');
  expect(line.budget).toBe('long');
  expect(['throughout', 'until stopped', 'ended before sampler start', 'ended before first stack', 'no sample']).toContain(line.callRunning);
  // A sampler that never ran has no start or times of its own.
  if (line.callRunning === 'no sample') for (const k of ['heldMsAtSamplerStart', 'samplerStartFrom', 'callMsAfterSamplerStart', 'samplerMs', 'stopMs', 'callStacksAtMost']) expect(line).not.toHaveProperty(k);
  else expect(['report', 'launch']).toContain(line.samplerStartFrom);
  if ('deferredByGap' in line) expect(line.deferredByGap).toBe(true);
  expect(Object.keys(line.skippedSinceLastLine).sort()).toEqual(['gap', 'max']);
  ms(line.skippedSinceLastLine.gap); ms(line.skippedSinceLastLine.max);
  if ('topDropped' in line) expect(['more stacks than the call ran for', 'too few stacks to tell from those after the stop']).toContain(line.topDropped);
  if ('statement' in line) expect(line.statement).toMatch(/^[A-Za-z]+$/);
  // A caller: function names and file names with lines, never a path.
  if ('site' in line) expect(line.site).toMatch(/^[\w$.<>\- ]+(?:\.[cm]?[jt]s:\d+)?(?: < [\w$.<>\- ]+(?:\.[cm]?[jt]s:\d+)?)*$/);
  if ('label' in line) expect(line.label).toMatch(/^[\w.-]+$/);
  if ('wait' in line) for (const [k, v] of Object.entries(line.wait as object)) { expect(k).toMatch(/^[a-zA-Z]+$/); expect(typeof v).toBe('number'); }
  if ('top' in line) for (const f of line.top!) {
    expect(Object.keys(f).every((k) => ['frame', 'n', 'sqlite'].includes(k))).toBe(true);
    expect(f.frame).toMatch(/^[\w$.?]+ \([\w.+-]+\)$/);
    ms(f.n);
  }
  expect(line.report).toMatch(/^sample-\d{4}-\d\d-\d\dT\d{9}Z-\d+\.txt$/);
  if ('error' in line) expect(['no report', 'sampler did not start']).toContain(line.error);
  if ('signal' in line) expect(line.signal).toMatch(/^SIG[A-Z]+$/);
}

describe('longSampleVerdict', () => {
  const base = { stacks: 40, report: true, intervalMs: 5 };

  it('judges the 2026-12-18 sample, launched at 172 ms of a 163 ms call, as begun after the call ended', () => {
    // The watcher saw the call running at the launch (a stale stamp); the ledger's length says it had ended.
    const v = longSampleVerdict({ ...base, callStartAt: 0, launchAt: 172, sampleStartAt: null, lastRunningAt: 172, endedAt: 177, exitAt: 1_250 }, 163);
    expect(v).toMatchObject({ heldMsAtSamplerStart: 172, samplerStartFrom: 'launch', callRunning: 'ended before sampler start', callMsAfterSamplerStart: 0, keepTop: false });
  });

  it('judges a call the watcher last saw running before the sampler started as ended before it', () => {
    const v = longSampleVerdict({ ...base, callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_400, lastRunningAt: 1_390, endedAt: 1_395, exitAt: 2_400 });
    expect(v).toMatchObject({ heldMsAtSamplerStart: 1_400, samplerStartFrom: 'report', callRunning: 'ended before sampler start', callMsAfterSamplerStart: 0, keepTop: false });
  });

  it('judges a call that ended in the attach, the report holding no stack, as ended before the first stack', () => {
    const v = longSampleVerdict({ ...base, stacks: null, callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_050, lastRunningAt: 1_150, endedAt: 1_155, exitAt: 2_000 }, 1_152);
    expect(v).toMatchObject({ callRunning: 'ended before first stack', callMsAfterSamplerStart: 0, keepTop: false });
    // A main thread line with no stack is no stack either.
    expect(longSampleVerdict({ ...base, stacks: 0, callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_050, lastRunningAt: 1_150, endedAt: 1_155, exitAt: 2_000 }, 1_152))
      .toMatchObject({ callRunning: 'ended before first stack', keepTop: false });
  });

  it('says a sampler whose report was never read took no sample, with no sampler times', () => {
    expect(longSampleVerdict({ ...base, report: false, stacks: null, callStartAt: 0, launchAt: 1_010, sampleStartAt: null, lastRunningAt: 1_015, endedAt: null, exitAt: 1_015 }, 2_000))
      .toEqual({ callRunning: 'no sample', keepTop: false });
    expect(longSampleVerdict({ ...base, report: false, stacks: null, callStartAt: 0, launchAt: 1_010, sampleStartAt: null, lastRunningAt: 1_100, endedAt: 1_105, exitAt: 1_200 }, 1_102))
      .toEqual({ callRunning: 'no sample', keepTop: false });
  });

  it('says how long the call ran in a sample it was stopped at, how long the stop took and how many stacks it could have given', () => {
    const v = longSampleVerdict({ ...base, stacks: 400, callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_060, lastRunningAt: 3_400, endedAt: 3_405, exitAt: 3_420 }, 3_402);
    expect(v).toEqual({
      heldMsAtSamplerStart: 1_060, samplerStartFrom: 'report', callRunning: 'until stopped', callMsAfterSamplerStart: 2_340, samplerMs: 2_360, stopMs: 15,
      callStacksAtMost: 480, keepTop: true,
    });
  });

  it('drops the frames of a stopped sample that holds more stacks than the call could have run for', () => {
    const t = { ...base, callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_060, lastRunningAt: 1_500, endedAt: 1_505, exitAt: 1_900 };
    // (1,505 - 1,010) / 5 + 1 = 100 stacks at most, then LONG_CALL_STACKS_AFTER_STOP after the end.
    expect(longSampleVerdict({ ...t, stacks: 100 + LONG_CALL_STACKS_AFTER_STOP }, 1_502)).toMatchObject({ callStacksAtMost: 100, keepTop: true });
    const v = longSampleVerdict({ ...t, stacks: 101 + LONG_CALL_STACKS_AFTER_STOP }, 1_502);
    expect(v).toMatchObject({ callRunning: 'until stopped', topDropped: 'more stacks than the call ran for', keepTop: false });
  });

  it('drops the frames of a stopped sample so short that all its stacks may be from after the stop', () => {
    const t = { ...base, callStartAt: 0, launchAt: 1_010, sampleStartAt: 1_060, lastRunningAt: 1_300, endedAt: 1_305, exitAt: 1_700 };
    // A SIGINT landing right at the first stack may leave one or more stacks of what came after the call.
    expect(longSampleVerdict({ ...t, stacks: LONG_CALL_STACKS_AFTER_STOP }, 1_302))
      .toMatchObject({ callRunning: 'until stopped', topDropped: 'too few stacks to tell from those after the stop', keepTop: false });
    expect(longSampleVerdict({ ...t, stacks: LONG_CALL_STACKS_AFTER_STOP + 1 }, 1_302)).toMatchObject({ keepTop: true });
  });

  it('says a call still running when the sampler exited ran throughout it', () => {
    // The sampler's run is counted from its first stack, so only its exit says the call outlived it.
    const v = longSampleVerdict({ ...base, callStartAt: 0, launchAt: 1_020, sampleStartAt: 1_070, lastRunningAt: 11_500, endedAt: null, exitAt: 11_500 }, 12_400);
    expect(v).toEqual({ heldMsAtSamplerStart: 1_070, samplerStartFrom: 'report', callRunning: 'throughout', callMsAfterSamplerStart: 10_430, samplerMs: 10_430, keepTop: true });
  });

  it('tells a 120 ms sample whose frames are none of them under SQLite', () => {
    expect(topOutsideSqlite([{ frame: 'kevent64 (libsystem_kernel.dylib)', n: 40 }])).toBe(true);
    expect(topOutsideSqlite([{ frame: 'pread (libsystem_kernel.dylib)', n: 30, sqlite: 'sqlite3_step' }, { frame: 'kevent64 (libsystem_kernel.dylib)', n: 10 }])).toBe(false);
    expect(topOutsideSqlite([])).toBe(false);
  });

  it('tells a 120 ms sample whose call ended before its sampler started', () => {
    // The 2026-12-18 line: heldMsAtSample 172, callMs 163.
    expect(endedBeforeSamplerStart(163, 172, 0, null)).toBe(true);
    // Launched while the call ran, but the sampler stamped its start after the call's end.
    expect(endedBeforeSamplerStart(150, 125, 1_000, 1_170)).toBe(true);
    expect(endedBeforeSamplerStart(400, 125, 1_000, 1_170)).toBe(false);
    expect(endedBeforeSamplerStart(undefined, 172, 0, null)).toBe(false);
  });

  it('reads the sampler start and the main thread stack count from a report', () => {
    const text = 'Process: x\nDate/Time:       2026-12-15 07:02:57.409 -0800\nLaunch Time:     2026-12-15 06:32:00.622 -0800\n\nCall graph:\n    759 Thread_525802365   DispatchQueue_1: com.apple.main-thread  (serial)\n';
    expect(sampleReportStart(text)).toBe(Date.UTC(2026, 11, 15, 15, 2, 57, 409));
    expect(sampleMainThreadStacks(text)).toBe(759);
    expect(sampleReportStart('Call graph:\n')).toBeNull();
    expect(sampleMainThreadStacks('Date/Time:       2026-12-15 07:02:57.409 -0800\n\nCall graph:\n')).toBeNull();
    expect(sampleMainThreadStacks(fs.readFileSync(FIXTURE, 'utf8'))).toBe(812);
  });

  it('names a statement by its first word only', () => {
    expect(statementWord('COMMIT')).toBe('COMMIT');
    expect(statementWord("INSERT INTO t (a) VALUES ('secret')")).toBe('INSERT');
    expect(statementWord('transaction')).toBe('transaction');
  });
});

describe('the long-call probe', () => {
  it('settles the online promise of a watcher stopped before it armed', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'early-stop', {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longMax: 0 });
    let settled = false;
    void slowCallSamplerOnline().then(() => { settled = true; });
    // Stopped at once: its 'ready' comes after the stop and is not this watcher's any more.
    await _stopSlowCallSamplerForTesting();
    await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2_000 });
  });

  it('starts at 1 s, at most once a minute and 6 times a boot, for 10 s at most at 5 ms a stack, looking every 5 ms', () => {
    expect(LONG_CALL_AFTER_MS).toBe(1_000);
    expect(LONG_CALL_GAP_MS).toBe(60_000);
    expect(LONG_CALL_MAX).toBe(6);
    expect(LONG_CALL_SAMPLE_SECONDS).toBe(10);
    expect(LONG_CALL_SAMPLE_INTERVAL_MS).toBe(5);
    expect(LONG_CALL_POLL_MS).toBe(5);
    expect(LONG_CALL_STACKS_AFTER_STOP).toBe(10);
  });

  it('samples a call from its threshold until it returns, and logs names, ms and counts only', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'stop', { attachMs: 100 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    // The other budgets off: this is the probe alone.
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    // A file database inside a labelled section: the line has the label and never the store.
    const db = Database(path.join(dir, 'probe.sqlite'));
    const outer = enterCallLabel('test.long-section');
    try { holdUntil(db, count(fake.events, 'first-stack long'), 300); } finally { leaveCallLabel(outer); }
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(Object.keys(line).sort()).toEqual(['budget', 'callMs', 'callMsAfterSamplerStart', 'callRunning', 'callStacksAtMost', 'heldMsAtLaunch', 'heldMsAtSamplerStart',
      'kind', 'label', 'mainStacks', 'report', 'samplerMs', 'samplerStartFrom', 'site', 'skippedSinceLastLine', 'statement', 'stopMs', 'top', 'wait'].sort());
    expect(line).toMatchObject({ samplerStartFrom: 'report', callRunning: 'until stopped', statement: 'transaction', label: 'test.long-section',
      skippedSinceLastLine: { gap: 0, max: 0 } });
    expect(line.heldMsAtLaunch).toBeGreaterThanOrEqual(300);
    expect(line.heldMsAtSamplerStart).toBeGreaterThanOrEqual(line.heldMsAtLaunch);
    expect(line.callMsAfterSamplerStart).toBeGreaterThan(0);
    expect(line.mainStacks!).toBeLessThanOrEqual(line.callStacksAtMost! + LONG_CALL_STACKS_AFTER_STOP);
    expect(line.top![0].frame).toBe('pread (libsystem_kernel.dylib)');
    // The sampler was asked for its longest run at the long interval, and stopped by the call's return.
    const runs = fake.runs();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ kind: 'long', how: 'stopped' });
    expect(runs[0].args.slice(1, 3)).toEqual([String(LONG_CALL_SAMPLE_SECONDS), String(LONG_CALL_SAMPLE_INTERVAL_MS)]);
    db.close();
  });

  it('names a long read by its first word, never its SQL text', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'stop', {});
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowRead(db, 800);
    await vi.waitFor(() => expect(longLines(warn).length).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(line.statement).toBe('WITH');
    db.close();
  });

  it('says a call that returned in the sampler\'s attach ended before the first stack, with no frames', async () => {
    const dir = tempDir();
    // The Mac's `sample` stopped in its attach writes a report that holds no stack, exit 0.
    const fake = fakeSampler2(dir, 'attach', { attachMs: 700 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // 400 ms past the sampler's start, inside its 700 ms attach: the watcher sees the call still running after that start.
    holdUntil(db, count(fake.events, 'began long'), 400);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(fake.runs()[0].how).toBe('stopped in attach');
    expect(line).toMatchObject({ callRunning: 'ended before first stack', callMsAfterSamplerStart: 0, samplerStartFrom: 'report' });
    expect(line).not.toHaveProperty('top');
    expect(line).not.toHaveProperty('mainStacks');
    db.close();
  });

  it('never logs the frames of a sample that began after its call ended as the call\'s (2026-12-18: kevent64, the idle loop)', async () => {
    const dir = tempDir();
    // A sampler that started 600 ms late and did not take the signal: idle frames, Date/Time after the call's end.
    const fake = fakeSampler2(dir, 'late', { startDelayMs: 600, ignoreStop: true, instant: true, idle: true });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'launched long'), 100);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(line.callRunning).toBe('ended before sampler start');
    expect(line.heldMsAtSamplerStart).toBeGreaterThan(line.callMs!);
    expect(line.callMsAfterSamplerStart).toBe(0);
    expect(line).not.toHaveProperty('top');
    expect(JSON.stringify(line)).not.toContain('kevent64');
    db.close();
  });

  it('drops the frames of a stopped sample that holds more stacks than the call ran for, without Date/Time', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'many', { stacks: 5_000 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'first-stack long'), 300);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(line).toMatchObject({ callRunning: 'until stopped', topDropped: 'more stacks than the call ran for', mainStacks: 5_000 });
    expect(line).not.toHaveProperty('top');
    db.close();
  });

  it('signals a call that returns after launch + the run but before the run is over: it was stopped, its frames are its own', async () => {
    const dir = tempDir();
    // `sample` counts its run from its first stack: with a 500 ms attach a 1 s run is over at about launch + 1.5 s.
    const fake = fakeSampler2(dir, 'b1', { attachMs: 500 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0, longSeconds: 1 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // 800 ms after the first stack: past launch + 1 s (the first stack is 500 ms or more after the launch), inside the run.
    holdUntil(db, count(fake.events, 'first-stack long'), 800);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(fake.runs()[0]).toMatchObject({ how: 'stopped' });
    expect(line).toMatchObject({ callRunning: 'until stopped' });
    expect(line.top![0].frame).toBe('pread (libsystem_kernel.dylib)');
    db.close();
  });

  it('signals a call that returns while the sampler symbolicates, and keeps its frames: every stack was the call\'s', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'symb', { attachMs: 100, symbMs: 500 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0, longSeconds: 1 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // The call ends 200 ms into the 500 ms of symbolication: the signal then changes nothing (read on the Mac).
    holdUntil(db, count(fake.events, 'run-over long'), 200);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(fake.runs()[0]).toMatchObject({ how: 'ran out' });
    expect(fake.runs()[0].stoppedAt).toBeGreaterThan(0);
    expect(line).toMatchObject({ callRunning: 'until stopped' });
    expect(line).not.toHaveProperty('topDropped');
    expect(line.top![0].frame).toBe('pread (libsystem_kernel.dylib)');
    db.close();
  });

  it('drops the frames of a stopped sample with so few stacks that all may be from after the stop', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'few', { stacks: 2 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'first-stack long'), 300);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = longLines(warn)[0];
    expectLongLineShape(line);
    expect(line).toMatchObject({ callRunning: 'until stopped', topDropped: 'too few stacks to tell from those after the stop', mainStacks: 2 });
    expect(line).not.toHaveProperty('top');
    db.close();
  });

  it('samples the same call after its 120 ms sample, each on its own budget', async () => {
    const dir = tempDir();
    // The 120 ms sample's run takes 500 ms; the probe waits for it, then samples the call.
    const fake = fakeSampler2(dir, 'both', { shortMs: 500 });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 60_000, max: 0, writeGapMs: 60_000, writeMax: 1,
      longAfterMs: 300, longGapMs: 60_000 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'began long'), 300);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(shortBudgets(warn)).toEqual(['write']), { timeout: 10_000 });
    expect(fake.runs().map((r) => r.kind)).toEqual(['short', 'long']);
    // The probe began after the 120 ms sample's 500 ms run.
    expect(longLines(warn)[0].heldMsAtLaunch).toBeGreaterThanOrEqual(600);
    expect(longCallProbeSkips()).toEqual({ gap: 0, max: 0 });
    db.close();
  });

  it('samples a long call after real 120 ms samples spent both 120 ms budgets', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'spent', {});
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    // A cap of 1: a 120 ms sample counted against the probe's cap would leave it nothing.
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 60_000, max: 1, writeGapMs: 60_000, writeMax: 1,
      longAfterMs: 1_500, longGapMs: 60_000, longMax: 1 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    // Two writes, each until its 120 ms sampler was launched (not until it started: a slow start would take them past
    // the probe's threshold): the first takes the write budget, the second the shared one.
    holdUntil(db, count(fake.events, 'launched short'), 50);
    await vi.waitFor(() => expect(shortBudgets(warn)).toEqual(['write']), { timeout: 10_000 });
    holdUntil(db, () => count(fake.events, 'launched short')() >= 2, 50);
    await vi.waitFor(() => expect(shortBudgets(warn)).toEqual(['write', 'shared']), { timeout: 10_000 });
    holdUntil(db, count(fake.events, 'began long'), 300);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    expect(longLines(warn)[0]).toMatchObject({ budget: 'long', skippedSinceLastLine: { gap: 0, max: 0 } });
    // The 120 ms budgets had nothing left for the long call.
    expect(slowCallSamplerSkips().max).toBe(1);
    expect(longCallProbeSkips()).toEqual({ gap: 0, max: 0 });
    db.close();
  });

  it('holds its own gap: a call that ends in it is a skip on the next line, one that outlasts it is sampled and says it was deferred', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'gap', { instant: true });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 3_000 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    const launched = count(fake.events, 'launched long');
    holdUntil(db, () => launched() >= 1, 50);
    // Its sampler has exited (one sample at a time: a call seen while it runs is waited on, not counted).
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    // A call 300 ms past the threshold inside the 3 s gap, over long before it opens: counted, never sampled.
    holdUntil(db, () => true, 600);
    await vi.waitFor(() => expect(longCallProbeSkips()).toEqual({ gap: 1, max: 0 }), { timeout: 10_000 });
    // Straight on: this call passes 300 ms inside the gap too, and runs until the probe launches when the gap opens.
    holdUntil(db, () => launched() >= 2, 50);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(2), { timeout: 10_000 });
    const [first, second] = longLines(warn);
    expect(first.skippedSinceLastLine).toEqual({ gap: 0, max: 0 });
    expect(first).not.toHaveProperty('deferredByGap');
    // The line counts the call left unsampled, not the one it samples late, and says that one was deferred.
    expect(second.skippedSinceLastLine).toEqual({ gap: 1, max: 0 });
    expect(second.deferredByGap).toBe(true);
    expect(second.heldMsAtLaunch).toBeGreaterThan(first.heldMsAtLaunch);
    expect(longCallProbeSkips()).toEqual({ gap: 2, max: 0 });
    db.close();
  });

  it('holds its per-boot cap: a long call past it is counted, not sampled', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'cap', { instant: true });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0, longMax: 2 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    const launched = count(fake.events, 'launched long');
    for (let i = 0; i < 2; i++) holdUntil(db, () => launched() >= i + 1, 50);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(2), { timeout: 10_000 });
    // Past the cap: 1.2 s, four times the threshold, then nothing is launched.
    slowStatement(db, 1_200);
    await vi.waitFor(() => expect(longCallProbeSkips()).toEqual({ gap: 0, max: 1 }), { timeout: 10_000 });
    expect(longLines(warn)).toHaveLength(2);
    expect(fake.runs()).toHaveLength(2);
    db.close();
  });

  it('by default leaves a call under 1 s alone, samples one past it from 1 s, then holds a minute', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'default', {});
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    slowStatement(db, 600);
    holdUntil(db, count(fake.events, 'began long'), 200);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    expect(longLines(warn)[0].heldMsAtLaunch).toBeGreaterThanOrEqual(LONG_CALL_AFTER_MS);
    // Inside the default minute: counted, not sampled.
    slowStatement(db, 1_500);
    await vi.waitFor(() => expect(longCallProbeSkips()).toEqual({ gap: 1, max: 0 }), { timeout: 10_000 });
    expect(fake.runs()).toHaveLength(1);
    db.close();
  });

  it('by default samples 6 long calls a boot', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'six', { instant: true });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 200, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    const launched = count(fake.events, 'launched long');
    for (let i = 0; i < 6; i++) holdUntil(db, () => launched() >= i + 1, 50);
    slowStatement(db, 1_000);
    await vi.waitFor(() => expect(longCallProbeSkips()).toEqual({ gap: 0, max: 1 }), { timeout: 10_000 });
    expect(longLines(warn)).toHaveLength(6);
    db.close();
  });

  // A failed sampler: a fixed word in the line, the watcher alive and free, the next call sampled as usual.
  it.each([
    { name: 'writes no report', cfg: { failFirst: 0 }, error: 'no report', exitCode: undefined },
    { name: 'exits 3 with no report', cfg: { failFirst: 3 }, error: 'no report', exitCode: 3 },
    { name: 'does not start', cfg: null, error: 'sampler did not start', exitCode: undefined },
  ])('logs a sampler that $name with a fixed word, and samples the next long call', async ({ cfg, error, exitCode }) => {
    const dir = tempDir();
    const real = fakeSampler2(dir, 'fail', cfg ?? {});
    // "does not start": no program at that path for the first call; the stand-in is put there after it.
    const bin = cfg ? real.bin : path.join(dir, 'missing', 'sample');
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin, dir: path.join(dir, 'out'), max: 0, writeMax: 0, longAfterMs: 300, longGapMs: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    if (cfg) holdUntil(db, count(real.events, 'launched long'), 300);
    else slowStatement(db, 1_200);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const failed = longLines(warn)[0];
    expectLongLineShape(failed);
    expect(failed.error).toBe(error);
    expect(failed.exitCode).toBe(exitCode);
    expect(failed.callRunning).toBe('no sample');
    expect(failed).not.toHaveProperty('top');
    expect(JSON.stringify(failed)).not.toContain(dir);
    if (!cfg) {
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.copyFileSync(real.bin, bin);
      fs.chmodSync(bin, 0o755);
      fs.copyFileSync(`${real.bin}.js`, `${bin}.js`);
    }
    // The helper writes its steps to the stand-in's own events file, wherever its shell was copied to.
    holdUntil(db, count(real.events, 'first-stack long'), 300);
    await vi.waitFor(() => expect(longLines(warn)).toHaveLength(2), { timeout: 10_000 });
    const next = longLines(warn)[1];
    expectLongLineShape(next);
    expect(next).toMatchObject({ callRunning: 'until stopped' });
    expect(next).not.toHaveProperty('error');
    expect(next.top![0].frame).toBe('pread (libsystem_kernel.dylib)');
    db.close();
  });
});

describe('the 120 ms samples\' line', () => {
  it('drops the frames of a sample whose call ended before its sampler started, and says so', async () => {
    const dir = tempDir();
    // The sampler stamps its start 400 ms after its launch: after the call below returned. Idle frames.
    const fake = fakeSampler2(dir, 'short-late', { shortStartDelayMs: 400, idle: true });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, writeGapMs: 0, writeMax: 1, longMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'launched short'), 50);
    await vi.waitFor(() => expect(shortLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = shortLines(warn)[0];
    expect(line).toMatchObject({ budget: 'write', call: 'transaction', callEndedBeforeSamplerStart: true });
    expect(line).not.toHaveProperty('top');
    expect(JSON.stringify(line)).not.toContain('kevent64');
    db.close();
  });

  it('keeps the frames of a sample that began while its call ran', async () => {
    const dir = tempDir();
    const fake = fakeSampler2(dir, 'short-ok', {});
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, writeGapMs: 0, writeMax: 1, longMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'began short'), 200);
    await vi.waitFor(() => expect(shortLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = shortLines(warn)[0];
    expect(line).not.toHaveProperty('callEndedBeforeSamplerStart');
    expect(line).not.toHaveProperty('topOutsideSqlite');
    expect((line.top as Array<{ frame: string }>)[0].frame).toBe('pread (libsystem_kernel.dylib)');
    db.close();
  });

  it('says so when no frame of a sample begun while its call ran is under SQLite (the attach it cannot see)', async () => {
    const dir = tempDir();
    // Date/Time while the call ran, idle frames: what a call that ended during the sampler's attach leaves.
    const fake = fakeSampler2(dir, 'short-idle', { idle: true });
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    installBlockingCallTiming();
    startSlowCallSampler({ platform: 'darwin', bin: fake.bin, dir: path.join(dir, 'out'), afterMs: 100, gapMs: 0, writeGapMs: 0, writeMax: 1, longMax: 0 });
    await slowCallSamplerOnline();
    const db = Database(':memory:');
    holdUntil(db, count(fake.events, 'began short'), 200);
    await vi.waitFor(() => expect(shortLines(warn)).toHaveLength(1), { timeout: 10_000 });
    const line = shortLines(warn)[0];
    expect(line).not.toHaveProperty('callEndedBeforeSamplerStart');
    expect(line).toMatchObject({ topOutsideSqlite: true });
    expect((line.top as Array<{ frame: string }>)[0].frame).toBe('kevent64 (libsystem_kernel.dylib)');
    db.close();
  });
});
