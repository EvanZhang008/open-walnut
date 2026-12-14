/**
 * A live reply and its saved row are compared as the history parser stores the text (2026-12-14: a
 * reply with a thread card line drew twice, its card and the same words as plain text below it, for
 * as long as the turn's result was held back for a background agent). The saved row's `text` has
 * Walnut's lines and its `<walnut-about>` line taken out (src/core/history-parse.ts: splitInternalLines,
 * then markMessageAbout); the live tail still held them, so the live tail's twin check (web/src/stream/render-filter.ts
 * tailHasPersistedTwin) never matched and the stream kept its copy on screen.
 *
 * Each kind of line the parse takes out is run through the REAL parser and the real filter: a new kind
 * the parse hides that the filter's compare misses fails here. The filter reads the live text with
 * core/sessions/reply-as-read.ts replyAsRead, the one function tests/core/sessions/reply-as-read-parity.test.ts
 * holds to the parser; the saved row here is never built by it. Review r1 (2026-12-14): the about line
 * Main and every lead end each reply with was missed by a split-only compare.
 */
import { describe, it, expect } from 'vitest'
import { computeHiddenBlocks } from '@/stream/render-filter'
import type { StreamingBlock } from '@/stream/stream-reducer'
import type { SessionHistoryMessage } from '@/types/session'
import { parseSessionMessages } from '../../../src/core/history-parse'
import { CARD_TAG_NAME } from '../../../src/lib/card-tag'

const BEDS = 'th-00000000ef01'
const SEEDS = 'th-00000000ef03'
const BODY = 'The tomato beds are dug and edged:\n\n- two beds, 3 m each\n- the plan is in `garden/beds.md`'
const card = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const ABOUT = '<walnut-about tasks="garden-beds-01,garden-lead-02"/>'

/** Each kind of line the history parse takes out of a reply's text, after the reply's own words. */
const KINDS: Record<string, string> = {
  'a card line': `${BODY}\n\n${card(`thread="${BEDS}" state="answered" title="Tomato beds"`)}`,
  'two card lines, one a merge line': `${BODY}\n\n${card(`thread="${BEDS}" state="answered"`)}\n${card(`thread="${BEDS}" merge="${SEEDS}"`)}`,
  'a card line before the words': `${card(`thread="${BEDS}" state="answered"`)}\n${BODY}`,
  'a status report at the end': `${BODY}\n\nFOR_USER_STATE: working\nFOR_USER_NOW: watering the beds`,
  'a version tag': `[v16908844] ${BODY}`,
  'a thread status block at the end': `${BODY}\n\n${BEDS}: answered · beds dug\n${SEEDS}: answered · seeds ordered`,
  // Main and every lead end each reply with an about line (session-context.ts MESSAGE_ABOUT_LINE), the
  // chats that carry card lines; the parse takes it off the row's text too (markMessageAbout).
  'an about line alone': `${BODY}\n\n${ABOUT}`,
  'a card line, then the about line': `${BODY}\n\n${card(`thread="${BEDS}" state="answered" title="Tomato beds"`)}\n${ABOUT}`,
  'the about line, then a card line': `${BODY}\n\n${ABOUT}\n${card(`thread="${BEDS}" state="answered" title="Tomato beds"`)}`,
}

/** The reply as the history parse stores it: one user line and the assistant's message, parsed. */
function savedRow(reply: string, msgId: string, listHidden = false): SessionHistoryMessage {
  const base = { sessionId: 'lt-session', cwd: '/garden', isSidechain: false, timestamp: '2026-12-14T01:27:13.000Z' }
  const jsonl = [
    { ...base, type: 'user', uuid: 'u-1', parentUuid: null, message: { role: 'user', content: 'are the beds dug?' } },
    { ...base, type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', message: { id: msgId, role: 'assistant', model: 'mock-model', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' } },
  ].map((l) => JSON.stringify(l)).join('\n')
  const row = parseSessionMessages(jsonl, listHidden ? { threadListHidden: true } : undefined).find((m) => m.role === 'assistant')
  if (!row) throw new Error('the parse kept no reply row')
  return row
}

const launch: StreamingBlock = { type: 'tool_call', toolUseId: 'toolu_bg', name: 'Agent', status: 'done', result: 'Async agent launched in the background.' } as StreamingBlock
const live = (content: string, msgId: string): StreamingBlock => ({ type: 'text', content, msgId })

describe('a live reply tail and its saved row compare as the parser stores the text', () => {
  for (const [kind, reply] of Object.entries(KINDS)) {
    it(`${kind}: the parse takes it out, and the streaming tail is hidden behind its saved row`, () => {
      const row = savedRow(reply, 'msg_lt_1')
      // The parse did take something out, else this case tests nothing.
      expect(row.text).not.toBe(reply)
      expect(row.text).toContain('The tomato beds are dug and edged')
      // The turn still runs (its result held back for the background agent): the reply is the live tail.
      const hidden = computeHiddenBlocks({ blocks: [launch, live(reply, 'msg_lt_1')], messages: [row], watermark: 0, isStreaming: true })
      expect(hidden.has(1)).toBe(true)
    })
  }

  // threads_list_hidden on (review 2026-12-14): the server parses the row with the switch, so the row
  // lacks the agent's own thread list, or keeps a list he asked for without its ids.
  const LISTED: Record<string, string> = {
    'a thread list between the words, switch on': `${BODY}\n\n- th-00000000ef02: needs | wire or wood | unknown\n- ${SEEDS}: answered | seeds ordered | unknown\n\nNext I water them.`,
    'a list he asked for, kept without ids, switch on': `Here is where your threads stand.\n\n- th-00000000ef02: needs | wire or wood | unknown\n- ${SEEDS}: working | seeds | unknown`,
  }
  for (const [kind, reply] of Object.entries(LISTED)) {
    it(`${kind}: the streaming tail is hidden behind its saved row`, () => {
      const row = savedRow(reply, 'msg_lt_5', true)
      expect(row.text).not.toBe(reply)
      expect(row.text).not.toMatch(/th-[0-9a-f]/)
      const hidden = computeHiddenBlocks({ blocks: [launch, live(reply, 'msg_lt_5')], messages: [row], watermark: 0, isStreaming: true })
      expect(hidden.has(1)).toBe(true)
    })
  }

  it('a tail still growing past its saved row stays on screen (a brief double, never a vanish)', () => {
    const reply = KINDS['a card line']
    const row = savedRow(reply, 'msg_lt_2')
    const hidden = computeHiddenBlocks({ blocks: [live(`${reply}\nAnd the trellis waits for wire.`, 'msg_lt_2')], messages: [row], watermark: 0, isStreaming: true })
    expect(hidden.has(0)).toBe(false)
  })

  it('a tail whose saved row holds other words stays on screen', () => {
    const row = { ...savedRow(KINDS['a card line'], 'msg_lt_3'), text: 'The seedlings are watered.' }
    const hidden = computeHiddenBlocks({ blocks: [live(KINDS['a card line'], 'msg_lt_3')], messages: [row], watermark: 0, isStreaming: true })
    expect(hidden.has(0)).toBe(false)
  })
})
