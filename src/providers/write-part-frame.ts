/**
 * 'fs-write-part-raw-v1': one fs.writePart part as ONE binary WebSocket frame, its bytes raw
 * instead of base64 in JSON (a third fewer bytes on the link: the standby copy's chunks,
 * core/standby/remote-transport.ts). Shared by both ends: DaemonConnection builds the frame, the
 * daemon's door (daemon-door.ts) and its runtime (daemon-standalone.ts) read it.
 *
 *   'WP01' (4 bytes) | header length H (uint32, big-endian) | header (H bytes of JSON) | the part
 *
 * The header is the fs.writePart command without `data`, plus `len`, the part's byte count:
 * `{id, cmd: 'fs.writePart', path, offset, final?, size?, sha256?, traceId?, len}`. The reply is
 * the usual JSON text frame, matched by `id`. Only a plain (not `private`) fs.writePart rides it.
 *
 * Decoding trusts nothing and never throws: a frame that is short, whose header length or `len`
 * is out of range or does not match the bytes, whose header is not a JSON object, or that names
 * another command, is an error answered to the header's `id` when one could be read (else null).
 * The size checks run before the part's bytes are copied.
 *
 * A daemon from before this capability reads a binary frame as text and answers "invalid JSON"
 * with id null ('W' starts no JSON value), writing nothing; the sender never sends it one
 * (it asks the hello's capabilities first).
 */

export const WRITE_PART_RAW_CAPABILITY = 'fs-write-part-raw-v1'

/** The frame's first four bytes: 'WP01'. */
const MAGIC = [0x57, 0x50, 0x30, 0x31]
const PREFIX_BYTES = 8
/** The longest header: a path, a sha and a few numbers fit many times over. */
export const WRITE_PART_HEADER_MAX_BYTES = 64 * 1024
/** The most one part carries: transfer-core.ts MAX_PART_BYTES (tests/providers/write-part-frame.test.ts holds them equal). */
export const WRITE_PART_MAX_BYTES = 4 * 1024 * 1024

/** Whether `b` is a write-part frame (its magic); the door hands only these to the runtime as bytes. */
export function isWritePartFrame(b: Uint8Array): boolean {
  return b.length >= MAGIC.length && b[0] === MAGIC[0] && b[1] === MAGIC[1] && b[2] === MAGIC[2] && b[3] === MAGIC[3]
}

/** The frame of one part: `head` is the command without `data`. */
export function encodeWritePartFrame(head: Record<string, unknown>, data: Uint8Array): Buffer {
  if ('data' in head) throw new Error('a write-part frame header carries no data field')
  const h = Buffer.from(JSON.stringify({ ...head, len: data.length }), 'utf8')
  const out = Buffer.allocUnsafe(PREFIX_BYTES + h.length + data.length)
  for (let i = 0; i < MAGIC.length; i++) out[i] = MAGIC[i]!
  out.writeUInt32BE(h.length, 4)
  h.copy(out, PREFIX_BYTES)
  out.set(data, PREFIX_BYTES + h.length)
  return out
}

export type DecodedWritePart = { frame: Record<string, unknown> } | { id: number | null; error: string }

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)

/** The command a write-part frame carries (its `data` a copy of the part), or why it is refused. Never throws. */
export function decodeWritePartFrame(b: Uint8Array): DecodedWritePart {
  let id: number | null = null
  const refuse = (why: string): DecodedWritePart => ({ id, error: 'binary frame refused: ' + why })
  try {
    if (!isWritePartFrame(b)) return refuse('not a write-part frame')
    if (b.length < PREFIX_BYTES) return refuse('truncated before its header length')
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
    const hlen = view.getUint32(4, false)
    if (hlen === 0 || hlen > WRITE_PART_HEADER_MAX_BYTES) return refuse('header length ' + hlen + ' is out of range (1 to ' + WRITE_PART_HEADER_MAX_BYTES + ')')
    if (PREFIX_BYTES + hlen > b.length) return refuse('truncated inside its header')
    let head: unknown
    try {
      head = JSON.parse(Buffer.from(b.buffer, b.byteOffset + PREFIX_BYTES, hlen).toString('utf8'))
    } catch {
      return refuse('the header is not valid JSON')
    }
    if (!head || typeof head !== 'object' || Array.isArray(head)) return refuse('the header is not a JSON object')
    const h = head as Record<string, unknown>
    if (isInt(h.id)) id = h.id
    else return refuse('the header has no integer id')
    if (h.cmd !== 'fs.writePart') return refuse('a binary frame carries fs.writePart only')
    if (h.private === true) return refuse('a private write goes as text')
    if ('data' in h) return refuse('the header carries a data field')
    const len = h.len
    if (!isInt(len) || len < 0 || len > WRITE_PART_MAX_BYTES) return refuse('len must be an integer from 0 to ' + WRITE_PART_MAX_BYTES)
    const rest = b.length - PREFIX_BYTES - hlen
    if (rest !== len) return refuse(rest < len ? 'truncated: ' + rest + ' of ' + len + ' part bytes' : rest + ' part bytes, the header says ' + len)
    const { len: _len, ...cmd } = h
    // A copy: the socket's message buffer is not ours to keep.
    return { frame: { ...cmd, data: Buffer.from(b.subarray(PREFIX_BYTES + hlen)) } }
  } catch (err) {
    return refuse('unreadable (' + (err instanceof Error ? err.message : String(err)) + ')')
  }
}
