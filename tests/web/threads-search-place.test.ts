/**
 * Where a Threads list stands for its view search (web/src/components/org/threads-search-place.ts),
 * on invented boxes: which place an ending owes (his own scrolling with the list on screen is never
 * thrown away), the card noted is the first whose top is in view, the restore's write is marked as
 * the page's own, and every mounted view of a node notes its own place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteSearchPlaces, placeOf, placeOwed, restorePlace, watchSearchPlace, type PlaceNoter } from '@/components/org/threads-search-place'
import { THREADS_SEARCH_CLOSED } from '@/components/org/threads-view-search'
import { isProgrammaticScroll } from '@/utils/programmatic-scroll'
import { SCROLL_JUMP_EVENT } from '@/hooks/scroll-anchor'

/** A scroller at y 100, 500 px tall, its cards `at` px down its content, each 120 px tall. */
function list(at: Array<[string, number]>, scrollTop: number) {
  const box = {
    scrollTop,
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 100, bottom: 600, height: 500 }),
    querySelectorAll: () => cards,
    /** What the box was told (the list's keeper listens here), with its scroll then. */
    told: [] as Array<{ type: string; scrollTop: number }>,
    dispatchEvent(e: Event) { box.told.push({ type: e.type, scrollTop: box.scrollTop }); return true },
  }
  const cards = at.map(([id, down]) => ({
    getBoundingClientRect: () => { const top = 100 + down - box.scrollTop; return { top, bottom: top + 120, height: 120 } },
    getClientRects: () => [{}],
    getAttribute: (name: string) => (name === 'data-thread-id' ? id : name === 'data-group' ? 'open' : null),
    contains: () => false,
  }))
  return box as unknown as HTMLElement & { scrollTop: number; told: Array<{ type: string; scrollTop: number }> }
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
    expect(placeOf(list(ROWS, 200))).toEqual({ key: 'th-dill|open', y: 160, scrolled: 200 })
    // Scrolled 130: sage's top sits on the edge, so sage.
    expect(placeOf(list(ROWS, 130))).toEqual({ key: 'th-sage|open', y: 100, scrolled: 130 })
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

  it('tells the list\'s keeper before it puts the list back, also when nothing needs writing', () => {
    const box = list(ROWS, 200)
    const place = placeOf(box)
    box.scrollTop = 900
    restorePlace(box, place)
    // Told while the box still stood at 900: before the write, so the keeper never undoes it.
    expect(box.told).toEqual([{ type: SCROLL_JUMP_EVENT, scrollTop: 900 }])
    expect(box.scrollTop).toBe(200)
    // Already where it is owed (the field's row went and the view's padding came back): no write, but
    // the keeper is told all the same, so the place it read inside the open field is let go.
    restorePlace(box, place)
    expect(box.told).toHaveLength(2)
    expect(box.scrollTop).toBe(200)
  })

  it('has every mounted view of the node note its own place, and only that node\'s', () => {
    const pane = vi.fn()
    const rail = vi.fn()
    const other = vi.fn()
    const stops = [watchSearchPlace('node-garden', { current: pane } as PlaceNoter), watchSearchPlace('node-garden', { current: rail } as PlaceNoter), watchSearchPlace('node-orchard', { current: other } as PlaceNoter)]
    const opened = { open: true, q: '', all: false }
    noteSearchPlaces('node-garden', THREADS_SEARCH_CLOSED, opened)
    expect(pane).toHaveBeenCalledWith(THREADS_SEARCH_CLOSED, opened)
    expect(rail).toHaveBeenCalledWith(THREADS_SEARCH_CLOSED, opened)
    expect(other).not.toHaveBeenCalled()
    stops[1]!()
    noteSearchPlaces('node-garden', opened, THREADS_SEARCH_CLOSED)
    expect(pane).toHaveBeenCalledTimes(2)
    expect(rail).toHaveBeenCalledTimes(1)
    for (const stop of stops) stop()
  })

})
