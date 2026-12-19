/**
 * The disk floor for a heavy temporary writer that Walnut's own code starts on a machine people
 * work on: a restore drill's copy of the whole backup, a `web --ephemeral` copy of the data dir and
 * the test server that writes into it. The same floors and the same ledger as the scripts' wrapper,
 * scripts/lib/disk-floor.sh (a recording, a heavy test): one floor, never a second.
 *
 * Why (2026-12-19 on the maintainer's Mac): free space fell by 4 to 12 GB in 17 stretches of about
 * 40 minutes, down to 21.2 GB, and each stretch ended when a Walnut temporary writer ended: a
 * restore drill's 12.9 GB copy, test servers on copies of the data dir (one of them left running
 * for 68 minutes), a deploy's stage. Each was checked for room on its own, or not at all, and none
 * knew the others were writing at the same time.
 *
 *  - To start, a writer needs DISK_FLOOR_START_GB (13 GiB) plus what it expects to write, on top
 *    of what the other running writers on the same volume reserved and have not written yet.
 *  - While it runs, it ends itself once the disk falls under DISK_FLOOR_STOP_GB (11 GiB).
 *  - It removes its temporary data when it ends (each writer's own code), and its ledger line goes
 *    with it; the line of a writer that was killed is skipped once its process is gone.
 *
 * The ledger: one file per running writer under reserveDir(), one tab-separated line
 *   <pid> <need bytes> <free bytes at its start> <volume id> <started ms> <label>
 * read by disk-floor.sh too. What a writer still holds back from the others is its need minus what
 * the disk lost since it started (never below 0): exact with one writer, an estimate with several.
 *
 * GITHUB_ACTIONS=true (a CI runner nobody works on): no floor, as in disk-floor.sh.
 * Ratchet: tests/core/disk-reserve-ratchet.test.ts (every temporary folder in src/ is either known
 * small or reserves through this module).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const GiB = 1024 ** 3;

const int = (v: string | undefined, d: number): number => (v && /^\d+$/.test(v) ? Number(v) : d);
/** Under this while it runs, a writer ends itself (GiB). */
export const stopFloorBytes = (): number => int(process.env.DISK_FLOOR_STOP_GB, 11) * GiB;
/** To start, a writer needs this plus what it expects to write (GiB). */
export const startFloorBytes = (): number => int(process.env.DISK_FLOOR_START_GB, 13) * GiB;

/** Where the ledger lives: shared by every process of this user, whatever its data dir. */
export function reserveDir(): string {
  return process.env.WALNUT_DISK_RESERVE_DIR || path.join(os.homedir(), '.local', 'state', 'walnut-disk-floor');
}

/** Free bytes a non-root user can use where `dir` is; null when the file system does not say. */
export async function freeBytesAt(dir: string): Promise<number | null> {
  try {
    const st = await fsp.statfs(dir);
    const free = Number(st.bavail) * Number(st.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

export interface Reservation {
  pid: number;
  needBytes: number;
  startFreeBytes: number;
  dev: number;
  startedMs: number;
  label: string;
  file: string;
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

/** A writer's line older than this is not counted, whatever its pid says (a pid reused). */
const STALE_MS = 24 * 3600 * 1000;

/** The running writers' lines (a dead writer's line is removed). */
export async function readReservations(dir = reserveDir()): Promise<Reservation[]> {
  let names: string[] = [];
  try { names = await fsp.readdir(dir) } catch { return [] }
  const out: Reservation[] = [];
  for (const n of names) {
    if (!n.endsWith('.res')) continue;
    const file = path.join(dir, n);
    let line = '';
    try { line = (await fsp.readFile(file, 'utf8')).split('\n')[0] } catch { continue }
    const [pid, need, start, dev, at, ...label] = line.split('\t');
    const r: Reservation = { pid: Number(pid), needBytes: Number(need), startFreeBytes: Number(start), dev: Number(dev), startedMs: Number(at), label: label.join(' '), file };
    if (![r.needBytes, r.startFreeBytes, r.dev, r.startedMs].every(Number.isFinite)) continue;
    if (!alive(r.pid) || Date.now() - r.startedMs > STALE_MS) { await fsp.rm(file, { force: true }).catch(() => {}); continue }
    out.push(r);
  }
  return out;
}

/** What writer `r` may still write: its need minus what the disk lost since it started. */
export function outstandingBytes(r: Pick<Reservation, 'needBytes' | 'startFreeBytes'>, freeNow: number): number {
  return Math.max(0, r.needBytes - Math.max(0, r.startFreeBytes - freeNow));
}

const gb = (b: number) => `${(b / GiB).toFixed(1)} GiB`;

export interface ReserveOptions {
  /** Where the writer writes (its volume is the one judged). */
  path: string;
  /** What it expects to write, in bytes. */
  needBytes: number;
  /** In a person's words: "the restore drill", "a test server on a copy of the data". */
  label: string;
  /** Tests: the free bytes (a fake small disk). */
  freeBytes?: (dir: string) => Promise<number | null>;
  /** Tests: the ledger's folder. */
  dir?: string;
  /** The process the line is for (default this one). */
  pid?: number;
}

/**
 * Why a writer that is running must stop now: the disk where it writes fell under the stop floor.
 * Null while there is room, or when the free space cannot be read.
 */
export async function diskStopReason(where: string, label: string, readFree: (dir: string) => Promise<number | null> = freeBytesAt): Promise<string | null> {
  if (process.env.GITHUB_ACTIONS === 'true') return null;
  const f = await readFree(where);
  if (f === null || f >= stopFloorBytes()) return null;
  return `${label} was stopped: the disk fell to ${gb(f)} free while it ran, under the ${gb(stopFloorBytes())} floor a run keeps (the Walnut server stops writing under 5 GiB); free space and run it again`;
}

export interface DiskReservation {
  /** Why the writer must stop now (the disk under the stop floor), or null. */
  stopReason(): Promise<string | null>;
  /**
   * The line is for process `pid` from now on (a launcher that hands its work to a server it
   * started): it stays when this process exits, and goes once that one is gone.
   */
  handTo(pid: number): Promise<void>;
  /** Its line goes: call when the writer ends, after it removed its temporary data. */
  release(): Promise<void>;
}

export type ReserveResult = { ok: true; reservation: DiskReservation } | { ok: false; reason: string };

/**
 * Asks for room for one heavy temporary writer. Refused (with the reason in a person's words) when
 * the disk would fall under the start floor once this and the other running writers wrote what they
 * expect; a free space that cannot be read refuses nothing (the stop check keeps trying).
 */
export async function reserveDisk(opts: ReserveOptions): Promise<ReserveResult> {
  const readFree = opts.freeBytes ?? freeBytesAt;
  const dir = opts.dir ?? reserveDir();
  const noop: DiskReservation = { stopReason: async () => null, handTo: async () => {}, release: async () => {} };
  if (process.env.GITHUB_ACTIONS === 'true') return { ok: true, reservation: noop };
  const free = await readFree(opts.path);
  let dev = 0;
  try { dev = (await fsp.stat(opts.path)).dev } catch { /* a folder not made yet: judged by its parent below */ }
  if (!dev) { try { dev = (await fsp.stat(path.dirname(opts.path))).dev } catch { /* no volume id: counted with every writer */ } }
  const need = Math.max(0, Math.round(opts.needBytes));
  const stopReason = () => diskStopReason(opts.path, opts.label, readFree);
  if (free !== null) {
    const others = (await readReservations(dir)).filter((r) => !dev || !r.dev || r.dev === dev);
    const held = others.reduce((n, r) => n + outstandingBytes(r, free), 0);
    if (free - held < startFloorBytes() + need) {
      const busy = others.length
        ? `, and ${others.map((r) => r.label).join(', ')} ${others.length === 1 ? 'holds' : 'hold'} ${gb(held)} of it for what ${others.length === 1 ? 'it has' : 'they have'} yet to write`
        : '';
      return { ok: false, reason: `${opts.label} did not start: this disk has ${gb(free)} free${busy}, and a run needs ${gb(startFloorBytes())} plus the ${gb(need)} it writes; free space, or run it again once the others end` };
    }
  }
  await fsp.mkdir(dir, { recursive: true }).catch(() => {});
  const pid = opts.pid ?? process.pid;
  const file = path.join(dir, `${pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.res`);
  const lineFor = (p: number) => [p, need, free ?? 0, dev, Date.now(), opts.label.replace(/[\t\n]/g, ' ')].join('\t');
  const line = lineFor(pid);
  // A ledger that cannot be written refuses nothing: this writer is only not seen by the others.
  await fsp.writeFile(file, line + '\n').catch(() => {});
  let released = false;
  const release = async () => { if (released) return; released = true; await fsp.rm(file, { force: true }).catch(() => {}) };
  // A process that ends without calling release (an exit on a signal handler's path) takes its line
  // with it; a SIGKILL leaves it, and the next reader skips it once the pid is gone.
  const onExit = () => { try { fs.rmSync(file, { force: true }) } catch { /* best-effort */ } };
  process.once('exit', onExit);
  const handTo = async (p: number) => {
    process.off('exit', onExit);
    await fsp.writeFile(file + '.tmp', lineFor(p) + '\n').then(() => fsp.rename(file + '.tmp', file)).catch(() => {});
  };
  return { ok: true, reservation: { stopReason, handTo, release: async () => { process.off('exit', onExit); await release() } } };
}
