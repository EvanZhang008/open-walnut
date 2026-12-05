/**
 * Which rows a chat's raw read is for (experiment chat_hidden_parts, written-replies-model.ts).
 * Review 2026-12-05: the read was decided by the row count, so older rows loaded above were never
 * read, a chat that got shorter read nothing until it outgrew its old length, and a row whose
 * hidden lines changed kept its old written text.
 */
import { describe, expect, it } from 'vitest'
import { WRITTEN_OVERLAP, WRITTEN_ROWS_MAX, rowsToRead, type WrittenRow } from '../../web/src/components/sessions/written-replies-model'

const ask = (n: number): WrittenRow => ({ role: 'user', text: `ask ${n}` })
const reply = (n: number, hidden?: string): WrittenRow => ({ role: 'assistant', msgId: `msg_${n}`, text: `reply ${n}`, ...(hidden ? { hidden } : {}) })
const chat = (from: number, to: number): WrittenRow[] => Array.from({ length: to - from }, (_, k) => [ask(from + k), reply(from + k)]).flat()
/** The chat as a read of it settles it. */
const readAll = (rows: WrittenRow[]) => rowsToRead(rows, new Map())!.marks

describe('rowsToRead', () => {
  it('a chat never read: the whole of it', () => {
    const rows = chat(0, 5)
    expect(rowsToRead(rows, new Map())).toEqual({ tail: rows.length, marks: expect.any(Map), key: expect.any(String) })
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

  it('older rows loaded above a chat longer than the read reaches: nothing to ask, they are settled', () => {
    const newest = chat(20, 400)
    const rows = [...chat(0, 20), ...newest]
    const need = rowsToRead(rows, readAll(newest))!
    expect(need.tail).toBe(0)
    expect(rowsToRead(rows, need.marks)).toBeNull()
    // A new reply at the end is still read, with the unreachable ones above it left alone.
    const grown = [...rows, ...chat(400, 401)]
    expect(rowsToRead(grown, readAll(newest))!.tail).toBe(1 + WRITTEN_OVERLAP)
  })

  it('never more than the cap, and its answer settles every reply, the ones above its reach too', () => {
    const rows = chat(0, 500)
    const need = rowsToRead(rows, new Map())!
    expect(need.tail).toBe(WRITTEN_ROWS_MAX)
    expect(need.marks.size).toBe(500)
    expect(rowsToRead(rows, need.marks)).toBeNull()
  })
})
