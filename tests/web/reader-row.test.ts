/**
 * Which row the chat's render window keeps on screen (web/src/components/sessions/reader-row.ts
 * `readerRowIndex`, the `bound.focus` of render-window.ts). 2026-12-08 review: a reader below
 * every history row (the live turn under them) read as no row, and the window then cut the rows
 * from the top of what was drawn, the tail the reader was reading among them; the live turn's fold
 * with no history row in it said it was row 0; a jump to a row with no id lost its row.
 *
 * The node tier has no DOM, so a small model stands in: a box and its rows, each with its
 * attributes and its box on screen.
 */
import { describe, expect, it } from 'vitest'
import { readerRowIndex } from '../../web/src/components/sessions/reader-row'

type Box = { top: number; bottom: number }
interface FakeRow { attrs: Record<string, string>; box: Box; inner: FakeRow[] }

const row = (attrs: Record<string, string>, top: number, bottom: number, inner: FakeRow[] = []): FakeRow => ({ attrs, box: { top, bottom }, inner })
const rect = (b: Box) => ({ ...b, left: 0, right: 600, width: 600, height: b.bottom - b.top })

/** The rows of a box in document order, each row followed by the rows inside it. */
function flat(rows: FakeRow[]): FakeRow[] {
  return rows.flatMap((r) => [r, ...flat(r.inner)])
}
function asEl(r: FakeRow): unknown {
  return {
    getAttribute: (k: string) => r.attrs[k] ?? null,
    getBoundingClientRect: () => rect(r.box),
    querySelectorAll: () => flat(r.inner).map(asEl),
  }
}
function boxOf(rows: FakeRow[], top = 0, bottom = 700): HTMLElement {
  return {
    getBoundingClientRect: () => rect({ top, bottom }),
    querySelectorAll: () => flat(rows).map(asEl),
  } as unknown as HTMLElement
}

const msgs = Array.from({ length: 10 }, (_, i) => ({ msgId: `m${i}` }))

describe('readerRowIndex', () => {
  it('the row at the top of the box, by its id', () => {
    const box = boxOf([row({ 'data-msg-index': '4', 'data-message-id': 'm4' }, -300, -10), row({ 'data-msg-index': '5', 'data-message-id': 'm5' }, -10, 400)])
    expect(readerRowIndex(box, msgs, null, msgs)).toBe(5)
  })

  it('a reader below every history row reads the last row drawn, never none', () => {
    // The live turn fills the box; the last history row ended above it.
    const box = boxOf([row({ 'data-msg-index': '6', 'data-message-id': 'm6' }, -900, -500), row({ 'data-msg-index': '7', 'data-message-id': 'm7' }, -500, -40)])
    expect(readerRowIndex(box, msgs, null, msgs)).toBe(7)
  })

  it('the live turn\'s fold with no history row in it comes after every row', () => {
    const box = boxOf([row({ 'data-msg-index': '9', 'data-message-id': 'm9' }, -400, -20), row({ 'data-turn-fold-index': '-1' }, -20, 600)])
    expect(readerRowIndex(box, msgs, null, msgs)).toBe(9)
  })

  it('a row drawn from an older array is read back by its id', () => {
    const older = msgs.slice(4)
    // Drawn when the array started at m4: index 1 there is m5.
    const box = boxOf([row({ 'data-msg-index': '1' }, -10, 300)])
    expect(readerRowIndex(box, msgs, null, older)).toBe(5)
  })

  it('a jump\'s row comes first, by id, else by index when the row has none', () => {
    const box = boxOf([row({ 'data-msg-index': '2', 'data-message-id': 'm2' }, -10, 300)])
    expect(readerRowIndex(box, msgs, { id: 'm8', at: 8 }, msgs)).toBe(8)
    const noIds = [...msgs.slice(0, 6), {}, ...msgs.slice(7)]
    expect(readerRowIndex(box, noIds, { at: 6 }, noIds)).toBe(6)
  })

  it('nothing drawn, or no box: unknown, so the window cuts nothing', () => {
    expect(readerRowIndex(boxOf([]), msgs, null, msgs)).toBeNull()
    expect(readerRowIndex(null, msgs, null, msgs)).toBeNull()
  })
})
