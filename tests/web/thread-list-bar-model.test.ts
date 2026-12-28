/**
 * The rules of a Threads list's bar row (web/src/components/org/thread-list-bar-model.ts), each as a table:
 *  - barRow: the row is the list's bar with something in it (the sweep's count, a key) and is not
 *    drawn otherwise: no room is kept for a key that may come (Clear all is not a key of the row);
 *  - barKeptAtTop: kept at the top of the list's view only within its share of it;
 *  - barStays: which of its lines stay there when the whole row is past that share, the keys of the views last;
 *  - listRowOf: the row as drawn, kept at the top or not.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { BAR_KEPT_SHARE_NARROW, barEnd, barPinnedPx, barRow, barKeptAtTop, barStays, listRowOf } = await import('../../web/src/components/org/thread-list-bar-model')

describe('barRow: how the row is drawn', () => {
  it.each([
    // sweep, keys, drawn as
    [false, 0, 'none'],
    [true, 0, 'bar'],
    [false, 1, 'bar'],
    [true, 2, 'bar'],
  ] as const)('sweep %s, %i keys: %s', (sweep, keys, drawn) => {
    expect(barRow(sweep, keys)).toBe(drawn)
  })
})

describe('barKeptAtTop: the row is kept at the top of the list\'s view only while it takes no more than its share', () => {
  it.each([
    ['a desktop list: the row 36 px of a 700 px view', 36, 700, true],
    ['the row with the sweep\'s lines, 130 px of a 700 px view', 130, 700, true],
    ['a short pane: 130 px of the 385 px pane above the chat at 390 px', 130, 385, false],
    ['the row as tall as its share exactly', 100, 400, true],
    ['a view not laid out yet: kept, as before', 48, 0, true],
  ] as const)('%s', (_name, row, view, kept) => {
    expect(barKeptAtTop(row, view)).toBe(kept)
  })

  it.each([
    ['List / Tree alone, 44 px of a phone\'s 690 px list', 44, 690, true],
    ['the count beside the keys, 52 px of it', 52, 690, true],
    ['the older cards\' line too, 130 px of it', 130, 690, false],
  ] as const)('a narrow list whose cards keep their name and keys in view: %s', (_name, row, view, kept) => {
    expect(barKeptAtTop(row, view, undefined, BAR_KEPT_SHARE_NARROW)).toBe(kept)
    // Grown from the row it is before the threads load.
    expect(barKeptAtTop(row, view, true, BAR_KEPT_SHARE_NARROW)).toBe(kept)
  })

  it.each([
    ['kept, the row grows a little past its share (a line came under the count): still kept', 125, 460, true, true],
    ['kept, the row grows past the band: let go', 140, 460, true, false],
    ['scrolling away, the row shrinks a little under its share: still scrolls away', 110, 460, false, false],
    ['scrolling away, the row shrinks past the band: kept', 90, 460, false, true],
  ] as const)('only the row changed size: %s', (_name, row, view, was, kept) => {
    expect(barKeptAtTop(row, view, was)).toBe(kept)
  })
})

describe('barStays: the lines there is no room for scroll away, and the keys of the views stay', () => {
  const NARROW = BAR_KEPT_SHARE_NARROW
  it.each([
    // the row, its older cards' line, its By thread / By conversation line, the view, what scrolls away
    ['a phone, the count and the keys alone: all of it stays', 52, 0, 0, 676, 0, 0],
    ['a phone, the older cards\' line in the List: it goes, the count and the keys stay', 114, 62, 0, 676, 1, 62],
    ['a tall phone: that line goes there too', 114, 62, 0, 860, 1, 62],
    ['a phone, Time with both switches: all of it stays', 98, 0, 46, 676, 0, 0],
    ['a phone, Time with the older cards\' line: that line goes, both switches stay', 160, 62, 46, 676, 1, 62],
    ['a shorter phone: the ways of Time go too, the keys of the views stay', 160, 62, 46, 532, 2, 108],
    ['a shorter phone with no older cards: only the ways of Time go', 98, 0, 46, 532, 2, 46],
    ['a very short pane, the keys a quarter of it: they stay', 114, 62, 0, 207, 1, 62],
    ['a view with no room for the keys either: the whole row goes', 160, 62, 46, 130, 3, 0],
  ] as const)('%s', (_name, row, older, way, view, level, tucks) => {
    expect(barStays(row, older, way, view, undefined, true, NARROW)).toEqual({ level, tucks })
  })

  it('a wider list keeps its larger share: the whole row at 1440, the older line gone in a short pane', () => {
    expect(barStays(72, 34, 0, 673, undefined, false)).toEqual({ level: 0, tucks: 0 })
    expect(barStays(140, 78, 0, 385, undefined, false)).toEqual({ level: 1, tucks: 78 })
  })

  it.each([
    ['all of it stood: the older cards\' line comes, and scrolls away with the cards', 0, 115, 62, { level: 1, tucks: 62 }],
    ['all of it stood: past the band that line goes, the keys stand still', 0, 130, 78, { level: 1, tucks: 78 }],
    ['the line had gone: it is back only well under the share', 1, 114, 62, { level: 1, tucks: 62 }],
    ['the line had gone, and the row is short again: whole', 1, 44, 0, { level: 0, tucks: 0 }],
  ] as const)('only the row changed size: %s', (_name, was, row, older, stay) => {
    expect(barStays(row, older, 0, 690, was, true, NARROW)).toEqual(stay)
  })

  it.each([[52, 0, 0], [114, 62, 0], [160, 62, 46], [98, 0, 46], [220, 122, 46]] as const)('on every phone size the 52 px of the view keys stay (a row of %i px)', (row, older, way) => {
    for (let view = 160; view <= 900; view += 10) {
      const { level, tucks } = barStays(row, older, way, view, undefined, true, NARROW)
      expect(level, `a view ${view} px tall`).toBeLessThan(3)
      expect(row - tucks, `a view ${view} px tall`).toBeGreaterThanOrEqual(52)
    }
  })
})

describe('barPinnedPx: how much of the view the kept row covers', () => {
  it.each([['', 160], ['data-tucks="62"', 98], ['data-tucks="62" data-bar-line="28"', 126]] as const)('%s', (attr, px) => {
    const { document } = parseHTML(`<div id="row" ${attr}></div>`)
    const row = document.getElementById('row') as unknown as HTMLElement
    Object.defineProperty(row, 'offsetHeight', { value: 160 })
    expect(barPinnedPx(row)).toBe(px)
  })
})

describe('barEnd: where what the kept row covers of the list ends', () => {
  it.each([['no line under it', '', 160], ['its room alone, the line not shown', 'data-bar-line="28"', 160], ['the line shown', 'data-bar-line="28" data-bar-line-on', 188], ['shown in a wide row, inside it', 'data-bar-line-on', 160]] as const)('%s', (_, attr, px) => {
    const row = parseHTML(`<div id="row" ${attr}></div>`).document.getElementById('row') as unknown as HTMLElement
    row.getBoundingClientRect = () => ({ bottom: 160 }) as DOMRect
    expect(barEnd(row)).toBe(px)
  })
})

describe('listRowOf: the bar row to find a key of the row in, kept at the top or not', () => {
  const list = (rows: string) => { const dom = parseHTML(`<!doctype html><html><body><div id="list">${rows}<ul></ul></div></body></html>`); return dom.document.getElementById('list') as unknown as HTMLElement }
  it.each([
    ['kept at the top (marked as the list\'s bar)', '<div class="thread-list-bar" data-testid="thread-list-bar" data-thread-list-bar id="row"></div>', 'row'],
    ['scrolling away with the cards in a short pane (not marked)', '<div class="thread-list-bar" data-testid="thread-list-bar" data-scrolls-away id="row"></div>', 'row'],
    ['a row of the same class that is not the bar', '<div class="thread-list-bar" data-testid="another-row" id="other"></div>', null],
  ] as const)('%s', (_name, rows, id) => {
    expect(listRowOf(list(rows))?.id ?? null).toBe(id)
  })
})
