/**
 * 'frame-chunks-v1': one big message to a host's daemon written as a run of small binary frames,
 * so a frame written after it waits behind one chunk instead of behind the whole message.
 * Shared by both ends: DaemonConnection cuts a message on the bulk channel's own paced connection
 * (paced-chunk-send.ts), the daemon's door (daemon-door.ts) puts it back together and hands the
 * runtime the message as if it had come in one frame.
 *
 * Why (2026-12-10, 19:57Z, a real wake): the picture manifest (attachments.sync, 3777 entries,
 * about 1.15 MB of JSON in one frame) went onto a dev host's paced bulk connection at 21.8 KB/s
 * and took 54 s to go up. A frame is one run of bytes on the stream, so every relay answer written
 * behind it waited for all of it: two new sessions' tool lists (88 KB, callers waiting 20 s) were
 * judged late and answered with an error, and those sessions had no Walnut tools for a minute.
 *
 *   'FC01' (4 bytes) | key (uint32 BE) | index (uint32 BE) | count (uint32 BE) | flags (1 byte) | bytes
 *
 * `key` is the message's command id (the daemon answers a chunk it refuses to that id), `index`
 * runs 0..count-1 in order on one socket (a WebSocket keeps order), `flags` bit 0 says the message
 * was a binary frame (a write-part frame, write-part-frame.ts) rather than JSON text, bit 1 that
 * the sender gave the message up (an abort: its bytes are dropped, nothing is answered). A message
 * comes back only once its last chunk came. Nothing here trusts the sender: a chunk out of order,
 * a count that changes, a message over the frame cap, or more open messages than a socket may
 * hold is refused (answered by key, once: its later chunks are dropped quietly) and its bytes
 * dropped. Self-contained (no imports): the daemon's build carries this file as it is.
 *
 * A daemon from before this capability reads a binary frame it does not know as text and answers
 * "invalid JSON" with id null, running nothing; the sender never sends it one (it asks the hello's
 * capabilities first).
 */

export const FRAME_CHUNKS_CAPABILITY = 'frame-chunks-v1'

const MAGIC = [0x46, 0x43, 0x30, 0x31] // 'FC01'
export const FRAME_CHUNK_HEADER_BYTES = 17
/** The most one message may carry once put back together: the daemon's frame cap (daemon-frame-cap.ts, held equal by a test). */
export const FRAME_CHUNKS_MAX_MESSAGE_BYTES = 16 * 1024 * 1024
/** Messages one socket may have open at once; one more refuses the oldest. */
export const FRAME_CHUNKS_MAX_OPEN = 8
const MAX_COUNT = 1 << 20
const FLAG_BINARY = 1
const FLAG_ABORT = 2
/** Keys refused lately, whose later chunks are dropped without another answer. */
const DEAD_KEYS_MAX = 64

/** Whether `b` is a chunk frame (its magic). */
export function isChunkFrame(b: Uint8Array): boolean {
  return b.length >= MAGIC.length && b[0] === MAGIC[0] && b[1] === MAGIC[1] && b[2] === MAGIC[2] && b[3] === MAGIC[3]
}

/** `message` cut into chunk frames of at most `chunkBytes` of its bytes each, keyed by `key` (its command id): built one at a time. */
export function frameChunks(message: string | Uint8Array, key: number, chunkBytes: number): { count: number; at(i: number): Buffer } {
  if (!Number.isSafeInteger(key) || key < 0 || key > 0xffffffff) throw new Error('a chunk key is a uint32 (the command id)')
  const bytes = typeof message === 'string' ? Buffer.from(message, 'utf8') : Buffer.from(message.buffer, message.byteOffset, message.byteLength)
  const size = Math.max(1, Math.floor(chunkBytes))
  const count = Math.max(1, Math.ceil(bytes.length / size))
  if (count > MAX_COUNT) throw new Error(`a message of ${bytes.length} bytes in chunks of ${size} makes more than ${MAX_COUNT} chunks`)
  const flags = typeof message === 'string' ? 0 : FLAG_BINARY
  return {
    count,
    at(i: number): Buffer {
      const piece = bytes.subarray(i * size, Math.min(bytes.length, (i + 1) * size))
      const frame = Buffer.allocUnsafe(FRAME_CHUNK_HEADER_BYTES + piece.length)
      for (let m = 0; m < MAGIC.length; m++) frame[m] = MAGIC[m]!
      frame.writeUInt32BE(key, 4)
      frame.writeUInt32BE(i, 8)
      frame.writeUInt32BE(count, 12)
      frame[16] = flags
      piece.copy(frame, FRAME_CHUNK_HEADER_BYTES)
      return frame
    },
  }
}

/** The frame that gives up the message `key` whose chunks stopped: the daemon drops what it holds of it. */
export function abortChunkFrame(key: number): Buffer {
  const frame = Buffer.alloc(FRAME_CHUNK_HEADER_BYTES)
  for (let m = 0; m < MAGIC.length; m++) frame[m] = MAGIC[m]!
  frame.writeUInt32BE(key, 4)
  frame.writeUInt32BE(0, 8)
  frame.writeUInt32BE(1, 12)
  frame[16] = FLAG_ABORT
  return frame
}

/** Every chunk frame of `message` at once (tests, small messages). */
export function encodeFrameChunks(message: string | Uint8Array, key: number, chunkBytes: number): Buffer[] {
  const c = frameChunks(message, key, chunkBytes)
  return Array.from({ length: c.count }, (_, i) => c.at(i))
}

/** What one chunk did: more to come, a whole message, or a refusal (its key, when one could be read). */
export type ChunkTake =
  | { kind: 'partial' }
  /** An abort, or a later chunk of a message already refused: nothing to answer. */
  | { kind: 'dropped' }
  | { kind: 'message'; key: number; binary: boolean; bytes: Buffer }
  | { kind: 'refused'; key: number | null; error: string }

interface Open { count: number; flags: number; next: number; size: number; parts: Buffer[] }

/** One socket's messages being put back together. Never throws. */
export class FrameChunkAssembler {
  private readonly open = new Map<number, Open>()
  private readonly dead = new Set<number>()
  /** Refusals of messages pushed out by a newer one (more than FRAME_CHUNKS_MAX_OPEN open): answer each by key. */
  readonly evicted: number[] = []

  constructor(private readonly maxBytes = FRAME_CHUNKS_MAX_MESSAGE_BYTES, private readonly maxOpen = FRAME_CHUNKS_MAX_OPEN) {}

  /** Messages still waiting for chunks. */
  get pending(): number { return this.open.size }

  take(b: Uint8Array): ChunkTake {
    if (!isChunkFrame(b)) return { kind: 'refused', key: null, error: 'chunk refused: not a chunk frame' }
    if (b.length < FRAME_CHUNK_HEADER_BYTES) return { kind: 'refused', key: null, error: 'chunk refused: truncated inside its header' }
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
    const key = view.getUint32(4, false)
    const index = view.getUint32(8, false)
    const count = view.getUint32(12, false)
    const flags = b[16]!
    const refuse = (why: string): ChunkTake => {
      this.open.delete(key)
      this.dead.add(key)
      if (this.dead.size > DEAD_KEYS_MAX) this.dead.delete(this.dead.values().next().value as number)
      return { kind: 'refused', key, error: 'chunk refused: ' + why }
    }
    if (flags === FLAG_ABORT) { this.open.delete(key); this.dead.delete(key); return { kind: 'dropped' } }
    if (index !== 0 && this.dead.has(key)) return { kind: 'dropped' }
    this.dead.delete(key)
    if (count === 0 || count > MAX_COUNT) return refuse(`count ${count} is out of range (1 to ${MAX_COUNT})`)
    if ((flags & ~FLAG_BINARY) !== 0) return refuse(`unknown flags ${flags}`)
    const piece = Buffer.from(b.subarray(FRAME_CHUNK_HEADER_BYTES))
    let m = this.open.get(key)
    if (index === 0) {
      // A key starts over (a sender never reuses one; a resend is a new command id): the old one goes.
      this.open.delete(key)
      m = { count, flags, next: 0, size: 0, parts: [] }
      this.open.set(key, m)
      while (this.open.size > this.maxOpen) {
        const oldest = this.open.keys().next().value as number
        this.open.delete(oldest)
        this.evicted.push(oldest)
        // Answered once (by evicted): its later chunks are dropped quietly.
        this.dead.add(oldest)
        if (this.dead.size > DEAD_KEYS_MAX) this.dead.delete(this.dead.values().next().value as number)
      }
    }
    if (!m) return refuse(`chunk ${index} of a message whose first chunk never came`)
    if (index !== m.next) return refuse(`chunk ${index} came where ${m.next} was next`)
    if (count !== m.count || flags !== m.flags) return refuse('a chunk changed its message\'s count or kind')
    m.size += piece.length
    if (m.size > this.maxBytes) return refuse(`the message passed the ${this.maxBytes} bytes one message may carry`)
    m.parts.push(piece)
    m.next++
    if (m.next < m.count) return { kind: 'partial' }
    this.open.delete(key)
    return { kind: 'message', key, binary: (m.flags & FLAG_BINARY) !== 0, bytes: Buffer.concat(m.parts, m.size) }
  }

  /** The socket closed: nothing open is kept. */
  clear(): void { this.open.clear(); this.dead.clear(); this.evicted.length = 0 }
}
