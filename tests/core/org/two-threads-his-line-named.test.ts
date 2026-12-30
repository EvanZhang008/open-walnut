/**
 * Where a turn puts his chat-only message when a line names it by continues="#n" (src/core/org/thread-chat-first.ts placeTurn),
 * and how the turn's lines read once that is known (reply-card-named-chat.ts). By number and id alone, never by its words.
 * The whole way, from his send to the card: tests/e2e/two-threads-his-line-named.test.ts. Made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import type { CardTag } from '../../../src/lib/card-tag.js'
import { linesNamingChat } from '../../../src/core/org/reply-card-named-chat.js'
import { placeTurn } from '../../../src/core/org/thread-chat-first.js'
import { saidOfLine } from '../../../src/core/org/reply-said.js'
import type { SaidRefusal } from '../../../src/core/org/thread-requests-said.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-01T09:00:00.000Z', SID = 'sid-garden'
const BEDS = 'th-0000000a0001', POND = 'th-0000000a0002', HELD = 'th-0000000a0003'
const card = (id: string, msg: string, req: number, more = {}) => ({ id, title: id, state: 'answered', createdAt: AT, updatedAt: AT, by: 'human', messages: [{ id: msg, at: AT, text: 'x', via: 'chat', req, sid: SID }], ...more }) as unknown as OrgThread
const file = (held = {}) => ({ version: 1, taskId: 'garden', threads: [card(BEDS, 'tm-a1', 1), card(POND, 'tm-a2', 2), card(HELD, 'tm-a3', 3, { forNow: true, chatOnly: true, ...held })] }) as unknown as ThreadsFile
const line = (thread: string, more: Partial<CardTag> = {}) => ({ thread, state: 'done', latest: 'x', ...more }) as CardTag
const place = (lines: CardTag[], f = file()) => placeTurn(f.threads, lines, [f.threads[2]!]).get(HELD)
/** The file once his message joined `into`; none: the store refused the join. */
const joined = (f: ThreadsFile, into?: string) => ({ ...f, threads: f.threads.filter((t) => !into || t.id !== HELD).map((t) => (t.id === into ? { ...t, messages: [...t.messages, ...f.threads[2]!.messages] } : t)) }) as ThreadsFile
const read = (cards: CardTag[], into: string | undefined = POND, f = file()) => { const told: SaidRefusal[] = [], as = linesNamingChat(f, SID, [{ cards }])(joined(f, into)); return { cards: cards.map((c) => as(c, told)), told } }

describe('his chat line, named by a line of a reply on two threads', () => {
  it.each<[string, Partial<CardTag>[]]>([
    ['an answer to an older question alone', [{ continues: [2], part: 'The pump runs.' }]],
    ['an answer to an older question, and words that name none', [{ continues: [2], part: 'The pump runs.' }, { part: 'Eight degrees.' }]],
    ['an answer to an older question, and words that only tell', [{ state: 'working', part: 'I am looking.' }, { continues: [2], part: 'The pump runs.' }]],
    ['a line with no words', [{}]],
    ['words that name none', [{ part: 'Eight degrees.' }]],
  ])('one card written, his new question named by no line: it goes there: %s', (_how, lines) => {
    expect(place(lines.map((x) => line(POND, x)))).toEqual({ how: 'join', into: POND })
  })

  it.each<[string, Partial<CardTag>]>([['its number', { continues: [3] }], ['its number beside another', { continues: [2, 3] }], ['its id', { byId: { continues: ['tm-a3'] } }], ['a block of the line beside', { also: [line(POND, { continues: [3] })] }]])('goes to the line that names %s', (_how, more) => {
    expect(place([line(BEDS), line(POND, more)])).toEqual({ how: 'join', into: POND })
  })

  it('named by none it goes where the last line writes; where that one cannot take it, or with no line, it is chat', () => {
    const f = file(), closed = { ...f, threads: f.threads.map((t) => (t.id === POND ? { ...t, closed: { at: AT, by: 'human', how: 'acked' } } : t)) } as unknown as ThreadsFile
    expect(place([line(BEDS), line(POND)])).toEqual({ how: 'join', into: POND })
    expect(place([line(POND, { continues: [2] }), line(BEDS)])).toEqual({ how: 'join', into: BEDS })
    // The words over the earlier line would stand as its answer. Another task's card is not known here.
    expect(place([line(BEDS), line(POND)], closed)).toEqual({ how: 'chat' })
    expect(place([line(BEDS), line('th-0a1d000000ff')])).toEqual({ how: 'chat' })
    expect(place([line(BEDS, { continues: [3] }), line('th-0a1d000000ff')])).toEqual({ how: 'join', into: BEDS })
    expect(place([])).toEqual({ how: 'chat' })
  })

  it('words on two cards, none for his line: it is chat; one that opens a Request by request="new" is for it', () => {
    const beds = line(BEDS, { part: 'Eight degrees.' }), pond = line(POND, { part: 'The pump runs.' })
    expect([place([beds, pond]), place([pond, beds])]).toEqual([{ how: 'chat' }, { how: 'chat' }])
    expect(place([{ ...beds, request: 'new', requestTitle: 'Warm the beds' }, pond])).toEqual({ how: 'join', into: BEDS })
    expect(place([line(POND, { continues: [2], part: 'The pump runs.' }), beds])).toEqual({ how: 'join', into: BEDS })
  })

  it('words on one card and a line with none on another: it goes where the words are, in either order', () => {
    const beds = line(BEDS, { part: 'Eight degrees.' }), quiet = line(POND, { state: 'working' })
    expect([place([beds, quiet]), place([quiet, beds])]).toEqual([{ how: 'join', into: BEDS }, { how: 'join', into: BEDS }])
  })

  it('named by a line whose card is closed, it is on no other card', () => {
    const f = file(), closed = { ...f, threads: f.threads.map((t) => (t.id === POND ? { ...t, closed: { at: AT, by: 'human', how: 'acked' } } : t)) } as unknown as ThreadsFile
    expect(place([line(POND, { continues: [3], part: 'It is warm.' }), line(BEDS, { part: 'Eight degrees.' })], closed)).toEqual({ how: 'chat' })
  })

  it('a card written for an older message by request="#n": his line goes there where no other card has words, and else it is chat', () => {
    const back = line(POND, { continues: [2], viaRequest: true, part: 'The pump runs.' }), other = line(BEDS, { part: 'Eight degrees.' })
    expect(place([back])).toEqual({ how: 'join', into: POND })
    expect([place([back, line(BEDS)]), place([line(BEDS), back])]).toEqual([{ how: 'join', into: POND }, { how: 'join', into: POND }])
    expect([place([back, other]), place([other, back])]).toEqual([{ how: 'chat' }, { how: 'chat' }])
    expect(place([back, line(POND, { part: 'It hums.' })])).toEqual({ how: 'join', into: POND })
  })

  it("another node's number is not his line's", () => {
    const f = file({ messages: [{ id: 'tm-a3', at: AT, text: 'x', via: 'chat', req: 3, reqNode: 'pond-b', sid: SID }] })
    expect(place([line(POND, { continues: [3] }), line(BEDS)], f)).toEqual({ how: 'join', into: BEDS })
  })

  it('named by two lines it goes to the first; the other says an update there, and the session is told once where it stands', () => {
    const lines = [line(POND, { continues: [3] }), line(BEDS, { continues: [3] })]
    expect(place(lines)).toEqual({ how: 'join', into: POND })
    const { cards, told } = read(lines)
    expect(cards.map((c) => [c.continues, saidOfLine(c)?.kind])).toEqual([[[3], 'answer'], [undefined, 'update']])
    expect(told.map((r) => r.text)).toEqual([`${BEDS}: his message #3 stands on ${POND}, so this line's words are an update on ${BEDS}.`])
  })

  it('goes to the second line that names it when the first one\'s card is closed', () => {
    const f = file(), closed = { ...f, threads: f.threads.map((t) => (t.id === POND ? { ...t, closed: { at: AT, by: 'human', how: 'acked' } } : t)) } as unknown as ThreadsFile
    expect(place([line(POND, { continues: [3] }), line(BEDS, { continues: [3] })], closed)).toEqual({ how: 'join', into: BEDS })
  })

  it('his line that could not join leaves both lines as written', () => {
    const lines = [line(POND, { continues: [3] }), line(BEDS, { continues: [3] })], f = file(), told: SaidRefusal[] = []
    const as = linesNamingChat(f, SID, [{ cards: lines }])(joined(f))
    expect([lines.map((c) => as(c, told)), told]).toEqual([lines, []])
  })

  it('another request the second line names stays its place', () => {
    const { cards } = read([line(POND, { continues: [3] }), line(BEDS, { continues: [1, 3] })])
    expect([cards[1]!.continues, saidOfLine(cards[1]!)?.kind]).toEqual([[1], 'answer'])
  })

  it('a line that asks him is written before his line joins, so the number leaves it and nobody is told', () => {
    const { cards, told } = read([line(POND, { state: 'needs', continues: [3] }), line(BEDS)])
    expect([cards[0]!.continues, saidOfLine(cards[0]!)?.kind, told]).toEqual([undefined, 'ask', []])
  })

  it('an id reads as its number; lines that name no chat line of his are the same lines', () => {
    const [named] = read([line(POND, { byId: { continues: ['tm-a3'] } }), line(BEDS)]).cards
    expect([named!.continues, named!.byId]).toEqual([[3], undefined])
    const lines = [line(POND, { continues: [2] }), line(BEDS)], { cards } = read(lines)
    expect(cards.every((c, i) => c === lines[i])).toBe(true)
  })
})
