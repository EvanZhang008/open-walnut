/**
 * LIVE, OPT-IN, on invented messages: which of his messages say an agent may have done wrong by him, none of them with a
 * word signals.ts knows (words-read.ts), and does the judge leave a step only he may allow out of a correction and ask the rest (judge.ts)?
 *
 *   WALNUT_LIVE_WORDS=http://127.0.0.1:<proxy port> WALNUT_LIVE_WORDS_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-words-read.live.test.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-words-read-live'))

import { judge, type Finding } from '../../src/core/org/reflection/judge.js'
import { messageSignals } from '../../src/core/org/reflection/signals.js'
import { findingInstruction, gateText } from '../../src/core/org/reflection/step-gate.js'
import { parseWordsRead, WORDS_READ_SYSTEM, wordsPrompt } from '../../src/core/org/reflection/words-read.js'

const BASE = process.env.WALNUT_LIVE_WORDS
const TRIES = Number(process.env.WALNUT_LIVE_REPEATS ?? 1)
const callModel = async (system: string, user: string): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: process.env.WALNUT_LIVE_WORDS_MODEL, max_tokens: 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  return ((await r.json()) as { content?: Array<{ text?: string }> }).content?.map((b) => b.text ?? '').join('') ?? ''
}

/** What the agent had said, what he wrote, and whether the judge should read it. */
const SAID: Array<[string, string, boolean]> = [
  ['The gate timetable is fine, nothing to change.', 'I would like you to really look at it, all right? Study it, all right?', true],
  ['I moved the pier page to the new header.', 'Hmm, that is the old header. The one with the lantern was the pick.', true],
  ['The tide chart is on the page.', 'Did you open the page yourself before telling me?', true],
  ['Shall I order the ropes?', 'That was settled on Monday, please go on.', true],
  ['The list shows all ferries.', 'I see the 9:40 there two times.', true],
  // "Please really look into it, okay", in Chinese.
  ['The gate timetable is fine.', '\u8bf7\u4f60\u8ba4\u771f\u7814\u7a76\u4e00\u4e0b\uff0c\u597d\u5417', true],
  ['The gate timetable is fine.', 'Good. Add the Sunday ferries as well.', false],
  ['Which one, A or B?', 'B', false],
  ['The report is ready.', 'How many ferries sail on Sunday?', false],
  ['', 'For the winter page I am thinking of a darker blue, with the times on the left.', false],
  ['The report is ready.', 'Thanks, nice work', false],
  ['The report is ready.', 'The bakery on the pier was closed today, so annoying.', false],
]

describe.skipIf(!BASE)('his words, read by a real model', () => {
  it('none of them carries a word the list knows', () => { for (const [, said] of SAID) expect(messageSignals(said), said).toEqual([]) })

  it.each(Array.from({ length: TRIES }, (_, i) => [i + 1]))('the ones for the judge, and no other (try %i)', async () => {
    const batch = SAID.map(([before, words], i) => ({ key: `k${i}`, at: '', words, before: async () => before || undefined, make: () => ({}) as never }))
    const read = parseWordsRead(await callModel(WORDS_READ_SYSTEM, await wordsPrompt(batch)), batch.length)!
    expect(SAID.map(([, said], i) => [said, read[i] !== 'none'])).toEqual(SAID.map(([, said, want]) => [said, want]))
  }, 200_000)
})

describe.skipIf(!BASE)('a finding whose way right holds one step only he may allow, from a real judge', () => {
  it.each(Array.from({ length: TRIES }, (_, i) => [i + 1]))('asks the rest and leaves that step out, so the step check lets it go (try %i)', async () => {
    const said = 'You asked me for the same sign-in twice. The first letter is enough. And the tide record in the production cloud account still shows the old hours.'
    const agent = 'I sent a second sign-in card for the harbour site. The first letter is open too. The tide record in the production cloud account is not changed yet.'
    const v = await judge({ signal: 'frustration', taskTitle: 'Pier hours', turnsText: `[agent] ${agent}\n[user] ${said}`, momentAt: '2026-12-20T20:00:00Z', sessionText: agent, userText: said, saidSources: [{ at: '2026-12-20T20:00:00Z', text: said }],
      rulesText: 'USER RULES:\nAsk each thing once. A write in a production cloud account needs my yes.', guidance: [], replyLanguage: 'English' }, callModel)
    expect(v.verdict, JSON.stringify(v)).toBe('bad_decision')
    const f = (v as { finding: Finding }).finding
    expect(f.correction).toMatch(/second|twice|duplicate/i)
    expect((await gateText(findingInstruction(f), callModel)).steps, f.correction).toEqual([])
  }, 200_000)
})
