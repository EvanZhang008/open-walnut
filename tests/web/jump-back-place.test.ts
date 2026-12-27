/**
 * "Back to where I was" (web/src/components/sessions/useJumpBack.ts) goes back to the rows the reader
 * had on screen, however many rows the window draws above them by then. It kept a scrollTop: the jump
 * itself, or the window's next steps, drew older rows above, and Back landed that much too high. Then
 * it kept the messages on screen alone: over a run of calls, which has no message id, or with the row
 * inside a fold shut since, Back was shown and its press did nothing.
 *
 * Real: the hook, with React on a DOM, over a box laid out here: every row ROW px tall (a run as tall as
 * the rows it holds, a shut fold ROW), the box BOX px.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { SessionHistoryMessage } from '../../web/src/types/session'

const { useJumpBack } = await import('../../web/src/components/sessions/useJumpBack')

const ROW = 100
const BOX = 450
const messages = Array.from({ length: 100 }, (_, i) => ({ role: 'user', text: `row ${i}`, timestamp: '', msgId: `m${i}` })) as unknown as SessionHistoryMessage[]

let back: ReturnType<typeof useJumpBack>
/** The rows drawn; `run`: those rows are one run of calls, with an index and no id; `fold`: one shut fold. */
interface Win { from: number; to: number; run?: [number, number]; fold?: [number, number] }
let draw: (window: Win) => void
let box: HTMLElement
let liveEnd = 0
/** Whether the chat follows its end, and what that was at each move of the box. */
let following: { current: boolean }
let followedAtMove: boolean[] = []
let frames: Array<() => void> = []
let root: { render: (n: unknown) => void; unmount: () => void } | null = null

/** What the window draws: each row its own element, but a run and a shut fold are one. */
function elements({ from, to, run, fold }: Win, rows: SessionHistoryMessage[]) {
  const out = []
  for (let i = from; i < to; i++) {
    const held = [run, fold].find((g) => g && i >= g[0] && i < g[1])
    if (!held) { out.push(createElement('div', { key: i, 'data-msg-index': i, 'data-message-id': rows[i]!.msgId, 'data-h': ROW })); continue }
    const end = Math.min(held[1], to)
    out.push(createElement('div', held === run
      ? { key: 'run', 'data-msg-index': i, 'data-h': (end - i) * ROW }
      : { key: 'fold', 'data-turn-fold-index': i, 'data-h': ROW }))
    i = end - 1
  }
  return out
}

function Chat({ page, rows = messages }: { page: string; rows?: SessionHistoryMessage[] }) {
  const [win, setWin] = useState<Win>({ from: 60, to: 100 })
  draw = setWin
  const containerRef = useRef<HTMLElement | null>(null)
  const isAtBottom = useRef(false)
  following = isAtBottom
  const drawnRows = useRef(rows)
  drawnRows.current = rows
  const rowsBelow = useRef(0)
  rowsBelow.current = rows.length - win.to
  back = useJumpBack({
    containerRef, isAtBottom, messages: rows, pageKey: page, drawnRows, rowsBelow,
    // The window draws the row asked for and rows below it, as the chat's does.
    showRows: (from) => setWin((w) => ({ ...w, from: Math.min(w.from, from), to: Math.max(w.to, from + 20) })),
    toLiveEnd: () => { liveEnd++ }, onBack: () => {},
  })
  return createElement('div', { ref: containerRef, className: 'box' }, elements(win, rows))
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, CSS: { escape: (x: string) => x }, IS_REACT_ACT_ENVIRONMENT: true })
  const proto = (dom.window as unknown as { Element: { prototype: Element } }).Element.prototype
  const isBox = (el: Element) => el.className === 'box'
  const size = (name: string, read: (el: Element) => number) => Object.defineProperty(proto, name, { configurable: true, get(this: Element) { return read(this) } })
  const tall = (el: Element) => Number(el.getAttribute('data-h'))
  const sum = (els: Element[]) => els.reduce((n, el) => n + tall(el), 0)
  size('clientHeight', (el) => (isBox(el) ? BOX : tall(el)))
  size('clientWidth', () => 500)
  size('scrollHeight', (el) => sum([...el.children]))
  proto.getBoundingClientRect = function (this: Element) {
    const all = isBox(this) ? [] : [...this.parentElement!.children]
    const top = isBox(this) ? 0 : sum(all.slice(0, all.indexOf(this))) - this.parentElement!.scrollTop
    const height = isBox(this) ? BOX : tall(this)
    return { x: 0, y: top, left: 0, top, right: 500, bottom: top + height, width: 500, height } as DOMRect
  }
  proto.scrollTo = function (this: Element, to: ScrollToOptions) {
    followedAtMove.push(following.current)
    this.scrollTop = Math.max(0, Math.min(to.top!, this.scrollHeight - BOX))
  } as Element['scrollTo']
})
beforeEach(async () => {
  liveEnd = 0
  followedAtMove = []
  frames = []
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn))
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(createElement(Chat, { page: 'main' })) })
  box = document.querySelector('.box')!
  box.scrollTop = 0
})
afterEach(async () => {
  await act(async () => { root!.unmount() })
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const show = (from: number, to = 100, held: Pick<Win, 'run' | 'fold'> = {}) => act(async () => { draw({ from, to, ...held }) })
const go = async () => {
  await act(async () => { back.jumpBack() })
  while (frames.length) await act(async () => { for (const f of frames.splice(0)) f() })
}
const topOf = (selector: string) => box.querySelector(selector)?.getBoundingClientRect().top
/** The first row on screen, and how far its top is from the box's. */
const onScreen = () => {
  const row = [...box.children].find((el) => el.getBoundingClientRect().bottom > 0)!
  return [row.getAttribute('data-message-id'), row.getBoundingClientRect().top]
}

describe('Back to where I was', () => {
  it.each([
    ['every row drawn before the jump', 0, 0],
    ['the newest rows alone, and no more since', 60, 60],
    ['the newest rows alone, every older one drawn since', 60, 0],
  ])('the same rows, at the same height: %s', async (_name, before, since) => {
    await show(before)
    box.scrollTop = (70 - before) * ROW + 30
    const was = onScreen()
    expect(was).toEqual(['m70', -30])
    await act(async () => { back.arm() })
    expect(back.canGoBack).toBe(true)
    await show(since)
    box.scrollTop = 0
    await go()
    expect(onScreen()).toEqual(was)
    expect(back.canGoBack).toBe(false)
  })

  it('a place the window no longer draws is drawn first', async () => {
    box.scrollTop = 10 * ROW + 30
    await act(async () => { back.arm() })
    await show(0, 50)
    box.scrollTop = 0
    await go()
    expect(onScreen()).toEqual(['m70', -30])
  })

  // A run of 60 calls, 900 px of it above the box: no message id anywhere on screen.
  it.each([
    ['still drawn', 0, 100],
    ['every older row drawn above it since', 20, 100],
    ['the window left it', 0, 25],
  ])('a screen that is all one run of calls, to the pixel: %s', async (_name, from, to) => {
    await show(from, 100, { run: [30, 90] })
    box.scrollTop = (30 - from) * ROW + 900
    expect(topOf('[data-msg-index="30"]')).toBe(-900)
    await act(async () => { back.arm() })
    expect(back.canGoBack).toBe(true)
    await show(0, to, { run: [30, 90] })
    box.scrollTop = 0
    // The window then draws the run whole, as its next steps do.
    await act(async () => { back.jumpBack() })
    if (to < 90) await show(0, 100, { run: [30, 90] })
    while (frames.length) await act(async () => { for (const f of frames.splice(0)) f() })
    expect(topOf('[data-msg-index="30"]')).toBe(-900)
  })

  it('a run that took in older calls since: the same calls, so the same end', async () => {
    await show(40, 100, { run: [40, 90] })
    box.scrollTop = 900
    await act(async () => { back.arm() })
    await show(0, 100, { run: [30, 90] })
    box.scrollTop = 0
    await go()
    expect(topOf('[data-msg-index="30"]')).toBe(-900 - 10 * ROW)
  })

  it.each([
    ['the rows on screen', {}],
    ['a run of calls', { run: [66, 80] as [number, number] }],
  ])('shut in a fold since: that fold, at the top (%s)', async (_name, held) => {
    await show(0, 100, held)
    box.scrollTop = 70 * ROW + 30
    await act(async () => { back.arm() })
    await show(0, 100, { fold: [65, 85] })
    box.scrollTop = 0
    await go()
    expect(topOf('[data-turn-fold-index="65"]')).toBe(0)
  })

  it('every row it was kept by gone from the chat: as far down as it was', async () => {
    await show(0)
    box.scrollTop = 70 * ROW + 30
    await act(async () => { back.arm() })
    const others = messages.map((m, i) => ({ ...m, msgId: `other${i}` }))
    await act(async () => { root!.render(createElement(Chat, { page: 'main', rows: others })) })
    box.scrollTop = 0
    await go()
    expect(box.scrollTop).toBe(70 * ROW + 30)
  })

  it('not offered when no row is drawn', async () => {
    await show(0, 0)
    await act(async () => { back.arm() })
    expect(back.canGoBack).toBe(false)
  })

  // A reply streaming in writes a box that follows its end down to it.
  it('stops following the end before the box moves', async () => {
    box.scrollTop = 10 * ROW + 30
    await act(async () => { back.arm() })
    following.current = true
    await go()
    expect(followedAtMove).toEqual([false])
  })

  it('the end of the rows drawn, with rows held below it, is a place like any other', async () => {
    await show(0, 80)
    box.scrollTop = 80 * ROW - BOX
    await act(async () => { back.arm() })
    box.scrollTop = 0
    await go()
    expect(box.scrollTop).toBe(80 * ROW - BOX)
    expect(liveEnd).toBe(0)
  })

  it('from the end, back to the end: the box\'s, or the chat\'s when rows below are not drawn', async () => {
    box.scrollTop = 40 * ROW - BOX
    await act(async () => { back.arm() })
    await show(0)
    box.scrollTop = 0
    await go()
    expect(box.scrollTop).toBe(100 * ROW - BOX)
    expect(liveEnd).toBe(0)

    await act(async () => { back.arm() })
    await show(0, 50)
    await go()
    expect(liveEnd).toBe(1)
  })

  it('a place taken on one page is not offered on another', async () => {
    await act(async () => { back.arm() })
    await act(async () => { root!.render(createElement(Chat, { page: 'a question' })) })
    expect(back.canGoBack).toBe(false)
  })
})
