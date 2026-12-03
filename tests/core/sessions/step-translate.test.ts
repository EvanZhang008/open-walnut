/**
 * Progress lines in another language than the user's Reply language, translated for him to read
 * (src/core/sessions/step-translate.ts): a batch of lines goes to the fast model once, a translation
 * that still misses his script is not kept, a line in his language or one already kept asks nothing,
 * and a failed call leaves the lines untranslated (the views then leave them out).
 * Non-ASCII test data as \u escapes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls: Array<{ system: string; input: string; source: string }> = []
let answer: (input: string) => string = () => '[]'
vi.mock('../../../src/core/fast-model-call.js', () => ({
  callFastModel: async (c: { system: string; input: string; source: string }) => {
    calls.push(c)
    return { text: answer(c.input), ms: 1 }
  },
}))
let gate: { rule: string | null; script: 'han' | 'latin' | null } = { rule: 'Talk to the user in Chinese.', script: 'han' }
vi.mock('../../../src/core/reply-language-gate-setting.js', () => ({ readReplyLanguageGate: async () => ({ ...gate, on: true, outward: null }) }))

import { parseTranslations, resetStepTranslations, translatePrompt, translatedStep, translateSteps } from '../../../src/core/sessions/step-translate.js'
import { readMemoryHolders } from '../../../src/core/observability/memory-ledger.js'

const EN1 = 'Running the focused tests now, then I will land it.'
const EN2 = 'Review found 1 high and 4 medium issues. Fixing them now.'
// "Run the tests first, then land." and "The review found 1 high." in the user's script.
const ZH1 = '\u5148\u8dd1\u6d4b\u8bd5\uff0c\u518d\u5408\u5165\u3002'
const ZH2 = '\u8bc4\u5ba1\u53d1\u73b0 1 \u4e2a\u9ad8\u5371\u3002'

beforeEach(() => { calls.length = 0; resetStepTranslations(); gate = { rule: 'Talk to the user in Chinese.', script: 'han' } })
afterEach(() => { answer = () => '[]' })

describe('progress lines translated for the user', () => {
  it('the translations kept stay within their memory budget, on the ledger', async () => {
    // Long translations (3,000 characters each) of 20 lines per call, 30 calls: far over the 1M-character cap.
    const ZH_LONG = '\u4e2d'.repeat(3_000)
    answer = (input) => JSON.stringify((JSON.parse(input) as string[]).map(() => ZH_LONG))
    for (let round = 0; round < 30; round++) {
      const lines = Array.from({ length: 20 }, (_, i) => `Round ${round} line ${i}: checking the build output now.`)
      await translateSteps(lines, 1_000)
    }
    const row = readMemoryHolders().find((r) => r.name === 'step-translate.translations')!
    expect(row, 'the translation cache registers on the memory ledger').toBeDefined()
    expect(row.overBudget).toBe(false)
    expect(row.bytes).toBeGreaterThan(1_000_000)
    expect(row.bytes).toBeLessThanOrEqual(row.budgetBytes)
  })

  it('translates a batch in one call, keeps each translation, and asks nothing again', async () => {
    answer = () => '```json\n' + JSON.stringify([ZH1, ZH2]) + '\n```'
    const got = await translateSteps([EN1, EN2, EN1, ZH1], 1_000)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0]!.input)).toEqual([EN1, EN2])
    expect(calls[0]!.source).toBe('progress-translate')
    expect(calls[0]!.system).toContain('"Talk to the user in Chinese."')
    expect(got.get(EN1)).toBe(ZH1)
    expect(got.get(EN2)).toBe(ZH2)
    expect(translatedStep(EN2)).toBe(ZH2)
    const again = await translateSteps([EN1], 1_000)
    expect(again.get(EN1)).toBe(ZH1)
    expect(calls).toHaveLength(1)
  })

  it('keeps no translation that still misses his script, nor one of a broken answer', async () => {
    answer = () => JSON.stringify([EN1, ZH2])
    const got = await translateSteps([EN1, EN2], 1_000)
    expect(got.has(EN1)).toBe(false)
    expect(got.get(EN2)).toBe(ZH2)
    answer = () => 'not json'
    expect((await translateSteps(['Checking the deploy log on the host now.'], 1_000)).size).toBe(0)
    expect(parseTranslations('[1, 2]', 2)).toBeNull()
    expect(parseTranslations('["a"]', 2)).toBeNull()
  })

  it('a call that fails leaves the lines out; with no gate nothing is asked', async () => {
    answer = () => { throw new Error('no route') }
    expect((await translateSteps([EN1], 1_000)).size).toBe(0)
    gate = { rule: null, script: null }
    expect((await translateSteps([EN2], 1_000)).size).toBe(0)
    expect(calls.map((c) => JSON.parse(c.input))).toEqual([[EN1]])
  })

  // Review 2026-12-02: a failed line was asked again on every read; a long history fanned out into many calls.
  it('a line that failed is not asked again for a while; one read asks its newest lines, two calls at a time', async () => {
    answer = () => { throw new Error('no route') }
    await translateSteps([EN1], 1_000)
    await translateSteps([EN1], 1_000)
    expect(calls).toHaveLength(1)
    calls.length = 0
    answer = (input) => JSON.stringify((JSON.parse(input) as string[]).map((_, i) => `${ZH1}${i}`))
    const many = Array.from({ length: 300 }, (_, i) => `Checking item number ${i} of the long list now.`)
    await translateSteps(many, 2_000)
    expect(calls.map((c) => (JSON.parse(c.input) as string[]).length)).toEqual([20, 20, 20])
    const asked = calls.flatMap((c) => JSON.parse(c.input) as string[])
    expect(asked).toHaveLength(60)
    expect(asked.at(-1)).toBe(many.at(-1))
    // Too long to translate whole: never asked.
    calls.length = 0
    await translateSteps(['Checking the deploy log now. '.repeat(200)], 1_000)
    expect(calls).toHaveLength(0)
  })

  it('names the setting in its prompt as he wrote it', () => {
    expect(translatePrompt('Answer in\n French.')).toContain('"Answer in French."')
  })
})
