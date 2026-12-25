/**
 * Blocking-call ledger: the synchronous calls that held the loop thread, so a
 * probe-late line (event-loop-monitor.ts) names what ran in its hold.
 *
 * The probe says THAT the loop was held; the stall recorder keeps a CPU profile
 * only for long holds. A hold of 0.3 to 1.5 s left nothing that named code
 * (2026-11-18 19:14: four holds of 279 to 632 ms in 15 s, every request about
 * 1.5 s slow, no profile). The kept profiles of longer holds said where the
 * thread sat: a synchronous SQLite write (3 of 5 holds, 2.1 to 2.4 s in one
 * INSERT), child_process spawn (6 to 21%), a synchronous module load.
 *
 * Two kinds of call are timed at their one choke point each:
 *  - `sqlite`: every statement and transaction through src/lib/sqlite.ts
 *    (the observer installed by installBlockingCallTiming);
 *  - `spawn`: the synchronous part of every asynchronous child process start
 *    (ChildProcess.prototype.spawn, which spawn, execFile, exec and fork all go
 *    through). Not timed: spawnSync, execSync, execFileSync and Bun.spawn,
 *    which do not pass there; a hold in one of those shows in the CPU profile.
 * A third kind, `runtime`, is what Walnut asks of the runtime on the loop itself (a
 * full collection, a heap walk), timed where it asks (runtime-calls.ts).
 * A call of BLOCKING_MIN_MS or more goes into a ring with its caller (the stack
 * at its end is still the caller's; reading it costs tens of microseconds, under
 * 1% of such a call). Callers used to be kept from 100 ms only, and 348
 * transactions of 20 to 100 ms in a day's stalls (25 s) named none (2026-11-25).
 * A kept call also keeps the store it ran on (the database file's name), whether
 * it came through another copy of src/lib/sqlite.ts (a plugin bundle's), and the
 * label of the section it ran in (enterCallLabel: session-db's write sections).
 * The label is the caller's name where the stack has none: bun drops the frame of
 * a call in tail position, so a session transaction read `runLocked < (anonymous)`.
 * The outermost SQLite calls shorter than BLOCKING_MIN_MS are counted per store
 * in 100 ms buckets (shortSqliteWithin): a hold made of hundreds of them named no
 * call at all.
 * Cost per call: two performance.now() reads (about 25 ns each); a write also
 * reads its thread CPU and the process context switches (about 1.3 us). What the
 * store, label and short-call count add, timed alone on bun 1.4.4 (2026-12-18, a
 * Linux dev container): the short call's count 40 to 55 ns, a labelled section's
 * enter and leave on its global slot 25 to 35 ns (once per section, not per call;
 * the label is read again only for a kept call), the observer's global slot no
 * more than the module variable it replaced, set or not (7 to 17 ns either way).
 */

import childProcess from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { execFile } from '../lib/spawn-off-thread.js';
import { setSqliteCallObserver } from '../lib/sqlite.js';
import { setRuntimeCallSink } from './runtime-calls.js';
import { log } from '../logging/index.js';
import { noteSqliteRows } from './observability/wire-text.js';
import { _setLoopSqliteBudgetForTesting, loopBudgetTestClocks, noteLoopSqliteCall, sampleTestClocks, takeLoopSqliteOverBudget, type ClockSample } from './sqlite-loop-budget.js';
import { lsofProgram } from '../utils/lsof-program.js';

/** Calls shorter than this are not kept (ms). */
export const BLOCKING_MIN_MS = 20;
/** Calls this long or longer also keep their caller (ms): every call kept. */
export const SITE_MIN_MS = BLOCKING_MIN_MS;
const RING_SIZE = 512;
let minMs = BLOCKING_MIN_MS;
let siteMs = SITE_MIN_MS;

export type BlockingKind = 'sqlite' | 'spawn' | 'runtime';

interface Entry {
  kind: BlockingKind;
  what: string;
  site: string | null;
  /** performance.now() at the call's start. */
  start: number;
  ms: number;
  /** Sampled for writes: this thread's CPU in the call, and the process's context switches in it. */
  wait?: CallWait;
  /** The label of the section the call ran in (enterCallLabel). */
  label?: string;
  /** The database file a SQLite call ran on. */
  file?: string;
  /** A SQLite call through another copy of src/lib/sqlite.ts than the one the ledger observes from. */
  otherCopy?: boolean;
}

/**
 * What a slow write spent its time on. `cpuMs` is the calling thread's own CPU in the call; far
 * under its wall time means the thread was off the CPU. Every count is the whole process's
 * (getrusage), so other threads add some.
 *
 * What the counts mean on macOS (xnu, apple-oss-distributions/xnu main, read 2026-12-15):
 *  - `voluntary` counts only BSD sleeps (bsd/kern/kern_synch.c `_sleep` adds to ru_nvcsw): a read
 *    from storage waits there, so a call that reads from disk shows hundreds per 100 ms. calcru
 *    (bsd/kern/kern_resource.c) sets ru_nivcsw to every context switch of the task minus those, so
 *    `involuntary` holds the Mach waits too (a page fault waiting for its page, a kernel lock, a
 *    ulock or psynch mutex), not only preemption.
 *  - `majorFaults` is the task's `pageins` (calcru: ru_majflt = pageins): pages a pager brought in,
 *    a file's page read through the vnode pager or a read-ahead page used (osfmk/vm/vm_fault.c
 *    counts VM_PAGE_COUNT_AS_PAGEIN only for DBG_PAGEIN_FAULT and clustered pages).
 *  - `minorFaults` is every other fault (calcru: ru_minflt = faults - pageins). A page taken back
 *    from the compressor is one of them, also one the compressor first read back from the swap
 *    file: vm_fault.c counts DBG_COMPRESSOR_FAULT and DBG_COMPRESSOR_SWAPIN_FAULT as decompressions
 *    (VM_STAT_DECOMPRESSIONS), never as pageins. So on the Mac a wait for this process's own memory
 *    under memory pressure (its JS heap, a string, SQLite's page cache) shows in minorFaults, with
 *    majorFaults 0.
 * On Linux majorFaults are faults that needed I/O (a file's page, a swap-in), minorFaults the rest.
 */
export interface CallWait { cpuMs: number; voluntary: number; involuntary: number; majorFaults: number; minorFaults: number }

const ring: Array<Entry | undefined> = new Array(RING_SIZE);
let nextSlot = 0;

/**
 * The timed call running on this thread now, for a watcher thread to read
 * (slow-call-sampler.ts): [0] its start (Date.now(); 0 = none), [1] its kind
 * (1 sqlite, 2 spawn), [2] its start on this thread's performance clock (what
 * the ring keeps), [3] 1 when it is a SQLite call that may write (a write
 * statement, an exec, a pragma or a transaction: src/lib/sqlite.ts marks them so), else 0.
 * Nested calls (a transaction's statements) keep the outer one. [2] is the start the
 * ring keeps for that call, so the watcher finds it there. Plain stores: [0] is written
 * last, but nothing orders them for another thread, so a reader may now and then pair
 * one call's start with the next one's kind (it costs a sample on the other budget).
 */
const nowCall = new Float64Array(new SharedArrayBuffer(32));
let callDepth = 0;
/** A runtime call has no code: it is timed only at its end (runtime-calls.ts), so the watcher never samples one. */
const KIND_CODE: Record<'sqlite' | 'spawn', number> = { sqlite: 1, spawn: 2 };

function callBegins(kind: 'sqlite' | 'spawn', start: number, writes = false): void {
  if (callDepth++ === 0) {
    nowCall[1] = KIND_CODE[kind];
    nowCall[2] = start;
    nowCall[3] = writes ? 1 : 0;
    nowCall[0] = Date.now();
  }
}

function callEnds(): void {
  if (callDepth > 0 && --callDepth === 0) nowCall[0] = 0;
}

/** The shared buffer that says which timed call runs on this thread now (see nowCall). */
export function currentCallBuffer(): SharedArrayBuffer {
  return nowCall.buffer as SharedArrayBuffer;
}

/** The ledger's own frames and the wrappers it times through, by function name
 *  (a compiled binary has one file, /$bunfs/root/walnut, so names are what tell them apart). */
const OWN_FRAMES = new Set(['noteTimed', 'noteLoopSqliteCall', 'timed', 'timedSpawn', 'timeRuntimeCall', 'end', 'each', 'guarded', 'transaction', 'run', 'get', 'all', 'exec', 'getNow', 'allNow',
  'transactionWhenFree', 'tryBeginImmediate', 'countedBegin', 'countedStatements', 'pragma', 'pragmaNow',
  'spawn', 'execFile', 'fork', 'Promise', 'new Promise', 'ChildProcess']);
const OWN_FILES = /node:|bun:|\(native\)|\/lib\/sqlite(?:-guards)?\.[cm]?[jt]s|\/core\/(?:blocking-calls|sqlite-loop-budget|runtime-calls)\.[cm]?[jt]s/;
/**
 * Frames left out wherever they are: session-db's labelled section (inLabelledSection), which sits
 * between a section's calls and its caller. Its `return run()` is inside a try, so bun keeps the
 * frame, and its label is on the entry already.
 */
const SECTION_FRAMES = new Set(['inLabelledSection']);

/**
 * The caller of a call that just ended, from the stack at its end: the first
 * three frames past the ledger's own and the wrappers (and the unnamed frames
 * right after them), a labelled section's own frame left out.
 */
export function callerSite(stack: string | undefined): string | null {
  if (!stack) return null;
  const frames: string[] = [];
  for (const line of stack.split('\n').slice(1)) {
    const t = line.trim();
    if (!t.startsWith('at ')) continue;
    // "at fn (/path/file.ts:12:3)" | "at /path/file.ts:12:3" | "at fn (native)"
    const m = /^at (?:(.+?) \()?(.*?)(?::(\d+):\d+)?\)?$/.exec(t);
    const fn = m?.[1]?.replace(/^(?:async |Object\.|SqliteStatement\.|SqliteDatabase\.)/, '') ?? '';
    const where = m?.[2] ?? t.slice(3);
    if (OWN_FILES.test(t)) continue;
    // A bundle renames a wrapper that shares a name with another function (timed -> timed2).
    const bare = fn.replace(/\d+$/, '');
    if (SECTION_FRAMES.has(bare)) continue;
    if (frames.length === 0 && (fn === '' || fn === '<anonymous>' || OWN_FRAMES.has(bare))) continue;
    const file = where.split('/').pop() ?? where;
    const at = m?.[3] ? `${file}:${m[3]}` : file;
    frames.push(fn && fn !== '<anonymous>' ? `${fn} ${at}` : at);
    if (frames.length >= 3) break;
  }
  return frames.length > 0 ? frames.join(' < ') : null;
}

/**
 * The label of the section running now (a session write's: session-db transactionWhenFree), kept on
 * every call the ledger keeps inside it. The sections are synchronous, so one slot holds it; the
 * slot is on globalThis, as the SQLite observer's is (src/lib/sqlite.ts), so a section entered
 * through another copy of this module (a plugin bundle carries its own core) names the calls the
 * one ledger keeps. Read only for a kept call and for a call over the loop budget, never for a short one.
 */
const LABEL_SLOT = Symbol.for('open-walnut.blockingCallLabel');
const labelHolder = globalThis as { [LABEL_SLOT]?: string | null };

/** Enter a labelled section; returns the label it replaces, for leaveCallLabel (in a finally). */
export function enterCallLabel(label: string): string | null {
  const outer = labelHolder[LABEL_SLOT] ?? null;
  labelHolder[LABEL_SLOT] = label;
  return outer;
}

export function leaveCallLabel(outer: string | null): void {
  labelHolder[LABEL_SLOT] = outer;
}

/** The label of the section running now, or null. */
export function currentCallLabel(): string | null {
  return labelHolder[LABEL_SLOT] ?? null;
}

/** Where a SQLite call ran: its database file, and whether through another copy of src/lib/sqlite.ts. */
export interface CallStore { file: string; otherCopy: boolean }

/** Record one call that ran synchronously on this thread. */
export function noteBlockingCall(kind: BlockingKind, what: string, start: number, ms: number, site: string | null = null, wait?: CallWait, store?: CallStore): void {
  if (ms < minMs) return;
  const label = currentCallLabel();
  ring[nextSlot] = {
    kind, what, site, start, ms, ...(wait ? { wait } : {}), ...(label !== null ? { label } : {}),
    ...(store ? { file: store.file, ...(store.otherCopy ? { otherCopy: true } : {}) } : {}),
  };
  nextSlot = (nextSlot + 1) % RING_SIZE;
}

// ── Short SQLite calls ──
//
// The outermost SQLite calls under minMs are not kept (each would cost a ring slot and a stack
// read), but they are counted: per store, in buckets of SHORT_BUCKET_MS by the time each ended,
// enough of them to cover a histogram window and a probe's lateness. A call costs a bucket index
// and two adds.

const SHORT_BUCKET_MS = 100;
const SHORT_BUCKETS = 128;
const SHORT_STORES_MAX = 32;
/**
 * Where the calls of a store first seen after SHORT_STORES_MAX others are counted (one per copy):
 * the line under-reports by name, never by silence. A leader switch reads every store of another home.
 */
export const SHORT_OVERFLOW_STORE = '(more stores)';
interface ShortTally { file: string; otherCopy: boolean; bucket: Float64Array; n: Uint32Array; ms: Float64Array }
const shortOwn = new Map<string, ShortTally>();
const shortOther = new Map<string, ShortTally>();
let lastShort: ShortTally | null = null;

const newTally = (file: string, otherCopy: boolean): ShortTally => ({
  file, otherCopy, bucket: new Float64Array(SHORT_BUCKETS).fill(-1), n: new Uint32Array(SHORT_BUCKETS), ms: new Float64Array(SHORT_BUCKETS),
});

function shortTallyOf(file: string, otherCopy: boolean): ShortTally {
  const byFile = otherCopy ? shortOther : shortOwn;
  let t = byFile.get(file);
  if (!t) {
    // Bounded: a store per file the process opens, never per statement, then one for the rest.
    if (shortOwn.size + shortOther.size >= SHORT_STORES_MAX) {
      t = byFile.get(SHORT_OVERFLOW_STORE);
      if (!t) { t = newTally(SHORT_OVERFLOW_STORE, otherCopy); byFile.set(SHORT_OVERFLOW_STORE, t); }
      return t;
    }
    t = newTally(file, otherCopy);
    byFile.set(file, t);
  }
  return t;
}

function noteShortCall(file: string, otherCopy: boolean, end: number, ms: number): void {
  let t = lastShort;
  // The overflow tally is reached again through the lookup (its file is not the call's): a store past the cap pays a map miss.
  if (t === null || t.file !== file || t.otherCopy !== otherCopy) {
    t = shortTallyOf(file, otherCopy);
    lastShort = t;
  }
  const b = Math.floor(end / SHORT_BUCKET_MS);
  const i = b % SHORT_BUCKETS;
  if (t.bucket[i] !== b) { t.bucket[i] = b; t.n[i] = 0; t.ms[i] = 0; }
  t.n[i] += 1;
  t.ms[i] += ms;
}

export interface ShortSqlite { store: string; n: number; ms: number; otherCopy?: true }

/**
 * The outermost SQLite calls under the keep threshold that ended in the buckets [fromPerf, toPerf]
 * (performance.now() times) touches, per store, the most time first; null when there were none.
 * The buckets are SHORT_BUCKET_MS wide, so the span is read to that grain.
 */
export function shortSqliteWithin(fromPerf: number, toPerf: number, top = 5): ShortSqlite[] | null {
  const last = Math.floor(toPerf / SHORT_BUCKET_MS);
  const first = Math.max(Math.floor(fromPerf / SHORT_BUCKET_MS), last - SHORT_BUCKETS + 1);
  const out: ShortSqlite[] = [];
  for (const t of [...shortOwn.values(), ...shortOther.values()]) {
    let n = 0;
    let ms = 0;
    for (let b = first; b <= last; b++) {
      const i = b % SHORT_BUCKETS;
      if (t.bucket[i] === b) { n += t.n[i]; ms += t.ms[i]; }
    }
    if (n > 0) out.push({ store: storeName(t.file), n, ms: Math.round(ms * 10) / 10, ...(t.otherCopy ? { otherCopy: true as const } : {}) });
  }
  if (out.length === 0) return null;
  return out.sort((a, b) => b.ms - a.ms).slice(0, top);
}

/** A database file by its name only (a path names the user's home). */
function storeName(file: string): string {
  return path.basename(file) || file;
}

export interface BlockingSummary {
  /** Time the recorded calls held the thread inside the span (ms; overlapping calls count once). */
  ms: number;
  /** The heaviest calls, grouped by kind, statement or command, and caller. */
  calls: Array<{
    kind: BlockingKind; what: string; site?: string; label?: string; store?: string; otherCopy?: true; n: number; ms: number; maxMs: number; wait?: CallWait;
  }>;
}

/**
 * The recorded calls that overlap [fromPerf, toPerf] (performance.now() times),
 * grouped and heaviest first; null when none did.
 */
export function blockingCallsWithin(fromPerf: number, toPerf: number, top = 5): BlockingSummary | null {
  const groups = new Map<string, {
    kind: BlockingKind; what: string; site: string | null; label?: string; file?: string; otherCopy?: boolean; n: number; ms: number; maxMs: number; wait?: CallWait;
  }>();
  const spans: Array<[number, number]> = [];
  for (const e of ring) {
    if (!e) continue;
    const end = e.start + e.ms;
    if (end < fromPerf || e.start > toPerf) continue;
    const from = Math.max(e.start, fromPerf);
    const to = Math.min(end, toPerf);
    const inSpan = to - from;
    if (inSpan <= 0) continue;
    spans.push([from, to]);
    const key = `${e.kind}\u0000${e.what}\u0000${e.site ?? ''}\u0000${e.label ?? ''}\u0000${e.file ?? ''}\u0000${e.otherCopy ? 1 : 0}`;
    const g = groups.get(key) ?? { kind: e.kind, what: e.what, site: e.site, label: e.label, file: e.file, otherCopy: e.otherCopy, n: 0, ms: 0, maxMs: 0 };
    g.n += 1;
    g.ms += inSpan;
    if (e.ms > g.maxMs) g.maxMs = e.ms;
    if (e.wait) {
      const w = g.wait ?? { cpuMs: 0, voluntary: 0, involuntary: 0, majorFaults: 0, minorFaults: 0 };
      w.cpuMs += e.wait.cpuMs; w.voluntary += e.wait.voluntary; w.involuntary += e.wait.involuntary;
      w.majorFaults += e.wait.majorFaults; w.minorFaults += e.wait.minorFaults;
      g.wait = w;
    }
    groups.set(key, g);
  }
  if (groups.size === 0) return null;
  // A transaction holds its own statements: the total counts held time once.
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curFrom = spans[0][0];
  let curTo = spans[0][1];
  for (const [from, to] of spans.slice(1)) {
    if (from <= curTo) { if (to > curTo) curTo = to; continue; }
    total += curTo - curFrom;
    curFrom = from;
    curTo = to;
  }
  total += curTo - curFrom;
  const calls = [...groups.values()]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, top)
    .map((g) => ({
      kind: g.kind, what: g.what, ...(g.site ? { site: g.site } : {}), ...(g.label ? { label: g.label } : {}),
      ...(g.file !== undefined ? { store: storeName(g.file) } : {}), ...(g.otherCopy ? { otherCopy: true as const } : {}),
      n: g.n, ms: Math.round(g.ms), maxMs: Math.round(g.maxMs),
      ...(g.wait ? { wait: { ...g.wait, cpuMs: Math.round(g.wait.cpuMs) } } : {}),
    }));
  return { ms: Math.round(total), calls };
}

/** One line of SQL, short enough for a log field. */
export function sqlLabel(source: string): string {
  const flat = source.replace(/\s+/g, ' ').trim();
  return flat.length > 90 ? `${flat.slice(0, 90)}…` : flat;
}

/**
 * `file`: a SQLite call's database, `otherCopy` whether through another copy of src/lib/sqlite.ts;
 * `outer`: the outermost call on the thread, counted when it is short. Plain arguments: a short
 * call, the usual one, allocates nothing here.
 */
function noteTimed(
  kind: BlockingKind, what: () => string, start: number, before?: Sample | null, file?: string, otherCopy = false, outer = false,
): CallWait | undefined {
  const ms = performance.now() - start;
  if (ms < minMs) {
    if (outer && file !== undefined) noteShortCall(file, otherCopy, start + ms, ms);
    return undefined;
  }
  const wait = before ? waitSince(before) : undefined;
  noteBlockingCall(kind, what(), start, ms, ms >= siteMs ? callerSite(new Error().stack) : null, wait, file !== undefined ? { file, otherCopy } : undefined);
  return wait;
}

interface Sample { cpuUs: number; voluntary: number; involuntary: number; majorFaults: number; minorFaults: number }
/** `outer`: the outermost call on the thread (a transaction's statements are not), judged by the loop budget. */
interface Token { start: number; before: Sample | null; outer: boolean; clocks: ClockSample | null }

function sampleNow(): Sample | null {
  try {
    const cpu = process.threadCpuUsage();
    // One getrusage: the fault counts come with the switch counts for nothing more.
    const ru = process.resourceUsage();
    return {
      cpuUs: cpu.user + cpu.system, voluntary: ru.voluntaryContextSwitches, involuntary: ru.involuntaryContextSwitches,
      majorFaults: ru.majorPageFault, minorFaults: ru.minorPageFault,
    };
  } catch {
    return null;
  }
}

function waitSince(before: Sample): CallWait | undefined {
  const now = sampleNow();
  if (!now) return undefined;
  return {
    cpuMs: (now.cpuUs - before.cpuUs) / 1000, voluntary: now.voluntary - before.voluntary, involuntary: now.involuntary - before.involuntary,
    majorFaults: now.majorFaults - before.majorFaults, minorFaults: now.minorFaults - before.minorFaults,
  };
}

/**
 * The other processes that have the database open, for a write that has waited
 * for the write lock (session-db transactionWhenFree, while the lock is still
 * held). At most once a minute: the lsof start itself held the Mac's loop
 * thread about 220 ms (11 starts, 2.4 s, 2026-11-19), so it is never run from a
 * synchronous write's end any more.
 */
const HOLDERS_GAP_MS = 60_000;
let lastHoldersAt = 0;

export function lookForHolders(file: string, what: string, ms: number, wait?: CallWait): void {
  if (process.platform === 'win32' || file === ':memory:' || file === '') return;
  const now = Date.now();
  if (now - lastHoldersAt < HOLDERS_GAP_MS) return;
  lastHoldersAt = now;
  execFile(lsofProgram(), ['-F', 'pc', '--', file, `${file}-wal`], { timeout: 5_000 }, (_err, stdout) => {
    const others: string[] = [];
    let pid = '';
    for (const line of String(stdout ?? '').split('\n')) {
      if (line.startsWith('p')) pid = line.slice(1);
      else if (line.startsWith('c') && pid && pid !== String(process.pid)) others.push(`${pid} ${line.slice(1)}`);
    }
    log.web.warn('sqlite: slow write, the processes that had the database open', {
      file: path.basename(file), what: sqlLabel(what), ms: Math.round(ms), ...(wait ? { wait } : {}), others: [...new Set(others)],
    });
  });
}

let installed = false;
let originalSpawn: ((...args: unknown[]) => unknown) | null = null;

/**
 * Every child start on this thread, by command (its file's name), for the "child starts"
 * line every 10 min: how many, their summed and longest start. The ring keeps only the slow ones, which said
 * where a stall came from (2026-12-05: git, sysctl, ssh-add and vm_stat starts of 200 to 390 ms in
 * a day's stall windows) but not how often each command starts, the count that decides which
 * poll to slow or drop.
 */
const startsByCommand = new Map<string, { n: number; ms: number; maxMs: number }>();
/** Ten minutes: deploys restart the Mac server every 20 to 40 minutes, so an hourly line never came (2026-12-05). */
export const CHILD_STARTS_REPORT_MS = 10 * 60_000;
let startsTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Rows a whole-store write judged unchanged that its sample then found changed (task-row-shadow.ts):
 * each is a judgement the frozen store got wrong, so the 10-minute line counts them where the loop
 * budget's are read. The one count of them (tests read it here too).
 */
let rowsJudgedUnchangedDiffered = 0;
export function noteRowJudgedUnchangedDiffered(): void { rowsJudgedUnchangedDiffered += 1; }
/** The count since the last call, reset. */
export function takeRowsJudgedUnchangedDiffered(): number {
  const n = rowsJudgedUnchangedDiffered;
  rowsJudgedUnchangedDiffered = 0;
  return n;
}

/** Wrappers whose own name says nothing: the command they run names the start. */
const WRAPPERS = new Set(['taskpolicy', 'nice', 'env', 'caffeinate']);
const WORD = /^[a-z][a-z0-9_-]{0,23}$/;

/**
 * A start's name for the tally: the program and its first word ("git status", "gh api"), through a
 * wrapper to the program it runs ("taskpolicy -c utility git status" is "git status", "sh -c 'git log
 * ...'" is "sh git"). Only plain words: a path or a value never makes a name of its own.
 */
export function startName(options: unknown): string {
  const o = options as { file?: unknown; args?: unknown } | undefined;
  const file = typeof o?.file === 'string' ? o.file : '?';
  const args = Array.isArray(o?.args) ? (o.args as unknown[]).slice(1).map(String) : [];
  return nameOf(file, args, 0).slice(0, 48);
}

const SHELLS = new Set(['sh', 'bash', 'zsh']);
/** Flags of git that take the next word as their value (a path, a setting): never a subcommand. */
const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const baseOf = (p: string): string => p.split('/').pop() || p;

function nameOf(file: string, args: readonly string[], depth: number): string {
  const prog = baseOf(file);
  if (depth > 3) return prog;
  if (SHELLS.has(prog)) {
    const at = args.indexOf('-c');
    if (at < 0) return prog;
    // The script's first command, past `cd DIR &&`, `exec` and VAR=value: "sh git", "sh python3".
    const words = (args[at + 1] ?? '').replace(/["']/g, ' ').trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (w === 'cd') { i++; continue; }
      if (w === '&&' || w === ';' || w === 'exec' || w === 'set' || w.startsWith('-') || w.includes('=')) continue;
      const head = baseOf(w);
      if (!WORD.test(head)) return prog;
      return `${prog} ${nameOf(head, words.slice(i + 1), depth + 1)}`;
    }
    return prog;
  }
  let i = 0;
  if (WRAPPERS.has(prog)) {
    // taskpolicy -c utility CMD, nice -n 10 CMD, env A=B CMD: the first word that is no flag, flag value or assignment.
    while (i < args.length && (args[i]!.startsWith('-') || args[i]!.includes('=') || (i > 0 && args[i - 1]!.startsWith('-') && args[i - 1]!.length === 2))) i++;
    return i < args.length ? nameOf(args[i]!, args.slice(i + 1), depth + 1) : prog;
  }
  if (prog === 'git') {
    while (i < args.length && args[i]!.startsWith('-')) i += GIT_VALUE_FLAGS.has(args[i]!) ? 2 : 1;
  }
  const sub = args[i];
  return sub && WORD.test(sub) ? `${prog} ${sub}` : prog;
}

function tallyStart(options: unknown, ms: number): void {
  const name = startName(options);
  let row = startsByCommand.get(name);
  if (!row) {
    // Bounded: a command per name, never per argument.
    if (startsByCommand.size >= 100) return;
    row = { n: 0, ms: 0, maxMs: 0 };
    startsByCommand.set(name, row);
  }
  row.n++;
  row.ms += ms;
  if (ms > row.maxMs) row.maxMs = ms;
}

/** The starts since the last report, most frequent first, and the tally emptied. */
export function takeChildStarts(): Array<{ command: string; n: number; ms: number; maxMs: number }> {
  const out = [...startsByCommand].map(([command, r]) => ({ command, n: r.n, ms: Math.round(r.ms), maxMs: Math.round(r.maxMs) }))
    .sort((a, b) => b.n - a.n);
  startsByCommand.clear();
  return out;
}

/**
 * Time SQLite calls and child process starts on this thread (idempotent). The
 * server calls this at boot next to the event-loop monitor.
 */
export function installBlockingCallTiming(): void {
  if (installed) return;
  installed = true;
  setSqliteCallObserver({
    // The loop budget's test clocks are read right next to the call, inside the ledger's own work:
    // what the ledger does before and after (its samples, a stack read for a call from 20 ms on) is
    // not the call's.
    begin: (writes): Token => {
      const outer = callDepth === 0;
      const before = writes ? sampleNow() : null;
      const clocks = outer && loopBudgetTestClocks() ? sampleTestClocks() : null;
      const start = performance.now();
      callBegins('sqlite', start, writes);
      return { start, before, outer, clocks };
    },
    end: (source, token, _writes, file, otherCopy) => {
      const t = token as Token;
      const ms = performance.now() - t.start;
      const after = t.clocks ? sampleTestClocks() : null;
      callEnds();
      noteTimed('sqlite', () => sqlLabel(source), t.start, t.before, file, otherCopy, t.outer);
      if (t.outer) noteLoopSqliteCall(() => sqlLabel(source), ms, t.clocks, () => callerSite(new Error().stack), file, after, currentCallLabel);
    },
    rows: (source, file, rows) => noteSqliteRows(source, file, rows),
  });
  setRuntimeCallSink((what, start, ms) => {
    if (ms < minMs) return;
    noteBlockingCall('runtime', what, start, ms, ms >= siteMs ? callerSite(new Error().stack) : null);
  });
  const proto = (childProcess as unknown as { ChildProcess?: { prototype: Record<string, unknown> } }).ChildProcess?.prototype;
  const spawn = proto?.spawn;
  if (proto && typeof spawn === 'function') {
    originalSpawn = spawn as (...args: unknown[]) => unknown;
    const orig = originalSpawn;
    proto.spawn = function timedSpawn(this: unknown, ...args: unknown[]): unknown {
      const start = performance.now();
      const before = sampleNow();
      callBegins('spawn', start);
      try {
        return orig.apply(this, args);
      } finally {
        callEnds();
        try {
          tallyStart(args[0], performance.now() - start);
          noteTimed('spawn', () => spawnLabel(args[0]), start, before);
        } catch { /* timing never changes the start */ }
      }
    };
  }
  startsTimer = setInterval(() => {
    const over = takeLoopSqliteOverBudget();
    // src/core/sqlite-loop-budget.ts: the callers whose synchronous SQLite held the loop past its budget.
    if (over.length > 0) log.web.warn('sqlite calls over the loop budget', { perMs: CHILD_STARTS_REPORT_MS, n: over.reduce((a, r) => a + r.n, 0), sites: over.slice(0, 12) });
    const differed = takeRowsJudgedUnchangedDiffered();
    if (differed > 0) log.web.warn('task store: rows judged unchanged that differed', { perMs: CHILD_STARTS_REPORT_MS, sampleDiffered: differed });
    const starts = takeChildStarts();
    if (starts.length === 0) return;
    const total = starts.reduce((a, r) => a + r.n, 0);
    log.web.info('child starts', { perMs: CHILD_STARTS_REPORT_MS, total, ms: starts.reduce((a, r) => a + r.ms, 0), commands: starts.slice(0, 12) });
  }, CHILD_STARTS_REPORT_MS);
  startsTimer.unref?.();
}

function spawnLabel(options: unknown): string {
  const o = options as { file?: unknown; args?: unknown } | undefined;
  const file = typeof o?.file === 'string' ? o.file : '?';
  const args = Array.isArray(o?.args) ? (o.args as unknown[]).slice(1, 4).map(String) : [];
  const label = [file.split('/').pop() ?? file, ...args].join(' ');
  return label.length > 90 ? `${label.slice(0, 90)}…` : label;
}

/** Tests: keep shorter calls (a child start takes a few ms on an idle machine). */
export function _setBlockingThresholdsForTesting(next: { minMs: number; siteMs: number } | null): void {
  minMs = next?.minMs ?? BLOCKING_MIN_MS;
  siteMs = next?.siteMs ?? SITE_MIN_MS;
}

/** Tests: undo installBlockingCallTiming and empty the ring. */
export function _resetBlockingCallsForTesting(): void {
  ring.fill(undefined);
  nextSlot = 0;
  delete labelHolder[LABEL_SLOT];
  shortOwn.clear();
  shortOther.clear();
  lastShort = null;
  nowCall.fill(0);
  callDepth = 0;
  lastHoldersAt = 0;
  if (installed) {
    setSqliteCallObserver(null);
    setRuntimeCallSink(null);
    const proto = (childProcess as unknown as { ChildProcess?: { prototype: Record<string, unknown> } }).ChildProcess?.prototype;
    if (proto && originalSpawn) proto.spawn = originalSpawn;
  }
  originalSpawn = null;
  installed = false;
  if (startsTimer) clearInterval(startsTimer);
  startsTimer = null;
  startsByCommand.clear();
  rowsJudgedUnchangedDiffered = 0;
  _setBlockingThresholdsForTesting(null);
  _setLoopSqliteBudgetForTesting(null);
}
