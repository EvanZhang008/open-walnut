/**
 * Tests for the single-instance server lock (instance-lock.ts): at most one
 * server process may own a WALNUT_HOME. Guards the 2026-08-04 incident where a
 * second production-mode server on another port shared the same data dir and
 * silently deleted the first server's newly created tasks.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-instance-lock'));

import { spawn, type ChildProcess } from 'node:child_process';
import { linuxBootId, linuxDying, linuxPidNamespace, linuxProcStat, linuxStartMark } from '../../src/lib/proc-mark.js';
import {
  instanceLockHolderGone,
  instanceLockHolderState,
  waitOutDyingLockHolder,
  acquireInstanceLock,
  releaseInstanceLock,
  updateInstanceLockPort,
  listForeignDbHolders,
  listPersistentForeignDbHolders,
  InstanceLockError,
  stepForeignWriterWatch,
  initialForeignWriterWatchState,
  registerManagedDbHolder,
  TASK_DB_WRITERS_RECOVERY_KEY,
} from '../../src/core/instance-lock.js';
import { WALNUT_HOME, TASKS_DIR } from '../../src/constants.js';

const LOCK_FILE = path.join(WALNUT_HOME, 'server.lock.json');

beforeEach(async () => {
  releaseInstanceLock();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});

afterEach(async () => {
  releaseInstanceLock();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('instance lock', () => {
  it('acquires and records pid + port', () => {
    acquireInstanceLock(3456);
    const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    expect(lock.pid).toBe(process.pid);
    expect(lock.port).toBe(3456);
  });

  it('refuses a second acquisition while a LIVE holder exists', () => {
    // A live FOREIGN holder: the parent process (vitest runner) is alive and
    // is not us — exactly the shape of a real second server's lock.
    fs.writeFileSync(
      LOCK_FILE,
      JSON.stringify({ pid: process.ppid, port: 3467, startedAt: 'earlier' }),
    );
    expect(() => acquireInstanceLock(3456)).toThrow(InstanceLockError);
  });

  it('takes over a STALE lock whose holder is dead', () => {
    // Pid 1 is launchd/systemd — kill(1, 0) from an unprivileged test yields
    // EPERM (alive), so use an absurd pid that cannot exist.
    fs.writeFileSync(
      LOCK_FILE,
      JSON.stringify({ pid: 2 ** 30, port: 3467, startedAt: 'crashed-earlier' }),
    );
    expect(() => acquireInstanceLock(3456)).not.toThrow();
    const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    expect(lock.pid).toBe(process.pid);
  });

  describe.skipIf(process.platform !== 'linux')('a pid that answers but is not the writer (Linux /proc)', () => {
    const kids: ChildProcess[] = [];
    afterEach(() => { for (const k of kids.splice(0)) k.kill('SIGTERM'); });
    const lockOf = (pid: number, mark?: string) => fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid, port: 3467, startedAt: 'earlier', ...(mark ? { mark } : {}) }));
    const markOf = (pid: number) => `${linuxPidNamespace()}|${linuxStartMark(pid)}`;
    const until = async (what: string, fn: () => boolean) => {
      const end = Date.now() + 10_000;
      while (!fn()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    it('the lock it writes carries its pid namespace, boot id and start ticks', () => {
      acquireInstanceLock(3456);
      const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
      expect(lock.mark).toBe(markOf(process.pid));
      expect(lock.mark).toMatch(/^pid:\[\d+\]\|[0-9a-f-]+:\d+$/);
    });

    it('the writer, alive, still refuses; the same pid with another start or boot is a reused pid and is taken over', () => {
      const live = process.ppid;
      lockOf(live, markOf(live));
      expect(() => acquireInstanceLock(3456)).toThrow(InstanceLockError);
      expect(instanceLockHolderGone({ pid: live, mark: `${linuxPidNamespace()}|${linuxBootId()}:1` })).toBe(true);
      expect(instanceLockHolderGone({ pid: live, mark: `${linuxPidNamespace()}|00000000-0000-0000-0000-000000000000:${linuxProcStat(live)!.startTicks}` })).toBe(true);
      // A lock of another pid namespace names another process here: only the signal probe counts (alive: refused).
      expect(instanceLockHolderGone({ pid: live, mark: `pid:[1]|${linuxBootId()}:1` })).toBe(false);
      // An older lock with no mark: alive is alive.
      expect(instanceLockHolderGone({ pid: live })).toBe(false);
      lockOf(live, `${linuxPidNamespace()}|${linuxBootId()}:1`);
      expect(() => acquireInstanceLock(3456)).not.toThrow();
      expect(JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')).pid).toBe(process.pid);
    });

    it('a zombie holder (exited, its parent not reaping it) holds nothing: taken over, with a mark or without', async () => {
      // `sleep 0` becomes a child of the exec'd `sleep 5`, which never waits for it: a zombie until that one ends.
      const sh = spawn('sh', ['-c', 'sleep 0 & echo $!; exec sleep 5'], { stdio: ['ignore', 'pipe', 'ignore'] });
      kids.push(sh);
      let out = '';
      sh.stdout!.on('data', (b) => { out += String(b); });
      await until('the zombie pid', () => /^\d+\n/.test(out));
      const zombie = Number(out.trim());
      await until('it to be a zombie', () => linuxProcStat(zombie)?.state === 'Z');
      expect(instanceLockHolderGone({ pid: zombie })).toBe(true);
      expect(instanceLockHolderGone({ pid: zombie, mark: `${linuxPidNamespace()}|${linuxBootId()}:${linuxProcStat(zombie)!.startTicks}` })).toBe(true);
      lockOf(zombie);
      expect(() => acquireInstanceLock(3456)).not.toThrow();
    });

    // A killed process whose thread is inside a call that must finish (an fsync under heavy disk load) answers its pid
    // with SIGKILL pending, then exiting, until the call ends: evidence/kill-restart-lock/dstate-4gb.out of the
    // leader takeover task shows the real /proc lines these mirror.
    it('a killed holder the kernel is still ending reads as dying: SIGKILL pending, or exiting', () => {
      const stat = (flags: number) => `123 (bun) D 1 123 123 0 -1 ${flags} 0 0 0 0 1 1 0 0 20 0 1 0 999 0 0`;
      const status = (sig: string, shd: string) => `Name:\tbun\nState:\tD (disk sleep)\nSigPnd:\t${sig}\nShdPnd:\t${shd}\n`;
      const read = (st: string, stt: string) => (p: string) => (p.endsWith('/status') ? st : stt);
      expect(linuxDying(123, read(status('0000000000000100', '0000000000000100'), stat(0x400000)))).toBe(true);
      expect(linuxDying(123, read(status('0000000000000000', '0000000000000100'), stat(0x400000)))).toBe(true);
      expect(linuxDying(123, read(status('0000000000000100', '0000000000000000'), stat(0x400000)))).toBe(true);
      expect(linuxDying(123, read(status('0000000000000000', '0000000000000000'), stat(0x400004)))).toBe(true);
      // Other signals pending (SIGTERM, SIGCHLD), not exiting: it runs on.
      expect(linuxDying(123, read(status('0000000000014000', '0000000000004000'), stat(0x400000)))).toBe(false);
      expect(linuxDying(123, () => null)).toBe(null);
      expect(linuxDying(process.pid)).toBe(false);
      expect(linuxDying(2 ** 30)).toBe(null);
    });

    it('the holder is gone, dying (read in its own pid namespace) or running', () => {
      const live = process.ppid;
      expect(instanceLockHolderState({ pid: 2 ** 30 }, () => true)).toBe('gone');
      expect(instanceLockHolderState({ pid: live, mark: markOf(live) }, () => true)).toBe('dying');
      expect(instanceLockHolderState({ pid: live }, () => true)).toBe('dying');
      expect(instanceLockHolderState({ pid: live, mark: markOf(live) }, () => false)).toBe('running');
      // A pid of another namespace names another process here: never read as dying.
      expect(instanceLockHolderState({ pid: live, mark: `pid:[1]|${linuxBootId()}:1` }, () => true)).toBe('running');
      // The real read: the test runner runs on.
      expect(instanceLockHolderState({ pid: live, mark: markOf(live) })).toBe('running');
    });
  });

  it('takes over a corrupt lock file', () => {
    fs.writeFileSync(LOCK_FILE, 'not json at all');
    expect(() => acquireInstanceLock(3456)).not.toThrow();
  });

  it('release removes the file; re-acquire then succeeds', () => {
    acquireInstanceLock(3456);
    releaseInstanceLock();
    expect(fs.existsSync(LOCK_FILE)).toBe(false);
    expect(() => acquireInstanceLock(3457)).not.toThrow();
  });

  it('updateInstanceLockPort rewrites the recorded port only for our own lock', () => {
    acquireInstanceLock(0);
    updateInstanceLockPort(54321);
    const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    expect(lock.port).toBe(54321);
  });

  it('release does NOT remove a lock now owned by someone else', () => {
    acquireInstanceLock(3456);
    // Another process crashed us and took over (simulated foreign rewrite).
    fs.writeFileSync(
      LOCK_FILE,
      JSON.stringify({ pid: 2 ** 30, port: 9999, startedAt: 'takeover' }),
    );
    releaseInstanceLock();
    expect(fs.existsSync(LOCK_FILE)).toBe(true);
  });
});

describe('a start waits out a dying holder (waitOutDyingLockHolder)', () => {
  const lock = (pid: number) => fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid, port: 3467, startedAt: 'earlier' }));
  const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };

  it('no lock, its own, or a holder that runs or is gone: no wait', async () => {
    expect(await waitOutDyingLockHolder({ state: () => 'dying', ...clock() })).toBe('none');
    lock(process.pid);
    expect(await waitOutDyingLockHolder({ state: () => 'dying', ...clock() })).toBe('none');
    lock(4242);
    expect(await waitOutDyingLockHolder({ state: () => 'running', ...clock() })).toBe('none');
    expect(await waitOutDyingLockHolder({ state: () => 'gone', ...clock() })).toBe('none');
  });

  it('a dying holder is waited for until it is gone, said once, and the lock is then taken over', async () => {
    lock(2 ** 30);
    const states = ['dying', 'dying', 'dying', 'gone'] as const;
    let i = 0;
    const said: Array<[number, number]> = [];
    const c = clock();
    expect(await waitOutDyingLockHolder({ state: () => states[Math.min(i++, 3)]!, onWait: (pid, ms) => said.push([pid, ms]), everyMs: 250, ...c })).toBe('gone');
    expect(said).toEqual([[2 ** 30, 0]]);
    expect(c.now()).toBe(750);
    expect(() => acquireInstanceLock(3456)).not.toThrow();
  });

  it('one that never goes is told every 30 s and given up at maxMs: the lock then refuses as before', async () => {
    lock(process.ppid);
    const said: number[] = [];
    const c = clock();
    expect(await waitOutDyingLockHolder({ state: () => 'dying', onWait: (_pid, ms) => said.push(ms), maxMs: 95_000, everyMs: 5_000, ...c })).toBe('timeout');
    expect(said).toEqual([0, 30_000, 60_000, 90_000]);
    expect(c.now()).toBe(95_000);
    expect(() => acquireInstanceLock(3456)).toThrow(InstanceLockError);
  });

  it('a lock another server took meanwhile ends the wait: the lock decides', async () => {
    lock(4242);
    const c = clock();
    const sleep = async (ms: number) => { await c.sleep(ms); lock(5151); };
    expect(await waitOutDyingLockHolder({ state: (h) => (h.pid === 4242 ? 'dying' : 'running'), now: c.now, sleep })).toBe('gone');
  });

  // The class: a start that takes the server's lock refuses while the holder's pid answers. A killed holder the kernel
  // is still ending answers for as long as its last call takes (minutes under heavy disk load, 2026-11-29): every start
  // that takes the lock waits that out first. A new caller of the lock without the wait fails here.
  it('every start that takes the server lock waits out a dying holder first', () => {
    const root = path.resolve(__dirname, '../../src');
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
    walk(root);
    const callers: string[] = [];
    for (const f of files) {
      const rel = path.relative(path.resolve(root, '..'), f).split(path.sep).join('/');
      if (rel === 'src/core/instance-lock.ts' || rel.startsWith('src/core/leader/permit/')) continue;
      const src = fs.readFileSync(f, 'utf8');
      if (!/core\/instance-lock(\.js)?['"]|from '\.\/instance-lock(\.js)?'/.test(src)) continue;
      const call = src.search(/\bacquireInstanceLock\(/);
      if (call < 0) continue;
      callers.push(rel);
      const wait = src.search(/\bwaitOutDyingLockHolder\(/);
      expect(wait >= 0 && wait < call, `${rel} takes the server lock without waiting out a dying holder first`).toBe(true);
    }
    expect(callers).toEqual(['src/web/server.ts']);
  });
});

describe('foreign DB-holder detection (lsof layer)', () => {
  const DB_FILE = path.join(TASKS_DIR, 'tasks.sqlite');

  it('reports no holders when nothing has the DB open', async () => {
    await fsp.mkdir(TASKS_DIR, { recursive: true });
    fs.writeFileSync(DB_FILE, '');
    expect(await listForeignDbHolders()).toEqual([]);
  });

  it('detects a resident foreign holder and excludes our own pid', async () => {
    await fsp.mkdir(TASKS_DIR, { recursive: true });
    fs.writeFileSync(DB_FILE, '');
    // A real foreign process holding the file open: tail -f keeps an fd on it.
    const { spawn } = await import('node:child_process');
    const holder = spawn('tail', ['-f', DB_FILE], { stdio: 'ignore' });
    try {
      // Wait until tail has opened the fd and lsof sees it.
      let holders: Awaited<ReturnType<typeof listForeignDbHolders>> = [];
      await vi.waitFor(async () => {
        holders = await listForeignDbHolders();
        expect(holders.some((h) => h.pid === holder.pid)).toBe(true);
      }, { timeout: 10_000, interval: 50 });
      expect(holders.some((h) => h.pid === process.pid)).toBe(false);

      const unregister = registerManagedDbHolder(holder.pid!);
      expect(
        (await listForeignDbHolders()).some((h) => h.pid === holder.pid),
      ).toBe(false);
      unregister();
      expect(
        (await listForeignDbHolders()).some((h) => h.pid === holder.pid),
      ).toBe(true);

      // Persistence check (short gap): same pid across both probes survives.
      const persistent = await listPersistentForeignDbHolders(200);
      expect(persistent.some((h) => h.pid === holder.pid)).toBe(true);
    } finally {
      holder.kill('SIGKILL');
    }
  });

  it('a transient holder does not count as persistent', async () => {
    await fsp.mkdir(TASKS_DIR, { recursive: true });
    fs.writeFileSync(DB_FILE, '');
    const { spawn } = await import('node:child_process');
    const holder = spawn('tail', ['-f', DB_FILE], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 300));
    // Dies between the two probes — like an on-stop hook child.
    setTimeout(() => holder.kill('SIGKILL'), 100);
    const persistent = await listPersistentForeignDbHolders(600);
    expect(persistent.some((h) => h.pid === holder.pid)).toBe(false);
  });
});

/**
 * The watchdog's two edges, without lsof or a real second writer.
 *
 * The alert edge was already the point of the persistence rule (one rogue writer
 * must alert once, not every minute). The all-clear edge is new: the SECOND
 * WRITER card is keyed 'task-db-writers', and the user killing the rogue process
 * is what retires it — otherwise the scariest card in the feed stays red after the
 * danger is gone, and starts being ignored.
 */
describe('foreign-writer watchdog edges (stepForeignWriterWatch)', () => {
  const rogue = { pid: 999, command: 'open-walnut' };
  const other = { pid: 1000, command: 'open-walnut' };

  /** Feed a sequence of per-tick holder lists; collect what each tick reported. */
  function run(ticks: Array<Array<{ pid: number; command: string }>>) {
    let state = initialForeignWriterWatchState();
    return ticks.map((holders) => {
      const out = stepForeignWriterWatch(holders, state);
      state = out.next;
      return { alert: out.alert.map(h => h.pid), allClear: out.allClear };
    });
  }

  it('has a stable condition key', () => {
    expect(TASK_DB_WRITERS_RECOVERY_KEY).toBe('task-db-writers');
  });

  it('alerts only on the SECOND consecutive tick (the transient-hook filter)', () => {
    const out = run([[rogue], [rogue]]);
    expect(out[0]).toEqual({ alert: [], allClear: false }); // first sighting
    expect(out[1]).toEqual({ alert: [999], allClear: false });
  });

  it('a transient holder (one tick only) never alerts, and never "recovers"', () => {
    // An on-stop hook child holds the DB for milliseconds. It was never a
    // condition, so its disappearance must not fire a recovery either.
    const out = run([[rogue], [], []]);
    expect(out.every(o => o.alert.length === 0)).toBe(true);
    expect(out.every(o => !o.allClear)).toBe(true);
  });

  it('does not re-alert for the same pid tick after tick', () => {
    const out = run([[rogue], [rogue], [rogue], [rogue]]);
    expect(out.map(o => o.alert.length)).toEqual([0, 1, 0, 0]);
  });

  it('THE RECOVERY EDGE: all-clear fires once, on the tick the rogue is gone', () => {
    const out = run([[rogue], [rogue], [], []]);
    expect(out[1].alert).toEqual([999]);
    expect(out[2]).toEqual({ alert: [], allClear: true });
    // …and exactly once: a healthy box must not signal recovery every minute.
    expect(out[3]).toEqual({ alert: [], allClear: false });
  });

  it('does NOT announce all-clear while the writer is still there', () => {
    // The trap this pins: on the tick AFTER an alert, `fresh` is empty (the pid is
    // already in alertedPids), so an implementation keyed off `fresh`/`persistent`
    // would report recovery with the rogue writer still holding the database.
    const out = run([[rogue], [rogue], [rogue]]);
    expect(out.every(o => !o.allClear)).toBe(true);
  });

  it('waits for EVERY holder to leave, not just the alerted one', () => {
    const out = run([[rogue], [rogue], [other], [other], []]);
    expect(out[1].alert).toEqual([999]);   // rogue alerted
    expect(out[2].allClear).toBe(false);   // `other` still holding
    expect(out[3].alert).toEqual([1000]);  // `other` becomes persistent → alerts
    expect(out[4].allClear).toBe(true);    // now genuinely nobody
  });

  it('re-arms across episodes', () => {
    const out = run([[rogue], [rogue], [], [rogue], [rogue], []]);
    expect(out.map(o => o.alert.length)).toEqual([0, 1, 0, 0, 1, 0]);
    expect(out.map(o => o.allClear)).toEqual([false, false, true, false, false, true]);
  });

  it('never fires all-clear on a box that has never seen a foreign writer', () => {
    const out = run([[], [], [], []]);
    expect(out.every(o => !o.allClear && o.alert.length === 0)).toBe(true);
  });
});
