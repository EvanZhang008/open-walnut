/**
 * A kept place read near the edge of the rows a chat draws first goes back at once
 * (web/src/components/sessions/useReadingPlace.ts `reachAbove`).
 *
 * A chat loaded anew draws its last rows first and the ones above them a step a frame. With the kept line among those
 * first rows but less than a screen of them over it, the box stood at its very top with the line still too high, and
 * the line came down to its place only as the steps filled the room above it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { clearPlacesForTest, setPlace } from '../../web/src/components/sessions/reading-place'
import { useReadingPlace, type ReadingPlaceApi } from '../../web/src/components/sessions/useReadingPlace'

const VIEW = 800
/** How often a chat asked the server for older rows. */
let olderAsked = 0
const ROW = 100
const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 600, width: 600, x: 0, y: top, toJSON() {} }) as DOMRect

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true, CSS: { escape: (s: string) => s }, getComputedStyle: () => ({ display: 'block', position: 'static' }),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  })
})
let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => { clearPlacesForTest(); olderAsked = 0 })
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** A chat of `count` rows of 100 px in a box 800 px tall, which draws its rows from `first` on; `nameless`: the rows that wear
 *  no id; `flat`: those that add no height; `older`: the rows it does not hold are on the server. */
async function open({ count, first, nameless = () => false, rows = count, deaf = false, flat = () => false, older = false }: { count: number; first: number; nameless?: (i: number) => boolean; rows?: number; deaf?: boolean; flat?: (i: number) => boolean; older?: boolean }) {
  const ids = Array.from({ length: count }, (_, i) => `m${i}`)
  const box = document.createElement('div') as HTMLDivElement
  document.body.append(box)
  let scrollTop = 0
  const tall = (row: Element) => (row.hasAttribute('data-flat') ? 0 : ROW)
  const full = () => [...box.children].reduce((n, row) => n + tall(row), 0)
  Object.defineProperties(box, {
    isConnected: { get: () => true },
    clientWidth: { get: () => 600 }, offsetWidth: { get: () => 600 }, clientHeight: { get: () => VIEW }, scrollHeight: { get: () => Math.max(VIEW, full()) },
    scrollTop: { get: () => scrollTop, set: (v: number) => { scrollTop = Math.max(0, Math.min(v, full() - VIEW)) } },
  })
  box.getBoundingClientRect = () => rect(0, VIEW)
  const isAtBottom = { current: true }
  const containerRef = { current: box }
  const asked: number[] = []
  const topOf = (id: string) => box.querySelector(`[data-message-id="${id}"]`)?.getBoundingClientRect().top ?? null
  let setHeld: (n: number) => void = () => {}
  let watched = ''
  let api: ReadingPlaceApi | undefined
  function Chat() {
    const [from, setFrom] = useState(first)
    const [held, hold] = useState(rows)
    setHeld = hold
    const gone = count - held
    const start = Math.max(from, gone)
    // The rows as this pass draws them, before the hook's effects read them.
    const draw = () => {
      box.replaceChildren(...ids.slice(start).map((id, k) => {
        const row = document.createElement('div')
        if (!nameless(start + k)) row.setAttribute('data-message-id', id)
        if (flat(start + k)) row.setAttribute('data-flat', '')
        row.getBoundingClientRect = () => rect([...box.children].slice(0, [...box.children].indexOf(row)).reduce((n, r) => n + tall(r), 0) - scrollTop, tall(row))
        return row
      }))
    }
    if (box.getAttribute('data-from') !== String(start)) { box.setAttribute('data-from', String(start)); draw() }
    api = useReadingPlace({
      sessionId: 's', pageKey: '', view: 'linear', containerRef, isAtBottom,
      messages: ids.slice(gone).map((msgId) => ({ msgId })), renderNonce: `${held}:${from}`,
      showRow: (back: number) => { asked.push(back + gone); if (!deaf) setFrom((n: number) => Math.min(n, back + gone)) },
      drawnFrom: () => start - gone, loaded: true, older: older && gone > 0, loadOlder: () => { olderAsked++ },
    } as Parameters<typeof useReadingPlace>[0])
    return null
  }
  /** What a frame would paint now: the first row drawn, and where the watched one stands. */
  const shown = () => ({ from: Number(box.getAttribute('data-from')), top: topOf(watched) })
  root = createRoot(document.createElement('div'))
  return {
    asked, isAtBottom, landing: () => api!.landing(), scrolled: () => scrollTop,
    show: async (id: string) => { watched = id; await act(async () => { root!.render(createElement(Chat)) }); return shown() },
    rowsCome: async (n: number) => { await act(async () => { setHeld(n) }); return shown() },
  }
}
/** Row `i` at the top edge of the view, `over` px of it above the edge. */
const readAt = (i: number, over = 30) => setPlace('s', '', {
  rows: [0, 1, 2, 3].map((k) => ({ id: `m${i + k}`, top: k * ROW - over, height: ROW })), width: 600, atBottom: false, at: Date.now(),
})

describe('a place read near the edge of the first rows drawn', () => {
  it('stands where it was by the first paint, with the rows from the top of the view on and none above them', async () => {
    readAt(58)
    const chat = await open({ count: 100, first: 60 })
    expect(await chat.show('m61')).toEqual({ from: 58, top: 270 })
    expect(chat.asked).toEqual([58])
  })

  it('at every distance from the end: the same', async () => {
    for (let i = 50; i <= 90; i++) {
      clearPlacesForTest()
      readAt(i)
      const chat = await open({ count: 100, first: 60 })
      expect((await chat.show(`m${i + 3}`)).top, `row ${i} at the top edge`).toBe(270)
      await act(async () => { root?.unmount() })
    }
  })

  it('asks for no row more when those drawn reach', async () => {
    readAt(60)
    const chat = await open({ count: 100, first: 60 })
    expect(await chat.show('m61')).toEqual({ from: 60, top: 70 })
    expect(chat.asked).toEqual([])
  })

  it('the rows over the kept one wear no id: as many as fill the view are drawn all the same', async () => {
    setPlace('s', '', { rows: [{ id: 'm62', top: 420, height: ROW }], width: 600, atBottom: false, at: Date.now() })
    const chat = await open({ count: 100, first: 60, nameless: (i) => i < 62 })
    expect((await chat.show('m62')).top).toBe(420)
  })

  // The steps of a turn draw as one shut fold: hundreds of rows with no height of their own. Each ask draws the whole chat
  // once before the first paint, and React ends a chat that asks 50 times in a row.
  it.each([100, 391, 492, 2000])('over rows that add no height (%i of them) a landing asks a few times at most', async (steps) => {
    const line = steps + 20
    setPlace('s', '', { rows: [{ id: `m${line}`, top: 270, height: ROW }], width: 600, atBottom: false, at: Date.now() })
    const chat = await open({ count: line + 11, first: line - 29, flat: (i) => i >= 20 && i < line })
    const stands = await chat.show(`m${line}`)
    expect(chat.asked.length).toBeLessThanOrEqual(6)
    // What six asks reach past stands at its place by the first paint; a longer turn lands as near as it gets, and is held.
    expect(stands.top).toBe(steps < 500 ? 270 : 0)
    expect(chat.landing()).toBe(true)
  })

  it('a chat with nothing above the rows it holds is asked for none, and reaches as soon as older rows are held', async () => {
    readAt(58)
    const chat = await open({ count: 100, first: 60, rows: 40 })
    expect((await chat.show('m61')).top).toBe(100)
    expect(chat.asked).toEqual([])
    expect(await chat.rowsCome(100)).toEqual({ from: 58, top: 270 })
  })

  it('older rows on the server are asked for, once, and put the line back as they come', async () => {
    readAt(58)
    const chat = await open({ count: 100, first: 60, rows: 40, older: true })
    expect((await chat.show('m61')).top).toBe(100)
    expect([olderAsked, chat.landing()]).toEqual([1, true])
    expect((await chat.rowsCome(41)).top).toBe(200)
    expect(olderAsked).toBe(1)
    expect((await chat.rowsCome(100)).top).toBe(270)
  })

  it('rows that come long after the landing still put the line back, while there are any to come', async () => {
    for (const older of [true, false]) {
      clearPlacesForTest()
      readAt(58)
      const chat = await open({ count: 100, first: 60, rows: 40, older })
      let at = performance.now()
      const frames: FrameRequestCallback[] = []
      vi.spyOn(performance, 'now').mockImplementation(() => at)
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
      await chat.show('m61')
      // Five seconds of frames: a hold that waits for nothing is over within two.
      for (let i = 0; i < 10; i++) { at += 500; for (const cb of frames.splice(0)) cb(at) }
      expect(chat.landing(), older ? 'rows to come' : 'none to come').toBe(older)
      await act(async () => { root?.unmount() })
      vi.restoreAllMocks()
    }
  })

  it('rows asked for that do not come are not waited for: the place lands as near as it gets', async () => {
    readAt(58)
    const chat = await open({ count: 100, first: 60, rows: 90, deaf: true })
    await chat.show('m61')
    await chat.rowsCome(100)
    expect([chat.asked, chat.isAtBottom.current, chat.scrolled()]).toEqual([[58], false, 0])
    expect(chat.landing()).toBe(true)
  })

  it('a place at the end stays at the end, with the rows first drawn', async () => {
    setPlace('s', '', { rows: [{ id: 'm92', top: 0, height: ROW }], width: 600, atBottom: true, at: Date.now() })
    const chat = await open({ count: 100, first: 60 })
    expect((await chat.show('m99')).top).toBe(700)
    expect([chat.asked, chat.isAtBottom.current]).toEqual([[], true])
  })
})
