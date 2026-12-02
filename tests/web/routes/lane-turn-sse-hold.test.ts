/**
 * The phone's lane chat frames (src/web/routes/lane-turn-sse.ts) hold a reply that does not read
 * in the user's language while it streams (src/lib/reply-language-live.ts): a reply the turn-end
 * check sends back never reaches the phone; words before a tool go out ahead of it, and a reply
 * that stays goes out before the turn's end frame. 2026-12-02, Walnut's lead agent for the user.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Script } from '../../../src/lib/reply-language.js'

let holdScript: Script | null = 'han'
vi.mock('../../../src/core/reply-language-gate-setting.js', () => ({ liveHoldScript: () => holdScript }))

import { bus, EventNames } from '../../../src/core/event-bus.js'
import { subscribeLaneTurnFrames } from '../../../src/web/routes/lane-turn-sse.js'

const SID = 'lane-hold-session-1'
const HELD = 'The deploy went out and every check passed on production today.'
// "Deployed, every check passed." in the user's script.
const ZH = '\u5df2\u7ecf\u4e0a\u7ebf\uff0c\u6bcf\u9879\u68c0\u67e5\u90fd\u901a\u8fc7\u4e86\u3002'
const emit = (name: string, data: Record<string, unknown>) => bus.emit(name, { sessionId: SID, ...data }, ['main-ai'], { source: 'session-runner' })

function relay(name: string) {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = []
  const r = subscribeLaneTurnFrames(name, (event, data) => frames.push({ event, data: data as Record<string, unknown> }))
  r.setSessionId(SID)
  const text = () => frames.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')
  return { r, frames, text }
}

describe('lane chat frames hold a reply for its language', () => {
  it('a reply sent back never reaches the phone; words before a tool in his language and the rewrite do, in order', () => {
    const { r, frames, text } = relay('lane-hold-test-1')
    try {
      // 2026-12-02: a progress line in another language never goes out (his setting names progress lines too).
      emit(EventNames.SESSION_TEXT_DELTA, { delta: 'Let me read the deploy log first, then I will tell you.', msgId: 'm00' })
      emit(EventNames.SESSION_TOOL_USE, { toolName: 'Bash', toolUseId: 't0', input: { command: 'ls' } })
      expect(frames.map((f) => f.event)).toEqual(['tool'])
      frames.length = 0
      emit(EventNames.SESSION_TEXT_DELTA, { delta: ZH, msgId: 'm0' })
      emit(EventNames.SESSION_TOOL_USE, { toolName: 'Bash', toolUseId: 't1', input: { command: 'cat log' } })
      expect(frames.map((f) => f.event)).toEqual(['text-delta', 'tool'])
      emit(EventNames.SESSION_TEXT_DELTA, { delta: HELD, msgId: 'm1' })
      emit(EventNames.SESSION_REPLY_SENT_BACK, { msgIds: ['m1'] })
      emit(EventNames.SESSION_TEXT_DELTA, { delta: ' late words', msgId: 'm1' })
      emit(EventNames.SESSION_TEXT_DELTA, { delta: ZH, msgId: 'm2' })
      r.settle()
      expect(text()).toBe(`${ZH}${ZH}`)
    } finally {
      r.dispose()
    }
  })

  it('a reply that stays goes out when the turn settles, before its end frame', () => {
    const { r, frames, text } = relay('lane-hold-test-2')
    try {
      emit(EventNames.SESSION_TEXT_DELTA, { delta: HELD, msgId: 'm3' })
      expect(frames).toEqual([])
      r.settle()
      expect(text()).toBe(HELD)
    } finally {
      r.dispose()
    }
  })

  it('with the gate off every word goes out as it comes', () => {
    holdScript = null
    const { r, text } = relay('lane-hold-test-3')
    try {
      emit(EventNames.SESSION_TEXT_DELTA, { delta: HELD, msgId: 'm4' })
      expect(text()).toBe(HELD)
    } finally {
      r.dispose()
      holdScript = 'han'
    }
  })
})
