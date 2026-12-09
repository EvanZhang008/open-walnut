/**
 * Handing an SSH upload's bytes to the ssh child's stdin at the upload's pace (upload-yield.ts),
 * and the deadline of a connection that counts only its own time, not the time its bytes waited
 * for the pace.
 */
import type { Writable } from 'node:stream'
import type { UploadPacer } from '../lib/upload-pacer.js'
import { UPLOAD_SLICE_BYTES } from './upload-yield.js'

export interface PacedWrite {
  /** 'handed': all of it, and stdin ended; 'gone': the child went away first (or the upload's pace ended); 'stalled': one slice could not be handed for `stallMs`. */
  how: 'handed' | 'gone' | 'stalled'
  /** Bytes handed to the child. */
  bytes: number
}

/**
 * Hand `data` to a child's stdin as `pacer` lets it go, in UPLOAD_SLICE_BYTES slices, then end it.
 * `onHold(true)` before each wait on the pace, `onHold(false)` after it; `progress.bytes` follows
 * what was handed. Without a pacer the whole buffer is handed at once, as before.
 */
export async function writePaced(
  stdin: Writable, data: Buffer, pacer: UploadPacer | null,
  opts: { gone: Promise<unknown>; stallMs: number; onHold?: (holding: boolean) => void; progress?: { bytes: number } },
): Promise<PacedWrite> {
  if (!pacer) { stdin.end(data); if (opts.progress) opts.progress.bytes = data.length; return { how: 'handed', bytes: data.length } }
  let over: 'gone' | 'stalled' | null = null
  let bytes = 0
  const gone = opts.gone.then(() => { over ??= 'gone' }, () => { over ??= 'gone' })
  /** The child read what it was handed, went away, or stalled. */
  const drained = async (): Promise<void> => {
    let onDrain: () => void = () => {}
    let t: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        new Promise<void>((resolve) => { onDrain = resolve; stdin.once('drain', onDrain) }),
        new Promise<void>((resolve) => { t = setTimeout(() => { over ??= 'stalled'; resolve() }, opts.stallMs) }),
        gone,
      ])
    } finally {
      stdin.off('drain', onDrain)
      if (t) clearTimeout(t)
    }
  }
  for (let at = 0; at < data.length && !over; at += UPLOAD_SLICE_BYTES) {
    const slice = data.subarray(at, at + UPLOAD_SLICE_BYTES)
    opts.onHold?.(true)
    // A take the upload's end dropped rejects: the child is being stopped anyway.
    const taken = await Promise.race([pacer.take(slice.length).then(() => true, () => false), gone.then(() => false)])
    opts.onHold?.(false)
    if (over) return { how: over, bytes }
    if (!taken) return { how: 'gone', bytes }
    bytes += slice.length
    if (opts.progress) opts.progress.bytes = bytes
    if (!stdin.write(slice)) await drained()
  }
  if (over) return { how: over, bytes }
  stdin.end()
  return { how: 'handed', bytes }
}

/**
 * A deadline of `ms` of a connection's own time: the time it spent holding its bytes for the pace
 * (hold/release) does not count, so a slow pace is never a kill of its own. `onExpire` runs once.
 */
export function ownTimeDeadline(ms: number, onExpire: () => void): { hold(): void; release(): void; clear(): void } {
  const startedAt = Date.now()
  let heldMs = 0
  let holdingSince: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let done = false
  const ownMs = () => Date.now() - startedAt - heldMs - (holdingSince === null ? 0 : Date.now() - holdingSince)
  const check = (): void => {
    timer = null
    if (done) return
    const left = ms - ownMs()
    // Held meanwhile: what is left of its own time is waited again.
    if (left > 0) { timer = setTimeout(check, left); return }
    done = true
    onExpire()
  }
  timer = setTimeout(check, ms)
  return {
    hold() { if (holdingSince === null) holdingSince = Date.now() },
    release() { if (holdingSince !== null) { heldMs += Date.now() - holdingSince; holdingSince = null } },
    clear() { done = true; if (timer) clearTimeout(timer); timer = null },
  }
}
