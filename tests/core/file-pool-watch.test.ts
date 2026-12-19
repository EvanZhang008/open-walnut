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
import { filesFromLsof, machineView, outsideOpen, parsePoolProc, parsePoolSample, parseProcPressure, parseTopSample, parseVmStatSecond, selfOpen, startFilePoolWatch, type PoolCapture } from '../../src/core/file-pool-watch.js';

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

describe('selfOpen', () => {
  it('times an open of a real directory in a child of this runtime, then SELF_MANY at once, as the held line carries them', async () => {
    const got = await selfOpen(os.tmpdir());
    expect(got, 'the runtime printed no time').not.toBeNull();
    expect(got!.openMs).toBeGreaterThanOrEqual(0);
    expect(got!.runMs).toBeGreaterThanOrEqual(got!.openMs!);
    expect(got!.manyMs, 'the child timed no opens at once').toBeGreaterThanOrEqual(0);
    expect(got!.runMs).toBeGreaterThanOrEqual(got!.manyMs!);
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => undefined);
    const captureFn = async (): Promise<PoolCapture> => ({ pool: { threads: 18, busy: 14, leaves: [] }, fifos: [], opened: [], outside: { openMs: 62, runMs: 3637 }, self: got! });
    const watch = startFilePoolWatch({ probePath: '/', everyMs: 3_600_000, heldMs: 200, statFn: () => new Promise((r) => setTimeout(r, 400)), captureFn });
    await watch.probeOnce();
    watch.stop();
    expect(warn.mock.calls.find((c) => c[0] === 'file pool held')?.[1]).toMatchObject({ outsideOpenMs: 62, selfOpenMs: got!.openMs, selfRunMs: got!.runMs, selfManyMs: got!.manyMs });
  }, 30_000);

  it('a missing executable or directory gives no time', async () => {
    expect(await selfOpen(os.tmpdir(), '/nonexistent/runtime')).toBeNull();
    expect(await selfOpen(path.join(os.tmpdir(), `no-such-dir-${process.pid}-${Date.now()}`))).toBeNull();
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

describe('machine view', () => {
  // Two samples of macOS `top -l 2 -s 1 -n 5 -o cpu -stats pid,command,cpu`; only the second is read.
  const TOP = [
    'Processes: 900 total, 3 running, 897 sleeping, 5000 threads',
    'Load Avg: 1.00, 1.00, 1.00',
    'CPU usage: 1.0% user, 1.0% sys, 98.0% idle',
    'PhysMem: 10G used (1G wired, 0B compressor), 20G unused.',
    'VM: 10T vsize, 1G framework vsize, 100(0) swapins, 200(0) swapouts.',
    '',
    'PID    COMMAND          %CPU',
    '1      launchd          0.0',
    'Processes: 901 total, 4 running, 897 sleeping, 5001 threads',
    'Load Avg: 9.37, 7.12, 6.50',
    'CPU usage: 15.32% user, 8.20% sys, 76.46% idle',
    'PhysMem: 47G used (8602M wired, 16G compressor), 94M unused.',
    'VM: 379T vsize, 6144M framework vsize, 8351560(42) swapins, 16222966(7) swapouts.',
    'Networks: packets: 1/1G in, 1/1G out.',
    '',
    'PID    COMMAND          %CPU',
    '31640  videocall        35.2',
    '40441  Browser Helper   29.1',
    '0      kernel_task      17.5',
  ].join('\n')

  // macOS `vm_stat -c 2 1`: the first row is since boot (K and M suffixes), the second is that second's own.
  const VM = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    '    free   active   specul inactive throttle    wired  prgable   faults     copy    0fill reactive   purged file-backed anonymous cmprssed cmprssor  dcomprs   comprs  pageins  pageout  swapins swapouts',
    '   17520   904452    13030   892332        0   599730    27272  129807M   17875M   55458M 8369548K  417860K      590783   1219031  2852231   673544 4994084K 6317702K 4486956K 37243558  8697017 16986216 ',
    '    4736   908608     7924   899517        0   606798    20110    72255    10753    25485       16        8      594771   1221278  2851831   673389      358        0     9310       18        0        0',
  ].join('\n')

  it('reads that second of vm_stat: the compressor\'s and the pager\'s work, and free pages', () => {
    expect(parseVmStatSecond(VM)).toEqual({ decompressions: 358, compressions: 0, pageins: 9310, pageouts: 18, faults: 72255, free: 4736 })
  })

  it('a vm_stat without its per-second row, or with a short row, reads as nothing', () => {
    expect(parseVmStatSecond(VM.split('\n').slice(0, 3).join('\n'))).toBeNull()
    expect(parseVmStatSecond(VM.replace(/ +0$/, ''))).toBeNull()
    expect(parseVmStatSecond('')).toBeNull()
  })

  it('reads the second top sample: CPU, memory, that second\'s swaps and the busiest processes', () => {
    expect(parseTopSample(TOP)).toEqual({
      load: '9.37, 7.12, 6.50', cpu: '15.32% user, 8.20% sys, 76.46% idle',
      mem: '47G used (8602M wired, 16G compressor), 94M unused.', swapIns: 42, swapOuts: 7,
      top: [{ pid: 31640, command: 'videocall', cpu: 35.2 }, { pid: 40441, command: 'Browser Helper', cpu: 29.1 }, { pid: 0, command: 'kernel_task', cpu: 17.5 }],
    })
    expect(parseTopSample('')).toBeNull()
  })

  it('reads the Linux load and pressure lines', () => {
    const text = 'load\t4.10 3.00 2.00 2/900 1234\nio\tsome avg10=12.50 avg60=3.00 avg300=1.00 total=1 full avg10=9.00 avg60=2.00 avg300=0.50 total=1 \nmemory\tsome avg10=0.00 avg60=0.00 avg300=0.00 total=0 full avg10=0.00 avg60=0.00 avg300=0.00 total=0 \n'
    expect(parseProcPressure(text)).toEqual({
      top: [], load: '4.10 3.00 2.00 2/900 1234',
      pressure: { io: 'some avg10=12.50 avg60=3.00 avg300=1.00 total=1 full avg10=9.00 avg60=2.00 avg300=0.50 total=1', memory: 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0 full avg10=0.00 avg60=0.00 avg300=0.00 total=0' },
    })
  })

  it.runIf(process.platform === 'linux')('reads this Linux machine for real', async () => {
    const got = await machineView('linux')
    expect(got?.load).toMatch(/^\d+\.\d+ /)
  })

  it('a held line carries the machine view the capture took', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => undefined)
    const machine = { load: '9.37, 7.12, 6.50', swapIns: 42, top: [{ pid: 7, command: 'busy', cpu: 90 }] }
    const captureFn = async (): Promise<PoolCapture> => ({ pool: { threads: 18, busy: 14, leaves: [] }, fifos: [], opened: [], machine })
    const statFn = () => new Promise((r) => setTimeout(r, 400))
    const watch = startFilePoolWatch({ probePath: '/', everyMs: 3_600_000, heldMs: 200, statFn, captureFn })
    await watch.probeOnce()
    watch.stop()
    expect(warn.mock.calls.find((c) => c[0] === 'file pool held')?.[1]).toMatchObject({ machine })
  })
})
