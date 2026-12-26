/**
 * "Back to where I was" (web/src/components/sessions/useJumpBack.ts) goes back to the rows the reader
 * had on screen, however many rows the window draws above them by then. It kept a scrollTop: the jump
 * itself, or the window's next steps, drew older rows above, and Back landed that much too high.
 *
 * Real: the hook, with React on a DOM, over a box laid out here: every row ROW px tall, the box BOX px.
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
let draw: (window: { from: number; to: number }) => void
let box: HTMLElement
let liveEnd = 0
let frames: Array<() => void> = []
let root: { render: (n: unknown) => void; unmount: () => void } | null = null

function Chat({ page }: { page: string }) {
  const [win, setWin] = useState({ from: 60, to: 100 })
  draw = setWin
  const containerRef = useRef<HTMLElement | null>(null)
  const isAtBottom = useRef(false)
  const rowsBelow = useRef(0)
  rowsBelow.current = messages.length - win.to
  back = useJumpBack({
    containerRef, isAtBottom, messages, pageKey: page, rowsBelow,
    // The window draws the row asked for and rows below it, as the chat's does.
    showRows: (from) => setWin((w) => ({ from: Math.min(w.from, from), to: Math.max(w.to, from + 20) })),
    toLiveEnd: () => { liveEnd++ }, onBack: () => {},
  })
  return createElement('div', { ref: containerRef, className: 'box' },
    messages.slice(win.from, win.to).map((m) => createElement('div', { key: m.msgId, 'data-message-id': m.msgId })))
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, CSS: { escape: (x: string) => x }, IS_REACT_ACT_ENVIRONMENT: true })
  const proto = (dom.window as unknown as { Element: { prototype: Element } }).Element.prototype
  const isBox = (el: Element) => el.className === 'box'
  const size = (name: string, read: (el: Element) => number) => Object.defineProperty(proto, name, { configurable: true, get(this: Element) { return read(this) } })
  size('clientHeight', (el) => (isBox(el) ? BOX : ROW))
  size('clientWidth', () => 500)
  size('scrollHeight', (el) => el.children.length * ROW)
  proto.getBoundingClientRect = function (this: Element) {
    const top = isBox(this) ? 0 : [...this.parentElement!.children].indexOf(this) * ROW - (this.parentElement as HTMLElement).scrollTop
    const height = isBox(this) ? BOX : ROW
    return { x: 0, y: top, left: 0, top, right: 500, bottom: top + height, width: 500, height } as DOMRect
  }
  proto.scrollTo = function (this: Element, to: ScrollToOptions) { this.scrollTop = Math.max(0, Math.min(to.top!, this.scrollHeight - BOX)) } as Element['scrollTo']
})
beforeEach(async () => {
  liveEnd = 0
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

const show = (from: number, to = 100) => act(async () => { draw({ from, to }) })
const go = async () => {
  await act(async () => { back.jumpBack() })
  while (frames.length) await act(async () => { for (const f of frames.splice(0)) f() })
}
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
