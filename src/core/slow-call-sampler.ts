/**
 * Slow-call sampler: where the loop thread sat during one slow SQLite call or
 * child start, from the OS (macOS `sample`), not from JavaScript.
 *
 * The blocking-call ledger (blocking-calls.ts) names the call that held the
 * loop, and its wait sample says the thread was off the CPU: on the Mac a
 * one-row session INSERT that costs 0.03 ms took 0.3 to 2.5 s, 33 times in 3 h,
 * with 38 ms of CPU among them all (2026-11-19). Neither says what the thread
 * waited on inside the call: a file lock, a disk read, a mutex another thread
 * holds. While the loop thread is stuck it can run nothing, so a watcher thread
 * reads the ledger's shared "call running now" stamp every 50 ms (on its own loop, so the main thread being stuck does not stop it); once one call
 * has run SAMPLE_AFTER_MS it runs `sample <pid> 1` (at most once per
 * SAMPLE_GAP_MS and SAMPLE_MAX times per boot), which stops the process for a moment per sample and writes
 * every thread's stack, the system library frames named (libsqlite3,
 * libsystem_kernel). The loop logs `loop thread sampled in a slow call` with
 * the main thread's leaf frames and the ledger's call when it turns again.
 *
 * SQLite calls that may write have a budget of their own (WRITE_SAMPLE_GAP_MS, WRITE_SAMPLE_MAX),
 * used before the shared one: in 41 hours of the Mac's logs (2026-12-13/14) none of the 30 kept
 * samples was of a session row write, though 13 such writes held the loop 150 to 445 ms with 1 to
 * 2 ms of CPU, because the first slow call of each 10 minutes (a read, mostly) took the shared
 * sample. The call's fault counts (blocking-calls.ts CallWait) are the main answer to whether such a
 * write waited for the process's own memory or in SQLite's file calls; the leaf frames add to them
 * only for a write still running when the first stack comes, about 220 to 270 ms into the call (the
 * threshold, a 50 ms tick, then `sample`'s attach). The sampled call's own wait includes the stops of
 * its sample. pragmas and execs count as writes too (src/lib/sqlite.ts marks them so): a slow one
 * can take the write sample. One sample runs at a time either way.
 *
 * Long calls have a third budget (LONG_CALL_*), the long-call probe: a SQLite call still running
 * LONG_CALL_AFTER_MS after it began is sampled from then until it returns (the watcher sends the
 * sampler SIGINT when it sees the call end), at most once per LONG_CALL_GAP_MS and LONG_CALL_MAX
 * times per boot. It neither uses nor is blocked by the other two budgets, so a short slow call that
 * took them minutes earlier leaves it its sample (2026-12-18: one 180 ms and one 163 ms call spent
 * both, and the 1 to 5 s COMMITs after them got no stack). Its line, `loop thread sampled in a long
 * call`, says how long the call had run when the sampler started (heldMsAtSamplerStart, from the
 * report's own Date/Time when it has one) and whether the call still ran in the sample (callRunning).
 * What `sample` does, read on the Mac (2026-12-21/22, a throwaway node target, 5 ms a stack): it stamps
 * Date/Time 30 to 48 ms after its launch, before its attach, and at a Mac load of 193 its first stack
 * came about 0.3 to 0.6 s after the launch (derived from the stack counts); SIGINT before the first
 * stack stops it with a report that holds no stack, exit 0; SIGINT while it samples stops it and it
 * writes the full report, exit 0; SIGINT after its run, while it symbolicates, changes nothing. So the
 * frames of a sample are never logged as the call's when the call may have ended before the sampler
 * started (that 163 ms sample: launched at 172 ms, top frame kevent64, the idle loop), when it ended
 * before the first stack (the report has none), when the report holds more stacks than the call could
 * have run for, or when it holds so few that all of them may have come after the stop. The watcher polls
 * until the sampler exits and signals it when the call returns, whenever that is: `sample` counts its
 * run from its first stack, after the attach, so the run's end is not known from outside, and a SIGINT
 * that lands while it symbolicates changes nothing. A long call seen while the probe's gap is closed is
 * counted and sampled once the gap opens, if it still runs; the line carries the skips since the last
 * line (not counting a call it samples late, which says deferredByGap). It waits for a sample of the
 * other budgets that is still running, and the line's heldMsAtLaunch then says how late it began.
 * The 120 ms samples' line drops its frames when the call ended before the report's Date/Time
 * (callEndedBeforeSamplerStart). It cannot see a call that ended during the sampler's attach (that
 * sampler is not stopped, and Date/Time comes before the attach), so those frames may still be the idle
 * loop's; the line says topOutsideSqlite when none of its frames is under a SQLite frame. Its budgets and
 * threshold are unchanged.
 * Files: <log dir>/stall-samples/sample-*.txt, the newest SAMPLE_KEEP kept.
 * macOS only; WALNUT_STALL_SAMPLE=0 turns it off.
 */

import { Worker } from 'node:worker_threads';
import { trackWorker } from '../lib/worker-census.js';
import path from 'node:path';
import { LOG_DIR } from '../constants.js';
import { log } from '../logging/index.js';
import { blockingCallsWithin, currentCallBuffer } from './blocking-calls.js';

/** A call running this long is sampled (ms). `sample` takes 100 ms or more to attach, and the
 *  holds it is for run 0.3 to 2.5 s: at 250 ms a 439 ms hold had ended before the first stack
 *  (2026-11-20), and half a second gave one stack. */
export const SAMPLE_AFTER_MS = 120;
/** At most one sample in this long (ms): each stops the process for a moment per stack it takes. */
export const SAMPLE_GAP_MS = 10 * 60_000;
/** At most this many samples in one server's life: past it the watcher only counts. */
export const SAMPLE_MAX = 12;
/**
 * The budget of SQLite calls that may write, on top of the shared one: at most one sample in this
 * long and this many in one server's life, so at most 24 a run in all, one at a time.
 *
 * What a sample costs the process, read from the Mac's kept reports (2026-12-14/15, six of them): a
 * 1 s run at 1 ms between stacks took 739 to 825 stacks of the main thread, so each stack took at
 * most 0.21 to 0.35 ms beyond the 1 ms (1 s / stacks - 1 ms) and the run at most 175 to 261 ms
 * (1 s - stacks x 1 ms), in pieces of that size: an upper bound for the process's stops, since
 * `sample`'s own delays on a busy Mac are in it too. The attach before the first stack takes 100 ms or
 * more and stops nothing. The loop's own share is the log line at the end (one ring read,
 * microseconds): the report is read and parsed on the watcher thread.
 */
export const WRITE_SAMPLE_GAP_MS = 10 * 60_000;
export const WRITE_SAMPLE_MAX = 12;
const SAMPLE_SECONDS = 1;
const SAMPLE_KEEP = 30;

/** The long-call probe samples a SQLite call that has run this long and not returned (ms). */
export const LONG_CALL_AFTER_MS = 1_000;
/** At most one long-call sample in this long (ms). */
export const LONG_CALL_GAP_MS = 60_000;
/** At most this many long-call samples in one server's life. */
export const LONG_CALL_MAX = 6;
/** The longest a long-call sample runs when its call does not return (s): the sampler's duration. */
export const LONG_CALL_SAMPLE_SECONDS = 10;
/**
 * Between two stacks of a long-call sample (ms). Each stack stops the process for about 0.21 to
 * 0.35 ms (WRITE_SAMPLE_GAP_MS above), so at 5 ms a sample stops it at most 7% of its run, where the
 * 1 ms of the short samples would stop it up to 26% for as long as a multi-second call lasts.
 */
export const LONG_CALL_SAMPLE_INTERVAL_MS = 5;
/** How often the watcher looks whether a sampled long call has returned (ms), while one is sampled. */
export const LONG_CALL_POLL_MS = 5;
/**
 * Stacks a stopped sample may hold beyond those the call could have run for: the ones taken between the
 * call's end seen by the watcher and the sampler's stop (the signal's way; not read on the Mac).
 */
export const LONG_CALL_STACKS_AFTER_STOP = 10;

export interface SampleFrame { frame: string; n: number; sqlite?: string }

/**
 * The main thread's leaf frames in a macOS `sample` report, heaviest first:
 * where it was when each stack was taken, with the nearest libsqlite3 frame
 * above it (the statement step that led there).
 */
export function parseSampleMainThread(text: string, top = 6): SampleFrame[] {
  const lines = text.split('\n');
  let i = lines.findIndex((l) => /\bThread_\d+\b.*com\.apple\.main-thread/.test(l));
  if (i < 0) return [];
  const headerDepth = (/^\s*/.exec(lines[i]) ?? [''])[0].length;
  const frames: Array<{ depth: number; n: number; fn: string; lib: string }> = [];
  for (i += 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) break;
    if (/^\s*\d+\s+Thread_\d+/.test(line) && (/^\s*/.exec(line) ?? [''])[0].length <= headerDepth) break;
    const m = /^([\s+!:|]*)(\d+)\s+(.+?)\s+\(in ([^)]+)\)/.exec(line);
    if (m) frames.push({ depth: m[1].length, n: Number(m[2]), fn: m[3].trim(), lib: m[4].trim() });
  }
  const leaves = new Map<string, SampleFrame>();
  const chain: Array<{ depth: number; fn: string; lib: string }> = [];
  frames.forEach((f, k) => {
    while (chain.length && chain[chain.length - 1].depth >= f.depth) chain.pop();
    chain.push(f);
    const next = frames[k + 1];
    if (next && next.depth > f.depth) return;
    const key = `${f.fn} (${f.lib})`;
    const sqlite = [...chain].reverse().find((p) => /libsqlite3/.test(p.lib) && p !== f)?.fn;
    const got = leaves.get(key) ?? { frame: key, n: 0, ...(sqlite ? { sqlite } : {}) };
    got.n += f.n;
    leaves.set(key, got);
  });
  // A leaf under a SQLite frame is the call's own wait: those first, then the rest (the loop's idle kevent after it).
  return [...leaves.values()].sort((a, b) => Number(!!b.sqlite) - Number(!!a.sqlite) || b.n - a.n).slice(0, top);
}

/**
 * When the sampler started, from its report's `Date/Time:` line ("2026-12-15 07:02:57.409 -0800"), in
 * Date.now() ms; null when the report has none. `sample` stamps it 30 to 48 ms after its launch, before
 * its attach and its first stack (read on the Mac, 2026-12-22). Runs on the watcher thread too, so it
 * uses nothing outside itself.
 */
export function sampleReportStart(text: string): number | null {
  const m = /^Date\/Time:\s+(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?) ([+-]\d\d)(\d\d)\s*$/m.exec(text);
  if (!m) return null;
  const at = Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  return Number.isFinite(at) ? at : null;
}

/** How many stacks of the main thread a report holds (its call graph's first count); null when none. */
export function sampleMainThreadStacks(text: string): number | null {
  const m = /^\s*(\d+)\s+Thread_\d+\b.*com\.apple\.main-thread/m.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Whether a call ended before its sampler started, so the sample's stacks are of what the thread did
 * next (the idle loop), not of the call. `callMs` is the call's own length from the ledger; `heldAtLaunch`
 * how long it had run when the watcher started the sampler; `samplerStartAt` the report's Date/Time
 * (null: not known). 2026-12-18: a sample launched at 172 ms of a 163 ms call caught kevent64.
 */
export function endedBeforeSamplerStart(callMs: number | undefined, heldAtLaunch: number, callStartAt: number, samplerStartAt: number | null): boolean {
  if (callMs === undefined) return false;
  return callMs < heldAtLaunch || (samplerStartAt !== null && samplerStartAt - callStartAt > callMs);
}

/** What the watcher saw of one long-call sample, every time a Date.now() ms. */
export interface LongSampleTimes {
  /** The call's start (the shared stamp). */
  callStartAt: number;
  /** When the sampler was started; the call was seen running right before. */
  launchAt: number;
  /** When the sampler started, from its report (sampleReportStart); null when the report did not say. */
  sampleStartAt: number | null;
  /** The last time the watcher saw the call still running. */
  lastRunningAt: number;
  /** The first time the watcher saw the call ended; null when it still ran when the sampler exited. */
  endedAt: number | null;
  /** When the sampler exited. */
  exitAt: number;
  /** The main thread's stacks in the report; null when the report has none or there is no report. */
  stacks: number | null;
  /** Whether a report was read. */
  report: boolean;
  /** The time between two of the sampler's stacks (ms). */
  intervalMs: number;
}

export type LongCallRunning = 'throughout' | 'until stopped' | 'ended before sampler start' | 'ended before first stack' | 'no sample';

export interface LongSampleVerdict {
  /**
   * How long the call had run when the sampler started (ms): its report's Date/Time, else its launch.
   * The first stack comes later, by the sampler's attach (0.3 to 0.6 s on a loaded Mac); no estimate of
   * it is given: the time a stack takes runs 11% (5 ms) to 35% (1 ms) over the interval and moves with
   * the load, so over a 3 s sample the estimate would be off by as much as the attach it would measure.
   */
  heldMsAtSamplerStart?: number;
  /** Where the sampler's start came from: its report's Date/Time, else its launch. */
  samplerStartFrom?: 'report' | 'launch';
  /**
   * throughout: the call still ran when the sampler exited, so it ran through every stack;
   * until stopped: the call ran when the sampler started and returned before the sampler exited (it was
   * sent SIGINT then: while it sampled, that stopped it; while it symbolicated, it changed nothing);
   * ended before sampler start: the call may have returned before the sampler started, so its stacks are
   * of whatever the thread did next (the idle loop), not of the call;
   * ended before first stack: the call returned during the sampler's attach; the report holds no stack;
   * no sample: no report was read (the sampler did not start, or exited without one).
   */
  callRunning: LongCallRunning;
  /** How long the call ran after the sampler started (ms), up to the sampler's exit. */
  callMsAfterSamplerStart?: number;
  /** From the sampler's start to its exit (ms): its attach, its run and its symbolication. */
  samplerMs?: number;
  /** From the call's end seen to the sampler's exit (ms): how long the stop took; only when it was stopped. */
  stopMs?: number;
  /** The most stacks the call could have given (its time since the launch over the interval); only when it was stopped. */
  callStacksAtMost?: number;
  /** Why the frames are left out though the call ran in the sample. */
  topDropped?: 'more stacks than the call ran for' | 'too few stacks to tell from those after the stop';
}

/**
 * Judge one long-call sample. `callMs` is the call's own length from the ledger. The frames go with the
 * line only for 'throughout' and 'until stopped', and for 'until stopped' only when the stack count fits
 * the call: each stack takes at least the interval, so a call that ran T ms after the launch gives at
 * most T / interval + 1 of them, and the sampler may take up to LONG_CALL_STACKS_AFTER_STOP after the
 * call's end before the signal stops it. More than both: stacks from after the call are in the report.
 * That many or fewer: all of them may be from after the call (a SIGINT landing right at the first
 * stack; not read on the Mac). Neither check needs Date/Time, and they only ever drop frames.
 */
export function longSampleVerdict(t: LongSampleTimes, callMs?: number): LongSampleVerdict & { keepTop: boolean } {
  if (!t.report) return { callRunning: 'no sample', keepTop: false };
  const fromReport = t.sampleStartAt !== null && t.sampleStartAt >= t.launchAt;
  const samplerStart = fromReport ? t.sampleStartAt! : t.launchAt;
  const held = samplerStart - t.callStartAt;
  const noStack = t.stacks === null || t.stacks === 0;
  let callRunning: LongCallRunning = t.endedAt === null ? 'throughout' : 'until stopped';
  if (t.endedAt !== null && (t.lastRunningAt < samplerStart || endedBeforeSamplerStart(callMs, t.launchAt - t.callStartAt, t.callStartAt, fromReport ? t.sampleStartAt : null))) {
    callRunning = 'ended before sampler start';
  } else if (t.endedAt !== null && noStack) {
    callRunning = 'ended before first stack';
  }
  const ended = callRunning === 'ended before sampler start' || callRunning === 'ended before first stack';
  const runningUntil = t.endedAt === null ? t.exitAt : t.lastRunningAt;
  let callStacksAtMost: number | undefined;
  let topDropped: LongSampleVerdict['topDropped'];
  if (callRunning === 'until stopped') {
    callStacksAtMost = Math.floor(Math.max(0, t.endedAt! - t.launchAt) / t.intervalMs) + 1;
    if (t.stacks! > callStacksAtMost + LONG_CALL_STACKS_AFTER_STOP) topDropped = 'more stacks than the call ran for';
    else if (t.stacks! <= LONG_CALL_STACKS_AFTER_STOP) topDropped = 'too few stacks to tell from those after the stop';
  }
  return {
    heldMsAtSamplerStart: Math.round(held),
    samplerStartFrom: fromReport ? 'report' : 'launch',
    callRunning,
    // A call that returned in the attach ran from the sampler's start until it was last seen running.
    callMsAfterSamplerStart: callRunning === 'ended before sampler start' ? 0 : Math.max(0, Math.round(runningUntil - samplerStart)),
    samplerMs: Math.max(0, Math.round(t.exitAt - samplerStart)),
    ...(callRunning === 'until stopped' ? { stopMs: Math.max(0, Math.round(t.exitAt - t.endedAt!)), callStacksAtMost } : {}),
    ...(topDropped ? { topDropped } : {}),
    keepTop: !ended && !noStack && !topDropped,
  };
}

/** Whether no frame of a 120 ms sample's top is under a SQLite frame (the idle loop's leaves never are). */
export function topOutsideSqlite(top: SampleFrame[]): boolean {
  return top.length > 0 && top.every((f) => !f.sqlite);
}

/** A statement's first word ('COMMIT', 'INSERT', 'transaction'): the line names the call, never its text. */
export function statementWord(what: string): string {
  return /^[A-Za-z]+/.exec(what.trim())?.[0] ?? '?';
}

/**
 * The watcher thread's body; runs in a Worker built from its source, so it
 * imports nothing and reaches the built-in modules through
 * process.getBuiltinModule (a bundler rewrites a `require` it sees).
 */
function watchThread(parse: (text: string) => unknown, reportStart: (text: string) => number | null, mainStacks: (text: string) => number | null): void {
  const get = (process as unknown as { getBuiltinModule: (id: string) => any }).getBuiltinModule;
  const { workerData: w, parentPort } = get('worker_threads');
  const { execFile } = get('child_process');
  const fs = get('fs');
  const nodePath = get('path');
  const now = new Float64Array(w.buffer);
  let seen = 0;
  // The shared budget, and the one of SQLite calls that may write (used first by those).
  const shared = { name: 'shared', last: -Infinity, taken: 0, gapMs: w.gapMs, max: w.max };
  const writes = { name: 'write', last: -Infinity, taken: 0, gapMs: w.writeGapMs, max: w.writeMax };
  // The long-call probe's own budget: its count and gap are its own, never those of the two above.
  const long = { name: 'long', last: -Infinity, taken: 0, gapMs: w.longGapMs, max: w.longMax };
  const open = (b: typeof shared) => b.taken < b.max && Date.now() - b.last >= b.gapMs;
  let sampling = false;
  let longSeen = 0;
  const dropOld = () => {
    const kept = (fs.readdirSync(w.dir) as string[]).filter((f) => f.startsWith('sample-')).sort();
    for (const f of kept.slice(0, Math.max(0, kept.length - w.keep))) fs.rmSync(nodePath.join(w.dir, f), { force: true });
  };
  const newFile = () => nodePath.join(w.dir, `sample-${new Date().toISOString().replace(/[:.]/g, '')}-${w.pid}.txt`);
  let longGapSeen = 0;
  const probeLong = () => {
    const start = now[0];
    // A SQLite call only; a sample of the other budgets still running is waited for (one sample at a time).
    if (sampling || !start || start === longSeen || now[1] !== 1 || Date.now() - start < w.longAfterMs) return;
    if (long.taken >= long.max) {
      longSeen = start;
      parentPort.postMessage({ longSkipped: 'max' });
      return;
    }
    if (!open(long)) {
      // Counted once; sampled when the gap opens, if the call still runs then.
      if (longGapSeen !== start) { longGapSeen = start; parentPort.postMessage({ longSkipped: 'gap' }); }
      return;
    }
    longSeen = start;
    const perfStart = now[2];
    let file: string;
    try {
      fs.mkdirSync(w.dir, { recursive: true });
      file = newFile();
    } catch {
      parentPort.postMessage({ longError: true });
      return;
    }
    // Seen running right before the sampler starts: a call that ended since the tick read its stamp is not sampled.
    if (now[0] !== start) return;
    long.taken += 1;
    long.last = Date.now();
    sampling = true;
    const launchAt = Date.now();
    // Sampled late, once the gap opened: the skip counted for it then is not a call left unsampled.
    const deferred = longGapSeen === start;
    let lastRunningAt = launchAt;
    let endedAt: number | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    const finish = (err: (Error & { signal?: string | null; code?: unknown }) | null) => {
      const exitAt = Date.now();
      if (poll) clearInterval(poll);
      poll = null;
      // The call may have returned since the last poll: then it ended in the sample, not after it.
      if (endedAt === null) { if (now[0] === start) lastRunningAt = exitAt; else endedAt = exitAt; }
      let top: unknown = [];
      let sampleStartAt: number | null = null;
      let stacks: number | null = null;
      let report = false;
      let error: string | undefined;
      try {
        const text = fs.readFileSync(file, 'utf8') as string;
        report = true;
        top = parse(text);
        sampleStartAt = reportStart(text);
        stacks = mainStacks(text);
      } catch {
        // Fixed words: the sampler's own message would carry the file's path.
        error = typeof err?.code === 'string' ? 'sampler did not start' : 'no report';
      }
      try { dropOld(); } catch { /* the next sample drops them */ }
      sampling = false;
      parentPort.postMessage({
        long: true, perfStart, callStartAt: start, launchAt, sampleStartAt, lastRunningAt, endedAt, exitAt, top, stacks, report,
        intervalMs: w.longIntervalMs, deferred,
        file: nodePath.basename(file), ...(error ? { error } : {}),
        ...(err?.signal ? { signal: String(err.signal) } : {}), ...(typeof err?.code === 'number' ? { exitCode: err.code } : {}),
      });
    };
    try {
      const child = execFile(w.bin, [String(w.pid), String(w.longSeconds), String(w.longIntervalMs), '-mayDie', '-file', file],
        { timeout: (w.longSeconds + 15) * 1000, killSignal: 'SIGKILL' }, (err: Error | null) => finish(err));
      // Stop the sample when the call returns: the stacks after it would be of the idle loop. Until the
      // sampler exits: it counts its run from its first stack, after an attach whose length is not known
      // here, and a signal that lands while it symbolicates changes nothing (read on the Mac).
      poll = setInterval(() => {
        const at = Date.now();
        if (now[0] === start) { lastRunningAt = at; return; }
        endedAt = at;
        if (poll) clearInterval(poll);
        poll = null;
        try { child.kill('SIGINT'); } catch { /* it has exited already */ }
      }, w.longPollMs);
    } catch (e) {
      finish(e as Error);
    }
  };
  function probeShort(): void {
    const start = now[0];
    const perfStart = now[2];
    if (sampling || !start || start === seen || Date.now() - start < w.afterMs) return;
    seen = start;
    const kind = now[1] === 2 ? 'spawn' : 'sqlite';
    const write = now[1] === 1 && now[3] === 1;
    const budget = write && open(writes) ? writes : open(shared) ? shared : null;
    if (!budget) {
      parentPort.postMessage({ skipped: shared.taken >= shared.max ? 'max' : 'gap', kind, write });
      return;
    }
    budget.taken += 1;
    budget.last = Date.now();
    sampling = true;
    const heldMs = Date.now() - start;
    const done = (file: string | null, error?: string) => {
      let top: unknown = [];
      let sampleStartAt: number | null = null;
      try {
        if (file && !error) {
          const text = fs.readFileSync(file, 'utf8') as string;
          top = parse(text);
          sampleStartAt = reportStart(text);
        }
        const kept = (fs.readdirSync(w.dir) as string[]).filter((f) => f.startsWith('sample-')).sort();
        for (const f of kept.slice(0, Math.max(0, kept.length - w.keep))) fs.rmSync(nodePath.join(w.dir, f), { force: true });
      } catch (e) {
        error ??= String((e as Error)?.message ?? e);
      }
      sampling = false;
      parentPort.postMessage({ perfStart, kind, budget: budget.name, heldMs, file, top, error, callStartAt: start, sampleStartAt });
    };
    try {
      fs.mkdirSync(w.dir, { recursive: true });
      const file = nodePath.join(w.dir, `sample-${new Date().toISOString().replace(/[:.]/g, '')}-${w.pid}.txt`);
      execFile(w.bin, [String(w.pid), String(w.seconds), '-mayDie', '-file', file], { timeout: (w.seconds + 15) * 1000 },
        (err: Error | null) => done(file, err ? String(err.message ?? err) : undefined));
    } catch (e) {
      done(null, String((e as Error)?.message ?? e));
    }
  }
  setInterval(() => {
    probeShort();
    probeLong();
  }, 50);
  // The watcher is armed: slowCallSamplerOnline resolves on this, not on the thread's start.
  parentPort.postMessage({ ready: true });
}

let watcher: Worker | null = null;
let watcherOnline: Promise<void> = Promise.resolve();
/** Resolves the current watcherOnline (a stop before the watcher armed would leave it pending). */
let resolveOnline: () => void = () => {};
const skipped = { gap: 0, max: 0, writes: 0 };
/** Slow calls the watcher saw but did not sample (the shared budget's gap or per-boot cap; `writes`: those that may write, past both budgets). */
export function slowCallSamplerSkips(): Readonly<typeof skipped> { return { ...skipped }; }
const longSkipped = { gap: 0, max: 0 };
/** Long calls the probe saw but did not sample at once: its own gap (sampled later if it still ran when the gap opened) or its per-boot cap. */
export function longCallProbeSkips(): Readonly<typeof longSkipped> { return { ...longSkipped }; }
/** The same, since the last long-call line (that line carries them). */
const longSkippedSinceLine = { gap: 0, max: 0 };

export interface SlowCallSamplerOptions {
  dir?: string;
  afterMs?: number;
  gapMs?: number;
  /** The sampler program (tests pass a stand-in). */
  bin?: string;
  platform?: NodeJS.Platform;
  max?: number;
  /** The write budget (WRITE_SAMPLE_GAP_MS, WRITE_SAMPLE_MAX). */
  writeGapMs?: number;
  writeMax?: number;
  /** The long-call probe (LONG_CALL_AFTER_MS, LONG_CALL_GAP_MS, LONG_CALL_MAX). */
  longAfterMs?: number;
  longGapMs?: number;
  longMax?: number;
  /** The long-call sampler's run (s; LONG_CALL_SAMPLE_SECONDS); tests pass a short one. */
  longSeconds?: number;
}

interface ShortSampleMessage {
  skipped?: 'gap' | 'max'; write?: boolean; perfStart: number; kind: string; budget: string; heldMs: number; file: string | null; top: SampleFrame[]; error?: string;
  callStartAt: number; sampleStartAt: number | null;
}
interface LongSampleMessage extends LongSampleTimes {
  long: true; perfStart: number; top: SampleFrame[]; file: string; error?: string; signal?: string; exitCode?: number; deferred: boolean;
}
type WatcherMessage = ShortSampleMessage | LongSampleMessage | { longSkipped: 'gap' | 'max' } | { longError: true } | { ready: true };

/** The call the ledger kept that began at `perfStart` (the ring keeps the same performance clock), the outer one first. */
function callAt(perfStart: number) {
  return blockingCallsWithin(perfStart, perfStart + 0.5, 8)?.calls.sort((a, b) => b.maxMs - a.maxMs)[0];
}

/**
 * The long-call line: names, ms and counts only. The statement by its first word, never its text, and
 * the report by its file name, never its path.
 */
function logLongSample(m: LongSampleMessage): void {
  // The loop handles this only once the call returned (it ran on this thread), so the ledger has it.
  const call = callAt(m.perfStart);
  const { keepTop, ...v } = longSampleVerdict(m, call?.maxMs);
  // A call sampled once the gap opened was counted as a gap skip when first seen: not a call left unsampled.
  const skips = { gap: Math.max(0, longSkippedSinceLine.gap - (m.deferred ? 1 : 0)), max: longSkippedSinceLine.max };
  longSkippedSinceLine.gap = 0;
  longSkippedSinceLine.max = 0;
  log.web.warn('loop thread sampled in a long call', {
    kind: 'sqlite', budget: 'long', heldMsAtLaunch: Math.round(m.launchAt - m.callStartAt), ...v,
    ...(m.stacks !== null ? { mainStacks: m.stacks } : {}), skippedSinceLastLine: skips, ...(m.deferred ? { deferredByGap: true } : {}),
    ...(call ? {
      statement: statementWord(call.what), callMs: call.maxMs, ...(call.site ? { site: call.site } : {}), ...(call.label ? { label: call.label } : {}),
      ...(call.wait ? { wait: call.wait } : {}),
    } : {}),
    // The frames of a sample begun after its call ended are the idle loop's, not the call's.
    ...(keepTop ? { top: m.top } : {}),
    report: m.file, ...(m.error ? { error: m.error } : {}), ...(m.signal ? { signal: m.signal } : {}), ...(m.exitCode !== undefined ? { exitCode: m.exitCode } : {}),
  });
}

/**
 * Start the watcher thread (idempotent). Returns false where `sample` is not
 * there (any OS but macOS). The ledger must be installed for calls to be seen.
 */
export function startSlowCallSampler(options: SlowCallSamplerOptions = {}): boolean {
  if (watcher) return true;
  if ((options.platform ?? process.platform) !== 'darwin') return false;
  const source = `const parse = ${parseSampleMainThread.toString()};\nconst reportStart = ${sampleReportStart.toString()};\n`
    + `const mainStacks = ${sampleMainThreadStacks.toString()};\n(${watchThread.toString()})(parse, reportStart, mainStacks);`;
  const worker = trackWorker('slow-call-sampler', new Worker(source, {
    eval: true,
    workerData: {
      buffer: currentCallBuffer(), pid: process.pid, dir: options.dir ?? path.join(LOG_DIR, 'stall-samples'),
      afterMs: options.afterMs ?? SAMPLE_AFTER_MS, gapMs: options.gapMs ?? SAMPLE_GAP_MS,
      seconds: SAMPLE_SECONDS, keep: SAMPLE_KEEP, bin: options.bin ?? '/usr/bin/sample', max: options.max ?? SAMPLE_MAX,
      writeGapMs: options.writeGapMs ?? WRITE_SAMPLE_GAP_MS, writeMax: options.writeMax ?? WRITE_SAMPLE_MAX,
      longAfterMs: options.longAfterMs ?? LONG_CALL_AFTER_MS, longGapMs: options.longGapMs ?? LONG_CALL_GAP_MS,
      longMax: options.longMax ?? LONG_CALL_MAX, longSeconds: options.longSeconds ?? LONG_CALL_SAMPLE_SECONDS, longIntervalMs: LONG_CALL_SAMPLE_INTERVAL_MS,
      longPollMs: LONG_CALL_POLL_MS,
    },
  }));
  worker.unref();
  let armed: () => void = () => {};
  watcherOnline = new Promise<void>((resolve) => { armed = resolve; worker.once('error', () => resolve()); });
  resolveOnline = armed;
  worker.on('message', (msg: WatcherMessage) => {
    // A stopped watcher's messages still queued are not this watcher's: they would count into its tallies.
    if (watcher !== worker) return;
    if ('ready' in msg) { armed(); return; }
    if ('longSkipped' in msg) { longSkipped[msg.longSkipped] += 1; longSkippedSinceLine[msg.longSkipped] += 1; return; }
    if ('longError' in msg) { log.web.warn('the long-call probe could not start a sample', { error: 'no sample dir' }); return; }
    if ('long' in msg) { logLongSample(msg); return; }
    const m = msg;
    if (m.skipped) { skipped[m.skipped] += 1; if (m.write) skipped.writes += 1; return; }
    // The call that began at the stamped start (the ring keeps the same performance clock), the outer one first.
    const call = callAt(m.perfStart);
    // A call that ended before its sampler started left the idle loop's frames, not its own (2026-12-18).
    const endedBefore = endedBeforeSamplerStart(call?.maxMs, m.heldMs, m.callStartAt, m.sampleStartAt);
    log.web.warn('loop thread sampled in a slow call', {
      kind: m.kind, budget: m.budget, heldMsAtSample: m.heldMs,
      ...(call ? {
        call: call.what, callMs: call.maxMs, ...(call.site ? { site: call.site } : {}), ...(call.label ? { label: call.label } : {}),
        ...(call.store ? { store: call.store } : {}), ...(call.otherCopy ? { otherCopy: true } : {}), ...(call.wait ? { wait: call.wait } : {}),
      } : {}),
      ...(endedBefore ? { callEndedBeforeSamplerStart: true } : { top: m.top, ...(m.kind === 'sqlite' && topOutsideSqlite(m.top) ? { topOutsideSqlite: true } : {}) }),
      file: m.file, ...(m.error ? { error: m.error } : {}),
    });
  });
  worker.on('error', (err) => log.web.warn('the stack sampler stopped', { error: String(err) }));
  watcher = worker;
  return true;
}

/** Resolves once the watcher thread has armed its check (tests: a call made before it is not seen). */
export function slowCallSamplerOnline(): Promise<void> { return watcherOnline; }

/** Tests: stop the watcher thread. */
export async function _stopSlowCallSamplerForTesting(): Promise<void> {
  const w = watcher;
  watcher = null;
  resolveOnline();
  resolveOnline = () => {};
  watcherOnline = Promise.resolve();
  skipped.gap = 0;
  skipped.max = 0;
  skipped.writes = 0;
  longSkipped.gap = 0;
  longSkipped.max = 0;
  longSkippedSinceLine.gap = 0;
  longSkippedSinceLine.max = 0;
  if (w) await w.terminate();
}
