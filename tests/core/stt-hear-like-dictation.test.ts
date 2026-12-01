/**
 * Voice Accuracy hears a take the way dictation heard it (src/core/stt/hear-like-dictation.ts):
 * a long take in pieces of at most 20 s and then the rest, a short one whole.
 * 2026-12-01: a 137 s take heard in one pass looped ("we, we, we, ...") and scored
 * 85 word errors in 191 where dictation, hearing it in pieces, made 24.
 * Synthetic sound only; nothing is played.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { speechPcm, RATE } from '../helpers/speech-pcm.js'

vi.mock('../../src/constants.js', () => createMockConstants('stt-hear-like-dictation'))

const transcribeAudio = vi.fn(async (_config: unknown, req: { audio: string; format: string }) => ({
  text: `[${(Buffer.from(req.audio, 'base64').length / 2 / RATE).toFixed(0)}s]`, durationMs: 1, engine: 'mlx', model: 'm',
}))
vi.mock('../../src/core/stt/index.js', () => ({
  transcribeAudio: (...a: unknown[]) => transcribeAudio(...(a as [unknown, { audio: string; format: string }])),
  getOrCreateEngine: () => null,
  createEngineByName: () => null,
  loadVocabPrompt: async () => '',
}))

const { hearLikeDictation, heardInPieces } = await import('../../src/core/stt/hear-like-dictation.js')
const { PIECE_MAX_SEC, SETTLE_MIN_SEC, KEEP_OPEN_SEC, settleCuts } = await import('../../src/core/stt/take-settle.js')
const { dictationCuts } = await import('../../src/core/stt/hear-like-dictation.js')
const { repeatBlocks } = await import('../helpers/speech-pcm.js')
const { pcmToWav, wavPcm } = await import('../../src/core/stt/wav-segment.js')
const { COMPARE_ENGINES } = await import('../../src/core/stt/compare/engines.js')
import type { Config } from '../../src/core/types.js'

/** A stub engine that records the length of each wav it hears. */
function recorder() {
  const heard: number[] = []
  const hear = async (wav: Buffer) => { heard.push(wavPcm(wav).length / RATE); return { text: `p${heard.length}`, durationMs: 1, engine: 'mlx' } }
  return { heard, hear }
}

describe('hearing a clip the way dictation heard it', () => {
  it('a clip too short to be heard ahead is heard whole', async () => {
    const { heard, hear } = recorder()
    const out = await hearLikeDictation(speechPcm(SETTLE_MIN_SEC - 2, 3), hear)
    expect(heard).toHaveLength(1)
    expect(out).toMatchObject({ text: 'p1', pieces: 0, engine: 'mlx' })
  })

  it('a long clip is heard in pieces of at most 20 s, in order, every sample once', async () => {
    const { heard, hear } = recorder()
    const out = await hearLikeDictation(speechPcm(137, 4), hear)
    expect(heard.length).toBeGreaterThanOrEqual(6)
    // Every piece is at most 20 s; the tail may run past it, as no cut is made in the last 5 s.
    for (const s of heard.slice(0, -1)) expect(s).toBeLessThanOrEqual(PIECE_MAX_SEC + 0.01)
    expect(heard.at(-1)!).toBeLessThan(SETTLE_MIN_SEC + KEEP_OPEN_SEC)
    expect(heard.reduce((a, b) => a + b, 0)).toBeCloseTo(137, 1)
    expect(out.text).toBe(heard.map((_, i) => `p${i + 1}`).join(' '))
    expect(out.pieces).toBe(heard.length - 1)
  })

  it('a piece of silence alone is not heard', async () => {
    const pcm = new Int16Array(70 * RATE)
    pcm.set(speechPcm(25, 5), 0)
    pcm.set(speechPcm(25, 6), 45 * RATE)
    const { heard, hear } = recorder()
    await hearLikeDictation(pcm, hear)
    // At least one stretch of the 20 s of silence went unheard.
    expect(heard.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(70 - 10)
  })

  it('cuts only where dictation could: once 25 s were unsettled, over what had arrived by then', async () => {
    // 2026-12-01 review: one pass over a 33.8 s clip cut at 10.6 s and 28.7 s; dictation, cutting as it
    // arrives, cuts at 10.6 s only and hears the last 23 s whole at the stop.
    for (const [sec, seed] of [[33.8, 9], [47, 4], [61, 7], [137, 4]] as const) {
      const pcm = speechPcm(sec, seed)
      const cuts = dictationCuts(pcm)
      let settled = 0
      for (const cut of cuts) {
        // Each cut is one settleCuts would make over some arrived prefix holding 25 s unsettled.
        expect(cut - settled).toBeLessThanOrEqual(PIECE_MAX_SEC * RATE + 1)
        settled = cut
      }
      expect(pcm.length - settled).toBeLessThan((SETTLE_MIN_SEC + KEEP_OPEN_SEC) * RATE)
      if (sec === 33.8) expect(cuts.length).toBeLessThan(settleCuts(pcm, 0).length)
    }
  })

  it('undoes a recorder that wrote each block twice before cutting, as dictation does', async () => {
    const { heard, hear } = recorder()
    await hearLikeDictation(repeatBlocks(speechPcm(14, 8), 2), hear)
    expect(heard).toHaveLength(1)
    expect(heard[0]).toBeCloseTo(14, 0)
  })

  it('stops between pieces once its signal is aborted', async () => {
    const controller = new AbortController()
    let calls = 0
    const hear = async () => { if (++calls === 2) controller.abort(); return { text: 'x', durationMs: 1 } }
    await expect(hearLikeDictation(speechPcm(90, 4), hear, controller.signal)).rejects.toThrow()
    expect(calls).toBe(2)
  })

  it('heardInPieces starts where dictation starts hearing ahead', () => {
    expect(heardInPieces(SETTLE_MIN_SEC * RATE - 1)).toBe(false)
    expect(heardInPieces(SETTLE_MIN_SEC * RATE)).toBe(true)
  })
})

describe('the Voice Accuracy "In use" column', () => {
  const inUse = COMPARE_ENGINES.find((e) => e.id === 'in-use')!
  const config = { stt: { engine: 'mlx', compare: { engines: { 'in-use': { enabled: true } } } } } as unknown as Config
  const run = (seconds: number, durationSec?: number) => {
    transcribeAudio.mockClear()
    const audio = pcmToWav(speechPcm(seconds, 7)).toString('base64')
    return inUse.run({ audio, format: 'wav', ...(durationSec !== undefined ? { durationSec } : {}) }, { config, signal: new AbortController().signal })
  }

  it('hears a long take in the pieces dictation heard it in, never in one pass', async () => {
    const out = await run(90, 90)
    expect(transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(4)
    const lengths = transcribeAudio.mock.calls.map(([, req]) => { expect(req.format).toBe('wav'); return wavPcm(Buffer.from(req.audio, 'base64')).length / RATE })
    for (const s of lengths.slice(0, -1)) expect(s).toBeLessThanOrEqual(PIECE_MAX_SEC + 0.01)
    expect(lengths.at(-1)!).toBeLessThan(SETTLE_MIN_SEC + KEEP_OPEN_SEC)
    expect(out.text.split(' ').length).toBe(transcribeAudio.mock.calls.length)
  })

  it('a long take whose length the store does not know is measured, and heard in pieces too', async () => {
    await run(60)
    expect(transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('hears a short take whole, as it was sent', async () => {
    await run(10, 10)
    expect(transcribeAudio).toHaveBeenCalledTimes(1)
  })
})
