/**
 * Room kept for the minute after a flat battery: a few GiB held while the battery runs out, given
 * back the moment the Mac wakes.
 *
 * On a flat battery macOS writes its memory to /var/vm/sleepimage and turns off. On Apple silicon
 * the kernel asks for a file as large as ALL of the memory, uncompressed, and takes less only when
 * the disk has less, leaving 1 GiB (xnu, IOHibernateIO.cpp: "if free disk space allows, open a file
 * sized up for no compression and all memory saved, but leave at least kIOHibernateDiskFreeSpace
 * bytes free"); then memory pushed out to swap takes what was left. 2026-12-30, a 48 GB Mac with
 * 31.4 GiB free: a 28.4 GiB file, then "low swap: failed to create swapfile", and 0.14 GiB free at
 * the wake, for about a minute. So freeing a few GiB more before the sleep does not help: under
 * about the size of the memory plus the swap it is all taken. Space already taken by a file is not.
 *
 * What it does: at MAKE_PCT or less, on battery or on a charger too weak for the load (battery.ts
 * runsOut: macOS may say "charging" all the way down to the sleep), it takes up to PIECES files of 1 GiB (space
 * only, nothing is written: F_PREALLOCATE), always leaving leaveBytes(), far over what the image
 * needs at least (7 GB that day, on 48 GB of memory; both limits grow with the memory, as that need
 * does): an image that does not fit would lose what was open. It gives them back when
 *   - free space is under releaseFreeBytes() after a wake: this is what they are for. Only a wake
 *     since free space was last seen over it counts: the Mac may wake for a moment while the battery
 *     runs out, and that wake must not give the room to the image that comes after it;
 *   - free space is under it with no hibernation under way: something here needs the room;
 *   - free space is under leaveBytes() with no hibernation under way: as many pieces as bring it back
 *     over (memory pushed out to swap takes gigabytes at once), so the image still fits;
 *   - a charger strong enough charges it, or the charge is over CLEAR_PCT, or the experiment is off;
 *   - the server stops (a restart takes them again): nothing is left behind by an uninstall.
 * While the image grows and no wake was seen, the Mac is going to sleep: they stay.
 *
 * Pieces, not one file: APFS took 17 s to take 4 GiB and 5 s to give it back on that Mac's
 * fragmented disk, so the first GiB is back about a second after the wake.
 *
 * No timer and no clock of its own: the disk watermark calls look() after each of its looks, which
 * come within 2 s of a wake (disk-watermark.ts). The files are in a folder of the log dir under
 * /tmp: files a killed server left are found at the next start and judged the same way, and where no
 * version that knows them ever starts again, macOS's own cleaning of /tmp gives them back.
 * What decides on low free space (the disk alarm, the cleanup) counts the room as free
 * (heldRoomBytes): it is not used, and comes back by itself.
 * Behind the experiment `mac_wake_room`, macOS only, off on an isolated server.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { log } from '../logging/index.js';
import { localProductionLogDir } from '../lib/daemon-dir.js';
import { lastWokeAt } from '../lib/sleep-ledger.js';
import { runsOut, type ChargerReading } from './battery.js';

const GiB = 1024 ** 3;

export const PIECE_BYTES = 1 * GiB;
export const PIECES = 8;
/** The charge at which the room is taken: 5 to 15 minutes before the sleep on battery. */
export const MAKE_PCT = 9;
export const CLEAR_PCT = 12;
/** Free space left whatever it takes, so the image always fits: 20 GiB on 48 GiB of memory. */
export const leaveBytes = (memory: number): number => Math.max(20 * GiB, (memory * 5) / 12);
/**
 * A take leaves a piece more than that: the first of the image's growth, too small to be told from
 * anything else, then gives nothing back.
 */
const takeLeaves = (memory: number): number => leaveBytes(memory) + PIECE_BYTES;
/** Under this the room goes back: 12 GiB on 48 GiB of memory. */
export const releaseFreeBytes = (memory: number): number => Math.max(12 * GiB, memory / 4);
/** After giving the room back, it is not taken again for this long (a loose charger cable). */
export const REMAKE_AFTER_MS = 5 * 60_000;
const BATTERY_EVERY_MS = 55_000;
const BATTERY_EVERY_HIGH_MS = 5 * 60_000;

export interface ReserveInput {
  enabled: boolean;
  /** Pieces held now. */
  held: number;
  battery: ChargerReading | null;
  /** Free bytes, as statfs reads them. */
  free: number;
  /** The machine's memory, bytes. */
  memory: number;
  /** The hibernation image has grown and its space is not back yet (the watermark's credit). */
  imageOut: boolean;
  /** This machine keeps a hibernation image on the same disk. */
  hibernates: boolean;
  /** The Mac woke since free space was last seen over releaseFreeBytes() with no image out. */
  wokeSince: boolean;
  /** Milliseconds since the last release; null: none. */
  sinceRelease: number | null;
}

export type ReserveStep = { do: 'nothing' } | { do: 'take'; pieces: number } | { do: 'release'; why: string; /** This many; none given: all. */ pieces?: number };

/** What to do now. Pure, for tests. */
export function reserveStep(i: ReserveInput): ReserveStep {
  const charging = i.battery !== null && !runsOut(i.battery);
  const low = i.free < releaseFreeBytes(i.memory);
  if (i.held > 0) {
    if (!i.enabled) return { do: 'release', why: 'off' };
    if (low && i.wokeSince) return { do: 'release', why: 'woke with little free space' };
    if (low && !i.imageOut) return { do: 'release', why: 'free space is low' };
    if (charging) return { do: 'release', why: 'charging' };
    if (i.battery !== null && i.battery.pct >= CLEAR_PCT) return { do: 'release', why: 'battery is up' };
    const short = Math.ceil((leaveBytes(i.memory) - i.free) / PIECE_BYTES);
    if (short > 0 && !i.imageOut) return { do: 'release', why: 'the image needs the space', pieces: Math.min(short, i.held) };
  }
  if (!i.enabled || !i.hibernates || i.imageOut || i.battery === null || charging || i.battery.pct > MAKE_PCT) return { do: 'nothing' };
  if (i.sinceRelease !== null && i.sinceRelease < REMAKE_AFTER_MS) return { do: 'nothing' };
  // A take the Mac's sleep cut short is topped up.
  const pieces = Math.min(PIECES - i.held, Math.floor((i.free - takeLeaves(i.memory)) / PIECE_BYTES));
  return pieces >= 1 ? { do: 'take', pieces } : { do: 'nothing' };
}

export interface ReserveFiles {
  /** The pieces on disk, by path. */
  list(): Promise<string[]>;
  /** Takes one more piece; throws when it cannot (and leaves nothing behind). */
  take(): Promise<void>;
  remove(file: string): Promise<void>;
}

export interface ReserveDeps {
  files: ReserveFiles;
  battery(): Promise<ChargerReading | null>;
  enabled(): Promise<boolean>;
  free(): Promise<number | null>;
  memory: number;
  now?: () => number;
  wokeAt?: () => number | undefined;
}

export interface WatermarkLook {
  /** When the look began: a look the sleep froze in the middle is dated before the sleep. */
  at: number;
  availBytes: number;
  imageCreditBytes: number;
  hibernates: boolean;
}

export interface WakeReserve {
  look(l: WatermarkLook): Promise<void>;
  /** Gives the room back and takes no more. */
  stop(): Promise<void>;
}

export function createWakeReserve(deps: ReserveDeps): WakeReserve {
  const now = deps.now ?? Date.now;
  const wokeAt = deps.wokeAt ?? lastWokeAt;
  let held: string[] | null = null;
  let ampleAt = now();
  let releasedAt: number | null = null;
  let reading: ChargerReading | null = null;
  let readAt = -Infinity;
  let busy: Promise<void> | null = null;
  let stopped = false;

  const battery = async (): Promise<ChargerReading | null> => {
    const every = reading !== null && reading.pct > 2 * CLEAR_PCT ? BATTERY_EVERY_HIGH_MS : BATTERY_EVERY_MS;
    // Clock set back or slept through: the wall clock says when the reading is old either way.
    if (Math.abs(now() - readAt) < every) return reading;
    reading = await deps.battery();
    readAt = now();
    return reading;
  };
  const wokeAfter = (t: number): boolean => { const w = wokeAt(); return w !== undefined && w > t; };

  const release = async (why: string, pieces?: number): Promise<void> => {
    const had = held ?? [];
    for (const f of pieces === undefined ? had : had.slice(-pieces)) await deps.files.remove(f);
    held = await deps.files.list();
    releasedAt = now();
    log.web.info('wake room: given back', { why, pieces: had.length - held.length, left: held.length });
  };

  const take = async (pieces: number): Promise<void> => {
    const began = now();
    let n = 0;
    for (; n < pieces; n++) {
      // The room is taken over half a minute: stop once the Mac slept, or something else took space.
      const free = await deps.free();
      if (stopped || wokeAfter(began) || free === null || free - PIECE_BYTES < takeLeaves(deps.memory)) break;
      try {
        await deps.files.take();
      } catch (err) {
        log.web.warn('wake room: a piece could not be taken', { error: err instanceof Error ? err.message : String(err) });
        // Not again at every look: after the wait of a release.
        releasedAt = now();
        break;
      }
    }
    held = await deps.files.list();
    log.web.info('wake room: taken, so a sleep on an empty battery leaves space for the wake', { pieces: held.length, asked: pieces, pct: reading?.pct, chargerW: reading?.chargerW });
  };

  const judge = async (l: WatermarkLook): Promise<void> => {
    // Not while an image is out: enough free just after the wake may be gone seconds later, to the
    // same wake.
    if (l.imageCreditBytes === 0 && l.availBytes >= releaseFreeBytes(deps.memory)) ampleAt = l.at;
    try {
      held ??= await deps.files.list();
      const enabled = await deps.enabled();
      // With nothing held and nothing to do, the battery is not read at all.
      if (held.length === 0 && (!enabled || !l.hibernates)) return;
      const base = {
        enabled, held: held.length, free: l.availBytes, memory: deps.memory, imageOut: l.imageCreditBytes > 0, hibernates: l.hibernates,
        wokeSince: wokeAfter(ampleAt), sinceRelease: releasedAt === null ? null : now() - releasedAt,
      };
      // At a wake the room goes back before anything else runs: no battery read in front of it.
      const urgent = held.length > 0 ? reserveStep({ ...base, battery: null }) : null;
      const step = urgent?.do === 'release' ? urgent : reserveStep({ ...base, battery: await battery() });
      if (step.do === 'release') await release(step.why, step.pieces);
      else if (step.do === 'take') await take(step.pieces);
    } catch (err) {
      log.web.warn('wake room: look failed', { error: err instanceof Error ? err.message : String(err) });
    }
  };

  return {
    async look(l) {
      if (busy || stopped) return;
      busy = judge(l);
      await busy;
      busy = null;
    },
    async stop() {
      stopped = true;
      await busy;
      if (held !== null && held.length > 0) await release('the server stops');
    },
  };
}

const PIECE_NAME = /^room-\d+\.bin$/;

async function listPieces(dir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(dir)).filter((n) => PIECE_NAME.test(n)).sort().map((n) => path.join(dir, n));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

/**
 * Takes the space of a file without writing it: fcntl F_PREALLOCATE (42) with a fstore_t of
 * F_ALLOCATEALL (4) from F_PEOFPOSMODE (3), all or nothing. Neither Node nor Bun has it for macOS;
 * macOS's own perl does.
 */
const TAKE_PL = 'use Fcntl; my($p,$n)=@ARGV; sysopen(my $f,$p,O_RDWR|O_CREAT|O_EXCL,0600) or die "open: $!\\n";'
  + ' my $s=pack("Liqqq",4,3,0,$n,0); defined fcntl($f,42,$s) or die "preallocate: $!\\n"; truncate($f,$n) or die "truncate: $!\\n";';

export function reserveFilesIn(dir: string, run: (program: string, args: string[]) => Promise<unknown>): ReserveFiles {
  const list = () => listPieces(dir);
  return {
    list,
    async take() {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      const have = new Set(await list());
      let n = 0;
      while (have.has(path.join(dir, `room-${n}.bin`))) n++;
      const file = path.join(dir, `room-${n}.bin`);
      try {
        await run('/usr/bin/perl', ['-e', TAKE_PL, file, String(PIECE_BYTES)]);
      } catch (err) {
        await fsp.rm(file, { force: true });
        throw err;
      }
    },
    remove: (file) => fsp.rm(file, { force: true }),
  };
}

/** Where this machine's room is. */
const roomDir = (): string => path.join(localProductionLogDir(), 'wake-room');

/**
 * The bytes the room takes now from the disk `at` is on: 0 with none held. They count as free where
 * low free space is judged, or a room of 8 GiB would ring the disk alarm it has nothing to do with.
 */
export async function heldRoomBytes(at: string, dir = roomDir(), platform: string = process.platform): Promise<number> {
  if (platform !== 'darwin') return 0;
  try {
    const pieces = await listPieces(dir);
    if (pieces.length === 0) return 0;
    // The volumes of one APFS container report the same blocks and share their free space.
    const [a, b] = await Promise.all([fsp.statfs(at), fsp.statfs(dir)]);
    if (a.blocks !== b.blocks || a.bsize !== b.bsize) return 0;
    // What they take, not their number: one may be on its way in, or left empty by a take cut short.
    return (await Promise.all(pieces.map((f) => fsp.stat(f)))).reduce((sum, s) => sum + s.blocks * 512, 0);
  } catch {
    return 0;
  }
}

/** The room of this machine, or null where there is none to keep (not macOS, an isolated server). */
export async function startWakeReserve(): Promise<WakeReserve | null> {
  if (process.platform !== 'darwin') return null;
  if (!(await (await import('./search/semantic-default.js')).isRealInstall())) return null;
  const dir = roomDir();
  const [{ readBatteryAndCharger }, { execFile }, { promisify }, { freeBytesAt }] = await Promise.all([
    import('./battery.js'), import('../lib/spawn-off-thread.js'), import('node:util'), import('./disk-reserve.js'),
  ]);
  const execFileAsync = promisify(execFile);
  return createWakeReserve({
    files: reserveFilesIn(dir, (program, args) => execFileAsync(program, args, { timeout: 60_000 })),
    battery: () => readBatteryAndCharger(CLEAR_PCT),
    free: () => freeBytesAt(path.dirname(dir)),
    memory: os.totalmem(),
    enabled: async () => {
      const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('./config-manager.js'), import('./experimental.js')]);
      return experimentalEnabled((await getConfig({ view: true })).experimental, 'mac_wake_room');
    },
  });
}
