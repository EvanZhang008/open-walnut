/**
 * The disk floor for a heavy temporary writer that Walnut's own code starts on a machine people
 * work on: a restore drill's copy of the whole backup, a `web --ephemeral` copy of the data dir and
 * the test server that writes into it. The same floors and the same ledger as the scripts' wrapper,
 * scripts/lib/disk-floor.sh (a recording, a heavy test): one floor, never a second.
 *
 * Why (2026-12-19 on the maintainer's Mac): free space fell by 4 to 12 GB in 17 stretches of about
 * 40 minutes, down to 21.2 GB, and most stretches ended when a Walnut temporary writer ended: a
 * restore drill's 12.9 GB copy, test servers on copies of the data dir (one of them left running
 * for 68 minutes), a deploy's stage. Each was checked for room on its own, or not at all, and none
 * knew the others were writing at the same time.
 *
 *  - To start, a writer needs DISK_FLOOR_START_GB (13 GiB) plus what it expects to write, on top
 *    of what the other running writers on the same volume reserved and have not written yet.
 *  - While it runs, it ends itself once the disk falls under DISK_FLOOR_STOP_GB (11 GiB).
 *  - A writer may pass a floor of its own (floorBytes, stopBytes): a git gc, which gives space back
 *    when it ends (integrations/git-repack-room.ts), and a test server, which keeps to the line this
 *    machine sets for its tests (testRunFloors; commands/ephemeral-disk.ts).
 *  - It removes its temporary data when it ends (each writer's own code), and its ledger line goes
 *    with it; the line of a writer that was killed is skipped once its process is gone.
 *
 * The ledger: one file per running writer under reserveDir(), one tab-separated line
 *   <pid> <need bytes> <free bytes at its start> <volume id> <started ms> <label>
 * read by disk-floor.sh too. What a writer still holds back from the others is its need minus what
 * the disk lost since it started (never below 0): exact with one writer, an estimate with several.
 * Writers on another volume are not counted (two APFS volumes of one container share their free
 * space but not their id: today every writer here writes to the user's temp and state folders).
 * A line's process must still run and must not have started after the line (a pid reused); a
 * folder lock (.lock) is held over the read of the others' lines and the write of a new one.
 *
 * GITHUB_ACTIONS=true (a CI runner nobody works on): no floor on the runner's own disk, as in
 * disk-floor.sh. A disk reading the caller hands in (freeBytes: a stand-in disk) is judged there too,
 * so what the floor promises holds on CI as anywhere (2026-12-19: the drill's floor tests passed on
 * the Mac and failed on the Linux runner, where every reserve answered yes).
 * Ratchet: tests/core/disk-reserve-ratchet.test.ts (every temporary folder in src/ is either known
 * small or reserves through this module).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from '../lib/spawn-off-thread.js';
import { noteDiskWrite } from './observability/disk-writes.js';
import { removeTree } from '../utils/remove-tree.js';

const GiB = 1024 ** 3;

const int = (v: string | undefined, d: number): number => (v && /^\d+$/.test(v) ? Number(v) : d);
/** Under this while it runs, a writer ends itself (GiB). */
export const stopFloorBytes = (): number => int(process.env.DISK_FLOOR_STOP_GB, 11) * GiB;
/** To start, a writer needs this plus what it expects to write (GiB). */
export const startFloorBytes = (): number => int(process.env.DISK_FLOOR_START_GB, 13) * GiB;

/**
 * The floors of a test run on this machine: the environment, then the machine's own line for its
 * tests and recordings (~/.config/walnut/disk-floor.env, the file scripts/lib/disk-floor.sh reads),
 * then the defaults above. Never for a writer the product needs (a restore drill): that keeps
 * startFloorBytes and stopFloorBytes, whatever line a machine sets for its tests. A git rewrite that
 * only saves space keeps to it for a week (integrations/git-repack-room.ts).
 */
export function testRunFloors(): { startBytes: number; stopBytes: number } {
  let text = '';
  try { text = fs.readFileSync(process.env.WALNUT_DISK_FLOOR_ENV || path.join(os.homedir(), '.config', 'walnut', 'disk-floor.env'), 'utf8') } catch { /* no line set on this machine */ }
  const line = (name: string): string | undefined => [...text.matchAll(new RegExp(`^${name}=(\\d+)\\s*$`, 'gm'))].at(-1)?.[1];
  const floor = (name: string, d: number): number => int(process.env[name], int(line(name), d)) * GiB;
  return { startBytes: floor('DISK_FLOOR_START_GB', 13), stopBytes: floor('DISK_FLOOR_STOP_GB', 11) };
}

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

/** When process `pid` started (ms), or null when ps cannot say. */
function processStartMs(pid: number): Promise<number | null> {
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 3_000, env: { ...process.env, LC_ALL: 'C' } }, (err, out) => {
      const t = err ? NaN : Date.parse(String(out).trim().replace(/\s+/g, ' '));
      resolve(Number.isFinite(t) ? t : null);
    });
  });
}

/** A writer's line older than this is not counted, whatever its pid says. */
const STALE_MS = 24 * 3600 * 1000;
/**
 * A line is written by its process (or handed to one already running), so a process that started
 * later than its line holds the pid of a writer that is gone (a pid reused). Slack for lstart's
 * whole seconds and a clock step.
 */
const START_SLACK_MS = 60_000;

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
    let gone = !alive(r.pid) || Date.now() - r.startedMs > STALE_MS;
    if (!gone) { const began = await processStartMs(r.pid); gone = began !== null && began > r.startedMs + START_SLACK_MS }
    if (gone) { await fsp.rm(file, { force: true }).catch(() => {}); continue }
    out.push(r);
  }
  return out;
}

/** A lock older than this was left by a process killed while it held it. */
const LOCK_STALE_MS = 60_000;
/**
 * Runs `fn` holding the ledger's lock (a folder, as disk-floor.sh takes it), so two writers that
 * start together do not both read the room the other is about to take. A lock that cannot be had
 * within a few seconds is not waited for: the start goes on without it.
 */
async function withLedgerLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const lock = path.join(dir, '.lock');
  await fsp.mkdir(dir, { recursive: true }).catch(() => {});
  let held = false;
  for (let i = 0; i < 60 && !held; i++) {
    try { await fsp.mkdir(lock); held = true; break } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') break;
      const st = await fsp.stat(lock).catch(() => null);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) { await removeTree(lock).catch(() => {}); continue }
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try { return await fn() } finally { if (held) await fsp.rmdir(lock).catch(() => {}) }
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
  /**
   * What must stay free beside the need, for a writer that ends by freeing space and must fit small
   * disks too (a git gc: integrations/git-repack-room.ts). Default: the start floor.
   */
  floorBytes?: number;
  /** The free space under which it ends itself while it runs. Default: the stop floor. */
  stopBytes?: number;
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
export async function diskStopReason(where: string, label: string, readFree: (dir: string) => Promise<number | null> = freeBytesAt, floor = stopFloorBytes()): Promise<string | null> {
  if (noFloorHere(readFree)) return null;
  const f = await readFree(where);
  if (f === null || f >= floor) return null;
  return `${label} was stopped: the disk fell to ${gb(f)} free while it ran, under the ${gb(floor)} floor a run keeps (the Walnut server stops writing under 5 GiB); free space and run it again`;
}

/** No floor: a CI runner's own disk (a reading handed in is judged everywhere). */
function noFloorHere(readFree: (dir: string) => Promise<number | null>): boolean {
  return process.env.GITHUB_ACTIONS === 'true' && readFree === freeBytesAt;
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
  if (noFloorHere(readFree)) return { ok: true, reservation: noop };
  const free = await readFree(opts.path);
  let dev = 0;
  try { dev = (await fsp.stat(opts.path)).dev } catch { /* a folder not made yet: judged by its parent below */ }
  if (!dev) { try { dev = (await fsp.stat(path.dirname(opts.path))).dev } catch { /* no volume id: counted with every writer */ } }
  const need = Math.max(0, Math.round(opts.needBytes));
  const floor = opts.floorBytes ?? startFloorBytes();
  const stopReason = () => diskStopReason(opts.path, opts.label, readFree, opts.stopBytes);
  const pid = opts.pid ?? process.pid;
  const file = path.join(dir, `${pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.res`);
  const lineFor = (p: number) => [p, need, free ?? 0, dev, Date.now(), opts.label.replace(/[\t\n]/g, ' ')].join('\t');
  const refused = await withLedgerLock(dir, async (): Promise<string | null> => {
    if (free !== null) {
      const others = (await readReservations(dir)).filter((r) => !dev || !r.dev || r.dev === dev);
      const held = others.reduce((n, r) => n + outstandingBytes(r, free), 0);
      if (free - held < floor + need) {
        const busy = others.length
          ? `, and ${others.map((r) => r.label).join(', ')} ${others.length === 1 ? 'holds' : 'hold'} ${gb(held)} of it for what ${others.length === 1 ? 'it has' : 'they have'} yet to write`
          : '';
        return `${opts.label} did not start: this disk has ${gb(free)} free${busy}, and a run needs ${gb(floor)} plus the ${gb(need)} it writes; free space, or run it again once the others end`;
      }
    }
    // A ledger that cannot be written refuses nothing: this writer is only not seen by the others.
    const text = lineFor(pid) + '\n';
    await fsp.writeFile(file, text).then(() => noteDiskWrite(file, text.length)).catch(() => {});
    return null;
  });
  if (refused) return { ok: false, reason: refused };
  let released = false;
  const release = async () => { if (released) return; released = true; await fsp.rm(file, { force: true }).catch(() => {}) };
  // A process that ends without calling release (an exit on a signal handler's path) takes its line
  // with it; a SIGKILL leaves it, and the next reader skips it once the pid is gone.
  const onExit = () => { try { fs.rmSync(file, { force: true }) } catch { /* best-effort */ } };
  process.once('exit', onExit);
  const handTo = async (p: number) => {
    process.off('exit', onExit);
    const text = lineFor(p) + '\n';
    await fsp.writeFile(file + '.tmp', text).then(() => { noteDiskWrite(file, text.length); return fsp.rename(file + '.tmp', file) }).catch(() => {});
  };
  return { ok: true, reservation: { stopReason, handTo, release: async () => { process.off('exit', onExit); await release() } } };
}
