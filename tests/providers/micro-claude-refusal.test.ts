/**
 * Walnut's own model calls outside sendMessage (micro-Claude: the AI task search, ai.run's direct route)
 * ask the next model family when the safeguards refuse them, as sendMessage does (2026-12-10 audit: a
 * refused one-shot had no fallback on this path). The runners are stubbed; the chain is the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ models: [] as string[], answer: (_m: string) => ({}) as Record<string, unknown> }))
vi.mock('../../src/providers/inline-subagent.js', () => ({
  runInlineSubagent: async (o: { model: string }) => {
    calls.models.push(o.model)
    return { success: true, result: `answered on ${o.model}`, durationMs: 1, blocks: [], ...calls.answer(o.model) }
  },
}))
vi.mock('../../src/providers/micro-claude-warm.js', () => ({
  resolvedTmpdir: () => '/tmp',
  runWarmMicroClaude: async (o: { model: string }) => {
    calls.models.push(o.model)
    return { response: `answered on ${o.model}`, durationMs: 1, warm: true, ...calls.answer(o.model) }
  },
}))
vi.mock('../../src/core/host-model-catalog.js', () => ({
  getHostModelCatalog: async () => ({ models: [
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' },
    { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable' },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5' },
    { value: 'gpt-6.2-sol', resolvedModel: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' },
  ] }),
}))

import { runMicroClaude } from '../../src/providers/micro-claude.js'
import { ModelRefusedError } from '../../src/model/refusal-fallback.js'

beforeEach(() => { calls.models = []; calls.answer = () => ({}) })

describe('a micro-Claude call the safeguards refuse', () => {
  for (const warm of [false, true]) {
    it(`${warm ? 'warm' : 'cold'}: a refused call is asked again on the next family and answers from there`, async () => {
      calls.answer = (m) => (m === 'sonnet' ? { refused: 'result', success: false, result: 'API Error: refused', response: '' } : {})
      const r = await runMicroClaude({ system: 's', prompt: 'p', warm })
      expect(r.response).toBe('answered on opus')
      expect(calls.models).toEqual(['sonnet', 'opus'])
      expect(r).not.toHaveProperty('refused')
    })
  }

  it('every family refuses: ModelRefusedError, never the error text as an answer; the small tiers are never asked', async () => {
    calls.answer = () => ({ refused: 'reply', success: false, result: 'API Error: refused' })
    await expect(runMicroClaude({ system: 's', prompt: 'p', model: 'haiku' })).rejects.toBeInstanceOf(ModelRefusedError)
    expect(calls.models).toEqual(['haiku', 'opus', 'fable', 'sonnet', 'gpt-6.2-sol'])
  })

  it('a response the classifier stopped part way on every family: what the model went on to write is the last resort', async () => {
    calls.answer = (m) => ({ refused: 'classifier', result: `stopped on ${m}`, response: `stopped on ${m}` })
    const r = await runMicroClaude({ system: 's', prompt: 'p', model: 'opus' })
    expect(r.response).toBe('stopped on gpt-6.2-sol')
  })

  it('a stopped call that then failed gives no answer: its error text is never returned', async () => {
    calls.answer = () => ({ refused: 'classifier', success: false, result: 'Error: exit code 1' })
    await expect(runMicroClaude({ system: 's', prompt: 'p', model: 'opus' })).rejects.toBeInstanceOf(ModelRefusedError)
  })

  it('a caller that gave up stops the chain; another model streams no text into its listener', async () => {
    const deltas: string[] = []
    const ac = new AbortController()
    calls.answer = (m) => { if (m === 'sonnet') ac.abort(); return { refused: 'result', success: false, result: 'API Error' } }
    await expect(runMicroClaude({ system: 's', prompt: 'p', warm: true, signal: ac.signal, onTextDelta: (d) => deltas.push(d) })).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls.models).toEqual(['sonnet'])
  })

  it('a call nobody refuses runs once', async () => {
    expect((await runMicroClaude({ system: 's', prompt: 'p' })).response).toBe('answered on sonnet')
    expect(calls.models).toEqual(['sonnet'])
  })
})
