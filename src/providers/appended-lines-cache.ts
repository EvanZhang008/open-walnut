/**
 * A whole-file line read that, for a file read again after it only grew, reads only the bytes
 * appended since: the state the earlier read built (whatever the caller folds the lines into) is
 * kept and fed the new lines. For a live session's transcript the CLI only appends, so the second
 * and every later read of a 163 MB file reads a few KB instead of the whole file.
 *
 * Why (2026-12-02, the Mac): the over-ceiling history read asked the host daemon for a rewound
 * transcript's dead set about once a minute while its session ran (each turn changed the file's
 * size, so the display memo missed), and each probe streamed, parsed and copied the whole 163 MB
 * file on the server's own thread: about 0.85 GB of memory a probe, the day's largest memory burst
 * (3.5 to 6.4 GB) and the slow routes with it.
 *
 * Lines are split exactly as node's readline splits them (its own line-ending rule), so a cached
 * read folds the same lines a fresh one would. One difference, on purpose: a last line with no
 * newline yet (the CLI still writing it) is left for the next read; a fresh read folds it as it
 * stands (a half-written line parses as nothing; the CLI ends every line it writes with a newline).
 *
 * Kept state is dropped when the file is no longer the one it was built from: another inode, a
 * smaller size, the same size with another mtime, the bytes just before the kept offset changed,
 * or the caller's own `fits` says no. Reads of one path run one after another. A few files are
 * kept at most, the least recently read leaves first, and one nobody read for IDLE_MS is let go
 * (a sweep a while after the last read), so a whale transcript's kept lines (about 55 MB for a
 * 327 MB file) are not held once its session is quiet.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'

/** node's readline line-ending rule (lib/internal/readline/interface.js lineEnding). */
const LINE_ENDING = /\r?\n|\r(?!\n)|\u2028|\u2029/
const NEWLINE = 0x0a
/** Bytes before the kept offset that must still be the same for the kept state to stand. */
const TAIL_CHECK_BYTES = 64
export const MAX_KEPT_FILES = 4
export const IDLE_MS = 15 * 60_000

interface Kept<S> {
  ino: number
  dev: number
  size: number
  mtimeMs: number
  /** Bytes folded: everything before it ends in a newline. */
  offset: number
  tail: Buffer
  state: S
  at: number
}

export interface AppendedLinesReader<S> {
  /**
   * The state for the file as it is now: the kept one fed the appended lines, or a fresh one
   * (`make`) fed every line. `fold` gets each non-empty line in file order. `fits` (optional)
   * says whether a kept state still fits the file's new stat (e.g. a size threshold it was made for).
   */
  read(path: string, st: fs.Stats, fold: (state: S, text: string) => void, fits?: (state: S, st: fs.Stats) => boolean): Promise<{ state: S; appendedBytes: number; fresh: boolean }>
  drop(path: string): void
  clear(): void
  size(): number
}

export function appendedLinesReader<S>(make: (st: fs.Stats) => S, now: () => number = Date.now): AppendedLinesReader<S> {
  const kept = new Map<string, Kept<S>>()
  const chains = new Map<string, Promise<unknown>>()

  async function tailOf(path: string, end: number): Promise<Buffer> {
    const start = Math.max(0, end - TAIL_CHECK_BYTES)
    if (end <= start) return Buffer.alloc(0)
    const fh = await fsp.open(path, 'r')
    try {
      const buf = Buffer.alloc(end - start)
      const { bytesRead } = await fh.read(buf, 0, buf.length, start)
      return buf.subarray(0, bytesRead)
    } finally {
      await fh.close()
    }
  }

  async function usable(path: string, k: Kept<S> | undefined, st: fs.Stats, fits?: (state: S, st: fs.Stats) => boolean): Promise<boolean> {
    if (!k) return false
    if (now() - k.at > IDLE_MS) return false
    if (k.ino !== st.ino || k.dev !== st.dev) return false
    if (st.size < k.offset) return false
    if (st.size === k.size && st.mtimeMs !== k.mtimeMs) return false
    if (fits && !fits(k.state, st)) return false
    const tail = await tailOf(path, k.offset)
    return tail.equals(k.tail)
  }

  /** Feed the lines of bytes [from, to) to `fold`; returns the offset after the last newline. */
  async function feed(path: string, from: number, to: number, state: S, fold: (state: S, text: string) => void): Promise<number> {
    if (to <= from) return from
    // The bytes of a line still open, as chunks: joined once its newline comes (a copy per chunk
    // would cost a long line the square of its length).
    let carry: Buffer[] = []
    let consumed = from
    const stream = fs.createReadStream(path, { start: from, end: to - 1 })
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        const last = chunk.lastIndexOf(NEWLINE)
        if (last < 0) { carry.push(chunk); continue }
        const buf = carry.length ? Buffer.concat([...carry, chunk.subarray(0, last)]) : chunk.subarray(0, last)
        for (const line of buf.toString('utf8').split(LINE_ENDING)) if (line) fold(state, line)
        consumed += buf.length + 1
        carry = last + 1 < chunk.length ? [chunk.subarray(last + 1)] : []
      }
    } finally {
      stream.destroy()
    }
    return consumed
  }

  let sweep: ReturnType<typeof setTimeout> | null = null
  function sweepSoon(): void {
    if (sweep) return
    sweep = setTimeout(() => {
      sweep = null
      for (const [p, k] of kept) if (now() - k.at > IDLE_MS && !chains.has(p)) kept.delete(p)
      if (kept.size) sweepSoon()
    }, IDLE_MS)
    sweep.unref?.()
  }

  function remember(path: string, k: Kept<S>): void {
    kept.delete(path)
    kept.set(path, k)
    sweepSoon()
    while (kept.size > MAX_KEPT_FILES) {
      const oldest = kept.keys().next().value
      if (oldest === undefined) break
      kept.delete(oldest)
    }
  }

  async function readNow(path: string, st: fs.Stats, fold: (state: S, text: string) => void, fits?: (state: S, st: fs.Stats) => boolean) {
    const prior = kept.get(path)
    const reuse = await usable(path, prior, st, fits)
    if (!reuse) kept.delete(path)
    const state = reuse ? prior!.state : make(st)
    const from = reuse ? prior!.offset : 0
    // Dropped while it reads: a read that throws leaves no half-fed state behind.
    kept.delete(path)
    const offset = await feed(path, from, st.size, state, fold)
    remember(path, { ino: st.ino, dev: st.dev, size: st.size, mtimeMs: st.mtimeMs, offset, tail: await tailOf(path, offset), state, at: now() })
    return { state, appendedBytes: st.size - from, fresh: !reuse }
  }

  return {
    read(path, st, fold, fits) {
      const prev = chains.get(path) ?? Promise.resolve()
      const run = prev.catch(() => undefined).then(() => readNow(path, st, fold, fits))
      chains.set(path, run)
      void run.finally(() => { if (chains.get(path) === run) chains.delete(path) }).catch(() => undefined)
      return run
    },
    drop(path) { kept.delete(path) },
    clear() { kept.clear(); if (sweep) { clearTimeout(sweep); sweep = null } },
    size() { return kept.size },
  }
}
