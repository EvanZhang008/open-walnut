/**
 * The Web Audio side capture of a dictation (web/src/utils/pcm-stream.ts) holds a bounded stretch
 * of audio, however long the take runs.
 *
 * 2026-11-30, the Mac app: the side capture kept every Float32 block of a take at the context's
 * rate (48 kHz: 690 MB an hour), though the live draft reads the recorder's own audio and never
 * slices committed audio again. A take nobody stopped ran 13 hours and the page's JS memory
 * ("JS VM Gigacage") reached 9.5 GB before WebKit recycled the process. The retainer path in a
 * Chromium heap snapshot: ScriptProcessorNode -> onaudioprocess -> PcmCapture.blocks -> samples.
 */
import { describe, expect, it } from 'vitest'
import { PcmCapture, SIDE_CAPTURE_KEEP_MS } from '../../web/src/utils/pcm-stream'

const RATE = 48_000
const BUFFER = 4096

/** The Web Audio graph PcmCapture.attach builds, with its audio callback in the test's hands. */
function fakeContext() {
  const node = { onaudioprocess: null as null | ((e: unknown) => void), connect: () => {}, disconnect: () => {} }
  const ctx = {
    sampleRate: RATE,
    destination: {},
    createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
    createScriptProcessor: () => node,
    createGain: () => ({ gain: { value: 1 }, connect: () => {} }),
  }
  const tone = new Float32Array(BUFFER).map((_, i) => Math.sin(i / 10) * 0.2)
  const feed = (seconds: number) => {
    for (let n = Math.ceil((seconds * RATE) / BUFFER); n > 0; n--) node.onaudioprocess!({ inputBuffer: { getChannelData: () => tone } })
  }
  return { ctx: ctx as unknown as AudioContext, feed }
}

describe('the side capture holds a bounded stretch of a take', () => {
  it('keeps at most the last minute of a ten-minute take, and counts all of it', () => {
    const { ctx, feed } = fakeContext()
    const cap = PcmCapture.attach(ctx, {} as MediaStream)!
    feed(600)
    expect(cap.totalSamples).toBeGreaterThanOrEqual(600 * RATE)
    expect(cap.keptSamples).toBeLessThanOrEqual((SIDE_CAPTURE_KEEP_MS / 1000) * RATE + BUFFER)
    // The draft's open window (the last 20 s at most) still reads.
    const slice = cap.sliceWavBase64(cap.totalSamples - 20 * RATE)
    expect(slice?.endSample).toBe(cap.totalSamples)
    expect(cap.hasVoiceBetween(cap.totalSamples - 20 * RATE, cap.totalSamples, 0.012)).toBe(true)
  })

  it('keeps nothing once the draft reads the recorder\'s own audio, and still counts', () => {
    const { ctx, feed } = fakeContext()
    const cap = PcmCapture.attach(ctx, {} as MediaStream)!
    feed(5)
    cap.forgetBefore(Number.POSITIVE_INFINITY)
    expect(cap.keptSamples).toBe(0)
    feed(60)
    expect(cap.keptSamples).toBe(0)
    expect(cap.totalSamples).toBeGreaterThanOrEqual(65 * RATE)
  })

  it('drops the audio before a window start the draft moved past', () => {
    const { ctx, feed } = fakeContext()
    const cap = PcmCapture.attach(ctx, {} as MediaStream)!
    feed(30)
    cap.forgetBefore(25 * RATE)
    expect(cap.keptSamples).toBeLessThanOrEqual(cap.totalSamples - 25 * RATE + BUFFER)
    expect(cap.sliceWavBase64(25 * RATE)?.endSample).toBe(cap.totalSamples)
  })
})
