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
 * call`, says how long the call had run when the sample began (heldMsAtSampleStart, from the report's
 * own Date/Time when it has one) and whether the call still ran in it (callRunning). A sample that
 * began after its call ended holds the idle loop, not the call (that 163 ms sample: begun at 172 ms,
 * top frame kevent64), so its frames are never logged as the call's. It waits for a sample of the other
 * budgets that is still running, and the line's heldMsAtSampleStart then says how late it began.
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
const LONG_CALL_POLL_MS = 5;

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
 * When the sampler began, from its report's `Date/Time:` line ("2026-12-15 07:02:57.409 -0800"), in
 * Date.now() ms; null when the report has none. Runs on the watcher thread too, so it uses nothing
 * outside itself.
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

/** What the watcher saw of one long-call sample, every time a Date.now() ms. */
export interface LongSampleTimes {
  /** The call's start (the shared stamp). */
  callStartAt: number;
  /** When the sampler was started; the call was seen running right before. */
  launchAt: number;
  /** When the sampler began, from its report (sampleReportStart); null when the report did not say. */
  sampleStartAt: number | null;
  /** The last time the watcher saw the call still running. */
  lastRunningAt: number;
  /** The first time the watcher saw the call ended; null when it still ran when the sampler exited. */
  endedAt: number | null;
  /** When the sampler exited. */
  exitAt: number;
}

export type LongCallRunning = 'throughout' | 'until stopped' | 'ended before sample';

export interface LongSampleVerdict {
  /** How long the call had run when the sample began (ms). */
  heldMsAtSampleStart: number;
  /** Where the sample's start came from: its report's Date/Time, else the sampler's launch. */
  sampleStartFrom: 'report' | 'launch';
  /**
   * throughout: the call still ran when the sampler exited (the call is longer than the sample);
   * until stopped: the call ran when the sample began and returned in it (the sampler was stopped then);
   * ended before sample: the call may have returned before the sample began, so its stacks are of
   * whatever the thread did next (the idle loop), not of the call.
   */
  callRunning: LongCallRunning;
  /** How long the call ran inside the sample (ms). */
  callMsInSample: number;
  /** How long the sample ran (ms). */
  sampleMs: number;
  /** From the call's end seen to the sampler's exit (ms): how long the stop took; only when the call ended. */
  stopMs?: number;
}

/**
 * Judge one long-call sample. `callMs` is the call's own length from the ledger, when it has ended:
 * a call shorter than the time it had run at the sample's start ended before the sample began, whatever
 * the watcher saw (2026-12-18: a sample begun at 172 ms of a 163 ms call caught kevent64, the idle
 * loop). The watcher's own view counts too: a call it last saw running before the sample's start may
 * have ended in between.
 */
export function longSampleVerdict(t: LongSampleTimes, callMs?: number): LongSampleVerdict {
  const fromReport = t.sampleStartAt !== null && t.sampleStartAt >= t.launchAt;
  const sampleStart = fromReport ? t.sampleStartAt! : t.launchAt;
  const held = sampleStart - t.callStartAt;
  let callRunning: LongCallRunning = t.endedAt === null ? 'throughout' : 'until stopped';
  if ((t.endedAt !== null && t.lastRunningAt < sampleStart) || (callMs !== undefined && callMs < held)) callRunning = 'ended before sample';
  const runningUntil = t.endedAt === null ? t.exitAt : t.lastRunningAt;
  return {
    heldMsAtSampleStart: Math.round(held),
    sampleStartFrom: fromReport ? 'report' : 'launch',
    callRunning,
    callMsInSample: callRunning === 'ended before sample' ? 0 : Math.max(0, Math.round(runningUntil - sampleStart)),
    sampleMs: Math.max(0, Math.round(t.exitAt - sampleStart)),
    ...(t.endedAt !== null ? { stopMs: Math.max(0, Math.round(t.exitAt - t.endedAt)) } : {}),
  };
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
  const probeLong = () => {
    const start = now[0];
    // A SQLite call only; a sample of the other budgets still running is waited for (one sample at a time).
    if (sampling || !start || start === longSeen || now[1] !== 1 || Date.now() - start < w.longAfterMs) return;
    longSeen = start;
    if (!open(long)) {
      parentPort.postMessage({ longSkipped: long.taken >= long.max ? 'max' : 'gap' });
      return;
    }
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
      let error: string | undefined;
      try {
        const text = fs.readFileSync(file, 'utf8') as string;
        top = parse(text);
        sampleStartAt = reportStart(text);
        stacks = mainStacks(text);
      } catch {
        // A fixed word: the sampler's own message would carry the file's path.
        error = 'no report';
      }
      try { dropOld(); } catch { /* the next sample drops them */ }
      sampling = false;
      parentPort.postMessage({
        long: true, perfStart, callStartAt: start, launchAt, sampleStartAt, lastRunningAt, endedAt, exitAt, top, stacks,
        file: nodePath.basename(file), ...(error ? { error } : {}),
        ...(err?.signal ? { signal: String(err.signal) } : {}), ...(typeof err?.code === 'number' ? { exitCode: err.code } : {}),
      });
    };
    try {
      const child = execFile(w.bin, [String(w.pid), String(w.longSeconds), String(w.longIntervalMs), '-mayDie', '-file', file],
        { timeout: (w.longSeconds + 15) * 1000 }, (err: Error | null) => finish(err));
      // Stop the sample when the call returns: the stacks after it would be of the idle loop.
      poll = setInterval(() => {
        if (now[0] === start) { lastRunningAt = Date.now(); return; }
        endedAt = Date.now();
        if (poll) clearInterval(poll);
        poll = null;
        try { child.kill('SIGINT'); } catch { /* it has exited already */ }
      }, w.longPollMs);
    } catch {
      finish(null);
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
      try {
        if (file && !error) top = parse(fs.readFileSync(file, 'utf8'));
        const kept = (fs.readdirSync(w.dir) as string[]).filter((f) => f.startsWith('sample-')).sort();
        for (const f of kept.slice(0, Math.max(0, kept.length - w.keep))) fs.rmSync(nodePath.join(w.dir, f), { force: true });
      } catch (e) {
        error ??= String((e as Error)?.message ?? e);
      }
      sampling = false;
      parentPort.postMessage({ perfStart, kind, budget: budget.name, heldMs, file, top, error });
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
}

let watcher: Worker | null = null;
let watcherOnline: Promise<void> = Promise.resolve();
const skipped = { gap: 0, max: 0, writes: 0 };
/** Slow calls the watcher saw but did not sample (the shared budget's gap or per-boot cap; `writes`: those that may write, past both budgets). */
export function slowCallSamplerSkips(): Readonly<typeof skipped> { return { ...skipped }; }
const longSkipped = { gap: 0, max: 0 };
/** Long calls the probe saw but did not sample: its own gap or its per-boot cap. */
export function longCallProbeSkips(): Readonly<typeof longSkipped> { return { ...longSkipped }; }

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
}

interface ShortSampleMessage { skipped?: 'gap' | 'max'; write?: boolean; perfStart: number; kind: string; budget: string; heldMs: number; file: string | null; top: SampleFrame[]; error?: string }
interface LongSampleMessage extends LongSampleTimes {
  long: true; perfStart: number; top: SampleFrame[]; stacks: number | null; file: string; error?: string; signal?: string; exitCode?: number;
}
type WatcherMessage = ShortSampleMessage | LongSampleMessage | { longSkipped: 'gap' | 'max' } | { longError: true };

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
  const v = longSampleVerdict(m, call?.maxMs);
  log.web.warn('loop thread sampled in a long call', {
    kind: 'sqlite', budget: 'long', heldMsAtLaunch: Math.round(m.launchAt - m.callStartAt), ...v,
    ...(m.stacks !== null ? { mainStacks: m.stacks } : {}),
    ...(call ? {
      statement: statementWord(call.what), callMs: call.maxMs, ...(call.site ? { site: call.site } : {}), ...(call.label ? { label: call.label } : {}),
      ...(call.wait ? { wait: call.wait } : {}),
    } : {}),
    // The frames of a sample begun after its call ended are the idle loop's, not the call's.
    ...(v.callRunning !== 'ended before sample' ? { top: m.top } : {}),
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
      longMax: options.longMax ?? LONG_CALL_MAX, longSeconds: LONG_CALL_SAMPLE_SECONDS, longIntervalMs: LONG_CALL_SAMPLE_INTERVAL_MS,
      longPollMs: LONG_CALL_POLL_MS,
    },
  }));
  worker.unref();
  watcherOnline = new Promise<void>((resolve) => { worker.once('online', () => resolve()); worker.once('error', () => resolve()); });
  worker.on('message', (msg: WatcherMessage) => {
    if ('longSkipped' in msg) { longSkipped[msg.longSkipped] += 1; return; }
    if ('longError' in msg) { log.web.warn('the long-call probe could not start a sample', { error: 'no sample dir' }); return; }
    if ('long' in msg) { logLongSample(msg); return; }
    const m = msg;
    if (m.skipped) { skipped[m.skipped] += 1; if (m.write) skipped.writes += 1; return; }
    // The call that began at the stamped start (the ring keeps the same performance clock), the outer one first.
    const call = callAt(m.perfStart);
    log.web.warn('loop thread sampled in a slow call', {
      kind: m.kind, budget: m.budget, heldMsAtSample: m.heldMs,
      ...(call ? {
        call: call.what, callMs: call.maxMs, ...(call.site ? { site: call.site } : {}), ...(call.label ? { label: call.label } : {}),
        ...(call.store ? { store: call.store } : {}), ...(call.otherCopy ? { otherCopy: true } : {}), ...(call.wait ? { wait: call.wait } : {}),
      } : {}),
      top: m.top, file: m.file, ...(m.error ? { error: m.error } : {}),
    });
  });
  worker.on('error', (err) => log.web.warn('the stack sampler stopped', { error: String(err) }));
  watcher = worker;
  return true;
}

/** Resolves once the watcher thread runs (tests: a call made before it is not seen). */
export function slowCallSamplerOnline(): Promise<void> { return watcherOnline; }

/** Tests: stop the watcher thread. */
export async function _stopSlowCallSamplerForTesting(): Promise<void> {
  const w = watcher;
  watcher = null;
  watcherOnline = Promise.resolve();
  skipped.gap = 0;
  skipped.max = 0;
  skipped.writes = 0;
  longSkipped.gap = 0;
  longSkipped.max = 0;
  if (w) await w.terminate();
}
