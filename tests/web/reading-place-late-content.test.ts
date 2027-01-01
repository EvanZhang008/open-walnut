/**
 * A kept place that lands keeps its row where it was while late content still lands above it
 * (web/src/components/sessions/useReadingPlace.ts startHold).
 *
 * 2026-12-13, a reload in the middle of a long chat on a busy host: the hold ended 1.5 s after the
 * place landed; the lines a slow read draws into the rows came 2.3 to 3.2 s after the reload, and a
 * thread's card opened over the box's top a second after them. Nothing put the kept row back, and
 * the reader came back 100 to 332 px off (5 reloads of 13).
 *
 * The hold goes on for a while after each thing that lands late (the box stands still, the row
 * moved), up to a limit. A box that was scrolled gets no more time, and the reader's input ends the
 * hold at once, as before.
 */
import fs from 'node:fs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { clearPlacesForTest, getPlace, keepAsLeft, pageShown, setPlace } from '../../web/src/components/sessions/reading-place'
import { useReadingPlace, type ReadingPlaceApi } from '../../web/src/components/sessions/useReadingPlace'
import { LIVE_ROW_CLASS, watchRows } from '../../web/src/components/sessions/late-rows'
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer'

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 600, width: 600, x: 0, y: top, toJSON() {} }) as DOMRect

/** A chat box 800 px tall: a row that can grow late (`late`), then rows a and b, then a long row that can get shorter (`short`). `topOf`: a row's top under the box's top edge. */
function chat() {
  const state = { scrollTop: 0, late: 0, boxTop: 0, short: 0 }
  const box = document.createElement('div') as HTMLDivElement
  const rows = [['z', 1000], ['a', 400], ['b', 300], ['d', 3000]] as const
  const heightOf = (id: string, h: number) => (id === 'z' ? h + state.late : id === 'd' ? h - state.short : h)
  const full = () => rows.reduce((sum, [id, h]) => sum + heightOf(id, h), 0)
  const topOf = (id: string) => {
    let at = 0
    for (const [rid, h] of rows) { if (rid === id) break; at += heightOf(rid, h) }
    return at - state.scrollTop
  }
  for (const [id, h] of rows) {
    const row = document.createElement('div')
    row.setAttribute('data-message-id', id)
    row.getBoundingClientRect = () => rect(state.boxTop + topOf(id), heightOf(id, h))
    box.appendChild(row)
  }
  box.getBoundingClientRect = () => rect(state.boxTop, 800)
  Object.defineProperty(box, 'clientHeight', { get: () => 800 })
  Object.defineProperty(box, 'clientWidth', { get: () => 600 })
  Object.defineProperty(box, 'scrollHeight', { get: full })
  Object.defineProperty(box, 'scrollTop', { get: () => state.scrollTop, set: (v: number) => { state.scrollTop = Math.max(0, Math.min(v, full() - 800)) } })
  document.body.appendChild(box)
  return { box, state, topOf }
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Event: dom.window.Event, CSS: { escape: (s: string) => s }, getComputedStyle: () => ({ display: 'block', position: 'static', paddingTop: '0px', paddingBottom: '0px' }), IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
let clock = 0
beforeEach(() => {
  clearPlacesForTest()
  clock = 50_000
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(clock), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The page's clock and its frames move on together. */
const pass = async (ms: number) => { for (let t = 0; t < ms; t += 16) { clock += 16; await act(async () => { vi.advanceTimersByTime(16) }) } }

/** The chat landed on the kept place: row a's top 150 px above the box's top edge. */
async function landed() {
  const c = chat()
  setPlace('s', '', { rows: [{ id: 'a', top: -150, height: 400 }, { id: 'b', top: 250, height: 300 }], width: 600, atBottom: false, at: 1 })
  const containerRef = { current: c.box }
  const isAtBottom = { current: true }
  const over: number[] = []
  const wait = { loading: false }
  let api: ReadingPlaceApi | undefined
  function Timeline({ chat = 's' }: { chat?: string }) {
    api = useReadingPlace({ sessionId: chat, pageKey: '', view: 'linear', containerRef, isAtBottom, messages: [], renderNonce: '0', showRow: () => {}, drawnFrom: () => 0, loaded: true, older: false, loadOlder: () => {}, loading: () => wait.loading, onLanded: () => over.push(clock) })
    return null
  }
  const began = clock
  await act(async () => { root!.render(createElement(Timeline)) })
  expect(c.topOf('a')).toBe(-150)
  /** The box shows this chat from now on; null: it is gone. */
  const shows = (chat: string | null) => act(async () => { root!.render(chat === null ? null : createElement(Timeline, { chat })) })
  return { c, over, began, wait, isAtBottom, shows, landing: () => api!.landing(), api: () => api! }
}

describe('a kept place landing and what lands late above it', () => {
  it('with nothing landing late, the hold ends after its 1.5 s', async () => {
    const { over, began, landing } = await landed()
    await pass(1400)
    expect(landing()).toBe(true)
    await pass(200)
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
    expect(over[0]! - began).toBeLessThan(1700)
  })

  it('lines that land 2.5 s after the place, and a card a second after them, leave the kept row where it was', async () => {
    const { c, over, landing } = await landed()
    // Rows still coming in during the first second: the kept row is put back, and the hold has more time.
    await pass(1000)
    c.state.late = 60
    expect(c.topOf('a')).toBe(-90)
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    // 2.5 s after the place landed, past the 1.5 s: the lines of a slow read.
    await pass(1450)
    expect(landing()).toBe(true)
    c.state.late = 60 + 2198
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    // A second after them: 332 px over the box's top.
    await pass(1000)
    c.state.late = 60 + 2198 + 332
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    expect(over).toEqual([])
    // Nothing more lands: the hold ends 1.5 s after the last thing did.
    await pass(1600)
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
  })

  it('while rows still wait for their lines the hold does not end, however long nothing lands; then it ends as usual', async () => {
    const { c, over, wait, landing } = await landed()
    wait.loading = true
    // A cold host: nothing lands for 5 s.
    await pass(5000)
    expect(landing()).toBe(true)
    c.state.late = 1905
    wait.loading = false
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    await pass(1600)
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
  })

  it('rows that never get their lines do not hold the box for ever either', async () => {
    const { over, began, wait } = await landed()
    wait.loading = true
    await pass(10_300)
    expect(over).toHaveLength(1)
    expect(over[0]! - began).toBeGreaterThan(9_900)
    expect(over[0]! - began).toBeLessThan(10_200)
  })

  it('the box moving on the page while the hold has more time takes none of it away', async () => {
    const { c, over } = await landed()
    // 2.8 s after the place landed: the hold has until 4.3 s.
    await pass(1400)
    c.state.late = 100
    await pass(1400)
    c.state.late = 200
    await pass(32)
    // A bar above the box leaves: the box moves up the page (its own 4 s limit must not cut the time back).
    await pass(200)
    c.state.boxTop = -40
    await pass(32)
    // 4.2 s after the place landed: the next thing lands, and is put back.
    await pass(1100)
    expect(over).toEqual([])
    c.state.late = 500
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
  })

  it('a jump ends a hold that has more time: where it lands stays (the kept place lets go)', async () => {
    const { c, over, wait, landing, api } = await landed()
    wait.loading = true
    await pass(3000)
    expect(landing()).toBe(true)
    // A press outside the box (a thread's card in the strip above it, a pin): the chat's jump tells the place.
    api().adopt()
    c.box.scrollTop += 700
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
    await pass(500)
    expect(c.topOf('a')).toBe(-150 - 700)
  })

  it('a move of the reader told to the box (the find bar going to its match) ends the hold; the hold\'s own tell does not', async () => {
    const { c, over, wait, landing } = await landed()
    wait.loading = true
    // Its first frame told the box (the load's pin ends there): the hold goes on.
    await pass(3000)
    expect(landing()).toBe(true)
    c.box.dispatchEvent(new window.Event(READER_SCROLL_EVENT))
    c.box.scrollTop += 700
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
    await pass(500)
    expect(c.topOf('a')).toBe(-150 - 700)
  })

  it('every jump of the chat that scrolls its box tells the kept place first', () => {
    const src = fs.readFileSync('web/src/components/sessions/SessionChatHistory.tsx', 'utf8')
    // The reader anchor is told of the target at each place a jump scrolls: the kept place lets go right before it.
    const jumps = src.match(/readerAnchor\.at\((?!null\))/g) ?? []
    const told = src.match(/adoptPlace\(\);\n\s*readerAnchor\.at\((?!null\))/g) ?? []
    expect(jumps.length).toBeGreaterThanOrEqual(2)
    expect(told).toHaveLength(jumps.length)
  })

  /** The long row under the kept rows is `short` px shorter for now: the box stands at its end (the browser's clamp), the kept row too low. */
  const tooShort = (c: ReturnType<typeof chat>, short: number) => { c.state.short = short; c.box.scrollTop = c.box.scrollTop }

  it('a chat still too short under the kept row is held past the 1.5 s: what comes late brings the row back to its place', async () => {
    const { c, over, landing } = await landed()
    // On a busy host the threads' map can come long after the rows and rewrap them taller. With the hold over by then,
    // the line at the middle of the box, kept from there on, would be that of the chat's end.
    tooShort(c, 3000)
    await pass(12_000)
    expect(c.topOf('a')).toBe(100)
    expect(landing()).toBe(true)
    c.state.short = 0
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    // Reached: what lands late above it is put back from here on as after any landing (a row took one line less, 17 px).
    await pass(1000)
    c.state.late = -17
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    await pass(1600)
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
  })

  it('a chat that stays too short under the kept row (a taller window) is let go of after 30 s, at its end', async () => {
    const { c, over, began } = await landed()
    tooShort(c, 3000)
    await pass(29_900)
    expect(over).toHaveLength(0)
    await pass(200)
    expect(c.topOf('a')).toBe(100)
    expect(over).toHaveLength(1)
    expect(over[0]! - began).toBeLessThan(30_100)
  })

  it('the reader\'s input ends the hold of a chat too short at once', async () => {
    const { c, over } = await landed()
    tooShort(c, 3000)
    await pass(3000)
    const wheel = new window.Event('wheel')
    Object.defineProperty(wheel, 'timeStamp', { value: clock + 1 })
    c.box.dispatchEvent(wheel)
    expect(over).toHaveLength(1)
    c.state.short = 0
    await pass(32)
    expect(c.topOf('a')).toBe(100)
  })

  it('a box that was scrolled with no word of it is put back as before, and the hold gets no more time for it', async () => {
    const { c, over, began } = await landed()
    await pass(1200)
    // No input of the reader's, and nobody told the place: a write by something else.
    c.box.scrollTop += 200
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    await pass(400)
    expect(over).toHaveLength(1)
    expect(over[0]! - began).toBeLessThan(1700)
  })

  it('the reader\'s input ends the hold at once, also one that has more time', async () => {
    const { c, over, landing } = await landed()
    await pass(1000)
    c.state.late = 80
    await pass(32)
    const wheel = new window.Event('wheel')
    Object.defineProperty(wheel, 'timeStamp', { value: clock + 1 })
    c.box.dispatchEvent(wheel)
    expect(landing()).toBe(false)
    expect(over).toHaveLength(1)
    // What lands after it is not this hold's any more.
    c.state.late = 300
    await pass(100)
    expect(c.topOf('a')).toBe(-150 + 220)
  })

  it('content that keeps landing does not hold the box for ever: the hold ends 10 s after the place landed', async () => {
    const { c, over, began } = await landed()
    for (let i = 1; i <= 12 && over.length === 0; i++) {
      await pass(1000)
      c.state.late = i * 10
    }
    expect(over).toHaveLength(1)
    expect(over[0]! - began).toBeGreaterThan(9_900)
    expect(over[0]! - began).toBeLessThan(10_200)
  })
})

/** A frame's layout: every ResizeObserver of the page is told of what it watches anew or finds another height. */
function layouts() {
  const all = new Set<{ cb: () => void; els: Map<Element, number | null> }>()
  vi.stubGlobal('ResizeObserver', class {
    me: { cb: () => void; els: Map<Element, number | null> }
    constructor(cb: () => void) { this.me = { cb, els: new Map() }; all.add(this.me) }
    observe(el: Element) { this.me.els.set(el, null) }
    unobserve(el: Element) { this.me.els.delete(el) }
    disconnect() { this.me.els.clear() }
  })
  vi.stubGlobal('MutationObserver', window.MutationObserver)
  const laidOut = () => {
    for (const o of all) {
      const due = [...o.els].filter(([el, was]) => was !== el.getBoundingClientRect().height)
      for (const [el] of due) o.els.set(el, el.getBoundingClientRect().height)
      if (due.length) o.cb()
    }
  }
  return { laidOut, watched: (el: Element) => [...all].some((o) => o.els.has(el)) }
}

describe('while a kept place holds the box, its row is back before what moved it is painted', () => {
  it.each([60, 5876, 31_862, -400])('rows above it that change by %i px leave the row where it was, with no frame between', async (by) => {
    const { laidOut } = layouts()
    const { c, landing } = await landed()
    laidOut()
    await pass(200)
    expect(landing()).toBe(true)
    c.state.late = by
    laidOut()
    expect(c.topOf('a')).toBe(-150)
  })

  it('a line above it that goes, or one that comes, is told of too', async () => {
    const { laidOut, watched } = layouts()
    const { c } = await landed()
    const line = document.createElement('div')
    line.getBoundingClientRect = () => rect(0, 17)
    c.state.late = 17
    await act(async () => { c.box.insertBefore(line, c.box.firstChild) })
    laidOut()
    expect(c.topOf('a')).toBe(-150)
    c.state.late = 0
    await act(async () => { line.remove() })
    laidOut()
    expect(c.topOf('a')).toBe(-150)
    expect(watched(line)).toBe(false)
  })

  it('the room over the rows that changes (a header a line shorter) is told of by the box itself', async () => {
    const { laidOut } = layouts()
    const { c } = await landed()
    laidOut()
    c.state.late = -17
    // No row has another height: the box has more room inside.
    c.box.children[0]!.getBoundingClientRect = () => rect(0, 1000)
    c.box.getBoundingClientRect = () => rect(c.state.boxTop, 817)
    laidOut()
    expect(c.topOf('a')).toBe(-150)
  })

  it('once the hold is over nothing of it is left: no row is watched, and nothing is measured', async () => {
    const { laidOut, watched } = layouts()
    const { c, landing } = await landed()
    expect(watched(c.box.children[0]!)).toBe(true)
    await pass(1700)
    expect(landing()).toBe(false)
    for (const row of c.box.children) expect(watched(row)).toBe(false)
    let reads = 0
    for (const el of [c.box, ...c.box.children] as HTMLElement[]) { const at = el.getBoundingClientRect.bind(el); el.getBoundingClientRect = () => { reads++; return at() } }
    c.state.late = 90
    laidOut()
    await pass(500)
    expect(reads).toBe(0)
    // And the row is no longer this hold's to put back.
    expect(c.topOf('a')).toBe(-150 + 90)
  })
})

describe('time in which the page drew no frame is none of the hold\'s', () => {
  it('a tab loaded while hidden and seen minutes later still holds the row through what it draws only then', async () => {
    const { c, over, landing } = await landed()
    clock += 8 * 60_000
    await pass(600)
    expect(landing()).toBe(true)
    // A lazy picture loads once the tab is seen, between the reader's row's top and the middle of the box.
    c.state.late = 260
    await pass(32)
    expect(c.topOf('a')).toBe(-150)
    await pass(1700)
    expect(over).toHaveLength(1)
  })
})

describe('the place kept as the page leaves is what is on screen then', () => {
  /** A key of the reader's scrolled the box: the place is written once the scroll rests. */
  const scrolls = async (c: ReturnType<typeof chat>, to: number) => {
    document.dispatchEvent(new window.Event('keydown'))
    c.box.scrollTop = to
    c.box.dispatchEvent(new window.Event('scroll'))
    await pass(200)
  }
  const leaves = () => window.dispatchEvent(new window.Event('pagehide'))
  /** The page hidden or shown, as a browser tells it (visibilityState, then visibilitychange). */
  const hidden = (yes: boolean) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (yes ? 'hidden' : 'visible') })
    document.dispatchEvent(new window.Event('visibilitychange'))
  }
  afterEach(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }) })

  it('the line kept under a row that grew after the last reader scroll: that row\'s new top', async () => {
    const { c, landing } = await landed()
    await pass(1700)
    expect(landing()).toBe(false)
    await scrolls(c, 1300)
    expect(getPlace('s', '')!.rows[0]).toMatchObject({ id: 'a', top: -300 })
    // The reader anchor keeps the middle line: the rows above it go up by what grew.
    c.state.scrollTop += 45
    c.box.dispatchEvent(new window.Event('scroll'))
    await pass(1200)
    leaves()
    expect(getPlace('s', '')!.rows[0]).toMatchObject({ id: 'a', top: -345 })
  })

  it('a chat that follows its end, grown since the last follow: its end', async () => {
    const { c, isAtBottom } = await landed()
    await pass(1700)
    await scrolls(c, 99_999)
    isAtBottom.current = true
    expect(getPlace('s', '')!.atBottom).toBe(true)
    // A reply comes in behind another tab, where the follow waits for a frame.
    c.state.late = 300
    leaves()
    expect(getPlace('s', '')!.atBottom).toBe(true)
  })

  it('a box with no row drawn keeps no place: it is not at the end of anything', async () => {
    const { c, isAtBottom } = await landed()
    await pass(1700)
    await scrolls(c, 1300)
    isAtBottom.current = true
    // Emptied, its end is where it stands.
    c.state.scrollTop = 4700 - 800
    for (const row of [...c.box.children]) row.remove()
    leaves()
    expect(getPlace('s', '')!).toMatchObject({ atBottom: false, rows: [{ id: 'a', top: -300 }, { id: 'b' }, { id: 'd' }] })
  })

  it('a chat that follows its end and shows only a row with no id: its end, not the place kept before', async () => {
    const { c, isAtBottom } = await landed()
    await pass(1700)
    await scrolls(c, 3900 - 50)
    expect(getPlace('s', '')!.atBottom).toBe(false)
    isAtBottom.current = true
    c.box.scrollTop = 99_999
    c.box.lastElementChild!.removeAttribute('data-message-id')
    c.state.late = 300
    leaves()
    expect(getPlace('s', '')!.atBottom).toBe(true)
  })

  it('a chat that followed its end after a reader scroll near it: its end', async () => {
    const { c } = await landed()
    await pass(1700)
    await scrolls(c, 4700 - 800 - 50)
    expect(getPlace('s', '')!.atBottom).toBe(false)
    await pass(1200)
    c.box.scrollTop = 99_999
    c.box.dispatchEvent(new window.Event('scroll'))
    leaves()
    expect(getPlace('s', '')!.atBottom).toBe(true)
  })

  it('a chat that followed its end as the page was hidden keeps its end through what it drew hidden', async () => {
    const { c, isAtBottom } = await landed()
    await pass(1700)
    await scrolls(c, 99_999)
    isAtBottom.current = true
    hidden(true)
    expect(getPlace('s', '')!.atBottom).toBe(true)
    // Hidden, a reply came in with no frame to follow it, and the chat no longer takes itself for at its end.
    c.state.late = 380
    isAtBottom.current = false
    leaves()
    expect(getPlace('s', '')!.atBottom).toBe(true)
    // Shown again, what it shows as it goes is the reader's.
    hidden(false)
    leaves()
    expect(getPlace('s', '')!).toMatchObject({ atBottom: false, rows: [{ id: 'd' }] })
  })

  it('a page loaded hidden that followed its end keeps its end through what it drew hidden', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    const { c, isAtBottom } = await landed()
    // Kept by the page before the reload: its box is not this one.
    setPlace('s', '', { rows: [], width: 600, atBottom: true, at: 1, box: 'before' })
    await pass(1700)
    c.box.scrollTop = 99_999
    c.state.late = 380
    isAtBottom.current = false
    leaves()
    leaves()
    expect(getPlace('s', '')!.atBottom).toBe(true)
  })

  it('a chat put back in the box while the page is hidden keeps the end it was left at', async () => {
    const { c, isAtBottom, shows } = await landed()
    await pass(1700)
    await scrolls(c, 99_999)
    isAtBottom.current = true
    hidden(true)
    // The box hears of its page anew, and no visibilitychange tells it that the page is hidden.
    await shows('another')
    await shows('s')
    await pass(1700)
    c.state.late = 380
    isAtBottom.current = false
    leaves()
    expect(getPlace('s', '')!.atBottom).toBe(true)
  })

  it('a page reloaded while it is read keeps what it shows then', async () => {
    const { c, isAtBottom } = await landed()
    await pass(1700)
    await scrolls(c, 99_999)
    isAtBottom.current = true
    c.state.late = 380
    isAtBottom.current = false
    leaves()
    expect(getPlace('s', '')!).toMatchObject({ atBottom: false, rows: [{ id: 'd' }] })
  })

  it('a box the reader did not scroll leaves the place as it is: another box of the same page may have it', async () => {
    const { c } = await landed()
    await pass(1700)
    c.state.scrollTop += 45
    leaves()
    expect(getPlace('s', '')!.rows[0]).toMatchObject({ id: 'a', top: -150 })
  })
})

describe('one chat in two windows', () => {
  const KEY = 'walnut:reading-place.v1:s'
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } } }
  const place = (id: string) => ({ rows: [{ id, top: 5, height: 9 }], width: 600, atBottom: false, at: 2, box: 'another' })
  const shared = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, { rows: Array<{ id: string }> }>
  /** The place store as a page has it that begins now. */
  const page = async () => { vi.resetModules(); return import('../../web/src/components/sessions/reading-place') }
  /** Another window, with a sessionStorage of its own, keeps a place of its reader's. */
  const another = async (pageKey: string, id: string) => {
    const here = sessionStorage
    vi.stubGlobal('sessionStorage', store())
    const b = await page()
    b.setPlace('s', pageKey, place(id))
    b.flushPlaces()
    vi.stubGlobal('sessionStorage', here)
  }
  beforeEach(() => { vi.stubGlobal('localStorage', store()); vi.stubGlobal('sessionStorage', store()) })
  const readHere = async () => {
    const { c, shows } = await landed()
    await pass(1700)
    document.dispatchEvent(new window.Event('keydown'))
    c.box.scrollTop = 1300
    c.box.dispatchEvent(new window.Event('scroll'))
    await pass(700)
    expect(shared()['']!.rows[0]!.id).toBe('a')
    return { c, shows }
  }
  const leaves = () => window.dispatchEvent(new window.Event('pagehide'))

  it('a place another window kept for another page of the chat is still there once this one has left', async () => {
    await readHere()
    await another('q1', 'x')
    expect(shared().q1).toBeTruthy()
    leaves()
    expect(shared().q1!.rows[0]!.id).toBe('x')
  })

  it('a window hidden long ago that goes last does not put its older place over the later one', async () => {
    await readHere()
    leaves()
    await pass(5000)
    await another('', 'd')
    leaves()
    expect(shared()['']!.rows[0]!.id).toBe('d')
  })

  it('and it comes back to its own place, a new window to the one kept last', async () => {
    const { c } = await readHere()
    await another('', 'd')
    c.state.scrollTop += 45
    leaves()
    const again = await page()
    expect(again.getPlace('s', '')!.rows[0]).toMatchObject({ id: 'a', top: -345 })
    // The reader's next scroll of that page here is the place from then on, for every window.
    again.setPlace('s', '', place('b'))
    expect(again.getPlace('s', '')!.rows[0]!.id).toBe('b')
    again.flushPlaces()
    vi.stubGlobal('sessionStorage', store())
    expect((await page()).getPlace('s', '')!.rows[0]!.id).toBe('b')
  })

  it.each([['the box showed another chat since', 'other'], ['the box is gone since', null]])('%s: after a reload the chat opens where it was read last, in the other window', async (_name, next) => {
    const { c, shows } = await readHere()
    // Something grew above the reader, and another tab is in front for a while: what this one shows is kept as its own.
    c.state.scrollTop += 45
    c.box.dispatchEvent(new window.Event('scroll'))
    leaves()
    expect(sessionStorage.getItem('walnut:reading-place.window.v1')).toContain('"top":-345')
    await shows(next)
    await another('', 'd')
    leaves()
    expect((await page()).getPlace('s', '')!.rows[0]!.id).toBe('d')
  })

  it('a box drawn anew on the same chat (full screen, another view) keeps this window\'s own place, a reload later too', async () => {
    const { c, shows } = await readHere()
    await another('', 'd')
    c.state.scrollTop += 45
    c.box.dispatchEvent(new window.Event('scroll'))
    leaves()
    await shows(null)
    expect(getPlace('s', '')!.rows[0]).toMatchObject({ id: 'a', top: -345 })
    await shows('s')
    expect((await page()).getPlace('s', '')!.rows[0]).toMatchObject({ id: 'a', top: -345 })
  })

  it('keeps no more pages of one chat for itself than for every window', () => {
    for (let i = 0; i < 45; i++) { pageShown('s', `q${i}`); keepAsLeft('s', `q${i}`, place(`r${i}`)) }
    const [[, pages]] = JSON.parse(sessionStorage.getItem('walnut:reading-place.window.v1')!) as [[string, Array<[string, unknown]>]]
    expect(pages.map(([key]) => key)).toEqual(Array.from({ length: 40 }, (_, i) => `q${i + 5}`))
  })
})

describe('the one watch of the rows', () => {
  it('watches the rows in a live row\'s wrapper, which has no box of its own, and every row by its border box', () => {
    const seen = new Map<Element, unknown>()
    vi.stubGlobal('ResizeObserver', class { observe(e: Element, o?: { box?: string }) { seen.set(e, o?.box) } unobserve(e: Element) { seen.delete(e) } disconnect() { seen.clear() } })
    const [box, plain, wrap, row] = [0, 1, 2, 3].map(() => document.createElement('div') as HTMLElement) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    wrap.className = LIVE_ROW_CLASS
    wrap.appendChild(row)
    box.append(plain, wrap)
    const end = watchRows(box, () => {}, true)
    expect(seen.get(plain)).toBe('border-box')
    expect(seen.get(row)).toBe('border-box')
    expect(seen.has(wrap)).toBe(false)
    expect(seen.has(box)).toBe(true)
    end()
    expect(seen.size).toBe(0)
  })

  interface Told { target: Element; contentRect: { width: number; height: number } }
  /** The page's size observers, told of what they watch anew when `layout` runs. */
  const watched = () => {
    const made: Array<{ cb: (entries: Told[]) => void; due: Set<Element>; els: Set<Element> }> = []
    vi.stubGlobal('ResizeObserver', class {
      me: (typeof made)[number]
      constructor(cb: (entries: Told[]) => void) { this.me = { cb, due: new Set(), els: new Set() }; made.push(this.me) }
      observe(e: Element) { this.me.els.add(e); this.me.due.add(e) }
      unobserve(e: Element) { this.me.els.delete(e); this.me.due.delete(e) }
      disconnect() { this.me.els.clear(); this.me.due.clear() }
    })
    vi.stubGlobal('MutationObserver', window.MutationObserver)
    // A layout: what each observer watches anew is told of, at the box's one size.
    const layout = () => {
      for (const o of made) {
        if (!o.due.size) continue
        const entries = [...o.due].map((target) => ({ target, contentRect: { width: 600, height: 800 } }))
        o.due.clear()
        o.cb(entries)
      }
    }
    const row = () => { const r = document.createElement('div'); r.setAttribute('data-message-id', 'r'); return r }
    return { made, layout, row }
  }

  it('is one observer of each kind for everyone watching one box, and tells each what it asked for', async () => {
    const { made, layout, row } = watched()
    const box = document.createElement('div')
    const gone = row()
    box.append(row(), gone)
    document.body.appendChild(box)
    const anchor = vi.fn(), hold = vi.fn()
    const anchorEnd = watchRows(box, anchor)
    layout()
    expect(anchor).toHaveBeenCalledTimes(1)
    const holdEnd = watchRows(box, hold, true)
    expect(made).toHaveLength(1)
    layout()
    expect(hold, 'told once of the rows as they are').toHaveBeenCalledTimes(1)
    expect(anchor, 'and the box watched anew for it is no news to the others').toHaveBeenCalledTimes(1)
    gone.remove()
    await Promise.resolve()
    layout()
    expect(hold, 'a row that only went').toHaveBeenCalledTimes(2)
    expect(anchor).toHaveBeenCalledTimes(1)
    box.append(row())
    await Promise.resolve()
    layout()
    expect([anchor.mock.calls.length, hold.mock.calls.length], 'a row that came').toEqual([2, 3])
    holdEnd()
    expect(made[0]!.els.size, 'the other still watches').toBe(3)
    anchorEnd()
    expect(made[0]!.els.size).toBe(0)
    box.remove()
  })

  it('the box watched anew is told of only to who asked for it, beside other news too', async () => {
    const { made, layout, row } = watched()
    const box = document.createElement('div'), out = row(), gone = row()
    box.append(out, gone)
    document.body.appendChild(box)
    const anchor = vi.fn(), hold = vi.fn()
    const ends = [watchRows(box, anchor), watchRows(box, hold, true)]
    layout()
    anchor.mockClear()
    hold.mockClear()
    const told = (f: typeof anchor) => f.mock.calls.map(([entries]) => (entries as Told[]).map((e) => e.target))
    // One layout: a row goes, and another changes size on purpose (the layer release has it out).
    gone.remove()
    await Promise.resolve()
    made[0]!.due.add(out)
    layout()
    expect(told(anchor), 'the row alone, so it can tell that nothing else changed').toEqual([[out]])
    expect(told(hold)).toEqual([[box, out]])
    ends.forEach((end) => end())
    box.remove()
  })

  it('one ended by another in the same telling is not told', () => {
    const { layout, row } = watched()
    const box = document.createElement('div')
    box.append(row())
    const last = vi.fn()
    let lastEnd = () => {}
    const firstEnd = watchRows(box, () => lastEnd())
    lastEnd = watchRows(box, last)
    layout()
    expect(last).not.toHaveBeenCalled()
    firstEnd()
  })
})
