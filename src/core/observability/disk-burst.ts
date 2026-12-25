/**
 * A minute in which this process wrote a lot to disk says what it wrote, while it can still be seen.
 *
 * Why (2026-12-11): the live server wrote 3.2 GB in four minutes (20:55 to 20:59Z, 824 to 1028 MB a
 * minute against about 15 MB in a usual one) and pushed the day over the `disk.written` alarm. The
 * next memory sample line came minutes later, its `diskTop` named none of it, and nothing else in
 * the log did either: the writer could not be found afterwards.
 *
 * How: the health monitor hands each minute's kernel count here (noteDiskMinute), never its first
 * reading (the process's whole life). A minute over DISK_BURST_BYTES logs one warn line, at most one
 * per DISK_BURST_QUIET_MS, with the kinds of file the helpers and the WAL checkpointer named in that
 * minute and the regular files the process holds open for writing that grew over GROW_LOOK_MS
 * (two lsof readings, started off the loop with a deadline: a file written over minutes is open
 * and growing while it is written; the databases, always open, show only when they grow). A
 * machine without lsof logs the line without the files.
 */

import os from 'node:os';
import { execFile } from '../../lib/spawn-off-thread.js';
import { log } from '../../logging/index.js';
import { diskWriteKind, diskWritesSince, diskWritesTotals } from './disk-writes.js';
import { lsofProgram } from '../../utils/lsof-program.js'

/** A minute that wrote this much is a burst (a usual minute of the live server: 5 to 60 MB). */
export const DISK_BURST_BYTES = 200 * 1024 * 1024;
/** At most one burst line per this long: a burst of several minutes is told once. */
export const DISK_BURST_QUIET_MS = 10 * 60_000;
/** The time between the two readings of the open files. */
export const GROW_LOOK_MS = 2_000;
const LSOF_DEADLINE_MS = 5_000;
const MB = 1024 * 1024;
const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

/** Regular files held open for writing, by path: their size. */
export type OpenSizes = Map<string, number>;

/** The regular files in `lsof -F fatsn` output held open for writing (`w` or `u`), with their sizes. */
export function parseLsofWritable(out: string): OpenSizes {
  const seen: OpenSizes = new Map();
  let access = '';
  let type = '';
  let size = 0;
  for (const line of out.split('\n')) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'f') { access = ''; type = ''; size = 0; }
    else if (tag === 'a') access = value;
    else if (tag === 't') type = value;
    else if (tag === 's') size = Number(value) || 0;
    else if (tag === 'n' && type === 'REG' && (access === 'w' || access === 'u')) {
      seen.set(value, Math.max(seen.get(value) ?? 0, size));
    }
  }
  return seen;
}

/** A file's kind for the log, with the home folder as `~` (a file right under it never shows its owner's name). */
export function burstKind(file: string, home = os.homedir()): string {
  return diskWriteKind(home && file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);
}

/** The files that grew between two readings (a file new in the later one: its whole size), most first. */
export function grownFiles(before: OpenSizes, after: OpenSizes, limit = 8, home = os.homedir()): Array<{ kind: string; bytes: number }> {
  const byKind = new Map<string, number>();
  for (const [file, size] of after) {
    const grew = size - (before.get(file) ?? 0);
    if (grew > 0) byKind.set(burstKind(file, home), (byKind.get(burstKind(file, home)) ?? 0) + grew);
  }
  return [...byKind].map(([kind, bytes]) => ({ kind, bytes })).sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}

async function defaultOpenWritable(): Promise<OpenSizes | null> {
  return new Promise((resolve) => {
    execFile(lsofProgram(), ['-n', '-P', '-w', '-p', String(process.pid), '-F', 'fatsn'],
      { timeout: LSOF_DEADLINE_MS, maxBuffer: 16 * MB, encoding: 'utf-8' },
      (err, stdout) => resolve(err && !stdout ? null : parseLsofWritable(String(stdout ?? ''))));
  });
}

let openWritable: () => Promise<OpenSizes | null> = defaultOpenWritable;
let growLookMs = GROW_LOOK_MS;
let lastToldAt = 0;
/** The helpers' totals at the last minute handed in. */
let minuteMark: ReadonlyMap<string, { bytes: number; writes: number }> = new Map();

/** One minute's kernel count of bytes written by this process; a burst is logged. Never throws. */
export async function noteDiskMinute(bytes: number, now = Date.now()): Promise<boolean> {
  const named = diskWritesSince(minuteMark);
  minuteMark = diskWritesTotals();
  if (!(bytes >= DISK_BURST_BYTES) || now - lastToldAt < DISK_BURST_QUIET_MS) return false;
  lastToldAt = now;
  const before = await openWritable().catch(() => null);
  if (before) await new Promise((r) => setTimeout(r, growLookMs));
  const after = before ? await openWritable().catch(() => null) : null;
  const namedBytes = named.reduce((n, r) => n + r.bytes, 0);
  log.obs.warn('disk: this process wrote a burst to disk this minute', {
    writtenMb: mb(bytes),
    namedMb: mb(namedBytes),
    named: named.slice(0, 8).map((r) => `${r.kind}=${mb(r.bytes)}MB/${r.writes}`).join(' '),
    grewWhileOpen: !before || !after ? 'unknown (lsof did not answer)'
      : grownFiles(before, after).map((f) => `${f.kind}=+${mb(f.bytes)}MB`).join(' ') || `none in ${growLookMs / 1000} s`,
  });
  return true;
}

/** Tests only. */
export function _setDiskBurstForTesting(o: { openWritable?: () => Promise<OpenSizes | null>; growLookMs?: number } = {}): void {
  openWritable = o.openWritable ?? defaultOpenWritable;
  growLookMs = o.growLookMs ?? GROW_LOOK_MS;
  lastToldAt = 0;
  minuteMark = new Map();
}
