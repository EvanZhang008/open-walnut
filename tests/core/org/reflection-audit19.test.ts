/**
 * The 2026-12-14 audit of the reflection (src/core/org/reflection/): a correction to rerun a test "against" a commit
 * in the dev account was held, in Chinese, as naming another place. His words that he was misread or not believed were
 * never looked at.
 */
import { describe, it, expect } from 'vitest'
import { messageSignals } from '../../../src/core/org/reflection/signals.js'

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

