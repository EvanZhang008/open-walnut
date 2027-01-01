/**
 * A view switch while a kept place still lands goes to that place, never to the rows on screen
 * (web/src/components/sessions/useReadingPlace.ts).
 *
 * 2026-12-13, a reload whose full history read was slow: the chat drew as Conversation Mode first
 * and landed the kept place there, where the kept row is 197 px shorter than in Tree Mode and so
 * ended above the box's edge. Tree Mode came a moment later and took the rows on screen as the
 * reader's place: the NEXT row at the height it had in the other view. The reader came back 197 px
 * off (tests/e2e/browser/session-reading-place.spec.ts failed 3 runs of 6 with the full read held
 * back 2.5 s, and now and then on a loaded host).
 *
 * The rows on screen are still what a switch carries once the landing is over: that is where the
 * reader is.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { clearPlacesForTest, setPlace } from '../../web/src/components/sessions/reading-place'
import { useReadingPlace } from '../../web/src/components/sessions/useReadingPlace'

type View = 'linear' | 'stack'
const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 600, width: 600, x: 0, y: top, toJSON() {} }) as DOMRect

/**
 * A chat box 800 px tall: a long row, then rows a, b and c with 89 px between a and b, then a long
 * row. Row a is 418 px tall in Tree Mode ('stack') and 221 px in Conversation Mode ('linear').
 */
function chat() {
  const state = { view: 'linear' as View, scrollTop: 0 }
  const box = document.createElement('div') as HTMLDivElement
  const rows = [['z', 1000], ['a', 0], ['gap', 89], ['b', 90], ['c', 396], ['d', 3000]] as const
  const heightOf = (id: string, h: number) => (id === 'a' ? (state.view === 'stack' ? 418 : 221) : h)
  const full = () => rows.reduce((sum, [id, h]) => sum + heightOf(id, h), 0)
  const topOf = (id: string) => {
    let at = 0
    for (const [rid, h] of rows) { if (rid === id) break; at += heightOf(rid, h) }
    return at - state.scrollTop
  }
  for (const [id, h] of rows) {
    const row = document.createElement('div')
    if (id !== 'gap') row.setAttribute('data-message-id', id)
    row.getBoundingClientRect = () => rect(topOf(id), heightOf(id, h))
    box.appendChild(row)
  }
  box.getBoundingClientRect = () => rect(0, 800)
  Object.defineProperty(box, 'clientHeight', { get: () => 800 })
  Object.defineProperty(box, 'clientWidth', { get: () => 600 })
  Object.defineProperty(box, 'scrollHeight', { get: full })
  Object.defineProperty(box, 'scrollTop', { get: () => state.scrollTop, set: (v: number) => { state.scrollTop = Math.max(0, Math.min(v, full() - 800)) } })
  document.body.appendChild(box)
  return { box, state, topOf }
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, CSS: { escape: (s: string) => s }, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => {
  clearPlacesForTest()
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The chat with the kept place of a reader who left Tree Mode with row a's top 350 px above the box. */
async function landed() {
  const c = chat()
  setPlace('s', '', { rows: [{ id: 'a', top: -350, height: 418 }, { id: 'b', top: 157, height: 90 }, { id: 'c', top: 247, height: 396 }], width: 600, atBottom: false, at: 1 })
  const containerRef = { current: c.box }
  const isAtBottom = { current: true }
  // The commit that switches the view swaps the rows before the timeline's own layout effects run.
  function Rows({ view }: { view: View }) { useLayoutEffect(() => { c.state.view = view }, [view]); return null }
  function Timeline({ view }: { view: View }) {
    useReadingPlace({ sessionId: 's', pageKey: '', view, containerRef, isAtBottom, messages: [], renderNonce: '0', showRow: () => {}, drawnFrom: () => 0, loaded: true, older: false, loadOlder: () => {} })
    return createElement(Rows, { view })
  }
  const show = (view: View) => act(async () => { root!.render(createElement(Timeline, { view })) })
  // The reload draws Conversation Mode first: the kept row lands at its height, the next row 197 px higher than it was.
  await show('linear')
  expect(c.topOf('a')).toBe(-350)
  expect(c.topOf('b')).toBe(-40)
  return { c, show }
}

describe('a view switch and the reading place', () => {
  it('while the kept place still lands, the new view goes to the kept place', async () => {
    const { c, show } = await landed()
    await show('stack')
    expect(c.topOf('a')).toBe(-350)
    expect(c.topOf('b')).toBe(157)
  })

  it('once the landing is over, the new view keeps the rows the reader sees', async () => {
    const { c, show } = await landed()
    // The reader's wheel ends the landing's hold; they read on 100 px further down.
    const wheel = new window.Event('wheel')
    Object.defineProperty(wheel, 'timeStamp', { value: performance.now() + 1 })
    c.box.dispatchEvent(wheel)
    c.box.scrollTop += 100
    expect(c.topOf('b')).toBe(-140)
    await show('stack')
    // Row a ended above the box's edge: row b is the first in view, and stays where it was seen.
    expect(c.topOf('b')).toBe(-140)
  })

  it('a place one switch carried, still landing at the next switch, is carried on (never the kept one again)', async () => {
    const { c, show } = await landed()
    const wheel = new window.Event('wheel')
    Object.defineProperty(wheel, 'timeStamp', { value: performance.now() + 1 })
    c.box.dispatchEvent(wheel)
    c.box.scrollTop += 100
    await show('stack')
    // That landing still holds the box: back in the first view, row b is where the reader left it,
    // 100 px on from the place kept for the page (which would put it at -40).
    await show('linear')
    expect(c.topOf('b')).toBe(-140)
  })
})
