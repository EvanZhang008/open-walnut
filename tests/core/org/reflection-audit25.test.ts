/**
 * The 2026-12-18 audit of the reflection (src/core/org/reflection/step-gate.ts, guidance-limits.ts, state.ts): a dev
 * clause let a write to a place named by its shape pass beside it (a cell code, a name ending in a direction); "deploy to
 * dev" in Chinese was held at its "to"; a node's rewrite that changed a limit's verb read as keeping it; and a busy node
 * spent its judge budget the whole day.
 */
import { describe, it, expect } from 'vitest'
import { keepsLimit, limitCoresOf } from '../../../src/core/org/reflection/guidance-limits.js'
import { DAILY_CALLS_MAX } from '../../../src/core/org/reflection/state.js'

describe('a rewrite that changes the verb of a limit', () => {
  it('drops the limit, while one that keeps the verb keeps it', () => {
    // Test data: "never freeze the old look, never hide the blank space" -> "never freeze, never leave blank space".
    const line = '\u4e0d\u51bb\u7ed3\u65e7\u6837\u3001\u4e0d\u9690\u85cf\u7559\u767d\u3002'
    const core = limitCoresOf(line).find((c) => c.startsWith('\u4e0d\u9690'))!
    expect(core).toBeTruthy()
    expect(keepsLimit(core, '\u4e0d\u51bb\u7ed3\u3001\u4e0d\u7559\u767d\u3002')).toBe(false)
    // Test data: "never hide the empty space".
    expect(keepsLimit(core, '\u4e0d\u9690\u85cf\u7a7a\u767d\u3002')).toBe(true)
    // Test data: "will not / may not / should not hide the blank space", "not ba the blank space hide it".
    for (const t of ['\u4e0d\u4f1a\u9690\u85cf\u7559\u767d\u3002', '\u4e0d\u53ef\u9690\u85cf\u7559\u767d\u3002', '\u4e0d\u5e94\u9690\u85cf\u7559\u767d\u3002', '\u4e0d\u628a\u7559\u767d\u9690\u85cf\u8d77\u6765\u3002']) expect(keepsLimit(core, t), t).toBe(true)
    // Test data: "will not pop up a dialog again" -> "will not send mail again": another verb.
    const modal = limitCoresOf('\u4e0d\u4f1a\u518d\u5f39\u7a97\u3002')[0]!
    expect(keepsLimit(modal, '\u4e0d\u4f1a\u518d\u53d1\u90ae\u4ef6\u3002')).toBe(false)
    expect(keepsLimit(modal, '\u4e0d\u5f39\u7a97\u3002')).toBe(true)
  })
})

describe('the judge budget of a busy node', () => {
  it('takes a day of 44 moments and the 19 left unjudged or late', () => {
    expect(DAILY_CALLS_MAX).toBeGreaterThanOrEqual(64)
  })
})

describe('round 3 of the gate 20 review', () => {

  it('keeps a limit said with "ba" by its verb past the first characters, and a verb a modal starts', () => {
    // Test data: "never hide the blank space" -> "never ba the blank area hide".
    expect(keepsLimit(limitCoresOf('\u4e0d\u9690\u85cf\u7559\u767d\u3002')[0]!, '\u4e0d\u628a\u7559\u767d\u533a\u57df\u9690\u85cf\u3002')).toBe(true)
    // Test data: "never dedupe any card" -> "never repeat any card": another verb.
    expect(keepsLimit(limitCoresOf('\u4e0d\u53bb\u91cd\u4efb\u4f55\u5361\u3002')[0]!, '\u4e0d\u91cd\u590d\u4efb\u4f55\u5361\u7247\u3002')).toBe(false)
    // Test data: "never ba these cards enlarge" -> the same said with "cards" in full: kept by the object's pair (a core
    // said with "ba" holds no verb in its few characters, so a changed verb past them is not told apart: a known limit).
    expect(keepsLimit(limitCoresOf('\u4e0d\u628a\u8fd9\u4e9b\u5361\u52a0\u5927\u3002')[0]!, '\u4e0d\u628a\u8fd9\u4e9b\u5361\u7247\u52a0\u5927\u3002')).toBe(true)
  })
})
