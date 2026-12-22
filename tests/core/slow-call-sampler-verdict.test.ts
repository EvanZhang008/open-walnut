/**
 * The slow-call sampler's pure parts: reading a `sample` report, judging a long-call sample from its
 * times, and the probe's constants. No watcher thread and no sampler process, so these stay in the
 * quick tier and run for any change to the module; the cases with a stand-in sampler are in
 * tests/core/slow-call-sampler.test.ts (slow tier).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  endedBeforeSamplerStart, LONG_CALL_AFTER_MS, LONG_CALL_GAP_MS, LONG_CALL_MAX, LONG_CALL_POLL_MS, LONG_CALL_SAMPLE_INTERVAL_MS,
  LONG_CALL_SAMPLE_SECONDS, LONG_CALL_STACKS_AFTER_STOP, longSampleVerdict, parseSampleMainThread, sampleMainThreadStacks,
  sampleReportStart, startSlowCallSampler, statementWord, topOutsideSqlite,
} from '../../src/core/slow-call-sampler.js';

const FIXTURE = path.join(__dirname, '../fixtures/stall-sample/sample-sqlite-wait.txt');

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
});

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
    // The call ran 100 ms of the attach: from the sampler's start (1,050) to when it was last seen running (1,150).
    expect(v).toMatchObject({ callRunning: 'ended before first stack', callMsAfterSamplerStart: 100, keepTop: false });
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
  it('starts at 1 s, at most once a minute and 6 times a boot, for 10 s at most at 5 ms a stack, looking every 5 ms', () => {
    expect(LONG_CALL_AFTER_MS).toBe(1_000);
    expect(LONG_CALL_GAP_MS).toBe(60_000);
    expect(LONG_CALL_MAX).toBe(6);
    expect(LONG_CALL_SAMPLE_SECONDS).toBe(10);
    expect(LONG_CALL_SAMPLE_INTERVAL_MS).toBe(5);
    expect(LONG_CALL_POLL_MS).toBe(5);
    expect(LONG_CALL_STACKS_AFTER_STOP).toBe(10);
  });
});
