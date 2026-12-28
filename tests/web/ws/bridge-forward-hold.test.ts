/**
 * A host's session that streams to the companion through its bridge (src/web/ws/bridge-registry.ts
 * forwardJsonlLine) reaches the phone held, as the primary's own stream does
 * (lib/reply-language-live.ts): a progress line in another language never goes out, one in the
 * user's language goes out before its tool, and a reply that stays goes out before the turn ends.
 * 2026-12-02 review: this path sent every delta as it came. Non-ASCII test data as \u escapes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const frames: Array<{ key: string; event: string; data: Record<string, unknown> }> = []
vi.mock('../../../src/web/sse-channels.js', () => ({
  emitSse: (key: string, event: string, data: Record<string, unknown>) => { frames.push({ key, event, data }) },
  sseConnCount: () => 0,
}))
let script: 'han' | null = 'han'
vi.mock('../../../src/core/reply-language-gate-setting.js', () => ({ liveHoldScript: () => script }))

import { forwardJsonlLine } from '../../../src/web/ws/bridge-registry.js'

// "First the posts on the north side, then the gate."
const ZH = '\u5148\u770b\u5317\u8fb9\u7684\u67f1\u5b50\uff0c\u518d\u770b\u95e8\u3002'
const EN = 'Let me look at the posts on the north side first, then at the gate itself.'
let n = 0
const start = (sid: string, id: string) => forwardJsonlLine(sid, JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id } } }))
const say = (sid: string, text: string) => forwardJsonlLine(sid, JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }))
const tool = (sid: string) => forwardJsonlLine(sid, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `tu-${++n}`, name: 'Bash', input: { command: 'ls' } }] } }))
const end = (sid: string) => forwardJsonlLine(sid, JSON.stringify({ type: 'result', subtype: 'success' }))
const text = () => frames.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')

beforeEach(() => { frames.length = 0; script = 'han' })

describe('the companion bridge holds a host session\'s words for the phone', () => {
  it('drops a progress line in another language, lets one in his language go before its tool', () => {
    const sid = 'bridge-hold-1'
    start(sid, 'm1'); say(sid, EN.slice(0, 30)); say(sid, EN.slice(30)); tool(sid)
    expect(frames.map((f) => f.event)).toEqual(['tool'])
    start(sid, 'm2'); say(sid, ZH); tool(sid)
    expect(frames.map((f) => f.event)).toEqual(['tool', 'text-delta', 'tool'])
    // Closed with a blank line: the phone's voice mode takes a last sentence for whole only then.
    expect(text()).toBe(`${ZH}\n\n`)
  })

  it('a reply that stays goes out before the turn\'s end frame; with no script every word goes as it comes', () => {
    const sid = 'bridge-hold-2'
    start(sid, 'm3'); say(sid, EN); end(sid)
    expect(frames.map((f) => f.event)).toEqual(['text-delta', 'turn-end'])
    expect(text()).toBe(EN)
    frames.length = 0
    script = null
    start(sid, 'm4'); say(sid, EN); tool(sid)
    expect(frames.map((f) => f.event)).toEqual(['text-delta', 'text-delta', 'tool'])
    expect(text()).toBe(`${EN}\n\n`)
  })

  it('a reply in another language the Stop check sent back (another message follows, no tool) never goes out', () => {
    const sid = 'bridge-hold-3'
    start(sid, 'm5'); say(sid, EN)
    start(sid, 'm6'); say(sid, ZH + ZH); end(sid)
    expect(text()).toBe(ZH + ZH)
  })
})
