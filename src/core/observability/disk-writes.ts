/**
 * How much this process writes to disk, and which files it goes to.
 *
 * Why (2026-12-09): the live server wrote 89 GiB to the maintainer's Mac in one day (the
 * kernel's per-process counter), with its data files no larger at the end: the same files
 * written over and over. Nothing in the server said so, or which files. A write of a file
 * that keeps its size takes no space, so no disk alarm rings; it wears the SSD and feeds the
 * file system's event log.
 *
 * Two readings:
 *  - processDiskBytesWritten(): the kernel's own count for this process since it started
 *    (macOS proc_pid_rusage ri_diskio_byteswritten, Linux /proc/self/io write_bytes). The
 *    health monitor keeps its growth per minute and alarms on a day's total (alarms.ts
 *    `disk.written`).
 *  - noteDiskWrite(): each write the shared helpers make (utils/fs.ts writeTextFile, the
 *    session registry and the log of the process manager running in this process (through
 *    in-process-daemon.ts, an append at its page: noteDiskAppend), and
 *    each database's WAL frames and checkpoint copies from the checkpointer, a copy at its
 *    memory-page cost: sqlite-wal-checkpoint.ts walCopyGroups), summed per kind of file. The
 *    memory ledger's sample line carries the top ones as `diskTop`, so a day over its
 *    budget names its files in the log.
 */

import fsp from 'node:fs/promises';
import { registerMemoryHolder, registerSampleNote } from './memory-ledger.js';
import { rusageWordReader } from './footprint.js';

/** rusage_info_v2: the uuid (2 words), v0's 10, v1's 6, then ri_diskio_bytesread and ri_diskio_byteswritten. */
const RUSAGE_INFO_V2 = 2;
const V2_U64S = 20;
const DISK_WRITTEN_INDEX = 19;

type Reader = () => Promise<number | null> | number | null;
let reader: Reader | null | undefined;

async function linuxWriteBytes(): Promise<number | null> {
  try {
    const m = /^write_bytes:\s*(\d+)/m.exec(await fsp.readFile('/proc/self/io', 'utf-8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function load(): Reader | null {
  if (process.platform === 'linux') return linuxWriteBytes;
  return rusageWordReader(RUSAGE_INFO_V2, V2_U64S, DISK_WRITTEN_INDEX);
}

/** Bytes this process has sent to disk since it started, or null where the kernel does not say. */
export async function processDiskBytesWritten(): Promise<number | null> {
  if (reader === undefined) reader = load();
  if (!reader) return null;
  try {
    const bytes = await reader();
    return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}

/** processDiskBytesWritten at the last processDiskBytesWrittenSinceLast (0: the process's start). */
let lastTaken = 0;

/**
 * What the process wrote since the last call of this (the first: since it started), or null where
 * the kernel does not say. One baseline for the process: a health monitor started again in the
 * same process goes on from the last one's reading, never from the process's start again.
 */
export async function processDiskBytesWrittenSinceLast(): Promise<number | null> {
  const bytes = await processDiskBytesWritten();
  if (bytes === null) return null;
  // A count that fell is not this process's earlier one: what it reads is what was written.
  const delta = bytes >= lastTaken ? bytes - lastTaken : bytes;
  lastTaken = bytes;
  readings += 1;
  // The first reading is the process's whole life so far (its start's writes): no ten minutes' worth.
  if (readings > 1) kernelTaken += delta;
  return delta;
}

/** Readings processDiskBytesWrittenSinceLast took. */
let readings = 0;
/** What it counted after its first reading, summed: the sample line's `kernel=`. */
let kernelTaken = 0;
let kernelMarked = 0;

/** The last processDiskBytesWrittenSinceLast was its first in this process: it counted the process's whole life, not a minute. */
export function lastDiskReadingWasFirst(): boolean {
  return readings === 1;
}

/** Tests only: read with this instead (null: none; undefined: the platform's own). */
export function _setDiskWrittenReaderForTesting(fn: Reader | null | undefined): void {
  reader = fn;
  lastTaken = 0;
  readings = 0;
  kernelTaken = 0;
  kernelMarked = 0;
}

// ── Which files ───────────────────────────────────────────────────────────

/** The most kinds of file kept; the rest count under OTHER. */
const MAX_KINDS = 1_000;
const OTHER = '(other)';

interface Tally { bytes: number; writes: number }
/** Since the process started, per kind of file. */
const totals = new Map<string, Tally>();
/** `totals` as it stood at the last sample line. */
let marked = new Map<string, Tally>();

/**
 * The kind of file a path is: its last two segments (enough to name a data file and keep home
 * paths out of the log, as json-io.ts does) with ids taken out, so the views of a thousand
 * sessions are one row (`views/<id>.json`) and the map stays small.
 */
export function diskWriteKind(file: string): string {
  return file.split(/[\\/]/).filter(Boolean).slice(-2).join('/')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b[0-9a-f]{12,}\b/gi, '<id>')
    .replace(/\b[a-z0-9]{8}-[0-9a-f]{4}\b/g, '<id>')
    // A process's own files: its pid and instance (the process manager's daemon-d-<pid>-<hex8>.log).
    .replace(/\b\d{2,}-[0-9a-f]{8}\b/g, '<id>')
    .replace(/\d{4}-\d{2}-\d{2}(?:T[\d-]+Z?)?/g, '<date>');
}

/** One write of `bytes` to `file` (a whole file written again, an append, or a database's pages). Cheap: a map bump. */
export function noteDiskWrite(file: string, bytes: number): void {
  if (!(bytes > 0)) return;
  let kind = diskWriteKind(file);
  let t = totals.get(kind);
  if (!t) {
    if (totals.size >= MAX_KINDS) kind = OTHER;
    t = totals.get(kind);
    if (!t) { t = { bytes: 0, writes: 0 }; totals.set(kind, t); }
  }
  t.bytes += bytes;
  t.writes += 1;
}

/** What one page written into a file costs the disk: the memory page (16 KB on Apple silicon). */
export const VM_PAGE_BYTES = process.platform === 'darwin' && process.arch === 'arm64' ? 16_384 : 4096

/**
 * What an append that opens and closes the file costs the disk: at its close the kernel writes the
 * file's last memory page, however few bytes went in (measured 2026-12-19 on the Mac: 300 appends
 * of 200 bytes to a 5 MB file, with appendFile or appendFileSync, 16.2 KB each by the kernel's
 * count). A write to a handle kept open costs nothing then: the kernel writes it later, for many.
 */
export function appendDiskCost(bytes: number): number {
  return bytes > 0 ? Math.ceil(bytes / VM_PAGE_BYTES) * VM_PAGE_BYTES : 0
}

/** One append of `bytes` to `file` that opened and closed it, at what it costs the disk (appendDiskCost). */
export function noteDiskAppend(file: string, bytes: number): void {
  noteDiskWrite(file, appendDiskCost(bytes))
}

/** Writes the helpers did not make because the file already held the text, since the process started. */
const skipped: Tally = { bytes: 0, writes: 0 };
let skippedMarked: Tally = { bytes: 0, writes: 0 };

/** The part of a write that was left out because the file held it already (utils/changed-blocks.ts): bytes, no write. */
export function noteDiskBytesSkipped(bytes: number): void {
  skipped.bytes += bytes;
}

/** One write left out: the file already held these `bytes`. */
export function noteDiskWriteSkipped(bytes: number): void {
  skipped.bytes += bytes;
  skipped.writes += 1;
}

/** Writes left out since the process started. */
export function diskWritesSkipped(): Readonly<Tally> { return { ...skipped }; }

export interface DiskWriteRow { kind: string; bytes: number; writes: number }

/** What each kind of file took since `since` (a copy of the totals; default: since the process started), most bytes first. */
export function diskWritesSince(since: ReadonlyMap<string, Tally> = new Map()): DiskWriteRow[] {
  const rows: DiskWriteRow[] = [];
  for (const [kind, t] of totals) {
    const was = since.get(kind);
    const bytes = t.bytes - (was?.bytes ?? 0);
    if (bytes > 0) rows.push({ kind, bytes, writes: t.writes - (was?.writes ?? 0) });
  }
  return rows.sort((a, b) => b.bytes - a.bytes);
}

/** A copy of the totals per kind since the process started: a mark to read `diskWritesSince` from later. */
export function diskWritesTotals(): Map<string, Tally> {
  return new Map([...totals].map(([k, t]) => [k, { ...t }]));
}

const MB = 1024 * 1024;
const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

/**
 * The sample line's `diskTop`: what the kernel counted for the process since about the last sample
 * line (`kernel`, from the health monitor's minute readings, so up to a minute apart from the rest;
 * left out until a second reading), what the helpers
 * and the WAL checkpointer named of it (`all`), what the helpers left out because the file already
 * held it (`same`), and the top kinds. `kernel` well above `all` is writes nothing names yet.
 */
export function diskTopNote(limit = 14): string {
  const rows = diskWritesSince(marked);
  marked = diskWritesTotals();
  const all = rows.reduce((n, r) => n + r.bytes, 0);
  const same = { bytes: skipped.bytes - skippedMarked.bytes, writes: skipped.writes - skippedMarked.writes };
  skippedMarked = { ...skipped };
  const kernel = kernelTaken - kernelMarked;
  kernelMarked = kernelTaken;
  return `${readings > 1 ? `kernel=${mb(kernel)}MB ` : ''}all=${mb(all)}MB same=${mb(same.bytes)}MB/${same.writes} ${rows.slice(0, limit).map((r) => `${r.kind}=${mb(r.bytes)}MB/${r.writes}`).join(' ')}`.trim();
}

registerSampleNote('diskTop', () => diskTopNote());

registerMemoryHolder({
  name: 'disk-writes.kinds',
  budgetBytes: 1 * MB,
  // A kind is a short path and two numbers, kept three times: the totals, the last sample's copy and disk-burst.ts's minute mark.
  read: () => ({ entries: totals.size, bytes: (totals.size * 2 + marked.size) * 160 }),
});

/** Tests only. */
export function _resetDiskWritesForTesting(): void {
  totals.clear();
  marked = new Map();
  skipped.bytes = 0; skipped.writes = 0;
  skippedMarked = { bytes: 0, writes: 0 };
  readings = 0;
  kernelTaken = 0;
  kernelMarked = 0;
}
