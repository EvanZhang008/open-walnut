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
import { focusElement, passPlaceIn, placeAfterScroll, placeToPut, readerRowIndex, stepFromTopOfAll, type ReaderPlace } from '../../web/src/components/sessions/reader-row'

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
    attrs: r.attrs,
    getAttribute: (k: string) => r.attrs[k] ?? null,
    getBoundingClientRect: () => rect(r.box),
    querySelectorAll: () => flat(r.inner).map(asEl),
  }
}
function boxOf(rows: FakeRow[], top = 0, bottom = 700): HTMLElement {
  return {
    getBoundingClientRect: () => rect({ top, bottom }),
    querySelectorAll: () => flat(rows).map(asEl),
    // `[data-message-id="<id>"]`, the one selector by id these ask.
    querySelector: (sel: string) => {
      const id = /data-message-id="([^"]+)"/.exec(sel)?.[1]
      const hit = flat(rows).find((r) => id !== undefined && r.attrs['data-message-id'] === id)
      return hit ? asEl(hit) : null
    },
  } as unknown as HTMLElement
}
;(globalThis as { CSS?: { escape: (s: string) => string } }).CSS ??= { escape: (s: string) => s }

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

describe('focusElement', () => {
  // Rows 0..9: the question m2, then a run of calls m3..m6 drawn as one row (index 3, no ids of
  // its members), the answer m7.
  const drawn = () => boxOf([
    row({ 'data-msg-index': '2', 'data-message-id': 'm2' }, 0, 90),
    row({ 'data-msg-index': '3' }, 90, 200),
    row({ 'data-msg-index': '7', 'data-message-id': 'm7' }, 200, 300),
  ])
  const attrsOf = (e: HTMLElement | null) => (e as unknown as { attrs?: Record<string, string> } | null)?.attrs

  it('a row with its own element, by id', () => {
    expect(attrsOf(focusElement(drawn(), { id: 'm7', at: 7 }, msgs, 8))?.['data-message-id']).toBe('m7')
  })

  it('a row drawn inside a run: the run it is drawn in (2026-12-08 review: never found, so a jump\'s focus stayed)', () => {
    expect(attrsOf(focusElement(drawn(), { id: 'm5', at: 5 }, msgs, 8))?.['data-msg-index']).toBe('3')
    expect(attrsOf(focusElement(drawn(), { at: 4 }, msgs, 8))?.['data-msg-index']).toBe('3')
  })

  it('a row not drawn: none, above the drawn rows or below them', () => {
    expect(focusElement(drawn(), { id: 'm1', at: 1 }, msgs, 8)).toBeNull()
    // Below the drawn end, the last row drawn is not where it is drawn.
    expect(focusElement(drawn(), { id: 'm9', at: 9 }, msgs, 8)).toBeNull()
  })
})

describe('placeAfterScroll', () => {
  const el = (scrollTop: number) => ({
    scrollTop, scrollHeight: 5000, clientHeight: 700,
    getBoundingClientRect: () => rect({ top: 0, bottom: 700 }),
    querySelectorAll: () => [],
  }) as unknown as HTMLElement

  it('a place by rows moves with the scrolls since its measure, and is measured again past half a screen', () => {
    const p: ReaderPlace = { row: null, top: 20, marks: [{ id: 'm4', top: 40, el: {} as Element }], dist: 3000, scrollTop: 2000, moved: 0 }
    // The scroll listener keeps the place as each scroll event leaves it (2026-12-08 review: it
    // measured each event's own step against half a screen, so it never measured again).
    for (const top of [2100, 2200, 2300]) Object.assign(p, placeAfterScroll(el(top), p, true))
    expect(p).toMatchObject({ top: 20, scrollTop: 2000, moved: 300, dist: 2700 })
    expect(p.marks[0]!.top, 'the tops stay as measured').toBe(40)
    Object.assign(p, placeAfterScroll(el(2400), p, true))
    expect(p, 'measured again').toMatchObject({ scrollTop: 2400, moved: 0, marks: [] })
  })
})

describe('stepFromTopOfAll', () => {
  // A box 690 high. A place measured with nothing to scroll has dist == scrollHeight == 690.
  const place = (scrollTop: number, dist: number, moved = 0): ReaderPlace => ({ row: null, top: 0, marks: [], dist, scrollTop, moved })
  it('a reader who left the end, on a box with nothing to scroll, is at its top (2026-12-08: a wheel up while the session opened)', () => {
    expect(stepFromTopOfAll(place(0, 690), 690, false)).toBe(true)
    expect(stepFromTopOfAll(place(0, 400), 690, false), 'rows shorter than the box').toBe(true)
  })
  it('a reader who follows keeps the end', () => {
    expect(stepFromTopOfAll(place(0, 690), 690, true)).toBe(false)
  })
  it('a box that scrolls keeps its place: the top of a long transcript, or its end', () => {
    expect(stepFromTopOfAll(place(0, 1675), 690, false), 'at the top of a box that scrolls').toBe(false)
    expect(stepFromTopOfAll(place(985, 690), 690, false), 'at the end of a box that scrolls').toBe(false)
  })
})

/**
 * The window's place restore (SessionChatHistory's layout effect) runs on every growth step and
 * window change of a chat; on the user's data it read the box's scroll on each one, a page layout
 * for nothing when there was no place to put back (2026-12-10, 131 ms of one Home to Org).
 */
describe('the place restore reads the box only for a place to put back', () => {
  /** A box whose scroll sizes count their reads. */
  function box(scrollTop: number, scrollHeight: number, clientHeight: number) {
    let reads = 0
    const el = {
      get scrollTop() { reads += 1; return scrollTop },
      get scrollHeight() { reads += 1; return scrollHeight },
      get clientHeight() { reads += 1; return clientHeight },
    } as unknown as HTMLElement
    return { el, reads: () => reads }
  }
  const taken = { row: null, top: 0, marks: [], dist: 400, scrollTop: 100, moved: 0 } as ReaderPlace

  it('takes a scroll the reader made since the pass, either way, and none at the end', () => {
    expect(passPlaceIn(box(130, 1000, 300).el, taken).moved).toBe(30)
    expect(passPlaceIn(box(60, 1000, 300).el, taken).moved).toBe(-40)
    expect(passPlaceIn(box(698, 1000, 300).el, taken).moved).toBe(598)
    expect(passPlaceIn(box(699, 1000, 300).el, taken)).toBe(taken) // within a pixel of the end: pinned
    expect(passPlaceIn(box(700, 1000, 300).el, taken)).toBe(taken)
  })

  it('reads nothing of the box when there is no place to put back', () => {
    const b = box(130, 1000, 300)
    expect(placeToPut(b.el, null, null)).toBeNull()
    expect(placeToPut(null, null, taken)).toBeNull()
    expect(b.reads()).toBe(0)
  })

  it('puts back the held place before the pass\'s, reading nothing for it', () => {
    const b = box(130, 1000, 300)
    const held = { ...taken, dist: 900 }
    expect(placeToPut(b.el, held, taken)).toEqual({ place: held, fromPass: false })
    expect(b.reads()).toBe(0)
    const put = placeToPut(b.el, null, taken)
    expect(put?.fromPass).toBe(true)
    expect(put?.place.moved).toBe(30)
    expect(b.reads()).toBeGreaterThan(0)
  })
})
