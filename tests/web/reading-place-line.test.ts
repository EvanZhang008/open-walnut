/**
 * A kept reading place goes back to the LINE the reader looked at (web/src/components/sessions/reading-place.ts
 * `lines`), not to the top of the row it stands in. A chat's rows are drawn before its record brings the question
 * map, which narrows the text: every row wraps again, and with the first row on screen held by its top, the line read
 * in the middle came back one line of text off.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPlace, clearPlacesForTest, getPlace, keepAsLeft, pageShown, placeDrift, readPlace, setPlace, type ReadingPlace } from '../../web/src/components/sessions/reading-place'
import { chat, drawAgain, installPage, page, rect, six, type Chat } from './reader-anchor-model'

beforeAll(installPage)
beforeEach(() => { page.reset(); clearPlacesForTest() })

/** Six rows of six 100 px lines; the box 800 px tall. */
const rows = (scrollTop = 0) => chat([0, 1, 2, 3, 4, 5].map(six), scrollTop)
/** The chat read at 1500: row 2 runs over the top edge, and the line at the middle is row 3's second. */
const MIDDLE = { row: 3, line: 1 }
const topOf = (c: Chat, at = MIDDLE) => c.lines[at.row]![at.line]!.getBoundingClientRect().top
/** What a reload keeps: the place as its storage gives it back. */
function kept(): ReadingPlace {
  setPlace('s', '', readPlace(rows(1500).box, 'before', true)!)
  const place = JSON.parse(JSON.stringify(getPlace('s', ''))) as ReadingPlace
  page.reset()
  return place
}

describe('a kept place goes back to the line he looked at', () => {
  it('the row at the top edge wraps taller before the chat is drawn: the line in the middle stands where it was', () => {
    const was = 400
    const place = kept()
    const c = rows()
    c.above[2] = 22
    expect(applyPlace(c.box, place, 'after')).toBe('restored')
    expect(topOf(c)).toBe(was)
  })

  it('and while it is held: the rows wrap again under the hold', () => {
    const place = kept()
    const c = rows()
    applyPlace(c.box, place, 'after')
    c.above[2] = 22
    expect(placeDrift(c.box, place, 'after')).toBe(22)
    c.above[3] = 20
    expect(placeDrift(c.box, place, 'after')).toBe(42)
  })

  it('drawn again as another element, the line is found by its row, tag and words', () => {
    const place = kept()
    const c = rows()
    applyPlace(c.box, place, 'after')
    drawAgain(c, 3)
    c.above[2] = 22
    expect(placeDrift(c.box, place, 'after')).toBe(22)
  })

  it('a line drawn no more gives way to the next one kept, and with none of them left the row at the top edge is it', () => {
    const place = kept()
    const c = rows()
    c.above[2] = 22
    drawAgain(c, 3, ['other words', 'and more', ...six(3).slice(2)])
    applyPlace(c.box, place, 'after')
    expect(topOf(c, { row: 3, line: 2 })).toBe(500)
    drawAgain(c, 3, ['none', 'of', 'them'])
    drawAgain(c, 4, ['nor', 'here'])
    applyPlace(c.box, place, 'after')
    expect(c.rows[2]!.getBoundingClientRect().top).toBe(-300)
  })

  it('in a box of another width the row keeps its share, as before', () => {
    const place = kept()
    const c = rows()
    c.state.width = 900
    c.above[2] = 200
    applyPlace(c.box, place, 'after')
    expect(c.rows[2]!.getBoundingClientRect().top).toBe(-400)
  })

  it('a card over the chat as it was left, not yet drawn after the load: the line stands where it stood on the screen', () => {
    const at = (c: Chat, top: number, left = 0) => { c.box.getBoundingClientRect = () => ({ ...rect(top, c.state.view), left }) as DOMRect }
    const stored = new Map<string, string>()
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v) }, removeItem: () => {} })
    const c = rows(1500)
    at(c, 126)
    pageShown('s', '')
    keepAsLeft('s', '', readPlace(c.box, 'before', true)!)
    /** Where the line stands under the box's top (this model's rows are measured from a box at the top of the page). */
    const inBox = topOf(c) - 126
    /** The page is loaded anew: nothing in memory, the window's own storage as it was. */
    const loaded = (left: number) => {
      clearPlacesForTest()
      page.reset()
      const now = rows()
      at(now, 0, left)
      applyPlace(now.box, getPlace('s', '')!, 'after')
      return topOf(now)
    }
    expect(loaded(0), 'on the screen: 126 px further down in the box').toBe(inBox + 126)
    expect(loaded(600), 'another column: its height in the box').toBe(inBox)
    vi.unstubAllGlobals()
  })

  it('a row of many calls is kept by a few of its keys, and found by them', () => {
    const calls = Array.from({ length: 300 }, (_, i) => `t:call-${i}`).join(' ')
    const wears = (c: Chat) => { c.rows[3]!.setAttribute('data-row-keys', calls); return c }
    setPlace('s', '', readPlace(wears(rows(1500)).box, 'before', true)!)
    const place = JSON.parse(JSON.stringify(getPlace('s', ''))) as ReadingPlace
    expect(JSON.stringify(place).length).toBeLessThan(1_200)
    page.reset()
    const c = wears(rows())
    c.above[2] = 22
    applyPlace(c.box, place, 'after')
    expect(topOf(c)).toBe(400)
  })

  it('a line not drawn yet is looked for by its length first: the words of a longer one are not read through', () => {
    const place = kept()
    const c = rows()
    drawAgain(c, 3, ['x'.repeat(5_000), 'not one of them'])
    const read = vi.spyOn(String.prototype, 'charCodeAt')
    placeDrift(c.box, place, 'after')
    const letters = read.mock.calls.length
    read.mockRestore()
    expect(letters).toBeLessThan(1_000)
  })

  it('no text of the chat is written with the place', () => {
    const said = JSON.stringify(kept())
    for (const words of [0, 1, 2, 3, 4, 5].flatMap(six)) expect(said).not.toContain(words)
  })
})
