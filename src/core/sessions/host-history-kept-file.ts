/**
 * The text of one kept host answer's file (host-history-kept-disk.ts schedules its writes): a header
 * line and one row a line, then any number of steps, each a step line and the rows it adds. A step
 * says how the answer changed since the lines above it: which run of those rows it keeps, the rows
 * before the run and the rows after it. So a changed answer is appended to its file, not written
 * whole again.
 *
 * Why (2026-12-11): the leader's memory budget lets go of the polled tails of working sessions a
 * few hundred times in ten minutes, and each one let go of is written within minutes, so every
 * working session's tail file (0.6 to 0.8 MB) was replaced about every five minutes: 198 writes
 * and 169 MB in 49 minutes, about 5 GB a day, of which the rows that were new were a sixth. Almost
 * every change was rows gone at the front and rows added at the end, or the head alone.
 *
 * A file with no step is exactly what an older build wrote and reads. One with steps is not what
 * an older build expects (its row count is off): it drops the file and asks its host once more
 * whole, as for any copy it cannot use. A step cut short by a crash is ignored with everything
 * after it: the answer of the last whole step is used, and the file is written whole next time.
 */
import type { SessionHistoryMessage } from '../session-history.js'
import type { HistoryWire, HistoryWireHead } from './host-history-answer.js'
import { ROW_HASH_WORDS, findRowDelta, putRowHash, versionHash, versionOf, versionOfValueJson } from './host-history-delta.js'

/** The file format; a file with any other is dropped. */
export const KEPT_DISK_FORMAT = 1
/** The format of a step line. */
export const KEPT_STEP_FORMAT = 1
/** How much JSON is made or read between two turns of the event loop. */
const SLICE_CHARS = 1024 * 1024
/**
 * A step is appended while the file stays under this many times the answer written whole (in
 * bytes), and the step itself under STEP_MAX_SHARE of it: past that the file is written whole and
 * its dead rows go. Twice: the folder has a size limit (KEPT_DISK_MAX_BYTES), and a file's dead
 * lines are read on every load.
 */
export const KEPT_FILE_MAX_RATIO = 2
const STEP_MAX_SHARE = 0.6

export interface KeptOnDisk { version: string; chars: number; wire: HistoryWire }

interface Header { f: number; host: string; key: string; version: string; chars: number; head: HistoryWireHead; value?: unknown; rows?: number }
/** new rows = `lead` rows, then rows [from, from + keep) of the answer above, then `add` rows. */
interface Step { s: number; base: string; version: string; chars: number; head: HistoryWireHead; from: number; keep: number; lead: number; add: number }

/** What a file holds, as this process last wrote or read it: the answer's version and each row's hash, and the file's size. */
export interface KeptFileRows { version: string; hashes: Uint32Array; bytes: number }

const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const bytesOf = (text: string): number => Buffer.byteLength(text)

/** One answer's lines: its head, each row's JSON and hash, their bytes with their newlines, and whether they are the copy's version (the host's hash of it). */
async function linesOf(copy: KeptOnDisk & { wire: Exclude<HistoryWire, { k: 'v' }> }): Promise<{ head: HistoryWireHead; lines: string[]; hashes: Uint32Array; chars: Uint32Array; bytes: number; isVersion: boolean }> {
  const { rows, ...head } = copy.wire
  const lines: string[] = new Array(rows.length)
  const hashes = new Uint32Array(rows.length * ROW_HASH_WORDS)
  const chars = new Uint32Array(rows.length)
  const hash = versionHash(JSON.stringify(head))
  let bytes = 0
  let slice = 0
  for (let i = 0; i < rows.length; i++) {
    const one = JSON.stringify(rows[i])
    lines[i] = one
    chars[i] = one.length
    bytes += bytesOf(one) + 1
    putRowHash(hashes, i, one)
    hash.update('\n').update(one)
    slice += one.length
    if (slice >= SLICE_CHARS) { slice = 0; await yieldLoop() }
  }
  return { head: head as HistoryWireHead, lines, hashes, chars, bytes, isVersion: versionOf(hash) === copy.version }
}

export interface EncodedKept {
  /** What goes to the file: its whole text, or the step to append. */
  text: string
  append: boolean
  /** Whether what the file then holds is the copy's version (as the load checks). */
  isVersion: boolean
  /** The rows the file then holds (null for a value that is not rows). */
  hashes: Uint32Array | null
}

/**
 * The copy as its file's text: a step to append when `held` (what the file holds) shares a run of
 * rows with it and the file stays small enough, else the whole file.
 */
export async function encodeKept(host: string, key: string, copy: KeptOnDisk, held?: KeptFileRows): Promise<EncodedKept> {
  const { wire } = copy
  if (wire.k === 'v') {
    const value = wire.value ?? null
    const text = `${JSON.stringify({ f: KEPT_DISK_FORMAT, host, key, version: copy.version, chars: copy.chars, head: { k: 'v' }, value } satisfies Header)}\n`
    return { text, append: false, isVersion: versionOfValueJson(JSON.stringify(value)) === copy.version, hashes: null }
  }
  const now = await linesOf(copy as KeptOnDisk & { wire: Exclude<HistoryWire, { k: 'v' }> })
  const header = JSON.stringify({ f: KEPT_DISK_FORMAT, host, key, version: copy.version, chars: copy.chars, head: now.head, rows: now.lines.length } satisfies Header)
  const whole = bytesOf(header) + 1 + now.bytes
  const d = held && now.isVersion ? findRowDelta(held.hashes, now.hashes, now.chars, Infinity) : null
  if (d && held) {
    const lead = now.lines.slice(0, d.lead)
    const add = now.lines.slice(d.lead + d.keep)
    const step = JSON.stringify({ s: KEPT_STEP_FORMAT, base: held.version, version: copy.version, chars: copy.chars, head: now.head, from: d.from, keep: d.keep, lead: lead.length, add: add.length } satisfies Step)
    const text = `${[step, ...lead, ...add].join('\n')}\n`
    const bytes = bytesOf(text)
    if (bytes <= whole * STEP_MAX_SHARE && held.bytes + bytes <= whole * KEPT_FILE_MAX_RATIO) return { text, append: true, isVersion: true, hashes: now.hashes }
  }
  return { text: `${[header, ...now.lines].join('\n')}\n`, append: false, isVersion: now.isVersion, hashes: now.hashes }
}

export interface DecodedKept {
  copy: KeptOnDisk
  /** The rows it holds (null for a value that is not rows). */
  hashes: Uint32Array | null
  /** Every line of the file was used and its last line is whole: a step may be appended to it. False after a step cut short. */
  clean: boolean
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const rowsHead = (h: unknown): h is Exclude<HistoryWireHead, { k: 'v' }> => !!h && typeof h === 'object' && ((h as { k?: unknown }).k === 'rows' || (h as { k?: unknown }).k === 'with')

/** The step a line holds when it follows the answer of `version` with `rows` rows and all its rows are among the `left` lines after it, else null. */
function stepOf(line: string, version: string, rows: number, left: number): Step | null {
  let step: Step
  try { step = JSON.parse(line) as Step } catch { return null }
  if (!step || typeof step !== 'object' || step.s !== KEPT_STEP_FORMAT || step.base !== version || typeof step.version !== 'string' || !count(step.chars) || !rowsHead(step.head)) return null
  if (!count(step.from) || !count(step.keep) || !count(step.lead) || !count(step.add) || step.keep < 1 || step.from + step.keep > rows || step.lead + step.add > left) return null
  return step
}

/**
 * The answer a file's text holds, or null: another format, another read's file, or rows that are
 * not the version they are stamped with (a file written after a consumer edited a kept row in
 * place, or one changed on disk), else the host's `same` would serve rows it never sent.
 * The steps are followed by line number, so only the rows the answer keeps are parsed.
 */
export async function decodeKept(text: string, host: string, key: string): Promise<DecodedKept | null> {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const header = JSON.parse(lines[0] ?? 'null') as Header | null
  if (!header || header.f !== KEPT_DISK_FORMAT || header.host !== host || header.key !== key || typeof header.version !== 'string') return null
  if (header.head.k === 'v') {
    if (lines.length !== 1) return null
    const json = JSON.stringify(header.value ?? null)
    if (versionOfValueJson(json) !== header.version) return null
    return { copy: { version: header.version, chars: header.chars, wire: { k: 'v', value: header.value ?? null } }, hashes: null, clean: true }
  }
  if (!count(header.rows) || header.rows > lines.length - 1) return null
  // The answer's rows, as the numbers of the lines that hold them.
  let rows: number[] = Array.from({ length: header.rows }, (_, i) => 1 + i)
  let { version, chars } = header
  let head: HistoryWireHead = header.head
  let at = 1 + header.rows
  // A last line with no newline after it was cut short, or would be glued to the next step: it is
  // no row of a step (a step cut inside its last row is a step cut short).
  let clean = text.endsWith('\n')
  const whole = clean ? lines.length : lines.length - 1
  while (at < lines.length) {
    // A step cut short (a crash while it was appended), another writer's step, or lines that are no
    // step: the answer above stands, and nothing after it is used.
    const step = stepOf(lines[at]!, version, rows.length, whole - at - 1)
    if (!step) { clean = false; break }
    const first = at + 1
    rows = [
      ...Array.from({ length: step.lead }, (_, i) => first + i),
      ...rows.slice(step.from, step.from + step.keep),
      ...Array.from({ length: step.add }, (_, i) => first + step.lead + i),
    ]
    version = step.version
    chars = step.chars
    head = step.head
    at = first + step.lead + step.add
  }
  // The rows must be the ones the host hashed for this version: each line's text is what it hashed.
  const hash = versionHash(JSON.stringify(head))
  const hashes = new Uint32Array(rows.length * ROW_HASH_WORDS)
  const out: unknown[] = new Array(rows.length)
  let slice = 0
  for (let i = 0; i < rows.length; i++) {
    const line = lines[rows[i]!]!
    hash.update('\n').update(line)
    putRowHash(hashes, i, line)
    out[i] = JSON.parse(line)
    slice += line.length
    if (slice >= SLICE_CHARS) { slice = 0; await yieldLoop() }
  }
  if (versionOf(hash) !== version) return null
  return { copy: { version, chars, wire: { ...head, rows: out as SessionHistoryMessage[] } as HistoryWire }, hashes, clean }
}
