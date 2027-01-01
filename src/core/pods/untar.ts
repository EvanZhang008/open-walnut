/**
 * The regular files of a tar made by GNU tar (bucket-scripts.ts), written under a folder of this machine. The
 * archive comes from a pod, whose agents can put anything in it: so never a link, whose target would be read here
 * as a file of the pod's, and never a name that leaves the folder. What is not a plain file is left out.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { noteDiskWrite } from '../observability/disk-writes.js'

const BLOCK = 512
/** A long name or a pax header: more than this is no name. */
const META_MAX = 64 * 1024
/** A name makes at most this many folders: each costs the disk as a small file does, and none is counted. */
const DEPTH_MAX = 32
const TOO_MUCH = 'the copy holds more than is taken here'

/** `name` as a path under the folder, or null when it is none. */
export function plainPath(name: string): string | null {
  const p = path.posix.normalize(name)
  return !name || name.includes('\0') || path.posix.isAbsolute(p) || p === '.' || p === '..' || p.startsWith('../') || p.endsWith('/') || p.split('/').length > DEPTH_MAX ? null : p
}

const text = (b: Buffer) => { const end = b.indexOf(0); return b.toString('utf8', 0, end < 0 ? b.length : end) }
function sizeOf(h: Buffer): number {
  const f = h.subarray(124, 136)
  // Too large for octal digits: the bytes of a number, as GNU tar writes it.
  return sizeIs(f[0] & 0x80 ? f.subarray(4).reduce((v, x) => v * 256 + x, 0) : parseInt(text(f).trim() || '0', 8))
}
function sizeIs(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('the copy is not a tar this can read')
  return n
}
function pax(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  for (let at = 0; at < b.length;) {
    const sp = b.indexOf(0x20, at)
    const len = Number(b.toString('latin1', at, sp))
    if (sp < 0 || !Number.isInteger(len) || len <= sp - at) break
    const rec = b.toString('utf8', sp + 1, at + len - 1)
    const eq = rec.indexOf('=')
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    at += len
  }
  return out
}

/** The most of an archive that is read, written, and the files of it: past one of them it is refused. */
export interface Limits { read: number; wrote: number; files: number }

/** Unpack `from` into `to`; `where` says which path each file goes to, null: left out. The paths written, each with its size. */
export async function untar(from: AsyncIterable<Buffer>, to: string, max: Limits, where: (name: string) => string | null = (n) => n, mtime?: Date): Promise<Map<string, number>> {
  const wrote = new Map<string, number>()
  const it = from[Symbol.asyncIterator]()
  let buf: Buffer = Buffer.alloc(0)
  let read = 0
  let written = 0
  /** The next bytes, at most `n` of them and at least one; null at the end. */
  const some = async (n: number): Promise<Buffer | null> => {
    while (!buf.length) {
      const r = await it.next()
      if (r.done) return null
      buf = Buffer.from(r.value)
      if ((read += buf.length) > max.read) throw new Error(TOO_MUCH)
    }
    const got = buf.subarray(0, n)
    buf = buf.subarray(got.length)
    return got
  }
  const exactly = async (n: number): Promise<Buffer | null> => {
    const parts: Buffer[] = []
    for (let left = n; left > 0;) { const b = await some(left); if (!b) { if (!parts.length) return null; throw new Error('the copy ends in the middle of a file') } parts.push(b); left -= b.length }
    return Buffer.concat(parts)
  }
  let long: string | undefined
  let more: Record<string, string> = {}
  for (;;) {
    const h = await exactly(BLOCK)
    if (!h) throw new Error('the copy ends before its end mark')
    if (h.every((x) => x === 0)) break
    const sum = h.reduce((n, x, i) => n + (i >= 148 && i < 156 ? 32 : x), 0)
    if (sum !== parseInt(text(h.subarray(148, 156)).trim(), 8)) throw new Error('the copy is not a tar this can read')
    const type = String.fromCharCode(h[156] || 48)
    const size = more.size ? sizeIs(Number(more.size)) : sizeOf(h)
    const pad = (BLOCK - (size % BLOCK)) % BLOCK
    if (type === 'L' || type === 'x' || type === 'K' || type === 'g') {
      if (size > META_MAX) throw new Error('the copy is not a tar this can read')
      const body = size ? (await exactly(size + pad))!.subarray(0, size) : Buffer.alloc(0)
      if (type === 'L') long = text(body)
      if (type === 'x') more = pax(body)
      continue
    }
    const prefix = h.toString('latin1', 257, 262) === 'ustar' && h[263] === 0x30 ? text(h.subarray(345, 500)) : ''
    const name = more.path ?? long ?? (prefix ? `${prefix}/` : '') + text(h.subarray(0, 100))
    long = undefined
    more = {}
    const plain = type === '0' || type === '7' ? plainPath(name) : null
    const as = plain === null ? null : where(plain)
    const safe = as === null ? null : plainPath(as)
    let fh: fsp.FileHandle | undefined
    if (safe !== null) {
      if (wrote.size >= max.files || (written += size) > max.wrote) throw new Error(TOO_MUCH)
      await fsp.mkdir(path.join(to, path.posix.dirname(safe)), { recursive: true, mode: 0o700 })
      fh = await fsp.open(path.join(to, safe), 'w', 0o600)
    }
    try {
      for (let left = size; left > 0;) { const b = await some(left); if (!b) throw new Error('the copy ends in the middle of a file'); if (fh) await fh.writeFile(b); left -= b.length }
      if (fh && mtime) await fh.utimes(mtime, mtime)
    } finally { await fh?.close() }
    if (safe !== null) { noteDiskWrite(path.join(to, safe), size); wrote.set(safe, size) }
    if (pad) await exactly(pad)
  }
  // What follows the end mark is read too: whoever checks the bytes' hash needs all of them.
  while (await some(1 << 20));
  return wrote
}

/** Passes the bytes on and hashes them. */
export function hashing(from: AsyncIterable<Buffer | Uint8Array>, max: number): { bytes: AsyncIterable<Buffer>; sha256(): string; size(): number } {
  const h = crypto.createHash('sha256')
  let n = 0
  return {
    bytes: (async function* () { for await (const b of from) { if ((n += b.length) > max) throw new Error(TOO_MUCH); h.update(b); yield Buffer.from(b) } })(),
    sha256: () => h.digest('hex'), size: () => n,
  }
}
