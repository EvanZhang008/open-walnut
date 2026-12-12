/**
 * Which rows a chat's raw read is for (experiment chat_hidden_parts, written-replies-model.ts).
 * Review 2026-12-05: the read was decided by the row count, so older rows loaded above were never
 * read, a chat that got shorter read nothing until it outgrew its old length, and a row whose
 * hidden lines changed kept its old written text.
 */
import { describe, expect, it } from 'vitest'
import { cardOpenLine } from '../../src/lib/card-tag'
import { chatCardPieces } from '../../src/lib/card-chat-pieces'
import { PAGE_TURNS, WRITTEN_MARGIN_ROWS, WRITTEN_OVERLAP, WRITTEN_ROWS_MAX, marksAfter, pageHop, readFrom, rowsToRead, settledBy, windowFromId, type WrittenRow } from '../../web/src/components/sessions/written-replies-model'

/** Turn n's time: a person's message, then the reply a second later. */
const at = (n: number, s = 0) => new Date(Date.UTC(2026, 3, 1) + n * 60_000 + s * 1000).toISOString()
const ask = (n: number): WrittenRow => ({ role: 'user', text: `ask ${n}`, timestamp: at(n) })
const reply = (n: number, hidden?: string): WrittenRow => ({ role: 'assistant', msgId: `msg_${n}`, text: `reply ${n}`, timestamp: at(n, 1), ...(hidden ? { hidden } : {}) })
const chat = (from: number, to: number): WrittenRow[] => Array.from({ length: to - from }, (_, k) => [ask(from + k), reply(from + k)]).flat()
/** The chat as a read of it settles it. */
const readAll = (rows: WrittenRow[]) => rowsToRead(rows, new Map())!.marks

describe('rowsToRead', () => {
  it('a chat never read: the whole of it', () => {
    const rows = chat(0, 5)
    expect(rowsToRead(rows, new Map())).toEqual({ tail: rows.length, ids: ['msg_0', 'msg_1', 'msg_2', 'msg_3', 'msg_4'], marks: expect.any(Map), key: expect.any(String) })
    expect([...readAll(rows).keys()]).toEqual(['msg_0', 'msg_1', 'msg_2', 'msg_3', 'msg_4'])
  })

  it('every reply read as it stands: no read', () => {
    const rows = chat(0, 5)
    expect(rowsToRead(rows, readAll(rows))).toBeNull()
    // A row with no id, or a person's, is never a reason to read.
    expect(rowsToRead([...rows, ask(9), { role: 'assistant', text: 'no id' }], readAll(rows))).toBeNull()
  })

  it('new rows at the end: they and a few before them', () => {
    const before = chat(0, 40)
    const rows = [...before, ...chat(40, 41)]
    expect(rowsToRead(rows, readAll(before))!.tail).toBe(1 + WRITTEN_OVERLAP)
  })

  it('older rows loaded above: the read reaches the first of them', () => {
    const newest = chat(20, 40)
    const rows = [...chat(0, 20), ...newest]
    expect(rowsToRead(rows, readAll(newest))!.tail).toBe(rows.length)
  })

  it('a chat that got shorter and grew again reads its new rows', () => {
    const long = chat(0, 40)
    const rewound = [...chat(0, 10), ask(90), { ...reply(90) }]
    expect(rowsToRead(rewound, readAll(long))!.tail).toBe(1 + WRITTEN_OVERLAP)
  })

  it('a reply whose hidden lines or words changed since it was read is read again', () => {
    const rows = chat(0, 30)
    const read = readAll(rows)
    const gift = rows.map((m) => (m.msgId === 'msg_29' ? { ...m, hidden: '<walnut-card thread="th-0a1b2c3d4e5f" state="done"/>' } : m))
    expect(rowsToRead(gift, read)!.tail).toBe(1 + WRITTEN_OVERLAP)
    const grown = rows.map((m) => (m.msgId === 'msg_29' ? { ...m, text: `${m.text} and more` } : m))
    expect(rowsToRead(grown, read)!.tail).toBe(1 + WRITTEN_OVERLAP)
  })

  it('a person\'s message with an id is a row to read too: the lines no chat draws stand beside it', () => {
    const rows = chat(0, 30)
    const read = readAll(rows)
    expect(rowsToRead([...rows, { role: 'user', msgId: 'u_30', text: 'ask 30' }], read)!.tail).toBe(1 + WRITTEN_OVERLAP)
  })

  it('two rows that share an id (one message at the seam of an older page) settle as one: no read for ever', () => {
    const rows: WrittenRow[] = [{ role: 'assistant', msgId: 'msg_s', text: 'first half' }, { role: 'assistant', msgId: 'msg_s', text: 'the second half of it' }, ...chat(0, 3)]
    const first = rowsToRead(rows, new Map())!
    expect(first.tail).toBe(rows.length)
    expect(rowsToRead(rows, first.marks)).toBeNull()
    // Either of the two changing is a reason to read, from the first of them.
    const grown = rows.map((m, i) => (i === 1 ? { ...m, text: `${m.text} and more` } : m))
    expect(rowsToRead(grown, first.marks)!.tail).toBe(rows.length)
  })

  it('a turn that ends reads the last rows again: the lines after them were written with no row changing', () => {
    const rows = chat(0, 30)
    const read = readAll(rows)
    expect(rowsToRead(rows, read)).toBeNull()
    const ended = rowsToRead(rows, read, '1')!
    expect(ended.tail).toBe(1 + WRITTEN_OVERLAP)
    // Settled, the same stamp asks nothing; the next one (a line written late) asks again.
    expect(rowsToRead(rows, ended.marks, '1')).toBeNull()
    expect(rowsToRead(rows, ended.marks, '2')!.tail).toBe(1 + WRITTEN_OVERLAP)
    // A new row takes the stamp with it: the old last row is read again without it, within the same tail.
    expect(rowsToRead([...rows, ...chat(30, 31)], ended.marks, '2')!.tail).toBe(3 + WRITTEN_OVERLAP)
  })

  it('the same rows in a new array ask the same read; a changed row asks another', () => {
    const rows = chat(0, 6)
    expect(rowsToRead([...rows], new Map())!.key).toBe(rowsToRead(rows, new Map())!.key)
    expect(rowsToRead([...rows, ...chat(6, 7)], new Map())!.key).not.toBe(rowsToRead(rows, new Map())!.key)
  })

  it('older rows loaded above a chat longer than the read reaches: an older page reads them', () => {
    const newest = chat(20, 400)
    const rows = [...chat(0, 20), ...newest]
    const need = rowsToRead(rows, readAll(newest))!
    expect(need.tail).toBe(0)
    // The page ends at the first row after it with a time and an id (the reply; the person's message has no id).
    expect(need.before).toEqual({ at: rows[41]!.timestamp, id: 'msg_20' })
    expect(need.ids).toEqual(Array.from({ length: 20 }, (_, k) => `msg_${k}`))
    // A new reply at the end is read first, by the tail read.
    const grown = [...rows, ...chat(400, 401)]
    expect(rowsToRead(grown, readAll(newest))!.tail).toBe(1 + WRITTEN_OVERLAP)
  })

  it('never more than the cap: its answer settles the rows it covered, an older page the rest', () => {
    const rows = chat(0, 500)
    const need = rowsToRead(rows, new Map())!
    expect(need.tail).toBe(WRITTEN_ROWS_MAX)
    expect(need.marks.size).toBe(500)
    const read = marksAfter(new Map(), need, settledBy(need, new Set(need.ids)).ids)
    expect(read.size).toBe(WRITTEN_ROWS_MAX / 2)
    expect(rowsToRead(rows, read)!.before).toEqual({ at: rows[1001 - WRITTEN_ROWS_MAX]!.timestamp, id: rows[1001 - WRITTEN_ROWS_MAX]!.msgId })
  })
})

/**
 * Every row the chat holds gets its written text, wherever it came from (2026-12-11: after "Load
 * earlier turns" brought 41 and 74 older rows, 1 and 0 more cards drew). A small transcript server
 * answers the reads as the history route does: a tail read from the end of the file only (`cut`
 * rows at most, the 4 MB window of a long transcript), an older page of PAGE_TURNS turns before a row.
 */
describe('the written replies reach every row the chat holds', () => {
  const T_ID = 'th-00000000be01'
  const written = (n: number) => `Turn ${n}: the beans are up.\n\n${cardOpenLine(T_ID)}\nBed ${n} is weeded.\n<walnut-card thread="${T_ID}" state="answered" latest="Bed ${n} is weeded"/>`
  /** The transcript as the server holds it: each reply with its text as written. */
  const transcript = (turns: number) => chat(0, turns).map((m) => (m.msgId ? { ...m, rawText: written(Number(m.msgId.slice(4))) } : m))
  type Served = ReturnType<typeof transcript>

  /** Runs the chat's reads until none is left: what they hold, and how many went to the server. */
  function readUntilDone(rows: WrittenRow[], server: Served, state: State, cut = Infinity, from = 0, stamp = '') {
    let reads = 0
    for (let want = rowsToRead(rows, state.read, stamp, state.floor, from); want; want = rowsToRead(rows, state.read, stamp, state.floor, from)) {
      expect(reads++, 'the reads end').toBeLessThan(50)
      state.asked.push(want.before ? 'page' : want.tail > 0 ? 'tail' : 'none')
      let answer: Served = []
      let reachedStart = false
      let windowed = false
      if (want.before) {
        const end = want.before.id ? server.findIndex((m) => m.msgId === want.before!.id) : server.findIndex((m) => m.timestamp === want.before!.at)
        const from = Math.max(0, end - PAGE_TURNS * 2)
        answer = server.slice(from, end)
        reachedStart = from === 0
      } else if (want.tail > 0) {
        answer = server.slice(-Math.min(want.tail, cut))
        windowed = server.length > cut
      } else reads--
      for (const m of answer) if (m.msgId && m.rawText) state.byId.set(m.msgId, m.rawText)
      const got = settledBy(want, new Set(answer.flatMap((m) => (m.msgId ? [m.msgId] : []))), { reachedStart, windowed })
      state.read = marksAfter(state.read, want, got.ids)
      if (got.floor) state.floor = got.floor
    }
    return reads
  }
  type State = { read: Map<string, string>; floor?: string; byId: Map<string, string>; asked: string[] }
  const fresh = (): State => ({ read: new Map<string, string>(), byId: new Map<string, string>(), asked: [] })
  const replyIds = (rows: WrittenRow[]) => rows.flatMap((m) => (m.role === 'assistant' && m.msgId ? [m.msgId] : []))

  it('(e) a short chat makes exactly one read, and every reply has its text', () => {
    const server = transcript(30)
    const rows = chat(0, 30)
    const state = fresh()
    expect(readUntilDone(rows, server, state)).toBe(1)
    expect(replyIds(rows).every((id) => state.byId.has(id))).toBe(true)
  })

  it('(a) a tail answer that held fewer rows than asked leaves the rest unread, and an older page reads them', () => {
    const server = transcript(60)
    const rows = chat(0, 60)
    const want = rowsToRead(rows, new Map())!
    // The server answered only the last 50 rows (the end of a long file).
    const held = new Set(server.slice(-50).flatMap((m) => (m.msgId ? [m.msgId] : [])))
    const got = settledBy(want, held)
    const read = marksAfter(new Map(), want, got.ids)
    expect(read.has('msg_34')).toBe(false)
    expect(read.has('msg_35')).toBe(true)
    // The next read is not the tail again: an older page before the oldest row the tail held.
    const next = rowsToRead(rows, read, '', got.floor)!
    expect(next.tail).toBe(0)
    // The oldest row the tail covered is the person's message of turn 35 (no id here): the page ends at the reply after it.
    expect(next.before).toEqual({ at: rows[71]!.timestamp, id: 'msg_35' })
    const state = fresh()
    readUntilDone(rows, server, state, 50)
    expect(replyIds(rows).filter((id) => !state.byId.has(id))).toEqual([])
  })

  it('(b) after older pages are prepended, their replies get their written text and draw card pieces', () => {
    const server = transcript(100)
    // The chat's first window: the last 20 turns; then three "Load earlier turns" pages.
    let rows = chat(80, 100)
    const state = fresh()
    let reads = readUntilDone(rows, server, state, 40)
    expect(reads).toBe(1)
    for (const from of [60, 40, 20]) {
      rows = [...chat(from, from + PAGE_TURNS), ...rows]
      reads += readUntilDone(rows, server, state, 40)
    }
    // One read per page the chat loaded, never one per row.
    expect(reads).toBe(4)
    const oldest = state.byId.get('msg_20')
    expect(oldest).toBe(written(20))
    expect(chatCardPieces(oldest!)?.filter((p) => p.kind === 'card').map((p) => p.kind === 'card' && p.thread)).toEqual([T_ID])
    expect(replyIds(rows).filter((id) => !state.byId.has(id))).toEqual([])
  })

  it('(c) 650 rows held: the 50 oldest are read too, by an older page', () => {
    const server = transcript(325)
    const rows = chat(0, 325)
    const state = fresh()
    expect(readUntilDone(rows, server, state)).toBe(3)
    for (const n of [0, 24, 25]) expect(state.byId.has(`msg_${n}`)).toBe(true)
  })

  it('(d) a row no read answers is given up after the read that should have held it, and falls back', () => {
    const server = transcript(30)
    // The chat holds a reply the transcript does not (an id it never wrote), above the first window.
    const stray: WrittenRow = { role: 'assistant', msgId: 'msg_stray', text: 'reply stray', timestamp: at(0, 2) }
    const rows = [...chat(0, 1), stray, ...chat(1, 30)]
    const state = fresh()
    readUntilDone(rows, server, state)
    // Settled (it falls back to its hidden lines after its words), with no text, and no read asks for it again.
    expect(state.read.has('msg_stray')).toBe(true)
    expect(state.byId.has('msg_stray')).toBe(false)
    expect(rowsToRead(rows, state.read, '', state.floor)).toBeNull()
    // A page that held no row of the chat gives up every row above it: the next page would start at the same row.
    const above = rowsToRead([...chat(0, 3), ...chat(3, 30)], new Map(chat(3, 30).flatMap((m) => (m.msgId ? [[m.msgId, `${(m.text ?? '').length}:0`]] : []))), '', 'msg_3')!
    expect(above.before).toBeDefined()
    expect(settledBy(above, new Set(), { reachedStart: true }).ids).toEqual(['msg_0', 'msg_1', 'msg_2'])
    expect(settledBy(above, new Set(['msg_old'])).ids).toEqual(['msg_0', 'msg_1', 'msg_2'])
  })

  it('a chat restored with 2,000 held rows reads only the rows its window draws, and one page more as it widens by a page', () => {
    const server = transcript(1000)
    const rows = chat(0, 1000)
    const state = fresh()
    // The window draws the newest 120 rows; the server answers a tail from its last 40 rows (a long file).
    const from = readFrom(rows, windowFromId(rows, rows.length - 120))
    expect(from).toBe(rows.length - 120 + 1 - WRITTEN_MARGIN_ROWS)
    // One tail read, then one page per PAGE_TURNS turns of the window above what the tail held.
    expect(readUntilDone(rows, server, state, 40, from)).toBe(4)
    expect(state.asked).toEqual(['tail', 'page', 'page', 'page'])
    const drawn = replyIds(rows.slice(from))
    expect(drawn.filter((id) => !state.byId.has(id))).toEqual([])
    // Nothing far above the window was read: at most the rows of the last page that reached past its edge.
    expect(replyIds(rows.slice(0, from - PAGE_TURNS * 2)).some((id) => state.read.has(id))).toBe(false)
    // The window widens by one page: one more read.
    const wider = readFrom(rows, windowFromId(rows, rows.length - 120 - PAGE_TURNS * 2))
    expect(readUntilDone(rows, server, state, 40, wider)).toBe(1)
    expect(replyIds(rows.slice(wider)).filter((id) => !state.byId.has(id))).toEqual([])
  })

  it('a part of a cut row names its row: the read starts at the row the chat holds', () => {
    const rows = chat(0, 10)
    expect(windowFromId([...rows.slice(0, 4), { msgId: 'msg_2~a1' }, ...rows.slice(4)], 4)).toBe('msg_2')
    expect(windowFromId(rows, rows.length)).toBeNull()
    expect(readFrom(rows, null)).toBe(0)
    expect(readFrom(rows, 'msg_gone')).toBe(0)
  })

  it('the floor never creeps toward the end: a turn-end read that held every row leaves it, and a row inside it is read by a tail read', () => {
    const server = transcript(250)
    const rows = chat(0, 250)
    const state = fresh()
    readUntilDone(rows, server, state, 100)
    expect(rowsToRead(rows, state.read, '', state.floor)).toBeNull()
    const floor = state.floor
    // A turn ends: the last rows are read again, a windowed answer holding every row it was asked for.
    state.asked = []
    expect(readUntilDone(rows, server, state, 100, 0, '1')).toBe(1)
    expect(state.floor).toBe(floor)
    // A row at 450 changes: the tail read reaches it.
    const changed = rows.map((m, i) => (i === 451 ? { ...m, text: `${m.text} and the peas` } : m))
    const want = rowsToRead(changed, state.read, '1', state.floor)!
    expect(want.before).toBeUndefined()
    expect(want.tail).toBe(changed.length - 451 + WRITTEN_OVERLAP)
  })

  it('a page that held anything settles the row it was for, though it held only rows newer than it', () => {
    const rows = chat(0, 30)
    const read = new Map(chat(10, 30).flatMap((m) => (m.msgId ? [[m.msgId, `${(m.text ?? '').length}:0`]] : [])))
    const want = rowsToRead(rows, read, '', 'msg_10')!
    expect(want.target).toBe('msg_9')
    // The page held msg_10 alone (a row between the one it was for and its edge, by a duplicate id), not msg_9.
    const withDup = { ...want, ids: [...want.ids, 'msg_10'] }
    expect(settledBy(withDup, new Set(['msg_10'])).ids).toContain('msg_9')
  })

  it('a page that fell in a gap moves down to the page before it; one that held a row, reached the start or came back empty does not', () => {
    const rows = chat(0, 30)
    const read = new Map(chat(10, 30).flatMap((m) => (m.msgId ? [[m.msgId, `${(m.text ?? '').length}:0`]] : [])))
    const want = rowsToRead(rows, read, '', 'msg_10')!
    const gap = [{ msgId: 'msg_gap1', timestamp: at(9, 30) }, { msgId: 'msg_gap2', timestamp: at(9, 40) }]
    expect(pageHop(want, { messages: gap })).toEqual({ at: at(9, 30), id: 'msg_gap1' })
    expect(pageHop(want, { messages: [...gap, { msgId: 'msg_9', timestamp: at(9, 1) }] })).toBeUndefined()
    expect(pageHop(want, { messages: gap, reachedStart: true })).toBeUndefined()
    expect(pageHop(want, { messages: [] })).toBeUndefined()
  })

  it('a page that held none of the chat gives up its own rows only: the rows above it stay for the next page', () => {
    const rows = chat(0, 60)
    const read = new Map(chat(50, 60).flatMap((m) => (m.msgId ? [[m.msgId, `${(m.text ?? '').length}:0`]] : [])))
    const want = rowsToRead(rows, read, '', 'msg_50')!
    // Its own rows: the PAGE_TURNS turns above its edge, the edge's own person message the newest of them.
    expect(want.own).toEqual(Array.from({ length: PAGE_TURNS - 1 }, (_, k) => `msg_${31 + k}`))
    const got = settledBy(want, new Set())
    expect(got.ids).toEqual(want.own)
    const next = rowsToRead(rows, marksAfter(read, want, got.ids), '', 'msg_50')!
    expect(next.target).toBe('msg_30')
  })
})

