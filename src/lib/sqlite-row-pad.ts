/**
 * A large row that keeps its size, so a small change of it writes the pages it changed and not the row.
 *
 * Why (2026-12-22): SQLite updates a row in place, writing only the pages whose bytes differ, when the
 * new row takes exactly the bytes the stored one did. One byte more or less and it frees every page of
 * the row and writes them all again somewhere else: a line added to a 150 KB task wrote 37 pages to the
 * write-ahead log and up to as many 16 KB memory pages at the checkpoint. A table whose rows hold long
 * texts so keeps a last column of zeros, `row_pad`, and a write gives it whatever length makes the row
 * the size it was. The texts before the one that changed stay byte for byte where they are.
 *
 * An older build's writes name their own columns: its UPDATE leaves the zeros as they are, its INSERT
 * has none, and its reads never name them. The next write here sizes them again. (The sessions table
 * pads its payload's text instead: session-payload-layout.ts.)
 */
import type { Database } from './sqlite.js'

export const ROW_PAD = 'row_pad'
/** A row under this many bytes lies on one page whatever its size: never padded. */
export const PAD_MIN_ROW_BYTES = 2_048

/** The zeros a row of `bytes` gets when it takes a new size: about 1/16 of it, 256 B to 8 KiB. */
export function rowHeadroom(bytes: number): number {
  return bytes < PAD_MIN_ROW_BYTES ? 0 : Math.min(8_192, Math.max(256, Math.ceil(bytes / 16)))
}

/**
 * The serial type SQLite stores a value under, which gives its size (sqlite.org/fileformat2.html
 * section 2.1). A rowid column is stored as NULL.
 */
export function serialOf(value: unknown): number {
  if (value === null || value === undefined) return 0
  if (typeof value === 'string') return textSerial(Buffer.byteLength(value, 'utf8'))
  if (value instanceof Uint8Array) return blobSerial(value.byteLength)
  if (typeof value === 'boolean') return value ? 9 : 8
  const n = Number(value)
  if (typeof value === 'number' && !Number.isInteger(value)) return 7
  if (n === 0) return 8
  if (n === 1) return 9
  const m = n < 0 ? -n - 1 : n
  return m < 2 ** 7 ? 1 : m < 2 ** 15 ? 2 : m < 2 ** 23 ? 3 : m < 2 ** 31 ? 4 : m < 2 ** 47 ? 5 : 6
}
export const textSerial = (bytes: number): number => 13 + 2 * bytes
export const blobSerial = (bytes: number): number => 12 + 2 * bytes

const INT_BYTES = [0, 1, 2, 3, 4, 6, 8, 8, 0, 0]
const bodyBytes = (serial: number): number => (serial < 12 ? INT_BYTES[serial] ?? 0 : Math.floor((serial - 12) / 2))
/** The bytes of a number in a row's header. */
export function varintBytes(n: number): number {
  let bytes = 1
  while (n >= 128) { n = Math.floor(n / 128); bytes++ }
  return bytes
}

/** The bytes of a row whose columns have these serial types: its header, then its values. */
export function rowBytes(serials: readonly number[]): number {
  let header = 0
  let body = 0
  for (const s of serials) { header += varintBytes(s); body += bodyBytes(s) }
  // The header counts its own length.
  let size = varintBytes(header)
  while (varintBytes(header + size) > size) size++
  return header + size + body
}

/**
 * The length `row_pad` takes in a write: the one that keeps the row at the stored one's size while the
 * zeros left are at most three times a fresh headroom, else a fresh headroom. `stored`: the stored
 * row's serial types, its pad's the last. `next`: the new row's, without the pad.
 */
export function rowPadFor(stored: readonly number[], next: readonly number[]): number {
  const bare = rowBytes([...next, blobSerial(0)])
  const headroom = rowHeadroom(bare)
  if (headroom === 0) return 0
  const want = rowBytes(stored)
  const left = want - bare
  // The pad's own length takes one to three more bytes in the header.
  if (left <= 3 * headroom) for (let n = left; n >= 0 && n >= left - 3; n--) if (rowBytes([...next, blobSerial(n)]) === want) return n
  return headroom
}

/**
 * The pad column on a table made before it: a new column with no value takes no rewrite. Two processes
 * may open the file for the first time at once (the server and a command): the one whose ALTER comes
 * second finds the column there, which is what it wanted.
 */
export function addRowPadColumn(db: Database, table: string): void {
  const columns = (): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
  const has = columns()
  if (has.length === 0 || has.includes(ROW_PAD)) return
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ROW_PAD} BLOB`)
  } catch (err) {
    if (!columns().includes(ROW_PAD)) throw err
  }
}

type SqlValue = string | number | bigint | boolean | Uint8Array | null

/**
 * The columns of a stored row a write changes, and its pad when that changes too: what one UPDATE must
 * name. Null when the row already holds every value. A column the UPDATE does not name keeps its
 * bytes, and an index on it is not written. `stored`: the whole row, every column in the table's order.
 */
export function rowChanges(stored: Readonly<Record<string, unknown>>, next: Readonly<Record<string, unknown>>): Record<string, SqlValue> | null {
  const out: Record<string, SqlValue> = {}
  for (const [column, raw] of Object.entries(next)) {
    const value = (raw === undefined ? null : typeof raw === 'boolean' ? Number(raw) : raw) as SqlValue
    if (value !== (stored[column] ?? null)) out[column] = value
  }
  if (Object.keys(out).length === 0) return null
  if (!(ROW_PAD in stored)) return out
  const columns = Object.keys(stored).filter((c) => c !== ROW_PAD)
  const pad = rowPadFor(
    [...columns.map((c) => serialOf(stored[c])), serialOf(stored[ROW_PAD])],
    columns.map((c) => serialOf(c in out ? out[c] : stored[c])),
  )
  if (serialOf(stored[ROW_PAD]) !== blobSerial(pad) && !(pad === 0 && stored[ROW_PAD] === null)) out[ROW_PAD] = new Uint8Array(pad)
  return out
}

/** `column = @column` for each column of `changes`. */
export const setClauseOf = (changes: Readonly<Record<string, unknown>>): string => Object.keys(changes).map((c) => `${c} = @${c}`).join(', ')
