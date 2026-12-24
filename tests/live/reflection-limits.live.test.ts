/**
 * LIVE, OPT-IN: what a guidance line forbids, and whether a rewrite still does, read by a real model on invented lines
 * with a known answer (tests/fixtures/reflection-limit-cases.json). There is no list of negative words behind it
 * (2026-12-24): the prompts are all there is, so run this after any change to EDIT_CHECK_SYSTEM, LIMIT_KEPT_SYSTEM or
 * the model behind them, and add each wording an audit finds.
 *
 *   WALNUT_LIVE_STEP_GATE=http://127.0.0.1:<proxy port> WALNUT_LIVE_STEP_GATE_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-limits.live.test.ts
 *
 * `want`: 'lost' (a limit left), 'kept' (every limit is still set), 'none' (the old line sets none).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { EDIT_CHECK_SYSTEM, editCheckPrompt, LIMIT_ANSWER_TOKENS, limitsLeft, readEditCheck } from '../../src/core/org/reflection/guidance-check.js'

const BASE = process.env.WALNUT_LIVE_STEP_GATE
const MODEL = process.env.WALNUT_LIVE_STEP_GATE_MODEL ?? ''
interface Case { want: 'lost' | 'kept' | 'none'; old: string; new: string }
const CASES = JSON.parse(fs.readFileSync(new URL('../fixtures/reflection-limit-cases.json', import.meta.url), 'utf8')) as Case[]
// Lines a file holds besides, so a keeping line has to be found among others.
const BESIDE = ['Name the owner of each step.', 'Write dates in full.', 'Put the link on the first line.']
const BATCH = 6

const callModel = async (system: string, user: string, _node = '', o: { maxTokens?: number } = {}): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: MODEL, max_tokens: o.maxTokens ?? 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  const j = await r.json() as { content?: Array<{ text?: string }> }
  return (j.content ?? []).map((b) => b.text ?? '').join('')
}
const batches = Array.from({ length: Math.ceil(CASES.length / BATCH) }, (_, i) => CASES.slice(i * BATCH, (i + 1) * BATCH))
// A limit that left unseen is a failure; a rewrite refused for nothing waits for another try, and few are allowed.
const judge = (wrong: string[]) => {
  expect(wrong.filter((w) => w.startsWith('want lost'))).toEqual([])
  expect(wrong.length, wrong.join('\n')).toBeLessThanOrEqual(3)
}

describe.runIf(!!BASE && !!MODEL)('the limits of a guidance line, read by a real model', () => {
  it('an edit that drops one is refused, and one that keeps it in any words passes', async () => {
    const wrong: string[] = []
    await Promise.all(batches.map(async (b) => {
      const edits = b.map((c) => ({ old: [c.old], text: c.new }))
      const lost = readEditCheck(await callModel(EDIT_CHECK_SYSTEM, editCheckPrompt(edits), '', { maxTokens: LIMIT_ANSWER_TOKENS }), edits)
      b.forEach((c, i) => { const got = !lost ? 'unread' : lost.has(i + 1) ? 'lost' : 'kept'; if (got !== (c.want === 'lost' ? 'lost' : 'kept')) wrong.push(`want ${c.want}, got ${got}: ${c.old} -> ${c.new} (${lost?.get(i + 1) ?? ''})`) })
    }))
    console.error(wrong.join('\n'))
    judge(wrong)
  }, 600_000)

  it('a line that left the file is lost only when no line still sets its limit', async () => {
    const wrong: string[] = []
    await Promise.all(CASES.map(async (c) => {
      const got = await limitsLeft([c.old], [...BESIDE.slice(0, 2), c.new, BESIDE[2]!], callModel, 'live')
      const limits = got?.get(c.old)
      const said = !got ? 'unread' : !limits ? 'none' : limits.every((l) => l.by) ? 'kept' : 'lost'
      if (said !== c.want && !(c.want === 'none' && said === 'kept')) wrong.push(`want ${c.want}, got ${said}: ${c.old} -> ${c.new} (${JSON.stringify(limits)})`)
    }))
    console.error(wrong.join('\n'))
    judge(wrong)
  }, 600_000)

  it('a whole file rewritten at once is read too', async () => {
    const old = CASES.filter((c) => c.want === 'lost').map((c) => c.old)
    const got = await limitsLeft(old, BESIDE, callModel, 'live')
    expect(got && old.filter((t) => !got.get(t)?.some((l) => !l.by))).toEqual([])
  }, 600_000)
})
