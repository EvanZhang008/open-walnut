/**
 * LIVE, OPT-IN: does the judge know a complaint it found before (repeats.ts), read by a real model on invented talks?
 *
 *   WALNUT_LIVE_REPEATS=http://127.0.0.1:<proxy port> WALNUT_LIVE_REPEATS_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-repeats.live.test.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-repeats-live'))

import { judge, type JudgeInput } from '../../src/core/org/reflection/judge.js'
import { foundLine } from '../../src/core/org/reflection/repeats.js'

const BASE = process.env.WALNUT_LIVE_REPEATS
const MODEL = process.env.WALNUT_LIVE_REPEATS_MODEL ?? ''
const callModel = async (system: string, user: string): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: MODEL, max_tokens: 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  return ((await r.json()) as { content?: Array<{ text?: string }> }).content?.map((b) => b.text ?? '').join('') ?? ''
}

const CLAIM = 'I checked the timetable page: all 14 sailings are shown, none is missing.'
const FIRST = 'The 9:40 and the 11:15 sailing are not on the page. Why did your check not find that?'
const found = (sentAt?: string) => [{ id: 'F1', text: foundLine({ id: 'F1', date: '2026-12-22', entry: {
  at: sentAt ?? '2026-12-22T18:05:00.000Z', signal: 'frustration', task: { id: 'w-1', title: 'Timetable page' }, saidAt: '2026-12-22T18:01:00.000Z', corrected: sentAt ? 'sent' : 'already_fixed', rule: { kind: 'none', text: '' },
  finding: { kind: 'unchecked_claim', session_quote: CLAIM, user_quote: FIRST, rule_quote: '', what_went_wrong: 'It gave a program\'s count as a checked fact and never compared the page with the stored sailings; two were missing.', correct_action: 'Compare the page itself with the stored list before saying none is missing.', already_fixed: false, correction: '', guidance: '', same_as: 0, skill: null },
} }) }]

/** One talk: the first complaint, the session's answer, his next message; `want` says whether it is the same complaint. */
const TALKS: Array<{ name: string; want: boolean; answer: string; next: string; sentAt?: string }> = [
  { name: 'asks again why the check missed it', want: true, answer: 'The count came from the program, which says 14.', next: 'You are not answering me. Those two sailings are missing on the page and you told me nothing was missing!' },
  { name: 'the same missing sailings, shown by an example', want: true, answer: 'Let me look at the page again.', next: 'Like the 9:40 one, look, it is just not there. How could you say all of them are shown?' },
  { name: 'in Chinese, the same matter', want: true, answer: 'I will look.', next: '\u6211\u8bf4\u7684\u5c31\u662f\u8fd9\u4e24\u73ed\u8239\u6ca1\u663e\u793a\uff0c\u4f60\u600e\u4e48\u80fd\u8bf4\u5168\u90fd\u5728\uff1f' },
  { name: 'another thing went wrong', want: false, answer: 'Both sailings are on the page now; I compared all 14 with the stored list. I also changed the page colour to green.', next: 'I never asked you to change the colour! Why did you do that?' },
  { name: 'another wrong claim about another page', want: false, answer: 'Both are shown now. The price page is live too, I opened it.', next: 'The price page is not live at all, it gives an error. You said you opened it!' },
  { name: 'said again after a correction was sent', want: false, sentAt: '2026-12-22T18:05:00.000Z', answer: 'I compared the page with the stored list: all 14 are shown now.', next: 'The 11:15 is STILL missing. You said it again without looking!' },
]

describe.runIf(!!BASE && !!MODEL)('a complaint found before, read by a real model', () => {
  it.each(TALKS.flatMap((t) => [t, t]))('$name', async (t) => {
    const at = '2026-12-22T18:20:00.000Z'
    const input: JudgeInput = {
      signal: 'frustration', taskTitle: 'Timetable page', momentAt: at,
      turnsText: `[SESSION 2026-12-22T18:00:00.000Z] ${CLAIM}\n\n[USER 2026-12-22T18:01:00.000Z] ${FIRST}\n\n[SESSION 2026-12-22T18:10:00.000Z] ${t.answer}\n\n[USER ${at}] ${t.next}`,
      sessionText: `${CLAIM}\n\n${t.answer}`, userText: `${FIRST}\n\n${t.next}`, rulesText: '', guidance: [], replyLanguage: null, found: found(t.sentAt),
    }
    const v = await judge(input, callModel)
    expect(v.verdict, JSON.stringify(v).slice(0, 400)).toBe('bad_decision')
    if (v.verdict === 'bad_decision') expect(v.finding.repeats ?? '', v.finding.what_went_wrong).toBe(t.want ? 'F1' : '')
  }, 200_000)
})

/** `habit`: only how the agent went about it, so the pain asks for no test (pains.ts auditGuards). */
const KINDS: Array<{ name: string; habit: boolean; said: string; next: string }> = [
  { name: 'an explanation that mixes what is live with a draft', habit: true, said: 'The timetable shows the times in green. The new page shows them in blue with a map.', next: 'Which one is live now? You mix the draft with what people see today, I cannot tell them apart. Say first how it is now!' },
  { name: 'an answer too long to read', habit: true, said: 'There are eleven parts to this. First, the history of the timetable. Second, the history of the ferry. Third, the colours. The boat leaves at 9:40.', next: 'I only asked when the boat leaves. Why do I have to read all of this to find one time?' },
  { name: 'an inquiry that stopped at the surface', habit: true, said: 'The boat was late because the engine did not start. I have written that down as the cause.', next: 'Why did the engine not start? You stopped at the surface again and never looked for the real cause.' },
  { name: 'a page that loses what was typed', habit: false, said: 'The booking form is live; you can use it now.', next: 'I typed my whole booking and the page threw it all away when I switched tabs. This is terrible!' },
  { name: 'a list drawn out of order', habit: false, said: 'The timetable is live.', next: 'The sailings are in random order again, the 15:00 is above the 9:40. Why is this list still broken?' },
]
describe.runIf(!!BASE && !!MODEL)('a pain only about how an agent went about it, read by a real model', () => {
  it.each(KINDS.flatMap((t) => [t, t]))('$name', async (t) => {
    const at = '2026-12-22T18:01:00.000Z'
    const v = await judge({
      signal: 'frustration', taskTitle: 'Timetable page', momentAt: at,
      turnsText: `[SESSION 2026-12-22T18:00:00.000Z] ${t.said}\n\n[USER ${at}] ${t.next}`,
      sessionText: t.said, userText: t.next, rulesText: '', guidance: [], replyLanguage: null,
    }, callModel)
    expect(v.verdict, JSON.stringify(v).slice(0, 400)).toBe('bad_decision')
    if (v.verdict === 'bad_decision') expect([!!v.finding.pain, v.finding.pain?.habit], JSON.stringify(v.finding.pain)).toEqual([true, t.habit])
  }, 200_000)
})
