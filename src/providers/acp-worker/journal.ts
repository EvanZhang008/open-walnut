/**
 * ACP session journal — append-only NDJSON file, one writer (the worker).
 *
 * Contract (docs/plan/coding-agent-acp-provider.md § Event path):
 * - Records: {kind:'acp', frame} raw inbound ACP frames | {kind:'meta', event}
 *   worker-observed lifecycle facts. Never interpreted state.
 * - One atomic write() per newline-delimited record (record fully serialized
 *   before the syscall, O_APPEND), so a reader can never observe a torn record
 *   boundary at a committed offset.
 * - Byte offset of a line start = the replay cursor (same contract as the
 *   native session JSONL). Readers must stop before a trailing partial line.
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  AcpFrameSource,
  JournalRecord,
  JournalMetaEvent,
} from './protocol.js'

export class AcpJournal {
  private fd: number
  private _offset: number

  constructor(readonly filePath: string) {
    const parent = path.dirname(filePath)
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
    fs.chmodSync(parent, 0o700)
    this.fd = fs.openSync(filePath, 'a+', 0o600)
    fs.fchmodSync(this.fd, 0o600)
    this._offset = fs.fstatSync(this.fd).size
    // A worker killed mid-write left the last line cut: end it once, so this worker's first record
    // is a line of its own (appendJournalLines says what the torn half becomes).
    if (endsTorn(this.fd, this._offset)) {
      fs.writeSync(this.fd, '\n')
      this._offset += 1
    }
  }

  /** Byte offset after the last committed record. */
  get offset(): number { return this._offset }

  appendAcpFrame(frame: unknown, source: AcpFrameSource = 'live'): number {
    return this.append({ kind: 'acp', ts: Date.now(), source, frame })
  }

  appendMeta(event: JournalMetaEvent, durable = false): number {
    const offset = this.append({ kind: 'meta', ts: Date.now(), event })
    if (durable) fs.fdatasyncSync(this.fd)
    return offset
  }

  /** Returns the offset AFTER the appended record. */
  private append(record: JournalRecord): number {
    const line = JSON.stringify(record) + '\n'
    // Single write() of the full serialized record — atomicity of the record
    // boundary is what the replay cursor depends on.
    fs.writeSync(this.fd, line)
    this._offset += Buffer.byteLength(line)
    return this._offset
  }

  /** Its file was deleted: what this worker writes reaches nobody. */
  get deleted(): boolean { return unlinked(this.fd) }

  close(): void {
    try { fs.closeSync(this.fd) } catch { /* already closed */ }
  }
}

/** An open file whose last name is gone. A moved one still has its name. */
export function unlinked(fd: number): boolean {
  try { return fs.fstatSync(fd).nlink === 0 } catch { return false }
}

export interface JournalReadResult {
  records: Array<{ offset: number; record: JournalRecord }>
  /** Offset to pass as `from` on the next read (end of last COMPLETE line). */
  nextOffset: number
}

/** Read options of a journal walk. */
export interface JournalReadOptions {
  /**
   * Complete lines that start with one of these exact bytes are passed over without being decoded
   * or parsed. Only for lines a caller provably does not want: see ACP_FRAME_LINE_PREFIX.
   */
  skip?: readonly Uint8Array[]
}

/**
 * The first bytes of every `{kind:'acp'}` record: its only writer (AcpJournal.append here)
 * serializes the record with JSON.stringify and `kind` as its first key, as every meta writer
 * does too (AcpJournal.appendMeta, the daemon's repair and abort lines, the stop script's line),
 * so a frame line starts with exactly these bytes and a meta line never does.
 * A caller that reads meta facts only skips them; any line of another shape is still parsed.
 */
export const ACP_FRAME_LINE_PREFIX: Uint8Array = Buffer.from('{"kind":"acp",')
/** Only the meta facts (the lifecycle): frame lines are never decoded. */
export const META_ONLY: JournalReadOptions = { skip: [ACP_FRAME_LINE_PREFIX] }

/**
 * Read committed records from a journal file starting at byte offset `from`.
 * A trailing line without '\n' is not yet durable — it is ignored and
 * `nextOffset` stops before it (mid-write crash tolerance).
 * Unparseable complete lines are skipped (offset still advances past them) so
 * one corrupt record cannot wedge replay forever.
 * For a process with no event loop to share (the worker); the daemon walks with walkJournal.
 */
export function readJournal(filePath: string, from = 0, options: JournalReadOptions = {}): JournalReadResult {
  const records: JournalReadResult['records'] = []
  try {
    const nextOffset = walkJournalSync(filePath, (record, offset) => { records.push({ offset, record }) }, { ...options, from })
    return { records, nextOffset }
  } catch {
    return { records: [], nextOffset: from }
  }
}

/**
 * Append whole records to a journal another writer may have left torn: its last line cut before its
 * newline (a worker killed mid-write). A torn tail gets its newline first, so the first record
 * appended here is a line of its own that every reader parses; the torn half becomes one complete
 * line no reader can parse, skipped as corrupt as every reader skips one (a record cut only before
 * its newline becomes readable, as its writer meant it). Without it the first record was glued to
 * the torn bytes and lost to every reader of the file.
 */
export function appendJournalLines(filePath: string, lines: readonly string[]): void {
  if (lines.length === 0) return
  const fd = fs.openSync(filePath, 'a+', 0o600)
  try {
    const torn = endsTorn(fd, fs.fstatSync(fd).size)
    fs.writeSync(fd, (torn ? '\n' : '') + lines.join('\n') + '\n')
  } finally {
    fs.closeSync(fd)
  }
}

/** The file (open for reading, `size` bytes) does not end with a newline: one byte read. */
function endsTorn(fd: number, size: number): boolean {
  if (size <= 0) return false
  const last = Buffer.alloc(1)
  return fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
}

// ── The one journal walker ──
//
// Every whole-journal walk goes through here (tests/providers/jsonl-walk-ratchet.test.ts): the file
// is read in bounded chunks, lines are cut on raw bytes, and a line is decoded and JSON.parsed only
// when no `skip` prefix rules it out. A 79 MB journal is 98% frame lines a lifecycle walk never
// reads, so it never sits in memory as one string and its frames are never parsed.

const WALK_CHUNK_BYTES = 256 * 1024

export type JournalVisit = (record: JournalRecord, offset: number) => void

interface WalkOptions extends JournalReadOptions {
  /** Byte offset of a line start to begin at. */
  from?: number
  chunkBytes?: number
}

/** Cuts complete lines out of chunks; carries only an unfinished line that may still be wanted. */
class LineCutter {
  /** File offset of the start of the line being cut. */
  lineStart: number
  private parts: Buffer[] = []
  private partLen = 0
  private lineLen = 0
  /** true: the current line matched a skip prefix, its bytes are dropped. */
  private skipping: boolean | undefined
  private readonly skip: readonly Uint8Array[]
  private readonly headLen: number

  constructor(from: number, skip: readonly Uint8Array[], private readonly visit: JournalVisit) {
    this.lineStart = from
    this.skip = skip
    this.headLen = skip.reduce((n, p) => Math.max(n, p.length), 0)
  }

  /** `chunk` may be reused by the caller after this returns: a carried tail is copied. */
  push(chunk: Buffer): void {
    let pos = 0
    while (pos < chunk.length) {
      const nl = chunk.indexOf(0x0a, pos)
      const end = nl === -1 ? chunk.length : nl
      this.lineLen += end - pos
      if (this.skipping !== true) {
        const piece = chunk.subarray(pos, end)
        this.parts.push(nl === -1 ? Buffer.from(piece) : piece)
        this.partLen += piece.length
        if (this.skipping === undefined && this.headLen > 0 && this.partLen >= this.headLen) {
          this.skipping = this.matchesSkip(this.head())
          if (this.skipping) { this.parts = []; this.partLen = 0 }
        }
      }
      if (nl === -1) return
      if (this.skipping !== true) {
        const line = this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts, this.partLen)
        if (!(this.skipping === undefined && this.matchesSkip(line))) this.emit(line)
      }
      this.lineStart += this.lineLen + 1
      this.parts = []
      this.partLen = 0
      this.lineLen = 0
      this.skipping = undefined
      pos = nl + 1
    }
  }

  private head(): Buffer {
    return this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts, this.partLen)
  }

  private matchesSkip(bytes: Buffer): boolean {
    for (const prefix of this.skip) {
      if (bytes.length >= prefix.length && bytes.compare(prefix, 0, prefix.length, 0, prefix.length) === 0) return true
    }
    return false
  }

  private emit(line: Buffer): void {
    const text = line.toString('utf8')
    if (!text.trim()) return
    let record: JournalRecord
    try { record = JSON.parse(text) as JournalRecord } catch { return }
    this.visit(record, this.lineStart)
  }
}

/**
 * Visit every complete record from `from` up to the file's size when the walk began (a trailing
 * line without its newline is not visited). Returns the offset after the last complete line.
 * Throws when the file cannot be opened or read; records visited before stay visited.
 */
export function walkJournalSync(filePath: string, visit: JournalVisit, options: WalkOptions = {}): number {
  const from = options.from ?? 0
  const fd = fs.openSync(filePath, 'r')
  try {
    const until = fs.fstatSync(fd).size
    const cutter = new LineCutter(from, options.skip ?? [], visit)
    const chunk = Buffer.allocUnsafe(options.chunkBytes ?? WALK_CHUNK_BYTES)
    for (let at = from; at < until;) {
      const read = fs.readSync(fd, chunk, 0, Math.min(chunk.length, until - at), at)
      if (read === 0) break
      at += read
      cutter.push(chunk.subarray(0, read))
    }
    return Math.max(from, cutter.lineStart)
  } finally {
    fs.closeSync(fd)
  }
}

/** walkJournalSync without holding the event loop: one awaited read per chunk. */
export async function walkJournal(filePath: string, visit: JournalVisit, options: WalkOptions = {}): Promise<number> {
  const from = options.from ?? 0
  const handle = await fs.promises.open(filePath, 'r')
  try {
    const until = (await handle.stat()).size
    const cutter = new LineCutter(from, options.skip ?? [], visit)
    const chunk = Buffer.allocUnsafe(options.chunkBytes ?? WALK_CHUNK_BYTES)
    for (let at = from; at < until;) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, until - at), at)
      if (bytesRead === 0) break
      at += bytesRead
      cutter.push(chunk.subarray(0, bytesRead))
    }
    return Math.max(from, cutter.lineStart)
  } finally {
    await handle.close()
  }
}

// ── What a journal leaves open ──

export interface JournalOpenState {
  activeCommandId: string | null
  controlCommandId: string | null
  openPermissions: Set<string>
}

function openStateFold(): { state: JournalOpenState; visit: JournalVisit } {
  const state: JournalOpenState = { activeCommandId: null, controlCommandId: null, openPermissions: new Set() }
  const visit: JournalVisit = (record) => {
    if (record.kind !== 'meta' || !record.event) return
    const ev = record.event as { type?: string; providerRequestId?: string; commandId?: string }
    switch (ev.type) {
      case 'prompt-dispatched':
      case 'turn-started':
        state.activeCommandId = ev.commandId ?? state.activeCommandId
        break
      case 'turn-ended':
      case 'turn-interrupted':
        state.activeCommandId = null
        break
      case 'control-prompt-accepted': state.controlCommandId = ev.commandId ?? null; break
      case 'control-ended': state.controlCommandId = null; break
      case 'permission-requested': if (ev.providerRequestId) state.openPermissions.add(ev.providerRequestId); break
      case 'permission-answered': case 'permission-auto-cancelled':
        if (ev.providerRequestId) state.openPermissions.delete(ev.providerRequestId); break
    }
  }
  return { state, visit }
}

/** A turn, a control prompt, permissions not answered; an unreadable file leaves what was read. */
export function journalOpenStateSync(filePath: string): JournalOpenState {
  const { state, visit } = openStateFold()
  try { walkJournalSync(filePath, visit, META_ONLY) } catch { /* unreadable: what was read */ }
  return state
}

export async function journalOpenState(filePath: string): Promise<JournalOpenState> {
  const { state, visit } = openStateFold()
  try { await walkJournal(filePath, visit, META_ONLY) } catch { /* unreadable: what was read */ }
  return state
}
