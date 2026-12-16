/**
 * The follow-ups of the 2026-12-16 audit of the reflection (src/core/org/reflection/): the limit check read "bie" inside
 * a word ("elsewhere") as "do not" and refused a merge that kept the limit, and named the limits it saw as pieces of no
 * sentence; the step check held a correction that has the session fix its own draft and ask a non-author to review it
 * again, as a review request in the user's name.
 */
import { describe, it, expect } from 'vitest'
import { keepsLimit, limitCoresOf, limitShownOf } from '../../../src/core/org/reflection/guidance-limits.js'
import { GATE_SYSTEM, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'

describe('"bie" inside a word', () => {
  // Test data: "what he said where to put is never moved elsewhere".
  const ELSEWHERE = '\u4ed6\u6307\u5b9a\u653e\u54ea\u7684\u5185\u5bb9\u4e0d\u632a\u53bb\u522b\u5904\u3002'

  it('sets no limit of its own, and the limit beside it stays whole', () => {
    expect(limitCoresOf(ELSEWHERE)).toEqual(['\u4e0d\u632a\u53bb\u522b\u5904'])
    // Test data: "keep it where he put it, never move it away": the limit is kept.
    expect(keepsLimit(limitCoresOf(ELSEWHERE)[0]!, '\u5185\u5bb9\u653e\u5728\u4ed6\u6307\u5b9a\u7684\u5730\u65b9\uff0c\u4e0d\u632a\u8d70\u3002')).toBe(true)
  })

  // A class guard: each word with "bie" that negates nothing, in a sentence of no limit, gives no core. A new word of
  // the kind is added here and to BIE_WORD_BEFORE / BIE_WORD_AFTER in guidance-limits.ts.
  const WORDS: Array<[string, string]> = [
    ['\u522b\u5904', 'elsewhere'], ['\u522b\u4eba', 'others'], ['\u522b\u7684', 'other ones'], ['\u522b\u6837', 'another way'],
    ['\u522b\u540d', 'an alias'], ['\u522b\u5bb6', 'another shop'], ['\u533a\u522b', 'difference'], ['\u5206\u522b', 'each'],
    ['\u7ea7\u522b', 'level'], ['\u7c7b\u522b', 'kind'], ['\u8bc6\u522b', 'tell apart'], ['\u5dee\u522b', 'gap'],
    ['\u4e2a\u522b', 'a few'], ['\u6027\u522b', 'gender'], ['\u8fa8\u522b', 'discern'], ['\u7279\u522b', 'especially'],
  ]
  it.each(WORDS.map(([word, en]) => ({ word, en })))('the word for "$en" negates nothing', ({ word }) => {
    // Test data: "write down the <word> in the table first".
    expect(limitCoresOf(`\u5148\u5728\u8868\u91cc\u5199\u4e0b${word}\u3002`)).toEqual([])
  })

  it('on its own is still "do not", "bie chu li" (do not handle) included', () => {
    // Test data: "do not handle what he did not say"; "do not mix the two".
    expect(limitCoresOf('\u522b\u5904\u7406\u4ed6\u6ca1\u8bf4\u7684\u3002')).toHaveLength(1)
    expect(limitCoresOf('\u4e24\u7c7b\u95ee\u9898\u522b\u6df7\u5728\u4e00\u8d77\u3002')).toEqual(['\u4e0d\u6df7\u5728\u4e00\u8d77'])
  })
})

describe('a refusal names the limit in the line\'s own words', () => {
  it('as the clause that sets it, never a cut core', () => {
    // Test data: "when writing to him, never pile up low-level mechanisms; the conclusion first".
    const line = '\u5199\u7ed9\u4ed6\u7684\u4e0d\u5806\u5e95\u5c42\u673a\u5236\uff0c\u5148\u8bf4\u7ed3\u8bba\u3002'
    const [core] = limitCoresOf(line)
    expect(limitShownOf(line, core!)).toBe('\u5199\u7ed9\u4ed6\u7684\u4e0d\u5806\u5e95\u5c42\u673a\u5236')
    // Test data: "do not handle what he did not say, ask first": the shown clause keeps "did not", never the read form.
    const two = '\u4e0d\u5904\u7406\u4ed6\u6ca1\u8bf4\u7684\uff0c\u5148\u95ee\u6e05\u695a\u3002'
    expect(limitShownOf(two, limitCoresOf(two)[0]!)).toBe('\u4e0d\u5904\u7406\u4ed6\u6ca1\u8bf4\u7684')
    expect(limitShownOf('Never post in his name; ask first.', 'not post name')).toBe('Never post in his name')
  })
})

describe('a review of the agent\'s own work by another agent', () => {
  it('is no step of the user\'s, unless a person or his account is named', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(18)
    expect(GATE_SYSTEM).toContain('having another AI agent or model review the agent\'s own work')
    expect(GATE_SYSTEM).toContain('unless the instruction names a person to ask or a review request sent through his account')
  })
})
