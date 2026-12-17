/**
 * What a gzip stream of an archived file already passed, kept in memory so a read that goes
 * back is answered without starting the stream over (transcript-read-through.ts).
 *
 * A gzip stream only reads forward. A reader that pages a large archived transcript from its
 * end toward its start asked, for every page, for a range before the one it just had, and
 * each started the decompression again at byte 0: 20 pages of a 50 MB transcript decompressed
 * it 20 times. The usual answer is an index of resume points into the compressed file itself
 * (a 32 KB window every few megabytes, as zlib's zran example keeps). node:zlib cannot build
 * one: it tells neither the bit a deflate block ends on nor lets a stream start at one.
 *
 * So the plain bytes themselves are kept, cut into segments of SEGMENT_BYTES and each packed
 * again on its own (deflate, fastest level), which any segment can be read back from alone:
 *  - a stream records only when it is asked to seek (a range that skips ahead of where it is,
 *    or one behind it that starts it over). One that walks a file from its start in order
 *    (the search index, a whole read) packs nothing;
 *  - the segment a stream stopped inside is kept as it is (`open`), so a range just behind
 *    the stream is answered too, and a whole one is readable plain while it is being packed;
 *  - all files together hold at most keepBytes; the segments used longest ago go first, so a
 *    file larger than that keeps the part being read, and going back past it costs one more
 *    pass, not one per page;
 *  - a file nobody read for IDLE_MS is forgotten.
 * The key names the archive's file and its content hash: another content is another key.
 */
import { deflateRaw, inflateRaw } from 'node:zlib'

const SEGMENT_BYTES = 1024 * 1024
const KEEP_BYTES = 32 * 1024 * 1024
const IDLE_MS = 5 * 60_000
/**
 * Segments being packed at once, over all streams: a stream waits when this many are. zlib packs
 * on the thread pool the file commands read on (4 threads unless told otherwise), so half of it.
 */
const PACK_AT_ONCE = 2
const packingNow = new Set<Promise<void>>()

let segmentBytes = SEGMENT_BYTES
let keepBytes = KEEP_BYTES

interface Segment { packed: Buffer; length: number; last: boolean }
/** The segment a stream is inside: its plain bytes so far. */
interface OpenSegment { index: number; chunks: Buffer[]; length: number }
interface SeekFile {
  /** By segment index, in order of last use (oldest first). */
  segments: Map<number, Segment>
  open: OpenSegment | null
  /** Whole segments still being packed, plain: readable meanwhile. */
  packing: Map<number, { plain: Buffer; last: boolean }>
  timer?: ReturnType<typeof setTimeout>
}

/** In order of last use (oldest first). */
const files = new Map<string, SeekFile>()
let held = 0
const counts = { segmentsPacked: 0, bytesUnpacked: 0, hits: 0 }
/** The segment unpacked last, plain: pages smaller than a segment read the same one several times. */
let hot: { packed: Buffer; plain: Buffer } | null = null

const pack = (plain: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => deflateRaw(plain, { level: 1 }, (err, out) => (err ? reject(err) : resolve(out))))
const unpack = (packed: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => inflateRaw(packed, (err, out) => (err ? reject(err) : resolve(out))))

function touch(key: string, create: boolean): SeekFile | null {
  let f = files.get(key)
  if (!f) {
    if (!create) return null
    f = { segments: new Map(), open: null, packing: new Map() }
  }
  clearTimeout(f.timer)
  f.timer = setTimeout(() => { if (files.get(key) === f) forget(key) }, IDLE_MS)
  f.timer.unref?.()
  files.delete(key)
  files.set(key, f)
  return f
}

function forget(key: string): void {
  const f = files.get(key)
  if (!f) return
  clearTimeout(f.timer)
  for (const s of f.segments.values()) held -= s.packed.length
  for (const s of f.packing.values()) held -= s.plain.length
  held -= f.open?.length ?? 0
  files.delete(key)
}

/** Down to keepBytes: the files used longest ago first, and in a file its segments used longest ago. */
function trim(): void {
  for (const [key, f] of files) {
    if (held <= keepBytes) return
    for (const [index, s] of f.segments) {
      if (held <= keepBytes) break
      f.segments.delete(index)
      held -= s.packed.length
    }
    // Nothing packed left to give: what it holds plain (the open segment, ones being packed) goes too.
    if (f.segments.size === 0 && held > keepBytes) forget(key)
  }
}

/**
 * Bytes [start, start + length) of the file `key` names from what is kept, or null when some of
 * them are not. Shorter than asked only at the file's end.
 */
export async function seekRead(key: string, start: number, length: number): Promise<Buffer | null> {
  if (length <= 0 || !files.has(key)) return null
  const f = touch(key, false)!
  const end = start + length
  const out: Buffer[] = []
  for (let index = Math.floor(start / segmentBytes); index * segmentBytes < end; index++) {
    const base = index * segmentBytes
    const kept = f.segments.get(index)
    const packing = f.packing.get(index)
    let plain: Buffer
    /** Whole and the file's last: shorter than a segment because the file ends there. */
    let last = false
    if (kept) {
      // Re-set: the map's order is by last use.
      f.segments.delete(index)
      f.segments.set(index, kept)
      if (hot?.packed === kept.packed) plain = hot.plain
      else {
        try { plain = await unpack(kept.packed) } catch { return null }
        counts.bytesUnpacked += plain.length
        hot = { packed: kept.packed, plain }
      }
      last = kept.last
    } else if (packing) {
      plain = packing.plain
      last = packing.last
    } else if (f.open && f.open.index === index) {
      plain = Buffer.concat(f.open.chunks, f.open.length)
    } else return null
    const from = Math.max(0, start - base)
    const to = Math.min(end - base, segmentBytes)
    // The segment a stream is still inside answers only what it has so far.
    if (to > plain.length && !last) return null
    if (from < plain.length) out.push(plain.subarray(from, Math.min(to, plain.length)))
    if (last) break
  }
  counts.hits++
  return Buffer.concat(out)
}

/**
 * Takes the plain bytes one stream gives, in order, and keeps them as segments. A stream that
 * began recording mid-file starts at the next segment's first byte.
 */
export class SeekRecorder {
  private cur: OpenSegment | null = null
  /** Plain offset of the next byte expected; -1 before the first. */
  private next = -1
  private readonly jobs = new Set<Promise<void>>()
  constructor(private readonly key: string) {}

  /** `bytes` are the file's plain bytes from offset `at`, following the ones given before. */
  async add(at: number, bytes: Buffer): Promise<void> {
    if (keepBytes <= 0) return
    if (at !== this.next) this.drop()
    this.next = at + bytes.length
    let rest = bytes
    let pos = at
    while (rest.length > 0) {
      if (!this.cur) {
        const skip = (segmentBytes - (pos % segmentBytes)) % segmentBytes
        if (skip >= rest.length) return
        rest = rest.subarray(skip)
        pos += skip
        this.cur = { index: pos / segmentBytes, chunks: [], length: 0 }
      }
      const take = Math.min(rest.length, segmentBytes - this.cur.length)
      this.grow(rest.subarray(0, take))
      rest = rest.subarray(take)
      pos += take
      if (this.cur.length === segmentBytes) await this.close(false)
    }
  }

  /** The stream reached the file's end: what is open is its last segment. */
  async end(): Promise<void> {
    if (this.cur && keepBytes > 0) await this.close(true)
    else if (this.next > 0 && this.next % segmentBytes === 0) {
      // The file ends on a segment's last byte: the segment before is its last.
      const f = files.get(this.key)
      const index = this.next / segmentBytes - 1
      const before = f?.segments.get(index) ?? f?.packing.get(index)
      if (before) before.last = true
    }
    this.next = -1
  }

  /** The stream starts over or goes away: what is open stays readable, and the next bytes begin anew. */
  drop(): void {
    this.cur = null
    this.next = -1
  }

  private grow(chunk: Buffer): void {
    const cur = this.cur!
    cur.chunks.push(chunk)
    cur.length += chunk.length
    const f = touch(this.key, true)!
    // Another stream of the same file may have left its own open segment here: this one replaces it.
    if (f.open !== cur) { held -= f.open?.length ?? 0; f.open = cur; held += cur.length - chunk.length }
    held += chunk.length
    if (held > keepBytes) trim()
  }

  /** The open segment is whole: it is packed off this loop, a few at once, and stays readable plain until it is. */
  private async close(last: boolean): Promise<void> {
    const cur = this.cur!
    this.cur = null
    const key = this.key
    const f = touch(key, true)!
    if (f.open === cur) { f.open = null; held -= cur.length }
    const kept = f.segments.get(cur.index)
    if (kept) {
      // Kept already (an earlier pass): it was just read again, so it is the newest.
      f.segments.delete(cur.index)
      f.segments.set(cur.index, kept)
      return
    }
    if (f.packing.has(cur.index)) return
    const entry = { plain: Buffer.concat(cur.chunks, cur.length), last }
    f.packing.set(cur.index, entry)
    held += entry.plain.length
    const job: Promise<void> = pack(entry.plain).then((packed) => {
      counts.segmentsPacked++
      const now = files.get(key)
      // Forgotten meanwhile (idle, the ceiling): nothing of it is kept.
      if (now?.packing.get(cur.index) !== entry) return
      now.packing.delete(cur.index)
      held -= entry.plain.length
      now.segments.set(cur.index, { packed, length: entry.plain.length, last: entry.last })
      held += packed.length
      trim()
    }, () => {
      const now = files.get(key)
      if (now?.packing.get(cur.index) === entry) { now.packing.delete(cur.index); held -= entry.plain.length }
    }).finally(() => { this.jobs.delete(job); packingNow.delete(job) })
    this.jobs.add(job)
    packingNow.add(job)
    while (packingNow.size >= PACK_AT_ONCE) await Promise.race(packingNow)
    if (held > keepBytes) trim()
  }

  /** Every segment this stream handed to be packed is packed: what is held is what is kept. */
  async settle(): Promise<void> {
    while (this.jobs.size > 0) await Promise.all(this.jobs)
  }
}

/** What is kept and what it cost, for a test and a measurement. */
export function seekStats(): { files: number; heldBytes: number; segmentsPacked: number; bytesUnpacked: number; hits: number } {
  return { files: files.size, heldBytes: held, ...counts }
}

/** Test seam: the most kept (0 keeps nothing, as before this store) and a segment's size. */
export function setSeekKeep(bytes: number, segment = SEGMENT_BYTES): void {
  keepBytes = bytes
  segmentBytes = segment
  if (held > keepBytes) trim()
}

/** Test seam: forget everything, back to the real sizes. */
export function resetSeekStore(): void {
  for (const key of [...files.keys()]) forget(key)
  held = 0
  hot = null
  keepBytes = KEEP_BYTES
  segmentBytes = SEGMENT_BYTES
  counts.segmentsPacked = 0; counts.bytesUnpacked = 0; counts.hits = 0
}
