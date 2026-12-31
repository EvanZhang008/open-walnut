/** What voice mode takes as missed, and when it takes the turn as over (web/src/voice/running-texts.ts). */
import { describe, expect, it } from 'vitest'
import { liveTexts, sentMessage, transcriptTexts } from '../../../web/src/voice/running-texts'
import type { StreamSnapshot } from '../../../web/src/cache/session-cache'
import type { SessionHistoryMessage } from '../../../web/src/types/session'

const T = Date.parse('2026-12-25T07:00:00Z')
const row = (role: 'user' | 'assistant', text: string, s: number, more: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage =>
  ({ role, text, timestamp: new Date(T + s * 1000).toISOString(), ...(role === 'assistant' ? { msgId: `m${s}` } : {}), ...more })
const restarted = (turnOver?: true): StreamSnapshot => ({ blocks: [], isStreaming: false, ...(turnOver ? { turnOver } : {}) })
const tool = { tools: [{ name: 'Bash', input: {} }] } as unknown as Partial<SessionHistoryMessage>
const sent = sentMessage('u1', T, null)

describe('running texts', () => {
  it('a turn that ended during a restart: its answer, and it is over', () => {
    const rows = [row('assistant', 'Old.', -50), row('user', 'How is it going?', 1, { msgId: 'u1' }), row('assistant', 'All done.', 5)]
    expect(transcriptTexts(restarted(true), rows, sent)).toEqual({ texts: [{ msgId: 'm5', text: 'All done.' }], over: true, ours: true })
    // Nobody heard it end: the session going idle tells.
    expect(transcriptTexts(restarted(), rows, sent).over).toBe(false)
  })

  it.each([
    ['the next turn is inside a tool call', [row('user', 'How is it going?', 1), row('assistant', 'Let me look.', 5, tool)]],
    ['a tool call with no words', [row('user', 'How is it going?', 1), row('assistant', 'Let me look.', 5), row('assistant', '', 6, tool)]],
    ['a line waits for its answer', [row('assistant', 'The turn before.', -2), row('user', 'How is it going?', 1)]],
    ['nothing is written', []],
  ])('an end the server heard may be the turn before: not over when %s', (_name, rows) => {
    expect(transcriptTexts(restarted(true), rows, sent).over).toBe(false)
  })

  it('the line of its id is this message, whatever its words and time', () => {
    const rows = [row('user', 'Go on.', 1, { msgId: 'u1' }), row('assistant', 'First.', 5), row('user', 'Go on.', 31, { msgId: 'x', mergedUuids: ['u2'] }), row('assistant', 'Second.', 35)]
    expect(transcriptTexts(restarted(true), rows, sentMessage('u2', T + 3_600_000, sent))).toMatchObject({ ours: true, texts: [{ text: 'Second.' }] })
    expect(transcriptTexts(restarted(true), rows, sent).texts.map((t) => t.text)).toEqual(['First.', 'Second.'])
  })

  it('a message that waits still has no line: the answer to the one before it is not its own', () => {
    const rows = [row('user', 'How is it going?', 1, { msgId: 'u1' }), row('assistant', 'All done.', 5)]
    expect(transcriptTexts(restarted(true), rows, sentMessage('u2', T + 3_000, null)).ours).toBe(false)
  })

  it('one sent with no id: only a line the person sent since is this message', () => {
    const sent = sentMessage(undefined, T, null), again = sentMessage(undefined, T + 30_000, sent)
    const rows = [row('user', 'How is it going?', 1), row('assistant', 'All done.', 5)]
    expect(transcriptTexts(restarted(true), rows, again).ours).toBe(false)
    expect(transcriptTexts(restarted(true), [...rows, row('user', 'A skill.', 30, { injected: true })], again).ours).toBe(false)
    expect(transcriptTexts(restarted(true), [...rows, row('user', 'How is it going?', 31), row('assistant', 'Still done.', 35)], again))
      .toMatchObject({ ours: true, texts: [{ text: 'Still done.' }] })
    expect(transcriptTexts(restarted(true), [row('user', 'How is it going?', -3_600), row('assistant', 'An hour ago.', -3_500)], sent).ours).toBe(false)
  })

  it('a turn the server still streams is read from it, without its subagents', () => {
    const blocks = [{ type: 'text', content: 'Main.', msgId: 'm1' }, { type: 'text', content: 'Sub.', msgId: 'm2', parentToolUseId: 't' }] as StreamSnapshot['blocks']
    expect(liveTexts({ blocks, isStreaming: true })).toEqual({ texts: [{ msgId: 'm1', text: 'Main.' }], over: false })
    expect(liveTexts({ blocks, isStreaming: false })).toBeNull()
    expect(liveTexts(restarted(true))).toBeNull()
  })
})
