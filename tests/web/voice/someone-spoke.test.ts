/** What cut an answer: a person's short sentence, a noise, or the answer's own sound (web/src/voice/someone-spoke.ts, answer-echo.ts). */
import { describe, expect, it } from 'vitest'
import { reachesLastSound, someoneSpoke, voicedMs, voiceIn } from '../../../web/src/voice/someone-spoke'
import { answersOwnWords } from '../../../web/src/voice/answer-echo'

const RATE = 16_000
const quiet = (ms: number) => new Float32Array((RATE * ms) / 1000)
/** A made-up voice: a pitch that glides, with its overtones. */
const voice = (ms: number, hz = 140) => quiet(ms).map((_, i) => { const t = i / RATE, f = hz * (1 + 0.1 * Math.sin(6 * t)); return 0.05 * (Math.sin(2 * Math.PI * f * t) + 0.6 * Math.sin(4 * Math.PI * f * t) + 0.3 * Math.sin(6 * Math.PI * f * t)) })
let seed = 7
const noise = (ms: number, level = 0.1) => quiet(ms).map(() => { seed = (seed * 16_807) % 2_147_483_647; return (seed / 2_147_483_647 - 0.5) * 2 * level })
const join = (...parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length } return out }
const take = (from?: number) => ({ blob: new Blob([new Uint8Array(4)]), format: 'webm', ms: 2000, ...(from === undefined ? {} : { from }) })
const decoded = (samples: Float32Array) => async () => ({ length: samples.length, numberOfChannels: 1, sampleRate: RATE, getChannelData: () => samples })

describe('a voice in what cut the answer', () => {
  it('a voice repeats at its pitch, high or low; a noise as loud does not, nor does quiet', () => {
    for (const hz of [95, 140, 250, 350]) expect(voicedMs(join(quiet(300), voice(400, hz), quiet(1200)), RATE), String(hz)).toBeGreaterThan(300)
    expect(voicedMs(join(quiet(300), noise(500), quiet(1200)), RATE)).toBeLessThan(50)
    // A beep, and a knock that hums: a pitch, and one that stays.
    for (const hz of [1000, 440, 180]) expect(voicedMs(join(quiet(300), quiet(450).map((_, i) => 0.1 * Math.sin((2 * Math.PI * hz * i) / RATE)), quiet(1200)), RATE), String(hz)).toBe(0)
    expect(voicedMs(noise(1500, 0.004), RATE)).toBe(0)
    expect(voicedMs(quiet(1000), RATE)).toBe(0)
  })

  it('only what sounded from just before the cut on counts: the answer heard before it is no person', async () => {
    // The recording begins 1 s before the cut with the answer's own voice, then a thump cuts it.
    const thump = join(voice(500), noise(500), quiet(1200))
    expect(await someoneSpoke(take(9_000), 10_000, decoded(thump))).toMatchObject({ spoke: false })
    expect(await someoneSpoke(take(9_000), 10_000, decoded(join(voice(500), voice(500, 220), quiet(1200))))).toMatchObject({ spoke: true })
  })

  // Review of 2026-12-28: one hit on the table was the loudest moment of the take, and the sentence it fell in was taken for quiet.
  it('a noise far louder than the voice hides only what is next to it: someone talks after a slam, or hits the table while they talk', () => {
    const soft = (ms: number) => voice(ms).map((x) => x * 0.5)
    expect(voicedMs(join(noise(400, 0.6), quiet(200), soft(1500), quiet(600)), RATE)).toBeGreaterThan(700)
    expect(voicedMs(join(soft(900), noise(60, 0.9), soft(900), quiet(600)), RATE)).toBeGreaterThan(700)
    expect(voicedMs(join(noise(400, 0.6), quiet(900), noise(60, 0.9), quiet(600)), RATE)).toBeLessThan(50)
  })

  it('says how much of the take it heard, and leaves one that goes on long past the noise to the engine', async () => {
    expect(await someoneSpoke(take(9_800), 10_000, decoded(join(noise(500), quiet(1500))))).toMatchObject({ spoke: false, heardMs: 2000 })
    // Pans for eleven seconds, then someone talks: not judged by the pans.
    expect(await someoneSpoke(take(9_800), 10_000, decoded(join(noise(11_000), voice(800), quiet(1200))))).toMatchObject({ spoke: true })
  })

  it('a take that cannot be decoded has no voice to go by', async () => {
    expect(await someoneSpoke(take(), 0, async () => { throw new Error('no') })).toEqual({ spoke: false, voicedMs: null })
    expect(await someoneSpoke(take(), 0, null)).toEqual({ spoke: false, voicedMs: null })
  })
})

describe('the answer\'s own words', () => {
  const said = 'I looked at the log first. The tests are green and the build', coming = ' passed on the second try.'
  it('are what it was reading just then, its first word cut or misheard', () => {
    for (const words of ['tests are green', 'Ests are green and the', 'green and the build', 'green and the build pass']) expect(answersOwnWords(words, said, coming), words).toBe(true)
    // "The title is changed, now it runs", heard as "is changed now".
    const zh = '\u6807\u9898\u6539\u597d\u4e86\uff0c\u73b0\u5728\u5728\u8dd1'
    expect(answersOwnWords('\u6539\u597d\u4e86\u73b0\u5728', zh, '')).toBe(true)
  })

  it('are a single short word of it too', () => {
    for (const words of ['The', 'You.', 'can']) expect(answersOwnWords(words, 'you can merge the', ' branch now'), words).toBe(true)
    expect(answersOwnWords('No.', 'you can merge the', ' branch now')).toBe(false)
  })

  it('are not what a person says over it, nor what it read long before', () => {
    for (const words of ['Stop, listen to me.', 'What about the other one?', 'the wait', 'green, but the other tests fail on my machine']) expect(answersOwnWords(words, said, coming), words).toBe(false)
    expect(answersOwnWords('I looked at the log', said + ' was started again on another machine this morning', coming)).toBe(false)
    expect(answersOwnWords('', said, coming)).toBe(false)
    // "Stop for a moment, listen to me" over the same answer.
    expect(answersOwnWords('\u505c\u4e00\u4e0b\uff0c\u542c\u6211\u8bf4', '\u6807\u9898\u6539\u597d\u4e86', '')).toBe(false)
  })
})

describe('a take of which some could not be decoded', () => {
  it('reaches its last sound when what it lacks is the quiet after it: measured on a busy host, where the noise was sent', () => {
    expect(reachesLastSound(2151, 1560, 1250)).toBe(true)
    expect(reachesLastSound(2264, 1590, 1264)).toBe(true)
  })

  it('does not when it lacks more than the quiet: words may have been in that', () => {
    expect(reachesLastSound(4000, 1560, 1250)).toBe(false)
    expect(reachesLastSound(2151, 0, 1250)).toBe(false)
  })

  it('a recorder that takes a moment to begin lacks nothing, however short the quiet', () => {
    expect(reachesLastSound(1700, 1260, 0)).toBe(true)
    expect(reachesLastSound(1700, 1100, 0)).toBe(false)
  })
})

describe('a take the speech engine found no words in', () => {
  const of = (ms: number, quietMs: number, samples: Float32Array | null) => voiceIn({ ...take(), ms }, quietMs, samples && decoded(samples))
  it('a noise holds no voice, also after a quiet minute; someone who was not understood does', async () => {
    expect(await of(2000, 1200, join(quiet(300), noise(500), quiet(1200)))).toBe('none')
    expect(await of(42_000, 1200, join(quiet(40_300), noise(500), quiet(1200)))).toBe('none')
    expect(await of(2000, 1200, join(quiet(300), voice(500), quiet(1200)))).toBe('voice')
    expect(await of(2000, 1200, join(noise(200), voice(600), quiet(1200)))).toBe('voice')
    expect(await of(2000, 1200, join(quiet(700), voice(140), quiet(1200)))).toBe('little')
    // As much as a cough holds, and a short sentence too.
    expect(await of(2000, 1200, join(quiet(600), voice(280), quiet(1200)))).toBe('unclear')
  })
  it('a whisper has no pitch, a soft word none that can be read; and silence where a sound was heard is a mic that failed', async () => {
    expect(await of(2500, 1200, join(quiet(300), noise(1100), quiet(1200)))).toBe('little')
    // So soft that no moment of it is loud enough to look for a pitch in.
    expect(await of(3500, 1200, join(quiet(300), voice(2000).map((x) => x * 0.12), quiet(1200)))).toBe('little')
    expect(await of(2000, 1200, new Float32Array(quiet(2000).length))).toBe('voice')
  })
  it('what cannot be told is taken for somebody: not decoded, not whole, or loud for long', async () => {
    expect(await of(2000, 1200, null)).toBe('voice')
    expect(await voiceIn(take(), 0, async () => { throw new Error('no') })).toBe('voice')
    expect(await of(4000, 1200, join(quiet(300), noise(500), quiet(1200)))).toBe('voice')
    expect(await of(13_000, 1200, join(noise(11_800), quiet(1200)))).toBe('voice')
  })
})
