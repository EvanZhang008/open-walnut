/**
 * A file of conversation rows written whole once, and what each later save changed appended to a file
 * beside it (`steps`): the shared part of a session's saved history (history-disk-steps.ts) and its
 * kept view (history-view-snapshot.ts). (host-history-kept-file.ts keeps its steps in the one file: no
 * older version need read those.)
 *
 * Why (2026-12-22): both files are 1 to 5 MB for a session at work and were written whole for a turn
 * that adds a few rows at the end.
 *
 * One line a save: `{s, base, n, lead, from, keep, h, rest, rows}`. The rows are then the first `lead` of
 * `rows`, the rows [from, from + keep) of the save above, and the rest of `rows`; `h` is each new row's
 * hash, `rest` what the caller keeps beside its rows. A step counts only over the whole file it was
 * written for (`base`, the caller's name of it) and in its place (`n`). A line cut short by a crash, and
 * all after it, is as if never saved: the reader says so (`clean`), and the next save is whole.
 */
import { constants as fsConstants } from 'node:fs'
import fsp from 'node:fs/promises'
import { noteDiskAppend } from './observability/disk-writes.js'
import { ROW_HASH_WORDS, findRowDelta, putRowHash } from './sessions/host-history-delta.js'

const STEP_FORMAT = 1
/** Below this the whole file costs about what an append does (a memory page): no steps. */
const STEP_MIN_WHOLE = 64 * 1024
/** A step longer than this share of the whole file is not worth keeping apart: the whole file is written. */
const STEP_MAX_SHARE = 0.6
/** The steps together stay under this share of the whole file, so a read costs at most twice it. */
export const STEPS_MAX_RATIO = 1
/** And at most this many: a read applies them one by one. */
const STEPS_MAX = 500
/** How much JSON is made between two turns of the event loop. */
const SLICE_CHARS = 1024 * 1024

/** What the whole file and its steps hold, as this process last wrote or read them. */
export interface HeldRows {
  /** The whole file's name in its steps, and its size. */
  base: string
  bytes: number
  /** How many steps are beside it, and their size. */
  steps: number
  stepsBytes: number
  /** Each row's hash (putRowHash), as the last save left them. */
  hashes: Uint32Array
}

/** Rows as they go to a file: each one's JSON, hash and length. */
export interface RowLines { lines: string[]; hashes: Uint32Array; chars: Uint32Array }

export async function rowLinesOf(rows: readonly unknown[]): Promise<RowLines> {
  const lines: string[] = new Array(rows.length)
  const hashes = new Uint32Array(rows.length * ROW_HASH_WORDS)
  const chars = new Uint32Array(rows.length)
  for (let i = 0, slice = 0; i < rows.length; i++) {
    const one = JSON.stringify(rows[i])
    lines[i] = one
    chars[i] = one.length
    putRowHash(hashes, i, one)
    slice += one.length
    if (slice >= SLICE_CHARS) { slice = 0; await new Promise((r) => setImmediate(r)) }
  }
  return { lines, hashes, chars }
}

export const packHashes = (h: Uint32Array): string => Buffer.from(h.buffer, h.byteOffset, h.byteLength).toString('base64')
export function unpackHashes(text: unknown, rows: number): Uint32Array | null {
  if (typeof text !== 'string') return null
  const bytes = Buffer.from(text, 'base64')
  if (bytes.length !== rows * ROW_HASH_WORDS * 4) return null
  return new Uint32Array(new Uint8Array(bytes).buffer)
}

/**
 * Append what `now` changes of the rows `held` names to `stepsFile`, with `rest`. What the files then
 * hold, or null when the whole file is the better write, or the append failed (the whole file follows).
 */
export async function appendRowStep(stepsFile: string, held: HeldRows, now: RowLines, rest: object): Promise<HeldRows | null> {
  if (held.bytes < STEP_MIN_WHOLE || held.steps >= STEPS_MAX) return null
  const d = findRowDelta(held.hashes, now.hashes, now.chars, Infinity)
  if (!d) return null
  const added = [...now.lines.slice(0, d.lead), ...now.lines.slice(d.lead + d.keep)]
  const hashes = joinHashes(now.hashes.subarray(0, d.lead * ROW_HASH_WORDS), now.hashes.subarray((d.lead + d.keep) * ROW_HASH_WORDS))
  const start = JSON.stringify({ s: STEP_FORMAT, base: held.base, n: held.steps + 1, lead: d.lead, from: d.from, keep: d.keep, h: packHashes(hashes), rest })
  const text = `${start.slice(0, -1)},"rows":[${added.join(',')}]}\n`
  const bytes = Buffer.byteLength(text)
  if (bytes > held.bytes * STEP_MAX_SHARE || held.stepsBytes + bytes > held.bytes * STEPS_MAX_RATIO) return null
  let handle: fsp.FileHandle | undefined
  try {
    // The first step starts the file anew (steps of an older whole file may be there); a later one is
    // appended to the file that is there, never to a new one.
    handle = await fsp.open(stepsFile, held.steps === 0 ? 'w' : fsConstants.O_WRONLY | fsConstants.O_APPEND, 0o600)
    await handle.writeFile(text)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
  noteDiskAppend(stepsFile, bytes)
  return { ...held, steps: held.steps + 1, stepsBytes: held.stepsBytes + bytes, hashes: now.hashes }
}

/** The rows after the steps of a whole file, and the `rest` of the last one (null: no step counts). */
export interface SteppedRows {
  rows: unknown[]
  hashes: Uint32Array | null
  rests: Array<Record<string, unknown>>
  /** The steps file's size, and whether every byte of it was used: a next step may follow. */
  stepsBytes: number
  clean: boolean
}

/** Apply the steps beside a whole file named `base`, whose rows (and their hashes, when known) are given. Never throws. */
export async function readRowSteps(stepsFile: string, base: string, rows: unknown[], hashes: Uint32Array | null): Promise<SteppedRows> {
  const text = await fsp.readFile(stepsFile, 'utf-8').catch(() => '')
  const out: SteppedRows = { rows, hashes, rests: [], stepsBytes: Buffer.byteLength(text), clean: true }
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
  for (let at = 0; at < text.length;) {
    const nl = text.indexOf('\n', at)
    let step: Record<string, unknown> | null = null
    try { step = nl < 0 ? null : JSON.parse(text.slice(at, nl)) as Record<string, unknown> } catch { /* cut short */ }
    const { lead, from, keep, rows: added, rest } = step ?? {}
    if (!step || step.s !== STEP_FORMAT || step.base !== base || step.n !== out.rests.length + 1 || !Array.isArray(added) || !rest || typeof rest !== 'object'
      || !count(lead) || !count(from) || !count(keep) || lead > added.length || from + keep > out.rows.length) { out.clean = false; break }
    const kept = out.rows.slice(from, from + keep)
    const h = unpackHashes(step.h, added.length)
    out.hashes = out.hashes && h ? joinHashes(h.subarray(0, lead * ROW_HASH_WORDS), out.hashes.subarray(from * ROW_HASH_WORDS, (from + keep) * ROW_HASH_WORDS), h.subarray(lead * ROW_HASH_WORDS)) : null
    out.rows = [...added.slice(0, lead), ...kept, ...added.slice(lead)]
    out.rests.push(rest as Record<string, unknown>)
    at = nl + 1
  }
  return out
}

function joinHashes(...parts: Uint32Array[]): Uint32Array {
  const out = new Uint32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** Held rows by file, the ones written longest ago forgotten past `maxRows` rows in all: forgetting one costs one whole write of it. */
export class HeldRowFiles<T extends HeldRows> {
  private readonly held = new Map<string, T>()
  private words = 0
  constructor(private readonly maxRows: number) {}
  get(file: string): T | undefined { return this.held.get(file) }
  has(file: string): boolean { return this.held.has(file) }
  delete(file: string): void {
    this.words -= this.held.get(file)?.hashes.length ?? 0
    this.held.delete(file)
  }
  set(file: string, h: T): void {
    this.delete(file)
    this.held.set(file, h)
    this.words += h.hashes.length
    while (this.words > this.maxRows * ROW_HASH_WORDS && this.held.size > 1) this.delete(this.held.keys().next().value!)
  }
  clear(): void { this.held.clear(); this.words = 0 }
  use(): { entries: number; bytes: number } { return { entries: this.held.size, bytes: this.words * 4 } }
}
