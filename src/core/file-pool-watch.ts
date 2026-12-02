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
 */

import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { log } from '../logging/index.js';

export const PROBE_EVERY_MS = 5_000;
/** A stat this slow is a held pool: an idle pool answers in well under a millisecond. */
export const HELD_MS = 1_000;
export const CAPTURE_GAP_MS = 10 * 60_000;
export const CAPTURE_MAX = 12;
const CAPTURE_TIMEOUT_MS = 20_000;

export interface PoolLeaf { frame: string; threads: number }
export interface PoolView { threads: number; busy: number; leaves: PoolLeaf[] }

/** Where a pool thread waits for work: not a holder. */
const IDLE_LEAF = /__ulock_wait|__psynch_cvwait|__workq_kernreturn|futex_wait|futex_wait_queue|do_futex/;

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
    const frame = `${(wchan || '?').trim()} syscall ${(sys || '?').trim().split(' ')[0]}`;
    if (IDLE_LEAF.test(frame)) continue;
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

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: CAPTURE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout ?? '')));
  });
}

/** `opened`: files open now that were not 30 s after boot (a read held in a file keeps it open). */
export interface PoolCapture { pool: PoolView; fifos: string[]; opened: string[] }

const LIST_MAX = 20;

/** The files the process holds open, by name (macOS `lsof`, Linux /proc); null on any other OS. */
async function openFiles(platform: NodeJS.Platform, pid: number): Promise<{ fifos: string[]; files: string[] } | null> {
  if (platform === 'darwin') return filesFromLsof(await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-F', 'tn']));
  if (platform !== 'linux') return null;
  const script = `for f in /proc/${pid}/fd/*; do l=$(readlink $f 2>/dev/null) || continue; case "$l" in pipe:*|socket:*|anon_inode:*) continue;; esac; if [ -p "$f" ]; then echo tFIFO; else echo tREG; fi; echo "n$l"; done`;
  return filesFromLsof(await run('/bin/sh', ['-c', script]));
}

async function capture(platform: NodeJS.Platform, pid: number, atBoot: ReadonlySet<string>): Promise<PoolCapture | null> {
  let pool: PoolView;
  if (platform === 'darwin') pool = parsePoolSample(await run('/usr/bin/sample', [String(pid), '1', '-mayDie', '-file', '/dev/stdout']));
  else if (platform === 'linux') {
    const script = `for t in /proc/${pid}/task/*; do printf '%s\\t%s\\t%s\\n' "$(cat $t/comm 2>/dev/null)" "$(cat $t/wchan 2>/dev/null)" "$(cat $t/syscall 2>/dev/null)"; done`;
    pool = parsePoolProc(await run('/bin/sh', ['-c', script]));
  } else return null;
  const open = await openFiles(platform, pid);
  return { pool, fifos: (open?.fifos ?? []).slice(0, LIST_MAX), opened: (open?.files ?? []).filter((f) => !atBoot.has(f)).slice(0, LIST_MAX) };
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
  if (!opts.captureFn) setTimeout(() => { void openFiles(platform, process.pid).then((f) => { atBoot = new Set(f?.files ?? []); }); }, 30_000).unref?.();
  const captureFn = opts.captureFn ?? (() => capture(platform, process.pid, atBoot));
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
      // At heldMs: a stat still unanswered while this timer itself fired on time is a held pool
      // (a held loop makes the timer late too, and is the stall monitor's). The capture starts
      // then, while the holders still hold: after the stat answers they are gone.
      let pendingOnTime = false;
      let loopLateMs = 0;
      let mark: ReturnType<typeof setTimeout> | undefined;
      const atHeld = new Promise<void>((resolve) => {
        mark = setTimeout(() => {
          loopLateMs = performance.now() - start - heldMs;
          pendingOnTime = !answered && loopLateMs < heldMs / 2;
          if (pendingOnTime && captures < max && Date.now() - lastCapture >= gapMs) {
            captures += 1;
            lastCapture = Date.now();
            captured = captureFn().catch(() => null);
          }
          resolve();
        }, heldMs);
      });
      await statFn(opts.probePath).catch(() => undefined);
      answered = true;
      const ms = Math.round(performance.now() - start);
      if (ms < heldMs) { clearTimeout(mark); return; }
      await atHeld;
      if (!pendingOnTime) return;
      held += 1;
      // Set in the timer above, which TypeScript does not follow.
      const pending = captured as Promise<PoolCapture | null> | null;
      const seen = pending ? await pending : null;
      log.web.warn('file pool held', {
        probeMs: ms, heldSinceStart: held,
        ...(seen ? { poolThreads: seen.pool.threads, poolBusy: seen.pool.busy, poolLeaves: seen.pool.leaves, fifos: seen.fifos, opened: seen.opened } : { captured: false }),
      });
    } finally {
      probing = false;
    }
  };
  const timer = setInterval(() => { void probeOnce(); }, opts.everyMs ?? PROBE_EVERY_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer), probeOnce };
}
