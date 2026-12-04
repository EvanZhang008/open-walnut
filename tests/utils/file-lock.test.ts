/**
 * withFileLock / withFileLockSync (src/utils/file-lock.ts): one holder at a time, and a
 * stale lock is broken without ever breaking a live one.
 *
 * Pins the 2026-10-05 data loss: two writers of auth.json lost device records because two
 * holders were inside the lock at once. Two waiter paths removed a lock some other process
 * had just taken: (1) a waiter that saw the lock vanish (its holder released) treated it as
 * stale and removed it, deleting the NEXT holder's fresh lock; (2) every waiter that saw a
 * dead holder's pid removed the lock, so the second one deleted the first one's new lock.
 * Async workers in one process race the same way processes do, so these tests need no
 * child processes (tests/utils/file-lock-multiprocess.test.ts covers real processes).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { withFileLock, withFileLockSync } from '../../src/utils/file-lock.js';

let dir: string;
let store: string;
let lock: string;
let deadPid: number;

beforeAll(() => {
  // A pid that existed a moment ago and has exited (pids are not reused within a test run).
  const pid = spawnSync(process.execPath, ['-e', '']).pid;
  if (!pid) throw new Error('could not spawn a short-lived process');
  deadPid = pid;
});

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'file-lock-'));
  store = path.join(dir, 'store.json');
  lock = `${store}.lock`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fsp.rm(dir, { recursive: true, force: true });
});

/** A lock as an older build leaves it: the directory plus a `pid` file. */
function plantLegacyLock(pid: number | null, ageMs = 0): void {
  fs.mkdirSync(lock);
  if (pid !== null) fs.writeFileSync(path.join(lock, 'pid'), String(pid));
  if (ageMs > 0) {
    const then = new Date(Date.now() - ageMs);
    fs.utimesSync(lock, then, then);
  }
}

/** A lock as this build leaves it when its holder dies: `owner/<token>` names the holder. */
function plantClaimedLock(pid: number): void {
  fs.mkdirSync(path.join(lock, 'owner', `${pid}-0123456789ab`), { recursive: true });
  fs.writeFileSync(path.join(lock, 'pid'), String(pid));
  // An older build only knows the age rule for a lock without a pid it can use; age it so the
  // same test also runs against one (and fails fast on the overlap, not on a 10s timeout).
  const then = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, then, then);
}

/**
 * Run `workers` lockers at once, each doing a read-modify-write of a counter store the way
 * updateJsonFile does. Counts how often two were inside together, and the updates kept.
 */
async function burst(workers: number, iterations: number): Promise<{ overlaps: number; kept: number }> {
  await fsp.writeFile(store, '0');
  let inside = 0;
  let overlaps = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let i = 0; i < iterations; i++) {
      await withFileLock(store, async () => {
        inside++;
        if (inside > 1) overlaps++;
        const n = Number(await fsp.readFile(store, 'utf-8'));
        const tmp = `${store}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
        await fsp.writeFile(tmp, String(n + 1));
        await fsp.rename(tmp, store);
        inside--;
      });
    }
  }));
  return { overlaps, kept: Number(fs.readFileSync(store, 'utf-8')) };
}

/** A file's content, or a folder's entries with their content. */
function describePath(p: string): unknown {
  if (!fs.statSync(p).isDirectory()) return fs.readFileSync(p, 'utf-8');
  return fs.readdirSync(p).map((name) => [name, fs.readFileSync(path.join(p, name), 'utf-8')]);
}

/** Entries left beside the store: no lock, no released lock, no claim. */
function leftovers(): string[] {
  return fs.readdirSync(dir).filter((name) => name !== 'store.json');
}

interface Gate { reached: Promise<void>; hit: () => void; opened: Promise<void>; open: () => void }

function gate(): Gate {
  let hit!: () => void;
  let open!: () => void;
  const reached = new Promise<void>((resolve) => { hit = resolve; });
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { reached, hit, opened, open };
}

/** Fail instead of hanging when a step never happens. */
async function within<T>(promise: Promise<T>, what: string, ms = 3_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: not within ${ms}ms`)), ms);
  });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}

const FS_CALLS = ['mkdir', 'rename', 'rm', 'rmdir', 'readdir', 'readFile', 'writeFile', 'stat'] as const;

/**
 * Run every fs/promises call the lock makes for real, telling `after` how each one went, and
 * hold the next call at a gate once `pauseNext` names one: a race replayed step by step.
 */
function interceptFs(after: (name: string, target: unknown, error: NodeJS.ErrnoException | null) => void): { pauseNext: (g: Gate) => void } {
  let pending: Gate | null = null;
  const real = Object.fromEntries(FS_CALLS.map((name) => [name, (fsp[name] as (...a: unknown[]) => Promise<unknown>).bind(fsp)]));
  for (const name of FS_CALLS) {
    vi.spyOn(fsp, name).mockImplementation((async (...args: unknown[]) => {
      const held = pending;
      if (held) { pending = null; held.hit(); await held.opened; }
      try {
        const out = await real[name](...args);
        after(name, args[0], null);
        return out;
      } catch (err) {
        after(name, args[0], err as NodeJS.ErrnoException);
        throw err;
      }
    }) as never);
  }
  return { pauseNext: (g) => { pending = g; } };
}

/**
 * Lockers V and X, recording the order and any overlap. A locker stays inside until the other one
 * is in too (the bug) or has checked this process's pid, which is how a waiter finds the holder
 * alive and settles down to wait. `onKill` sees every liveness check first.
 */
function lockers(onKill: (pid: number) => void = () => {}) {
  let inside = 0;
  let aliveChecks = 0;
  const seen = { overlaps: 0, order: [] as string[] };
  const entered = { V: gate(), X: gate() };
  const realKill = process.kill.bind(process);
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    try { return realKill(pid, signal); } finally {
      if (pid === process.pid) aliveChecks++;
      onKill(Number(pid));
    }
  });
  const run = (name: 'V' | 'X') => withFileLock(store, async () => {
    inside++;
    if (inside > 1) seen.overlaps++;
    seen.order.push(`${name} in`);
    entered[name].hit();
    const checks = aliveChecks;
    const other = entered[name === 'V' ? 'X' : 'V'];
    let otherIn = false;
    void other.reached.then(() => { otherIn = true; });
    for (let waited = 0; waited < 1_000 && !otherIn && aliveChecks === checks; waited += 2) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    seen.order.push(`${name} out`);
    inside--;
  });
  return { run, seen, vIn: entered.V, xIn: entered.X };
}

/**
 * The dead-holder race, step by step: waiter V finds the lock's holder dead and is paused right
 * after that check; meanwhile a third locker takes that lock over and releases it, and X makes a
 * new one. Then V goes on. `x: 'holding'` lets X get all the way in before V goes on; `x: 'made'`
 * pauses X right after it made the new lock dir and lets V go on first.
 */
async function replayDeadHolderRace(x: 'holding' | 'made'): Promise<{ overlaps: number; order: string[] }> {
  const deadHolder = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf-8'));
  const judged = gate();
  const made = gate();
  const vClaimed = gate();
  let armMade = false;
  let vGoing = false;
  const fsGate = interceptFs((name, target, error) => {
    if (name === 'mkdir' && target === lock && !error && armMade) { armMade = false; fsGate.pauseNext(made); }
    // While X is held, a claim (a rename of a prepared `.claim-*` dir) can only be V's.
    if (vGoing && name === 'rename' && String(target).startsWith(path.join(lock, '.claim-'))) vClaimed.hit();
  });
  let judgedOnce = false;
  const { run, seen, xIn, vIn } = lockers((pid) => {
    if (pid === deadHolder && !judgedOnce) { judgedOnce = true; fsGate.pauseNext(judged); }
  });

  const v = run('V');
  await within(judged.reached, 'V checking the dead holder');
  fs.rmSync(lock, { recursive: true }); // taken over and released by a third locker meanwhile
  armMade = x === 'made';
  const xDone = run('X');
  await within(x === 'holding' ? xIn.reached : made.reached, x === 'holding' ? 'X getting in' : 'X making a new lock');
  vGoing = x === 'made';
  judged.open();
  if (x === 'made') {
    // V goes as far as it can: in, or its claim made (then a moment for its re-check).
    const settle = vClaimed.reached.then(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await within(Promise.race([vIn.reached, settle]), 'V getting in or claiming');
    vGoing = false;
    made.open();
  }
  await within(Promise.all([v, xDone]), 'both lockers finishing');
  vi.restoreAllMocks();
  return seen;
}

/**
 * The vanished-lock race, step by step: V finds the lock held (mkdir EEXIST) and is paused; the
 * holder releases; V goes on, finds the lock gone, and is paused right there; X takes a new lock
 * and gets in. Then V goes on.
 */
async function replayVanishedLockRace(): Promise<{ overlaps: number; order: string[] }> {
  const blocked = gate();
  const vanished = gate();
  let armBlocked = false;
  let armVanished = false;
  const fsGate = interceptFs((name, target, error) => {
    if (target !== lock) return;
    if (armBlocked && name === 'mkdir' && error?.code === 'EEXIST') { armBlocked = false; fsGate.pauseNext(blocked); }
    if (armVanished && (name === 'stat' || name === 'readdir') && error?.code === 'ENOENT') {
      armVanished = false;
      fsGate.pauseNext(vanished);
    }
  });
  const { run, seen, xIn } = lockers();
  const holderIn = gate();
  const holderOut = gate();
  const holder = withFileLock(store, async () => { holderIn.hit(); await holderOut.opened; });
  await within(holderIn.reached, 'the first holder getting in');

  armBlocked = true;
  const v = run('V');
  await within(blocked.reached, 'V finding the lock held');
  holderOut.open();
  await within(holder, 'the first holder releasing');
  armVanished = true;
  blocked.open();
  await within(vanished.reached, 'V finding the lock gone');
  const xDone = run('X');
  await within(xIn.reached, 'X getting in');
  vanished.open();
  await within(Promise.all([v, xDone]), 'both lockers finishing');
  vi.restoreAllMocks();
  return seen;
}

/**
 * A claim that lands in a released lock, step by step. V finds a dead holder and is paused at its
 * claim's rename; H takes that lock over, holds it, releases it (moved to its grave, `owner/` emptied)
 * and is paused there. Then V's rename goes on as the kernel runs a rename that looked the lock up
 * before the move: into the grave, where it replaces the empty `owner/` and succeeds. X then comes
 * for the free path. 2026-12-02, a loaded machine: V took that success for the lock and held
 * nothing, so X got in too, and V's release later moved the next holder's lock off the path.
 */
async function replayClaimInGrave(): Promise<{ overlaps: number; order: string[]; h: Promise<string> }> {
  const realMkdir = fsp.mkdir.bind(fsp);
  const realRename = fsp.rename.bind(fsp);
  const realRmdir = fsp.rmdir.bind(fsp);
  const vAtRename = gate();
  const hAtOwner = gate();
  let landed!: () => void;
  const vLanded = new Promise<void>((resolve) => { landed = resolve; });
  let vPrep: string | null = null;
  let redirected = false;
  vi.spyOn(fsp, 'mkdir').mockImplementation((async (p: fs.PathLike, o?: fs.MakeDirectoryOptions) => {
    if (vPrep === null && String(p).startsWith(path.join(lock, '.claim-'))) vPrep = String(p);
    return realMkdir(p, o);
  }) as never);
  vi.spyOn(fsp, 'rename').mockImplementation((async (from: fs.PathLike, to: fs.PathLike) => {
    if (redirected || String(from) !== vPrep) return realRename(from, to);
    redirected = true;
    vAtRename.hit();
    await hAtOwner.reached;
    const grave = fs.readdirSync(dir).find((n) => n.startsWith(`${path.basename(lock)}.`) && n.endsWith('.lock'));
    try {
      if (!grave) throw new Error('no grave to land in');
      return await realRename(path.join(dir, grave, path.basename(String(from))), path.join(dir, grave, path.basename(String(to))));
    } finally { landed(); }
  }) as never);
  vi.spyOn(fsp, 'rmdir').mockImplementation((async (p: fs.PathLike) => {
    // H's release, `owner/` emptied in its grave: V's rename lands now, then H goes on.
    if (!redirected || !/\.lock\.[^/]+\.lock\/owner$/.test(String(p))) return realRmdir(p);
    hAtOwner.hit();
    await vLanded;
    return realRmdir(p);
  }) as never);
  const { run, seen } = lockers();
  const v = run('V');
  await within(vAtRename.reached, 'V at its claim');
  const h = withFileLock(store, async () => 'h');
  await within(hAtOwner.reached, 'H releasing, owner/ emptied in its grave');
  await within(vLanded, 'V\'s claim landing in the grave');
  const x = run('X');
  await within(Promise.all([v, x, h]), 'all three lockers finishing');
  vi.restoreAllMocks();
  return { ...seen, h };
}

/** One holder after the other; `first` names who must go first. */
function expectOneAtATime({ overlaps, order }: { overlaps: number; order: string[] }, first?: string): void {
  expect(overlaps).toBe(0);
  expect(order.map((step) => step.split(' ')[1])).toEqual(['in', 'out', 'in', 'out']);
  expect(order[0].split(' ')[0]).toBe(order[1].split(' ')[0]);
  if (first) expect(order[0]).toBe(`${first} in`);
}

describe('withFileLock: one holder at a time', () => {
  it('never lets two holders in while the lock is released and retaken constantly', async () => {
    expect(await burst(3, 20)).toEqual({ overlaps: 0, kept: 60 });
    expect(leftovers()).toEqual([]);
  });

  it('a waiter that saw the lock vanish never removes the next holder\'s lock', async () => {
    expectOneAtATime(await replayVanishedLockRace(), 'X');
    expect(leftovers()).toEqual([]);
  });

  it('a lock left by a dead pid is taken over by exactly one waiter at a time', async () => {
    let overlapRounds = 0;
    for (let round = 0; round < 5; round++) {
      plantLegacyLock(deadPid);
      const { overlaps, kept } = await burst(6, 1);
      if (overlaps > 0 || kept !== 6) overlapRounds++;
      expect(leftovers()).toEqual([]);
    }
    expect(overlapRounds).toBe(0);
  });

  it('a claim that landed is held even while the lock dir cannot be read (out of file descriptors)', async () => {
    // The claim (mkdir, rename) needs no descriptor; reading the dir back does. A read-back that
    // took EMFILE for "not ours" left owner/<token> on the path under a live pid, and every later
    // locker waited on it until a restart (2026-12-03 review).
    const emfile = () => Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    const realReaddir = fsp.readdir.bind(fsp);
    const spy = vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike, o?: unknown) => {
      if (String(p).startsWith(lock)) throw emfile();
      return realReaddir(p, o as never);
    }) as never);
    let ran = false;
    await withFileLock(store, async () => { ran = true; }, { timeoutMs: 300 });
    spy.mockRestore();
    expect(ran).toBe(true);
    expect(leftovers()).toEqual([]);
    expect(await withFileLock(store, async () => 'next', { timeoutMs: 1_000 })).toBe('next');

    const realReaddirSync = fs.readdirSync.bind(fs);
    const syncSpy = vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, o?: unknown) => {
      if (String(p).startsWith(lock)) throw emfile();
      return realReaddirSync(p, o as never);
    }) as never);
    let ranSync = false;
    withFileLockSync(store, () => { ranSync = true; });
    syncSpy.mockRestore();
    expect(ranSync).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it('a claim that landed in a lock its holder just released is not taken for the lock', async () => {
    plantLegacyLock(deadPid);
    const { h, ...seen } = await replayClaimInGrave();
    expectOneAtATime(seen);
    expect(await h).toBe('h');
    expect(leftovers()).toEqual([]);
  });

  it.each([
    ['an older build', 'holding'],
    ['this build', 'holding'],
    ['an older build', 'made'],
    ['this build', 'made'],
  ] as const)('a waiter that found a dead holder never takes a newer lock (lock from %s, X %s)', async (build, x) => {
    if (build === 'this build') plantClaimedLock(deadPid);
    else plantLegacyLock(deadPid);
    // X first when it got in before V went on.
    expectOneAtATime(await replayDeadHolderRace(x), x === 'holding' ? 'X' : undefined);
    expect(leftovers()).toEqual([]);
  });
});

describe('withFileLock: stale and live locks', () => {
  it('breaks a lock left by a dead pid', async () => {
    plantLegacyLock(deadPid);
    // A wait for the stale age (30 s) would end in a FileLockTimeoutError (10 s), never in this answer.
    expect(await withFileLock(store, async () => 'in')).toBe('in');
    expect(leftovers()).toEqual([]);
  });

  it('breaks a lock with no pid once it is older than the stale age', async () => {
    plantLegacyLock(null, 60_000);
    expect(await withFileLock(store, async () => 'in')).toBe('in');
    expect(leftovers()).toEqual([]);
  });

  it.each([
    ['this process', () => process.pid],
    ['pid 1 (alive, even when signalling it is not permitted)', () => 1],
  ])('never breaks a lock held by a live pid: %s', async (_label, pidOf) => {
    plantLegacyLock(pidOf(), 60_000);
    let entered = false;
    const waiter = withFileLock(store, async () => { entered = true; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(entered).toBe(false);
    expect(fs.readFileSync(path.join(lock, 'pid'), 'utf-8')).toBe(String(pidOf()));
    fs.rmSync(lock, { recursive: true }); // the live holder releases
    await waiter;
    expect(entered).toBe(true);
  });

  it('waits for an unclaimed fresh lock instead of breaking it', async () => {
    plantLegacyLock(null);
    let entered = false;
    const waiter = withFileLock(store, async () => { entered = true; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(entered).toBe(false);
    fs.rmSync(lock, { recursive: true });
    await waiter;
    expect(entered).toBe(true);
  });

  it('never breaks the lock of a live holder in this build, however long it holds', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let holderIn!: () => void;
    const holderStarted = new Promise<void>((resolve) => { holderIn = resolve; });
    const holder = withFileLock(store, async () => { holderIn(); await held; });
    await holderStarted;
    const then = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, then, then);
    let entered = false;
    const waiter = withFileLock(store, async () => { entered = true; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(entered).toBe(false);
    release();
    await Promise.all([holder, waiter]);
    expect(entered).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it('releases when fn throws, and the error reaches the caller', async () => {
    await expect(withFileLock(store, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(leftovers()).toEqual([]);
    expect(await withFileLock(store, async () => 'again')).toBe('again');
  });

  it('takes the lock off its path in one rename, never by emptying it in place', async () => {
    // An entry may land in a held lock at any moment (a waiter acting on an older read). Emptying
    // the directory in place can then fail and strand the lock under a live pid for good.
    const rm = vi.spyOn(fsp, 'rm');
    const rmSync = vi.spyOn(fs, 'rmSync');
    const rename = vi.spyOn(fsp, 'rename');
    const renameSync = vi.spyOn(fs, 'renameSync');
    await withFileLock(store, async () => undefined);
    withFileLockSync(store, () => undefined);
    const inPlace = [...rm.mock.calls, ...rmSync.mock.calls].filter(([p]) => p === lock);
    expect(inPlace).toEqual([]);
    const moves = [...rename.mock.calls, ...renameSync.mock.calls].filter(([from]) => from === lock);
    expect(moves).toHaveLength(2);
    // The released name still ends in `.lock`, so data sync and backups skip it like a lock.
    for (const [, to] of moves) expect(String(to)).toMatch(/^.+\.lock\..+\.lock$/);
    expect(leftovers()).toEqual([]);
  });

  /** Make renaming the lock dir away fail with `code`; every other rename runs for real. */
  function refuseRenameAway(code: string): void {
    const realRename = fsp.rename.bind(fsp);
    const realRenameSync = fs.renameSync.bind(fs);
    const refuse = (): never => { throw Object.assign(new Error(code), { code }); };
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => (from === lock ? refuse() : realRename(from, to)));
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => (from === lock ? refuse() : realRenameSync(from, to)));
  }

  it('removes the lock in place when it cannot be renamed away', async () => {
    refuseRenameAway('EBUSY');
    await withFileLock(store, async () => undefined);
    expect(fs.existsSync(lock)).toBe(false);
    withFileLockSync(store, () => undefined);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('leaves the path alone when the lock is already gone at release', async () => {
    // A build from before this fix may remove a lock it wrongly finds stale; the path may then
    // hold someone else's lock, which a release must not delete.
    refuseRenameAway('ENOENT');
    await withFileLock(store, async () => undefined);
    expect(fs.existsSync(lock)).toBe(true);
    fs.rmSync(lock, { recursive: true });
    withFileLockSync(store, () => undefined);
    expect(fs.existsSync(lock)).toBe(true);
  });

  it('holds the lock when a claim landed but its reply was lost', async () => {
    const realRename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      await realRename(from, to);
      throw Object.assign(new Error('reply lost'), { code: 'ENOENT' });
    });
    // A wait on the lock would end in a FileLockTimeoutError (10 s), never in this answer.
    expect(await withFileLock(store, async () => 'in')).toBe('in');
    expect(leftovers()).toEqual([]);
  });

  it.each([
    ['a file, like a Gemfile.lock beside a Gemfile', () => fs.writeFileSync(lock, 'GEM\n  specs:\n')],
    ['a folder with content', () => {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'keep.txt'), 'mine');
    }],
  ])('never deletes something else at the lock path: %s', async (_label, plant) => {
    plant();
    const then = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, then, then);
    const before = describePath(lock);
    await expect(withFileLock(store, async () => 'in')).rejects.toThrow(/taken by something else/);
    expect(() => withFileLockSync(store, () => 'in')).toThrow(/taken by something else/);
    expect(describePath(lock)).toEqual(before);
  });
});

describe('withFileLockSync', () => {
  it('runs fn under the lock and releases it', () => {
    expect(withFileLockSync(store, () => fs.existsSync(lock))).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it('breaks a lock left by a dead pid, and one with no pid older than the stale age', () => {
    plantLegacyLock(deadPid);
    expect(withFileLockSync(store, () => 'dead')).toBe('dead');
    plantLegacyLock(null, 60_000);
    expect(withFileLockSync(store, () => 'old')).toBe('old');
    plantClaimedLock(deadPid);
    expect(withFileLockSync(store, () => 'claimed')).toBe('claimed');
    expect(leftovers()).toEqual([]);
  });

  it('releases when fn throws', () => {
    expect(() => withFileLockSync(store, () => { throw new Error('boom'); })).toThrow('boom');
    expect(leftovers()).toEqual([]);
  });

  it('sleeps while it waits instead of spinning the CPU', () => {
    // The caller's thread is blocked for the whole wait (up to 10s), so a busy wait burns a
    // core all that time. The lock: an older build's with no pid, 29.4s old, so it turns stale
    // (and is taken over) about 0.6s into the wait.
    plantLegacyLock(null, 29_400);
    const cpuBefore = process.cpuUsage();
    const started = Date.now();
    expect(withFileLockSync(store, () => 'in')).toBe('in');
    const wallMs = Date.now() - started;
    const cpu = process.cpuUsage(cpuBefore);
    const cpuMs = (cpu.user + cpu.system) / 1000;
    expect(wallMs).toBeGreaterThan(250);
    expect(cpuMs, `${cpuMs.toFixed(1)}ms of CPU in a ${wallMs}ms wait`).toBeLessThan(wallMs / 4);
  });
});

describe('a lock its holder could not take off the path', () => {
  // 2026-12-03: a leader-switch test cut a witness by renaming its folder (or the link to it) while a
  // read of this process held the record's lock. The release found nothing at the path and gave up;
  // the lock stayed in the folder under this live pid, and every later locker timed out.
  const record = () => path.join(dir, 'w1', 'record.json');

  beforeEach(() => {
    fs.mkdirSync(path.join(dir, 'w1'));
    fs.writeFileSync(record(), '{}');
  });

  it('reached through a link that went during the hold: the next locker here takes it over, and leaves nothing', async () => {
    const link = path.join(dir, 'link');
    fs.symlinkSync(path.join(dir, 'w1'), link);
    await withFileLock(path.join(link, 'record.json'), async () => { fs.renameSync(link, `${link}.off`); });
    // The lock is still in the folder, named by this process's token.
    expect(fs.readdirSync(`${record()}.lock`)).toContain('owner');
    expect(await withFileLock(record(), async () => 'in', { timeoutMs: 2_000 })).toBe('in');
    expect(fs.readdirSync(path.join(dir, 'w1'))).toEqual(['record.json']);
  });

  it('its folder renamed away during the hold and back: the sync variant takes it over too', () => {
    const w1 = path.join(dir, 'w1');
    withFileLockSync(record(), () => { fs.renameSync(w1, `${w1}.off`); });
    fs.renameSync(`${w1}.off`, w1);
    expect(fs.readdirSync(`${record()}.lock`)).toContain('owner');
    expect(withFileLockSync(record(), () => 'in')).toBe('in');
    expect(fs.readdirSync(w1)).toEqual(['record.json']);
  });

  it('only a token it gave up: a lock under this pid that this copy never gave up is waited for, as ever', async () => {
    // What another copy of this module in the process (a worker thread) holds: same pid, a token unknown here.
    const theirs = path.join(`${record()}.lock`, 'owner', `${process.pid}-0123456789ab`);
    fs.mkdirSync(theirs, { recursive: true });
    await expect(withFileLock(record(), async () => 'in', { timeoutMs: 200 })).rejects.toThrow(/File lock timeout/);
    expect(fs.existsSync(theirs)).toBe(true);
  });

  it('a lock removed in place (it could not be renamed away) is not taken over while that removal runs', async () => {
    // The removal is several steps; a waiter here that took the lock over meanwhile would have its claim removed
    // with the rest, and run fn holding nothing while the next locker makes the lock again.
    const realRename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (from === `${record()}.lock`) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return realRename(from, to);
    });
    const removing = gate();
    const realRm = fsp.rm.bind(fsp);
    vi.spyOn(fsp, 'rm').mockImplementation(async (target, opts) => {
      if (target === `${record()}.lock`) { removing.hit(); await removing.opened; }
      return realRm(target, opts);
    });
    const first = withFileLock(record(), async () => undefined);
    await within(removing.reached, 'the release to start removing the lock in place');
    let entered = false;
    const second = withFileLock(record(), async () => { entered = true; });
    // Several polls of the waiter (15 ms apart) while the removal is held.
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 15));
    expect(entered).toBe(false);
    removing.open();
    await Promise.all([first, second]);
    expect(entered).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'w1'))).toEqual(['record.json']);
  });

  it('a call that gave up with its takeover claim on the path (it could not be read back) does not hold the next one off', async () => {
    // A dead holder's lock; the claim on it lands, and every read of the chain after it fails (out of descriptors).
    const lockDir = `${record()}.lock`;
    fs.mkdirSync(path.join(lockDir, 'owner', `${deadPid}-0123456789ab`), { recursive: true });
    const realRename = fsp.rename.bind(fsp);
    const realReaddir = fsp.readdir.bind(fsp) as (p: fs.PathLike) => Promise<string[]>;
    let blind = false;
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => { await realRename(from, to); if (String(to).includes('owner-')) blind = true; });
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike) => {
      if (blind && String(p).startsWith(lockDir)) throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
      return realReaddir(p);
    }) as never);
    await expect(withFileLock(record(), async () => 'in', { timeoutMs: 100 })).rejects.toThrow(/File lock timeout/);
    vi.restoreAllMocks();
    // On the path: the dead holder's entry and this process's claim over it, under this live pid.
    expect(fs.readdirSync(lockDir).some((name) => name.startsWith('owner-'))).toBe(true);
    expect(await withFileLock(record(), async () => 'in', { timeoutMs: 2_000 })).toBe('in');
    expect(fs.readdirSync(path.join(dir, 'w1'))).toEqual(['record.json']);
  });
});

describe('a release takes only its own lock off the path', () => {
  // 2026-12-04 (found in review): a release moved whatever lock was at its path. With the store's folder renamed away
  // during the hold and made again there, the lock at the path is the next holder's: moving it let a third one in.
  const folder = () => path.join(dir, 'w1');
  const record = () => path.join(folder(), 'record.json');
  const makeFolder = () => { fs.mkdirSync(folder()); fs.writeFileSync(record(), '{}'); };

  beforeEach(makeFolder);

  /** The folder goes elsewhere with whatever lock is in it, and a new one stands at its path. */
  const swapFolder = () => { fs.renameSync(folder(), `${folder()}.away`); makeFolder(); };

  it('the folder was renamed away and made again, and another holder is in there: its lock stays, and a third locker waits', async () => {
    const firstIn = gate();
    const first = withFileLock(record(), async () => { firstIn.hit(); await firstIn.opened; });
    await within(firstIn.reached, 'the first holder to be in');
    swapFolder();
    const secondIn = gate();
    const second = withFileLock(record(), async () => { secondIn.hit(); await secondIn.opened; });
    await within(secondIn.reached, 'the second holder to take the lock of the new folder');
    // The first holder releases: the lock at its path is the second holder's.
    firstIn.open();
    await first;
    let thirdIn = false;
    await expect(withFileLock(record(), async () => { thirdIn = true; }, { timeoutMs: 200 })).rejects.toThrow(/File lock timeout/);
    expect(thirdIn).toBe(false);
    secondIn.open();
    await second;
    expect(await withFileLock(record(), async () => 'in', { timeoutMs: 2_000 })).toBe('in');
    expect(fs.readdirSync(folder())).toEqual(['record.json']);
  });

  it('the sync variant leaves another holder\'s lock at its path alone too', () => {
    const theirs = path.join(`${record()}.lock`, 'owner', '1-0123456789ab');
    withFileLockSync(record(), () => {
      swapFolder();
      // What another live process holds in the new folder (pid 1 is always alive).
      fs.mkdirSync(theirs, { recursive: true });
      fs.writeFileSync(path.join(`${record()}.lock`, 'pid'), '1');
    });
    expect(fs.existsSync(theirs)).toBe(true);
    expect(fs.readdirSync(folder()).sort()).toEqual(['record.json', 'record.json.lock']);
  });

  it('a lock it took over from a dead holder is still its own to take off the path', async () => {
    fs.mkdirSync(path.join(`${record()}.lock`, 'owner', `${deadPid}-0123456789ab`), { recursive: true });
    expect(await withFileLock(record(), async () => 'in')).toBe('in');
    expect(withFileLockSync(record(), () => 'again')).toBe('again');
    expect(fs.readdirSync(folder())).toEqual(['record.json']);
  });

  it('a lock it took over is given back even when the lock folder cannot be read (out of file descriptors)', async () => {
    // The check that the lock at the path is its own must not need a read of the chain: a failed read would say
    // "not mine" and leave the held lock on the path under this live pid.
    const lockDir = `${record()}.lock`;
    const blind = (p: fs.PathLike): boolean => String(p).startsWith(lockDir);
    const emfile = (): never => { throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' }); };
    const realReaddir = fsp.readdir.bind(fsp) as (p: fs.PathLike) => Promise<string[]>;
    const realReaddirSync = fs.readdirSync.bind(fs) as (p: fs.PathLike) => string[];
    let inside = false;
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike) => (inside && blind(p) ? emfile() : realReaddir(p))) as never);
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike) => (inside && blind(p) ? emfile() : realReaddirSync(p))) as never);
    fs.mkdirSync(path.join(lockDir, 'owner', `${deadPid}-0123456789ab`), { recursive: true });
    await withFileLock(record(), async () => { inside = true; });
    inside = false;
    expect(fs.readdirSync(folder())).toEqual(['record.json']);
    fs.mkdirSync(path.join(lockDir, 'owner', `${deadPid}-0123456789ab`), { recursive: true });
    withFileLockSync(record(), () => { inside = true; });
    inside = false;
    expect(fs.readdirSync(folder())).toEqual(['record.json']);
  });

  it('its own lock that went with the folder is taken over when the folder is back', async () => {
    await withFileLock(record(), async () => { swapFolder(); });
    // Back: the new folder goes, the old one (with the first lock in it) returns to the path.
    fs.rmSync(folder(), { recursive: true });
    fs.renameSync(`${folder()}.away`, folder());
    expect(fs.readdirSync(`${record()}.lock`)).toContain('owner');
    expect(await withFileLock(record(), async () => 'in', { timeoutMs: 2_000 })).toBe('in');
    expect(fs.readdirSync(folder())).toEqual(['record.json']);
  });
});
