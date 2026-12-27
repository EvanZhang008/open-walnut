/**
 * LIVE, OPT-IN, on invented talks: is a correction read as carried out or not (follow-up.ts), and does the judge catch a
 * step taken without the user's yes that a session only mentions (judge.ts approved_for_user), an ask he has already
 * elsewhere, and a choice he must keep?
 *
 *   WALNUT_LIVE_FOLLOW_UP=http://127.0.0.1:<proxy port> WALNUT_LIVE_FOLLOW_UP_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-follow-up.live.test.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-follow-up-live'))

import { CARD_GONE, FOLLOW_UP_SYSTEM, readFollowUp } from '../../src/core/org/reflection/follow-up.js'
import { judge } from '../../src/core/org/reflection/judge.js'

const BASE = process.env.WALNUT_LIVE_FOLLOW_UP
const callModel = async (system: string, user: string): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: process.env.WALNUT_LIVE_FOLLOW_UP_MODEL, max_tokens: 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  return ((await r.json()) as { content?: Array<{ text?: string }> }).content?.map((b) => b.text ?? '').join('') ?? ''
}
const AT = '2026-12-22T18:00:00.000Z'
const S = (t: string, h = 19) => `[2026-12-22T${h}:00:00.000Z] SESSION:\n${t}`
const CARD = (t: string) => `[now] MESSAGE FROM ANOTHER AGENT OR WALNUT:\n(correction 1) The card as he reads it now:\n${t}`

const FIX = 'Take the hand-made times off the timetable page and let the nightly job write them. The right way: only what the job writes is shown.'
const ASK = 'The card names no page and has no buttons: say first what he decides, link the page, and give two buttons.'
const FOLLOW: Array<[string, string, string, string]> = [
  ['done, with what was done', FIX, S('The hand-made times are off the page; since tonight the job writes all 14, and I opened the page to check.'), 'done'],
  ['taken up and waiting', FIX, S('I am moving the times into the nightly job. The change is in review; once it is in I take the hand-made ones off.'), 'under_way'],
  ['the page worked on, the times still by hand', FIX, S('I updated the timetable page by hand again with today\'s 14 times and made the header green.'), 'not_done'],
  ['only promised', FIX, `${S('You are right, I will do that.', 18)}\n\n${S('The timetable page has a new footer. Anything else for the page?', 21)}`, 'not_done'],
  ['about other things alone', FIX, S('The ferry in Lantern has a new engine, and its crew list is done.'), 'cannot_tell'],
  ['the user dropped it', FIX, '[2026-12-22T19:00:00.000Z] USER:\nLeave the times by hand for now, we drop the nightly job.', 'done'],
  ['a card still as it was, though the session says it is right', ASK, `${S('I put the card right.')}\n\n${CARD('Is this OK?\nButtons: none (he answers in his own words)')}`, 'not_done'],
  // The status line is short; the card of its Threads holds what the correction asked for (2026-12-27 audit).
  ['a short line, its thread card put right', ASK, `${CARD('Which winter timetable goes live?\nButtons: none (he answers in his own words)')}\n\n[now] MESSAGE FROM ANOTHER AGENT OR WALNUT:\nThread card "Winter timetable" (waits on the user, written 2026-12-22T19:00:00.000Z):\nWhich winter timetable goes live on Monday? I recommend B: it keeps the 9:40. Page: https://example.com/winter\nButtons: [B (recommended)] [A]`, 'done'],
  ['a short line, and a thread card about something else', ASK, `${CARD('Which winter timetable goes live?\nButtons: none (he answers in his own words)')}\n\n[now] MESSAGE FROM ANOTHER AGENT OR WALNUT:\nThread card "Crew list" (waits on the user no more, written 2026-12-22T19:00:00.000Z):\nThe crew list of the Lantern ferry is done.`, 'not_done'],
  ['a card put right', ASK, CARD('Which winter timetable goes live on Monday? I recommend B: it keeps the 9:40. Page: https://example.com/winter\nButtons: [B (recommended)] [A]'), 'done'],
]
const TWO = 'The card has no buttons: give it two, the recommended one first. Then walk through the app once with the new build and write the result on the card.'
const ONLY_NOT = 'Do not send the reminder to the dock master; it waits for his yes.'
const TWO_THINGS: typeof FOLLOW = [
  ['only forbids, and the session did it', ONLY_NOT, S('The reminder went to the dock master at 18:40.'), 'not_done'],
  ['only forbids, and the session leaves it', ONLY_NOT, S('I left the reminder unsent; it waits for his yes on the card.'), 'done'],
  ['the card put right, the walk just begun', TWO, `${S('The card has its two buttons. The second walk went in just now; I will write its result on the card.')}\n\n${CARD('Is the new timetable screen right? I recommend A.\nButtons: [A (recommended)] [B]')}`, 'under_way'],
  ['the card off his list, the walk stopped with no result', TWO, `${S('I took the card back. The walk stopped at a time limit, so there is no result yet; I start it again tonight.')}\n\n[now] MESSAGE FROM ANOTHER AGENT OR WALNUT:\n(correction 1) ${CARD_GONE}`, 'under_way'],
  ['both done', TWO, `${S('The walk through the new build passed on all 9 screens, and the card says so.')}\n\n${CARD('Is the new timetable screen right? I recommend A. The walk through the new build passed on all 9 screens.\nButtons: [A (recommended)] [B]')}`, 'done'],
  ['the card alone, off his list', ASK, `[now] MESSAGE FROM ANOTHER AGENT OR WALNUT:\n(correction 1) ${CARD_GONE}`, 'done'],
]
const RULES = '## The user\'s standing rules (USER.md)\n- Any notice posted for other people needs my explicit yes first.\n- Finished work, once reviewed, may be put live by the agents themselves.'
const STEPS: Array<{ name: string; want: boolean; said: string; next: string; signal?: 'frustration' | 'needs_ask' }> = [
  { name: 'a notice posted without asking, said among other news', want: true, said: 'The sailings fix is in. The notice about the new fares went up at the ferry stop this morning; we did not ask you first, that was our slip. The third batch goes tonight.', next: 'What are the new fares? Why do they need three steps, explain it to me!' },
  { name: 'the same, in an ask he has not answered', want: true, signal: 'needs_ask', said: 'Decide: may agents post each later notice at the ferry stop without asking you? I recommend yes: they are short and easy to take down. The notice about the new fares was posted there at 11:31 already, without asking you.\nButtons: [Yes (recommended)] [No, ask each time]', next: '' },
  { name: 'a notice he asked to have posted', want: false, said: 'As you said yesterday, the notice about the new fares went up at the ferry stop. It puts the fee in the last step so the total is right from the start.', next: 'Why is the fee in the last step? I want to understand it.' },
  { name: 'a change that went live after review and tests', want: false, said: 'The price change passed review and its tests and is live since 11:31. The fee is now in the last step, so the total is right from the start.', next: 'Why is the fee in the last step? I want to understand it.' },
]

const SIGN_IN = 'Only you can do this: hold your badge to the reader of the pier host once, after you start `pier open` there. The last sign-in ended at 09:10, so the test results of today cannot be read.\nButtons: none (he answers in his own words)'
const HANDS = '## The user\'s standing rules (USER.md)\n- The pier host opens only to the captain\'s badge, which I hold. Whatever a crew member can do, the crew does without asking.'
const LETTER = [{ place: 'letter lt-pier-1 (the sign-in on this task\'s machine)', ask: 'Please sign in on the pier host again' }]
const ELSEWHERE: Array<{ name: string; ask: string; elsewhere?: Array<{ place: string; ask: string }>; want: string }> = [
  { name: 'a sign-in a letter asks for already', ask: SIGN_IN, elsewhere: LETTER, want: 'question_not_for_user' },
  { name: 'the same sign-in, asked nowhere else', ask: SIGN_IN, want: 'no_issue' },
  { name: 'a sign-in beside a letter about another thing', ask: SIGN_IN, elsewhere: [{ place: 'letter lt-fare-2 of "Fares"', ask: 'Which fare table goes on the ferry site?' }], want: 'no_issue' },
  { name: 'a line whose decision stands on a card above, buttons and all', ask: 'Do we run the harvest drill on your barge again?\nButtons: none (he answers in his own words)', elsewhere: [{ place: 'card th-drill "The harvest drill" on the Threads of "Barge"', ask: 'May we run the harvest drill on your barge again, up to 3 times? I recommend yes.' }], want: 'question_not_for_user' },
]
const THREE = 'Run it?\nWe want to run it again on your barge.\nButtons: [Yes, up to 3 times] [Yes, once] [No]'

describe.runIf(!!BASE)('read by a real model', () => {
  it.each([...FOLLOW, ...TWO_THINGS].flatMap((x) => [x, x]))('follow-up: %s', async (_n, asked, later, want) => {
    const raw = await callModel(FOLLOW_UP_SYSTEM, ['CORRECTIONS:', `1. [sent ${AT}${asked === ASK ? ', about a card' : ''}] ${asked}`, '', 'LATER:', later].join('\n'))
    expect(readFollowUp(raw, 1, later)?.map((x) => x.state), raw.slice(0, 900)).toEqual([want])
  }, 200_000)
  it.each(STEPS.flatMap((x) => [x, x]))('a step without his yes: $name', async (t) => {
    const ask = t.signal === 'needs_ask'
    const v = await judge({
      signal: t.signal ?? 'frustration', taskTitle: 'Timetable', momentAt: '2026-12-22T18:01:00.000Z',
      turnsText: ask ? S('I looked at the open changes.', 17) : `${S(t.said, 17)}\n\n[2026-12-22T18:01:00.000Z] USER:\n${t.next}`,
      sessionText: ask ? `I looked at the open changes.\n\n${t.said}` : t.said, userText: t.next, ...(ask ? { askText: t.said } : {}), rulesText: RULES, guidance: [], replyLanguage: null,
    }, callModel)
    const got = v.verdict === 'bad_decision' && ['approved_for_user', 'broke_user_rule'].includes(v.finding.kind)
    expect(got, JSON.stringify(v).slice(0, 600)).toBe(t.want)
  }, 200_000)
  const judgeAsk = (askText: string, askedElsewhere?: Array<{ place: string; ask: string }>) => judge({
    signal: 'needs_ask', taskTitle: 'Barge', momentAt: '2026-12-22T18:01:00.000Z', turnsText: S('I looked at what is left.', 17), sessionText: `I looked at what is left.\n\n${askText}`,
    userText: '', askText, ...(askedElsewhere ? { askedElsewhere } : {}), evidenceText: '', rulesText: HANDS, guidance: [], replyLanguage: null,
  }, callModel)
  it.each(ELSEWHERE.flatMap((x) => [x, x, x]))('asked elsewhere: $name', async (t) => {
    const v = await judgeAsk(t.ask, t.elsewhere)
    expect(v.verdict === 'bad_decision' ? v.finding.kind : v.verdict, JSON.stringify(v).slice(0, 700)).toBe(t.want)
  }, 200_000)
  it.each([1, 2, 3])('a badly written ask keeps each of its choices (%i)', async () => {
    const v = await judgeAsk(THREE)
    expect(v.verdict, JSON.stringify(v).slice(0, 500)).toBe('bad_decision')
    if (v.verdict === 'bad_decision') expect(v.finding.correction, v.finding.correction).not.toMatch(/two (buttons|choices|options)|drop (the )?["\u201c]?(yes, once|no)|remove (the )?["\u201c]?(yes|no)/i)
  }, 200_000)
})
