/**
 * Lines of a log file that carry a needle, read with one reused buffer and only from where a time
 * window starts: what an evidence bundle or a bug report copies out of the server's and daemons'
 * logs.
 *
 * The dated server log runs to 170 MB by the end of a day, and every daemon leaves a log of its
 * own (hundreds of files, 200 MB together). Reading them line by line made a JS string of every
 * line: one incident bundle (three passes over two dated logs, then every daemon log) handed the
 * heap about 700 MB of garbage in two seconds, and with the server's live heap near a gigabyte the
 * process grew by 0.8 to 1.3 GB before a collection caught up (2026-12-06 09:04Z, measured again
 * in a process of the same live size). Here a line becomes a string only when its bytes hold a
 * needle, and the dated logs are entered at the window's start, found by a binary search on time.
 */

import fs from 'node:fs';

/** One read's size; a line longer than this is skipped (log lines are a few KB). */
const CHUNK_BYTES = 1024 * 1024;
/** How far apart the window search may leave its two ends before it settles, and one probe's read. */
const SEARCH_SETTLE_BYTES = 64 * 1024;
const PROBE_BYTES = 64 * 1024;
const NL = 0x0a;

/** Parse the `"time":"...Z"` field (UTC ISO) to epoch ms, or null if absent or unparseable. */
export function lineTimeMs(line: string): number | null {
  const m = line.match(/"time":"([^"]+)"/);
  if (!m) return null;
  const ms = Date.parse(m[1]);
  return Number.isNaN(ms) ? null : ms;
}

export interface LogGrep {
  /** A line is decoded only when its bytes hold one of these; omitted (or one empty), every line is. */
  needles?: string[];
  /** Lines stamped before this are dropped, and the read starts near it (a line with no time is kept). */
  sinceMs?: number;
  /** A further test on the decoded line. */
  keep?: (line: string) => boolean;
  /** Tests only: a smaller read. */
  chunkBytes?: number;
}

/** Bytes this module has read from disk since the process started (tests read the difference). */
let bytesRead = 0;
export function logWindowBytesRead(): number { return bytesRead; }

async function readAt(fh: fs.promises.FileHandle, buf: Buffer, pos: number): Promise<Buffer> {
  const { bytesRead: n } = await fh.read(buf, 0, buf.length, pos);
  bytesRead += n;
  return buf.subarray(0, n);
}

/**
 * The offset of a line at or a little before the first line stamped at `sinceMs` or later, in a
 * log whose lines are written in time order. 0 when the first line is already in the window.
 */
async function windowStart(fh: fs.promises.FileHandle, size: number, sinceMs: number): Promise<number> {
  const buf = Buffer.allocUnsafe(PROBE_BYTES);
  // The time of the first stamped whole line after `pos`, or null when none is in one read.
  const timeAfter = async (pos: number): Promise<number | null> => {
    const view = await readAt(fh, buf, pos);
    let start = view.indexOf(NL) + 1;
    if (start === 0) return null;
    for (;;) {
      const end = view.indexOf(NL, start);
      if (end < 0) return null;
      const t = lineTimeMs(view.toString('utf-8', start, end));
      if (t !== null) return t;
      start = end + 1;
    }
  };
  let lo = 0;
  let hi = size;
  while (hi - lo > SEARCH_SETTLE_BYTES) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const t = await timeAfter(mid);
    if (t !== null && t < sinceMs) lo = mid; else hi = mid;
  }
  return lo;
}

/**
 * The lines of `file` that pass `opts`, oldest first; a missing or unreadable file gives what was
 * read so far (best effort, as every evidence reader is).
 */
export async function grepLogLines(file: string, opts: LogGrep = {}): Promise<string[]> {
  const out: string[] = [];
  // An empty needle is in every line, as `includes('')` is.
  const kept = opts.needles?.map((n) => Buffer.from(n, 'utf-8'));
  const needles = kept && !kept.some((n) => n.length === 0) ? kept : undefined;
  let fh: fs.promises.FileHandle | undefined;
  try {
    fh = await fs.promises.open(file, 'r');
    const size = (await fh.stat()).size;
    // A small file (most daemon logs) gets a buffer its own size.
    const buf = Buffer.allocUnsafe(Math.max(1, Math.min(opts.chunkBytes ?? CHUNK_BYTES, size)));
    let pos = opts.sinceMs !== undefined ? await windowStart(fh, size, opts.sinceMs) : 0;
    // A start inside the file is mid-line: the first newline ends the part before it.
    let skipPartial = pos > 0;
    const take = (line: string): void => {
      if (line.length === 0) return;
      if (opts.sinceMs !== undefined) {
        const t = lineTimeMs(line);
        if (t !== null && t < opts.sinceMs) return;
      }
      if (opts.keep && !opts.keep(line)) return;
      out.push(line);
    };
    while (pos < size) {
      const view = await readAt(fh, buf, pos);
      if (view.length === 0) break;
      const atEnd = pos + view.length >= size;
      let start = 0;
      if (skipPartial) {
        const nl = view.indexOf(NL);
        if (nl < 0) { pos += view.length; continue; }
        start = nl + 1;
        skipPartial = false;
      }
      // The whole lines of this read: through its last newline, or to its end at the file's end.
      const end = atEnd ? view.length : view.lastIndexOf(NL) + 1;
      if (end <= start) {
        if (atEnd) break;
        if (start > 0) {
          // The skipped part ended here and the next line runs past this read: read again from it.
          pos += start;
          continue;
        }
        // One line longer than a read: skip to its end.
        skipPartial = true;
        pos += view.length;
        continue;
      }
      const lineEnd = (s: number): number => {
        const e = view.indexOf(NL, s);
        return e < 0 || e >= end ? end : e;
      };
      const lineAt = (s: number): string => view.toString('utf-8', s, lineEnd(s));
      if (!needles) {
        for (let s = start; s < end;) {
          const e = lineEnd(s);
          take(view.toString('utf-8', s, e));
          s = e + 1;
        }
      } else {
        // Each line a needle is in decodes once, however many needles or hits it holds.
        const starts = new Set<number>();
        for (const needle of needles) {
          let at = view.indexOf(needle, start);
          while (at >= 0 && at < end) {
            starts.add(Math.max(view.lastIndexOf(NL, at) + 1, start));
            const le = view.indexOf(NL, at);
            at = le < 0 || le >= end ? -1 : view.indexOf(needle, le + 1);
          }
        }
        for (const s of [...starts].sort((x, y) => x - y)) take(lineAt(s));
      }
      pos += end;
      if (atEnd) break;
    }
  } catch {
    return out;
  } finally {
    await fh?.close().catch(() => {});
  }
  return out;
}
