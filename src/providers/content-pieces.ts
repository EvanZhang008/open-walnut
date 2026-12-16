/**
 * A daemon update's upload as pieces cut where the bytes themselves say (content-defined
 * chunking), each piece its own gzip member named by its sha256, so a host keeps what it already
 * holds across builds, not only across tries of one build.
 *
 * 2026-12-10: a host network machine's update sent a 36 MB delta (48 MB of base64 on the link) per
 * try. Its chunks were 256 KB slices of ONE gzip stream, kept on the host by index and checked by
 * sha256, so a try of the same build sent nothing again; but the Mac deploys every 20 to 60
 * minutes, and a new build's gzip stream differs from its first changed byte on, so a try cut by
 * the Mac's restart sent the whole delta again with the next build. Measured on that host's last
 * builds (0 of 62 MB of changed blocks the same at their offsets between two builds 35 to 60
 * minutes apart): pieces cut by content keep 37% of those bytes at 256 KB pieces, 54% at 64 KB, 68%
 * at 16 KB, 73% at 4 KB. PIECE_RULES takes 32 KB: about 60%, with a few thousand files at most.
 *
 * The cut is a gear hash (a 32-bit rolling hash of the last 32 bytes): a piece ends after at least
 * `minBytes` where the hash's low bits are all zero, and at `maxBytes` at the latest, so an insert
 * moves only the cuts near it. Each piece is gzipped alone (`gzip -dc` reads members one after
 * another as one stream, on every gzip), so its bytes depend on its content only.
 */
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { promisify } from 'node:util'

export interface PieceRules {
  minBytes: number
  /** A power of two: the hash's low log2(avgBytes) bits decide a cut. */
  avgBytes: number
  maxBytes: number
}

export const PIECE_RULES: PieceRules = { minBytes: 8 * 1024, avgBytes: 32 * 1024, maxBytes: 128 * 1024 }

/** The gear table: fixed, so every build of this server cuts the same bytes the same way. */
const GEAR = (() => {
  const table = new Uint32Array(256)
  let s = 0x9e3779b9
  for (let i = 0; i < 256; i++) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5
    table[i] = s >>> 0
  }
  return table
})()

/**
 * Where the piece starting at `start` of `buf` ends: the index after its last byte, or -1 when
 * `buf` ends first (more bytes decide it). `final`: no more bytes come, so the rest is a piece.
 */
export function pieceEnd(buf: Uint8Array, start: number, rules: PieceRules = PIECE_RULES, final = false): number {
  const mask = rules.avgBytes - 1
  const limit = start + rules.maxBytes
  const end = Math.min(buf.length, limit)
  let h = 0
  for (let i = start + rules.minBytes; i < end; i++) {
    h = ((h << 1) + GEAR[buf[i]!]!) >>> 0
    if ((h & mask) === 0) return i + 1
  }
  if (limit <= buf.length) return limit
  return final && start < buf.length ? buf.length : -1
}

/**
 * Cuts a stream of bytes into pieces as they come: push() answers the pieces that ended, end() the
 * rest; the same cuts as pieceEnd over the whole stream, however the bytes arrive. The hash runs
 * across pushes, so nothing is held but views of what was pushed: a piece within one push is a view
 * of it, and only a piece that spans pushes is copied, once (`copied` hears its bytes). So the bytes
 * pushed must never change afterwards (a stream's chunks and fresh buffers; never a reused buffer).
 * 2026-12-16: the cutter joined what it held with each push and copied the unfinished piece out
 * every time, a few copies of every changed byte of a daemon update.
 */
export function createPieceCutter(rules: PieceRules = PIECE_RULES, copied?: (bytes: number) => void): { push(data: Buffer): Buffer[]; end(): Buffer[] } {
  const mask = rules.avgBytes - 1
  const { minBytes, maxBytes } = rules
  /** The unfinished piece: views of the pushed buffers, its length, and its hash so far. */
  let parts: Buffer[] = []
  let length = 0
  let h = 0
  const close = (): Buffer => {
    let piece: Buffer
    if (parts.length === 1) piece = parts[0]!
    else { piece = Buffer.concat(parts, length); copied?.(length) }
    parts = []
    length = 0
    h = 0
    return piece
  }
  return {
    push(data) {
      const out: Buffer[] = []
      let from = 0
      let i = 0
      while (i < data.length) {
        // The index of byte i in the unfinished piece.
        const k = length + (i - from)
        // Before minBytes no byte can end a piece (unless maxBytes comes first): skip to it.
        if (k < minBytes && k + 1 < maxBytes) { i += Math.min(minBytes - k, maxBytes - 1 - k, data.length - i); continue }
        let cut = k + 1 >= maxBytes
        if (k >= minBytes) {
          h = ((h << 1) + GEAR[data[i]!]!) >>> 0
          if ((h & mask) === 0) cut = true
        }
        i++
        if (cut) {
          parts.push(data.subarray(from, i))
          length += i - from
          from = i
          out.push(close())
        }
      }
      if (from < data.length) { parts.push(data.subarray(from)); length += data.length - from }
      return out
    },
    end() { return length > 0 ? [close()] : [] },
  }
}

const gzipAsync = promisify(zlib.gzip)

/** One piece as it goes up: its gzip member and the name the host keeps it under. */
export interface NamedPiece { name: string; gz: Buffer }

/** A piece's file name: `p_` and the sha256 of its gzip member, so a file of that name holds exactly those bytes. */
export const PIECE_NAME = /^p_[0-9a-f]{64}$/

/** Gzip a raw piece alone (on the thread pool) and name it. */
export async function namePiece(raw: Buffer): Promise<NamedPiece> {
  const gz = await gzipAsync(raw)
  return { name: `p_${crypto.createHash('sha256').update(gz).digest('hex')}`, gz }
}

/**
 * Names pieces in the order they are added, `concurrency` gzips at a time on the thread pool (1100
 * at once held hundreds of deflate states and the whole pool, which every file read of the process
 * shares). `backlogBytes`: raw bytes added and not gzipped yet, for the producer to pause on;
 * `onLow` runs whenever the backlog falls to `lowBytes`. `done()` answers every piece once all are named.
 * `cancel()` drops the pieces not started yet (a plan given up): `done()` then waits only for those
 * already gzipping. The first failure stops it the same way.
 */
export function createPieceNamer(o: { concurrency?: number; lowBytes?: number; onLow?: () => void } = {}): {
  add(raw: Buffer): void; readonly backlogBytes: number; done(): Promise<NamedPiece[]>; cancel(): void
} {
  const out: Array<NamedPiece | undefined> = []
  const queue: Array<{ at: number; raw: Buffer }> = []
  let backlog = 0, running = 0, failed: unknown = null
  let finish: (() => void) | null = null
  const pump = (): void => {
    while (running < (o.concurrency ?? 2) && queue.length > 0) {
      const { at, raw } = queue.shift()!
      running++
      void namePiece(raw).then((p) => { out[at] = p }, (e: unknown) => { failed ??= e; drop() }).finally(() => {
        running--
        backlog -= raw.length
        if (backlog <= (o.lowBytes ?? 0)) o.onLow?.()
        pump()
        if (running === 0 && queue.length === 0) finish?.()
      })
    }
  }
  const drop = (): void => { for (const q of queue.splice(0)) backlog -= q.raw.length }
  return {
    add(raw) { out.push(undefined); queue.push({ at: out.length - 1, raw }); backlog += raw.length; if (failed) drop(); else pump() },
    cancel() { failed ??= new Error('the pieces were given up'); drop() },
    get backlogBytes() { return backlog },
    async done() {
      if (running > 0 || queue.length > 0) await new Promise<void>((resolve) => { finish = resolve })
      if (failed) throw failed
      return out as NamedPiece[]
    },
  }
}

/**
 * The sha256 of the pieces' gzip members one after another: what the host's concatenation must
 * hash to. A turn every few pieces, so a 36 MB delta never holds the event loop.
 */
export async function piecesSha256(pieces: readonly NamedPiece[]): Promise<string> {
  const h = crypto.createHash('sha256')
  for (let i = 0; i < pieces.length; i++) {
    h.update(pieces[i]!.gz)
    if (i % 32 === 31) await new Promise((resolve) => setImmediate(resolve))
  }
  return h.digest('hex')
}
