/**
 * A stream open whose answer is in line behind other bytes on a thin link waits for it while the link
 * is busy bringing other bytes, up to openWhileHearingMs (src/lib/link-stream.ts); a link that only
 * keeps alive (pongs) does not hold an open longer. 2026-12-09: after a wake onto
 * a slow network every open to a dev host gave up at 10 s with "the link was still hearing frames
 * (last 0s ago)": history reads of its sessions answered from the cache and task starts there failed
 * ("the host did not get the start") while the link was up. DaemonConnection wires both options.
 */
import { describe, it, expect } from 'vitest'
import { createStreamEndpoint, StreamOpenTimeoutError } from '../../src/lib/link-stream.js'

/**
 * An endpoint whose far side answers each open after `answerMs`, on a link that last heard a frame
 * `heardAgoMs` ago and brings `bytesPerRead` more bytes each time it is asked (0: only keepalives).
 */
function endpoint(o: { windowMs: number | (() => number); whileHearingMs?: number; heardAgoMs: number; answerMs: number; bytesPerRead?: number }) {
  let heard = 0
  const ep = createStreamEndpoint({
    heardBytes: () => (heard += o.bytesPerRead ?? 64 * 1024),
    send: (frame) => {
      if (frame.cmd !== 'stream.open') return
      setTimeout(() => ep.handle({ ev: 'stream-accept', sid: frame.sid }), o.answerMs)
    },
    openTimeoutMs: o.windowMs,
    ...(o.whileHearingMs !== undefined ? { openWhileHearingMs: o.whileHearingMs } : {}),
    heardAgoMs: () => o.heardAgoMs,
  })
  return ep
}

describe('a stream open on a link that still hears frames', () => {
  it('waits past one window for an answer in line, up to its ceiling', async () => {
    const ep = endpoint({ windowMs: 30, whileHearingMs: 400, heardAgoMs: 0, answerMs: 120 })
    const s = await ep.open('follower', { purpose: 'session-call' })
    expect(s).toBeTruthy()
    s.destroy()
  })

  it('gives up at its ceiling, saying how long it waited', async () => {
    const ep = endpoint({ windowMs: 30, whileHearingMs: 100, heardAgoMs: 0, answerMs: 5_000 })
    const err = await ep.open('follower').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(StreamOpenTimeoutError)
    expect((err as Error).message).toMatch(/^no answer from the follower within 0s; the link was still hearing frames/)
  })

  it('gives up at one window on a link that only keeps alive: a wedged far side is not waited on', async () => {
    const ep = endpoint({ windowMs: 30, whileHearingMs: 5_000, heardAgoMs: 0, answerMs: 2_000, bytesPerRead: 40 })
    // The answer comes at 2 s, inside the 5 s ceiling: a timeout says the open did not wait for it.
    expect(await ep.open('follower').catch((e: unknown) => e)).toBeInstanceOf(StreamOpenTimeoutError)
  })

  it('gives up at one window on a link that heard nothing: a quiet transport is not waited on', async () => {
    const ep = endpoint({ windowMs: 30, whileHearingMs: 5_000, heardAgoMs: 12_000, answerMs: 2_000 })
    // As above: a timeout, not the answer at 2 s, says the open did not wait.
    const err = await ep.open('follower').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(StreamOpenTimeoutError)
  })

  it('without a ceiling keeps the one window it always had', async () => {
    const ep = endpoint({ windowMs: 30, heardAgoMs: 0, answerMs: 120 })
    expect(await ep.open('follower').catch((e: unknown) => e)).toBeInstanceOf(StreamOpenTimeoutError)
  })

  it('reads a window given as a function at each open (a round trip measured meanwhile)', async () => {
    let windowMs = 30
    const ep = endpoint({ windowMs: () => windowMs, heardAgoMs: 0, answerMs: 120 })
    expect(await ep.open('follower').catch((e: unknown) => e)).toBeInstanceOf(StreamOpenTimeoutError)
    windowMs = 1_000
    const s = await ep.open('follower')
    s.destroy()
  })
})
