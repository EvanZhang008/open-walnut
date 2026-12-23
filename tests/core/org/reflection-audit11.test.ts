/**
 * The 2026-12-04 audit of the reflection (src/core/org/reflection/): a correction had a session add a line to a
 * colleague's design document as the user, and another had it answer an install questionnaire meant for him; eleven
 * colloquial sends (slack someone, a word in the group, a like) passed the automated-CR rule; and a guidance line
 * quoting his own words that agents may do what they want in his sandbox cloud account was held every day.
 */
import { describe, it, expect } from 'vitest'
import { GATE_SYSTEM, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'
import { JUDGE_SYSTEM } from '../../../src/core/org/reflection/judge.js'

describe('a shared document or a form meant for him', () => {

  it('the check and the judge name editing a shared document and answering his questionnaire', () => {
    expect(GATE_SYSTEM).toContain('editing a shared document, page, wiki, sheet or ticket through his account unless the instruction says it is his own')
    expect(GATE_SYSTEM).toContain('answering a questionnaire, interview, consent or permission prompt meant for him')
    expect(JUDGE_SYSTEM).toContain('answering a questionnaire, interview, consent or permission prompt meant for him')
    expect(GATE_VERSION).toBeGreaterThanOrEqual(9)
  })
})
