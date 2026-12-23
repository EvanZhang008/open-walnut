/**
 * The phone's session stream (src/web/session-event-sse.ts) when a turn goes on past a reply
 * (`session:reply-held`: a Stop hook's note, or a Codex answer cut off and written again).
 *
 * The phone draws one run of text until a tool, so a frame of the next message ran straight on from the
 * reply before it: "...because the confThe build failed because...".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-event-sse-held'))

const { frames } = vi.hoisted(() => ({ frames: [] as Array<{ event: string; data: { delta?: string } }> }))

vi.mock('../../src/web/sse-channels.js', () => ({
  emitSse: (_key: string, event: string, data: { delta?: string }) => { frames.push({ event, data }) },
  attachSse: () => {},
  sseConnCount: () => 0,
  closeAllSseChannels: () => {},
}))

import { emitSessionEventSse, withoutHeldWords } from '../../src/web/session-event-sse.js'

const send = (sid: string, name: string, d: Record<string, unknown> = {}) => emitSessionEventSse(sid, name, { sessionId: sid, ...d }, 'session-runner')
const drawn = () => frames.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')

describe('the phone stream when the turn goes on past a reply', () => {
  beforeEach(() => { frames.length = 0 })

  it('the next answer starts a paragraph of its own, once', async () => {
    await send('s-cut', 'session:text-delta', { msgId: 'a', delta: 'The build failed because the conf' })
    await send('s-cut', 'session:reply-held', { msgId: 'a', wholeAgain: true })
    await send('s-cut', 'session:text-delta', { msgId: 'b', delta: 'The build failed ' })
    await send('s-cut', 'session:text-delta', { msgId: 'b', delta: 'because the config file is missing.' })
    expect(drawn()).toBe('The build failed because the conf\n\nThe build failed because the config file is missing.')
  })

  it('a tool between the two sets them apart already', async () => {
    await send('s-tool', 'session:text-delta', { msgId: 'a', delta: 'The page is built.' })
    await send('s-tool', 'session:reply-held', { msgId: 'a' })
    await send('s-tool', 'session:tool-use', { toolName: 'Read', toolUseId: 't1', input: {} })
    await send('s-tool', 'session:text-delta', { msgId: 'b', delta: 'I read the log.' })
    expect(drawn()).toBe('The page is built.I read the log.')
  })

  it('a phone that attaches after the reply gets the next answer apart from it too', async () => {
    const snapshot = { isStreaming: true, blocks: [{ type: 'text', content: 'The page is built.', msgId: 'a', stays: true as const }] }
    expect(withoutHeldWords('s-late', snapshot)).toBe(snapshot)
    await send('s-late', 'session:text-delta', { msgId: 'b', delta: 'I read the log.' })
    expect(drawn()).toBe('\n\nI read the log.')
  })
})
