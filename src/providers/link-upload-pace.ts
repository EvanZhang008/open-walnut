/**
 * A file written onto a host network machine over its link (fs.writePart) yields this Mac's uplink
 * to the host links, as every SSH upload does (upload-yield.ts): its bytes take the same one pace,
 * shared by every upload of this process, SSH and link alike.
 *
 * 2026-12-10: a dev host's Walnut server update went up its link as fs.writePart frames of 256 KB
 * (48 MB of base64 a try, at about 100 KB/s), on the bulk socket. That socket is a QUIC stream of
 * its own, so no command waited behind it inside walnut-net, but every frame it wrote went at once
 * into the one uplink queue the session socket's frames leave through: the host's history reads
 * took 8 to 9 s (4 to 6 s of it the link) while the upload ran, for the eight minutes it ran.
 *
 * So a part is written as slices of about LINK_SLICE_MS of the pace (fs.writePart's own offsets: the
 * host appends each slice to the part's staging file, and only the last one carries the part's
 * `final`, size and sha256), each slice only once the pace lets its bytes go. A frame of a person's
 * command then waits behind one slice at most, and the pace grows while the links stay quiet and
 * halves while their frames queue. A caller sees one answer: the last slice's, or the first refusal
 * (a `gap` names what the host holds, as a whole part's would). With no host link to yield to the
 * pace is off and a part goes whole, as before. WALNUT_UPLOAD_YIELD=0 turns this off with the rest.
 *
 * The pace is held while parts keep coming and LINK_LINGER_MS after the last, so a run of parts
 * keeps what it learned instead of starting low again at every part.
 */
import type { UploadPacer } from '../lib/upload-pacer.js'
import { sharedUploadYield, type UploadYield } from './upload-yield.js'

/** The smallest slice: one SSH upload slice of the pacer's (upload-yield.ts UPLOAD_SLICE_BYTES). */
export const LINK_SLICE_MIN_BYTES = 16 * 1024
/** The largest: a daemon frame's cap for an upload part (ssh-upload-budget.ts MAX_UPLOAD_FRAME_BYTES). */
export const LINK_SLICE_MAX_BYTES = 1024 * 1024
/** A slice is about this much time at the pace: what a frame written after it waits at most. */
export const LINK_SLICE_MS = 250
/** How long the shared pace stays up after the last slice. */
export const LINK_LINGER_MS = 15_000

/** The pace an upload of the link writes against: the shared pacer and its rate now (null: unpaced). */
export interface LinkPace { readonly pacer: UploadPacer; readonly rate: number | null }

/** The bytes one slice carries at `rate` bytes a second (null: unpaced, a whole part). */
export function linkSliceBytes(rate: number | null): number {
  if (rate === null) return LINK_SLICE_MAX_BYTES
  return Math.min(LINK_SLICE_MAX_BYTES, Math.max(LINK_SLICE_MIN_BYTES, Math.round(rate * LINK_SLICE_MS / 1000)))
}

let held: { flow: UploadYield; release(): void; users: number; timer: ReturnType<typeof setTimeout> | null } | null = null

/**
 * The shared pace (sharedUploadYield) for one part: `make` builds it when no upload of this
 * process holds it. Released LINK_LINGER_MS after the last part let it go.
 */
export function holdLinkPace(make: () => UploadYield): { pace: LinkPace; release(): void } {
  if (!held) held = { ...sharedUploadYield(make), users: 0, timer: null }
  const mine = held
  if (mine.timer) { clearTimeout(mine.timer); mine.timer = null }
  mine.users++
  let released = false
  return {
    pace: mine.flow,
    release() {
      if (released) return
      released = true
      if (--mine.users > 0) return
      mine.timer = setTimeout(() => {
        mine.timer = null
        if (mine.users > 0) return
        mine.release()
        if (held === mine) held = null
      }, LINK_LINGER_MS)
      ;(mine.timer as { unref?: () => void }).unref?.()
    },
  }
}

/** Tests: drop the held pace now. */
export function resetLinkPaceForTest(): void {
  if (!held) return
  if (held.timer) clearTimeout(held.timer)
  held.release()
  held = null
}

type Reply = Record<string, unknown>

/** A part's bytes, whichever way the caller gave them; null for any other shape (sent as it is). */
function partBytes(params: Record<string, unknown>): Buffer | null {
  const data = params.data
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(data)) return Buffer.from(data, 'base64')
  return null
}

/**
 * Write one fs.writePart part as paced slices through `send` (one try of the command each). A
 * private write (one shape only, transfer-core.ts) or a part of any other shape goes whole, after
 * its bytes were let through.
 */
export async function sendWritePartPaced(params: Record<string, unknown>, send: (params: Record<string, unknown>) => Promise<Reply>, pace: LinkPace): Promise<Reply> {
  const data = partBytes(params)
  const offset = params.offset
  if (!data || params.private === true || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    await pace.pacer.take(Math.max(1, data?.length ?? (typeof params.data === 'string' ? params.data.length : 1)))
    return send(params)
  }
  const { final: _final, sha256: _sha, ...middle } = params
  let at = 0
  let reply: Reply = {}
  do {
    const n = Math.min(linkSliceBytes(pace.rate), data.length - at)
    const last = at + n >= data.length
    const slice = data.subarray(at, at + n)
    await pace.pacer.take(Math.max(1, slice.length))
    // Only the last slice ends the part: its `final`, size and sha256 are the part's own.
    reply = await send(last ? { ...params, offset: offset + at, data: slice } : { ...middle, offset: offset + at, data: slice, final: false })
    if (reply.ok !== true) return reply
    at += n
  } while (at < data.length)
  return reply
}
