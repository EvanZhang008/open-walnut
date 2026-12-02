/**
 * A reply sent back for its language at the end of an older page's window (src/core/history-window-sent-back.ts):
 * the note and the rewrite start in the next window, so the window's parse reads through them and
 * drops the rows it borrowed. Without it the older page drew the English reply the user never saw
 * (2026-12-02 review).
 */
import { describe, expect, it } from 'vitest'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'
import { endsOnReply, sentBackLookahead, withoutBorrowedRows } from '../../src/core/history-window-sent-back.js'

const HELD = 'It went out at ten and every check passed on production.'
const line = (o: Record<string, unknown>) => JSON.stringify(o)
const question = line({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-11-30T10:00:00.000Z', message: { role: 'user', content: 'How did the deploy go?' } })
const reply = line({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-11-30T10:00:01.000Z', message: { id: 'msg_held', role: 'assistant', content: [{ type: 'text', text: HELD }] } })
const note = line({ type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: '2026-11-30T10:00:02.000Z',
  message: { role: 'user', content: `Stop hook feedback:\n${replyLanguageStopReason('Talk to the user in Chinese.')}` } })
const thinking = line({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-11-30T10:00:03.000Z', message: { id: 'msg_rewrite', role: 'assistant', content: [{ type: 'thinking', thinking: 'Translate it.' }] } })
const rewrite = line({ type: 'assistant', uuid: 'a3', parentUuid: 'a2', timestamp: '2026-11-30T10:00:04.000Z', message: { id: 'msg_rewrite', role: 'assistant', content: [{ type: 'text', text: 'Rewritten reply.' }] } })
const next = line({ type: 'user', uuid: 'u2', parentUuid: 'a3', timestamp: '2026-11-30T10:01:00.000Z', message: { role: 'user', content: 'Thanks.' } })

describe('a window that ends on a reply its next window sends back', () => {
  it('reads through the note and the rewrite\'s first words, and draws neither the reply nor the borrowed rewrite', () => {
    const window = [question, reply].join('\n')
    const ahead = [note, thinking, rewrite, next].join('\n')
    expect(endsOnReply(window)).toBe(true)
    const borrowed = sentBackLookahead(ahead)!
    expect(borrowed.ids).toEqual(new Set(['msg_rewrite']))
    expect(borrowed.lines).not.toContain('Thanks.')
    const rows = withoutBorrowedRows(parseSessionMessages(`${window}\n${borrowed.lines}`, { startsMidFile: true }), borrowed.ids)
    expect(rows.map((r) => r.role)).toEqual(['user'])
    expect(JSON.stringify(rows)).not.toContain(HELD)
    // The next window draws the rewrite: its parse starts at the note, which it leaves out.
    const nextRows = parseSessionMessages(ahead, { startsMidFile: true })
    expect(nextRows.map((r) => r.text)).toEqual(['Rewritten reply.', 'Thanks.'])
  })

  it('reads nothing past its end otherwise', () => {
    // Not ending on a reply's words.
    expect(endsOnReply([reply, next].join('\n'))).toBe(false)
    expect(endsOnReply(question)).toBe(false)
    // The next window starts with another line than a sent-back note.
    expect(sentBackLookahead([next, rewrite].join('\n'))).toBeNull()
    expect(sentBackLookahead([rewrite, note].join('\n'))).toBeNull()
    const otherHold = line({ type: 'user', isMeta: true, uuid: 'f2', parentUuid: 'a1', timestamp: '2026-11-30T10:00:02.000Z',
      message: { role: 'user', content: 'Stop hook feedback:\nWalnut: before this turn ends, you hold a request that waits for your reply.' } })
    expect(sentBackLookahead([otherHold, rewrite].join('\n'))).toBeNull()
    // A note with no rewrite yet in reach: nothing borrowed, the reply stays (as the parse decides).
    expect(sentBackLookahead(note)).toBeNull()
  })

  // Review 2026-12-02: the rewrite may call a tool before its words; its result is a user line.
  it('reads past the rewrite\'s tool steps to its first words', () => {
    const call = line({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-11-30T10:00:03.000Z', message: { id: 'msg_rewrite', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] } })
    const result = line({ type: 'user', uuid: 'r1', parentUuid: 'a2', timestamp: '2026-11-30T10:00:03.500Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } })
    const words = line({ type: 'assistant', uuid: 'a4', parentUuid: 'r1', timestamp: '2026-11-30T10:00:04.000Z', message: { id: 'msg_rewrite_2', role: 'assistant', content: [{ type: 'text', text: 'Rewritten reply.' }] } })
    const borrowed = sentBackLookahead([note, call, result, words, next].join('\n'))!
    expect(borrowed).not.toBeNull()
    expect(borrowed.ids).toEqual(new Set(['msg_rewrite', 'msg_rewrite_2']))
    const rows = withoutBorrowedRows(parseSessionMessages(`${question}\n${reply}\n${borrowed.lines}`, { startsMidFile: true }), borrowed.ids)
    expect(JSON.stringify(rows)).not.toContain(HELD)
    // The whole file's parse passes over those steps too: the reply is no row, the rewrite carries it.
    const whole = parseSessionMessages([question, reply, note, call, result, words, next].join('\n'))
    expect(whole.some((r) => r.text?.includes(HELD))).toBe(false)
    expect(whole.find((r) => r.text === 'Rewritten reply.')?.sentBack).toBe(HELD)
  })
})

