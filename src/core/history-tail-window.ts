/**
 * The tail window of a big transcript, kept between reads and grown by what the CLI
 * appended. Every tail window read of a session's transcript goes through here
 * (session-history.ts readHistoryWindow): the minute transcript sweep, the history route's
 * bounded cold read, the over-ceiling tail, the open preview, search indexing.
 *
 * 2026-11-25: the route's cold read had a copy of its own that never looked here. Its parse
 * cache holds about ten windows, and the background readers walk more sessions than that, so
 * every read of a host's big transcript found its entry gone and pulled 4 MB over the link
 * again (80 of 80 slow reads logged `prior: none`; 5 to 14 s each on a busy link, the p95
 * of GET /history). A read that finds a window here moves only what changed.
 *
 * Before this, every read of a transcript over the window size moved its last 4 MB over
 * the host's link again, changed or not, and the sweep reads every live session each
 * minute (2026-10-31: 185 such reads in an hour from one host, about 780 MB, on the SSH
 * link its sessions share). Now an unchanged transcript moves no bytes, and a grown one
 * moves its last complete line (to prove the file was only appended to) plus what came
 * after it. The window is re-parsed whole each time, so the answer is the same parse a
 * fresh window read gives: the lines of the newest window bytes, from a line start.
 *
 * A host's windows outlive a restart (history-tail-window-disk.ts): one read back is never
 * served as held; its first read checks its last line against the file as it is now and moves
 * only what was appended since, exactly as a window grown in memory.
 */
import { BudgetLru } from './budget-lru.js'
import { registerMemoryHolder } from './observability/memory-ledger.js'
import { dropDiskTailWindow, dropDiskTailWindows, newTailLineage, readDiskTailWindow, saveDiskTailWindow, saveDiskTailWindowNow } from './history-tail-window-disk.js'
import { sameStreamEpoch } from '../providers/stream-epoch-core.js'

/** What the reader must answer (DaemonFileReader): bytes [start, EOF), undecoded. */
export interface TailReader {
  /** `at`: the stat this read is for, so a read of the same bytes already in flight is joined. */
  readFileRangeBuffer(path: string, start: number, at?: { mtimeMs: number; size: number; epoch?: string }): Promise<{ buf: Buffer; fileSize: number } | null>
}

interface TailWindow {
  path: string
  /** The file's incarnation (DaemonFileReader stat epoch), when the daemon says it. */
  epoch?: string
  /**
   * The stat's mtime when the read ended where that stat said the file ended; null when
   * more had landed by the read (the next poll then sees an equal size, a newer mtime).
   */
  mtimeMs: number | null
  /** Offset just past the last complete line held. */
  end: number
  /** Where that last complete line starts, and its bytes: re-read to prove an append. */
  lastLineStart: number
  lastLine: Buffer
  /** The complete lines held, ending at `end`, at most the window size. */
  lines: Buffer
  /** The parse of `lines`; absent on a window read back from disk until its first read. */
  value?: unknown
  /** Kept on disk too (a host's transcript): history-tail-window-disk.ts. */
  persist?: boolean
  /** Read back from disk and not yet checked against the file: never served as held. */
  restored?: boolean
  /** The fresh read this window grew from (newTailLineage): its copy on disk appends only within one. */
  lineage?: number
}

/** At most this many windows are kept, least recently used out first. */
export const MAX_TAIL_WINDOWS = 24
/**
 * And at most this many bytes of them, counted as twice the window's lines (the
 * lines plus their parse). Memory pressure cuts it to a quarter (setTailWindowShedding).
 */
export const MAX_TAIL_WINDOW_BYTES = 192 * 1024 * 1024

/**
 * A window nobody read for this long leaves memory (a host's goes to its disk copy first). The
 * sweep and the history route read every window they still care about within minutes: in two days of
 * the memory sample's counts (2026-12-31 and 2027-01-01), 332 of 11,130 reads that found a window
 * found one unread for over 10 minutes. Past that its miss is the disk copy and the appended bytes
 * (a host's), or one fresh 4 MB read (a local one).
 */
export const TAIL_WINDOW_IDLE_MS = 10 * 60_000

const weight = (w: TailWindow): number => w.lines.length * 2

/** A window that leaves for its budget or its age is written first when a save still asked for it: nothing holds its bytes outside the budget. */
const windows = new BudgetLru<TailWindow>({
  maxEntries: MAX_TAIL_WINDOWS,
  onDrop: (key, w) => { if (w.persist && !w.restored) saveDiskTailWindowNow(key, w) },
})
let budget = MAX_TAIL_WINDOW_BYTES

registerMemoryHolder({
  name: 'history-tail-window',
  budgetBytes: MAX_TAIL_WINDOW_BYTES,
  // The lines and their parse, as weighed for the budget.
  read: () => ({ entries: windows.size, bytes: windows.chars }),
})

export function _resetTailWindowsForTesting(): void { windows.clear(); budget = MAX_TAIL_WINDOW_BYTES }

function drop(key: string): void {
  windows.delete(key)
}

/** Drop every window of a session (a rewind commit: same bytes, new meaning), on disk too. */
export function dropTailWindows(keyPrefix: string): void {
  for (const k of [...windows.keys()]) if (k.startsWith(keyPrefix)) drop(k)
  dropDiskTailWindows(keyPrefix)
}

/** A window that no longer answers its file goes, and its copy on disk with it. */
function discard(key: string, persist: boolean | undefined): void {
  drop(key)
  if (persist) dropDiskTailWindow(key)
}

/** Memory pressure: a quarter of the budget, least recent first; the newest stays. */
export function setTailWindowShedding(shedding: boolean): void {
  budget = shedding ? Math.floor(MAX_TAIL_WINDOW_BYTES / 4) : MAX_TAIL_WINDOW_BYTES
  windows.fit(budget, 0, 'shed')
}

/** Drop the windows nobody read for TAIL_WINDOW_IDLE_MS (the newest stays). */
export function dropIdleTailWindows(now = Date.now()): number {
  return windows.dropIdle(() => TAIL_WINDOW_IDLE_MS, now)
}

/** The windows held and how they have been read (the memory sample's note, history-cache-idle.ts). */
export function tailWindowsUse(): { entries: number; bytes: number; stats: typeof windows.stats } {
  return { entries: windows.size, bytes: windows.chars, stats: windows.stats }
}

function hold(key: string, w: TailWindow): void {
  windows.set(key, w, weight(w))
  windows.fit(budget)
}

/** Hold `w`, and ask for its copy on disk when it is a host's (at most every 30 s, the appended bytes only). */
function keep(key: string, w: TailWindow): void {
  hold(key, w)
  if (!w.persist) return
  // The write takes the window held then (the newest); one that left memory was saved as it left.
  saveDiskTailWindow(key, () => {
    const now = windows.peek(key)
    return now && !now.restored ? now : undefined
  })
}

/**
 * The window a previous process kept for `key` (history-tail-window-disk.ts), held as
 * `restored`: it answers only once grow() checked it against the file. A window this process
 * read meanwhile wins.
 */
async function restore(key: string, path: string, epoch: string | undefined, window: number): Promise<TailWindow | undefined> {
  const kept = await readDiskTailWindow(key, path, epoch, window)
  const now = windows.peek(key)
  if (now || !kept) return now
  const w: TailWindow = { ...kept, persist: true, restored: true }
  hold(key, w)
  return w
}

/** The window held for `key` moves to most recently used. */
function touch(key: string): void {
  windows.get(key)
}

/**
 * Keep the lines a fresh window read of the last `max` bytes keeps: it starts `max`
 * bytes from the end and drops everything through the first newline there.
 */
function trimToWindow(buf: Buffer, max: number): Buffer {
  if (buf.length <= max) return buf
  const nl = buf.indexOf(0x0a, buf.length - max)
  return nl < 0 ? Buffer.alloc(0) : buf.subarray(nl + 1)
}

/** Split a read into its complete lines and the partial line after them. */
function split(buf: Buffer): { complete: Buffer; partial: Buffer } {
  const last = buf.lastIndexOf(0x0a)
  return last < 0
    ? { complete: Buffer.alloc(0), partial: buf }
    : { complete: buf.subarray(0, last + 1), partial: buf.subarray(last + 1) }
}

function lastLineOf(complete: Buffer): { start: number; line: Buffer } {
  const prev = complete.lastIndexOf(0x0a, complete.length - 2)
  return { start: prev + 1, line: complete.subarray(prev + 1) }
}

/** A window read: the parse, the text it parsed, and where that text starts in the file. */
export interface TailWindowRead<R> {
  value: R
  /** The window's own lines from its first line start (may end in a partial line), decoded on
   *  first ask: a window held answers with no decode unless its caller needs the text. */
  text: () => string
  /** The window ends at a line end (no partial line after its last complete one). */
  endsWithLine: boolean
  /** Absolute file offset where `text` begins. */
  startByte: number
  /** How it was answered: from the window held (no bytes), grown by the appended bytes, or read fresh. */
  how: 'held' | 'grown' | 'fresh'
  /** Bytes this read moved from the file (over the link, for a host's file). */
  movedBytes: number
}

/** `parse` gets the window text and where it starts in the file. */
type WindowParse<R> = (text: string, startByte: number) => Promise<R>

/**
 * The parse of the newest `window` bytes of `path` (line-aligned), reading only what
 * changed since the last call for the same key. null: unreadable.
 *
 * `key` null: read fresh and keep nothing (a parse with options of its own). `keep`
 * false: a window held for the key still answers and grows, but a fresh read is not kept
 * (a one-off reader must not push out the windows of the sessions read again and again).
 * `persist`: a host's transcript, whose windows are kept on disk too and read back from there
 * when none is held (history-tail-window-disk.ts; a no-op until the server started it).
 */
export async function readTailWindowRead<R>(
  key: string | null,
  reader: TailReader,
  path: string,
  st: { mtimeMs: number; size: number; epoch?: string },
  window: number,
  parse: WindowParse<R>,
  opts: { keep?: boolean; persist?: boolean } = {},
): Promise<TailWindowRead<R> | null> {
  let held = key === null ? undefined : windows.peek(key)
  // A one-off reader (keep false) holds no window it did not find held, a copy on disk included.
  if (key !== null && !held && opts.persist && opts.keep !== false) held = await restore(key, path, st.epoch, window)
  if (key !== null && held && held.path === path && sameStreamEpoch(held.epoch, st.epoch)) {
    const unchanged = held.mtimeMs === st.mtimeMs && held.end === st.size
    if (unchanged && !held.restored) {
      touch(key)
      return { value: held.value as R, text: decodeOnce(held.lines), endsWithLine: true, startByte: held.end - held.lines.length, how: 'held', movedBytes: 0 }
    }
    // Equal size is growth only when the last read went past its stat (an append that
    // landed between the two): then its last line is read again and checked. Any other
    // equal size with a new mtime may be an in-place rewrite, which no line check sees.
    // A window read back from disk is checked the same way even when the stat is unchanged.
    const grew = st.size > held.end || (st.size === held.end && (held.mtimeMs === null || (unchanged && held.restored === true)))
    if (grew && st.size - held.end < window) {
      const grown = await grow(key, held, reader, st, window, parse)
      if (grown) return grown
    }
  }
  // A wider window of the same transcript held (the sweep's 4 MB beside a turn end's 512 KB read):
  // its newest bytes are this window, so only what was appended since it moves.
  const wide = key === null ? undefined : widerHeld(key, path, st, window)
  if (wide) {
    const read = await fromWider(key!, wide, reader, st, window, parse, opts.keep !== false, opts.persist === true, held?.persist === true)
    if (read) return read
  }
  return fresh(key, reader, path, st, window, parse, opts.keep !== false, opts.persist === true, held?.persist === true)
}

/**
 * A window held for the same transcript under a wider size (keys end in `|<window>`), current
 * for this stat or grown by less than `window` since, and checked against the file (not one
 * read back from disk and unchecked). The widest such one.
 */
function widerHeld(key: string, path: string, st: { mtimeMs: number; size: number; epoch?: string }, window: number): TailWindow | undefined {
  const bar = key.lastIndexOf('|')
  if (bar < 0) return undefined
  const base = key.slice(0, bar + 1)
  let best: { w: TailWindow; size: number } | undefined
  for (const k of windows.keys()) {
    if (!k.startsWith(base) || k === key) continue
    const size = Number(k.slice(base.length))
    if (!Number.isFinite(size) || size <= window || (best && best.size >= size)) continue
    const w = windows.peek(k)
    if (!w || w.restored || w.path !== path || !sameStreamEpoch(w.epoch, st.epoch)) continue
    const unchanged = w.mtimeMs === st.mtimeMs && w.end === st.size
    if (unchanged || (st.size > w.end && st.size - w.end < window)) best = { w, size }
  }
  return best?.w
}

/**
 * The newest `window` bytes from a wider window held: its own lines when the file is as it read
 * it, else those plus the bytes appended since (its last line read again and checked, as grow()
 * does). The wider window itself is left as it is (its own reader grows it), so this parses only
 * the narrow window. Null when the file no longer matches it (the caller reads fresh).
 */
async function fromWider<R>(
  key: string, wide: TailWindow, reader: TailReader, st: { mtimeMs: number; size: number; epoch?: string },
  window: number, parse: WindowParse<R>, keepIt: boolean, persist: boolean, heldPersisted: boolean,
): Promise<TailWindowRead<R> | null> {
  let complete: Buffer = Buffer.alloc(0)
  let partial: Buffer = Buffer.alloc(0)
  let moved = 0
  let mtimeMs: number | null = wide.mtimeMs
  if (!(wide.mtimeMs === st.mtimeMs && wide.end === st.size)) {
    const res = await reader.readFileRangeBuffer(wide.path, wide.lastLineStart, st)
    if (res === null || res.buf.length < wide.lastLine.length || !res.buf.subarray(0, wide.lastLine.length).equals(wide.lastLine)) return null
    ;({ complete, partial } = split(res.buf.subarray(wide.lastLine.length)))
    moved = res.buf.length
    mtimeMs = wide.lastLineStart + res.buf.length === st.size ? st.mtimeMs : null
  }
  // The trim of the wide lines plus the appended ones, copying only their last window + 1 bytes: with
  // one byte past the window, trimToWindow looks for the first newline at the same file offset a
  // fresh read of the window skips to (complete is under a window: widerHeld).
  const from = Math.max(0, wide.lines.length + complete.length - window - 1)
  const lines = trimToWindow(Buffer.concat([wide.lines.subarray(from), complete]), window)
  const end = wide.end + complete.length
  const startByte = end - lines.length
  const text = Buffer.concat([lines, partial]).toString('utf-8')
  const value = await parse(text, startByte)
  if (heldPersisted) discard(key, true)
  if (keepIt && lines.length > 0) {
    const last = lastLineOf(lines)
    keep(key, {
      path: wide.path, ...(st.epoch !== undefined ? { epoch: st.epoch } : {}), ...(persist ? { persist: true, lineage: newTailLineage() } : {}),
      mtimeMs, end, lastLineStart: end - last.line.length, lastLine: Buffer.from(last.line), lines: Buffer.from(lines), value,
    })
  } else if (!keepIt) drop(key)
  return { value, text: () => text, endsWithLine: partial.length === 0, startByte, how: complete.length || moved ? 'grown' : 'held', movedBytes: moved }
}

/** The text of `buf`, decoded once and only if asked. */
function decodeOnce(buf: Buffer): () => string {
  let text: string | undefined
  return () => (text ??= buf.toString('utf-8'))
}

async function grow<R>(
  key: string, held: TailWindow, reader: TailReader, st: { mtimeMs: number; size: number; epoch?: string },
  window: number, parse: WindowParse<R>,
): Promise<TailWindowRead<R> | null> {
  const res = await reader.readFileRangeBuffer(held.path, held.lastLineStart, st)
  if (res === null) { discard(key, held.persist); return null }
  const buf = res.buf
  // The line held last must still be there, byte for byte: else the file was rewritten
  // (a rewind, an edit), and only a fresh window is right.
  if (buf.length < held.lastLine.length || !buf.subarray(0, held.lastLine.length).equals(held.lastLine)) {
    discard(key, held.persist)
    return null
  }
  const { complete, partial } = split(buf.subarray(held.lastLine.length))
  const lines = trimToWindow(Buffer.concat([held.lines, complete]), window)
  const end = held.end + complete.length
  const startByte = end - lines.length
  const text = Buffer.concat([lines, partial]).toString('utf-8')
  const value = await parse(text, startByte)
  const last = complete.length > 0 ? lastLineOf(complete) : null
  keep(key, {
    path: held.path,
    ...(st.epoch !== undefined ? { epoch: st.epoch } : {}),
    ...(held.persist ? { persist: true } : {}),
    ...(held.lineage !== undefined ? { lineage: held.lineage } : {}),
    mtimeMs: held.lastLineStart + buf.length === st.size ? st.mtimeMs : null,
    end,
    lastLineStart: last ? held.end + last.start : held.lastLineStart,
    lastLine: last ? Buffer.from(last.line) : held.lastLine,
    lines: Buffer.from(lines),
    value,
  })
  return { value, text: () => text, endsWithLine: partial.length === 0, startByte, how: 'grown', movedBytes: buf.length }
}

async function fresh<R>(
  key: string | null, reader: TailReader, path: string, st: { mtimeMs: number; size: number; epoch?: string },
  window: number, parse: WindowParse<R>, keepIt: boolean, persist: boolean, heldPersisted: boolean,
): Promise<TailWindowRead<R> | null> {
  // A window held for the key no longer answers this file: it goes, kept anew or not, and its
  // copy on disk with it (a new one kept is written in its place).
  if (key !== null) discard(key, heldPersisted)
  const start = Math.max(0, st.size - window)
  const res = await reader.readFileRangeBuffer(path, start, st)
  if (res === null) return null
  let buf = res.buf
  // Skip the first (almost certainly partial) line when the read did not start at 0.
  // The skip drops whatever runs from `start` to its first newline: a line begun before
  // `start`, or a WHOLE line when `start` is a line's first byte. Either way the window
  // owns exactly the lines starting after it (jsonl-window.ts).
  const skipped = start > 0 ? (buf.indexOf(0x0a) + 1 || buf.length) : 0
  buf = buf.subarray(skipped)
  const startByte = start + skipped
  const { complete, partial } = split(buf)
  const text = buf.toString('utf-8')
  const value = await parse(text, startByte)
  if (key !== null && keepIt && complete.length > 0) {
    // Offsets counted from the bytes the read reached (raw bytes, never a decode).
    const end = start + res.buf.length - partial.length
    const last = lastLineOf(complete)
    keep(key, {
      path, ...(st.epoch !== undefined ? { epoch: st.epoch } : {}), ...(persist ? { persist: true, lineage: newTailLineage() } : {}),
      mtimeMs: start + res.buf.length === st.size ? st.mtimeMs : null, end,
      lastLineStart: end - last.line.length, lastLine: Buffer.from(last.line),
      lines: Buffer.from(complete), value,
    })
  }
  return { value, text: () => text, endsWithLine: partial.length === 0, startByte, how: 'fresh', movedBytes: res.buf.length }
}
