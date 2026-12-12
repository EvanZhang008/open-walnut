/**
 * The side record beside each kept host answer's copy on disk (host-history-kept-disk.ts): a small
 * `<name>.ver`, written after the copy, that names the version the copy holds and which copy that
 * is (its size, inode and a hash of its last bytes, and where the line naming the version begins).
 * It says what a copy holds without loading it: a read whose copy does not load in time asks its
 * host with that version (keptVersionOnDisk), and a page may be shown a copy loaded back only when
 * its side record vouches for it (host-history-kept.ts vouchedCopy).
 *
 * A side record that does not match its copy (a crash between the two writes, a copy written again
 * by an older Walnut, which ignores these files), or that cannot be read, names no version.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import { writeFileAtomic } from '../config-file-io.js'

/** The side record's own format; another is not read. */
export const KEPT_SIDE_FORMAT = 1
/** How many of a copy's last bytes its side record hashes. */
const SIDE_TAIL_BYTES = 4096
/** `at`: where the line that names the version begins (the header, or the step appended last). */
interface SideRecord { f: number; version: string; at: number; size: number; ino: number; tail: string }
/** What of the version's line is read to find its name: the header's or step's fields before its rows. */
const SIDE_LINE_BYTES = 1024

/** The side record of a copy's file. */
export const sideOf = (file: string): string => file.replace(/\.jsonl$/, '.ver')

/** The hash of the file's last SIDE_TAIL_BYTES and its size and inode, read in one small read (null: gone). */
async function copyMark(file: string): Promise<{ size: number; ino: number; tail: string } | null> {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(file, 'r')
    const st = await handle.stat()
    const length = Math.min(SIDE_TAIL_BYTES, st.size)
    const buf = Buffer.alloc(length)
    await handle.read(buf, 0, length, st.size - length)
    return { size: st.size, ino: st.ino, tail: crypto.createHash('sha1').update(buf).digest('hex') }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * The side record of `file`, after the copy is written: the version it holds (its line at `at`), and
 * which copy that is. `wrote`: the size and inode the write made; a file that is not that one (another
 * process of this Walnut wrote it since) gets none.
 */
export async function writeSide(file: string, version: string, at: number, wrote?: { bytes: number; ino: number }): Promise<void> {
  const mark = await copyMark(file)
  if (!mark || (wrote && (mark.size !== wrote.bytes || mark.ino !== wrote.ino))) { await fsp.unlink(sideOf(file)).catch(() => {}); return }
  const side = JSON.stringify({ f: KEPT_SIDE_FORMAT, version, at, ...mark } satisfies SideRecord)
  // Not in the disk-write tally: a few hundred bytes per write of its copy, which the tally counts.
  await writeFileAtomic(sideOf(file), side, 0o600)
}

/** Whether the line at `at` of `file` is a copy's header or step that names `version`. */
async function namesVersionAt(file: string, at: number, version: string): Promise<boolean> {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(file, 'r')
    const buf = Buffer.alloc(SIDE_LINE_BYTES)
    const { bytesRead } = await handle.read(buf, 0, SIDE_LINE_BYTES, at)
    const text = buf.subarray(0, bytesRead).toString('utf8')
    return (text.startsWith('{"f":') || text.startsWith('{"s":')) && text.split('\n', 1)[0]!.includes(`"version":${JSON.stringify(version)}`)
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * The version the side record of `file` names, when it is this copy's (its size, inode and last
 * bytes, and the copy's own stamp at the line it names), else null. A few hundred bytes, never the copy.
 */
export async function sideVersionOf(file: string): Promise<string | null> {
  try {
    const side = JSON.parse(await fsp.readFile(sideOf(file), 'utf8')) as Partial<SideRecord>
    if (side?.f !== KEPT_SIDE_FORMAT || typeof side.version !== 'string' || !side.version || typeof side.at !== 'number') return null
    const mark = await copyMark(file)
    if (!mark || mark.size !== side.size || mark.ino !== side.ino || mark.tail !== side.tail) return null
    // A copy that only looks the same (an inode used again, a head changed at the same length) names another version there.
    return (await namesVersionAt(file, side.at, side.version)) ? side.version : null
  } catch {
    return null
  }
}
