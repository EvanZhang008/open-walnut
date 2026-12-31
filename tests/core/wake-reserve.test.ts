/**
 * Room kept for the wake after an empty battery (src/core/wake-reserve.ts): taken at a low charge,
 * out of reach of macOS's hibernation image, given back at the wake.
 */
import { describe, it, expect, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-wakeroom-test'));

import {
  createWakeReserve, heldRoomBytes, reserveFilesIn, reserveStep,
  leaveBytes, releaseFreeBytes, MAKE_PCT, CLEAR_PCT, PIECE_BYTES, PIECES, REMAKE_AFTER_MS, type ReserveInput,
} from '../../src/core/wake-reserve.js';
import { MinuteCollector } from '../../src/core/health-monitor/collect.js';
import { BUILTIN_ALARMS } from '../../src/core/health-monitor/alarms.js';
import { localDiskLow, localUnderFreeTarget } from '../../src/core/task-dir-sweep.js';
import { readBatteryAndCharger, type ChargerReading } from '../../src/core/battery.js';
import {
  CRITICAL_MIN_AVAIL_BYTES, isDiskWriteBlocked, resetDiskWatermarkForTest, startDiskWatermarkMonitor,
  _setHibernationImageReaderForTest, _setStatfsForTest,
} from '../../src/core/disk-watermark.js';
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js';

const GiB = 1024 ** 3;
const MEMORY = 48 * GiB;
const LEAVE_BYTES = leaveBytes(MEMORY);
const RELEASE_FREE_BYTES = releaseFreeBytes(MEMORY);
const batt = (pct: number, onAc = false, charging: boolean | null = false, chargerW: number | null = null): ChargerReading => ({ pct, onAc, remainingMin: null, charging, chargerW });
const base: ReserveInput = { enabled: true, held: 0, battery: batt(8), free: 31 * GiB, memory: MEMORY, imageOut: false, hibernates: true, wokeSince: false, sinceRelease: null };
const step = (o: Partial<ReserveInput>) => reserveStep({ ...base, ...o });

describe('when the room is taken', () => {
  it('at a low charge on battery, up to 8 GiB', () => {
    expect(step({})).toEqual({ do: 'take', pieces: PIECES });
    expect(step({ battery: batt(MAKE_PCT + 1) }).do).toBe('nothing');
    expect(step({ battery: null }).do).toBe('nothing');
  });
  it('on a charger that does not keep up, too; never while it charges', () => {
    expect(step({ battery: batt(3, true, false) }).do).toBe('take');
    expect(step({ battery: batt(3, true, true) }).do).toBe('nothing');
  });
  it('always leaves the space the image needs', () => {
    expect(step({ free: LEAVE_BYTES + 6.5 * PIECE_BYTES })).toEqual({ do: 'take', pieces: 5 });
    expect(step({ free: LEAVE_BYTES + 1.9 * PIECE_BYTES }).do).toBe('nothing');
    expect(step({ free: 5 * GiB }).do).toBe('nothing');
  });
  it('a Mac with more memory leaves more, and gives back sooner: its image needs more', () => {
    const memory = 128 * GiB;
    expect(step({ memory, free: 45 * GiB }).do).toBe('nothing');
    expect(step({ memory, free: leaveBytes(memory) + 4 * PIECE_BYTES })).toEqual({ do: 'take', pieces: 3 });
    expect(step({ memory, held: 3, free: 25 * GiB }).do).toBe('release');
    // A small Mac keeps the same least numbers.
    expect(leaveBytes(16 * GiB)).toBe(20 * GiB);
  });
  it('tops up a take that a sleep cut short', () => {
    expect(step({ held: 1 })).toEqual({ do: 'take', pieces: PIECES - 1 });
    expect(step({ held: 1, free: LEAVE_BYTES + 0.5 * PIECE_BYTES }).do).toBe('nothing');
  });
  it('never when off, on a Mac with no image, while an image is out, or just after a release', () => {
    for (const o of [{ enabled: false }, { hibernates: false }, { imageOut: true }, { sinceRelease: REMAKE_AFTER_MS - 1 }]) expect(step(o).do).toBe('nothing');
    expect(step({ sinceRelease: REMAKE_AFTER_MS }).do).toBe('take');
  });
});

describe('a charger too weak for the load, while macOS says "charging"', () => {
  const pmset = (pct: number) => `Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t${pct}%; charging; 20:00 remaining present: true\n`;
  const io = (w: number) => `      "AdapterDetails" = {"Description"="pd charger","Watts"=${w}}\n      "IsCharging" = Yes\n`;
  const read = (pct: number, charger: string | null) => readBatteryAndCharger(CLEAR_PCT, async (cmd) => cmd.endsWith('pmset') ? { ok: true, stdout: pmset(pct) } : { ok: charger !== null, stdout: charger ?? '' });

  it('takes the room, and keeps it', async () => {
    const battery = await read(6, io(18));
    expect(battery).toMatchObject({ pct: 6, onAc: true, charging: true, chargerW: 18 });
    expect(step({ battery, free: 22.9 * GiB })).toEqual({ do: 'take', pieces: 1 });
    expect(step({ battery, held: PIECES, free: 23 * GiB }).do).toBe('nothing');
  });
  it('a strong charger, or one that says no watts, gives it back', async () => {
    expect((await read(6, io(18).replace('AdapterDetails', 'AppleRawAdapterDetails')))?.chargerW).toBe(18);
    for (const c of [io(96), '      "IsCharging" = Yes\n']) {
      expect(step({ battery: await read(6, c) }).do).toBe('nothing');
      expect(step({ battery: await read(6, c), held: PIECES, free: 23 * GiB }).do).toBe('release');
    }
  });
  it('a charger that could not be read changes nothing', async () => {
    const battery = await read(6, null);
    expect(battery).toBeNull();
    expect(step({ battery, held: PIECES, free: 23 * GiB }).do).toBe('nothing');
  });
  it('back at 12% it goes back on any charger, readable or not', async () => {
    for (const c of [io(18), null]) expect(step({ battery: await read(CLEAR_PCT, c), held: PIECES, free: 23 * GiB }).do).toBe('release');
  });
});

describe('when it is given back', () => {
  const held = { held: PIECES };
  it('at the wake that finds the disk full, whatever the battery says', () => {
    expect(step({ ...held, free: 0.15 * GiB, imageOut: true, wokeSince: true, battery: null }).do).toBe('release');
  });
  it('not while the Mac goes to sleep (the image grew, no wake yet)', () => {
    expect(step({ ...held, free: 3 * GiB, imageOut: true }).do).toBe('nothing');
  });
  it('a dark wake with the space still there keeps it: the empty battery is still to come', () => {
    expect(step({ ...held, free: 23 * GiB, wokeSince: true, battery: batt(4) }).do).toBe('nothing');
  });
  it('when something here needs the room, it charges, the charge is up, or it is off', () => {
    expect(step({ ...held, free: RELEASE_FREE_BYTES - 1 }).do).toBe('release');
    expect(step({ ...held, battery: batt(5, true, true) }).do).toBe('release');
    expect(step({ ...held, battery: batt(CLEAR_PCT) }).do).toBe('release');
    expect(step({ ...held, enabled: false }).do).toBe('release');
    expect(step({ ...held, battery: null }).do).toBe('nothing');
  });
});

/** A Mac's disk: what the kernel does to it at a hibernation (xnu IOHibernateIO.cpp, kern_symfile.c). */
class FakeMac {
  now = Date.parse('2026-01-05T12:00:00Z');
  woke: number | undefined;
  image = 2 * GiB;
  swapped = 0;
  pieces: string[] = [];
  otherUse: number;
  battery: ChargerReading | null = batt(8);
  enabled = true;
  batteryReads = 0;
  failTake = false;
  static DISK = 460 * GiB;
  static MEMORY = MEMORY;
  sleepAtPiece: number | null = null;
  constructor(free: number) { this.otherUse = FakeMac.DISK - free - this.image; }
  free(): number { return FakeMac.DISK - this.otherUse - this.image - this.swapped - this.pieces.length * PIECE_BYTES; }
  reserve() {
    return createWakeReserve({
      files: {
        list: async () => [...this.pieces],
        take: async () => { if (this.failTake) throw new Error('no space'); 
          this.now += 4_000;
          this.pieces.push(`p${this.pieces.length}`);
          if (this.pieces.length === this.sleepAtPiece) { this.now += 600_000; this.woke = this.now; }
        },
        remove: async (f) => { this.now += 1_200; this.pieces = this.pieces.filter((p) => p !== f); },
      },
      battery: async () => { this.batteryReads++; return this.battery; },
      enabled: async () => this.enabled,
      free: async () => this.free(),
      memory: MEMORY,
      now: () => this.now,
      wokeAt: () => this.woke,
    });
  }
  look() { return { at: this.now, availBytes: this.free(), imageCreditBytes: Math.max(0, this.image - 2 * GiB), hibernates: true }; }
  /** The image takes what it can up to the memory, leaving about 5 GiB, and swap takes that. */
  hibernate(): void {
    this.image = Math.min(FakeMac.MEMORY, this.image + this.free() - 5 * GiB);
    this.swapped = Math.min(6 * GiB, this.free() - 0.15 * GiB);
    this.now += 3600_000;
    this.woke = this.now;
  }
}

describe('a whole empty battery', () => {
  // Whatever was free before (30 GiB, or half as much again), the disk is full at the wake without the room.
  it.each([29, 31.4, 45])('with %d GiB free before the sleep: the wake has the room back within seconds', async (free) => {
    const bare = new FakeMac(free * GiB);
    bare.hibernate();
    expect(bare.free()).toBeLessThan(1 * GiB);

    const mac = new FakeMac(free * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
    mac.now += 60_000;
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
    mac.battery = batt(2); // no charger yet: the wake alone gives the room back
    mac.hibernate();
    expect(mac.image).toBeGreaterThan(8 * GiB); // the image still has far more than it needs
    const woke = mac.now;
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
    expect(mac.free()).toBeGreaterThan(CRITICAL_MIN_AVAIL_BYTES);
    expect(mac.now - woke).toBeLessThan(15_000);
  });

  it('a short wake while the battery runs out does not give the room to the image that comes after it', async () => {
    const mac = new FakeMac(31 * GiB);
    mac.battery = batt(7);
    const r = mac.reserve();
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
    mac.now += 600_000;
    mac.woke = mac.now; // the lid opened for a moment: all the space is still there
    mac.now += 2_000;
    await r.look(mac.look());
    mac.battery = batt(1);
    mac.image += mac.free() - 4 * GiB; // the image grows, and one look runs before the power goes
    mac.now += 60_000;
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
    mac.hibernate();
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
    expect(mac.free()).toBeGreaterThan(CRITICAL_MIN_AVAIL_BYTES);
  });

  it('a look the sleep froze in the middle does not hide the wake', async () => {
    const mac = new FakeMac(31 * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    mac.now += 60_000;
    const frozen = mac.look(); // read before the sleep, handed over after the wake
    mac.hibernate();
    mac.now += 1_000;
    await r.look(frozen);
    expect(mac.pieces.length).toBe(PIECES);
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
  });

  it('enough free just after the wake, then little: still given back at once', async () => {
    const mac = new FakeMac(70 * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    mac.image += 47 * GiB;
    mac.now += 3600_000;
    mac.woke = mac.now;
    mac.now += 2_000;
    await r.look(mac.look()); // 15 GiB free
    expect(mac.pieces.length).toBe(PIECES);
    mac.swapped = 11 * GiB;
    mac.now += 5_000;
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
  });

  it('swap grows by 4 GiB while it is held: pieces go back until the image fits again, and stay back', async () => {
    const mac = new FakeMac(29 * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
    mac.swapped = 4 * GiB;
    mac.now += 60_000;
    await r.look(mac.look()); // 17 GiB free
    expect(mac.pieces.length).toBe(PIECES - 3);
    expect(mac.free()).toBeGreaterThanOrEqual(LEAVE_BYTES);
    mac.swapped = 0;
    mac.now += 60_000;
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES - 3);
    // Not once the image grows: the Mac goes to sleep, and what goes back now is gone at the wake.
    mac.image += 7 * GiB;
    mac.now += 60_000;
    await r.look(mac.look());
    expect(mac.free()).toBeLessThan(LEAVE_BYTES);
    expect(mac.pieces.length).toBe(PIECES - 3);
  });

  it.each([0.5, 0.9, 5])('a look while the image has grown by %d GiB gives nothing back', async (grown) => {
    const mac = new FakeMac(24 * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(3);
    mac.image += grown * GiB;
    mac.now += 60_000;
    await r.look({ ...mac.look(), imageCreditBytes: grown >= 1 ? grown * GiB : 0 }); // under 1 GiB it is not told from anything else
    expect(mac.pieces.length).toBe(3);
  });

  it('a server that starts again finds the pieces and gives them back once charging', async () => {
    const mac = new FakeMac(31 * GiB);
    await mac.reserve().look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
    mac.battery = batt(20, true, true);
    await mac.reserve().look(mac.look());
    expect(mac.pieces).toEqual([]);
  });

  it('switched off while held: given back at the next look', async () => {
    const mac = new FakeMac(31 * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    mac.enabled = false;
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
  });

  it('the Mac sleeps in the middle of a take: it stops, and tops up at the next look', async () => {
    const mac = new FakeMac(31 * GiB);
    mac.sleepAtPiece = 1;
    const r = mac.reserve();
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(1);
    mac.now += 60_000;
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
  });

  it('a server stop gives the room back and takes no more', async () => {
    const mac = new FakeMac(31 * GiB);
    const r = mac.reserve();
    await r.look(mac.look());
    await r.stop();
    expect(mac.pieces).toEqual([]);
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
  });

  it('stops taking when something else fills the disk meanwhile', async () => {
    const mac = new FakeMac(31 * GiB);
    const r = mac.reserve();
    const l = mac.look();
    mac.otherUse += 7 * GiB; // written after the look
    await r.look(l);
    expect(mac.pieces.length).toBe(3);
    expect(mac.free()).toBeGreaterThanOrEqual(LEAVE_BYTES);
  });

  it('a piece that cannot be taken is not tried again at every look', async () => {
    const mac = new FakeMac(31 * GiB);
    mac.failTake = true;
    const r = mac.reserve();
    await r.look(mac.look());
    mac.failTake = false;
    mac.now += 60_000;
    await r.look(mac.look());
    expect(mac.pieces).toEqual([]);
    mac.now += REMAKE_AFTER_MS;
    await r.look(mac.look());
    expect(mac.pieces.length).toBe(PIECES);
  });

  it('off, or a Mac with no image: the battery is never read', async () => {
    const mac = new FakeMac(31 * GiB);
    mac.enabled = false;
    await mac.reserve().look(mac.look());
    await mac.reserve().look({ ...mac.look(), hibernates: false });
    expect(mac.batteryReads).toBe(0);
  });
});

describe('under the real disk monitor', () => {
  // The sleep comes between two looks, or in the middle of one: read before it, handed over after it.
  it.each([false, true])('taken by a look, kept through the sleep, given back by the look the wake brings; no write is refused (sleep inside a look: %s)', async (inside) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const mac = new FakeMac(31.4 * GiB);
    let mono = 0;
    vi.setSystemTime(mac.now);
    __resetSleepLedgerForTest({ now: () => mac.now, monoNow: () => mono });
    resetDiskWatermarkForTest();
    const bsize = 4096;
    let sleepNow = false;
    let frozenImage: number | null = null;
    _setStatfsForTest(async () => {
      const free = Math.floor(mac.free() / bsize);
      if (sleepNow) { sleepNow = false; frozenImage = mac.image; mac.hibernate(); vi.setSystemTime(mac.now); }
      return { bsize, blocks: FakeMac.DISK / bsize, bfree: free, bavail: free };
    });
    _setHibernationImageReaderForTest(async () => { const i = frozenImage ?? mac.image; frozenImage = null; return i; });
    const reserve = createWakeReserve({
      files: { list: async () => [...mac.pieces], take: async () => { mac.pieces.push(`p${mac.pieces.length}`); }, remove: async (f) => { mac.pieces = mac.pieces.filter((p) => p !== f); } },
      battery: async () => mac.battery, enabled: async () => true, free: async () => mac.free(), memory: MEMORY, now: () => mac.now,
    });
    const monitor = startDiskWatermarkMonitor({ intervalMs: 60_000, afterLook: (l) => { void reserve.look(l); } });
    const advance = async (ms: number) => { mac.now += ms; mono += ms; vi.setSystemTime(mac.now); await vi.advanceTimersByTimeAsync(ms); };
    try {
      await advance(5_000);
      expect(mac.pieces.length).toBe(PIECES);
      await advance(20_000);
      mac.battery = batt(1);
      if (inside) {
        sleepNow = true;
        await advance(60_000);
        expect(sleepNow).toBe(false);
      } else mac.hibernate(); // the wall clock moves an hour, the monotonic one and the timers do not
      if (!inside) expect(mac.free()).toBeLessThan(1 * GiB);
      await advance(3_000);
      expect(mac.pieces).toEqual([]);
      expect(mac.free()).toBeGreaterThan(CRITICAL_MIN_AVAIL_BYTES);
      expect(isDiskWriteBlocked()).toBe(false);
    } finally {
      monitor.stop();
      _setStatfsForTest(null);
      resetDiskWatermarkForTest();
      __resetSleepLedgerForTest(null);
      vi.useRealTimers();
    }
  });
});

describe('the room counts as free where low free space is judged', () => {
  it('by the pieces on disk, on that disk alone', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'wake-room-'));
    const dir = path.join(root, 'room');
    try {
      expect(await heldRoomBytes(root, dir, 'darwin')).toBe(0);
      await fsp.mkdir(dir);
      for (const n of ['room-0.bin', 'room-1.bin', 'notes.txt']) await fsp.writeFile(path.join(dir, n), Buffer.alloc(1 << 20, 1));
      await fsp.writeFile(path.join(dir, 'room-2.bin'), ''); // a take cut short: no space
      expect(await heldRoomBytes(root, dir, 'darwin')).toBeGreaterThanOrEqual(2 << 20);
      expect(await heldRoomBytes(root, dir, 'darwin')).toBeLessThan(3 << 20);
      expect(await heldRoomBytes(root, dir, 'linux')).toBe(0);
      expect(await heldRoomBytes('/proc', dir, 'darwin')).toBe(0); // another disk
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('26 GiB free and 8 held: no disk alarm, no low-disk cleanup', async () => {
    const bsize = 4096;
    const real = 26 * GiB; // over both lines (30) only with the room
    const statfs = async () => ({ bsize, blocks: (460 * GiB) / bsize, bfree: real / bsize, bavail: real / bsize });
    const heldRoom = async () => PIECES * PIECE_BYTES;
    const read = async (room: () => Promise<number>) => (await new MinuteCollector({
      dataDir: '/', statfs, heldRoom: room, fdCount: async () => 1, memoryPressure: () => 'normal', sshCertExpiring: async () => false, diskWrittenSinceLast: async () => 0,
    }).closeMinute(0)).row.v;
    const line = BUILTIN_ALARMS.find((a) => a.id === 'disk.free')!.threshold;
    expect((await read(async () => 0))['disk.free_gb']).toBeLessThan(line);
    const v = await read(heldRoom);
    expect(v['disk.free_gb']).toBe(34);
    expect(v['disk.used_pct']).toBeCloseTo(((460 - 34) / 460) * 100, 1);
    expect(await localDiskLow(statfs, async () => false, async () => 0)).toBe(true);
    expect(await localDiskLow(statfs, async () => false, heldRoom)).toBe(false);
    const everyday = async () => ({ bsize, blocks: (460 * GiB) / bsize, bavail: (40 * GiB) / bsize });
    expect(await localUnderFreeTarget(everyday, async () => 0)).toBe(true);
    expect(await localUnderFreeTarget(everyday, heldRoom)).toBe(false);
  });
});

describe('the files', () => {
  it('names pieces, lists only its own, and leaves nothing behind when a take fails', async () => {
    const dir = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'wake-room-')), 'room');
    try {
      const made = reserveFilesIn(dir, async (_p, args) => { await fsp.writeFile(args[2]!, ''); });
      expect(await made.list()).toEqual([]);
      await made.take();
      await made.take();
      await fsp.writeFile(path.join(dir, 'notes.txt'), 'x');
      expect((await made.list()).map((f) => path.basename(f))).toEqual(['room-0.bin', 'room-1.bin']);
      await made.remove(path.join(dir, 'room-0.bin'));
      const failing = reserveFilesIn(dir, async (_p, args) => { await fsp.writeFile(args[2]!, ''); throw new Error('preallocate: No space left on device'); });
      await expect(failing.take()).rejects.toThrow('No space');
      expect((await made.list()).map((f) => path.basename(f))).toEqual(['room-1.bin']);
    } finally {
      await fsp.rm(path.dirname(dir), { recursive: true, force: true });
    }
  });
});
