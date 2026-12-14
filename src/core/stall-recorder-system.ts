/**
 * Machine memory context for the stall flight recorder (stall-recorder.ts).
 *
 * Per-process getrusage misses compressor swap-ins on macOS, so a stall record
 * also carries the machine's paging counters over the minutes before it (vm_stat
 * is a single host_statistics call; the baseline is taken at most every 5 min,
 * and `overS` says how long the counts cover) and, at most every 10 minutes, how much of THIS process sits in the
 * compressor. Every read is an async child process or file read; nothing here
 * runs on the loop for longer than parsing a few lines.
 */

import { execFile } from '../lib/spawn-off-thread.js';
import fsp from 'node:fs/promises';

interface VmCounters {
  at: number; pageSize: number; pageins: number; pageouts: number; swapins: number; swapouts: number;
  decompressions: number; compressions: number; freePages: number; compressorPages: number;
}

const FOOTPRINT_MIN_GAP_MS = 10 * 60_000;
let vmBaseline: VmCounters | null = null;
let lastFootprintAt = 0;

const monoMs = (): number => Number(process.hrtime.bigint()) / 1e6;

/**
 * The output of a program of this machine (`vm_stat`, `top`, `ps`), started off the loop with its
 * own timeout; null when it fails, is late or cannot start. The recorder's one way to run a program
 * (stall-recorder-top.ts uses it too).
 */
export function execText(cmd: string, args: string[], timeoutMs: number, opts: { env?: NodeJS.ProcessEnv; maxBuffer?: number } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, maxBuffer: opts.maxBuffer ?? 1 << 20, ...(opts.env ? { env: opts.env } : {}) }, (err, stdout) => resolve(err ? null : String(stdout)));
    } catch { resolve(null); }
  });
}

async function readVmCounters(): Promise<VmCounters | null> {
  if (process.platform === 'darwin') {
    const text = await execText('vm_stat', [], 3_000);
    if (!text) return null;
    const num = (label: string): number => {
      const m = new RegExp(`^${label}:\\s+(\\d+)`, 'm').exec(text);
      return m ? Number(m[1]) : 0;
    };
    const ps = /page size of (\d+) bytes/.exec(text);
    return {
      at: monoMs(), pageSize: ps ? Number(ps[1]) : 16384,
      pageins: num('Pageins'), pageouts: num('Pageouts'), swapins: num('Swapins'), swapouts: num('Swapouts'),
      decompressions: num('Decompressions'), compressions: num('Compressions'),
      freePages: num('Pages free'), compressorPages: num('Pages occupied by compressor'),
    };
  }
  if (process.platform === 'linux') {
    let text: string;
    try { text = await fsp.readFile('/proc/vmstat', 'utf8'); } catch { return null; }
    const num = (k: string): number => { const m = new RegExp(`^${k} (\\d+)`, 'm').exec(text); return m ? Number(m[1]) : 0; };
    return {
      at: monoMs(), pageSize: 4096, pageins: num('pgpgin'), pageouts: num('pgpgout'), swapins: num('pswpin'), swapouts: num('pswpout'),
      decompressions: 0, compressions: 0, freePages: num('nr_free_pages'), compressorPages: 0,
    };
  }
  return null;
}

async function readProcessFootprint(): Promise<Record<string, number> | null> {
  if (process.platform === 'darwin') {
    // top is the cheap public way to read a process's compressed bytes; it
    // costs ~1 s of CPU in the child, hence the 10-minute gap.
    const text = await execText('top', ['-l', '1', '-pid', String(process.pid), '-stats', 'pid,mem,cmprs'], 8_000);
    if (!text) return null;
    const row = text.trim().split('\n').pop() ?? '';
    const m = /^\s*\d+\s+(\S+)\s+(\S+)/.exec(row);
    if (!m) return null;
    const toMb = (v: string): number => {
      const n = parseFloat(v);
      const unit = v.replace(/[\d.+-]/g, '').toUpperCase();
      return Math.round(unit.startsWith('G') ? n * 1024 : unit.startsWith('K') ? n / 1024 : unit.startsWith('B') ? n / 1048576 : n);
    };
    return { footprintMb: toMb(m[1]), compressedMb: toMb(m[2]) };
  }
  if (process.platform === 'linux') {
    try {
      const text = await fsp.readFile('/proc/self/status', 'utf8');
      const kb = (k: string): number => { const m = new RegExp(`^${k}:\\s+(\\d+) kB`, 'm').exec(text); return m ? Math.round(Number(m[1]) / 1024) : 0; };
      return { rssMb: kb('VmRSS'), swappedMb: kb('VmSwap') };
    } catch { return null; }
  }
  return null;
}

/**
 * A new paging baseline at most this often. Each one starts vm_stat, and on a
 * busy Mac that start alone held the loop 150 to 340 ms (2026-11-19 ledger:
 * 1.5 s in 11 h, the recorder's own cost); a stall's paging is then counted
 * over up to 5 min instead of 1 (the flight record says how long: overS).
 */
export const VM_BASELINE_MIN_GAP_MS = 5 * 60_000;
let vmBaselineAsked = 0;

/** Take a new paging baseline (asked at each profile rotation; taken every VM_BASELINE_MIN_GAP_MS). */
export function refreshVmBaseline(now = monoMs(), read: () => Promise<VmCounters | null> = readVmCounters): void {
  if (vmBaselineAsked !== 0 && now - vmBaselineAsked < VM_BASELINE_MIN_GAP_MS) return;
  vmBaselineAsked = now;
  // A read that failed (vm_stat timed out on a loaded Mac) is asked again at the next rotation.
  void read().then((v) => { if (v) vmBaseline = v; else vmBaselineAsked = 0; }).catch(() => { vmBaselineAsked = 0; });
}

/** Paging since the baseline, free + compressor size, and (rate-limited) this process's compressed bytes. */
export async function sampleMemContext(): Promise<Record<string, unknown> | null> {
  const base = vmBaseline;
  const wantFootprint = Date.now() - lastFootprintAt >= FOOTPRINT_MIN_GAP_MS;
  if (wantFootprint) lastFootprintAt = Date.now();
  const [vm, fp] = await Promise.all([readVmCounters(), wantFootprint ? readProcessFootprint() : Promise.resolve(null)]);
  const out: Record<string, unknown> = {};
  if (vm) {
    const mbOf = (pages: number): number => Math.round((pages * vm.pageSize) / 1048576);
    out.system = {
      freeMb: mbOf(vm.freePages),
      compressorMb: mbOf(vm.compressorPages),
      ...(base ? {
        overS: Math.round((vm.at - base.at) / 1000),
        swapins: vm.swapins - base.swapins,
        swapouts: vm.swapouts - base.swapouts,
        pageins: vm.pageins - base.pageins,
        decompressions: vm.decompressions - base.decompressions,
        compressions: vm.compressions - base.compressions,
      } : {}),
    };
  }
  if (fp) out.process = fp;
  return Object.keys(out).length > 0 ? out : null;
}

export function resetSystemContext(): void {
  vmBaseline = null;
  vmBaselineAsked = 0;
  lastFootprintAt = 0;
}
