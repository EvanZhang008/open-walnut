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

/** Which press of his the page was told of last; the clicks of one double click are one press. */
let press = 0
vi.mock('../../web/src/components/sessions/jump-landing', async (real) => ({ ...(await real() as object), pressNumber: () => press }))

const { useJumpBack } = await import('../../web/src/components/sessions/useJumpBack')
const { JUMP_QUIET_MS, startJump } = await import('../../web/src/components/sessions/jump-landing')

const ROW = 100
const BOX = 450
/** The header lies over the top of the box: its scroll padding (chat-room.ts). */
const HEADER = 84
const messages = Array.from({ length: 100 }, (_, i) => ({ role: 'user', text: `row ${i}`, timestamp: '', msgId: `m${i}` })) as unknown as SessionHistoryMessage[]

let back: ReturnType<typeof useJumpBack>
/**
 * An element of the chat. `i`: the index it wears (none: a row of the running turn). `id`: it wears its
 * message's id too, or the id given (a reply still streaming has an id and no index). `fold`: a turn's fold, ROW for its line plus what it holds. `h`: its own height.
 */
interface Part { i?: number; id?: boolean | string; fold?: boolean; h?: number; in?: Part[] }
/** What is drawn: every row from `from` to `to` its own element, or `parts`; `whole`: what a move of the window draws. */
interface Win { from: number; to: number; parts?: Part[]; whole?: Part[] }
let draw: (window: Win) => void
let box: HTMLElement
let liveEnd = 0
/** Whether the chat follows its end, and what that was at each move of the box. */
let following: { current: boolean }
let followedAtMove: boolean[] = []
let frames: Array<() => void> = []
let root: { render: (n: unknown) => void; unmount: () => void } | null = null

const elementOf = (p: Part, rows: SessionHistoryMessage[], key: number): unknown => createElement('div', {
  key, 'data-h': p.h ?? ROW,
  ...(p.i === undefined ? {} : { [p.fold ? 'data-turn-fold-index' : 'data-msg-index']: p.i }),
  ...(p.id ? { 'data-message-id': typeof p.id === 'string' ? p.id : rows[p.i!]!.msgId } : {}),
}, p.in?.map((x, k) => elementOf(x, rows, k)))
const rowsFrom = (from: number, to: number): Part[] => Array.from({ length: to - from }, (_, k) => ({ i: from + k, id: true }))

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
    containerRef, messages: rows, pageKey: page, drawnRows, rowsBelow,
    // The window draws the row asked for and rows below it, as the chat's does.
    showRows: (from) => setWin((w) => (w.parts ? { ...w, parts: w.whole ?? w.parts } : { from: Math.min(w.from, from), to: Math.max(w.to, from + 20) })),
    toLiveEnd: () => { liveEnd++ }, onBack: () => {},
    beginJump: (el) => startJump(el, () => isAtBottom.current, () => {}), onceRowsDrawn: (then) => { requestAnimationFrame(() => requestAnimationFrame(then)) }, takeBox: () => { isAtBottom.current = false },
  })
  return createElement('div', { ref: containerRef, className: 'box' }, (win.parts ?? rowsFrom(win.from, win.to)).map((p, k) => elementOf(p, rows, k)))
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, CSS: { escape: (x: string) => x }, getComputedStyle: () => ({ scrollPaddingTop: `${HEADER}px`, scrollPaddingBottom: '0px' }), IS_REACT_ACT_ENVIRONMENT: true })
  const proto = (dom.window as unknown as { Element: { prototype: Element } }).Element.prototype
  const isBox = (el: Element) => el.className === 'box'
  const size = (name: string, read: (el: Element) => number) => Object.defineProperty(proto, name, { configurable: true, get(this: Element) { return read(this) } })
  const own = (el: Element) => Number(el.getAttribute('data-h') ?? 0)
  const tall = (el: Element): number => own(el) + sum([...el.children])
  const sum = (els: Element[]) => els.reduce((n, el) => n + tall(el), 0)
  const topOfEl = (el: Element): number => {
    if (isBox(el)) return 0
    const parent = el.parentElement!
    const all = [...parent.children]
    return topOfEl(parent) + (isBox(parent) ? -parent.scrollTop : own(parent)) + sum(all.slice(0, all.indexOf(el)))
  }
  size('clientHeight', (el) => (isBox(el) ? BOX : tall(el)))
  size('clientWidth', () => 500)
  size('scrollHeight', (el) => sum([...el.children]))
  proto.getBoundingClientRect = function (this: Element) {
    const top = topOfEl(this)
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
  press++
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

const show = (from: number, to = 100) => act(async () => { draw({ from, to }) })
const showParts = (parts: Part[], whole?: Part[]) => act(async () => { draw({ from: 0, to: 100, parts, ...(whole ? { whole } : {}) }) })
const useRows = (rows: SessionHistoryMessage[]) => act(async () => { root!.render(createElement(Chat, { page: 'main', rows })) })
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

  it('every row it was kept by gone from the chat: as far down as it was', async () => {
    await show(0)
    box.scrollTop = 70 * ROW + 30
    await act(async () => { back.arm() })
    await useRows(messages.map((m, i) => ({ ...m, msgId: `other${i}` })))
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

  // Back is a jump like any other (jump-landing.ts): looked at again once the box is still, and his to stop.
  it.each([
    ['rows drawn above on the way are made up for', false, -30],
    ['but not once he acted', true, -30 + 10 * ROW],
  ])('%s', async (_name, acts, top) => {
    vi.useFakeTimers()
    try {
      box.scrollTop = 10 * ROW + 30
      await act(async () => { back.arm() })
      box.scrollTop = 0
      await go()
      if (acts) {
        // Pressed after Back, on the page's clock.
        vi.advanceTimersByTime(1)
        const wheel = new window.Event('wheel')
        Object.defineProperty(wheel, 'timeStamp', { value: performance.now() })
        await act(async () => { box.dispatchEvent(wheel) })
      }
      await show(50)
      // Still for that long, and then the few frames in which the jump sees that the box stands.
      await act(async () => { vi.advanceTimersByTime(JUMP_QUIET_MS + 100) })
      expect(topOf('[data-message-id="m70"]')).toBe(top)
    } finally { vi.useRealTimers() }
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

  describe('the place is the one he pressed at', () => {
    /** He read at row `n`, and presses for a jump. */
    const pressesAt = async (n: number) => { box.scrollTop = (n - 60) * ROW; press++; await act(async () => { back.note() }) }
    /** The history came: older rows are drawn above, and the chat stands elsewhere when the jump leaves. */
    const loadsAndLeaves = async () => { await show(0); box.scrollTop = 5_500; await act(async () => { back.arm() }) }

    it('his message had to be loaded first, by one click, two or three', async () => {
      for (const clicks of [1, 2, 3]) {
        await show(60)
        await pressesAt(70)
        for (let k = 1; k < clicks; k++) await act(async () => { back.note() })
        await loadsAndLeaves()
        await go()
        expect(onScreen(), `${clicks} clicks`).toEqual(['m70', 0])
      }
    })

    it('with a Back from an earlier jump still there, it is the new place', async () => {
      await pressesAt(65)
      await act(async () => { back.arm() })
      await pressesAt(80)
      await act(async () => { back.note() })
      await loadsAndLeaves()
      await go()
      expect(onScreen()).toEqual(['m80', 0])
    })

    it('a list that stays open asks again on the second click, with the chat on its way or there', async () => {
      await pressesAt(70)
      await act(async () => { back.arm() })
      box.scrollTop = 200
      await act(async () => { back.arm() })
      await go()
      expect(onScreen()).toEqual(['m70', 0])
    })

    it('a jump that never left, for he acted or his message is gone, leaves the earlier Back', async () => {
      await pressesAt(65)
      await act(async () => { back.arm() })
      await pressesAt(80)
      await go()
      expect(onScreen()).toEqual(['m65', 0])
    })

    it('stopped on its way, and asked for again from there: that is the place', async () => {
      await pressesAt(80)
      await act(async () => { back.arm() })
      await pressesAt(70)
      await act(async () => { back.arm() })
      await go()
      expect(onScreen()).toEqual(['m70', 0])
    })
  })
})

/**
 * Every kind of row that can be at the top of a screen with no message id on it, by what became of the
 * chat before Back. Each chat: 30 rows, the person's message (30), the turn's steps, then rows 90 to 99.
 */
describe('Back to a screen of a turn\'s steps', () => {
  const RUN = 60 * ROW
  const before = rowsFrom(20, 30)
  const older = rowsFrom(0, 20)
  const asked: Part = { i: 30, id: true }
  const after = rowsFrom(90, 100)
  const run = (i: number, h = RUN): Part => ({ i, h })
  const fold = (i: number, ...held: Part[]): Part => ({ i, fold: true, in: held })
  /** Steps still running: calls the transcript has no row for yet. */
  const live: Part = { h: RUN }
  const RUN_SEL = (i: number) => `[data-msg-index="${i}"]:not([data-message-id])`
  const FOLD_SEL = (i: number) => `[data-turn-fold-index="${i}"]`
  const settle = async () => { while (frames.length) await act(async () => { for (const f of frames.splice(0)) f() }) }
  /** Scroll the element to `top`, leave by a jump, change the chat, press Back. */
  const leaveAndBack = async (sel: string, top: number, change: () => Promise<unknown>) => {
    box.scrollTop += topOf(sel)! - top
    expect(topOf(sel)).toBe(top)
    await act(async () => { back.arm() })
    expect(back.canGoBack).toBe(true)
    await change()
    box.scrollTop = 0
    await act(async () => { back.jumpBack() })
    await settle()
  }

  // The steps as the saved turn draws them, and what names the row the reader is in.
  const kinds: Array<[string, Part[], string]> = [
    ['calls alone', [run(31)], RUN_SEL(31)],
    ['words, then their calls (one index, the words have the id)', [{ i: 31, id: true, h: 300 }, run(31)], RUN_SEL(31)],
    ['calls alone, in an open fold', [fold(31, run(31))], RUN_SEL(31)],
    ['words, then their calls in an open fold', [{ i: 31, id: true }, fold(31, run(31))], RUN_SEL(31)],
    ['words and their calls, both in an open fold', [fold(31, { i: 31, id: true }, run(31))], RUN_SEL(31)],
    ['a second run, after words', [run(31, 300), { i: 40, id: true }, run(41)], RUN_SEL(41)],
  ]
  const cells = kinds.flatMap(([kind, steps, sel]) => {
    const chat = [...before, asked, ...steps, ...after]
    const full = [...older, ...chat]
    return ([
      ['nothing changed', () => Promise.resolve()],
      ['older rows drawn above it', () => showParts(full)],
      ['the window left it', () => showParts(older, full)],
    ] as Array<[string, () => Promise<unknown>]>).map(([since, change]) => ({ kind, since, chat, sel, change }))
  })
  it.each(cells)('$kind; $since: to the pixel', async ({ chat, sel, change }) => {
    await showParts(chat)
    await leaveAndBack(sel, -900, change)
    expect(topOf(sel)).toBe(-900)
  })

  it.each(kinds)('%s; an older page came in, so every index moved: to the pixel', async (_kind, steps, sel) => {
    const later = (p: Part): Part => ({ ...p, ...(p.i === undefined ? {} : { i: p.i + 5 }), ...(p.in ? { in: p.in.map(later) } : {}) })
    await showParts([...before, asked, ...steps, ...rowsFrom(90, 95)])
    await leaveAndBack(sel, -900, async () => {
      await useRows([...messages.slice(0, 5).map((m, i) => ({ ...m, msgId: `page${i}` })), ...messages.slice(0, 95)])
      await showParts([...before, asked, ...steps, ...rowsFrom(90, 95)].map(later))
    })
    expect(topOf(sel.replace(/\d+/, (n) => String(Number(n) + 5)))).toBe(-900)
  })

  it.each(kinds)('%s; shut in the turn\'s fold since: the fold, under the header', async (_kind, steps, sel) => {
    await showParts([...before, asked, ...steps, ...after])
    await leaveAndBack(sel, -900, () => showParts([...older, ...before, asked, fold(31), ...after]))
    expect(topOf(FOLD_SEL(31))).toBe(HEADER)
  })

  it.each([
    ['a run', [run(35)], [run(32, RUN + 3 * ROW)], RUN_SEL(35), RUN_SEL(32)],
    ['a run in an open fold', [fold(35, run(35))], [fold(32, run(32, RUN + 3 * ROW))], RUN_SEL(35), RUN_SEL(32)],
  ] as Array<[string, Part[], Part[], string, string]>)('%s that took in three older calls since: the same calls', async (_kind, steps, grown, sel, now) => {
    await showParts([...steps, ...after])
    await leaveAndBack(sel, -900, () => showParts([...older, ...before, asked, ...grown, ...after]))
    expect(topOf(now)).toBe(-900 - 3 * ROW)
  })

  it.each([
    ['still shut', [fold(31)]],
    ['opened since', [fold(31, run(31))]],
  ])('a shut fold at the top, %s: where it was', async (_since, steps) => {
    await showParts([...before, asked, fold(31), { i: 90, id: false, h: 600 }])
    await leaveAndBack(FOLD_SEL(31), -30, () => showParts([...older, ...before, asked, ...steps, { i: 90, id: false, h: 600 }]))
    expect(topOf(FOLD_SEL(31))).toBe(-30)
  })

  // Under the header is only for a row he would not see; one lower down stays as far down as it was.
  it('calls that began lower down, shut in a fold since: the fold where they began', async () => {
    await showParts([...before, asked, run(31), ...after])
    await leaveAndBack(RUN_SEL(31), 200, () => showParts([...older, ...before, asked, fold(31), ...after]))
    expect(topOf(FOLD_SEL(31))).toBe(200)
  })

  it('an open fold with its line behind the header, shut since: its line under the header', async () => {
    await showParts([...before, asked, fold(31, live)])
    await leaveAndBack(FOLD_SEL(31), -30, () => showParts([...older, ...before, asked, { ...fold(31), h: 60 }, { i: 90, id: true, h: 8000 }]))
    expect(topOf(FOLD_SEL(31))).toBe(HEADER)
  })

  it('rows with ids, shut in the turn\'s fold since: the fold, under the header', async () => {
    const steps = rowsFrom(31, 40)
    await showParts([...before, asked, ...steps, ...after])
    await leaveAndBack('[data-message-id="m33"]', -30, () => showParts([...older, ...before, asked, fold(31), ...after]))
    expect(topOf(FOLD_SEL(31))).toBe(HEADER)
  })

  it('a reply still streaming, saved since: the same words, to the pixel', async () => {
    await showParts([...before, asked, { id: 'm90', h: RUN }])
    await leaveAndBack('[data-message-id="m90"]', -900, () => showParts([...older, ...before, asked, { i: 90, id: true, h: RUN + 500 }]))
    expect(topOf('[data-message-id="m90"]')).toBe(-900)
  })

  // The running turn: its fold wears the index of the row before it, or -1, or it has no fold at all.
  const LIVE = '[data-h="6000"]:not([data-msg-index])'
  const running: Array<[string, Part[]]> = [
    ['in a fold with the index of the message before it', [fold(30, live)]],
    ['in a fold with the index of its first saved call', [fold(31, run(31, 200), live)]],
    ['in a fold with no index', [fold(-1, live)]],
    ['with no fold', [live]],
    ['after words that are saved', [{ i: 31, id: true, h: 300 }, live]],
  ]
  it.each(running)('running calls %s, still running: to the pixel', async (_kind, steps) => {
    await showParts([...before, asked, ...steps])
    await leaveAndBack(LIVE, -900, () => showParts([...older, ...before, asked, ...steps, { h: 200 }]))
    expect(topOf(LIVE)).toBe(-900)
  })
  it.each(running)('running calls %s, the turn ended and shut since: its fold, under the header', async (_kind, steps) => {
    await showParts([...before, asked, ...steps])
    const words = steps.filter((p) => p.id)
    await leaveAndBack(LIVE, -900, () => showParts([...older, ...before, asked, ...words, fold(31), { i: 90, id: true, h: 8000 }]))
    expect(topOf(FOLD_SEL(31))).toBe(HEADER)
  })
  it.each(running)('running calls %s, the turn ended and its fold open: the same calls', async (_kind, steps) => {
    await showParts([...before, asked, ...steps])
    const words = steps.filter((p) => p.id)
    const saved = run(31, steps[0]!.in?.some((p) => p.i === 31) ? RUN + 200 : RUN)
    const line = steps.some((p) => p.fold)
    await leaveAndBack(LIVE, -900, () => showParts([...older, ...before, asked, ...words, line ? fold(31, saved) : saved, { i: 90, id: true, h: 8000 }]))
    expect(topOf(RUN_SEL(31))).toBe(-900 - (saved.h! - RUN))
  })

  // Long words end the running turn's fold: its first calls are a shut fold above them, with the index of
  // the message, and he reads the calls under them. An earlier turn has a fold too.
  describe('running calls under long words, after a turn that has a fold', () => {
    const earlier: Part[] = [...rowsFrom(20, 26), fold(26), { i: 29, id: true }]
    const start = [...earlier, asked, fold(30), { id: 'm36', h: 700 }]
    const words: Part = { i: 36, id: true, h: 700 }
    const open = [fold(31), words, fold(37, run(37))]
    const shut = [fold(31), words, fold(37)]
    const answer: Part = { i: 90, id: true, h: 8000 }

    it('still running: to the pixel', async () => {
      await showParts([...start, live])
      await leaveAndBack(LIVE, -900, () => showParts([...older, ...start, live, { h: 200 }]))
      expect(topOf(LIVE)).toBe(-900)
    })

    // Its calls are in a fold of their own by now: one fold line more above them.
    it('the turn ended, its fold open: the same calls, a fold line lower', async () => {
      await showParts([...start, live])
      await leaveAndBack(LIVE, -900, () => showParts([...older, ...earlier, asked, ...open, answer]))
      expect(topOf(RUN_SEL(37))).toBe(-900 + ROW)
    })

    it('the turn ended and shut: the fold under the words, not the first one', async () => {
      await showParts([...start, live])
      await leaveAndBack(LIVE, -900, () => showParts([...older, ...earlier, asked, ...shut, answer]))
      expect(topOf(FOLD_SEL(37))).toBe(HEADER)
    })

    it('the turn ended and shut, and more turns came after it: still its fold', async () => {
      const roles = messages.map((m, i) => ({ ...m, role: [30, 91, 94].includes(i) ? 'user' : 'assistant' })) as SessionHistoryMessage[]
      await useRows(roles)
      await showParts([...start, live])
      await leaveAndBack(LIVE, -900, () => showParts([
        ...older, ...earlier, asked, ...shut, { i: 90, id: true },
        { i: 91, id: true }, fold(92), { i: 93, id: true }, { i: 94, id: true }, fold(95), { i: 96, id: true, h: 8000 },
      ]))
      expect(topOf(FOLD_SEL(37))).toBe(HEADER)
    })
  })
})
