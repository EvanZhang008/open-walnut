/**
 * The rules of a Threads list's bar row (web/src/components/org/thread-list-bar-model.ts), each as a table:
 *  - barRow: the row is the list's bar with something in it (the sweep's count, a key) and is not
 *    drawn otherwise: no room is kept for a key that may come (Clear all is not a key of the row);
 *  - barKeptAtTop: kept at the top of the list's view only within its share of it;
 *  - listRowOf: the row as drawn, kept at the top or not.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { BAR_KEPT_SHARE_NARROW, barRow, barKeptAtTop, listRowOf } = await import('../../web/src/components/org/thread-list-bar-model')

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
