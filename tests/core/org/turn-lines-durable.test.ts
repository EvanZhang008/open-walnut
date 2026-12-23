/**
 * A late turn end's messages from the transcript, by the transcript's own structure
 * (src/core/org/turn-lines-durable.ts turnRows; review round 1 of Part A, M2).
 *
 * 2026-12-08: the rows of a late turn were cut by the leader's clock (after when it heard the end
 * before), so a turn whose first message came before the leader heard the previous turn end lost
 * that message and the card line in it, with no word to the session. The rows here are the real
 * row shapes the history parser makes (history-parse.ts parseSessionMessages) from transcript lines
 * written as Claude Code writes them. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { parseSessionMessages } from '../../../src/core/session-history.js'
import { endRowId, turnRows } from '../../../src/core/org/turn-lines-durable.js'

const at = (min: number, s = 0) => new Date(Date.UTC(2026, 11, 8, 1, min) + s * 1000).toISOString()
const ms = (min: number, s = 0) => Date.parse(at(min, s))
let seq = 0
const user = (text: string, when: string, fields: Record<string, unknown> = {}) => ({ type: 'user', uuid: `u-${++seq}`, timestamp: when, ...fields, message: { role: 'user', content: fields.isMeta ? text : [{ type: 'text', text }] } })
const reply = (id: string, text: string, when: string) => ({ type: 'assistant', uuid: `a-${++seq}`, timestamp: when, message: { id, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text }] } })
const tool = (id: string, when: string) => ({ type: 'assistant', uuid: `a-${++seq}`, timestamp: when, message: { id, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'tool_use', id: `toolu_${seq}`, name: 'Bash', input: { command: 'ls beds' } }] } })
const toolResult = (when: string) => ({ type: 'user', uuid: `u-${++seq}`, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq - 1}`, content: 'beds' }] } })
const parse = (lines: object[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n'))

const LINE_A = '<walnut-card thread="th-0000000000b1" state="answered" latest="Beds take loam"/>'
const LINE_B = '<walnut-card thread="th-0000000000b2" state="working" latest="Turning the compost"/>'

describe('a late turn\'s rows: from the row that opens it to its own end, never cut by the leader\'s clock', () => {
  it('the 01:26 case: the turn\'s first message, before the leader heard the turn before it end, is read with its line', () => {
    const rows = parse([
      user('how deep should the beds be?', at(10)),
      reply('msg-e0', 'Thirty centimetres.', at(20)),
      // His next message, answered in two messages: the first at 01:26 carries a line.
      user('and what soil goes in them?', at(24)),
      reply('msg-e1a', `Loam, mixed with compost.\n\n${LINE_A}`, at(26)),
      tool('msg-e1t', at(28)),
      toolResult(at(28, 5)),
      reply('msg-e1b', `The compost needs another week.\n\n${LINE_B}`, at(35)),
    ])
    // The leader heard the end before (E0) only at 01:30: the old clock cut dropped the 01:26 message.
    const turn = turnRows(rows, { ids: ['msg-e1b'], words: 'The compost needs another week.', sinceMs: ms(30), untilMs: ms(35) })
    expect(turn.texts).toHaveLength(2)
    expect(turn.texts[0]).toContain(LINE_A)
    expect(turn.texts[1]).toContain(LINE_B)
    expect(turn.ids).toEqual(['msg-e1a', 'msg-e1b'])
    expect(turn.whole).toBe(true)
  })

  it('an answer written again whole is the turn\'s alone: the half above it files no line', () => {
    const row = (id: string, text: string, when: string, extra = {}) => ({ role: 'assistant' as const, text, timestamp: when, msgId: id, ...extra })
    const rows = [
      { role: 'user' as const, text: 'and what soil goes in them?', timestamp: at(24) },
      row('seg-0', `Loam, mi\n\n${LINE_A}`, at(26)),
      { role: 'system' as const, text: 'Response interrupted.', timestamp: at(27) },
      row('seg-1', `Loam, mixed with compost.\n\n${LINE_B}`, at(35), { afterStop: true, wholeAgain: true }),
    ]
    const turn = turnRows(rows, { ids: ['seg-0', 'seg-1'], words: 'Loam, mixed with compost.', untilMs: ms(35) })
    expect(turn).toEqual({ texts: [expect.stringContaining(LINE_B)], ids: ['seg-1'], whole: true })
  })

  it('the end\'s row is found by its words when no id is known; by its time only, the read is not whole', () => {
    const rows = parse([
      user('and what soil goes in them?', at(24)),
      reply('msg-e1a', `Loam.\n\n${LINE_A}`, at(26)),
      reply('msg-e1b', `Done for today.\n\n${LINE_B}`, at(35)),
    ])
    const byWords = turnRows(rows, { words: 'Done for today.', untilMs: ms(35) })
    expect(byWords).toEqual({ texts: [expect.stringContaining(LINE_A), expect.stringContaining(LINE_B)], ids: ['msg-e1a', 'msg-e1b'], whole: true })
    const byTime = turnRows(rows, { words: 'Words the transcript does not hold.', untilMs: ms(35) })
    expect(byTime.texts).toHaveLength(2)
    expect(byTime.whole).toBe(false)
  })

  it('found by its words, a later turn that begins with the same words is never read for it (rows after its end are a later turn\'s)', () => {
    const same = 'Checked the beds again today and the soil is still too wet to dig, so the planting waits. '.repeat(2)
    const rows = parse([
      user('can we plant the beans?', at(24)),
      reply('msg-e1', `${same}\n\n${LINE_A}`, at(26)),
      user('and now?', at(40)),
      reply('msg-e2', `${same}\n\n${LINE_B}`, at(42)),
    ])
    // The end of 01:26, heard late with no message ids: its own row, not the later one of 01:42.
    const turn = turnRows(rows, { words: same, untilMs: ms(26) })
    expect(turn.ids).toEqual(['msg-e1'])
    expect(turn.texts[0]).toContain(LINE_A)
    expect(turn.whole).toBe(true)
  })

  it('a tail window that starts inside the turn: what it holds, by the clock as a tie-break, and not whole', () => {
    const rows = parse([
      reply('msg-e0', 'Thirty centimetres.', at(20)),
      reply('msg-e1a', `Loam.\n\n${LINE_A}`, at(26)),
      reply('msg-e1b', `Compost next week.\n\n${LINE_B}`, at(35)),
    ])
    const turn = turnRows(rows, { ids: ['msg-e1b'], words: 'Compost next week.', sinceMs: ms(22), untilMs: ms(35) })
    expect(turn.ids).toEqual(['msg-e1a', 'msg-e1b'])
    expect(turn.whole).toBe(false)
  })

  it('a compaction inside the turn keeps the turn whole: the rows before and after it are the turn\'s', () => {
    const rows = parse([
      user('and what soil goes in them?', at(24)),
      reply('msg-e1a', `Loam.\n\n${LINE_A}`, at(26)),
      tool('msg-e1t', at(27)),
      toolResult(at(27, 5)),
      { type: 'system', subtype: 'compact_boundary', uuid: `s-${++seq}`, timestamp: at(28), content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 180000 } },
      user('This session is being continued from a previous conversation. Summary: beds and soil.', at(28, 1), { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
      reply('msg-e1b', `Compost next week.\n\n${LINE_B}`, at(35)),
    ])
    const turn = turnRows(rows, { ids: ['msg-e1b'], words: 'Compost next week.', untilMs: ms(35) })
    expect(turn.ids).toEqual(['msg-e1a', 'msg-e1b'])
    expect(turn.whole).toBe(true)
  })

  it('a Stop hook\'s sent-back note (isMeta, a string) and a message that came while the turn worked are inside it', () => {
    const rows = parse([
      user('and what soil goes in them?', at(24)),
      tool('msg-e1t', at(25)),
      // He wrote again while the turn ran a tool: the same turn goes on.
      user('also some sand?', at(25, 30)),
      toolResult(at(25, 40)),
      reply('msg-e1a', `Loam with some sand.\n\n${LINE_A}`, at(26)),
      user('Stop hook feedback:\nwrite the line for th-0000000000b2', at(26, 10), { isMeta: true }),
      reply('msg-e1b', `Compost next week.\n\n${LINE_B}`, at(27)),
    ])
    const turn = turnRows(rows, { ids: ['msg-e1b'], words: 'Compost next week.', untilMs: ms(27) })
    expect(turn.ids).toEqual(['msg-e1a', 'msg-e1b'])
    expect(turn.whole).toBe(true)
  })

  it('a turn the Stop check sent back that ended on a line alone is over: the next turn\'s late end reads only its own rows', () => {
    const rows = parse([
      user('when do the beans go in?', at(60)),
      reply('msg-h1', `Next week, after the frost.\n\n${LINE_B}`, at(61)),
      user('Stop hook feedback:\nWalnut: your reply holds no card line for th-0000000000b1', at(61, 5), { isMeta: true }),
      // The session's answer to the note, its line alone: the history folds it into the reply before the note.
      reply('msg-h2', LINE_A, at(61, 10)),
      user('and the peas?', at(70)),
      reply('msg-h3', 'Peas go in now.', at(71)),
    ])
    expect(rows.some((r) => r.msgId === 'msg-h2')).toBe(false)
    expect(endRowId(rows, { ids: ['msg-h1', 'msg-h2'], words: LINE_A, untilMs: ms(61, 10) })).toBe('msg-h1')
    // His next message opened a turn of its own: the note was no word of the turn, its reply the last.
    expect(turnRows(rows, { ids: ['msg-h3'], words: 'Peas go in now.', untilMs: ms(71) })).toEqual({ texts: ['Peas go in now.'], ids: ['msg-h3'], whole: true })
  })

  it('a message the CLI took during the Stop continuation: one turn, both its lines read', () => {
    // As Claude Code logs a mid-turn take: the send's enqueue, then its queued_command attachment
    // where the model saw it, then the remove (session-history-take-place.test.ts).
    const queue = (operation: string, content: string, when: string) => ({ type: 'queue-operation', operation, timestamp: when, sessionId: 's', content })
    const taken = (prompt: string, when: string) => ({ type: 'attachment', uuid: `q-${++seq}`, timestamp: when, attachment: { type: 'queued_command', prompt, commandMode: 'prompt' } })
    const later = 'and the peas?'
    for (const m2 of [`Peas go in now.\n\n${LINE_A}`, LINE_A]) {
      const rows = parse([
        user('when do the beans go in?', at(80)),
        queue('enqueue', later, at(80, 30)),
        reply('msg-j1', `Next week, after the frost.\n\n${LINE_B}`, at(81)),
        user('Stop hook feedback:\nWalnut: your reply holds no card line for th-0000000000b1', at(81, 5), { isMeta: true }),
        taken(later, at(81, 6)),
        queue('remove', later, at(81, 6)),
        reply('msg-j2', m2, at(82)),
      ])
      expect(rows.some((r) => r.role === 'user' && r.text === later && !r.queued), 'the take is a row of its own').toBe(true)
      // The end heard late: the CLI's one turn streamed both messages.
      const turn = turnRows(rows, { ids: ['msg-j1', 'msg-j2'], words: 'Peas go in now.', untilMs: ms(82) })
      const all = turn.texts.join('\n')
      expect(all, m2).toContain(LINE_B)
      if (m2 !== LINE_A) {
        expect(all).toContain(LINE_A)
        expect(turn.whole).toBe(true)
      } else {
        // Lines alone right after a sent row have no reply to fold into: the parse keeps no row of
        // them (history-parse.ts turnReplyOf), so the read is not whole and the session is told.
        expect(rows.some((r) => r.msgId === 'msg-j2')).toBe(false)
        expect(turn.whole).toBe(false)
      }
    }
  })

  it('two ends under 2 s apart are two turns: each end reads only its own rows', () => {
    const rows = parse([
      user('how deep should the beds be?', at(30)),
      reply('msg-a', `Thirty centimetres.\n\n${LINE_A}`, at(31)),
      user('and the compost?', at(31, 0.5)),
      reply('msg-b', `Turning it weekly.\n\n${LINE_B}`, at(31, 1)),
    ])
    expect(turnRows(rows, { ids: ['msg-a'], words: 'Thirty centimetres.', untilMs: ms(31) })).toEqual({ texts: [expect.stringContaining(LINE_A)], ids: ['msg-a'], whole: true })
    expect(turnRows(rows, { ids: ['msg-b'], words: 'Turning it weekly.', untilMs: ms(31, 1) })).toEqual({ texts: [expect.stringContaining(LINE_B)], ids: ['msg-b'], whole: true })
  })

  it('a message the leader streamed for the turn that is not among its rows: not whole; no end row at all: nothing', () => {
    const rows = parse([
      user('and what soil goes in them?', at(24)),
      reply('msg-e1b', `Compost next week.\n\n${LINE_B}`, at(35)),
    ])
    expect(turnRows(rows, { ids: ['msg-gone', 'msg-e1b'], words: 'Compost next week.', untilMs: ms(35) }).whole).toBe(false)
    expect(turnRows(parse([user('hello', at(24))]), { ids: ['msg-x'], untilMs: ms(35) })).toEqual({ texts: [], ids: [], whole: false })
  })
})

describe('a turn end\'s reply row: the row the history keeps, whatever message the turn streamed last', () => {
  it('a turn that ends on a message of card lines alone names the reply before it, the row that message folds into', () => {
    const rows = parse([
      user('how tall should the bean poles be?', at(40)),
      reply('msg-f1', `Two metres, tied at the top.\n\n${LINE_B}`, at(41)),
      // Walnut sent a missing line back: the session's next message is that line alone.
      reply('msg-f2', LINE_A, at(42)),
    ])
    // The history keeps no row of the card-only message: its line went to the reply before it.
    expect(rows.some((r) => r.msgId === 'msg-f2')).toBe(false)
    expect(endRowId(rows, { ids: ['msg-f1', 'msg-f2'], words: LINE_A, untilMs: ms(42) })).toBe('msg-f1')
  })

  it('the newest streamed message that has a row; by the end\'s words when none streamed; never by time alone', () => {
    const rows = parse([
      user('and the peas?', at(50)),
      tool('msg-g0', at(50, 10)),
      toolResult(at(50, 20)),
      reply('msg-g1', `Peas go in next week.\n\n${LINE_A}`, at(51)),
    ])
    expect(endRowId(rows, { ids: ['msg-g0', 'msg-g1'], untilMs: ms(51) })).toBe('msg-g1')
    expect(endRowId(rows, { words: 'Peas go in next week.', untilMs: ms(51) })).toBe('msg-g1')
    expect(endRowId(rows, { ids: ['msg-elsewhere'], words: 'Words no row holds.', untilMs: ms(51) })).toBeUndefined()
  })
})
