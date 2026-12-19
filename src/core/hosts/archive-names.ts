/**
 * The entry names of an archive on this machine, read as a stream: a tar (plain or gzip) by its
 * 512-byte headers, a zip by its central directory. Only names are read; file contents are skipped
 * (a tar's are streamed past, a zip's never read). Used by host_copy's user-data gate
 * (user-data-copy.ts) to see whether an archive holds a Walnut data home or an engine transcript.
 *
 * All I/O is async and streamed (gunzip runs on the thread pool), so a 2 GB archive never holds
 * the event loop; `deadlineMs` bounds the whole read.
 */
import { createReadStream } from 'node:fs'
import fsp from 'node:fs/promises'
import zlib from 'node:zlib'

export type ArchiveKind = 'tar' | 'tar.gz' | 'zip' | 'gzip'

/** What the first bytes of a file say it is, or null for anything else. */
export function archiveKind(head: Buffer): ArchiveKind | null {
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05) && (head[3] === 0x04 || head[3] === 0x06)) return 'zip'
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) return 'gzip'
  if (isTarHeader(head)) return 'tar'
  return null
}

function isTarHeader(b: Buffer): boolean {
  return b.length >= 262 && b.toString('latin1', 257, 262) === 'ustar'
}

function cString(b: Buffer, start: number, len: number): string {
  const end = b.indexOf(0, start)
  return b.toString('utf8', start, end === -1 || end > start + len ? start + len : end)
}

function octal(b: Buffer, start: number, len: number): number {
  // GNU base-256 for sizes over 8 GB: never reached under host_copy's 2 GB cap, read as unreadable.
  if (b[start]! & 0x80) return Number.NaN
  const s = cString(b, start, len).trim()
  return s === '' ? 0 : parseInt(s, 8)
}

export type ScanEnd = 'done' | 'stopped' | 'timeout' | 'unreadable'

/**
 * Calls `onName` with each entry path until it returns true (stopped), the archive ends (done),
 * the deadline passes (timeout) or the bytes stop making sense (unreadable).
 */
export async function scanArchiveNames(file: string, kind: ArchiveKind, onName: (name: string) => boolean, deadlineMs: number): Promise<ScanEnd> {
  if (kind === 'zip') return scanZip(file, onName)
  const raw = createReadStream(file, { highWaterMark: 1024 * 1024 })
  const stream = kind === 'tar' ? raw : raw.pipe(zlib.createGunzip())
  raw.on('error', () => stream.destroy())
  let ended: ScanEnd | null = null
  const timer = setTimeout(() => { ended = 'timeout'; stream.destroy() }, deadlineMs)
  // A tar walk: header blocks, each followed by its data rounded up to 512 bytes.
  let pending: Buffer = Buffer.alloc(0)
  let skip = 0
  let longName: string | null = null
  let longNext: 'name' | 'pax' | null = null
  let longSize = 0
  let first = true
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      const buf: Buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk
      pending = Buffer.alloc(0)
      let at = 0
      while (at < buf.length) {
        if (skip > 0) {
          const n = Math.min(skip, buf.length - at)
          at += n; skip -= n
          continue
        }
        if (longNext) {
          // The data of a GNU long name or a pax header: the next entry's real name.
          const padded = Math.ceil(longSize / 512) * 512
          if (buf.length - at < padded) { pending = buf.subarray(at); break }
          const body = buf.subarray(at, at + longSize)
          longName = longNext === 'name' ? cString(body, 0, body.length) : paxPath(body.toString('utf8'))
          at += padded; longNext = null
          continue
        }
        if (buf.length - at < 512) { pending = buf.subarray(at); break }
        const h = buf.subarray(at, at + 512)
        at += 512
        if (h.every((x) => x === 0)) continue
        if (!isTarHeader(h)) {
          // A gzip that is no tar (one compressed file): there are no entries to name.
          ended = first ? 'done' : 'unreadable'
          stream.destroy()
          return ended
        }
        first = false
        const size = octal(h, 124, 12)
        if (!Number.isFinite(size) || size < 0) { ended = 'unreadable'; stream.destroy(); return ended }
        const type = String.fromCharCode(h[156]!)
        if (type === 'L' || type === 'x') {
          longNext = type === 'L' ? 'name' : 'pax'
          longSize = size
          if (size > 1024 * 1024) { ended = 'unreadable'; stream.destroy(); return ended }
          continue
        }
        const prefix = cString(h, 345, 155)
        const short = cString(h, 0, 100)
        const name = longName ?? (prefix ? `${prefix}/${short}` : short)
        longName = null
        if (onName(name)) { ended = 'stopped'; stream.destroy(); return ended }
        skip = Math.ceil(size / 512) * 512
      }
    }
    return ended ?? 'done'
  } catch {
    return ended ?? 'unreadable'
  } finally {
    clearTimeout(timer)
  }
}

function paxPath(text: string): string | null {
  for (const line of text.split('\n')) {
    const m = /^\d+ path=(.*)$/.exec(line)
    if (m) return m[1]!
  }
  return null
}

/** A zip's names from its central directory (the end record is in the last 64 KB). */
async function scanZip(file: string, onName: (name: string) => boolean): Promise<ScanEnd> {
  const fh = await fsp.open(file, 'r')
  try {
    const { size } = await fh.stat()
    const tailLen = Math.min(size, 65_557)
    const tail = Buffer.alloc(tailLen)
    await fh.read(tail, 0, tailLen, size - tailLen)
    let eocd = -1
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    }
    if (eocd < 0) return 'unreadable'
    const count = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    // zip64 (over 65,535 entries or 4 GB): its records are not read here.
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return 'unreadable'
    if (cdOffset + cdSize > size) return 'unreadable'
    const cd = Buffer.alloc(cdSize)
    await fh.read(cd, 0, cdSize, cdOffset)
    let at = 0
    for (let n = 0; n < count; n++) {
      if (at + 46 > cd.length || cd.readUInt32LE(at) !== 0x02014b50) return 'unreadable'
      const nameLen = cd.readUInt16LE(at + 28)
      const extraLen = cd.readUInt16LE(at + 30)
      const commentLen = cd.readUInt16LE(at + 32)
      const name = cd.toString('utf8', at + 46, at + 46 + nameLen)
      if (onName(name)) return 'stopped'
      at += 46 + nameLen + extraLen + commentLen
    }
    return 'done'
  } finally {
    await fh.close()
  }
}

/** The first `max` bytes of a gzip's content (a compressed single file), or null when it is no gzip. */
export async function gunzipHead(file: string, max: number): Promise<Buffer | null> {
  const raw = createReadStream(file, { highWaterMark: 256 * 1024 })
  const gz = raw.pipe(zlib.createGunzip())
  raw.on('error', () => gz.destroy())
  const parts: Buffer[] = []
  let got = 0
  try {
    for await (const chunk of gz as AsyncIterable<Buffer>) {
      parts.push(chunk); got += chunk.length
      if (got >= max) break
    }
  } catch {
    if (!got) return null
  } finally {
    gz.destroy(); raw.destroy()
  }
  return Buffer.concat(parts).subarray(0, max)
}
