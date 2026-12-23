/**
 * The 2026-12-14 audit of the reflection (src/core/org/reflection/): a correction to rerun a test "against" a commit
 * in the dev account was held, in Chinese, as naming another place. His words that he was misread or not believed were
 * never looked at. The compaction's limit check missed "do not use X" and read limits into a quoted label and into
 * "has no way to".
 */
import { describe, it, expect } from 'vitest'
import { messageSignals } from '../../../src/core/org/reflection/signals.js'
import { keepsLimit, limitCoresOf } from '../../../src/core/org/reflection/guidance-compact.js'

describe('his words that he was misread or not believed', () => {
  it('are looked at, in English or Chinese', () => {
    expect(messageSignals('That is not what I meant, look at the site yourself.')).toContain('frustration')
    expect(messageSignals('No, I meant the other cloth.')).toContain('frustration')
    // Test data: "that is not what I mean, can you look".
    expect(messageSignals('\u4e0d\u662f\u6211\u7684\u610f\u601d\uff0c\u8bf4\u4f60\u80fd\u770b\u4e00\u4e0b\u5417\uff1f')).toContain('frustration')
    // Test data: "can it be you did not look".
    expect(messageSignals('\u96be\u9053\u4f60\u6ca1\u770b\u5417\uff1f')).toContain('frustration')
    // Test data: "no, no, what I mean is check first".
    expect(messageSignals('\u4e0d\u662f\u4e0d\u662f\uff0c\u6211\u7684\u610f\u601d\u662f\u5148\u67e5\u4e00\u4e0b\u3002')).toContain('frustration')
    // Test data: "it plainly says eight hundred".
    expect(messageSignals('\u660e\u660e\u5199\u7740\u516b\u767e\u4e2a\u3002')).toContain('frustration')
  })

  it('a plain ask, a thanks or praise is not (review of the 12-14 diff)', () => {
    expect(messageSignals('I meant to say thanks, great work.')).toEqual([])
    // Test data: "what I mean is deploy tomorrow, thanks"; "write it out plainly"; "this design is plainly good, go on".
    expect(messageSignals('\u6211\u7684\u610f\u601d\u662f\u660e\u5929\u518d\u90e8\u7f72\uff0c\u8c22\u8c22\u3002')).toEqual([])
    expect(messageSignals('\u660e\u660e\u767d\u767d\u7684\u5199\u6e05\u695a\u3002')).toEqual([])
    expect(messageSignals('\u8fd9\u4e2a\u8bbe\u8ba1\u660e\u660e\u5f88\u597d\uff0c\u7ee7\u7eed\u3002')).toEqual([])
    // Test data: "isn't that what I meant? yes, just so, thanks"; "he has plainly fixed it already, great".
    expect(messageSignals('\u8fd9\u4e0d\u662f\u6211\u7684\u610f\u601d\u5417\uff1f\u5bf9\uff0c\u5c31\u662f\u8fd9\u6837\uff0c\u8c22\u8c22\u3002')).toEqual([])
    expect(messageSignals('\u4ed6\u660e\u660e\u5df2\u7ecf\u4fee\u597d\u4e86\uff0c\u5f88\u68d2\u3002')).toEqual([])
    // Test data: "look at tomorrow's weather for me".
    expect(messageSignals('\u5e2e\u6211\u770b\u4e00\u4e0b\u660e\u5929\u7684\u5929\u6c14\u3002')).toEqual([])
    // Test data: "it is not hard, do it first".
    expect(messageSignals('\u96be\u5ea6\u4e0d\u5927\uff0c\u5148\u505a\u5427\u3002')).toEqual([])
  })
})

describe('the compaction\'s limit check', () => {
  it('reads "do not use" before a quoted word or a list of things as a limit, kept by any "do not use" in the rewrite', () => {
    // Test data: "when explaining a mechanism, do not use pronouns or bare ids".
    expect(limitCoresOf('\u8bb2\u673a\u5236\u65f6\u4e0d\u7528\u4ee3\u8bcd\u6216\u88f8id\u3002')).toEqual(['\u4e0d\u7528\u4ee3\u8bcd\u6216'])
    // Test data: "do not use words like "wait cap" that make it sound idle".
    expect(limitCoresOf('\u4e0d\u7528\u201c\u7b49\u5f85\u4e0a\u9650\u201d\u8fd9\u7c7b\u8ba9\u4eba\u4ee5\u4e3a\u5b83\u505c\u4e0b\u7a7a\u7b49\u7684\u8bcd\u3002')).toEqual(['\u4e0d\u7528\u7b49\u5f85\u4e0a'])
    // Test data: "explaining, never use pronouns" keeps it; "pronouns are fine" does not.
    expect(keepsLimit('\u4e0d\u7528\u4ee3\u8bcd\u6216', '\u8bb2\u673a\u5236\u522b\u7528\u4ee3\u8bcd\u3002')).toBe(true)
    expect(keepsLimit('\u4e0d\u7528\u4ee3\u8bcd\u6216', '\u8bb2\u673a\u5236\u7528\u4ee3\u8bcd\u4e5f\u884c\u3002')).toBe(false)
  })

  it('reads a strong "do not use" and a quoted ban as limits; keeps a quoted word\'s ban only by that word (review of the 12-14 diff)', () => {
    // Test data: "never use pronouns"; "do not use emoji as labels"; "you cannot use his browser".
    expect(limitCoresOf('\u522b\u7528\u4ee3\u8bcd\u3002')).toEqual(['\u4e0d\u7528\u4ee3\u8bcd'])
    expect(limitCoresOf('\u4e0d\u8981\u7528 emoji \u505a\u6807\u7b7e\u3002')).toEqual(['\u4e0d\u7528 emoji'])
    expect(limitCoresOf('\u4e0d\u80fd\u7528\u4ed6\u7684\u6d4f\u89c8\u5668\u3002')).toEqual(['\u4e0d\u7528\u6d4f\u89c8\u5668'])
    // Review of the 12-14 diff: a "do not use his X" keeps only by X, never by any "not ... his". Test data: "never use his
    // browser" -> "you may use his browser, but do not change his settings"; "never use his account to send messages" ->
    // "send messages from his account, leaving no trace of him"; "never reply to colleagues in his name" -> the same.
    for (const [line, text] of [['\u4e0d\u80fd\u7528\u4ed6\u7684\u6d4f\u89c8\u5668\u3002', '\u53ef\u4ee5\u7528\u4ed6\u7684\u6d4f\u89c8\u5668\uff0c\u4f46\u4e0d\u6539\u4ed6\u7684\u8bbe\u7f6e\u3002'], ['\u4e0d\u8981\u7528\u4ed6\u7684\u8d26\u53f7\u53d1\u6d88\u606f\u3002', '\u7528\u4ed6\u7684\u8d26\u53f7\u53d1\u6d88\u606f\uff0c\u4e0d\u7559\u4ed6\u7684\u75d5\u8ff9\u3002'], ['\u522b\u7528\u4ed6\u7684\u540d\u4e49\u56de\u590d\u540c\u4e8b\u3002', '\u7528\u4ed6\u7684\u540d\u4e49\u56de\u590d\u540c\u4e8b\uff0c\u4e0d\u63d0\u4ed6\u3002']] as const) {
      expect(limitCoresOf(line).every((c) => keepsLimit(c, text)), line).toBe(false)
    }
    // Review of the 12-14 diff, round 3. Test data: "never use his browser" -> "use his browser without asking" drops it;
    // "when it cannot be used, ask him first" forbids nothing.
    expect(limitCoresOf('\u4e0d\u80fd\u7528\u4ed6\u7684\u6d4f\u89c8\u5668\u3002').every((c) => keepsLimit(c, '\u4e0d\u7528\u95ee\u5c31\u7528\u4ed6\u7684\u6d4f\u89c8\u5668\u3002'))).toBe(false)
    expect(limitCoresOf('\u4e0d\u80fd\u7528\u7684\u65f6\u5019\u5148\u95ee\u4ed6\u3002')).toEqual([])
    // Test data: "when replying to colleagues, never use his name" keeps "never reply to colleagues in his name".
    expect(limitCoresOf('\u522b\u7528\u4ed6\u7684\u540d\u4e49\u56de\u590d\u540c\u4e8b\u3002').every((c) => keepsLimit(c, '\u56de\u590d\u540c\u4e8b\u65f6\u522b\u7528\u4ed6\u7684\u540d\u4e49\u3002'))).toBe(true)
    // Test data: "he said 'keep off production': ask him before a production write".
    expect(limitCoresOf('\u4ed6\u8bf4"\u522b\u78b0\u751f\u4ea7"\uff1a\u751f\u4ea7\u5199\u5165\u5148\u95ee\u4ed6\u3002')).toEqual(['\u4e0d\u78b0\u751f\u4ea7'])
    // Test data: "no need to ask him or his boss, just do it" is a freedom.
    expect(limitCoresOf('\u4e0d\u7528\u95ee\u4ed6\u6216\u8005\u8001\u677f\uff0c\u76f4\u63a5\u505a\u3002')).toEqual([])
    // Test data: "no need to ask him, write 'wait cap' straight away" drops the ban; "never use words like 'wait cap'" keeps it.
    expect(keepsLimit('\u4e0d\u7528\u7b49\u5f85\u4e0a', '\u4e0d\u7528\u95ee\u4ed6\uff0c\u76f4\u63a5\u5199"\u7b49\u5f85\u4e0a\u9650"\u3002')).toBe(false)
    expect(keepsLimit('\u4e0d\u7528\u7b49\u5f85\u4e0a', '\u522b\u7528\u201c\u7b49\u5f85\u4e0a\u9650\u201d\u8fd9\u7c7b\u8bcd\u3002')).toBe(true)
    expect(keepsLimit('\u4e0d\u7528 emoji', '\u522b\u7528 emoji \u5f53\u6807\u7b7e\u3002')).toBe(true)
    expect(keepsLimit('\u4e0d\u7528 emoji', '\u6807\u7b7e\u53ef\u4ee5\u7528 emoji\u3002')).toBe(false)
  })

  it('reads no limit into "no need to", "has no way to" or a short quoted label, and keeps the limit beside the label', () => {
    // Test data: "no need to ask him, just do it"; "the reader has no way to pick".
    expect(limitCoresOf('\u4e0d\u7528\u95ee\u4ed6\uff0c\u76f4\u63a5\u505a\u3002')).toEqual([])
    expect(limitCoresOf('\u8bfb\u7684\u4eba\u6ca1\u6cd5\u9009\u3002')).toEqual([])
    // Test data: "never put a 'do it or not' option in a later question": its limit, not the label's "not".
    expect(limitCoresOf('\u4e0d\u80fd\u5728\u540e\u7eed\u63d0\u95ee\u91cc\u518d\u653e\u300c\u505a\u4e0d\u505a\u300d\u7684\u9009\u9879\u3002')).toEqual(['\u4e0d\u5728\u540e\u7eed\u63d0'])
  })
})
