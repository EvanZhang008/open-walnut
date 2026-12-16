/**
 * Where a Threads list stands for its view search (web/src/components/org/threads-search-place.ts),
 * on invented boxes: which place an ending owes (his own scrolling with the list on screen is never
 * thrown away), the card noted is the first whose top is in view, the restore's write is marked as
 * the page's own, and every mounted view of a node notes its own place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { movedInside, noteSearchPlaces, placeOf, placeOwed, restorePlace, watchSearchPlace, type PlaceNoter } from '@/components/org/threads-search-place'
import { THREADS_SEARCH_CLOSED } from '@/components/org/threads-view-search'
import { isProgrammaticScroll } from '@/utils/programmatic-scroll'
import { SCROLL_RELAID_EVENT } from '@/hooks/scroll-anchor'

/** A scroller at y 100, 500 px tall, its cards `at` px down its content (plus `lift`: the box's own padding moving them), each 120 px tall. */
function list(at: Array<[string, number]>, scrollTop: number) {
  const box = {
    scrollTop,
    lift: 0,
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 100, bottom: 600, height: 500 }),
    querySelectorAll: () => cards,
    /** What the box was told (the list's keeper listens here), with its scroll then. */
    told: [] as Array<{ type: string; scrollTop: number }>,
    dispatchEvent(e: Event) { box.told.push({ type: e.type, scrollTop: box.scrollTop }); return true },
  }
  const cards = at.map(([id, down]) => ({
    getBoundingClientRect: () => { const top = 100 + down + box.lift - box.scrollTop; return { top, bottom: top + 120, height: 120 } },
    getClientRects: () => [{}],
    getAttribute: (name: string) => (name === 'data-thread-id' ? id : name === 'data-group' ? 'open' : null),
    contains: () => false,
  }))
  return box as unknown as HTMLElement & { scrollTop: number; lift: number; told: Array<{ type: string; scrollTop: number }> }
}

const ROWS: Array<[string, number]> = [['th-thyme', 0], ['th-sage', 130], ['th-dill', 260], ['th-basil', 390], ['th-borage', 520], ['th-sorrel', 650]]

beforeEach(() => {
  vi.stubGlobal('getComputedStyle', () => ({ scrollPaddingTop: '0px' }))
})
afterEach(() => vi.unstubAllGlobals())

describe('threads search place', () => {
  it('owes the place read as the words came only while the hits stood over the list', () => {
    const closed = { open: false, words: false }
    const open = { open: true, words: false }
    const words = { open: true, words: true }
    // Opened with no words, scrolled, closed: what is on screen now, never where it opened.
    expect(placeOwed(open, closed, true)).toBe('now')
    // Words cleared over the hits: where the list stood as they came.
    expect(placeOwed(words, open, true)).toBe('words')
    expect(placeOwed(words, closed, true)).toBe('words')
    // Words cleared with a hit's card on show (the list itself on screen): what is on screen now.
    expect(placeOwed(words, open, false)).toBe('now')
    // Nothing ended: no place owed.
    expect(placeOwed(closed, open, true)).toBeNull()
    expect(placeOwed(open, words, true)).toBeNull()
    expect(placeOwed(words, words, true)).toBeNull()
  })

  it('notes the first card whose top is in view, never one cut off at the top', () => {
    // Scrolled 200: thyme is gone, sage is cut (its top at 30), dill's top is in view at 160.
    expect(placeOf(list(ROWS, 200))).toEqual({ key: 'th-dill|open', y: 160, scrolled: 200, inside: 260 })
    // Scrolled 130: sage's top sits on the edge, so sage.
    expect(placeOf(list(ROWS, 130))).toEqual({ key: 'th-sage|open', y: 100, scrolled: 130, inside: 130 })
  })

  it('puts its card back at its y, moved by the shift asked, and marks the write as the page\'s own', () => {
    const box = list(ROWS, 200)
    const place = placeOf(box)
    box.scrollTop = 900
    restorePlace(box, place)
    expect(box.scrollTop).toBe(200)
    expect(isProgrammaticScroll()).toBe(true)
    // The field's row gone: the card stands 40 px higher (what opening moved it down).
    restorePlace(box, place, -40)
    expect(box.scrollTop).toBe(240)
  })

  it('measures how far the cards moved inside the box, his scrolls taken out', () => {
    const box = list(ROWS, 200)
    const place = placeOf(box)
    box.scrollTop = 500
    expect(movedInside(box, place), 'a scroll moves nothing inside the box').toBe(0)
    box.lift = 81
    expect(movedInside(box, place), 'the view\'s padding come back').toBe(81)
  })

  it('tells the list\'s keeper nothing when nothing moved inside the box (the field\'s row outside it)', () => {
    const box = list(ROWS, 200)
    const place = placeOf(box)
    box.scrollTop = 900
    restorePlace(box, place, 0, placeOf(box))
    expect(box.scrollTop).toBe(200)
    expect(box.told, 'its hold stands').toEqual([])
  })

  it('tells the list\'s keeper to read its place again after the write, when the cards moved inside the box', () => {
    // The search ends with the field open (no padding), then the field's row goes and the view's padding
    // comes back: every card 81 px further down inside the box.
    const box = list(ROWS, 200)
    const before = placeOf(box)
    box.lift = 81
    restorePlace(box, before, -40, before)
    // dill back at 160 - 40 on screen: the write first, then the one notice, read at the scroll written.
    expect(box.scrollTop).toBe(321)
    expect(box.told).toEqual([{ type: SCROLL_RELAID_EVENT, scrollTop: 321 }])
    // Already where it is owed: no write, the notice all the same (the box moved under the keeper).
    box.lift = 0
    box.scrollTop = 200
    const open = placeOf(box)
    box.lift = 81
    box.scrollTop = 281
    restorePlace(box, open, 0, open)
    expect(box.scrollTop).toBe(281)
    expect(box.told.map((t) => t.type)).toEqual([SCROLL_RELAID_EVENT, SCROLL_RELAID_EVENT])
  })

  it('has every mounted view of the node note its own place, and only that node\'s', () => {
    const pane = vi.fn()
    const rail = vi.fn()
    const other = vi.fn()
    const stops = [watchSearchPlace('node-garden', { current: pane } as PlaceNoter), watchSearchPlace('node-garden', { current: rail } as PlaceNoter), watchSearchPlace('node-orchard', { current: other } as PlaceNoter)]
    const opened = { open: true, q: '', all: false }
    noteSearchPlaces('node-garden', THREADS_SEARCH_CLOSED, opened)
    expect(pane).toHaveBeenCalledWith(THREADS_SEARCH_CLOSED, opened, false)
    expect(rail).toHaveBeenCalledWith(THREADS_SEARCH_CLOSED, opened, false)
    expect(other).not.toHaveBeenCalled()
    stops[1]!()
    noteSearchPlaces('node-garden', opened, THREADS_SEARCH_CLOSED)
    expect(pane).toHaveBeenCalledTimes(2)
    expect(rail).toHaveBeenCalledTimes(1)
    for (const stop of stops) stop()
  })

  it('tells every view when the search gives way to a jump, which owes the list no place', () => {
    const pane = vi.fn()
    const stop = watchSearchPlace('node-garden', { current: pane } as PlaceNoter)
    const words = { open: true, q: 'mulch', all: false }
    noteSearchPlaces('node-garden', words, THREADS_SEARCH_CLOSED, true)
    expect(pane).toHaveBeenLastCalledWith(words, THREADS_SEARCH_CLOSED, true)
    stop()
  })

})
