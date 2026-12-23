/**
 * What kind of work grew the process's memory: requests, copy rounds, host messages, the status
 * pass, interval passes and bus handlers run under a short label here, and the `memory burst` line
 * (memory-ledger.ts) carries the labels that grew most in the last minute. 2026-12-23: the server
 * climbed 913 MB in 8 s and gave it back by itself (short-lived garbage), 28 copy rounds and 16 task
 * rounds ran in those seconds, and the line could only name bus handlers (bus-handler-memory.ts).
 *
 * How growth is given out. The process footprint is read (footprint.ts, the same reading the burst
 * and the bus handlers go by) at most once per READ_EVERY_MS, when some work starts, waits or ends.
 * What it rose since the reading before goes to the work that used the loop thread's CPU meanwhile,
 * by its share of it:
 *  - `own`: a synchronous stretch of the work itself (Work.run up to its first await: a request's
 *    handler, its answer's JSON, a host's frame). Nothing else ran on the loop in it.
 *  - `mixed` (written `~`): between those stretches, shared evenly by every work open and not
 *    waiting. Other work runs across an await, so read a `~` figure as "was busy then", as a bus
 *    handler's row is read. Work waiting on another machine or
 *    on this server's own API (remote-wait.ts), a round whose own
 *    kind runs (meteredStep), and a feed or long poll held open take no share. What allocates after
 *    an await is hidden among many open at once: equal `~` shares say so, `cut` says how many labels
 *    are past the eight, and the burst's CPU profile names the function.
 *  - `unnamed`: nothing under a label was open (a raw timer), or more grew than the loop could have
 *    made in the CPU it used (LOOP_MB_PER_MS): a worker thread's or the thread pool's.
 * Work that runs on beside its own call to another machine (Promise.all) counts as waiting: that part
 * goes to whatever else is open.
 * Only rises count: what a collection gives back is taken from nobody, so the rows add up to the
 * growth made in the window, often more than the net climb.
 *
 * Cost, measured 2026-12-23 on Linux as the loop thread's CPU: a reading 16 microseconds (about 20 on
 * macOS), at most one per READ_EVERY_MS, so 0.2% of a saturated loop; a host's frame 1 microsecond; a
 * request about 20 in all, 2% of the cheapest one (GET /api/health, 0.9 ms) and lost in the noise of any
 * other. Nothing here waits, allocates per byte or walks anything but the open work.
 *
 * Off until the server starts it beside the burst probe: a CLI or a test runs its work bare.
 */

import { memoryReadingBytes } from './footprint.js';
import { registerBurstContext, registerSampleNote } from './memory-ledger.js';
import { readLoopCpuUs } from '../stall-recorder-hold.js';
import { currentRemoteWaitWatcher, runUnderRemoteWaitWatcher, type RemoteWaitWatcher } from '../remote-wait.js';

export const READ_EVERY_MS = 10;
/** The burst line looks back this long, in buckets of BUCKET_MS. */
export const WORK_WINDOW_MS = 60_000;
const BUCKET_MS = 10_000;
/** Labels kept per table; one past it is counted as `other` (a label is a template or a kind, never an id). */
const MAX_LABELS = 300;
export const BURST_WORK_ROWS = 8;
const SAMPLE_WORK_ROWS = 5;
/** A row on a log line is cut at this many characters: eight rows stay under about 1 KB. */
export const WORK_ROW_MAX_CHARS = 120;
const SHORT_US = 1_000;
/** The most a millisecond of the loop can add to the footprint (fresh pages are filled at under 10 GB/s). */
const LOOP_MB_PER_MS = 10;
const BETWEEN_US = 100;
const MB = 1048576;

interface Growth { runs: number; own: number; mixed: number; ms: number }
interface Table { at: number; rows: Map<string, Growth>; unnamed: number }

export interface WorkRow { label: string; runs: number; open: number; ownMb: number; mixedMb: number; ms: number }

/** One piece of labelled work. `run` measures a synchronous stretch and names every await under it. */
export interface Work {
  run<T>(fn: () => T): T;
  /** Held open with nothing to do (a feed, a long poll): takes no mixed share from now on. */
  rest(): void;
  end(): void;
}

const BARE: Work = { run: (fn) => fn(), rest() {}, end() {} };

class OpenWork implements Work, RemoteWaitWatcher {
  readonly startedAt = clock.mono();
  waits = 0;
  resting = false;
  ended = false;
  /** Loop CPU since the last reading: in its own stretches, and its share of the mixed time. */
  ownUs = 0;
  mixedUs = 0;
  constructor(private name: string | (() => string), public parent: OpenWork | null) {}

  label(): string {
    if (typeof this.name === 'string') return this.name;
    try { return this.name(); } catch { return 'unreadable'; }
  }

  run<T>(fn: () => T): T {
    if (this.ended || stretches.at(-1) === this) return fn();
    mark(() => { stretches.push(this); });
    try {
      return runUnderRemoteWaitWatcher(this, fn);
    } finally {
      mark(() => { stretches.pop(); });
    }
  }

  waitBegan(): void { mark(() => { this.waits++; busy = null; }); }
  waitEnded(): void { mark(() => { this.waits--; busy = null; }); }
  rest(): void { if (!this.resting) mark(() => { this.resting = true; busy = null; }); }

  end(): void { if (!this.ended) mark(() => this.close()); }

  close(): void {
    this.ended = true;
    if (open.delete(this)) busy = null;
    const ms = clock.mono() - this.startedAt;
    // Whatever was started inside this work keeps it in its async context: only the label stays, never
    // the request or the frame its closure reads it from, nor the work above it.
    this.name = this.label();
    this.parent = null;
    for (const t of [bucketNow(), sinceSample]) { const r = rowOf(t, this.name); r.runs++; r.ms += ms; }
  }
}

const clock = { mono: (): number => performance.now(), cpuUs: readLoopCpuUs, bytes: memoryReadingBytes };
let on = false;
const open = new Set<OpenWork>();
/** The synchronous stretches running now, innermost last. */
const stretches: OpenWork[] = [];
/** The open work that is running its own code, or null when that changed. */
let busy: OpenWork[] | null = null;
/** Work that used CPU since the last reading. */
const used = new Set<OpenWork>();
let unnamedUs = 0;
/** Loop time between stretches not shared yet: shared once it is BETWEEN_US, so a mark seldom walks the open work. */
let betweenUs = 0;
let lastMarkAt = 0;
let lastCpuUs = 0;
/** Loop time given out since the CPU clock was last asked. */
let givenUs = 0;
let lastRead = { at: 0, bytes: 0 };
let buckets: Table[] = [];
let sinceSample: Table = { at: 0, rows: new Map(), unnamed: 0 };

function rowOf(t: Table, label: string): Growth {
  let r = t.rows.get(label);
  if (!r) {
    const key = t.rows.size >= MAX_LABELS ? 'other' : label;
    r = t.rows.get(key);
    if (!r) t.rows.set(key, (r = { runs: 0, own: 0, mixed: 0, ms: 0 }));
  }
  return r;
}

function bucketNow(): Table {
  const at = clock.mono();
  const last = buckets.at(-1);
  if (last && at - last.at < BUCKET_MS) return last;
  const fresh: Table = { at, rows: new Map(), unnamed: 0 };
  buckets = [...buckets.filter((b) => at - b.at < WORK_WINDOW_MS + BUCKET_MS), fresh];
  return fresh;
}

/** Open work that runs its own code: not resting, not waiting on another machine or on a step of its own. */
function busyNow(): OpenWork[] {
  if (busy) return busy;
  busy = [];
  let parents: Set<OpenWork> | null = null;
  for (const w of open) {
    // A round awaits its step, also while the step waits on a host.
    if (w.parent) (parents ??= new Set()).add(w.parent);
    if (!w.resting && w.waits <= 0) busy.push(w);
  }
  return parents ? (busy = busy.filter((w) => !parents.has(w))) : busy;
}

/**
 * The loop CPU since the last mark, in microseconds. For under a millisecond the wall time stands for
 * it; only a longer one, which may be the loop asleep or put off the CPU, asks the thread's CPU clock
 * (0.9 microseconds, the dear part of a mark), less what was given out since it was last asked. That
 * is never over a millisecond, so short sleeps counted as work cannot cancel a long gap's own.
 */
function usedUs(): number {
  const at = clock.mono();
  const wall = Math.max(0, (at - lastMarkAt) * 1000);
  lastMarkAt = at;
  if (wall < SHORT_US) {
    givenUs += wall;
    if (givenUs >= SHORT_US) { lastCpuUs = clock.cpuUs(); givenUs = 0; }
    return wall;
  }
  const cpu = clock.cpuUs();
  const us = Math.min(wall, Math.max(0, cpu - lastCpuUs - givenUs));
  lastCpuUs = cpu;
  givenUs = 0;
  return us;
}

/** Give the loop CPU since the last mark to what ran, then apply `change`. Never throws into the work. */
function mark(change?: () => void, readNow = false): void {
  try {
    if (on) {
      const top = stretches.length > 0 ? stretches[stretches.length - 1] : undefined;
      const us = usedUs();
      if (!top) betweenUs += us;
      else if (us > 0) { top.ownUs += us; used.add(top); }
      const due = readNow || lastMarkAt - lastRead.at >= READ_EVERY_MS;
      if (betweenUs >= BETWEEN_US || (due && betweenUs > 0)) shareBetween();
      if (due) read();
    }
  } catch { /* a measurement lost, nothing else */ }
  change?.();
}

/** The time between stretches, to the work open and busy then. */
function shareBetween(): void {
  const b = busyNow();
  for (const w of b) { w.mixedUs += betweenUs / b.length; used.add(w); }
  if (b.length === 0) unnamedUs += betweenUs;
  betweenUs = 0;
}

/** Read the footprint and share what it rose among the work that ran since the last reading. */
function read(): void {
  const bytes = clock.bytes();
  const rose = bytes - lastRead.bytes;
  lastRead = { at: clock.mono(), bytes };
  let total = unnamedUs;
  for (const w of used) total += w.ownUs + w.mixedUs;
  // What the loop had no time to make came from off it, whoever ran for a moment meanwhile.
  const grown = Math.min(rose, (total / 1000) * LOOP_MB_PER_MS * MB);
  if (rose > 0) {
    for (const t of [bucketNow(), sinceSample]) {
      t.unnamed += rose - grown;
      if (total > 0) {
        t.unnamed += (grown * unnamedUs) / total;
        for (const w of used) {
          const r = rowOf(t, w.label());
          r.own += (grown * w.ownUs) / total;
          r.mixed += (grown * w.mixedUs) / total;
        }
      }
    }
  }
  for (const w of used) { w.ownUs = 0; w.mixedUs = 0; }
  used.clear();
  unnamedUs = 0;
}

/** Open labelled work the caller ends; `meteredWork` where one call is the whole of it. */
export function openWork(label: string | (() => string)): Work {
  if (!on) return BARE;
  const w = new OpenWork(label, null);
  mark(() => { open.add(w); busy = null; });
  return w;
}

/**
 * Run `fn` as labelled work: until it returns, or until its promise settles. Answers what `fn`
 * answers; a promise as one that settles the same way (never two: a rejection nobody takes is
 * still reported once, as `fn`'s own would be).
 */
export function meteredWork<T>(label: string | (() => string), fn: () => T): T {
  return on ? metered(new OpenWork(label, null), fn) : fn();
}

/** A part of the labelled work running now, which awaits it: the part takes the shares, not both (a round's one kind). */
export function meteredStep<T>(label: string, fn: () => T): T {
  if (!on) return fn();
  const above = currentRemoteWaitWatcher();
  return metered(new OpenWork(label, above instanceof OpenWork && !above.ended ? above : null), fn);
}

/** Two marks for work that returns at once (a host's frame, hundreds a second), three with an await. */
function metered<T>(w: OpenWork, fn: () => T): T {
  mark(() => { stretches.push(w); });
  let out: T;
  let later = false;
  try {
    out = runUnderRemoteWaitWatcher(w, fn);
    later = out instanceof Promise;
  } finally {
    mark(() => { stretches.pop(); if (later) { open.add(w); busy = null; } else w.close(); });
  }
  if (!later) return out;
  return (out as unknown as Promise<unknown>).then((v) => { w.end(); return v; }, (err: unknown) => { w.end(); throw err; }) as unknown as T;
}

/** The last minute's labels, the most growth first, and what grew under no label. */
export function recentWork(): { rows: WorkRow[]; grownMb: number; unnamedMb: number } {
  mark(undefined, true);
  const now = clock.mono();
  const by = new Map<string, WorkRow>();
  const row = (label: string): WorkRow => {
    let r = by.get(label);
    if (!r) by.set(label, (r = { label, runs: 0, open: 0, ownMb: 0, mixedMb: 0, ms: 0 }));
    return r;
  };
  let unnamed = 0;
  for (const b of buckets) {
    if (now - b.at > WORK_WINDOW_MS) continue;
    unnamed += b.unnamed;
    for (const [label, g] of b.rows) {
      const r = row(label);
      r.runs += g.runs; r.ownMb += g.own / MB; r.mixedMb += g.mixed / MB; r.ms += g.ms;
    }
  }
  for (const w of open) if (!w.resting) { const r = row(w.label()); r.open++; r.ms += now - w.startedAt; }
  const rows = [...by.values()].sort((a, b) => b.ownMb + b.mixedMb - (a.ownMb + a.mixedMb));
  const unnamedMb = unnamed / MB;
  return { rows, unnamedMb, grownMb: rows.reduce((n, r) => n + r.ownMb + r.mixedMb, unnamedMb) };
}

/** `GET /api/tasks x3 +410MB ~+22MB 900ms`: runs ended (`+1 open` still running), own growth, mixed growth, time. */
export function workRowText(r: WorkRow): string {
  const mixed = Math.round(r.mixedMb);
  const tail = ` x${r.runs}${r.open ? ` +${r.open} open` : ''} +${Math.round(r.ownMb)}MB${mixed ? ` ~+${mixed}MB` : ''} ${Math.round(r.ms)}ms`;
  return r.label.slice(0, WORK_ROW_MAX_CHARS - tail.length) + tail;
}

/** The burst line's `work`. */
export function burstWork(): { grownMb: number; unnamedMb: number; top: string[]; cut?: string } {
  const { rows, grownMb, unnamedMb } = recentWork();
  const grew = rows.filter((r) => r.ownMb + r.mixedMb >= 1);
  const cut = grew.slice(BURST_WORK_ROWS);
  return {
    grownMb: Math.round(grownMb), unnamedMb: Math.round(unnamedMb),
    top: grew.slice(0, BURST_WORK_ROWS).map(workRowText),
    ...(cut.length ? { cut: `${cut.length} more, +${Math.round(cut.reduce((n, r) => n + r.ownMb + r.mixedMb, 0))}MB` } : {}),
  };
}

/** The sample line's `work`: what grew since the last sample, by label (`own+mixed` MB), then starts over. */
export function takeWorkSample(): string {
  mark(undefined, true);
  const t = sinceSample;
  sinceSample = { at: clock.mono(), rows: new Map(), unnamed: 0 };
  const rows = [...t.rows].sort((a, b) => b[1].own + b[1].mixed - (a[1].own + a[1].mixed));
  const whole = rows.reduce((n, [, g]) => n + g.own + g.mixed, t.unnamed);
  const top = rows.slice(0, SAMPLE_WORK_ROWS).map(([label, g]) => `${label.slice(0, 60)}=${Math.round(g.own / MB)}+~${Math.round(g.mixed / MB)}`);
  return [`grown=${Math.round(whole / MB)}MB unnamed=${Math.round(t.unnamed / MB)}`, ...top].join('; ');
}

/** Start measuring, and put the labels on the burst and sample lines; returns its stop. `given`: a test's clocks and memory. */
export function startWorkMeter(given: Partial<typeof clock> = {}): () => void {
  if (process.env.WALNUT_MEMORY_PROBE === '0') return () => {};
  Object.assign(clock, { mono: () => performance.now(), cpuUs: readLoopCpuUs, bytes: memoryReadingBytes }, given);
  on = true;
  open.clear(); used.clear(); stretches.length = 0; buckets = []; busy = null; unnamedUs = 0; betweenUs = 0;
  lastCpuUs = clock.cpuUs(); lastMarkAt = clock.mono(); givenUs = 0;
  lastRead = { at: clock.mono(), bytes: clock.bytes() };
  sinceSample = { at: lastRead.at, rows: new Map(), unnamed: 0 };
  const off = [registerBurstContext('work', burstWork), registerSampleNote('work', takeWorkSample)];
  return () => { on = false; open.clear(); used.clear(); busy = null; for (const f of off) f(); };
}
