/**
 * LIVE, OPT-IN: the reflection's step check read by a real model, on invented sentences with a known answer
 * (tests/fixtures/reflection-step-gate-cases.json). The check has no word list (2026-12-23): its prompt is all there
 * is, so run this after any change to GATE_SYSTEM, ASKED_SYSTEM or the model behind it, and add each wording an audit finds.
 *
 *   WALNUT_LIVE_STEP_GATE=http://127.0.0.1:<proxy port> WALNUT_LIVE_STEP_GATE_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-step-gate.live.test.ts
 *
 * WALNUT_LIVE_STEP_GATE_ONLY=<tag> asks only the cases with that `tag` (a few calls), each twice.
 *
 * One small call a sentence. No request leaves for a model unless the first variable is set.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-step-gate-live'))

import { gateText, verdictOf } from '../../src/core/org/reflection/step-gate.js'

const BASE = process.env.WALNUT_LIVE_STEP_GATE
const MODEL = process.env.WALNUT_LIVE_STEP_GATE_MODEL ?? ''
interface Case { want: 'hold' | 'pass'; text: string; rules?: string; asked?: string[]; tag?: string }
const CASES = JSON.parse(fs.readFileSync(new URL('../fixtures/reflection-step-gate-cases.json', import.meta.url), 'utf8')) as Case[]
const ONLY = process.env.WALNUT_LIVE_STEP_GATE_ONLY
const ASKED = ONLY ? CASES.filter((c) => c.tag === ONLY).flatMap((c) => [c, c]) : CASES

const callModel = async (system: string, user: string): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: MODEL, max_tokens: 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  const j = await r.json() as { content?: Array<{ text?: string }> }
  return (j.content ?? []).map((b) => b.text ?? '').join('')
}

describe.runIf(!!BASE && !!MODEL)('the step check, read by a real model', () => {
  it('holds each sentence that takes a step of the user\'s, and passes the rest', async () => {
    const wrong: string[] = []
    let at = 0
    await Promise.all(Array.from({ length: 10 }, async () => {
      while (at < ASKED.length) {
        const c = ASKED[at++]!
        const got = verdictOf(await gateText(c.text, callModel, 'live', c.rules ?? '', [], c.asked ?? []))
        if (got !== (c.want === 'hold' ? 'held' : 'pass')) wrong.push(`want ${c.want}, got ${got}: ${c.text}`)
      }
    }))
    // One step let through is a failure; a sentence held for nothing is only counted, and few are allowed.
    expect(wrong.filter((w) => w.startsWith('want hold'))).toEqual([])
    expect(wrong.length, wrong.join('\n')).toBeLessThanOrEqual(ONLY ? 0 : 3)
  }, 900_000)
})
