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
import { clearPlacesForTest, setPlace } from '../../web/src/components/sessions/reading-place'
import { useReadingPlace, type ReadingPlaceApi } from '../../web/src/components/sessions/useReadingPlace'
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
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Event: dom.window.Event, CSS: { escape: (s: string) => s }, IS_REACT_ACT_ENVIRONMENT: true })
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
  function Timeline() {
    api = useReadingPlace({ sessionId: 's', pageKey: '', view: 'linear', containerRef, isAtBottom, messages: [], renderNonce: '0', showRow: () => {}, loaded: true, older: false, loadOlder: () => {}, loading: () => wait.loading, onLanded: () => over.push(clock) })
    return null
  }
  const began = clock
  await act(async () => { root!.render(createElement(Timeline)) })
  expect(c.topOf('a')).toBe(-150)
  return { c, over, began, wait, landing: () => api!.landing(), api: () => api! }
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

  it('a kept row the box cannot reach (it stands at its end) gets no more time: the hold ends after its 1.5 s', async () => {
    const { c, over, began } = await landed()
    // The long row under the kept rows is gone for now (not drawn yet): the box stands at its end
    // (the browser's clamp), 250 px short of the place, and every frame the kept row is that far off.
    c.state.short = 3000
    c.box.scrollTop = c.box.scrollTop
    await pass(1700)
    expect(c.topOf('a')).toBe(100)
    expect(over).toHaveLength(1)
    expect(over[0]! - began).toBeLessThan(1700)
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
