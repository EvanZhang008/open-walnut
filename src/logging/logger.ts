/**
 * File transport — writes JSON-lines to /tmp/open-walnut/open-walnut-YYYY-MM-DD.log, a link into the
 * kept log dir (~/.local/state/open-walnut/logs/server) where the file is, so a reboot keeps it.
 *
 * initFileLogger()  : ensures the log directory exists & prunes files > 3 days old
 *                     (on a replica, the companion or a host replica, again every day:
 *                     it runs for weeks and never sees the Mac's restarts; WP14).
 * writeLogEntry()   : buffers one JSON line; flushed to disk every 2 s (async).
 * flushLogBuffer()  : manual flush (called on graceful shutdown).
 */

import fs from 'node:fs';
import fsp, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import * as constants from '../constants.js';
import { LOG_DIR, LOG_PREFIX } from '../constants.js';
import type { LogLevel } from './levels.js';
import { redactSensitiveText } from './redact.js';
import { followerKind } from '../core/server-role.js';

// ── Types ──

export interface LogEntry {
  time: string;
  level: LogLevel;
  subsystem: string;
  message: string;
  [key: string]: unknown;
}

// ── Helpers ──

let dirEnsured = false;

/**
 * The log dir, owner-only: logs and pasted pictures are private, and /tmp is everyone's. The local
 * daemon used to do this as a side effect, when its dir was this one (lib/daemon-dir.ts); a dir this
 * user does not own is left as it is.
 */
function makeLogDir(): void {
  fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  try {
    const st = fs.statSync(LOG_DIR);
    if ((st.mode & 0o077) !== 0 && typeof process.getuid === 'function' && st.uid === process.getuid()) fs.chmodSync(LOG_DIR, 0o700);
  } catch { /* the mkdir's mode stands */ }
}

function ensureLogDir(): void {
  if (dirEnsured) return;
  try {
    makeLogDir();
    dirEnsured = true;
  } catch {
    // Best-effort — don't throw from the logger.
  }
}

export function todayFileName(d: Date = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${LOG_PREFIX}${yyyy}-${mm}-${dd}.log`;
}

/**
 * Where readers find today's log: LOG_DIR/<prefix><date>.log, as always. Since 2026-12-11 that is a
 * link into the kept log dir (src/lib/kept-log-dir.ts) where the file itself is written, so a
 * reboot that empties /tmp keeps it; every reader that names the old path follows the link.
 */
export function logFilePath(d?: Date): string {
  return path.join(LOG_DIR, todayFileName(d));
}

/** The kept folder of the server's logs, or null when they stay in LOG_DIR (an isolated server, a test). */
function keptServerDir(): string | null {
  let dir: string;
  try { dir = constants.SERVER_LOG_DIR; } catch { return null; } // a test's constants mock without it
  return dir && path.resolve(dir) !== path.resolve(LOG_DIR) ? dir : null;
}


/**
 * The path this flush appends to: always today's LOG_DIR path, so every writer and every reader
 * meet in one file. When nothing is there yet it is made a link to the kept file first (the kernel
 * follows it on every append); a real file there (an older release wrote it earlier today) stays
 * the day's file until its day ends, then the kept logs upkeep moves it.
 */
async function writePath(): Promise<string> {
  const name = todayFileName();
  const scratch = path.join(LOG_DIR, name);
  const kept = keptServerDir();
  if (!kept) return scratch;
  if (await fsp.lstat(scratch).catch(() => null)) return scratch;
  // A new day, or the link is gone (LOG_DIR emptied while this process ran).
  try {
    await fsp.mkdir(kept, { recursive: true, mode: 0o700 });
    await fsp.mkdir(LOG_DIR, { recursive: true, mode: 0o700 });
    await fsp.symlink(path.join(kept, name), scratch);
  } catch { /* another process made it, or the kept folder cannot be made: the append makes a real file */ }
  return scratch;
}

/** writePath for the exit handlers, which cannot wait. */
function writePathSync(): string {
  const name = todayFileName();
  const scratch = path.join(LOG_DIR, name);
  const kept = keptServerDir();
  if (!kept) return scratch;
  try {
    if (fs.lstatSync(scratch, { throwIfNoEntry: false })) return scratch;
    fs.mkdirSync(kept, { recursive: true, mode: 0o700 });
    fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
    fs.symlinkSync(path.join(kept, name), scratch);
  } catch { /* as in writePath */ }
  return scratch;
}

/**
 * The day's file, held open for appending between flushes. Why (2026-12-15): an append that opens
 * and closes the file writes the file's last 16 KB page to disk at the close on macOS (measured: a
 * 7 KB append every 2 s cost 21 KB a flush), so the server's flush every FLUSH_INTERVAL_MS wrote
 * about 0.9 GB a day for 0.15 GB of lines; held open, the kernel writes the page when it flushes it,
 * once for many appends. A flush checks that the path still names the held file (the same device
 * and inode, through the link): a new day, a link made again after a reboot, a file pruned or moved
 * by another writer each open the file the path names now.
 */
let held: { file: string; handle: FileHandle; dev: number; ino: number } | null = null;

async function heldHandle(file: string): Promise<FileHandle> {
  const now = await fsp.stat(file).catch(() => null);
  if (held && held.file === file && now && now.dev === held.dev && now.ino === held.ino) return held.handle;
  await closeHeldLog();
  const handle = await fsp.open(file, 'a');
  try {
    const st = await handle.stat();
    held = { file, handle, dev: st.dev, ino: st.ino };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
  return handle;
}

/** Close the held file (the exit handlers and tests; the next flush opens it again). */
export async function closeHeldLog(): Promise<void> {
  const was = held;
  held = null;
  await was?.handle.close().catch(() => {});
}

async function appendHeld(file: string, text: string): Promise<void> {
  const handle = await heldHandle(file);
  try {
    // Whole: a write may take part of a buffer (O_APPEND puts each part at the end).
    const bytes = Buffer.from(text, 'utf-8');
    for (let at = 0; at < bytes.length;) {
      const { bytesWritten } = await handle.write(bytes, at, bytes.length - at);
      if (!(bytesWritten > 0)) throw new Error('the log file took no bytes');
      at += bytesWritten;
    }
  } catch (err) {
    // A handle that broke under us is let go: the next flush opens the file again.
    if (held?.handle === handle) await closeHeldLog();
    throw err;
  }
}

/** A link whose kept file was removed (by hand, or its folder): make the folder again for the append. */
async function appendLogBatch(text: string): Promise<void> {
  const file = await writePath();
  try {
    await appendHeld(file, text);
  } catch (err) {
    const kept = keptServerDir();
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || !kept) throw err;
    await fsp.mkdir(kept, { recursive: true, mode: 0o700 });
    await appendHeld(file, text);
  }
}

/** Remove log files older than `maxAgeDays`, in LOG_DIR (links too: theirs when the file is gone) and the kept folder. */
function pruneOldLogs(maxAgeDays: number): void {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const kept = keptServerDir();
  for (const dir of kept ? [LOG_DIR, kept] : [LOG_DIR]) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue; // dir doesn't exist yet — nothing to prune
    }
    for (const name of entries) {
      if (!name.startsWith(LOG_PREFIX) || !name.endsWith('.log')) continue;
      const full = path.join(dir, name);
      try {
        // A link whose file is gone (pruned in the kept folder) has no time: it goes too.
        const stat = fs.statSync(full, { throwIfNoEntry: false });
        if (!stat || stat.mtimeMs < cutoff) fs.unlinkSync(full);
      } catch {
        // Ignore per-file errors (race condition, permissions, etc.)
      }
    }
  }
}

// ── Write buffer ──
// Instead of appendFileSync per entry (blocks the event loop), buffer entries
// in memory and flush to disk every FLUSH_INTERVAL_MS via a single async write.

const FLUSH_INTERVAL_MS = 2_000;
let buffer: string[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let flushing = false; // guard against overlapping async flushes

function startFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => { void flushLogBuffer(); }, FLUSH_INTERVAL_MS);
  // Don't keep the process alive just for log flushing
  if (flushTimer && typeof flushTimer === 'object' && 'unref' in flushTimer) {
    flushTimer.unref();
  }
}

/**
 * Flush buffered log entries to disk (async, non-blocking).
 * Safe to call concurrently — only one flush runs at a time.
 */
export async function flushLogBuffer(): Promise<void> {
  if (flushing || buffer.length === 0) return;
  flushing = true;

  // Swap buffer so new writes don't interfere
  const batch = buffer;
  buffer = [];

  try {
    ensureLogDir();
    await appendLogBatch(batch.join(''));
  } catch {
    // Best-effort — never throw from the logger.
    // Batch is intentionally dropped on failure to avoid infinite retry loops.
  } finally {
    flushing = false;
  }
}

/**
 * Write everything buffered so far and resolve once it is on disk, or after
 * `timeoutMs`. Unlike flushLogBuffer, which returns at once while a timer flush
 * is running, this waits that flush out and then writes what came after it.
 * For a caller about to be killed: a launchd job removing itself is SIGTERMed
 * before `launchctl remove` returns, and the entry it just logged must land.
 */
export async function flushLogBufferNow(timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (buffer.length > 0 || flushing) {
    if (Date.now() >= deadline) return;
    if (flushing) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      continue;
    }
    await flushLogBuffer();
  }
}

/**
 * Synchronous flush for process exit — last-resort to avoid losing buffered entries.
 * Only called from beforeExit / exit handlers where async is unreliable.
 */
function flushLogBufferSync(): void {
  if (buffer.length === 0) return;
  const batch = buffer;
  buffer = [];
  try {
    ensureLogDir();
    fs.appendFileSync(writePathSync(), batch.join(''), 'utf-8');
  } catch {
    // Best-effort
  }
}

// Flush remaining entries on graceful shutdown
process.on('beforeExit', flushLogBufferSync);
process.on('exit', flushLogBufferSync);

// ── Public API ──

/**
 * Create the log directory and prune files older than 3 days.
 * Safe to call multiple times (mkdir is idempotent with recursive).
 */
export function initFileLogger(): void {
  // Best-effort: a temp dir that takes no folder (read-only, full) costs the log file, never the
  // start (2026-12-30: a released server ended here). A flush tries again.
  dirEnsured = false;
  ensureLogDir();
  pruneOldLogs(LOG_KEEP_DAYS);
  // A replica (the companion, a host server or replica) runs for weeks: it prunes
  // daily too. The Mac keeps its prune at start only, as before.
  if (followerKind() !== null) startDailyLogPrune();
}

const LOG_KEEP_DAYS = 3;
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
let pruneTimer: ReturnType<typeof setInterval> | null = null;

/** Prune the log dir once a day while this process runs (a replica's; WP14). */
export function startDailyLogPrune(): void {
  if (pruneTimer) return;
  pruneTimer = setInterval(() => { pruneOldLogs(LOG_KEEP_DAYS); }, PRUNE_EVERY_MS);
  if (typeof pruneTimer === 'object' && 'unref' in pruneTimer) pruneTimer.unref();
}

/** Tests: whether the daily prune runs, and stop it. */
export function _dailyLogPruneForTesting(): { running: boolean; stop: () => void } {
  return { running: pruneTimer !== null, stop: () => { if (pruneTimer) clearInterval(pruneTimer); pruneTimer = null; } };
}

/**
 * Buffer a single JSON-line entry for writing to today's log file.
 * The entire serialized line is run through redactSensitiveText() before buffering.
 * Actual disk write happens asynchronously every 2 seconds.
 */
export function writeLogEntry(entry: LogEntry): void {
  const line = redactSensitiveText(JSON.stringify(entry)) + '\n';
  buffer.push(line);
  startFlushTimer();
}
