/**
 * A turn that opened its threads' words is never filed whole, however his messages fall into it
 * (src/core/org/thread-answer-rows.ts turnOpensCards; 2026-12-05 review round 2, B1: his message
 * that came in while the turn worked cut the walk back to the opening, and the words after it were
 * filed whole as the answer to that message, on his other thread). The turn runs back over his
 * messages that came in after a tool call (the history's own turn rule, lib/turn-end-marker.ts
 * noActionRows) to the row after the words a turn ended on. In every case: no text is filed whole,
 * and each pair's words are on its own thread (lib/card-turn.ts readCardTurn, the server's reader).
 * The Stop hook's sent-back note is checked at the source: Claude Code writes it as a user line
 * marked isMeta, the history parse marks it injected, and the projection hands it to the row before
 * it, so it is no row of the transcript the answers are read from. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardOpenLine, cardTagLine } from '../../../src/lib/card-tag.js'
import { readCardTurn } from '../../../src/lib/card-turn.js'
import { splitInternalLines } from '../../../src/lib/internal-lines.js'
import { parseSessionMessages } from '../../../src/core/history-parse.js'
import { InjectedLines } from '../../../src/core/sessions/transcript-injected.js'
import { answerOfRow, answersFromRows, turnOpensCards, type AnswerRow } from '../../../src/core/org/thread-answer-rows.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'

const A = 'th-aaaaaaaaaaaa'
const X = 'th-cccccccccccc'
const Y = 'th-dddddddddddd'
const at = (s: number) => new Date(Date.UTC(2026, 11, 5, 9, 0, s)).toISOString()
const UNTIL = { wholeUntil: new Date(Date.UTC(2026, 11, 5, 10)).toISOString() }
const j = (...l: string[]) => l.join('\n')

/** A transcript row as the projection gives it with a rich read: an assistant row's hidden lines apart. */
function row(role: string, text: string, s: number, kind?: string): AnswerRow {
  const h = role === 'assistant' ? splitInternalLines(text) : { text }
  return { role, text: h.text, timestamp: at(s), ...(kind ? { kind } : {}), ...(h.hidden ? { hidden: h.hidden } : {}) }
}
const his = (id: string, text: string, s: number) => ({ id, at: at(s), text, via: 'chat' as const })
const parts = (msgs: string[]) => readCardTurn(msgs, { reply: true }).flatMap((r) => r.cards.map((c) => [c.thread, c.part]))

const switches = (on: boolean, replyIsCard = on) => { setReplyIsCard(replyIsCard); setReplyTag(on); setOneMatter(on); setCardStream(on) }
beforeEach(() => switches(true))
afterEach(() => switches(false))

describe('his message in the middle of a turn that opened cards', () => {
  const q = his('tm-1', 'How tall should the bean poles be?', 0)
  const m1 = j(cardOpenLine(A), 'Measuring the poles.')
  const tool = (s: number) => row('assistant', 'Bash', s, 'tool')

  it('the review\'s N7: his message on another thread after a tool call, then the end of A\'s words', () => {
    const later = j('Two metres, tied in threes.', cardTagLine(A))
    const mid = his('tm-2', 'And the tulips?', 3)
    const rows = [row('user', q.text, 0), row('assistant', m1, 1), tool(2), row('user', mid.text, 3), row('assistant', later, 4)]
    expect(turnOpensCards(rows, 4)).toBe(true)
    expect(answerOfRow(rows, 4)).toBeNull()
    expect(answerOfRow(rows, 1)).toBeNull()
    expect(answersFromRows([q, mid], rows, UNTIL).size).toBe(0)
    expect(parts([m1, later])).toEqual([[A, 'Measuring the poles.\n\nTwo metres, tied in threes.']])
  })

  it('his message on the same thread the turn opened', () => {
    const later = j('Two metres.', cardTagLine(A))
    const mid = his('tm-2', 'Or three?', 3)
    const rows = [row('user', q.text, 0), row('assistant', m1, 1), tool(2), row('user', mid.text, 3), row('assistant', later, 4)]
    expect(answersFromRows([q, mid], rows, UNTIL).size).toBe(0)
    expect(parts([m1, later])).toEqual([[A, 'Measuring the poles.\n\nTwo metres.']])
  })

  it('two messages of his on two threads, each after a tool call', () => {
    const m2 = his('tm-2', 'And the tulips?', 3)
    const m3 = his('tm-3', 'And the hose?', 5)
    const later = j('Two metres.', cardTagLine(A))
    const rows = [row('user', q.text, 0), row('assistant', m1, 1), tool(2), row('user', m2.text, 3), tool(4), row('user', m3.text, 5), row('assistant', later, 6)]
    expect(answersFromRows([q, m2, m3], rows, UNTIL).size).toBe(0)
    expect(parts([m1, later])).toEqual([[A, 'Measuring the poles.\n\nTwo metres.']])
  })

  it('his message, then an opening for its thread: its words go there, and A\'s to A', () => {
    const mid = his('tm-2', 'And the tulips?', 3)
    const later = j('Two metres.', cardTagLine(A), cardOpenLine(X), 'Tulips go in during November.', cardTagLine(X))
    const rows = [row('user', q.text, 0), row('assistant', m1, 1), tool(2), row('user', mid.text, 3), row('assistant', later, 4)]
    expect(answersFromRows([q, mid], rows, UNTIL).size).toBe(0)
    expect(parts([m1, later])).toEqual([[A, 'Measuring the poles.\n\nTwo metres.'], [X, 'Tulips go in during November.']])
  })

  it('the review\'s N8: an info line after the node\'s words is passed over, as the history\'s own turn rule does', () => {
    const info: AnswerRow = { role: 'system', text: 'Conversation compacted', timestamp: at(2), systemVariant: 'info' }
    const later = j('Two metres.', cardTagLine(A))
    const rows = [row('user', q.text, 0), row('assistant', m1, 1), info, row('assistant', later, 3)]
    expect(turnOpensCards(rows, 3)).toBe(true)
    expect(answerOfRow(rows, 3)).toBeNull()
    expect(answersFromRows([q], rows, UNTIL).size).toBe(0)
  })

  it('a turn that ended on words, then his next message: a new turn, read as today when it opens nothing', () => {
    const done = j('Two metres.', cardTagLine(A))
    const next = his('tm-2', 'Thanks. How long is the hose?', 10)
    const rows = [row('user', q.text, 0), row('assistant', m1, 1), tool(2), row('assistant', done, 3), row('user', next.text, 10), row('assistant', 'Fifteen metres.', 11)]
    expect(answerOfRow(rows, 3)).toBeNull()
    expect(answerOfRow(rows, 5)).toMatchObject({ text: 'Fifteen metres.' })
    expect(answersFromRows([q, next], rows, UNTIL).get('tm-2')).toMatchObject({ text: 'Fifteen metres.' })
  })
})

describe('the Stop hook\'s sent-back note between two messages of one turn', () => {
  const line = (o: Record<string, unknown>) => JSON.stringify(o)
  const NOTE = `Stop hook feedback:\nWalnut: your reply holds no card line for thread ${Y}: ${cardTagLine(Y)}`
  const jsonl = [
    line({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(0), message: { role: 'user', content: 'How tall should the bean poles be?' } }),
    line({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(1), message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: j(cardOpenLine(A), 'Two metres.', cardTagLine(A)) }] } }),
    line({ type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: at(2), message: { role: 'user', content: NOTE } }),
    line({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: at(3), message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: j('The tulips wait for November.', cardTagLine(Y)) }] } }),
  ].join('\n')

  it('is an injected line in the history, and no row of the transcript: the turn reads as one', () => {
    const parsed = parseSessionMessages(jsonl)
    const note = parsed.find((m) => m.role === 'user' && m.text.includes('Stop hook feedback'))
    expect(note?.injected).toBe(true)
    // The projection's own step for an injected line (session-projection.ts): kept on the row before it, never a row.
    const rows: Array<AnswerRow & { injectedAfter?: unknown[] }> = [row('user', 'How tall should the bean poles be?', 0), row('assistant', parsed.find((m) => m.role === 'assistant')!.text, 1)]
    expect(new InjectedLines('live').take(note!.text, rows)).toBe('kept')
    expect(rows[1].injectedAfter).toHaveLength(1)
    // So the rows are the question and the turn's two messages, and nothing of them is filed whole.
    const all = [row('user', 'How tall should the bean poles be?', 0), row('assistant', j(cardOpenLine(A), 'Two metres.', cardTagLine(A)), 1), row('assistant', j('The tulips wait for November.', cardTagLine(Y)), 3)]
    expect(answerOfRow(all, 2)).toBeNull()
    expect(answersFromRows([his('tm-1', 'How tall should the bean poles be?', 0)], all, UNTIL).size).toBe(0)
  })
})

describe('the rule holds only while the stream is in force (review round 2, L5)', () => {
  const q = his('tm-1', 'How tall should the bean poles be?', 0)
  const rows = [row('user', q.text, 0), row('assistant', j(cardOpenLine(A), 'Two metres.', cardTagLine(A)), 1)]

  it('stream on, the reply as the card off: a reply with an opening line is read as before the stream, whole', () => {
    switches(true, false)
    expect(turnOpensCards(rows, 1)).toBe(false)
    expect(answersFromRows([q], rows, UNTIL).get('tm-1')).toMatchObject({ text: 'Two metres.' })
  })

  it('both on: none', () => {
    expect(answersFromRows([q], rows, UNTIL).size).toBe(0)
  })
})

describe('a reply whose lines name other threads is no one\'s whole answer while the reply is the card (2026-12-16)', () => {
  const q = his('tm-1', 'Does the compost need water in a dry spell?', 0)
  const x1 = (open: boolean) => j(...(open ? [cardOpenLine(A)] : []), 'The seed order is in.', cardTagLine(A))
  const x2 = (open: boolean) => j(...(open ? [cardOpenLine(X)] : []), 'The fence posts are set a third deep.', cardTagLine(X))

  it.each([
    { name: 'plain lines, one row, stream on', open: false, rows: 1, stream: true },
    { name: 'plain lines, two rows, stream on', open: false, rows: 2, stream: true },
    { name: 'opening lines, two rows, stream off', open: true, rows: 2, stream: false },
    { name: 'plain lines, one row, stream off', open: false, rows: 1, stream: false },
  ])('$name: his message on another thread gets nothing', ({ open, rows: n, stream }) => {
    setCardStream(stream)
    const rows = n === 1
      ? [row('user', q.text, 0), row('assistant', j(x1(open), x2(open)), 1)]
      : [row('user', q.text, 0), row('assistant', x1(open), 1), row('assistant', x2(open), 2)]
    expect(answerOfRow(rows, rows.length - 1)).toBeNull()
    expect(answersFromRows([q], rows, UNTIL).size).toBe(0)
  })

  it('a reply with no line at all is read whole, as before', () => {
    const rows = [row('user', q.text, 0), row('assistant', 'Yes, once a week.', 1)]
    expect(answersFromRows([q], rows, UNTIL).get('tm-1')).toMatchObject({ text: 'Yes, once a week.' })
  })

  it('the reply as the card off: lines are status lines, the reply is read whole, as before', () => {
    switches(true, false)
    const rows = [row('user', q.text, 0), row('assistant', j(x1(false), x2(false)), 1)]
    expect(answersFromRows([q], rows, UNTIL).get('tm-1')?.text).toContain('The fence posts are set a third deep.')
  })
})
