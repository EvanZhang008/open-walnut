/**
 * The loop budget of a synchronous SQLite call: the longest one call through src/lib/sqlite.ts may
 * hold the server's event-loop thread. Every route waits while it runs (2026-12-12 on the Mac: 50
 * loop stalls in 130 minutes, 14.2 s of them inside synchronous SQLite, single calls of 100 to
 * 1,500 ms).
 *
 * The blocking-call ledger (blocking-calls.ts) hands every outermost call on the thread here. A call
 * over the budget is tallied by its caller: the server logs the tally every 10 minutes ("sqlite
 * calls over the loop budget"), and tests/core/loop-sqlite-budget.test.ts drives the stores on data
 * of a real user's size and fails on a caller over the budget that its baseline does not name.
 *
 * Which clock: wall time in the server (what the user waits). A test judges by two clocks a loaded
 * machine does not lengthen: the thread's own CPU time, and the bytes the thread read from files
 * (Linux /proc/thread-self/io rchar: SQLite reads every page it does not cache with pread). The
 * second is what CPU time misses: on the Mac a call that reads pages the disk must fetch waits for
 * them off the CPU (the ledger's prune deleted a few hundred rows in 1,000 ms of which 215 on the CPU).
 *
 * A third test clock, for a drive that models a start (its files no longer in the OS cache): the
 * bytes the thread fetched from storage (Linux read_bytes, the reads the OS cache did not answer).
 * A read the cache answers costs microseconds; one it does not costs the Mac milliseconds under
 * load: the ledger prune's first batches after a start held production 104 to 114 ms (2026-12-12),
 * and on a copy of his ledger the same batch spends 3 ms of CPU and fetches about 32 pages once evicted.
 */
import fs from 'node:fs';

/** ms: a call that holds the loop thread longer breaks the rule. */
export const LOOP_SQLITE_BUDGET_MS = 25;
/**
 * Bytes one call may read from its files (test clock): 256 pages of 4 KB. A page the Mac's disk
 * must fetch costs about 1 to 2 ms on a loaded Mac, so this is about the time budget again.
 */
export const LOOP_SQLITE_READ_BUDGET_BYTES = 1 << 20;
/** Bytes one call may fetch from storage (third test clock): 8 pages, at about 3 ms a page. */
export const LOOP_SQLITE_STORAGE_BUDGET_BYTES = 32 << 10;

export interface OverBudget {
  /** The caller: the first function past the wrapper, with its file (no line: lines move). */
  site: string;
  /** The heaviest call's statement (one line). */
  what: string;
  /** The heaviest call's callers, three frames (callerSite): who asked, where `site` names only the first. */
  caller?: string;
  /** The heaviest call's section label (blocking-calls.ts enterCallLabel: a session write names its writer), when it ran in one. */
  label?: string;
  /** Calls over the budget. */
  n: number;
  /**
   * Test clocks only, where calls from a quarter of the budget are kept: the calls at or over half
   * of it (`near`, n among them) and over a quarter (`noted`), so a verdict can keep a margin from
   * a machine a little faster or slower than the one that set it.
   */
  near?: number;
  noted?: number;
  /** The longest call's wall ms. */
  maxMs: number;
  /** Test clocks: the most CPU ms and KB read of one call. */
  maxCpuMs?: number;
  maxReadKb?: number;
  /** Test clocks, where the storage clock runs: the most KB one call fetched from storage. */
  maxStorageKb?: number;
  /**
   * Test clocks: the database file the calls ran on, as its connection names it. The tally keeps a
   * row per caller and file there, so a guard can judge every call on one database whatever its
   * caller (an anonymous callback under a lock is named for the lock's frame).
   */
  file?: string;
}

const tally = new Map<string, OverBudget>();
/** Bounded: a site per caller, never per argument. */
const TALLY_MAX = 200;
/** Test clocks: calls kept from a quarter of the budget that a full tally dropped, since the last take. */
let dropped = 0;
let budgetMs = LOOP_SQLITE_BUDGET_MS;
let readBudget = LOOP_SQLITE_READ_BUDGET_BYTES;
/** The storage clock's budget, or null when no drive asked for it (a warm drive reads nothing from storage). */
let storageBudget: number | null = null;
let testClocks = false;
/** Tests: the calls on this database file are counted, every one of them (null: none). */
let countedFile: string | null = null;

/** Whether calls are judged by the test clocks (thread CPU and bytes read) instead of wall time. */
export function loopBudgetTestClocks(): boolean {
  return testClocks;
}

/** A sample of the test clocks on this thread: CPU ms, bytes read and bytes fetched from storage so far; null where unavailable. */
export interface ClockSample { cpuMs: number; readBytes: number | null; storageBytes: number | null }

export function sampleTestClocks(): ClockSample | null {
  try {
    const cpu = process.threadCpuUsage();
    const io = threadIo();
    return { cpuMs: (cpu.user + cpu.system) / 1000, readBytes: io ? ioField(io, RCHAR) : null, storageBytes: io ? ioField(io, READ_BYTES) : null };
  } catch {
    return null;
  }
}

/**
 * The file of this thread's I/O counters, opened once by the thread that samples (the loop thread),
 * and read into one buffer: a sample allocates nothing a collection could run for inside a call's
 * measured CPU time (a string per sample once put a collection's 10 ms into a 0 ms call).
 */
let ioFd: number | null | undefined;
const ioBuf = Buffer.alloc(512);
const RCHAR = Buffer.from('rchar:');
const READ_BYTES = Buffer.from('\nread_bytes:');

/** The counters' length in ioBuf, read now; null where unavailable. */
function threadIo(): number | null {
  if (process.platform !== 'linux' || ioFd === null) return null;
  try {
    ioFd ??= fs.openSync('/proc/thread-self/io', 'r');
    return fs.readSync(ioFd, ioBuf, 0, ioBuf.length, 0);
  } catch {
    ioFd = null;
    return null;
  }
}

function ioField(len: number, name: Buffer): number | null {
  let at = ioBuf.indexOf(name);
  if (at < 0 || at >= len) return null;
  at += name.length;
  let n = 0;
  for (; at < len; at++) {
    const c = ioBuf[at]!;
    if (c === 0x20) continue;
    if (c < 0x30 || c > 0x39) break;
    n = n * 10 + (c - 0x30);
  }
  return n;
}

/**
 * The tally's key for a caller site of callerSite() ("fn file.ts:12 < fn2 other.ts:3"): its first
 * frame without the line, so an edit above it keeps the key.
 */
export function siteKey(site: string | null): string {
  if (!site) return '?';
  const first = site.split(' < ')[0]!.trim();
  return first.replace(/:\d+$/, '');
}

/**
 * One outermost SQLite call on this thread ended after `ms` of wall time; `before` is the test
 * clocks' sample at its start (null unless they run), `after` the one at its end (taken now when
 * absent). `site` is asked only for a call over the budget, `label` (the section the call ran in)
 * only for the heaviest call of its row.
 */
export function noteLoopSqliteCall(
  what: () => string, ms: number, before: ClockSample | null, site: () => string | null, file?: string, after?: ClockSample | null, label?: () => string | null,
): void {
  const counted = countedFile !== null && isCountedFile(file);
  if (counted) judged.calls += 1;
  let cpuMs: number | undefined;
  let readKb: number | undefined;
  let storageKb: number | undefined;
  /** The call's cost as a share of the budget, on the clock that weighs most. */
  let level: number;
  if (testClocks && before) {
    const now = after ?? sampleTestClocks();
    // Never more than the call's own wall time: a collection that ran between a sample and the wall
    // clock's read (the samples allocate) is not the call's.
    cpuMs = now ? Math.min(ms, now.cpuMs - before.cpuMs) : 0;
    // The proc read itself (about 100 bytes) is not the call's.
    const read = now?.readBytes != null && before.readBytes !== null ? Math.max(0, now.readBytes - before.readBytes - 256) : 0;
    readKb = read / 1024;
    level = Math.max(cpuMs / budgetMs, read / readBudget);
    if (storageBudget !== null && now?.storageBytes != null && before.storageBytes !== null) {
      const fetched = Math.max(0, now.storageBytes - before.storageBytes);
      storageKb = fetched / 1024;
      level = Math.max(level, fetched / storageBudget);
    }
    if (counted) { judged.readKb += readKb; judged.storageKb += storageKb ?? 0; }
    if (level < 0.25) return;
  } else {
    level = ms / budgetMs;
    if (level < 1) return;
  }
  const full = site();
  const at = siteKey(full);
  const name = testClocks && file ? file : undefined;
  const key = name === undefined ? at : `${at}\0${name}`;
  let row = tally.get(key);
  if (!row) {
    if (tally.size >= TALLY_MAX) {
      // A guard must not pass on a call it never saw (takeLoopSqliteDropped).
      if (testClocks) dropped += 1;
      return;
    }
    row = { site: at, what: what(), n: 0, maxMs: 0, ...(testClocks ? { near: 0, noted: 0 } : {}), ...(name !== undefined ? { file: name } : {}) };
    tally.set(key, row);
  }
  if (level >= 1) row.n++;
  if (row.near !== undefined && level >= 0.5) row.near++;
  if (row.noted !== undefined) row.noted++;
  if (ms > row.maxMs) {
    row.maxMs = ms; row.what = what(); row.caller = full ?? undefined;
    const section = label?.() ?? null;
    if (section !== null) row.label = section;
    else delete row.label;
  }
  if (cpuMs !== undefined && cpuMs > (row.maxCpuMs ?? 0)) row.maxCpuMs = cpuMs;
  if (readKb !== undefined && readKb > (row.maxReadKb ?? 0)) row.maxReadKb = readKb;
  if (storageKb !== undefined && storageKb > (row.maxStorageKb ?? 0)) row.maxStorageKb = storageKb;
}

function rounded(r: OverBudget): OverBudget {
  return {
    ...r, maxMs: Math.round(r.maxMs),
    ...(r.maxCpuMs !== undefined ? { maxCpuMs: Math.round(r.maxCpuMs) } : {}),
    ...(r.maxReadKb !== undefined ? { maxReadKb: Math.round(r.maxReadKb) } : {}),
    ...(r.maxStorageKb !== undefined ? { maxStorageKb: Math.round(r.maxStorageKb) } : {}),
  };
}

/** The calls over the budget (test clocks: from a quarter of it) since the last take, heaviest first, and the tally emptied. */
export function takeLoopSqliteOverBudget(): OverBudget[] {
  const out = [...tally.values()].map(rounded).sort((a, b) => b.n * b.maxMs - a.n * a.maxMs);
  tally.clear();
  return out;
}

/** Test clocks: how many calls a full tally dropped since the last take (a guard fails on any), and the count emptied. */
export function takeLoopSqliteDropped(): number {
  const n = dropped;
  dropped = 0;
  return n;
}

/** Tests: judge by the test clocks (`testClocks`), at `ms` and `readBytes`; null restores the defaults. */
export function _setLoopSqliteBudgetForTesting(next: { ms?: number; readBytes?: number; testClocks?: boolean } | null): void {
  budgetMs = next?.ms ?? LOOP_SQLITE_BUDGET_MS;
  readBudget = next?.readBytes ?? LOOP_SQLITE_READ_BUDGET_BYTES;
  testClocks = next?.testClocks ?? false;
  storageBudget = null;
  countedFile = null;
  countedFileId = null;
  fileIds.clear();
  tally.clear();
  dropped = 0;
}

/**
 * Tests: count every call on the database file `file` (the same file by device and inode, whatever
 * path opened it), or stop (null). The tally keeps each file's calls apart (OverBudget.file); this
 * says how many calls a guard that judges one file saw at all (one that saw none proves nothing).
 */
export function _countLoopSqliteCallsForTesting(file: string | null): void {
  countedFile = file;
  countedFileId = file === null ? null : fileIdOf(file);
  fileIds.clear();
  judged = { calls: 0, readKb: 0, storageKb: 0 };
}

/** Tests: the calls counted since the file was set, and what they read and fetched from storage. */
export function _loopSqliteCountedForTesting(): Readonly<typeof judged> {
  return { calls: judged.calls, readKb: Math.round(judged.readKb), storageKb: Math.round(judged.storageKb) };
}

let countedFileId: string | null = null;
let judged = { calls: 0, readKb: 0, storageKb: 0 };
/** Each path's device and inode, read once (a judged run's every call asks). */
const fileIds = new Map<string, string | null>();
function fileIdOf(file: string): string | null {
  try { const st = fs.statSync(file); return `${st.dev}:${st.ino}`; } catch { return null; }
}
function isCountedFile(file: string | undefined): boolean {
  if (file === countedFile) return true;
  if (!file || countedFileId === null) return false;
  let id = fileIds.get(file);
  if (id === undefined) { id = fileIdOf(file); fileIds.set(file, id); }
  return id === countedFileId;
}

/** Tests: judge the storage clock too (at `bytes`, by default its budget), or stop (null), for a drive that models a start. */
export function _setLoopSqliteStorageClockForTesting(bytes: number | null = LOOP_SQLITE_STORAGE_BUDGET_BYTES): void {
  storageBudget = bytes;
}
