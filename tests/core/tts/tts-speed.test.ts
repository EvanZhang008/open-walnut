/**
 * Reading speed (src/core/tts/speed.ts): the same voice, faster or slower. The pitch stays, silence
 * stays silent, and how the sound was cut into chunks makes no difference.
 */
import { describe, expect, it } from 'vitest'
import { l16ToFloat, l16ToWav, wavPcm } from '../../../src/core/tts/pcm.js'
import { atSpeed, SpeedChange, voiceSpeed } from '../../../src/core/tts/speed.js'
import type { Config } from '../../../src/core/types.js'

const RATE = 24_000
const HZ = 110

/** A voiced sound: a 110 Hz pitch with its overtones, louder and softer three times a second. */
const voiced = (seconds: number): Float32Array => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
  const t = i / RATE
  return (0.3 + 0.1 * Math.sin(2 * Math.PI * 3 * t)) * [1, 2, 3, 5].reduce((sum, h) => sum + Math.sin(2 * Math.PI * HZ * h * t) / h, 0) / 2
})

/** The period with the strongest autocorrelation, as a pitch. */
function pitch(x: Float32Array): number {
  let best = 0, bestScore = -Infinity
  for (let lag = Math.floor(RATE / 200); lag <= RATE / 70; lag++) {
    let dot = 0
    for (let i = RATE / 10; i < x.length - lag - RATE / 10; i++) dot += x[i]! * x[i + lag]!
    if (dot > bestScore) { bestScore = dot; best = lag }
  }
  return RATE / best
}

const loudness = (x: Float32Array): number => Math.sqrt(x.reduce((n, v) => n + v * v, 0) / x.length)

function run(x: Float32Array, speed: number, chunk = x.length): Float32Array {
  const change = new SpeedChange(RATE, speed)
  const parts: Float32Array[] = []
  for (let at = 0; at < x.length; at += chunk) parts.push(change.push(x.subarray(at, at + chunk)))
  parts.push(change.end())
  return Float32Array.from(parts.flatMap((p) => [...p]))
}

const l16 = (x: Float32Array): Uint8Array => {
  const b = Buffer.alloc(x.length * 2)
  x.forEach((v, i) => b.writeInt16BE(Math.round(v * 32767), i * 2))
  return new Uint8Array(b)
}

const stream = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(x); c.close() } })
const bytesOf = async (body: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(body).arrayBuffer())

describe('reading speed', () => {
  it.each([0.5, 0.8, 1.25, 1.5, 2])('at %s the sound is that much shorter, at the same pitch and loudness', (speed) => {
    const x = voiced(2)
    const y = run(x, speed)
    expect(y.length).toBe(Math.round(x.length / speed))
    expect(Math.abs(pitch(y) - pitch(x))).toBeLessThan(2)
    expect(loudness(y) / loudness(x)).toBeGreaterThan(0.9)
    expect(loudness(y) / loudness(x)).toBeLessThan(1.1)
  })

  it('makes the same sound however it was cut into chunks', () => {
    const x = voiced(1)
    const whole = run(x, 1.25)
    for (const chunk of [777, 7_680]) expect(run(x, 1.25, chunk)).toEqual(whole)
  })

  it('keeps silence exactly silent, and shorter by the same share', () => {
    const x = Float32Array.from([...voiced(0.5), ...new Float32Array(RATE * 0.5), ...voiced(0.5)])
    let longest = 0, now = 0
    for (const v of run(x, 1.25)) { now = v === 0 ? now + 1 : 0; longest = Math.max(longest, now) }
    expect(longest / RATE).toBeGreaterThan(0.35)
    expect(longest / RATE).toBeLessThan(0.41)
  })

  it('changes a stream as it comes, a sample cut across two chunks included', async () => {
    const bytes = l16(voiced(1))
    const out = atSpeed({ mime: `audio/L16; rate=${RATE}; channels=1`, body: stream(bytes.slice(0, 15_001), bytes.slice(15_001)) }, 1.25)
    expect(out.speed).toBe(1.25)
    const { samples } = l16ToFloat(await bytesOf(out.body), 1)
    expect(samples[0]!.length / RATE).toBeCloseTo(0.8, 1)
    expect(Math.abs(pitch(samples[0]!) - HZ)).toBeLessThan(2)
  })

  it('a stream that breaks off breaks off, never ends as if whole', async () => {
    const bytes = l16(voiced(0.5))
    let sent = false
    const broken = new ReadableStream<Uint8Array>({ pull(c) { if (sent) c.error(new Error('gone')); else { sent = true; c.enqueue(bytes) } } })
    await expect(bytesOf(atSpeed({ mime: 'audio/L16; rate=24000', body: broken }, 1.25).body)).rejects.toThrow('gone')
  })

  it('changes a whole WAV, and answers a WAV', async () => {
    const wav = l16ToWav(l16(voiced(1.5)), { rate: RATE, channels: 1 })
    const out = atSpeed({ mime: 'audio/wav', body: stream(wav) }, 1.5)
    const made = wavPcm(await bytesOf(out.body))!
    expect(made.format).toEqual({ rate: RATE, channels: 1 })
    expect(made.pcm.byteLength / 2 / RATE).toBeCloseTo(1, 1)
  })

  it('leaves the speech as it is at 1, and says 1 for sound it cannot change', async () => {
    const bytes = l16(voiced(0.1))
    expect(await bytesOf(atSpeed({ mime: 'audio/L16; rate=24000', body: stream(bytes) }, 1).body)).toEqual(bytes)
    const mp3 = atSpeed({ mime: 'audio/mpeg', body: stream(bytes) }, 1.5)
    expect(mp3.speed).toBe(1)
    expect(await bytesOf(mp3.body)).toEqual(bytes)
  })

  it('takes the speed from the settings, within what stays clear', () => {
    const of = (speed: unknown) => voiceSpeed({ tts: { speed } } as unknown as Config)
    expect([of(1.25), of(9), of(0.1), of(undefined), of('fast'), of(NaN), voiceSpeed({} as Config)]).toEqual([1.25, 2, 0.5, 1, 1, 1, 1])
  })
})
