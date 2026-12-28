import { afterEach, describe, expect, it } from 'vitest'
import { _resetVoiceStateForTesting, noteTakeHeard, parseVoiceState, voiceState } from '../../../src/core/stt/voice-state.js'
import type { Config } from '../../../src/core/types.js'

describe('what hears speech on this server', () => {
  afterEach(() => _resetVoiceStateForTesting())

  it('names no engine when none is set up', async () => {
    expect(await voiceState({} as Config)).toMatchObject({ engine: null, available: false, why: expect.any(String), setup: 'idle' })
  })

  it('names the engine and its model, and the last take without a word of it', async () => {
    noteTakeHeard(2400, 4000)
    const state = await voiceState({ stt: { engine: 'openai', openai_api_key: 'made-up-key' } } as unknown as Config)
    expect(state).toMatchObject({ engine: 'openai', lastTake: { at: expect.any(Number), ms: 2400, audioMs: 4000 } })
    expect(JSON.stringify(state)).not.toContain('made-up-key')
  })

  it('reads only the known fields of a state sent by another server, and refuses anything else', () => {
    expect(parseVoiceState({ engine: 'qwen', available: true, setup: 'ready', text: 'x', lastTake: { at: 1, ms: 2, text: 'y' } }))
      .toEqual({ engine: 'qwen', available: true, setup: 'ready', lastTake: { at: 1, ms: 2 } })
    expect(parseVoiceState({ engine: null, available: false, setup: 'failed', why: 'e'.repeat(900) })!.why).toHaveLength(200)
    for (const bad of [undefined, null, 'qwen', {}, { available: 'yes', setup: 'ready' }]) expect(parseVoiceState(bad)).toBeNull()
  })
})
