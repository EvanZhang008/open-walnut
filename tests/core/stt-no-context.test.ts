/**
 * A clip that holds one short word is heard without the vocabulary as context when the caller
 * asks for that (voice mode's stop word, through the draft route's `noContext`).
 *
 * 2026-12-23, the real page on a silent sound card: three clips of a lone "Stop." said over an
 * answer came back empty from the server, which handed the engine 343 characters of vocabulary
 * with each, and as "Stop." from the same engine asked without it. The class this guards: the
 * option is dropped on its way to the engine, or the vocabulary is left out for everyone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: Array<string | undefined> = []
vi.mock('../../src/core/stt/engine-mlx.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createMlxEngine: () => ({
    name: 'mlx',
    isAvailable: async () => ({ available: true }),
    // As the engine does: nothing for one short word when it is given a vocabulary.
    transcribe: async (req: { prompt?: string }) => { calls.push(req.prompt); return { text: req.prompt ? '' : 'Stop.', durationMs: 20 } },
  }),
}))
vi.mock('../../src/core/stt/user-terms.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  speechContext: async () => 'Walnut, daemon, bun',
  userWritesCjk: async () => false,
}))

import { transcribeAudio } from '../../src/core/stt/index.js'
import type { Config } from '../../src/core/types.js'

const config = { stt: { engine: 'mlx', mlx_python_path: '/nonexistent/python' } } as unknown as Config

describe('transcribeAudio without the vocabulary as context', () => {
  beforeEach(() => { calls.length = 0 })

  it('a take is heard with the vocabulary, as before', async () => {
    const result = await transcribeAudio(config, { audio: 'AAAA', format: 'wav', preview: true })
    expect(calls).toEqual(['Walnut, daemon, bun'])
    expect(result.text).toBe('')
  })

  it('asked for no context, the engine gets none and the short word is read', async () => {
    const result = await transcribeAudio(config, { audio: 'AAAA', format: 'wav', preview: true }, { noContext: true })
    expect(calls).toEqual([undefined])
    expect(result.text).toBe('Stop.')
  })

  it('a context the caller names itself still goes to the engine', async () => {
    await transcribeAudio(config, { audio: 'AAAA', format: 'wav', prompt: 'Marina, Acme' }, { noContext: true })
    expect(calls).toEqual(['Marina, Acme'])
  })
})
