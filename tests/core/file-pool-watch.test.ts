/**
 * The file pool watch: a stall of every file call behind held file threads, which the
 * loop monitor cannot see, is logged with who holds the threads.
 *
 * The held-pool case is real: opens of a FIFO with no writer each hold one file thread
 * until a writer comes (the shape of 2026-12-02 18:30Z, when a config read took 9.2 s
 * while the loop was idle). The OS capture is a stand-in (macOS `sample` is not on the
 * test hosts); its parsers are checked on a real report's shape.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { log } from '../../src/logging/index.js';
import { filesFromLsof, outsideOpen, parsePoolProc, parsePoolSample, startFilePoolWatch, type PoolCapture } from '../../src/core/file-pool-watch.js';

afterEach(() => { vi.restoreAllMocks(); });

const frame = (depth: number, n: number, fn: string, lib: string) => `${' '.repeat(4 + depth * 2)}+ ${n} ${fn}  (in ${lib}) + 8  [0x1]`;
const poolThread = (id: number, leaf: string) => [
  `    1 Thread_${id}: Bun Pool ${id}`,
  frame(0, 1, 'thread_start', 'libsystem_pthread.dylib'),
  frame(1, 1, '_pthread_start', 'libsystem_pthread.dylib'),
  frame(2, 1, '???', 'walnut-darwin-arm64'),
  frame(3, 1, leaf, 'libsystem_kernel.dylib'),
].join('\n');

describe('parsers', () => {
  it('counts the pool threads in a call, not the idle ones, from a sample report', () => {
    const text = ['Call graph:', '    1 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)', frame(0, 1, 'kevent64', 'libsystem_kernel.dylib'),
      poolThread(2, '__ulock_wait2'), poolThread(3, '__open'), poolThread(4, '__open'), poolThread(5, 'read'), '', 'Sort by top of stack'].join('\n');
    const view = parsePoolSample(text);
    expect(view.threads).toBe(4);
    expect(view.busy).toBe(3);
    expect(view.leaves).toEqual([{ frame: '__open (libsystem_kernel.dylib)', threads: 2 }, { frame: 'read (libsystem_kernel.dylib)', threads: 1 }]);
  });

  it('reads the Linux capture and the FIFOs lsof lists', () => {
    const proc = ['Bun Pool 1\tfutex_wait_queue\t202 0x1', 'Bun Pool 2\tpipe_wait\t257 0x2', 'Bun Pool 3\tpipe_wait\t257 0x3', 'Bun Pool 4\t0\t98 0x4', 'walnut\tep_poll\t232'].join('\n');
    // `0`: a kernel that shows no wchan; in futex the thread waits for work.
    expect(parsePoolProc(proc)).toEqual({ threads: 4, busy: 2, leaves: [{ frame: 'pipe_wait syscall 257', threads: 2 }] });
    expect(filesFromLsof(['p1', 'f3', 'tREG', 'n/tmp/a.log', 'f4', 'tIPv4', 'n*:3456', 'f9', 'tFIFO', 'n/tmp/x.fifo', 'f10', 'tFIFO', 'n/tmp/x.fifo'].join('\n'))).toEqual({ fifos: ['/tmp/x.fifo'], files: ['/tmp/a.log'] });
  });
});

/**
 * Runs `inside` while more opens of a FIFO with no writer than any runtime's file pool has threads
 * (Node 4 by default, Bun one per core) hold every file thread, then lets them all return.
 */
async function withHeldPool(inside: (fifo: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-watch-'));
  const fifo = path.join(dir, 'held.fifo');
  execFileSync('mkfifo', [fifo]);
  const holders: Array<Promise<void>> = [];
  const hold = (n: number) => { for (let i = 0; i < n; i++) holders.push(fsp.open(fifo, 'r').then((h) => h.close(), () => undefined)); };
  // A writer lets every open return; non-blocking, so it never waits in the pool itself. It stays
  // open until every holder is back (an open queued behind the held ones would block again).
  let writer: number | null = null;
  const openWriter = () => {
    try { writer = fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK); } catch { release = setTimeout(openWriter, 50); }
  };
  let release = setTimeout(openWriter, 5_000);
  try {
    // More opens until a stat waits behind them: a pool may start its threads as work comes. What runs
    // inside then waits behind them too, as a read did that day.
    for (let round = 0; ; round++) {
      hold(os.availableParallelism() + 4);
      await new Promise((r) => setTimeout(r, 100));
      const waited = await Promise.race([fsp.stat(os.tmpdir()).then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 200))]);
      if (waited) break;
      if (round >= 8) throw new Error(`${holders.length} FIFO opens did not hold the file pool`);
    }
    await inside(fifo);
  } finally {
    if (writer === null) { clearTimeout(release); openWriter(); }
    await Promise.all(holders);
    clearTimeout(release);
    if (writer !== null) fs.closeSync(writer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('startFilePoolWatch', () => {
  it('logs a held pool with its holders when every file thread is taken (real FIFO opens)', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => undefined);
    let fifoPath = '';
    const captureFn = vi.fn(async (): Promise<PoolCapture> => ({ pool: { threads: 4, busy: 4, leaves: [{ frame: '__open (libsystem_kernel.dylib)', threads: 4 }] }, fifos: [fifoPath], opened: [] }));
    const watch = startFilePoolWatch({ probePath: os.tmpdir(), everyMs: 3_600_000, heldMs: 300, captureFn });
    await withHeldPool(async (fifo) => { fifoPath = fifo; await watch.probeOnce(); });
    watch.stop();
    const line = warn.mock.calls.find((c) => c[0] === 'file pool held');
    expect(line, 'no "file pool held" line').toBeTruthy();
    const fields = line![1] as Record<string, unknown>;
    expect(fields.probeMs as number).toBeGreaterThanOrEqual(300);
    expect(fields).toMatchObject({ poolBusy: 4, fifos: [fifoPath] });
    expect(captureFn).toHaveBeenCalledTimes(1);
  }, 20_000);

  it.runIf(process.platform === 'linux' && !!process.versions.bun)('the OS capture finds the held pool threads of this process', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => undefined);
    // The capture runs in child processes, so it answers while the file threads are held.
    const watch = startFilePoolWatch({ probePath: os.tmpdir(), everyMs: 3_600_000, heldMs: 300 });
    await withHeldPool(() => watch.probeOnce());
    watch.stop();
    const fields = warn.mock.calls.find((c) => c[0] === 'file pool held')?.[1] as Record<string, number> | undefined;
    expect(fields, 'no "file pool held" line').toBeTruthy();
    expect(fields!.poolThreads).toBeGreaterThan(0);
    expect(fields!.poolBusy).toBeGreaterThan(0);
    // Another process opened the same directory while this one's pool was held.
    expect(typeof fields!.outsideOpenMs).toBe('number');
    expect(fields!.outsideRunMs).toBeGreaterThanOrEqual(fields!.outsideOpenMs);
  }, 30_000);

  it('a held line carries the outside open the capture timed', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => undefined);
    const captureFn = async (): Promise<PoolCapture> => ({ pool: { threads: 18, busy: 14, leaves: [] }, fifos: [], opened: [], outside: { openMs: 2100.5, runMs: 2230 } });
    const statFn = () => new Promise((r) => setTimeout(r, 400));
    const watch = startFilePoolWatch({ probePath: '/', everyMs: 3_600_000, heldMs: 200, statFn, captureFn });
    await watch.probeOnce();
    watch.stop();
    expect(warn.mock.calls.find((c) => c[0] === 'file pool held')?.[1]).toMatchObject({ outsideOpenMs: 2100.5, outsideRunMs: 2230 });
  });
});

describe('outsideOpen', () => {
  it.runIf(fs.existsSync('/usr/bin/perl'))('times an open of a real directory inside another process', async () => {
    const got = await outsideOpen(os.tmpdir());
    expect(got, 'perl printed no time').not.toBeNull();
    expect(typeof got!.openMs).toBe('number');
    expect(got!.openMs!).toBeGreaterThanOrEqual(0);
    expect(got!.runMs).toBeGreaterThanOrEqual(Math.floor(got!.openMs!));
  });

  it('answers null when there is no perl to run, and when the directory cannot be opened', async () => {
    expect(await outsideOpen(os.tmpdir(), '/nonexistent/perl')).toBeNull();
    if (fs.existsSync('/usr/bin/perl')) expect(await outsideOpen(path.join(os.tmpdir(), `no-such-dir-${process.pid}-${Date.now()}`))).toBeNull();
  });

  it('captures at most once per gap, and stays quiet on a fast probe or a held loop', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => undefined);
    const captureFn = vi.fn(async () => null);
    let mode: 'slow' | 'fast' | 'loop' = 'slow';
    const statFn = async () => {
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 400));
      if (mode === 'loop') { const until = performance.now() + 300; while (performance.now() < until) { /* the loop itself held */ } }
    };
    const watch = startFilePoolWatch({ probePath: '/', everyMs: 3_600_000, heldMs: 200, gapMs: 3_600_000, statFn, captureFn });
    await watch.probeOnce();
    await watch.probeOnce();
    mode = 'fast';
    await watch.probeOnce();
    mode = 'loop';
    await watch.probeOnce();
    watch.stop();
    const held = warn.mock.calls.filter((c) => c[0] === 'file pool held');
    expect(held).toHaveLength(2);
    expect(captureFn).toHaveBeenCalledTimes(1);
    expect(held[1][1]).toMatchObject({ captured: false, heldSinceStart: 2 });
  });
});

describe('wiring', () => {
  it('the server starts the watch at boot', () => {
    const server = fs.readFileSync(path.join(__dirname, '../../src/web/server.ts'), 'utf8');
    expect(server).toMatch(/startFilePoolWatch\(\{ probePath: WALNUT_HOME \}\)/);
  });
});
