/**
 * The tail of a session's stream file without the lines only a live stream uses
 * (`read-history {sid, tailBytes, lean: true}`, capability 'read-history-lean-v1').
 *
 * The CLI writes every token delta of a turn to its stream (`stream_event` lines) and a
 * `thinking_tokens` counter between them. The tailer delivers them live; nobody who reads the
 * conversation back uses either (the phone's transcript parser,
 * core/sessions/transcript-from-jsonl.ts, reads user, assistant, attachment and queue lines), and
 * stream-compact-core.ts drops the same two kinds from a stopped session's file. They are most of
 * a busy turn's bytes. 2026-12-11: a session's stream grew 474,579 bytes in 130 seconds, 345,898
 * of them these two kinds, so the newest 512 KB a phone's read took was two minutes of the turn,
 * 12 rows, and the person's own message was megabytes of deltas before it.
 *
 * What this answers: the newest whole lines of the file that are neither kind, at most `maxBytes`
 * of them, in file order. The file is read backwards from its end, so megabytes of deltas between
 * two lines of the conversation cost a scan, not the window.
 *
 * Bounded on every axis: at most LEAN_TAIL_SCAN_BYTES of the file are read, in
 * LEAN_TAIL_CHUNK_BYTES reads that each go to the thread pool (the event loop runs between them),
 * and at most `maxBytes` are kept. A line longer than what the window has left is not held while
 * its start is looked for: only its first bytes are, to tell its kind (a stream-only line is
 * skipped whatever its length; any other ends the window there).
 *
 * `cut`: lines a reader uses may exist before what this answered. False only when the scan
 * reached the start of the file and every kept line fit; true when the window filled, or the scan
 * stopped at its bound. Its caller says `truncated` by it.
 *
 * Imported by daemon-session-state.ts (cmdReadHistory). No module state.
 */

import fsp from 'node:fs/promises'

/** Most of the file one lean read scans back over. */
export const LEAN_TAIL_SCAN_BYTES = 32 * 1024 * 1024
export const LEAN_TAIL_CHUNK_BYTES = 1024 * 1024

/**
 * How a line no reader of the conversation uses begins, as the CLI writes it. The same two kinds
 * stream-compact-core.ts drops (tests/providers/stream-lean-tail-core.test.ts holds the two lists
 * equal). A line that begins any other way is kept: the test is by prefix so that an unknown line
 * is never dropped.
 */
export const STREAM_ONLY_LINE_PREFIXES: readonly string[] = [
  '{"type":"stream_event",',
  '{"type":"system","subtype":"thinking_tokens",',
]

export interface LeanTail {
  /** The kept lines, oldest first, each ended by a newline. */
  text: string
  bytes: number
  /** The file's size when it was read. */
  size: number
  cut: boolean
  /** How much of the file was read. */
  scanned: number
  /** Lines left out as stream-only, and their bytes. */
  dropped: number
  droppedBytes: number
}

const EMPTY = Buffer.alloc(0)

/** The newest lines of `file` a reader of the conversation uses, at most `maxBytes` of them. A missing file has none. */
export async function readLeanTail(
  file: string, maxBytes: number, scanBytes = LEAN_TAIL_SCAN_BYTES, chunkBytes = LEAN_TAIL_CHUNK_BYTES,
): Promise<LeanTail> {
  const prefixes = STREAM_ONLY_LINE_PREFIXES.map((p) => Buffer.from(p))
  const headBytes = Math.max(...prefixes.map((p) => p.length))
  let handle: fsp.FileHandle
  try {
    handle = await fsp.open(file, 'r')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', bytes: 0, size: 0, cut: false, scanned: 0, dropped: 0, droppedBytes: 0 }
    throw err
  }
  try {
    const size = (await handle.stat()).size
    /** Kept lines, newest first. */
    const kept: Buffer[] = []
    let keptBytes = 0
    let dropped = 0
    let droppedBytes = 0
    /** The later part of the line whose start is before `end`, oldest piece first; null once it is longer than the window has left. */
    let rest: Buffer[] | null = []
    let restBytes = 0
    /** The first bytes of that part, kept even then: they tell the line's kind when its start is found. */
    let lead: Buffer = EMPTY
    /** The window is full: a line a reader uses did not fit. */
    let full = false

    /** A line is whole: `head` is its start, `rest` what follows. Keep it, drop it, or end the window on it. */
    const closeLine = (head: Buffer): void => {
      const length = head.length + restBytes
      const start = head.length >= headBytes ? head : Buffer.concat([head, lead]).subarray(0, headBytes)
      const streamOnly = length > 0 && prefixes.some((p) => start.length >= p.length && start.compare(p, 0, p.length, 0, p.length) === 0)
      if (streamOnly) {
        dropped++
        droppedBytes += length + 1
      } else if (length > 0) {
        if (!rest || keptBytes + length + 1 > maxBytes) full = true
        else {
          kept.push(Buffer.concat([head, ...rest], length))
          keptBytes += length + 1
        }
      }
      rest = []
      restBytes = 0
      lead = EMPTY
    }

    /** `piece` is before everything held of the current line: hold it while the line can still fit. */
    const holdEarlier = (piece: Buffer): void => {
      if (piece.length === 0) return
      restBytes += piece.length
      lead = Buffer.concat([piece.subarray(0, headBytes), lead]).subarray(0, headBytes)
      if (!rest) return
      if (keptBytes + restBytes + 1 > maxBytes) rest = null
      else rest.unshift(Buffer.from(piece))
    }

    let end = size
    let scanned = 0
    while (end > 0 && !full && scanned < scanBytes) {
      const start = Math.max(0, end - chunkBytes)
      const asked = Buffer.alloc(end - start)
      const { bytesRead } = await handle.read(asked, 0, asked.length, start)
      scanned += bytesRead
      // Only what was read is the file's. A read that came short: the file ends there now (its size
      // was taken first), so nothing held from after it is the file's either, and this is its end.
      const buf = bytesRead < asked.length ? asked.subarray(0, bytesRead) : asked
      if (bytesRead < asked.length) {
        kept.length = 0
        keptBytes = 0
        dropped = 0
        droppedBytes = 0
        rest = []
        restBytes = 0
        lead = EMPTY
      }
      // The lines of this chunk, newest first: each begins after a newline.
      let hi = buf.length
      while (hi > 0 && !full) {
        const nl = buf.lastIndexOf(10, hi - 1)
        if (nl === -1) break
        closeLine(buf.subarray(nl + 1, hi))
        hi = nl
      }
      // What is before the chunk's first newline belongs to a line that starts earlier in the file.
      if (!full) holdEarlier(buf.subarray(0, hi))
      end = start
    }
    // The start of the file: what is held is its first line, whole.
    if (end === 0 && !full) closeLine(EMPTY)
    const cut = full || end > 0
    kept.reverse()
    const text = kept.map((line) => line.toString('utf8') + '\n').join('')
    return { text, bytes: keptBytes, size, cut, scanned, dropped, droppedBytes }
  } finally {
    await handle.close().catch(() => {})
  }
}
