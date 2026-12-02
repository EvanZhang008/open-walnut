/**
 * A reply the turn-end reply-language check sent back leaves the live chat at once
 * (src/core/sessions/reply-sent-back.ts): the server's stream buffer drops its text, so a browser
 * that subscribes while the rewrite streams never gets it, and `session:reply-sent-back` tells
 * every open chat to stop drawing it. 2026-12-02, CEO for the user: he sees nothing of a held reply.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { sessionStreamBuffer } from '../../src/web/session-stream-buffer.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { sendReplyBackLive } from '../../src/core/sessions/reply-sent-back.js'

const SID = 'sent-back-test-session'
const HELD = 'The deploy went out at ten and every check passed on the first try.'

describe('the stream buffer drops a reply sent back for its language', () => {
  beforeEach(() => sessionStreamBuffer.clear(SID))

  it('drops the final reply of the turn and keeps its steps', () => {
    sessionStreamBuffer.appendTextDelta(SID, 'Checking the deploy.', 'msg_1')
    sessionStreamBuffer.appendToolUse(SID, 'tu_1', 'Bash', { command: 'ls' }, undefined, undefined, undefined, undefined, 'msg_1')
    sessionStreamBuffer.appendToolResult(SID, 'tu_1', 'ok')
    sessionStreamBuffer.appendThinkingDelta(SID, 'Summing up.', 'msg_2')
    sessionStreamBuffer.appendTextDelta(SID, HELD.slice(0, 20), 'msg_2')
    sessionStreamBuffer.appendTextDelta(SID, HELD.slice(20), 'msg_2')
    const before = sessionStreamBuffer.getSnapshot(SID)

    const out = sessionStreamBuffer.dropSentBackReply(SID)

    expect(out).toEqual({ msgIds: ['msg_2'], dropped: 1 })
    const snap = sessionStreamBuffer.getSnapshot(SID)
    expect(JSON.stringify(snap.blocks)).not.toContain(HELD.slice(20))
    expect(snap.blocks.map((b) => b.type)).toEqual(['text', 'tool_call', 'thinking'])
    expect(snap.seq).toBeGreaterThan(before.seq)
  })

  // Review 2026-12-02: a Stop answer that came after the hook gave up, when the next turn's reply
  // already streamed, hid that reply.
  it('drops nothing when the reply last now is not the one the Stop call was about', () => {
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_held')
    expect(sessionStreamBuffer.lastReplyMsgId(SID)).toBe('msg_held')
    sessionStreamBuffer.appendTextDelta(SID, 'The next turn\'s reply.', 'msg_next')
    expect(sessionStreamBuffer.dropSentBackReply(SID, 'msg_held')).toEqual({ msgIds: [], dropped: 0 })
    expect(sessionStreamBuffer.isSentBack(SID, 'msg_next')).toBe(false)
    expect(sessionStreamBuffer.dropSentBackReply(SID, 'msg_next')).toEqual({ msgIds: ['msg_next'], dropped: 1 })
  })

  it('keeps a late delta of the held message out, and the rewrite streams as its own block', () => {
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_held')
    sessionStreamBuffer.dropSentBackReply(SID)
    sessionStreamBuffer.appendTextDelta(SID, ' and a late tail.', 'msg_held')
    sessionStreamBuffer.appendTextDelta(SID, 'Rewrite', 'msg_rewrite')
    sessionStreamBuffer.appendTextDelta(SID, ' in full.', 'msg_rewrite')
    const snap = sessionStreamBuffer.getSnapshot(SID)
    expect(snap.blocks).toEqual([{ type: 'text', content: 'Rewrite in full.', msgId: 'msg_rewrite' }])
  })

  it('names a late main-lane delta of the held message, so the server sends it to no browser', () => {
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_held')
    expect(sessionStreamBuffer.isSentBack(SID, 'msg_held')).toBe(false)
    sessionStreamBuffer.dropSentBackReply(SID)
    expect(sessionStreamBuffer.isSentBack(SID, 'msg_held')).toBe(true)
    expect(sessionStreamBuffer.isSentBack(SID, 'msg_held', 'tu_agent')).toBe(false)
    expect(sessionStreamBuffer.isSentBack(SID, 'msg_other')).toBe(false)
    expect(sessionStreamBuffer.isSentBack(SID, undefined)).toBe(false)
  })

  it('never writes the next message over the text left last', () => {
    sessionStreamBuffer.appendTextDelta(SID, 'First part.', 'msg_a')
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_b')
    sessionStreamBuffer.dropSentBackReply(SID)
    // An id-less delta merges into the last text, as before: appended, never written over.
    sessionStreamBuffer.appendTextDelta(SID, ' More.')
    expect(sessionStreamBuffer.getSnapshot(SID).blocks).toEqual([{ type: 'text', content: 'First part. More.', msgId: 'msg_a' }])
  })

  it('drops nothing when the turn did not end on text, or there is no buffer', () => {
    sessionStreamBuffer.appendTextDelta(SID, 'Running it.', 'msg_1')
    sessionStreamBuffer.appendToolUse(SID, 'tu_1', 'Bash', { command: 'ls' })
    expect(sessionStreamBuffer.dropSentBackReply(SID)).toEqual({ msgIds: [], dropped: 0 })
    expect(sessionStreamBuffer.getSnapshot(SID).blocks).toHaveLength(2)
    expect(sessionStreamBuffer.dropSentBackReply('no-such-session')).toEqual({ msgIds: [], dropped: 0 })
  })

  it('leaves a subagent lane alone', () => {
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_main')
    sessionStreamBuffer.appendTextDelta(SID, 'lane words', 'msg_lane', 'tu_agent')
    sessionStreamBuffer.dropSentBackReply(SID)
    expect(sessionStreamBuffer.getSnapshot(SID).blocks).toEqual([
      { type: 'text', content: 'lane words', msgId: 'msg_lane', parentToolUseId: 'tu_agent' },
    ])
  })

  it('forgets the held ids when the next turn starts', () => {
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_x')
    sessionStreamBuffer.dropSentBackReply(SID)
    sessionStreamBuffer.markDone(SID)
    sessionStreamBuffer.appendTextDelta(SID, 'Next turn.', 'msg_y')
    sessionStreamBuffer.appendTextDelta(SID, 'x', 'msg_x')
    expect(sessionStreamBuffer.getSnapshot(SID).blocks.map((b) => (b as { msgId?: string }).msgId)).toEqual(['msg_y', 'msg_x'])
  })
})

describe('sendReplyBackLive', () => {
  const got: BusEvent[] = []
  beforeEach(() => {
    sessionStreamBuffer.clear(SID)
    got.length = 0
    bus.subscribe('sent-back-test-web-ui', (e) => { if (e.name === EventNames.SESSION_REPLY_SENT_BACK) got.push(e) }, { global: true })
  })
  afterEach(() => bus.unsubscribe('sent-back-test-web-ui'))

  it('drops the reply from the buffer and tells the browsers which message it was', async () => {
    sessionStreamBuffer.appendTextDelta(SID, HELD, 'msg_held')
    const out = await sendReplyBackLive(SID)
    expect(out.msgIds).toEqual(['msg_held'])
    expect(sessionStreamBuffer.getSnapshot(SID).blocks).toEqual([])
    expect(got).toHaveLength(1)
    expect(got[0]!.data).toEqual({ sessionId: SID, msgIds: ['msg_held'] })
    expect(got[0]!.destinations).toContain('web-ui')
  })

  it('still tells the browsers when the buffer holds nothing', async () => {
    await sendReplyBackLive(SID)
    expect(got.map((e) => e.data)).toEqual([{ sessionId: SID, msgIds: [] }])
  })
})
