/**
 * The entry names of an archive on this machine, read as a stream: a tar (plain or gzip) by its
 * 512-byte headers (the header fields of src/lib/tar.ts), a zip by its central directory. Only names
 * are read; file contents are streamed past (tar) or never read (zip). Used by host_copy's user-data
 * gate (user-data-copy.ts) to see whether an archive holds a Walnut data home or a transcript.
 *
 * All I/O is async and streamed (gunzip runs on the thread pool), so a 2 GB archive never holds
 * the event loop; `deadlineMs` bounds the whole read, and every stream is closed on every exit.
 */
import { createReadStream } from 'node:fs'
import fsp from 'node:fs/promises'
import zlib from 'node:zlib'
import { checksumOk, field, octal } from '../../lib/tar.js'

export type ArchiveKind = 'tar' | 'gzip' | 'zip'
/** Compressed or archive formats whose names this reader cannot list. */
export type OpaqueKind = 'xz' | 'zstd' | 'bzip2' | '7z' | 'rar'

/** What the first bytes of a file say it is: an archive this reads, one it cannot, or null. */
export function archiveKind(head: Buffer): ArchiveKind | OpaqueKind | null {
  const b = head
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05) && (b[3] === 0x04 || b[3] === 0x06)) return 'zip'
  if (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) return 'gzip'
  if (b.length >= 6 && b[0] === 0xfd && b.toString('latin1', 1, 6) === '7zXZ\u0000') return 'xz'
  if (b.length >= 4 && b.readUInt32LE(0) === 0xfd2fb528) return 'zstd'
  if (b.length >= 4 && b.toString('latin1', 0, 3) === 'BZh' && b[3]! >= 0x31 && b[3]! <= 0x39) return 'bzip2'
  if (b.length >= 6 && b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c) return '7z'
  if (b.length >= 4 && b.toString('latin1', 0, 4) === 'Rar!') return 'rar'
  if (b.length >= 512 && checksumOk(b.subarray(0, 512))) return 'tar'
  return null
}

export function isOpaque(kind: string | null): kind is OpaqueKind {
  return kind === 'xz' || kind === 'zstd' || kind === 'bzip2' || kind === '7z' || kind === 'rar'
}

export type ScanEnd = 'done' | 'stopped' | 'timeout' | 'unreadable'

/**
 * Calls `onName` with each entry path until it returns true (stopped), the archive ends (done),
 * the deadline passes (timeout) or the bytes stop making sense (unreadable). `gzip` is a tar.gz.
 */
export async function scanArchiveNames(file: string, kind: ArchiveKind, onName: (name: string) => boolean, deadlineMs: number): Promise<ScanEnd> {
  if (kind === 'zip') return scanZip(file, onName)
  const raw = createReadStream(file, { highWaterMark: 1024 * 1024 })
  const stream = kind === 'tar' ? raw : raw.pipe(zlib.createGunzip())
  raw.on('error', (e) => stream.destroy(e))
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; stream.destroy() }, deadlineMs)
  let pending: Buffer = Buffer.alloc(0)
  let skip = 0
  let longName: string | null = null
  let meta: { type: 'L' | 'x'; size: number } | null = null
  let zeros = 0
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
        if (meta) {
          // The data of a GNU long name or a pax header: the next entry's real name.
          const padded = Math.ceil(meta.size / 512) * 512
          if (buf.length - at < padded) { pending = buf.subarray(at); break }
          const body = buf.subarray(at, at + meta.size)
          longName = meta.type === 'L' ? field(body, 0, body.length) : paxPath(body.toString('utf8'))
          at += padded; meta = null
          continue
        }
        if (buf.length - at < 512) { pending = buf.subarray(at); break }
        const h = buf.subarray(at, at + 512)
        at += 512
        if (h.every((x) => x === 0)) {
          // Two zero blocks end a tar; anything after them (padding, appended bytes) is no entry.
          if (++zeros >= 2) return 'done'
          continue
        }
        zeros = 0
        if (!checksumOk(h)) return 'unreadable'
        const size = octal(h, 124, 12)
        if (!Number.isSafeInteger(size) || size < 0) return 'unreadable'
        const type = String.fromCharCode(h[156]!)
        if (type === 'L' || type === 'x') {
          if (size > 1024 * 1024) return 'unreadable'
          meta = { type, size }
          continue
        }
        const prefix = field(h, 345, 155)
        const short = field(h, 0, 100)
        const name = longName ?? (prefix ? `${prefix}/${short}` : short)
        longName = null
        if (onName(name)) return 'stopped'
        skip = Math.ceil(size / 512) * 512
      }
    }
    return timedOut ? 'timeout' : 'done'
  } catch {
    return timedOut ? 'timeout' : 'unreadable'
  } finally {
    clearTimeout(timer)
    // Both streams: destroying the gunzip alone left the file open (one descriptor per refused scan).
    stream.destroy()
    raw.destroy()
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

/** The first `max` bytes of a gzip's content, or null when it is no gzip. */
export async function gunzipHead(file: string, max: number): Promise<Buffer | null> {
  const raw = createReadStream(file, { highWaterMark: 256 * 1024 })
  const gz = raw.pipe(zlib.createGunzip())
  raw.on('error', (e) => gz.destroy(e))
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
