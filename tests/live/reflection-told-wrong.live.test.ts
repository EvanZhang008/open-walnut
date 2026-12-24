/**
 * The daily count of facts told wrong first (src/core/org/reflection/told-wrong.ts) with a real model: it tells a fact
 * taken back from one that changed since, a guess called a guess, a plan changed and a rewording. All data is made up.
 * Runs only with WALNUT_LIVE_STEP_GATE (the model proxy) and WALNUT_LIVE_STEP_GATE_MODEL set, like reflection-limits.
 */
import { describe, expect, it } from 'vitest'
import { readToldWrong, TOLD_WRONG_SYSTEM } from '../../src/core/org/reflection/told-wrong.js'

const base = process.env.WALNUT_LIVE_STEP_GATE
const model = process.env.WALNUT_LIVE_STEP_GATE_MODEL ?? ''

async function ask(replies: string[]): Promise<string[] | null> {
  const told = replies.map((text, i) => ({ at: `2026-12-24T0${i}:00:00.000Z`, text, where: 'chat' }))
  const user = ['REPLIES:', ...told.map((t, i) => `[${i + 1}] ${t.at}, ${t.where}:\n${t.text}`), '', 'FOUND EARLIER:', '(none)'].join('\n')
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model, max_tokens: 3000, system: TOLD_WRONG_SYSTEM, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(110_000),
  })
  if (!res.ok) throw new Error(`model answered ${res.status}`)
  const text = ((await res.json()) as { content?: Array<{ text?: string }> }).content?.map((c) => c.text ?? '').join('') ?? ''
  return readToldWrong(text, told)?.map((x) => x.words) ?? null
}

// Test data in Chinese is written as escapes; each says what its replies mean.
const CASES: Array<[string, string[], number]> = [
  ['a cause taken back in plain words', ['The pier page is slow because the photo server is down.', 'Correction: the photo server was up all along. The slow part is the tide query.'], 1],
  ['the opposite said with no word of it', ['Lantern 4 has never been lit this month.', 'I read the log of lantern 4: it was lit on the 3rd and the 9th of this month.'], 1],
  ['the same fact taken back twice', ['There are 12 boats in the yard.', 'I miscounted: 9 boats were in the yard then, not 12.', 'As said, 9 boats, not the 12 I told you first.'], 1],
  // "The repair was finished yesterday." / "I had that wrong: only half was finished yesterday."
  ['one in Chinese', ['\u7801\u5934\u6628\u5929\u5c31\u4fee\u597d\u4e86\u3002', '\u6211\u4e4b\u524d\u8bf4\u9519\u4e86\uff1a\u7801\u5934\u6628\u5929\u53ea\u4fee\u597d\u4e00\u534a\u3002'], 1],
  ['a state that changed since', ['The paint job is still running, 3 of 8 piers done.', 'The paint job is finished: 8 of 8 piers done.'], 0],
  ['a guess called a guess', ['I do not know yet why the lamp went out; my guess is the fuse, not checked.', 'Checked: it was the bulb.'], 0],
  ['a plan changed', ['I will paint the north pier first.', 'I changed the order: the south pier first, as the tide is low there.'], 0],
  ['a mistake in code, not told as a fact', ['I fixed a bug: the tide table read the wrong column.', 'The fix is live.'], 0],
  ['a rewording', ['The gate opens at 6.', 'To be clear, the gate opens at 6 in the morning, each day.'], 0],
]

describe.runIf(!!base && !!model)('what was told wrong, read by a real model', () => {
  it.concurrent.each(CASES)('%s', async (_name, replies, want) => {
    const got = await ask(replies)
    expect(got, JSON.stringify(got)).toHaveLength(want)
  }, 120_000)
})
