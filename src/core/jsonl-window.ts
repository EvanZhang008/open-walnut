/**
 * The lines one window [start, stop) of a JSONL file owns, read in bounded
 * chunks: what older-history pages of a file too large for the full read are
 * parsed from (session-history.ts readSessionHistoryRange).
 *
 * Windows laid end to end must read every line once, so ownership is by where
 * a line STARTS: the partial line at `start` belongs to the window before, and
 * the line crossing `stop` is read to its newline. One exception keeps a call
 * whole: tool-result lines right after a boundary belong to the window before,
 * which holds their call. Split there, a call is read without its result and
 * shows as still running in history (and the result alone parses to nothing).
 * Both sides apply the same rule, so the tiling stays exact.
 */

export interface JsonlRangeReader {
  readRangeBytes(path: string, start: number, length: number): Promise<{ buf: Buffer; fileSize: number; eof: boolean } | null>
}

const CHUNK = 1024 * 1024;
/** The shortest read: most lines fit, so a head read rarely takes a second one. */
const MIN_CHUNK = 64 * 1024;
/** Result lines a window may take past its end (and its successor skips). */
const MAX_RESULT_LINES = 64;

/** A user line that carries only tool results: the tail of the call before it. */
export function isToolResultLine(line: string): boolean {
  if (!line.includes('"tool_result"')) return false;
  try {
    const o = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
    const content = o.message?.content;
    return o.type === 'user' && Array.isArray(content) && content.length > 0
      && content.every((b) => (b as { type?: string } | null)?.type === 'tool_result');
  } catch {
    return false;
  }
}

/** A user line's bytes that carry only tool results: the tail of the call before it (isToolResultLine). */
function isToolResultBytes(bytes: Buffer): boolean {
  // Most lines name no tool result: they are told without decoding them.
  return bytes.includes('"tool_result"') && isToolResultLine(bytes.toString('utf-8'));
}

/** One line as the cursor found it: its bytes (in one or more chunks), where it starts, whether its newline was there. */
interface CursorLine { parts: Buffer[]; length: number; start: number; whole: boolean }

/** A line's bytes in one buffer: a view of its chunk, or one copy (kept) for a line across chunks. */
function lineBytes(line: CursorLine): Buffer {
  if (line.parts.length !== 1) line.parts = [Buffer.concat(line.parts, line.length)];
  return line.parts[0]!;
}

/**
 * Reads a file line by line from a byte offset, one chunk at a time.
 *
 * A line is handed out as views of the chunks it lies in, never decoded here: the window decides
 * which lines it decodes (the line it skips at its start and the one that ends it only for a
 * tool-result check). A chunk is never copied to join it to the one before: only a line that lies
 * across chunks is copied, once, when its bytes are asked for. 2026-12-12: the joined buffer, a
 * string per line and the window's text joined from them made every 4 MB window cost about 21 MB
 * before its parse, and a deep read of 27 windows grew the server by 650 MB in half a second.
 */
class LineCursor {
  private buf: Buffer = Buffer.alloc(0);
  /** Where `buf` starts in the file. */
  private bufStart: number;
  /** Where the next read starts. */
  private nextAt: number;
  private eof = false;
  read = 0;

  /**
   * `stop` sizes the reads: up to it a read takes what is left of the window (at
   * least MIN_CHUNK, at most CHUNK). Past it only the rest of one line and the
   * results after it are wanted, so reads start at MIN_CHUNK and double up to
   * CHUNK (a long line still costs few round trips). A head read for a window's
   * first timestamp then costs a short read, not a whole chunk.
   */
  constructor(private reader: JsonlRangeReader, private path: string, private pos: number, private stop = Infinity) {
    this.bufStart = pos;
    this.nextAt = pos;
  }

  private pastChunk = MIN_CHUNK;

  private chunkAt(at: number): number {
    if (at < this.stop) return Math.min(CHUNK, Math.max(MIN_CHUNK, this.stop - at + 1));
    const n = this.pastChunk;
    this.pastChunk = Math.min(CHUNK, n * 2);
    return n;
  }

  /**
   * The next line (without its newline), where it starts, and whether its
   * newline was there (a last line without one may still be being written);
   * null at EOF.
   */
  async next(): Promise<CursorLine | null | 'unreadable'> {
    const start = this.pos;
    /** The line's bytes in the chunks before the current one. */
    const parts: Buffer[] = [];
    let length = 0;
    for (;;) {
      const from = this.pos - this.bufStart;
      const nl = this.buf.indexOf(0x0a, from);
      if (nl >= 0 || (this.eof && from < this.buf.length)) {
        const endIdx = nl >= 0 ? nl : this.buf.length;
        const tail = this.buf.subarray(from, endIdx);
        parts.push(tail);
        length += tail.length;
        this.pos = this.bufStart + endIdx + 1;
        return { parts, length, start, whole: nl >= 0 };
      }
      // The line goes on past this chunk: the part in it is kept as a view.
      if (from < this.buf.length) {
        const part = this.buf.subarray(from);
        parts.push(part);
        length += part.length;
      }
      if (this.eof) return length > 0 ? { parts, length, start, whole: false } : null;
      const at = this.nextAt;
      const res = await this.reader.readRangeBytes(this.path, at, this.chunkAt(at));
      if (!res) return 'unreadable';
      this.read += res.buf.length;
      this.buf = res.buf;
      this.bufStart = at;
      this.pos = at;
      this.nextAt = at + res.buf.length;
      if (res.eof || res.buf.length === 0) this.eof = true;
    }
  }
}

/** Characters of `lines` joined by newlines (what `lines.join('\n').length` is, without the join). */
export function joinedChars(lines: readonly string[]): number {
  let n = lines.length > 0 ? lines.length - 1 : 0;
  for (const l of lines) n += l.length;
  return n;
}

/**
 * The lines the window owns, each decoded once from its bytes, or null when the file cannot be
 * read or the window would materialize more than `limit` characters. Never one text of the whole
 * window: its parse reads it line by line (history-parse.ts parseSessionMessageLines), and a cut
 * of a joined text would keep all of it alive.
 *
 * `complete` says the window can never change: a whole line after it was read
 * (so every line it owns was whole, and an append-only file only grows past it).
 * A window that ran into the end of the file may still gain a line or the
 * rest of one, so a caller keeping windows keeps only complete ones.
 */
export async function readJsonlLineWindowLines(
  reader: JsonlRangeReader, path: string, start: number, stop: number, limit: number,
): Promise<{ lines: string[]; complete: boolean } | null> {
  // From one byte early: the first "line" is then the rest of the line holding
  // byte start-1, which the window before owns (empty when `start` is a line start).
  const cursor = new LineCursor(reader, path, start > 0 ? start - 1 : 0, stop);
  const out: string[] = [];
  let chars = 0;
  const own = (line: CursorLine): boolean => {
    const text = lineBytes(line).toString('utf-8');
    out.push(text);
    chars += text.length + 1;
    return chars <= limit;
  };
  let line = await cursor.next();
  if (line === 'unreadable') return null;
  if (start > 0 && line) {
    line = await cursor.next();
    if (line === 'unreadable') return null;
    // Leading tool results belong to the call in the window before.
    for (let n = 0; line && n < MAX_RESULT_LINES && isToolResultBytes(lineBytes(line)); n++) {
      line = await cursor.next();
      if (line === 'unreadable') return null;
    }
  }
  while (line && line.start < stop) {
    if (!own(line)) return null;
    line = await cursor.next();
    if (line === 'unreadable') return null;
  }
  for (let n = 0; line && n < MAX_RESULT_LINES && isToolResultBytes(lineBytes(line)); n++) {
    if (!own(line)) return null;
    line = await cursor.next();
    if (line === 'unreadable') return null;
  }
  // The line after the window decides ownership (a tool result would belong to
  // it), so it must be whole too: half written, it cannot be told apart yet.
  return { lines: out, complete: line !== null && line.whole };
}

/** readJsonlLineWindowLines as one text, the lines joined by newlines. */
export async function readJsonlLineWindow(
  reader: JsonlRangeReader, path: string, start: number, stop: number, limit: number,
): Promise<{ text: string; complete: boolean } | null> {
  const got = await readJsonlLineWindowLines(reader, path, start, stop, limit);
  return got && { text: got.lines.join('\n'), complete: got.complete };
}

/**
 * Complete windows already read, kept as their lines (oldest out first).
 *
 * A page of older history on a remote host costs whole windows over the tunnel
 * (4 MB each, about 1.5 s at the ~2.5 MB/s measured from a dev host), and the
 * route answering it gives up at its 5 s deadline while the read goes on. Kept
 * nowhere, that finished read was thrown away and the retry paid for it again:
 * 2026-11-16, an agent paging back through four 15 to 45 MB sessions got the
 * same 503 for twenty minutes. A complete window never changes (see
 * readJsonlLineWindowLines), so its lines are kept: the read the deadline cut off
 * answers the retry. Lines, not parsed rows, so whatever is merged into a
 * window's parse later (synthetic user lines) is never served stale.
 */
const KEPT_WINDOWS_MAX_CHARS = 32 * 1024 * 1024;
/** `chars`: the characters of the window's text, its lines joined by newlines. */
const keptWindows = new Map<string, { lines: readonly string[]; chars: number }>();
let keptChars = 0;

function keepWindow(key: string, lines: readonly string[]): void {
  const prev = keptWindows.get(key);
  if (prev !== undefined) keptChars -= prev.chars;
  keptWindows.delete(key);
  const chars = joinedChars(lines);
  if (chars > KEPT_WINDOWS_MAX_CHARS) return;
  keptWindows.set(key, { lines, chars });
  keptChars += chars;
  while (keptChars > KEPT_WINDOWS_MAX_CHARS) {
    const oldest = keptWindows.keys().next();
    if (oldest.done) break;
    keptChars -= keptWindows.get(oldest.value)?.chars ?? 0;
    keptWindows.delete(oldest.value);
  }
}

/**
 * readJsonlLineWindow, served from the kept windows when this exact window of
 * this file incarnation (`file`: host, path and epoch) was read complete before.
 * Without an epoch a file cannot be told from its replacement, so nothing is kept.
 */
export async function readKeptJsonlLineWindow(
  reader: JsonlRangeReader, path: string, file: string | undefined, start: number, stop: number, limit: number,
): Promise<string | null> {
  return (await readKeptJsonlLineWindowOf(reader, path, file, start, stop, limit))?.lines.join('\n') ?? null;
}

/**
 * readKeptJsonlLineWindow as the window's lines (readJsonlLineWindowLines), and whether the window
 * was read complete (a kept one was). The lines are shared with the kept window: read only.
 */
export async function readKeptJsonlLineWindowOf(
  reader: JsonlRangeReader, path: string, file: string | undefined, start: number, stop: number, limit: number,
): Promise<{ lines: readonly string[]; complete: boolean } | null> {
  const key = file === undefined ? undefined : `${file}\u0000${start}\u0000${stop}`;
  if (key !== undefined) {
    const kept = keptWindows.get(key);
    if (kept !== undefined) {
      if (kept.chars > limit) return null;
      keptWindows.delete(key);
      keptWindows.set(key, kept);
      return { lines: kept.lines, complete: true };
    }
  }
  const got = await readJsonlLineWindowLines(reader, path, start, stop, limit);
  if (!got) return null;
  if (key !== undefined && got.complete) keepWindow(key, got.lines);
  return got;
}

/** Whether this window's text is kept: read complete, so its bytes no longer change. */
export function isKeptJsonlLineWindow(file: string, start: number, stop: number): boolean {
  return keptWindows.has(`${file}\u0000${start}\u0000${stop}`);
}

/** Test seam: forget every kept window. */
export function _resetKeptWindowsForTests(): void {
  keptWindows.clear();
  keptChars = 0;
}
