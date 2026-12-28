/**
 * The session's short first sentence before a tool goes out when the model BEGINS the tool call, not when
 * the whole call is written. 2026-12-28, voice mode on real use: the sentence was held 1.2 to 3.0 s in 5 of
 * 7 rounds, because a reply under 24 words waits to be judged and the only sign that no judgement is due
 * (a tool follows) came with the complete call. Non-ASCII test data as \u escapes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-tool-starting'))
const { frames } = vi.hoisted(() => ({ frames: [] as Array<{ event: string; data: { delta?: string } }> }))
vi.mock('../../src/web/sse-channels.js', () => ({
  emitSse: (_key: string, event: string, data: { delta?: string }) => { frames.push({ event, data }) },
  attachSse: () => {},
  sseConnCount: () => 0,
  closeAllSseChannels: () => {},
}))
vi.mock('../../src/core/reply-language-gate-setting.js', async (orig) => ({ ...await orig<object>(), liveHoldScript: () => 'han' }))

import { LiveReplyHold } from '../../src/lib/reply-language-live.js'
import { emitSessionEventSse } from '../../src/web/session-event-sse.js'
import { forwardJsonlLine } from '../../src/web/ws/bridge-registry.js'

// "Let me look at the log first."
const ZH = '\u6211\u5148\u53bb\u770b\u4e00\u773c\u65e5\u5fd7\u3002'
const EN = 'Let me look at the posts on the north side first.'
const drawn = () => frames.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')
const root = path.resolve(import.meta.dirname, '../..')

describe('words before a tool call go out when the call begins', () => {
  beforeEach(() => { frames.length = 0 })

  it('the phone stream: at once, and once', async () => {
    const send = (name: string, d: Record<string, unknown>) => emitSessionEventSse('s1', name, { sessionId: 's1', ...d }, 'session-runner')
    await send('session:text-delta', { msgId: 'a', delta: ZH })
    expect(drawn()).toBe('')
    await send('session:tool-starting', { msgId: 'a' })
    // Closed with a blank line: the phone's voice takes a last sentence for whole only once something follows it.
    expect(drawn()).toBe(`${ZH}\n\n`)
    await send('session:tool-use', { msgId: 'a', toolName: 'Read', toolUseId: 't1', input: {} })
    await send('session:tool-starting', { msgId: 'b' })
    expect(drawn()).toBe(`${ZH}\n\n`)
  })

  it('the phone stream: words long enough to show at once are closed too when the tool begins, and words that end a line are not', async () => {
    const send = (name: string, d: Record<string, unknown>) => emitSessionEventSse('s4', name, { sessionId: 's4', ...d }, 'session-runner')
    const long = ZH.repeat(4)
    await send('session:text-delta', { msgId: 'a', delta: long })
    expect(drawn()).toBe(long)
    await send('session:tool-starting', { msgId: 'a' })
    expect(drawn()).toBe(`${long}\n\n`)
    frames.length = 0
    await send('session:text-delta', { msgId: 'b', delta: `${long}\n` })
    await send('session:tool-starting', { msgId: 'b' })
    expect(drawn()).toBe(`${long}\n`)
  })

  it('a reply sent back before any of it showed leaves nothing to close: no blank row', () => {
    const hold = new LiveReplyHold()
    hold.text('a', EN, 'han')
    hold.sentBack(['a'])
    expect(hold.stepEnds('han')).toBe('')
  })

  it('a progress line in another language still never shows', async () => {
    const send = (name: string, d: Record<string, unknown>) => emitSessionEventSse('s2', name, { sessionId: 's2', ...d }, 'session-runner')
    await send('session:text-delta', { msgId: 'a', delta: EN })
    await send('session:tool-starting', { msgId: 'a' })
    await send('session:tool-use', { msgId: 'a', toolName: 'Read', toolUseId: 't1', input: {} })
    expect(drawn()).toBe('')
  })

  it('the companion stream of a host session: at once; a text block that begins lets nothing go', () => {
    const line = (event: Record<string, unknown>) => forwardJsonlLine('s3', JSON.stringify({ type: 'stream_event', event }))
    line({ type: 'message_start', message: { id: 'm1' } })
    line({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    line({ type: 'content_block_delta', delta: { type: 'text_delta', text: ZH } })
    line({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
    expect(drawn()).toBe('')
    line({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't', name: 'Bash', input: {} } })
    expect(drawn()).toBe(`${ZH}\n\n`)
  })
})

/** Every view that lets held words go at a tool, read from the source: a new one must take the early sign too. */
describe('every view that holds words hears that a tool call begins', () => {
  /** The voice conversation's hold is fed by its hook. */
  const FED_BY: Record<string, string> = { 'web/src/voice/voice-answer.ts': 'web/src/hooks/useVoiceConversation.ts' }
  const files = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : [])
  const holders = [...files('src/web'), ...files('src/core'), ...files('web/src')]
    .filter((f) => /\.(toolStarts|stepEnds)\(/.test(fs.readFileSync(path.join(root, f), 'utf8')))

  it('finds them', () => { expect(holders.length).toBeGreaterThanOrEqual(6) })
  it.each(holders)('%s', (file) => {
    expect(fs.readFileSync(path.join(root, FED_BY[file] ?? file), 'utf8')).toMatch(/SESSION_TOOL_STARTING|'session:tool-starting'|'content_block_start'/)
  })
})
