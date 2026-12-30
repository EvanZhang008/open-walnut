/**
 * The chat's load-window bottom pin (web/src/components/sessions/load-bottom-pin.ts) puts the box at
 * its bottom each frame while its first load settles, and reads nothing while a page switch is in
 * flight: one read there lays the page out before the frame that draws the switch (for example Org >
 * Home on a heavy page, where the leaving Org chat's pin is still running, in both engines). The
 * guard for the switch as a whole lists no read of it:
 * tests/e2e/browser/home-to-org-commit-reads.ts PAINT_READERS.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

// When the press began that made a switch's move not committed yet, and the commit of one not drawn yet.
let movedAt: number | null = null
let committedAt: number | null = null
vi.mock('../../web/src/utils/page-switch-latency', () => ({ switchMoving: () => movedAt !== null, switchMovedAt: () => movedAt, switchCommittedAt: () => committedAt }))

import fs from 'node:fs'
import path from 'node:path'
import { pinBottomWhileLoading, PIN_MAX_MS, QUIET_FRAMES, SWITCHED_PAGES, type BottomPinArgs } from '../../web/src/components/sessions/load-bottom-pin'
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer'
import { pressed, PRESS_HOLD_MAX_MS, resetPressServedForTests } from '../../web/src/utils/press-served'

/** The page's frames, run by hand. */
const frames = new Map<number, FrameRequestCallback>()
let frameIds = 0
function frame(): void {
  const due = [...frames.values()]
  frames.clear()
  for (const cb of due) cb(performance.now())
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element })
})

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++frameIds, cb); return frameIds })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  movedAt = null
  committedAt = null
})

afterEach(() => {
  resetPressServedForTests()
  frames.clear()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

/** A chat box 800 px tall: its content `height` px, scrolled to `top`, on a page a switch changes
 *  (or, `beside`, outside the pages: the focus dock). Every read of its layout is counted. */
function chatBox(height: number, top: number, beside = false) {
  const el = document.createElement('div')
  const box = { el, reads: 0, height, top }
  const read = <T,>(v: () => T) => () => { box.reads++; return v() }
  Object.defineProperty(el, 'scrollHeight', { get: read(() => box.height) })
  Object.defineProperty(el, 'clientHeight', { get: read(() => 800) })
  Object.defineProperty(el, 'scrollTop', {
    get: read(() => box.top),
    // The browser's own clamp: never past the end.
    set: (v: number) => { box.top = Math.max(0, Math.min(v, box.height - 800)) },
  })
  const page = document.createElement('div')
  page.className = 'app-routed-page'
  page.appendChild(el)
  document.body.appendChild(beside ? el : page)
  return box
}

function pin(box: ReturnType<typeof chatBox>, args: Partial<BottomPinArgs> = {}) {
  const told = { pinned: 0, tookOver: 0 }
  const stop = pinBottomWhileLoading({
    box: () => box.el,
    over: () => false,
    held: () => false,
    selecting: () => false,
    loading: () => true,
    pinned: () => { told.pinned++ },
    tookOver: () => { told.tookOver++ },
    ...args,
  })
  return { told, stop }
}

describe('the load-window bottom pin', () => {
  it('puts the box at its bottom each frame while its load grows it', () => {
    const box = chatBox(3000, 1000)
    const { told } = pin(box)
    frame()
    expect(box.top).toBe(2200)
    box.height = 3500
    frame()
    expect(box.top).toBe(2700)
    expect(told.pinned).toBe(2)
  })

  it('reads nothing while a page switch is in flight, from its move to its page drawn, then pins again', () => {
    const box = chatBox(3000, 2200)
    pin(box)
    frame()
    // The press moved the address: the switch is not committed yet.
    movedAt = performance.now()
    box.height = 3600
    box.reads = 0
    frame()
    frame()
    expect(box.reads, 'a read of the box while the switch is not committed yet').toBe(0)
    expect(box.top).toBe(2200)
    // Committed, its page not drawn yet.
    movedAt = null
    committedAt = performance.now()
    frame()
    expect(box.reads, 'a read of the box while the switch\'s page is not drawn yet').toBe(0)
    expect(frames.size, 'the pin goes on').toBe(1)
    // Drawn: the pin takes the bottom again.
    committedAt = null
    frame()
    expect(box.top).toBe(2800)
  })

  it('a switch past its bound holds it no more: its move from the press, its commit from the commit', () => {
    for (const late of [() => { movedAt = performance.now() - PRESS_HOLD_MAX_MS - 1 }, () => { committedAt = performance.now() - PRESS_HOLD_MAX_MS - 1 }]) {
      movedAt = committedAt = null
      const box = chatBox(3000, 1000)
      const { stop } = pin(box)
      late()
      frame()
      expect(box.top).toBe(2200)
      stop()
    }
  })

  it('a chat beside the pages (the focus dock) keeps pinning through a switch', () => {
    const box = chatBox(3000, 1000, true)
    pin(box)
    movedAt = performance.now()
    frame()
    expect(box.top).toBe(2200)
    movedAt = null
    committedAt = performance.now()
    box.height = 3400
    frame()
    expect(box.top).toBe(2600)
  })

  it('a box drawn anew is asked again: on a page the switch changes it reads nothing in a switch, and the reader\'s input on it hands it to him', () => {
    // The pin starts on a box beside the pages; the chat then draws its box anew inside a page root.
    const first = chatBox(3000, 1000, true)
    const next = chatBox(3000, 1000)
    let box = first
    const { told } = pin(first, { box: () => box.el })
    frame()
    expect(first.top).toBe(2200)
    box = next
    movedAt = performance.now()
    next.reads = 0
    frame()
    expect(next.reads, 'a read of the new box, on a page, while the switch is in flight').toBe(0)
    movedAt = null
    frame()
    expect(next.top).toBe(2200)
    // His wheel up on the new box hands it to him; one on the first box is not heard any more.
    first.el.dispatchEvent(Object.assign(new window.Event('wheel'), { deltaY: -40 }))
    expect(told.tookOver).toBe(0)
    next.el.dispatchEvent(Object.assign(new window.Event('wheel'), { deltaY: -40 }))
    expect(told.tookOver).toBe(1)
    expect(frames.size).toBe(0)
  })

  it('a chat hidden at the switch\'s commit ends its pin while the switch is still held', () => {
    let over = false
    const box = chatBox(3000, 1000)
    pin(box, { over: () => over })
    movedAt = performance.now()
    frame()
    over = true
    committedAt = performance.now()
    frame()
    expect(frames.size, 'over: no frame asked for').toBe(0)
  })

  it('the pages it holds for are the page roots App.tsx draws', () => {
    const app = fs.readFileSync(path.join(__dirname, '../../web/src/App.tsx'), 'utf8')
    expect(SWITCHED_PAGES).toBe('.main-page-wrapper, .app-routed-page')
    expect(app).toMatch(/className=\{isHome \? 'main-page-wrapper' : `main-page-wrapper /)
    expect(app).toContain('<div className="app-routed-page">')
  })

  it('a press or a key alone does not hold it: a key typed while the chat loads lets it pin in that frame', () => {
    const box = chatBox(3000, 1000)
    pin(box)
    pressed()
    frame()
    expect(box.top).toBe(2200)
  })

  it('a kept place makes it skip its frames, and a hidden chat ends it even while a place is kept', () => {
    let held = true
    let over = false
    const box = chatBox(3000, 1000)
    pin(box, { held: () => held, over: () => over })
    frame()
    frame()
    expect(box.top).toBe(1000)
    expect(box.reads).toBe(0)
    expect(frames.size).toBe(1)
    over = true
    frame()
    expect(frames.size, 'over: no frame asked for').toBe(0)
    held = false
    over = false
    frame()
    expect(box.top).toBe(1000)
  })

  it('the reader\'s own input on the box hands it to him: a wheel up, a touch move, a press, a key; a landing he owns ends it too', () => {
    const wheel = (deltaY: number) => Object.assign(new window.Event('wheel'), { deltaY })
    for (const [what, event, tookOver] of [
      ['a wheel up', () => wheel(-40), 1],
      ['a touch move', () => new window.Event('touchmove'), 1],
      ['a press (a scrollbar drag)', () => new window.Event('pointerdown'), 1],
      ['a key', () => new window.Event('keydown'), 1],
      ['a landing he owns', () => new window.Event(READER_SCROLL_EVENT), 0],
    ] as const) {
      const box = chatBox(3000, 1000)
      const { told, stop } = pin(box)
      box.el.dispatchEvent(event())
      expect(told.tookOver, what).toBe(tookOver)
      expect(frames.size, what).toBe(0)
      stop()
    }
    // A wheel down at the bottom is no intent to read up.
    const box = chatBox(3000, 1000)
    const { told } = pin(box)
    box.el.dispatchEvent(wheel(40))
    expect(told.tookOver).toBe(0)
    frame()
    expect(box.top).toBe(2200)
  })

  it('ends once its load settled: its second phase done and its height quiet for QUIET_FRAMES frames', () => {
    let loading = true
    const box = chatBox(3000, 2200)
    pin(box, { loading: () => loading })
    for (let i = 0; i < QUIET_FRAMES + 5; i++) frame()
    expect(frames.size, 'still loading').toBe(1)
    loading = false
    frame()
    expect(frames.size).toBe(0)
  })

  it('rows that came or grew put it back at its end before the paint, with no frame between, and count as none', () => {
    const told: Array<() => void> = []
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { told.push(cb) } observe() {} unobserve() {} disconnect() { told.length = 0 } })
    const laidOut = () => { for (const cb of [...told]) cb() }
    let held = false
    const box = chatBox(3000, 2200)
    pin(box, { held: () => held })
    frame()
    box.height = 3500
    laidOut()
    expect(box.top, 'no frame was drawn since').toBe(2700)
    for (let i = 0; i < QUIET_FRAMES * 2; i++) laidOut()
    expect(frames.size, 'the pin goes on').toBe(1)
    // As a frame: nothing while a switch is in flight or a kept place holds the box.
    box.reads = 0
    box.height = 3900
    movedAt = performance.now()
    laidOut()
    movedAt = null
    held = true
    laidOut()
    expect(box.reads).toBe(0)
    held = false
    box.el.dispatchEvent(Object.assign(new window.Event('wheel'), { deltaY: -40 }))
    laidOut()
    expect(box.top, 'the reader has it').toBe(2700)
    expect(box.reads).toBe(0)
    expect(told).toEqual([])
  })

  it('time in which the page drew no frame is none of its own: hidden past PIN_MAX_MS, it holds the end once shown', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const box = chatBox(3000, 2200)
      pin(box)
      frame()
      vi.setSystemTime(Date.now() + PIN_MAX_MS + 10_000)
      frame()
      box.height = 3500
      frame()
      expect(box.top).toBe(2700)
      for (let i = 0; i < 20; i++) { vi.setSystemTime(Date.now() + 900); frame() }
      expect(frames.size, 'frames drawn count').toBe(0)
    } finally { vi.useRealTimers() }
  })
})
