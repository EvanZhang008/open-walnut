/**
 * The stream-convergence sentinel asks, 15 s after a turn, whether every streamed reply is a row of
 * the parsed history. A reply the parser draws no row for BY DESIGN must never be asked about, or
 * every such reply reads as lost (2026-12-12: a reply of only thread card lines, the last words of
 * a turn, raised 65 warnings and 2 user alarms in two days; each one was in the transcript).
 *
 * Class guard, two halves:
 *  - a contract: each shape of assistant message is parsed by the REAL parser and streamed through
 *    the sentinel's own filter (streamedTextIdsToCheck); every id the sentinel keeps must be a row,
 *    and a plain reply must still be kept (the sentinel keeps its teeth);
 *  - a ratchet: every `continue` in the parser's row loop (the places a message becomes no row) is
 *    listed below with the reason the sentinel never asks about it; a new one fails until placed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSessionMessages } from '../../../src/core/history-parse.js'
import { diffStreamedVsPersisted, streamedTextIdsToCheck, type StreamedBlockLike } from '../../../src/core/observability/stream-convergence.js'

const base = { sessionId: 's-rowless', cwd: '/w', version: '2.1.322' }
let n = 0
const at = () => `2026-12-12T18:14:${String(++n % 60).padStart(2, '0')}.000Z`
const user = (uuid: string, parent: string | null, content: unknown) =>
  ({ type: 'user', uuid, parentUuid: parent, timestamp: at(), ...base, message: { role: 'user', content } })
const assistant = (uuid: string, parent: string, id: string, content: unknown[]) =>
  ({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(), ...base, message: { id, role: 'assistant', content } })
const text = (t: string) => ({ type: 'text', text: t })
const toolUse = (id: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } })
const toolResult = (id: string) => [{ type: 'tool_result', tool_use_id: id, content: 'ok' }]

const CARD = '<walnut-card thread="th-ac1f20431128" state="needs" ask="Delete the failed stack?" options="Delete it; Leave it" kind="user_own" why="a delete in a test account" latest="16:51 UTC still DELETE_FAILED"/>'
const CARD_2 = '<walnut-card thread="th-b5a8231f5ffa" state="waiting" latest="waiting on the build"/>'
const MERGE = '<walnut-card thread="th-32139fffbf19" merge="th-afaa0d997495"/>'

interface Shape {
  name: string
  /** The transcript after the user's line `u1`. */
  lines: object[]
  /** The stream buffer at the turn's end, as the server reads it. */
  blocks: StreamedBlockLike[]
  /** Ids the sentinel must still check (each a row). */
  checked: string[]
}

const SHAPES: Shape[] = [
  {
    name: 'a plain reply',
    lines: [assistant('a1', 'u1', 'msg_plain', [text('The stack is still DELETE_FAILED.')])],
    blocks: [{ type: 'text', msgId: 'msg_plain', content: 'The stack is still DELETE_FAILED.' }],
    checked: ['msg_plain'],
  },
  {
    name: 'a reply with words and its card line',
    lines: [assistant('a1', 'u1', 'msg_words_card', [text(`It still fails.\n${CARD}`)])],
    blocks: [{ type: 'text', msgId: 'msg_words_card', content: `It still fails.\n${CARD}` }],
    checked: ['msg_words_card'],
  },
  {
    // The 2026-12-12 alarm: a tool call with no words, then the turn ends on its card alone.
    name: 'a card-only last reply after a tool call with no words',
    lines: [
      assistant('a1', 'u1', 'msg_tool', [toolUse('tu1')]),
      user('r1', 'a1', toolResult('tu1')),
      assistant('a2', 'r1', 'msg_card_only', [text(CARD)]),
    ],
    blocks: [
      { type: 'tool_call', msgId: 'msg_tool' },
      { type: 'text', msgId: 'msg_card_only', content: CARD },
    ],
    checked: [],
  },
  {
    name: 'a card-only reply after a reply with words',
    lines: [
      assistant('a1', 'u1', 'msg_words', [text('Checked again at 16:51.')]),
      assistant('a2', 'a1', 'msg_card_after', [text(CARD)]),
    ],
    blocks: [
      { type: 'text', msgId: 'msg_words', content: 'Checked again at 16:51.' },
      { type: 'text', msgId: 'msg_card_after', content: CARD },
    ],
    checked: ['msg_words'],
  },
  {
    name: 'a reply of several card lines',
    lines: [assistant('a1', 'u1', 'msg_cards', [text(`${CARD}\n${CARD_2}`)])],
    blocks: [{ type: 'text', msgId: 'msg_cards', content: `${CARD}\n${CARD_2}` }],
    checked: [],
  },
  {
    name: 'a reply of one merge line',
    lines: [assistant('a1', 'u1', 'msg_merge', [text(MERGE)])],
    blocks: [{ type: 'text', msgId: 'msg_merge', content: MERGE }],
    checked: [],
  },
  {
    name: 'a card line streamed as two blocks of one message',
    lines: [assistant('a1', 'u1', 'msg_split', [text(CARD)])],
    blocks: [
      { type: 'text', msgId: 'msg_split', content: CARD.slice(0, 40) },
      { type: 'text', msgId: 'msg_split', content: CARD.slice(40) },
    ],
    checked: [],
  },
  {
    name: 'a card-only text in a message that also calls a tool (a row: it has a step)',
    lines: [
      assistant('a1', 'u1', 'msg_card_tool', [text(CARD), toolUse('tu2')]),
      user('r1', 'a1', toolResult('tu2')),
    ],
    blocks: [
      { type: 'text', msgId: 'msg_card_tool', content: CARD },
      { type: 'tool_call', msgId: 'msg_card_tool' },
    ],
    checked: ['msg_card_tool'],
  },
  {
    // Skipped on purpose (stream-convergence.ts streamedTextIdsToCheck): its thinking is often
    // redacted from the file, and a card-only reply has no words the user watched stream.
    name: 'a card-only reply with thinking (thinking redacted in the file)',
    lines: [assistant('a1', 'u1', 'msg_think_card', [{ type: 'thinking', thinking: '', signature: 'sig' }, text(CARD)])],
    blocks: [
      { type: 'thinking', msgId: 'msg_think_card', content: 'Checking whether the stack changed.' },
      { type: 'text', msgId: 'msg_think_card', content: CARD },
    ],
    checked: [],
  },
  {
    name: 'a message whose streamed text is only white space',
    lines: [assistant('a1', 'u1', 'msg_blank', [text('  \n ')])],
    blocks: [{ type: 'text', msgId: 'msg_blank', content: '  \n ' }],
    checked: [],
  },
  {
    name: 'a subagent\'s text (its transcript is a file of its own)',
    lines: [assistant('a1', 'u1', 'msg_main', [text('Done.')])],
    blocks: [
      { type: 'text', msgId: 'msg_sub', parentToolUseId: 'tu-agent', content: 'Subagent words.' },
      { type: 'text', msgId: 'msg_main', content: 'Done.' },
    ],
    checked: ['msg_main'],
  },
]

const transcript = (lines: object[]) =>
  [user('u1', null, 'Check the stack again.'), ...lines].map((l) => JSON.stringify(l)).join('\n') + '\n'

describe('stream-convergence never asks about a reply the parser draws no row for', () => {
  for (const shape of SHAPES) {
    it(shape.name, () => {
      const rows = parseSessionMessages(transcript(shape.lines))
      const persisted = new Set(rows.flatMap((r) => (r.msgId ? [r.msgId] : [])))
      const ids = streamedTextIdsToCheck(shape.blocks)
      expect(ids).toEqual(shape.checked)
      // The contract: nothing the sentinel checks is missing from a full, honest parse.
      expect(diffStreamedVsPersisted(ids, persisted).missing).toEqual([])
      // And windowed the same way the 605 MB transcript of the alarm was read.
      expect(diffStreamedVsPersisted(ids, persisted, { windowed: true }).missing).toEqual([])
    })
  }

  it('a reply that really never reached the transcript is still flagged', () => {
    const rows = parseSessionMessages(transcript([assistant('a1', 'u1', 'msg_saved', [text('Saved.')])]))
    const persisted = new Set(rows.flatMap((r) => (r.msgId ? [r.msgId] : [])))
    const ids = streamedTextIdsToCheck([
      { type: 'text', msgId: 'msg_saved', content: 'Saved.' },
      { type: 'text', msgId: 'msg_lost', content: 'These words never reached the file.' },
    ])
    expect(diffStreamedVsPersisted(ids, persisted).missing).toEqual(['msg_lost'])
  })
})

/**
 * Every place the parser's row loop leaves a message out, and why the sentinel never asks about it.
 * Matched on the source line of each `continue` in that loop.
 */
const ROW_LOOP_DROPS: Array<{ line: RegExp; why: string }> = [
  { line: /if \(!text && tools\.length === 0 && !thinking\) continue;/, why: 'no text, tool or thinking: streamedTextIdsToCheck skips a message with no words' },
  { line: /noteDropped\('walnut', 'digest-request'/, why: 'a user line: the sentinel checks assistant text only' },
  { line: /noteDropped\('walnut', 'cache-warm-up',/, why: 'a user line' },
  { line: /^\s*continue;\s*$/, why: 'the bare continues: the cli-line user line, the Walnut notice (a row is pushed first), the warm-up reply (the warm-up turn is gone, 0fe2c7d89a) and the card-only reply (streamedTextIdsToCheck skips it by lib/card-only-reply.ts)' },
  { line: /if \(msg\.role === 'assistant' && !text && tools\.length === 0\) continue;/, why: 'no words: skipped by streamedTextIdsToCheck' },
  { line: /if \(tools\.length === 0 && !thinking\) continue;/, why: 'a reply sent back for its language: the stream buffer drops it before the turn result (dropSentBackReply)' },
]
/** How many bare `continue;` lines the loop has (see the entry above): a new one must be named there. */
const BARE_CONTINUES = 4

describe('ratchet: every message the parser row loop leaves out is placed', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../src/core/history-parse.ts'), 'utf8').split('\n')
  const start = src.findIndex((l) => l.includes('for (const [mapMsgId, msg] of messageMap)'))
  const end = src.findIndex((l, i) => i > start && /^ {4}result\.push\(\{$/.test(l))

  it('finds the row loop', () => {
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
  })

  it('each continue in it is listed with why the sentinel never asks about it', () => {
    const drops = src.slice(start, end).filter((l) => /\bcontinue\b/.test(l) && !l.trim().startsWith('//'))
    const unplaced = drops.filter((l) => !ROW_LOOP_DROPS.some((d) => d.line.test(l)))
    expect(unplaced, 'a new way for a message to become no row: make streamedTextIdsToCheck skip it if it can be streamed text, then list it here').toEqual([])
    expect(drops.filter((l) => /^\s*continue;\s*$/.test(l))).toHaveLength(BARE_CONTINUES)
  })

  it('the parser and the sentinel use the one card-only rule', () => {
    const parser = src.join('\n')
    const sentinel = fs.readFileSync(path.resolve(__dirname, '../../../src/core/observability/stream-convergence.ts'), 'utf8')
    expect(parser).toContain("isCardOnlyReply(text, reply)")
    expect(sentinel).toContain('isCardOnlyReply(words)')
  })
})
