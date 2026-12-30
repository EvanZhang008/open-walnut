/**
 * Which of his messages one turn read (src/core/org/turn-read-his.ts; docs/reference/threads.md, "A turn answers what it
 * read"): the evidence in its order, and a message nothing names left as nobody's rather than called answered.
 *
 * The rows are the shapes the history parser makes from transcript lines written as Claude Code writes them. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseSessionMessages } from '../../../src/core/session-history.js'
import { hisRowsOf } from '../../../src/core/org/turn-lines-durable.js'
import { allTaken, mayHaveRead, namedTurn, type TurnEvidence } from '../../../src/core/org/turn-read-his.js'
import { sharedAnswerStays } from '../../../src/core/org/thread-answer-off.js'
import { noteEndHeard, noteLinesTaken, resetLinesTakenForTesting, takenByTurn, takenSinceLastEnd } from '../../../src/providers/lines-taken-since.js'
import { answeringEnds, endSaid, noteTurnEnd, resetTurnEnds } from '../../../src/core/sessions/turn-ends.js'
import type { ThreadMessage } from '../../../src/core/org/thread-message-types.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e45'
const at = (min: number, s = 0) => new Date(Date.UTC(2026, 11, 8, 9, min) + s * 1000).toISOString()
const ms = (min: number, s = 0) => Date.parse(at(min, s))
let seq = 0
const user = (text: string, when: string) => ({ type: 'user', uuid: `u-${++seq}`, timestamp: when, message: { role: 'user', content: [{ type: 'text', text }] } })
const reply = (id: string, text: string, when: string) => ({ type: 'assistant', uuid: `a-${++seq}`, timestamp: when, message: { id, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text }] } })
const parse = (lines: object[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n'))
const msg = (id: string, text: string, when: string, more: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, text, at: when, via: 'chat', sid: SID, key: `row-${id}`, ...more } as ThreadMessage)

const WALK = 'Can the path take a barrow?', BRICK = 'And would brick last longer?', POND = 'How do we keep the pond clear?'
const his = [msg('a', WALK, at(10)), msg('b', BRICK, at(20)), msg('c', POND, at(30))]
/** Three questions, each answered in a turn of its own; the leader heard none of the ends. */
const lines = () => parse([
  user(WALK, at(10, 2)), reply('m-a', 'The path takes a barrow.', at(11)),
  user(BRICK, at(20, 2)), reply('m-b', 'Brick lasts longer than gravel.', at(21)),
  user(POND, at(30, 2)), reply('m-c', 'Barley straw keeps the pond clear.', at(31)),
])
const known = (k: Partial<TurnEvidence> = {}): TurnEvidence => ({ rows: null, taken: new Set(), ends: [], ...k })
const turn = { sid: SID, after: at(5), upTo: at(31) }

afterEach(() => { resetLinesTakenForTesting(); resetTurnEnds() })

describe('the transcript says which of his messages a turn read', () => {
  it('three turns in one span: each reads its own message alone, whichever is written first', () => {
    const of = (words: string, min: number) => hisRowsOf(lines(), { words, untilMs: ms(min) })
    expect(namedTurn(turn, his, known({ rows: of('Barley straw keeps the pond clear.', 31) })).read).toEqual(['c'])
    expect(namedTurn(turn, his, known({ rows: of('Brick lasts longer than gravel.', 21) })).read).toEqual(['b'])
    expect(namedTurn(turn, his, known({ rows: of('The path takes a barrow.', 11) })).read).toEqual(['a'])
  })

  it('several messages one turn read together are all its own, and the span needs no names', () => {
    const rows = parse([user(WALK, at(10, 2)), user(BRICK, at(20, 2)), user(POND, at(30, 2)), reply('m-c', 'Yes, yes, and barley straw.', at(31))])
    const read = hisRowsOf(rows, { words: 'Yes, yes, and barley straw.', untilMs: ms(31) })
    expect(read?.own.map((r) => r.text)).toEqual([WALK, BRICK, POND])
    expect(namedTurn(turn, his, known({ rows: read }))).toBe(turn)
  })

  it('the same words asked twice: each message takes one row', () => {
    const twice = [msg('a', WALK, at(10)), msg('b', WALK, at(20))]
    const rows = parse([user(WALK, at(10, 2)), reply('m-a', 'It takes one.', at(11)), user(WALK, at(20, 2)), reply('m-b', 'Still, it takes one.', at(21))])
    expect(namedTurn({ ...turn, upTo: at(21) }, twice, known({ rows: hisRowsOf(rows, { words: 'Still, it takes one.', untilMs: ms(21) }) })).read).toEqual(['b'])
  })

  it('messages that waited together and went in as one row are all of the turn that read it', () => {
    const rows = parse([user(WALK, at(10, 2)), reply('m-a', 'It takes one.', at(11)), user(`${BRICK}\n\n${POND}`, at(30, 2)), reply('m-c', 'Brick lasts longer, and barley straw.', at(31))])
    expect(namedTurn(turn, his, known({ rows: hisRowsOf(rows, { words: 'Brick lasts longer, and barley straw.', untilMs: ms(31) }) })).read).toEqual(['b', 'c'])
  })

  it('short words sent twice, the first already answered: the second takes its own row, not the earlier one', () => {
    const rows = parse([user('yes', at(20)), reply('m-a', 'Then gravel it is.', at(20, 30)), user('yes', at(21)), reply('m-b', 'And straw.', at(21, 30))])
    const second = [msg('b', 'yes', at(21))]
    expect(namedTurn({ ...turn, upTo: at(21, 30) }, second, known({ rows: hisRowsOf(rows, { words: 'And straw.', untilMs: ms(21, 30) }) }))).toEqual({ ...turn, upTo: at(21, 30) })
  })

  it('a turn whose opening is not among the rows, or whose own message ids are not, names nothing', () => {
    expect(hisRowsOf(lines().slice(-1), { words: 'Barley straw keeps the pond clear.', untilMs: ms(31) })).toBeNull()
    expect(hisRowsOf(lines(), { ids: ['m-not-written-yet'], words: 'Barley straw keeps the pond clear.', untilMs: ms(31) })).toBeNull()
  })

  it('a turn heard up to its first message only still ends at its last words, with the message that came in between', () => {
    const rows = parse([user(WALK, at(10, 2)), reply('m-a', 'It takes one, let me look at the brick.', at(11)), user(BRICK, at(12)), reply('m-b', 'Brick lasts longer.', at(13))])
    // The first message ends in words, so by the turn rule the second question opens the turn that ends with the reply.
    expect(hisRowsOf(rows, { ids: ['m-a'], words: 'Brick lasts longer.', untilMs: ms(13) })?.own.map((r) => r.text)).toContain(BRICK)
  })

  it('an end that is not found by its words or its ids names nothing', () => {
    expect(hisRowsOf(lines(), { words: 'Nothing said here.', untilMs: ms(31) })).toBeNull()
  })
})

describe('with no transcript, the order things were heard in, then the ends known', () => {
  it('a message its CLI took for this turn is its own, one an end came after is not, and none is called answered by a guess', () => {
    const k = known({ taken: new Set(['row-c']), ends: [ms(11), ms(21), ms(31)] })
    expect(namedTurn(turn, his, k).read).toEqual(['c'])
    expect(namedTurn(turn, his, known({ ends: [ms(11), ms(21), ms(31)] })).read).toEqual(['c'])
  })
  it('nothing speaks against the span: it is one turn, as it always read', () => {
    expect(namedTurn(turn, his, known({ ends: [ms(5), ms(31)] }))).toBe(turn)
  })
  it('an end behind a newer one, with no word on what it read, read nothing', () => {
    expect(namedTurn(turn, his, known({ ends: [ms(31)], outrun: true })).read).toEqual([])
  })
  it('the lines a turn took are those between the end before it and its own, a settle said again being no end', () => {
    const row = (id: string) => ({ id, message: '', enqueuedAt: '' })
    noteLinesTaken(SID, [row('row-a')])
    noteEndHeard('t1', SID, 1)
    noteLinesTaken(SID, [row('row-b'), row('row-c')])
    noteEndHeard('t2', SID, 2)
    noteEndHeard('t2-settled', SID, 2)
    expect([...takenByTurn(SID, 't1')]).toEqual(['row-a'])
    for (const t of ['t2', 't2-settled']) expect([...takenByTurn(SID, t)].sort()).toEqual(['row-b', 'row-c'])
    expect(allTaken(his.slice(1), takenByTurn(SID, 't2'))).toBe(true)
    expect(allTaken(his, takenByTurn(SID, 't2'))).toBe(false)
  })
})

describe('an end that failed or said nothing answered none of his messages', () => {
  const row = (id: string) => ({ id, message: '', enqueuedAt: '' })
  it('the next turn that speaks has its lines as well as its own', () => {
    noteLinesTaken(SID, [row('row-a')])
    noteEndHeard('t1', SID, 1, false)
    expect([...takenSinceLastEnd(SID)]).toEqual(['row-a'])
    noteLinesTaken(SID, [row('row-b')])
    noteEndHeard('t2', SID, 2)
    expect([...takenByTurn(SID, 't2')]).toEqual(['row-a', 'row-b'])
    expect([...takenSinceLastEnd(SID)]).toEqual([])
  })
  it('it stands between no message and the end after it, unless the same end is heard with words', () => {
    noteTurnEnd(SID, ms(11), false)
    noteTurnEnd(SID, ms(31))
    expect(answeringEnds(SID, null)).toEqual([ms(31)])
    noteTurnEnd(SID, ms(11) + 500)
    expect(answeringEnds(SID, null)).toEqual([ms(11), ms(31)])
    // A settle with no words of its own, heard after the end's result, takes nothing back.
    noteTurnEnd(SID, ms(31) + 500, false)
    expect(answeringEnds(SID, null)).toEqual([ms(11), ms(31)])
    expect(endSaid({ result: ' ', replies: ['', 'Gravel.'] })).toBe(true)
    for (const none of [{}, { result: '', replies: [' '] }, { result: 'API Error', endedOnError: true }]) expect(endSaid(none)).toBe(false)
  })
  it('a turn number met again after another turn is a new process\'s turn', () => {
    noteEndHeard('old-1', SID, 1)
    noteEndHeard('old-2', SID, 2)
    noteLinesTaken(SID, [row('row-c')])
    noteEndHeard('new-1', SID, 1)
    expect([...takenByTurn(SID, 'new-1')]).toEqual(['row-c'])
  })
})

it('what a turn may have read: this session\'s, by its end, in the span or held as chat from before it, never one still in line', () => {
  const thread = (id: string, messages: ThreadMessage[], more = {}) => ({ id, title: id, messages, ...more }) as unknown as OrgThread
  const threads = [
    thread('held', [msg('old', WALK, at(2))], { chatOnly: true }),
    thread('card', [msg('before', BRICK, at(3)), msg('in', POND, at(12)), msg('line', 'And the shed?', at(13)), msg('later', 'And the gate?', at(40)), msg('theirs', 'x', at(12), { sid: 'other' })]),
    thread('gone', [msg('moved', 'y', at(12))], { mergedInto: 'card' }),
  ]
  expect(mayHaveRead(threads, { ...turn, queued: ['line'] }).map((m) => m.id)).toEqual(['old', 'in'])
  expect(mayHaveRead(threads, { ...turn, queuedAll: true })).toEqual([])
})

describe('an agent takes a message elsewhere: an answer it shares with one that stays is left behind', () => {
  const shared = { at: at(31), text: 'Barley straw keeps the pond clear.' }
  it('the one that goes is unanswered there, and those that stay keep it', () => {
    const [a, c] = sharedAnswerStays([msg('a', WALK, at(10), { answer: shared }), msg('c', POND, at(30), { answer: shared })], new Set(['a']), 'session', at(40))
    expect(a!.answer).toBeUndefined()
    expect(a!.answerOff).toMatchObject({ replyAt: shared.at })
    expect(c!.answer).toEqual(shared)
  })
  it('an answer of its own goes with it, and one all of whose messages go goes with them', () => {
    const own = [msg('a', WALK, at(10), { answer: { at: at(11), text: 'It takes a barrow.' } }), msg('c', POND, at(30), { answer: shared })]
    expect(sharedAnswerStays(own, new Set(['a']), 'session', at(40))[0]!.answer?.text).toBe('It takes a barrow.')
    const both = [msg('a', WALK, at(10), { answer: shared }), msg('c', POND, at(30), { answer: shared })]
    expect(sharedAnswerStays(both, new Set(['a', 'c']), 'session', at(40)).map((m) => m.answer)).toEqual([shared, shared])
  })
})
