/**
 * Memory ledger: what the server process holds, by holder, against a budget.
 *
 * Why this exists (2026-11-20): the live server sat at 3 to 4 GB RSS minutes after a
 * restart while a heap snapshot of the same data showed about 340 MB of live objects.
 * Nothing said which cache held what, so every memory question started with a heap dump
 * of a copy. Each in-memory cache that can grow with the user's data registers here with
 * a budget; the health tick logs one `memory sample` line every SAMPLE_EVERY_MS (process,
 * JS engine, every holder) and a warn when a holder is over its budget, and
 * GET /api/system/memory answers the same report on demand.
 *
 * A holder's read() must be cheap (a counter the cache already keeps, or one pass over a
 * few thousand rows): it runs on the event loop at every sample.
 */

import { execFile } from '../../lib/spawn-off-thread.js';
import path from 'node:path';
import { log } from '../../logging/index.js';
import { LOG_DIR } from '../../constants.js';
import { bunGc, nudgeGcOnRise, _resetGcNudgeForTesting } from './gc-nudge.js';
import { heapWalkWaitsOn, takeGcNudgeCounts } from './gc-nudge-gate.js';
import { memoryReadingMb, physFootprintMb } from './footprint.js';
import { loadJsc } from './jsc.js';
import { timeRuntimeCall } from '../runtime-calls.js';
import { OBJECT_BYTES } from './memory-shape.js';
import { workersNow } from '../../lib/worker-census.js';

// The forced collection lives in gc-nudge.ts; the health tick and the tests reach it from here.
export {
  nudgeGcUnderPressure, nudgeGcOnRise, GC_NUDGE_EVERY_MS, GC_NUDGE_RISE_MB, GC_NUDGE_MIN_GAP_MS, GC_NUDGE_GARBAGE_MB,
} from './gc-nudge.js';
export { memoryReadingMb } from './footprint.js';
// The estimators every holder uses live in memory-shape.ts (self-contained: the daemon uses them too).
export { stringCharsOf, sampledStringChars, shapeOf, shapeBytes, jsonCellCount, OBJECT_BYTES } from './memory-shape.js';

export interface MemoryHolderReading {
  /** Entries held (rows, sessions, nodes). */
  entries: number;
  /** JS string characters held; counted as 2 bytes each (a string with any non-Latin-1 character is UTF-16). */
  chars?: number;
  /**
   * Heap cells held (objects, arrays, Map/Set entries, strings; memory-shape.ts shapeOf). Counted
   * OBJECT_BYTES each when `bytes` is absent, and shown on the sample line: a parsed record is mostly
   * cells, which a count of its characters misses (2026-12-16: 12.3M objects, holders flat).
   */
  objects?: number;
  /** Bytes held, when the holder knows them directly (buffers, or its own estimate); then chars and objects are not added. */
  bytes?: number;
}

export interface MemoryHolder {
  /** Stable name: `<module>.<cache>`. */
  name: string;
  /** Most this holder should ever hold, in bytes (estimated as above). Over it is a bug. */
  budgetBytes: number;
  read(): MemoryHolderReading;
}

export interface MemoryHolderRow {
  name: string;
  entries: number;
  /** Heap cells, when the holder counts them. */
  objects?: number;
  bytes: number;
  budgetBytes: number;
  overBudget: boolean;
}

const holders = new Map<string, MemoryHolder>();

/** Register (or replace, by name) a holder. Returns its unregister. */
export function registerMemoryHolder(holder: MemoryHolder): () => void {
  holders.set(holder.name, holder);
  return () => { if (holders.get(holder.name) === holder) holders.delete(holder.name); };
}

export function memoryHolderNames(): string[] {
  return [...holders.keys()].sort();
}

function bytesOf(r: MemoryHolderReading): number {
  return Math.round(r.bytes ?? (r.chars ?? 0) * 2 + (r.objects ?? 0) * OBJECT_BYTES);
}

/** Every holder's reading, biggest first. A holder whose read throws reads as empty. */
export function readMemoryHolders(): MemoryHolderRow[] {
  const rows: MemoryHolderRow[] = [];
  for (const h of holders.values()) {
    let r: MemoryHolderReading = { entries: 0 };
    try { r = h.read(); } catch { /* a holder mid-reset: count it as empty this time */ }
    const bytes = bytesOf(r);
    rows.push({
      name: h.name, entries: r.entries, ...(r.objects !== undefined ? { objects: Math.round(r.objects) } : {}),
      bytes, budgetBytes: h.budgetBytes, overBudget: bytes > h.budgetBytes,
    });
  }
  return rows.sort((a, b) => b.bytes - a.bytes);
}

const MB = 1048576;
const mb = (n: number | undefined): number | undefined => (n === undefined ? undefined : Math.round(n / MB));

export interface ProcessMemoryMb {
  rssMb: number; heapUsedMb: number; heapTotalMb: number; externalMb: number; arrayBuffersMb: number;
  /** The physical footprint (Activity Monitor's Memory), where it can be read (macOS). */
  footprintMb?: number;
}

/** This process's memory in whole MB: the one place every report and log line reads it. */
export function processMemoryMb(): ProcessMemoryMb {
  const m = process.memoryUsage();
  const footprintMb = physFootprintMb();
  return {
    rssMb: mb(m.rss)!, heapUsedMb: mb(m.heapUsed)!, heapTotalMb: mb(m.heapTotal)!,
    externalMb: mb(m.external)!, arrayBuffersMb: mb(m.arrayBuffers)!,
    ...(footprintMb !== null ? { footprintMb } : {}),
  };
}

export interface MemoryReport {
  uptimeSec: number;
  process: ProcessMemoryMb;
  /** The JS engine's allocator (Bun): what it holds now and its high-water mark. */
  engine?: { currentMb: number; peakMb: number; currentCommitMb: number; peakCommitMb: number };
  /** Only with `heap: true`: walks the whole heap (tens of ms per million objects). */
  heap?: { liveMb: number; capacityMb: number; extraMb: number; objects: number; topTypes: Array<[string, number]> };
  /** Set when `heap` was asked for but not walked (one walk a minute, one at a time). */
  heapSkipped?: string;
  holders: Array<MemoryHolderRow & { mb: number; budgetMb: number }>;
  holdersMb: number;
}

/** The report GET /api/system/memory answers. */
export async function memoryReport(opts: { heap?: boolean } = {}, now = Date.now()): Promise<MemoryReport> {
  const rows = readMemoryHolders();
  const report: MemoryReport = {
    uptimeSec: Math.round(process.uptime()),
    process: processMemoryMb(),
    holders: rows.map((r) => ({ ...r, mb: Math.round((r.bytes / MB) * 10) / 10, budgetMb: Math.round(r.budgetBytes / MB) })),
    holdersMb: Math.round(rows.reduce((n, r) => n + r.bytes, 0) / MB),
  };
  const j = await loadJsc();
  if (j) {
    const u = j.memoryUsage();
    report.engine = { currentMb: mb(u.current)!, peakMb: mb(u.peak)!, currentCommitMb: mb(u.currentCommit)!, peakCommitMb: mb(u.peakCommit)! };
    if (opts.heap && now - lastHeapWalkAt < HEAP_WALK_EVERY_MS) {
      report.heapSkipped = `the heap was walked ${Math.round((now - lastHeapWalkAt) / 1000)} s ago; one walk a minute`;
    } else if (opts.heap) {
      lastHeapWalkAt = now;
      const h = timeRuntimeCall('heapStats', () => j.heapStats());
      report.heap = {
        liveMb: mb(h.heapSize)!, capacityMb: mb(h.heapCapacity)!, extraMb: mb(h.extraMemorySize)!, objects: h.objectCount,
        topTypes: Object.entries(h.objectTypeCounts).sort((a, b) => b[1] - a[1]).slice(0, 20),
      };
    }
  }
  return report;
}

/** heapStats() walks every object on the event loop (about 50 ms per million): at most one a minute. */
const HEAP_WALK_EVERY_MS = 60_000;
let lastHeapWalkAt = -Infinity;

const sampleNotes = new Map<string, () => string | number>();
/** A short note a module adds to every `memory sample` line (what it moved lately). Returns its unregister. */
export function registerSampleNote(name: string, read: () => string | number): () => void {
  sampleNotes.set(name, read);
  return () => { if (sampleNotes.get(name) === read) sampleNotes.delete(name); };
}
// The forced collection's asks and skips since the last sample (gc-nudge-gate.ts).
registerSampleNote('gcNudge', takeGcNudgeCounts);

/**
 * Who copies a whole store: one call in `every` notes the functions that asked (the stack frames
 * above the copy), and the most frequent ride every `memory sample` line as `<name>By`, scaled back
 * to calls. 2026-11-24: the session store handed out 12.4M copied rows in 21 minutes (about 1,650
 * copies of the whole table) and nothing said which readers asked. Returns the note to call per copy.
 */
export function copyCallerCounter(name: string, every = 32, frames = 3): (() => void) & { calls: () => number } {
  const counts = new Map<string, number>();
  let seq = 0;
  registerSampleNote(`${name}By`, () => [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k}=${v * every}`).join(' '));
  // calls(): every note so far, for a reader that keeps a verdict until the next one (threads-sync.ts threadsWritten).
  return Object.assign(() => {
    if (++seq % every !== 0) return;
    // Frame 0 is "Error", 1 this note, 2 the copying function: the callers start at 3.
    const key = copyCallerKey(new Error().stack ?? '', frames);
    // Full (file:line keys of unnamed callers add up): the rarest caller makes room, so a new
    // frequent one is still counted and the map stays at 100 keys.
    if (!counts.has(key) && counts.size >= 100) {
      let rarest: string | undefined;
      let least = Infinity;
      for (const [k, v] of counts) if (v < least) { least = v; rarest = k; }
      if (rarest !== undefined) counts.delete(rarest);
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }, { calls: () => seq });
}

/**
 * The callers' names in a copy's stack (frames 3 on), joined by '<'. An unnamed function carries its
 * file and line: 2026-12-15 the top task store copier read `<anonymous>=1280`, a write section's
 * arrow (task-manager.ts withWriteLock bodies), and nothing said which of the fifty.
 */
export function copyCallerKey(stack: string, frames: number): string {
  const where = (loc: string): string | undefined => {
    const at = /([^/\\]+?):(\d+)(?::\d+)?$/.exec(loc);
    return at ? `<anonymous>@${at[1]}:${at[2]}` : undefined;
  };
  return stack.split('\n').slice(3, 3 + frames).map((l) => {
    const m = /^\s*at (?:async )?([\w$.<>]+) \((.*)\)\s*$/.exec(l);
    // Bun names an unnamed function `<anonymous> (file:line:col)`; V8 prints only `at file:line:col`.
    if (!m) return where(/^\s*at (?:async )?(\S+)\s*$/.exec(l)?.[1] ?? '') ?? '?';
    return m[1] === '<anonymous>' ? where(m[2]) ?? m[1] : m[1];
  }).join('<');
}

/**
 * The counts every sample line carries, so a live heap that climbs and drops can be read against
 * them: `cliSessions` the CLI processes this host's in-process session daemon runs (in-process-daemon.ts),
 * `ccSessions` the ClaudeCodeSession objects still alive in this heap (claude-code-session-census.ts).
 */
export const SESSION_COUNTS = ['cliSessions', 'ccSessions'] as const;

/** One holder on the sample line: `name=<MB>MB/<entries>`, then `/<cells>obj` when it counts them. */
export function topEntry(r: MemoryHolderRow): string {
  const cells = r.objects === undefined ? '' : `/${compactCount(r.objects)}obj`;
  return `${r.name}=${Math.round(r.bytes / MB)}MB/${r.entries}${cells}`;
}

function compactCount(n: number): string {
  if (n >= 1e6) return `${Math.round(n / 1e5) / 10}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/** How often the health tick logs a sample. */
export const SAMPLE_EVERY_MS = 10 * 60_000;
/** A holder over budget re-warns at most this often. */
const OVER_BUDGET_REWARN_MS = 60 * 60_000;
let lastSampleAt = 0;
const overWarnedAt = new Map<string, number>();

/**
 * Health-monitor tick hook (every 30 s): one `memory sample` line per SAMPLE_EVERY_MS,
 * and a warn for each holder over its budget (once an hour while it stays over).
 */
export function sampleMemory(now = Date.now()): void {
  if (now - lastSampleAt < SAMPLE_EVERY_MS) return;
  lastSampleAt = now;
  const rows = readMemoryHolders();
  log.obs.info('memory sample', {
    ...processMemoryMb(),
    uptimeSec: Math.round(process.uptime()),
    holdersMb: Math.round(rows.reduce((n, r) => n + r.bytes, 0) / MB),
    // The cells the holders count, beside a heap census's object count.
    holdersObjects: rows.reduce((n, r) => n + (r.objects ?? 0), 0),
    top: rows.slice(0, 12).map(topEntry).join(' '),
    // The live heap read beside what runs on it: unknown until the module that knows registers it.
    ...Object.fromEntries(SESSION_COUNTS.map((k) => [k, 'unknown'])),
    ...Object.fromEntries([...sampleNotes].map(([name, read]) => {
      try { return [name, read()]; } catch { return [name, 'unreadable']; }
    })),
  });
  for (const r of rows) {
    if (!r.overBudget) { overWarnedAt.delete(r.name); continue; }
    const last = overWarnedAt.get(r.name) ?? 0;
    if (now - last < OVER_BUDGET_REWARN_MS) continue;
    overWarnedAt.set(r.name, now);
    log.obs.warn('memory holder over budget', { holder: r.name, mb: Math.round(r.bytes / MB), budgetMb: Math.round(r.budgetBytes / MB), entries: r.entries });
  }
}

// ── What was running when memory jumped ────────────────────────────────────
//
// The live server jumps from about 2 GB to 4 to 9 GB for a minute or so a few times an
// hour (2026-11-21: 9,007 MB at 09:38, back to 2.6 GB after a collection), with no stall,
// no big HTTP answer and nothing in the logs that lines up. The jump is garbage something
// built in a burst; what built it is whatever was in flight. Modules that run work which
// can allocate a lot register a context reader (requests in flight, daemon file reads in
// flight), and the health tick logs one `memory burst` line with all of them and the
// process and engine numbers when the footprint rose by BURST_RISE_MB over the lowest
// reading of the last BURST_WINDOW_MS. At most one line per BURST_EVERY_MS, except a new
// peak BURST_RISE_MB past the last line's reading, which is logged too: 2026-11-23 the line
// at 00:12 (3.1 GB) held off the climb to 12.8 GB at 00:27, and the peak named nothing.
// A peak past BURST_HEAP_WALK_MB also says what the heap holds by type (one walk, at most
// one an hour: a second or two of the loop at that size), so the line tells live objects
// from memory the allocator keeps.
// At BURST_ALWAYS_MB and over the 15 minutes do not hold: a climb logs when the last line was under it,
// and one that fell back and rose BURST_RISE_MB again logs too, under the last peak or not, but at most
// once per BURST_ALWAYS_EVERY_MS (a heap that swings there every few seconds would push every kept
// profile out). 2026-12-23 a climb to 5,098 MB fell back by itself within seconds; one like it soon after
// a higher peak would have left no line, and so no profile.
// 448 MB since 2026-11-27: the steady footprint is 650 to 850 MB now, and the step it still takes
// after a start (to 1.3 to 2 GB, 30 s samples: +528 MB in one tick) stayed under a 1 GB rise.
export const BURST_RISE_MB = 448;
export const BURST_WINDOW_MS = 3 * 60_000;
export const BURST_EVERY_MS = 15 * 60_000;
/** A climb to this footprint always gets its line and its CPU profile (stall-recorder.ts keepProfileForBurst). */
export const BURST_ALWAYS_MB = 4096;
export const BURST_ALWAYS_EVERY_MS = 60_000;
// 3 GB since 2026-12-06: the Mac's peaks run 3 to 5 GB now (never 6 GB in a week). The nudges then
// freed next to nothing (190 `memory gc nudge` lines on 12-05, most under 50 MB) because they collected
// the young generation only: a heap snapshot at a 2.6 GB heap found 1.07 GB reachable.
export const BURST_HEAP_WALK_MB = 3072;
export const BURST_HEAP_WALK_EVERY_MS = 60 * 60_000;
/**
 * A walk a burst put off for the person is taken at a later check of this hook when nobody waits on
 * the loop, for at most this long (then dropped; the next burst asks again). 2026-12-16 05:58Z to
 * 08:07Z on the Mac every burst fell while the app's polls had a request in flight, all eight walks
 * were skipped, and the live heap grew 1.9 to 4.8 GB with no line saying what it held; walking anyway
 * once the wait ran out then held the loop twice for the person, 691 ms in all (12-16 23:19Z to 12-17
 * 01:51Z). The checks come every few seconds, and the polls leave quiet gaps between them.
 */
export const BURST_HEAP_WALK_MAX_DEFER_MS = 30 * 60_000;

const burstContexts = new Map<string, () => unknown>();
/** Register what a module has in flight, read only when a burst is logged. Returns its unregister. */
export function registerBurstContext(name: string, read: () => unknown): () => void {
  burstContexts.set(name, read);
  return () => { if (burstContexts.get(name) === read) burstContexts.delete(name); };
}

const burstHooks = new Set<(b: { rssMb: number; riseMb: number }) => void>();
/** Called on each logged burst (the stall recorder keeps its CPU profile window). Returns its stop. */
export function onMemoryBurst(fn: (b: { rssMb: number; riseMb: number }) => void): () => void {
  burstHooks.add(fn);
  return () => { burstHooks.delete(fn); };
}

const recentRss: Array<{ at: number; rssMb: number }> = [];
let lastBurstAt = -Infinity;
let lastBurstRssMb = Infinity;
/** The lowest reading since the last burst line, that line's own included. */
let lowSinceBurstMb = Infinity;
/** The highest reading since the last line, and the furthest a later one fell under it: a fall ends the climb. */
let peakSinceBurstMb = -Infinity;
let fellSinceBurstMb = 0;
let lastBurstHeapWalkAt = -Infinity;
let lastBurstHeapWalkRssMb = Infinity;
/** A walk put off for the person, taken in a quiet moment (see BURST_HEAP_WALK_MAX_DEFER_MS). */
let pendingHeapWalk: { since: number; rssMb: number } | null = null;

/** One walk of the heap by type (it holds the loop for every object on it). Its callers ask
 * heapWalkWaitsOn first: a walk never runs while a person waits on the loop or uses Walnut. */
function walkHeap(j: NonNullable<Awaited<ReturnType<typeof loadJsc>>>, now: number, rssMb: number): { liveMb?: number; extraMb?: number; objects: number; topTypes: Array<[string, number]> } {
  lastBurstHeapWalkAt = now;
  lastBurstHeapWalkRssMb = rssMb;
  lastHeapWalkAt = now;
  // Timed for the blocking-call ledger: a stall it made is named (runtime-calls.ts).
  const h = timeRuntimeCall('heapStats', () => j.heapStats());
  return {
    liveMb: mb(h.heapSize), extraMb: mb(h.extraMemorySize), objects: h.objectCount,
    topTypes: Object.entries(h.objectTypeCounts).sort((a, b) => b[1] - a[1]).slice(0, 12),
  };
}

/** The walk a burst put off for the person, at a check nobody waits on the loop; dropped after BURST_HEAP_WALK_MAX_DEFER_MS. */
async function takePendingHeapWalk(now: number, rssMb: number): Promise<void> {
  const p = pendingHeapWalk;
  if (!p) return;
  if (now - p.since >= BURST_HEAP_WALK_MAX_DEFER_MS) { pendingHeapWalk = null; return; }
  if (heapWalkWaitsOn(now)) return;
  const j = await loadJsc();
  if (!j) { pendingHeapWalk = null; return; }
  pendingHeapWalk = null;
  const heap = walkHeap(j, now, rssMb);
  log.obs.info('memory burst heap', { burstAt: new Date(p.since).toISOString(), burstRssMb: p.rssMb, readingMb: rssMb, waitedMs: now - p.since, heap });
}

/** Health-tick hook (every 30 s): log what was in flight when the footprint jumped. */
export async function watchMemoryBurst(now = Date.now(), rssMb = memoryReadingMb()): Promise<boolean> {
  const burst = await checkMemoryBurst(now, rssMb);
  // After the check: a burst that walks itself takes the put-off walk on its own line.
  if (pendingHeapWalk) await takePendingHeapWalk(now, rssMb);
  return burst;
}

async function checkMemoryBurst(now: number, rssMb: number): Promise<boolean> {
  while (recentRss.length > 0 && now - recentRss[0]!.at > BURST_WINDOW_MS) recentRss.shift();
  const low = recentRss.reduce((m, r) => Math.min(m, r.rssMb), rssMb);
  recentRss.push({ at: now, rssMb });
  lowSinceBurstMb = Math.min(lowSinceBurstMb, rssMb);
  peakSinceBurstMb = Math.max(peakSinceBurstMb, rssMb);
  fellSinceBurstMb = Math.max(fellSinceBurstMb, peakSinceBurstMb - rssMb);
  if (rssMb - low < BURST_RISE_MB) return false;
  const soon = now - lastBurstAt < BURST_EVERY_MS;
  const newPeak = soon && rssMb - lastBurstRssMb >= BURST_RISE_MB;
  const highAgain = rssMb >= BURST_ALWAYS_MB && (lastBurstRssMb < BURST_ALWAYS_MB
    || (rssMb - lowSinceBurstMb >= BURST_RISE_MB && now - lastBurstAt >= BURST_ALWAYS_EVERY_MS));
  if (soon && !newPeak && !highAgain) return false;
  // One climb is one warning. The points above it, soon after and with no fall between (from the peak,
  // which is mostly between two lines), say more about the same climb, so they are info: the health
  // alarm on this line counts how often memory climbs, not how many lines one climb takes
  // (2026-12-24: one climb took up to five, 37 lines in an hour).
  const sameClimb = now - lastBurstAt < BURST_WINDOW_MS && fellSinceBurstMb < BURST_RISE_MB;
  lastBurstAt = now;
  lastBurstRssMb = rssMb;
  lowSinceBurstMb = peakSinceBurstMb = rssMb;
  fellSinceBurstMb = 0;
  const context: Record<string, unknown> = {};
  for (const [name, read] of burstContexts) {
    try { context[name] = read(); } catch (err) { context[name] = `unreadable: ${err instanceof Error ? err.message : String(err)}`; }
  }
  // The engine's own allocator counters are free; process numbers say strings (external) or
  // buffers. A heap walk stops the loop, so only a big peak takes one, at most once an hour.
  const j = await loadJsc();
  const u = j?.memoryUsage();
  let heap: { liveMb?: number; extraMb?: number; objects: number; topTypes: Array<[string, number]> } | undefined;
  // Inside the hour a peak twice the last walk's walks again: 2026-11-23 the walk at 6.7 GB
  // (22:14) held off the one at 15.7 GB (22:43), whose heap was the one that said something.
  const walkDue = !!j && rssMb >= BURST_HEAP_WALK_MB
    && (now - lastBurstHeapWalkAt >= BURST_HEAP_WALK_EVERY_MS || rssMb >= lastBurstHeapWalkRssMb * 2);
  // A walk holds the loop (2026-12-15 14:23:42Z on the Mac: 279 ms at 3.4 GB, while the person
  // used Walnut): never while a person waits on it; the next burst walks instead.
  // A skipped walk is taken later, at the first check nobody waits on the loop (takePendingHeapWalk).
  const heapSkipped = walkDue ? heapWalkWaitsOn(now) : null;
  if (heapSkipped && !pendingHeapWalk) pendingHeapWalk = { since: now, rssMb };
  if (j && walkDue && !heapSkipped) {
    pendingHeapWalk = null;
    heap = walkHeap(j, now, rssMb);
  }
  // The one warn line of a burst. Its profile, heap walk and footprint are details of the same
  // event and log at info: the health monitor counts each kind of warn line on its own, so a
  // detail at warn raises a second alarm and a second fix task for one burst (2026-12-24).
  log.obs[sameClimb ? 'info' : 'warn']('memory burst', {
    // lowMb, riseMb and readingMb are the footprint where it can be read (memoryReadingMb).
    ...processMemoryMb(), readingMb: rssMb, lowMb: low, riseMb: rssMb - low, uptimeSec: Math.round(process.uptime()),
    ...(newPeak ? { newPeak: true } : {}), ...(sameClimb ? { sameClimb: true } : {}),
    holdersMb: Math.round(readMemoryHolders().reduce((n, r) => n + r.bytes, 0) / MB),
    ...(u ? { engineMb: mb(u.current), engineCommitMb: mb(u.currentCommit) } : {}), ...(heap ? { heap } : {}), ...(heapSkipped ? { heapSkipped } : {}), context,
  });
  for (const fn of burstHooks) { try { fn({ rssMb, riseMb: rssMb - low }); } catch { /* a hook never stops the line */ } }
  if (rssMb >= BURST_FOOTPRINT_MB && now - lastBurstFootprintAt >= BURST_FOOTPRINT_EVERY_MS && footprintRunner) {
    lastBurstFootprintAt = now;
    void footprintRunner(process.pid)
      .then((text) => { log.obs.info('memory burst footprint', { rssMb, categories: footprintCategories(text) }); })
      .catch((err) => { log.obs.warn('memory burst footprint unreadable', { error: err instanceof Error ? err.message : String(err) }); });
  }
  return true;
}

// ── Which allocator holds a peak ────────────────────────────────────────────
//
// 2026-12-06, the heap walk at a 3.76 GB peak: 0.93 GB of live objects and 0.64 GB the engine knew
// of outside them; the rest was memory no JS counter sees. At 20:45 on 12-05 the footprint climbed
// 3.3 to 4.7 GB in 10 s while the JS heap and its external count stayed flat, and the CPU profile of
// such a minute holds a few seconds of JS at most: native allocations, not objects. macOS's own
// `footprint -p` names the region kinds that hold the memory (the engine's heap, the allocator Bun
// uses for its native buffers, malloc zones, mapped files), read once an hour at a peak past
// BURST_FOOTPRINT_MB in a child process: the loop never waits on it.
export const BURST_FOOTPRINT_MB = 3072;
export const BURST_FOOTPRINT_EVERY_MS = 60 * 60_000;
let lastBurstFootprintAt = -Infinity;
type FootprintRunner = (pid: number) => Promise<string>;
const runFootprint: FootprintRunner = (pid) => new Promise((resolve, reject) => {
  execFile('/usr/bin/footprint', ['-p', String(pid)], { timeout: 30_000, maxBuffer: 4 * MB }, (err, stdout) => {
    if (err) reject(err); else resolve(String(stdout));
  });
});
let footprintRunner: FootprintRunner | null = process.platform === 'darwin' ? runFootprint : null;
/** Tests only: run this instead of /usr/bin/footprint (null: none). */
export function _setFootprintRunnerForTesting(fn: FootprintRunner | null): void { footprintRunner = fn; }

const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: MB, GB: 1024 * MB };
/**
 * The categories of a `footprint -p` table, largest dirty first: [name, dirtyMb, reclaimableMb].
 * A row reads `2944 KB        0 B       591 MB         11    app-specific tag 1`: dirty, clean,
 * reclaimable, regions, category.
 */
export function footprintCategories(text: string, limit = 10): Array<[string, number, number]> {
  const rows: Array<[string, number, number]> = [];
  const size = (n: string, u: string) => Math.round((Number(n) * (UNIT[u] ?? 0)) / MB);
  for (const line of text.split('\n')) {
    const m = /^\s*([\d.]+) (B|KB|MB|GB)\s+[\d.]+ (?:B|KB|MB|GB)\s+([\d.]+) (B|KB|MB|GB)\s+\d+\s+(\S.*?)\s*$/.exec(line);
    if (m) rows.push([m[5]!, size(m[1]!, m[2]!), size(m[3]!, m[4]!)]);
  }
  return rows.sort((a, b) => b[1] - a[1]).slice(0, limit);
}

// The health tick runs every 30 s (longer when idle), so it saw the jump after its peak:
// 2026-11-23 17:09 the Mac's footprint went 0.9 to 5.8 GB and back to 3.8 GB in 30 s, and the
// tick's line read 3.2 GB with nothing left in flight. A probe reads RSS every
// BURST_PROBE_EVERY_MS (one cheap call) and runs the same check, so a rise is caught within
// seconds of crossing BURST_RISE_MB, with what was in flight then. WALNUT_MEMORY_PROBE=0 turns it off.
export const BURST_PROBE_EVERY_MS = 2_000;

/** Start the fast burst probe; returns its stop. */
export function startMemoryBurstProbe(everyMs = BURST_PROBE_EVERY_MS, readRssMb: () => number = memoryReadingMb): () => void {
  if (process.env.WALNUT_MEMORY_PROBE === '0') return () => {};
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    const now = Date.now();
    const rssMb = readRssMb();
    nudgeGcOnRise(now, bunGc(), rssMb);
    void watchMemoryBurst(now, rssMb).catch(() => false).finally(() => { busy = false; });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ── A heap snapshot on request ───────────────────────────────────────────
//
// The ledger names what each registered cache holds; a heap snapshot names everything
// else. On 2026-11-21 the live server held about 1.5 GB of live objects right after a
// collection (1.2 GB of it strings) while its registered caches came to about 200 MB,
// and a copy of the same data held about 340 MB: what the rest is can only be read from
// a snapshot of the live process. Writing one stops the event loop for a few seconds
// (about 1.3 s per million objects measured on a copy) and needs memory of the size of
// the file, so it runs only when asked from this machine, at most every SNAPSHOT_EVERY_MS.
// The file holds everything the process holds, tokens included, and can be hundreds of MB:
// it goes to the runtime dir beside the stall recorder's CPU profiles, outside the data
// folder that backups and git sync copy, readable by this account only
// (tests/core/observability/process-dumps-stay-out-of-data.test.ts).
export const SNAPSHOT_EVERY_MS = 30 * 60_000;
export const HEAP_SNAPSHOT_DIR = path.join(LOG_DIR, 'heap-snapshots');
let lastSnapshotAt = -Infinity;

type SnapshotFn = () => string;
function bunSnapshot(): SnapshotFn | null {
  const b = (globalThis as { Bun?: { generateHeapSnapshot?: (format: 'v8') => unknown } }).Bun;
  return typeof b?.generateHeapSnapshot === 'function' ? () => b.generateHeapSnapshot!('v8') as string : null;
}

export type HeapSnapshotResult =
  | { ok: true; path: string; bytes: number; ms: number }
  | { ok: false; reason: string };

/** Write a V8-format heap snapshot of this process into `dir`. One per SNAPSHOT_EVERY_MS. */
export async function writeHeapSnapshot(dir: string = HEAP_SNAPSHOT_DIR, now = Date.now(), snap: SnapshotFn | null = bunSnapshot()): Promise<HeapSnapshotResult> {
  if (!snap) return { ok: false, reason: 'this runtime cannot write a heap snapshot' };
  if (now - lastSnapshotAt < SNAPSHOT_EVERY_MS) {
    return { ok: false, reason: `a snapshot was written ${Math.round((now - lastSnapshotAt) / 60_000)} min ago; one every ${SNAPSHOT_EVERY_MS / 60_000} min` };
  }
  lastSnapshotAt = now;
  const { default: fsp } = await import('node:fs/promises');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const before = processMemoryMb();
  const t0 = Date.now();
  // It holds the loop for seconds: timed for the blocking-call ledger (runtime-calls.ts).
  const text = timeRuntimeCall('heapSnapshot', snap);
  const ms = Date.now() - t0;
  const file = path.join(dir, `heap-${new Date(now).toISOString().replace(/[:.]/g, '-')}-${process.pid}.heapsnapshot`);
  await fsp.writeFile(file, text, { mode: 0o600 });
  log.obs.warn('heap snapshot written', { path: file, bytes: text.length, ms, rssMb: before.rssMb, heapUsedMb: before.heapUsedMb });
  return { ok: true, path: file, bytes: text.length, ms };
}

/** Reset sampler state (tests only). */
export function _resetMemoryLedgerForTesting(): void {
  lastSampleAt = 0;
  lastHeapWalkAt = -Infinity;
  overWarnedAt.clear();
  lastSnapshotAt = -Infinity;
  lastBurstAt = -Infinity;
  lastBurstRssMb = Infinity;
  lowSinceBurstMb = Infinity;
  peakSinceBurstMb = -Infinity;
  fellSinceBurstMb = 0;
  lastBurstHeapWalkAt = -Infinity;
  lastBurstHeapWalkRssMb = Infinity;
  pendingHeapWalk = null;
  lastBurstFootprintAt = -Infinity;
  _resetGcNudgeForTesting();
  recentRss.length = 0;
}

// Worker threads run JS engines of their own, outside every reading above (lib/worker-census.ts).
registerBurstContext('workers', () => workersNow());
