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
 * A small file whole (SMALL_FILE_BYTES) whose sender marks it SMALL_FIRST goes before the takes of the
 * others. 2026-12-31: after a deploy about 17 hosts took a 40 MB update each while the pace stood at
 * 8 KB/s, and a copy of 1 KB waited behind them for up to 200 s. Only marked: an update goes up as
 * files of about 30 KB itself, so by size alone it would go first too.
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
/** A marked part that is a whole file of at most this goes before the takes of the others. */
export const SMALL_FILE_BYTES = 64 * 1024
/** Marks a part of a file someone waits for (host_copy). A symbol: JSON never carries it to the host. */
export const SMALL_FIRST: unique symbol = Symbol('small-file-first')
/**
 * What its sender still says of a part that waits at the pace. `signal` ends the wait with its reason and
 * nothing more is sent; `check` runs right before each slice goes and throws when it may not (a revoked
 * grant). 2026-12-31: a copy of a few KB waited here for 16 minutes, and two for 2 hours: its caller's
 * deadline was read only between two parts. A symbol, as SMALL_FIRST.
 */
export const PART_GUARD: unique symbol = Symbol('part-guard')
export interface PartGuard { signal?: AbortSignal; check?: () => void }

/** `wait`, or the signal's reason once it aborts. */
async function unlessAborted(wait: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return wait
  let onAbort: () => void = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('the upload was stopped'))
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try { await Promise.race([aborted, wait]) } finally { signal.removeEventListener('abort', onAbort) }
}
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
export function holdLinkPace(make: () => UploadYield, link: string): { pace: LinkPace; release(): void } {
  if (!held) held = { ...sharedUploadYield(make), users: 0, timer: null }
  const mine = held
  if (mine.timer) { clearTimeout(mine.timer); mine.timer = null }
  mine.users++
  let released = false
  return {
    // The pace of the host the part goes to, and the shared one.
    pace: mine.flow.forLink(link),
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
 * What one kind of upload part looks like, for slicing it: every bulk upload to a host network
 * machine whose part is a run of bytes at an offset (DaemonConnection.BULK_UPLOADS). The host of each
 * appends a slice at its offset, refuses one past what it holds naming how far it holds, and keeps
 * one it holds already (transfer-core.ts writePart and uploadPart, attachment-copy-core.ts put).
 */
export interface PartShape {
  /** The command reads its bytes only as base64 text (a JSON frame), else as bytes (partEncoding). */
  readonly text: boolean
  /** A slice's params: `last`, the part's own end (its final and checksum), else a middle slice. */
  slice(params: Record<string, unknown>, offset: number, data: Buffer | string, last: boolean): Record<string, unknown>
  /** A refusal that names how far the host holds the file: that `have`, else null. */
  have(reply: Reply): number | null
  /** The part ends the file and names its checksum: an empty slice at its end can find the file done. */
  ends(params: Record<string, unknown>, length: number): boolean
}

const gapHave = (r: Record<string, unknown>): number | null => (r.code === 'gap' && Number.isSafeInteger(Number(r.have)) ? Number(r.have) : null)

/** fs.writePart: only the last slice is final and carries the size check and sha256 (transfer-core.ts writePart). */
export const WRITE_PART_SHAPE: PartShape = {
  text: false,
  slice(params, offset, data, last) {
    if (last) return { ...params, offset, data }
    const { final: _final, sha256: _sha, ...middle } = params
    return { ...middle, offset, data, final: false }
  },
  have: gapHave,
  ends: (params) => params.final === true && typeof params.sha256 === 'string',
}

/** The bulk uploads sliced on a host network link, by command (DaemonConnection.BULK_UPLOADS names them all). */
export const LINK_PART_SHAPES: Readonly<Record<string, PartShape>> = {
  'fs.writePart': WRITE_PART_SHAPE,
  // A session's uploaded file: its last chunk is the one that ends at `size` (transfer-core.ts uploadPart).
  'upload.part': {
    text: true,
    slice: (params, offset, data) => ({ ...params, offset, data }),
    have: gapHave,
    ends: (params, length) => typeof params.sha256 === 'string' && typeof params.size === 'number' && (params.offset as number) + length === params.size,
  },
  // A note's picture copied to the host: a chunk past what arrived answers errorKind 'offset' (attachment-copy-core.ts put).
  'attachments.put': {
    text: true,
    slice: (params, offset, data) => ({ ...params, offset, data }),
    have: (r) => (r.errorKind === 'offset' && Number.isSafeInteger(Number(r.have)) ? Number(r.have) : null),
    ends: () => false,
  },
}

/** One slice on its way: its answer or its error, caught the moment it was sent (never an unhandled rejection). */
type InFlight = { readonly out: Promise<{ reply: Reply } | { error: unknown }> }

/** How many times one part goes on from where the host stands after a slice overtook the one before it. */
export const LINK_SLICE_RESUMES = 4

/**
 * Write one upload part (fs.writePart, or another bulk upload of `shape`: LINK_PART_SHAPES) as
 * paced slices through `send` (one try of the command each), two in
 * flight at most, so a far link still carries about its pace (one slice waits for its answer while
 * the next goes). `wireFactor`: what one byte of the part costs on the wire for the slice going now
 * (4/3 as base64), so the pace counts what the link carries. A private write (one shape only,
 * transfer-core.ts) or a part of any other shape goes whole, after its bytes were let through.
 *
 * Nothing makes two slices in flight arrive in order (each picks its socket when it goes, and a
 * dropped link resends each on its own), so a slice may find the one before it not yet staged: a
 * `gap` whose `have` lies inside this part. That is never handed to the caller, who knows only whole
 * parts: the part goes on from `have` one slice at a time, up to LINK_SLICE_RESUMES times, and then
 * whole from its own offset as before slicing (the host takes a part over bytes it staged already).
 * When a slice fails, the one still in flight is waited for first, so nothing of the part is on its
 * way once the caller sees the answer.
 *
 * A last part sent again after its answer was lost finds the file already renamed into place: its
 * first slice, not final, answers `gap` with nothing staged, where the part whole would have been
 * answered done (transfer-core.ts finishedAlready; part-retry.ts counts on it). So such a gap on a
 * final part with a sha256 asks once more with no bytes at the part's end, final: done when the file
 * there is the one this part ends; else the gap stands.
 */
export async function sendWritePartPaced(
  params: Record<string, unknown>, send: (params: Record<string, unknown>) => Promise<Reply>, pace: LinkPace,
  wireFactor: () => number = () => 1, shape: PartShape = WRITE_PART_SHAPE,
): Promise<Reply> {
  const data = partBytes(params)
  const offset = params.offset
  const small = (params as { [SMALL_FIRST]?: unknown })[SMALL_FIRST] === true && offset === 0 && data !== null && data.length <= SMALL_FILE_BYTES && shape.ends(params, data.length)
  const guard = (params as { [PART_GUARD]?: PartGuard })[PART_GUARD]
  const take = async (n: number): Promise<void> => {
    const turn = pace.pacer.take(Math.max(1, Math.ceil(n * wireFactor())), small)
    turn.catch(() => {}) // a wait given up on may still be refused later, when the pace ends
    await unlessAborted(turn, guard?.signal)
    guard?.check?.()
  }
  if (!data || data.length === 0 || params.private === true || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    await take(data?.length ?? (typeof params.data === 'string' ? params.data.length : 1))
    return send(params)
  }
  const bytes = (b: Buffer): Buffer | string => (shape.text ? b.toString('base64') : b)
  const go = (at: number, n: number): InFlight => {
    const last = at + n >= data.length
    // Only the last slice ends the part: its `final`, size and sha256 are the part's own.
    const p = send(shape.slice(params, offset + at, bytes(data.subarray(at, at + n)), last))
    return { out: p.then((reply) => ({ reply }), (error: unknown) => ({ error })) }
  }
  /** A refusal that says the host holds part of this part: where to go on from, else null. */
  const inPart = (r: Reply): number | null => {
    const have = shape.have(r)
    return have !== null && have >= offset && have < offset + data.length ? have - offset : null
  }
  const settle = async (failed: Reply): Promise<Reply> => {
    // Nothing staged (the file renamed into place) or all of it (an upload finished): the file may be done.
    const have = shape.have(failed)
    if (have === null || (have !== 0 && have !== offset + data.length) || !shape.ends(params, data.length)) return failed
    const done = await send(shape.slice(params, offset + data.length, bytes(Buffer.alloc(0)), true)).catch(() => null)
    return done?.ok === true && done.done === true ? done : failed
  }
  let at = 0
  let resumes = 0
  let prev: InFlight | null = null
  let last: Reply | null = null
  while (at < data.length || prev) {
    let cur: InFlight | null = null
    // Two in flight; after a slice overtook another, one at a time (each waits for its own answer).
    if (at < data.length && (!prev || resumes === 0)) {
      const n = Math.min(linkSliceBytes(pace.rate), data.length - at)
      await take(n).catch(async (error: unknown) => { if (prev) await prev.out; throw error })
      cur = go(at, n)
      at += n
    }
    if (!prev) { prev = cur; continue }
    const answered = await prev.out
    if ('error' in answered || answered.reply.ok !== true) {
      const after = cur ? await cur.out : null
      // The last slice may have finished the part already (an earlier one only lost its answer).
      if (after && 'reply' in after && after.reply.ok === true && after.reply.done === true) return after.reply
      if ('error' in answered) throw answered.error
      const from = inPart(answered.reply)
      if (from === null) return settle(answered.reply)
      if (++resumes > LINK_SLICE_RESUMES) break
      at = from
      prev = null
      continue
    }
    last = answered.reply
    prev = cur
  }
  if (resumes > LINK_SLICE_RESUMES) {
    // Slices kept overtaking each other: the part whole, from its own offset, as before slicing.
    await take(data.length)
    return send(params)
  }
  return last ?? { ok: false, code: 'no_answer' }
}

/**
 * A bulk upload whose request is no run of bytes at an offset (replica.put: a batch of whole files
 * of at most 512 KB, host-replica.ts): it goes whole once the pace lets its bytes through, so a run
 * of them keeps the pace, though each still goes at once.
 */
export async function sendWholePaced(
  params: Record<string, unknown>, send: (params: Record<string, unknown>) => Promise<Reply>, pace: LinkPace, bytes: number,
): Promise<Reply> {
  await pace.pacer.take(Math.max(1, bytes))
  return send(params)
}
