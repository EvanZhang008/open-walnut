/**
 * File pool watch: says when the runtime's file worker threads are all taken,
 * and what holds them.
 *
 * Every asynchronous file call (fs.promises, the fs callbacks) runs on a small
 * pool of worker threads (Bun: one per core, 14 on the Mac). When every one of
 * them sits in a call that does not return (a FIFO opened with no peer, a file
 * whose read waits on a sync daemon, a dead mount), every other file call of the
 * server waits behind them while the loop stays idle, so the stall monitor sees
 * nothing (event-loop-monitor.ts) and the CPU profile shows an idle loop.
 * 2026-12-02 18:30Z: two holds of about 12 s each; a config read took 9.2 s,
 * every threads read 8 to 15 s, a thread_update landed after its caller's 10 s
 * deadline and was counted lost. Nothing in the log named the holder.
 *
 * A probe times one `stat` of the data directory every PROBE_EVERY_MS. A probe
 * of HELD_MS or more while the loop itself was on time is a held pool: the line
 * `file pool held` says so, and (at most once per CAPTURE_GAP_MS, CAPTURE_MAX per
 * boot) the OS view of who holds it, taken while the stat still waits: on macOS the stacks of the
 * pool threads (`sample`), on Linux each pool thread's kernel wait (/proc), and on
 * both the FIFOs the process has open and the files it opened since boot (a read
 * held in a file keeps it open; an open held before it returns names no file). The capture runs in
 * child processes and reads their stdout, never a file: a file read would wait
 * in the very pool it looks at. WALNUT_FILE_POOL_WATCH=0 turns it off.
 *
 * The holds seen on the Mac (12-03, 12-10, 12-11) were not calls that never return: 13 or 14 pool
 * threads sat in the kernel's open of plain files for 1 to 4 s, no FIFO open, while the loop's own
 * openSync and renameSync were slow in the same seconds. So the capture also times an open of the
 * probed directory by another process, inside that process (`outsideOpenMs`), and the child's whole
 * run (`outsideRunMs`, its start included): a slow outside open means the kernel's open is slow for
 * every process at that moment, not only this server's pool; a fast one points back at this server.
 *
 * 12-19 05:55Z a 14.2 s hold (14 pool threads in the kernel's open) while perl's open took 62 ms. Perl is
 * an Apple platform binary, and an endpoint agent on the Mac (it watches every open) may treat those apart
 * from other programs, so a fast perl open does not clear the machine. The capture also times the same
 * open by this server's own executable in a child process (`selfOpen`, the compiled binary run as its
 * runtime with BUN_BE_BUN=1): slow there and fast in perl means opens by programs like this one were held
 * at that moment, not this server's pool alone; fast in both points back at this server.
 *
 * 12-19 13:33Z a 6.5 s hold while that child's open took 204 ms (perl 108 ms): the slow opens were this
 * server's own. One open in a new process is not 14 at once, though, so the same child then makes
 * SELF_MANY opens of the directory together through its own pool (`selfManyMs`): slow there means
 * opens held up by running many at once in one process; fast means something this server's process
 * carries that a new one does not.
 *
 * 12-14 23:45Z the outside open took 257 ms and its run 6.2 s: the whole machine was slow, not this
 * server alone. So the capture also takes the machine's state in that second (`machine`): on macOS a
 * two-sample `top` (CPU split, memory used and compressed, swap-ins and swap-outs during the sample,
 * the busiest processes), on Linux the load and the kernel's pressure files (cpu, io, memory).
 */

import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { log } from '../logging/index.js';
import { lsofProgram } from '../utils/lsof-program.js';

export const PROBE_EVERY_MS = 5_000;
/** A stat this slow is a held pool: an idle pool answers in well under a millisecond. */
export const HELD_MS = 1_000;
export const CAPTURE_GAP_MS = 10 * 60_000;
export const CAPTURE_MAX = 12;
const CAPTURE_TIMEOUT_MS = 20_000;
/** The loop's heartbeat during a probe: a gap of half heldMs or more means the loop, not the pool, was held. */
const BEAT_MS = 50;

export interface PoolLeaf { frame: string; threads: number }
export interface PoolView { threads: number; busy: number; leaves: PoolLeaf[] }

/** Where a pool thread waits for work: not a holder. */
const IDLE_LEAF = /__ulock_wait|__psynch_cvwait|__workq_kernreturn|futex_wait|futex_wait_queue|do_futex/;
const FUTEX_NR = new Set(['202', '98']);

/**
 * The pool threads in a macOS `sample` report: how many, how many were in a
 * call (their heaviest leaf is not the idle wait), and those leaves, most threads first.
 */
export function parsePoolSample(text: string): PoolView {
  const lines = text.split('\n');
  const leaves = new Map<string, number>();
  let threads = 0;
  let busy = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!/\bThread_\d+.*\bBun Pool\b/.test(lines[i])) continue;
    threads += 1;
    const depth0 = (/^\s*/.exec(lines[i]) ?? [''])[0].length;
    let best: { n: number; fn: string } | null = null;
    let prev: { depth: number; n: number; fn: string } | null = null;
    for (i += 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim() || (/^\s*\d+\s+Thread_\d+/.test(line) && (/^\s*/.exec(line) ?? [''])[0].length <= depth0)) { i -= 1; break; }
      const m = /^([\s+!:|]*)(\d+)\s+(.+?)\s+\(in ([^)]+)\)/.exec(line);
      if (!m) continue;
      const cur = { depth: m[1].length, n: Number(m[2]), fn: `${m[3].trim()} (${m[4].trim()})` };
      if (prev && cur.depth <= prev.depth && (!best || prev.n > best.n)) best = prev;
      prev = cur;
    }
    if (prev && (!best || prev.n > best.n)) best = prev;
    if (best && !IDLE_LEAF.test(best.fn)) {
      busy += 1;
      leaves.set(best.fn, (leaves.get(best.fn) ?? 0) + 1);
    }
  }
  return { threads, busy, leaves: [...leaves].map(([frame, n]) => ({ frame, threads: n })).sort((a, b) => b.threads - a.threads).slice(0, 8) };
}

/** The pool threads in the Linux capture: `<comm>\t<wchan>\t<syscall line>` per thread. */
export function parsePoolProc(text: string): PoolView {
  const leaves = new Map<string, number>();
  let threads = 0;
  let busy = 0;
  for (const line of text.split('\n')) {
    const [comm, wchan, sys] = line.split('\t');
    if (!comm || !/Bun Pool/.test(comm)) continue;
    threads += 1;
    const nr = (sys || '?').trim().split(' ')[0];
    const where = (wchan || '').trim();
    // Some kernels show no wchan (`0`): a thread in futex (202 on x86_64, 98 on arm64) then waits for work.
    if (IDLE_LEAF.test(where) || ((where === '' || where === '0') && FUTEX_NR.has(nr))) continue;
    const frame = `${where || '?'} syscall ${nr}`;
    busy += 1;
    leaves.set(frame, (leaves.get(frame) ?? 0) + 1);
  }
  return { threads, busy, leaves: [...leaves].map(([frame, n]) => ({ frame, threads: n })).sort((a, b) => b.threads - a.threads).slice(0, 8) };
}

/** The files in `lsof -F tn` output (a `t` line, then its `n` line): FIFOs, and regular files and directories. */
export function filesFromLsof(text: string): { fifos: string[]; files: string[] } {
  const fifos = new Set<string>();
  const files = new Set<string>();
  let type = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('t')) type = line.slice(1);
    else if (line.startsWith('n')) {
      if (type === 'FIFO') fifos.add(line.slice(1));
      else if (type === 'REG' || type === 'DIR') files.add(line.slice(1));
      type = '';
    }
  }
  return { fifos: [...fifos], files: [...files] };
}

/** `killSignal`: `sample` ends on SIGINT and writes its report; a SIGTERM could leave the server stopped mid-stack. */
function run(bin: string, args: string[], killSignal: NodeJS.Signals = 'SIGTERM', env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: CAPTURE_TIMEOUT_MS, killSignal, maxBuffer: 16 * 1024 * 1024, ...(env ? { env } : {}) }, (_err, stdout) => resolve(String(stdout ?? '')));
  });
}

/**
 * `opened`: files open now that were not 30 s after boot (a read held in a file keeps it open).
 * `outside`: an open of the probed directory by another process (see the header); absent where none ran.
 */
export interface PoolCapture { pool: PoolView; fifos: string[]; opened: string[]; outside?: OutsideOpen; self?: OutsideOpen; machine?: MachineView }

/**
 * `openMs`: the open as timed inside the other process (null when it printed no time); `runMs`: its whole
 * run; `manyMs` (selfOpen only): SELF_MANY opens at once in that process, timed there.
 */
export interface OutsideOpen { openMs: number | null; runMs: number; manyMs?: number }

const OUTSIDE_OPEN = 'my $t = time; opendir(my $d, $ARGV[0]) or exit 1; printf("%.1f\\n", (time - $t) * 1000)';

/** Times an open of `dir` by a separate process (perl, on macOS and most Linux); null where perl is missing. */
export async function outsideOpen(dir: string, perl = '/usr/bin/perl'): Promise<OutsideOpen | null> {
  const start = performance.now();
  const out = (await run(perl, ['-MTime::HiRes=time', '-e', OUTSIDE_OPEN, dir])).trim();
  const runMs = Math.round(performance.now() - start);
  if (!out) return runMs >= CAPTURE_TIMEOUT_MS ? { openMs: null, runMs } : null;
  const openMs = Number(out);
  return { openMs: Number.isFinite(openMs) ? openMs : null, runMs };
}

/** How many opens the child makes at once: the pool threads seen in the kernel's open in every hold so far. */
export const SELF_MANY = 14;
// The same open as OUTSIDE_OPEN, in this server's own runtime (bun or node: both take -e and the path last),
// printed first; then SELF_MANY async opens together, printed on the next line once all returned.
const SELF_OPEN = `const fs = require("fs"); const p = process.argv[process.argv.length - 1]; let t = performance.now(); fs.closeSync(fs.openSync(p, "r")); console.log((performance.now() - t).toFixed(1)); t = performance.now(); Promise.all(Array.from({ length: ${SELF_MANY} }, () => fs.promises.open(p, "r").then((h) => h.close()))).then(() => console.log((performance.now() - t).toFixed(1)))`;

/**
 * Times an open of `dir` by this server's own executable in a child process (see the header):
 * BUN_BE_BUN=1 makes a compiled Walnut binary run as its runtime; bun and node ignore it. Null when
 * it printed nothing in time.
 */
export async function selfOpen(dir: string, exe = process.execPath): Promise<OutsideOpen | null> {
  const start = performance.now();
  const lines = (await run(exe, ['-e', SELF_OPEN, dir], 'SIGTERM', { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? os.tmpdir(), BUN_BE_BUN: '1' })).trim().split('\n').filter((l) => /^\d+(\.\d+)?$/.test(l.trim()));
  const runMs = Math.round(performance.now() - start);
  if (!lines.length) return runMs >= CAPTURE_TIMEOUT_MS ? { openMs: null, runMs } : null;
  const openMs = Number(lines[0]);
  const manyMs = lines.length > 1 ? Number(lines[1]) : NaN;
  return { openMs, runMs, ...(Number.isFinite(manyMs) ? { manyMs } : {}) };
}

/** The machine in the second of a hold: what was busy and whether memory was swapping. */
export interface MachineView {
  cpu?: string; mem?: string; swapIns?: number; swapOuts?: number; load?: string
  pressure?: Record<string, string>
  /** macOS: that second's memory work (vm_stat), in pages: the compressor's and the pager's, which top's swap counts leave out. */
  vm?: VmSecond
  top: { pid: number; command: string; cpu: number }[]
}

export interface VmSecond { decompressions: number; compressions: number; pageins: number; pageouts: number; faults: number; free: number }

const VM_COLUMNS: Record<keyof VmSecond, string> = { decompressions: 'dcomprs', compressions: 'comprs', pageins: 'pageins', pageouts: 'pageout', faults: 'faults', free: 'free' };

/**
 * The last row of `vm_stat -c 2 1` (macOS): its counters are that second's own (the first row is
 * since boot, with K and M suffixes), its page counts (free) are as they stand.
 */
export function parseVmStatSecond(text: string): VmSecond | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines.findIndex((l) => /^free\s/.test(l) && /\bdcomprs\b/.test(l));
  if (head < 0 || lines.length < head + 3) return null;
  const cols = lines[head].split(/\s+/);
  const row = lines[lines.length - 1].split(/\s+/);
  if (row.length !== cols.length) return null;
  const out = {} as VmSecond;
  for (const [k, col] of Object.entries(VM_COLUMNS) as [keyof VmSecond, string][]) {
    const v = Number(row[cols.indexOf(col)]);
    if (cols.indexOf(col) < 0 || !Number.isFinite(v)) return null;
    out[k] = v;
  }
  return out;
}

/** The last sample of `top -l 2 -s 1 -n N -o cpu -stats pid,command,cpu` (macOS); the "(n)" counts are that sample's own. */
export function parseTopSample(text: string): MachineView | null {
  const at = text.lastIndexOf('Processes:');
  if (at < 0) return null;
  const lines = text.slice(at).split('\n');
  const view: MachineView = { top: [] };
  let rows = false;
  for (const line of lines) {
    if (line.startsWith('Load Avg:')) view.load = line.slice(9).trim();
    else if (line.startsWith('CPU usage:')) view.cpu = line.slice(10).trim();
    else if (line.startsWith('PhysMem:')) view.mem = line.slice(8).trim();
    else if (line.startsWith('VM:')) {
      const i = /\((\d+)\)\s+swapins/.exec(line); const o = /\((\d+)\)\s+swapouts/.exec(line);
      if (i) view.swapIns = Number(i[1]);
      if (o) view.swapOuts = Number(o[1]);
    } else if (/^PID\s+COMMAND/.test(line)) rows = true;
    else if (rows) {
      const m = /^(\d+)\s+(.+?)\s+([\d.]+)\s*$/.exec(line);
      if (m) view.top.push({ pid: Number(m[1]), command: m[2], cpu: Number(m[3]) });
    }
  }
  return view;
}

/** Linux: `/proc/loadavg`, then `name some ... full ...` per pressure file, as the shell below prints them. */
export function parseProcPressure(text: string): MachineView {
  const view: MachineView = { top: [], pressure: {} };
  for (const line of text.split('\n')) {
    const [k, ...rest] = line.split('\t');
    if (!k || !rest.length) continue;
    if (k === 'load') view.load = rest.join(' ').trim();
    else view.pressure![k] = rest.join(' ').replace(/\s+/g, ' ').trim();
  }
  return view;
}

/** The machine's state now, from another process (never a file read here: it would wait in the pool). */
export async function machineView(platform: NodeJS.Platform): Promise<MachineView | null> {
  // By its bare name: /usr/bin/top is setuid, and a sandboxed run refuses it by path (tests/utils/ps-program-ratchet.test.ts).
  if (platform === 'darwin') {
    // The same second from vm_stat: the memory compressor's work, which top's swap counts do not show.
    const [top, vm] = await Promise.all([
      run('top', ['-l', '2', '-s', '1', '-n', '5', '-o', 'cpu', '-stats', 'pid,command,cpu']),
      run('vm_stat', ['-c', '2', '1']),
    ]);
    const view = parseTopSample(top);
    const second = parseVmStatSecond(vm);
    if (view && second) view.vm = second;
    return view;
  }
  if (platform !== 'linux') return null;
  const script = 'printf "load\\t%s\\n" "$(cat /proc/loadavg 2>/dev/null)"; for f in cpu io memory; do [ -r /proc/pressure/$f ] && printf "%s\\t%s\\n" "$f" "$(tr "\\n" " " < /proc/pressure/$f)"; done';
  return parseProcPressure(await run('/bin/sh', ['-c', script]));
}

const LIST_MAX = 20;

/** The files the process holds open, by name (macOS `lsof`, Linux /proc); null on any other OS. */
async function openFiles(platform: NodeJS.Platform, pid: number): Promise<{ fifos: string[]; files: string[] } | null> {
  if (platform === 'darwin') return filesFromLsof(await run(lsofProgram(process.env, platform), ['-b', '-nP', '-a', '-p', String(pid), '-F', 'tn']));
  if (platform !== 'linux') return null;
  const script = `for f in /proc/${pid}/fd/*; do l=$(readlink $f 2>/dev/null) || continue; case "$l" in pipe:*|socket:*|anon_inode:*) continue;; esac; if [ -p "$f" ]; then echo tFIFO; else echo tREG; fi; printf 'n%s\\n' "$l"; done`;
  return filesFromLsof(await run('/bin/sh', ['-c', script]));
}

async function capture(platform: NodeJS.Platform, pid: number, atBoot: ReadonlySet<string>, probePath: string): Promise<PoolCapture | null> {
  if (platform !== 'darwin' && platform !== 'linux') return null;
  // Started with the stacks, while the hold still holds: by the time `sample` ends it may be over.
  const outside = outsideOpen(probePath).catch(() => null);
  const self = selfOpen(probePath).catch(() => null);
  const machine = machineView(platform).catch(() => null);
  let pool: PoolView;
  if (platform === 'darwin') pool = parsePoolSample(await run('/usr/bin/sample', [String(pid), '1', '10', '-mayDie', '-file', '/dev/stdout'], 'SIGINT'));
  else {
    const script = `for t in /proc/${pid}/task/*; do printf '%s\\t%s\\t%s\\n' "$(cat $t/comm 2>/dev/null)" "$(cat $t/wchan 2>/dev/null)" "$(cat $t/syscall 2>/dev/null)"; done`;
    pool = parsePoolProc(await run('/bin/sh', ['-c', script]));
  }
  const open = await openFiles(platform, pid);
  const other = await outside;
  const own = await self;
  const box = await machine;
  return {
    pool, fifos: (open?.fifos ?? []).slice(0, LIST_MAX), opened: (open?.files ?? []).filter((f) => !atBoot.has(f)).slice(0, LIST_MAX),
    ...(other ? { outside: other } : {}),
    ...(own ? { self: own } : {}),
    ...(box ? { machine: box } : {}),
  };
}

export interface FilePoolWatchOptions {
  /** The path the probe stats (the data directory). */
  probePath: string;
  everyMs?: number;
  heldMs?: number;
  gapMs?: number;
  max?: number;
  platform?: NodeJS.Platform;
  /** Tests: the probe's file call and the OS capture. */
  statFn?: (p: string) => Promise<unknown>;
  captureFn?: () => Promise<PoolCapture | null>;
}

export interface FilePoolWatch { stop(): void; probeOnce(): Promise<void> }

/** Start the probe; the timer never holds the process open. */
export function startFilePoolWatch(opts: FilePoolWatchOptions): FilePoolWatch {
  const heldMs = opts.heldMs ?? HELD_MS;
  const gapMs = opts.gapMs ?? CAPTURE_GAP_MS;
  const max = opts.max ?? CAPTURE_MAX;
  const statFn = opts.statFn ?? stat;
  const platform = opts.platform ?? process.platform;
  // The files open 30 s after boot, so a capture names only what was opened since (read once, off the boot path).
  let atBoot: Set<string> = new Set();
  const bootRead = opts.captureFn ? undefined : setTimeout(() => { void openFiles(platform, process.pid).then((f) => { atBoot = new Set(f?.files ?? []); }); }, 30_000);
  bootRead?.unref?.();
  const captureFn = opts.captureFn ?? (() => capture(platform, process.pid, atBoot, opts.probePath));
  let probing = false;
  let lastCapture = -Infinity;
  let captures = 0;
  let held = 0;
  const probeOnce = async (): Promise<void> => {
    if (probing) return;
    probing = true;
    try {
      const start = performance.now();
      let answered = false;
      let captured: Promise<PoolCapture | null> | null = null;
      // At heldMs: a stat still unanswered while the loop kept turning the whole time is a held
      // pool. A heartbeat measures the loop: a sync hold of the loop that ends just before the
      // mark would otherwise look like a pending stat (its answer still queued behind the timers).
      // A held loop is the stall monitor's. The capture starts then, while the holders still
      // hold: after the stat answers they are gone.
      let pendingOnTime = false;
      let lastBeat = start;
      let maxGap = 0;
      const beat = setInterval(() => { const t = performance.now(); maxGap = Math.max(maxGap, t - lastBeat); lastBeat = t; }, BEAT_MS);
      let mark: ReturnType<typeof setTimeout> | undefined;
      const atHeld = new Promise<void>((resolve) => {
        mark = setTimeout(() => {
          maxGap = Math.max(maxGap, performance.now() - lastBeat);
          pendingOnTime = !answered && maxGap < heldMs / 2;
          if (pendingOnTime && captures < max && Date.now() - lastCapture >= gapMs) {
            captures += 1;
            lastCapture = Date.now();
            captured = captureFn().catch(() => null);
          }
          resolve();
        }, heldMs);
      });
      let ms: number;
      try {
        await Promise.resolve().then(() => statFn(opts.probePath)).catch(() => undefined);
        answered = true;
        ms = Math.round(performance.now() - start);
        if (ms < heldMs) return;
        await atHeld;
      } finally {
        clearTimeout(mark);
        clearInterval(beat);
      }
      if (!pendingOnTime) return;
      held += 1;
      // Set in the timer above, which TypeScript does not follow.
      const pending = captured as Promise<PoolCapture | null> | null;
      const seen = pending ? await pending : null;
      log.web.warn('file pool held', {
        probeMs: ms, heldSinceStart: held,
        ...(seen ? { poolThreads: seen.pool.threads, poolBusy: seen.pool.busy, poolLeaves: seen.pool.leaves, fifos: seen.fifos, opened: seen.opened, ...(seen.outside ? { outsideOpenMs: seen.outside.openMs, outsideRunMs: seen.outside.runMs } : {}), ...(seen.self ? { selfOpenMs: seen.self.openMs, selfRunMs: seen.self.runMs, ...(seen.self.manyMs !== undefined ? { selfManyMs: seen.self.manyMs } : {}) } : {}), ...(seen.machine ? { machine: seen.machine } : {}) } : { captured: false }),
      });
    } finally {
      probing = false;
    }
  };
  const timer = setInterval(() => { void probeOnce(); }, opts.everyMs ?? PROBE_EVERY_MS);
  timer.unref?.();
  return { stop: () => { clearInterval(timer); clearTimeout(bootRead); }, probeOnce };
}
