/**
 * The one sentence a keeper of Threads reads about parents (thread-rules.ts THREADS_BRANCH_RULE):
 * only while threads_layers is on, and only that many bytes (measured 2026-12-02: 127 with its
 * paragraph break). Off, every keeper's prompt is byte for byte what it was.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREADS_BRANCH_RULE } from '../../../src/core/org/thread-rules.js'
import { THREADS_BRANCH_LINE } from '../../../src/core/sessions/session-context.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { keeperPrompts } from './thread-rule-places.js'

afterEach(() => { threadsLayersFlag.forget() })

describe('the parent rule in a keeper\'s prompt', () => {
  it('is carried by every keeper only with the switch on', () => {
    const off = keeperPrompts().filter((k) => k.keeps)
    for (const k of off) expect(k.text, k.name).not.toContain(THREADS_BRANCH_RULE)
    threadsLayersFlag.set(true)
    const on = keeperPrompts().filter((k) => k.keeps)
    for (const k of on) {
      expect(k.text, k.name).toContain(THREADS_BRANCH_RULE)
      const before = off.find((x) => x.name === k.name)!.text
      expect(Buffer.byteLength(k.text) - Buffer.byteLength(before), k.name).toBe(Buffer.byteLength(THREADS_BRANCH_LINE))
    }
  })

  it('stays one short sentence', () => {
    expect(Buffer.byteLength(THREADS_BRANCH_LINE)).toBeLessThanOrEqual(130)
    expect(THREADS_BRANCH_RULE).toContain('branch_of')
  })
})
