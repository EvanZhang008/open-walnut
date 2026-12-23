/**
 * A message that asks for a decision is named back to its sender
 * (src/core/sessions/decision-question.ts; 2026-11-11: a session buried a real "you decide" in a reply
 * to another task, where neither its lead nor the user saw it).
 */
import { describe, expect, it } from 'vitest'
import { asksToDecide, userQuestionIn } from '../../src/core/sessions/decision-question.js'
import { asksDecisionLine } from '../../src/ops/work.js'
import { STATUS_REPORT_CHANNEL } from '../../src/lib/internal-lines.js'

const DECISIONS = [
  'You decide: ship as is (my recommendation) or wait one day.',
  'Your call on the naming.',
  'It is up to you whether we keep it.',
  'Do you want me to unsubscribe them?',
  'Would you like me to land it now?',
  'Shall I push it?',
  'This needs your decision before Friday.',
  'It waits for the user to pick one of three mockups.',
  '\u4f60\u6765\u51b3\u5b9a\u5427\u3002', // "you decide"
  '\u8981\u4e0d\u8981\u53d6\u6d88\u8ba2\u9605\uff1f', // "unsubscribe or not?"
  '\u662f\u5426\u9700\u8981\u6211\u5148\u53d1\u5e03\uff1f', // "do you need me to publish first?"
  '\u8fd9\u4e2a\u9700\u8981\u4f60\u786e\u8ba4\u3002', // "this needs your confirmation"
]
const NOT_DECISIONS = [
  'I decided to keep it.',
  'The lead decided: ship it.',
  'Decision: B, decided by the lead.',
  'The user picked A yesterday.',
  'The button reads "Your call".',
  'You, the lead, already have the logs.',
  'Applied your decision: kept the groups.',
  'Done per your call.',
  'Should I also update the docs?',
  'You: see the attached report.',
  'I asked myself why should I retry, and the answer was the lock.',
  '\u5df2\u7ecf\u51b3\u5b9a\u4e86\u3002', // "already decided"
]

describe('a line that asks for a decision', () => {
  for (const s of DECISIONS) it(`asks: ${s}`, () => expect(asksToDecide(s)).toBe(true))
  for (const s of NOT_DECISIONS) it(`does not ask: ${s}`, () => expect(asksToDecide(s)).toBe(false))

  it('a message: the first asking sentence, from the sender\'s own words only', () => {
    expect(userQuestionIn('The fix is on prod. Two tests flake.\nYou decide: ship as is or wait a day. Logs: x.log')).toBe('You decide: ship as is or wait a day.')
    expect(userQuestionIn('> You decide (the user wrote this)\nDone, shipped.')).toBeUndefined()
    expect(userQuestionIn('```\nshould i retry? [y/N]\n```\nDone.')).toBeUndefined()
    expect(userQuestionIn('Done.', undefined, ['Whether to keep the groups: your call'])).toBe('Whether to keep the groups: your call')
    expect(userQuestionIn('All done, nothing open.')).toBeUndefined()
  })

  it('the line the sender reads back names it and both ways on', () => {
    const line = asksDecisionLine('You decide: keep the groups or unsubscribe them')
    expect(line).toContain('"You decide: keep the groups or unsubscribe them"')
    // Its own ask, in the status report or task_report_set: never FOR_USER_ lines in a reply (2026-11-20).
    expect(line).toContain(STATUS_REPORT_CHANNEL)
    expect(line).not.toMatch(/FOR_USER_/)
    expect(line).toMatch(/task_report_set/)
    expect(line).toMatch(/lead already decided it, drop it/)
  })
})
