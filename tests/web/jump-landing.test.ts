/**
 * A jump in a session chat has one owner from the press to the landing (jump-landing.ts): it ends with the message or the
 * passage where the jump puts it, and never moves the chat once the reader acted. 2026-12-27: the first press on an older
 * message, on a page just loaded, left the chat some 20,900 px from the row it had marked (whatever keeps a loading chat
 * at its end had not been told of the jump), and a key typed while the chat was on its way let it run on for 9,404 px.
 * The chat's own part, in a browser: tests/e2e/browser/thread-jump-one-on-screen.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JUMP_QUIET_MS, passageBy, rowBy, startJump, tellJump } from '../../web/src/components/sessions/jump-landing'
import { pinBottomWhileLoading } from '../../web/src/components/sessions/load-bottom-pin'
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer'

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 100 })
/** Where the chat stands with its row in the middle. */
const LANDED = 4_750

/** A chat 600 px tall with 10,000 px of rows, at its end, and one row of 100 px at 5,000. A smooth scroll only starts. */
function chat() {
  const writes: { top: number; behavior?: string }[] = []
  const box = Object.assign(new EventTarget(), {
    closest: () => null, querySelectorAll: () => [],
    scrollTop: 9_400, scrollHeight: 10_000, clientHeight: 600,
    getBoundingClientRect: () => rect(0, 600),
    scrollTo: (to: { top: number; behavior?: string }) => { writes.push(to); if (to.behavior !== 'smooth') box.scrollTop = to.top },
  })
  const row = { getBoundingClientRect: () => rect(5_000 - box.scrollTop, 100) }
  const el = box as unknown as HTMLElement
  return { box: el, writes, row: row as unknown as Element, aim: () => rowBy(el, row as unknown as Element) }
}
const scrollTo = (box: HTMLElement, top: number) => { box.scrollTop = top; box.dispatchEvent(new Event('scroll')) }

let page: EventTarget
beforeEach(() => {
  vi.useFakeTimers()
  page = new EventTarget()
  vi.stubGlobal('document', page)
  vi.stubGlobal('getComputedStyle', () => ({ scrollPaddingTop: '0px', scrollPaddingBottom: '0px' }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
/** An input after the press that asked for the jump. */
const act = (on: EventTarget, type: string) => {
  vi.advanceTimersByTime(1)
  const e = new Event(type)
  Object.defineProperty(e, 'timeStamp', { value: performance.now() })
  on.dispatchEvent(e)
}
const ACTS = [['wheel', 'box'], ['touchstart', 'box'], ['pointerdown', 'page'], ['keydown', 'page']] as const

describe('a jump until it has landed', () => {
  it('says how far a row and a passage still are, and that one not drawn is nowhere', () => {
    const { box, row } = chat()
    expect(rowBy(box, row)).toBe(LANDED - 9_400)
    expect(passageBy(box, rect(500, 100))).toBe(250)
    expect(passageBy(box, { ...rect(0, 0), width: 0 })).toBeNull()
    expect(passageBy(box, null)).toBeNull()
  })

  it('scrolls the box to its aim, as far as the box can go', () => {
    const { box, writes, aim } = chat()
    startJump(box, () => false).go(aim, 'smooth')
    startJump(box, () => false).go(() => 5_000, 'auto')
    expect(writes).toEqual([{ top: LANDED, behavior: 'smooth' }, { top: 9_400, behavior: 'auto' }])
  })

  it('is over at once when its scroll is not smooth: what scrolls next stands', () => {
    const { box, writes, aim } = chat()
    const jump = startJump(box, () => false)
    jump.go(aim, 'auto')
    expect(jump.wanted()).toBe(false)
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(10_000)
    expect(writes).toEqual([{ top: LANDED, behavior: 'auto' }])
  })

  it('goes the rest of the way once when its scroll was cut short', () => {
    const { box, writes, aim } = chat()
    startJump(box, () => false).go(aim, 'smooth')
    scrollTo(box, 8_000)
    vi.advanceTimersByTime(JUMP_QUIET_MS - 1)
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(JUMP_QUIET_MS - 1)
    expect(writes, 'not while it is on its way').toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(writes.slice(1)).toEqual([{ top: LANDED, behavior: 'instant' }])
    // It is over: what moves the chat later is not the jump's.
    scrollTo(box, 1_000)
    vi.advanceTimersByTime(10_000)
    expect(writes).toHaveLength(2)
  })

  it.each([
    ['it landed', () => false, false, LANDED],
    ['the chat is placed by something else by then', () => true, false, 7_000],
    ['it went back to an offset, which no row keeps', () => false, true, 7_000],
  ] as const)('writes nothing more when %s', (_why, gone, once, top) => {
    const { box, writes, aim } = chat()
    startJump(box, gone).go(aim, 'smooth', once)
    scrollTo(box, top)
    vi.advanceTimersByTime(10_000)
    expect(writes).toHaveLength(1)
  })
})

describe('any act of his ends it', () => {
  it.each(ACTS)('a %s on the %s stops the scroll under way where it is', (type, where) => {
    const { box, writes, aim } = chat()
    const jump = startJump(box, () => false)
    jump.go(aim, 'smooth')
    scrollTo(box, 7_000)
    act(where === 'box' ? box : page, type)
    expect(writes.slice(1)).toEqual([{ top: 7_000, behavior: 'instant' }])
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(10_000)
    expect(writes, 'and it is not finished later').toHaveLength(2)
    expect(jump.wanted()).toBe(false)
  })

  it.each(ACTS)('a %s on the %s while its rows still load: they take him nowhere, and nothing is written', (type, where) => {
    const { box, writes, aim } = chat()
    const jump = startJump(box, () => false)
    expect(jump.wanted()).toBe(true)
    act(where === 'box' ? box : page, type)
    expect(jump.wanted()).toBe(false)
    jump.go(aim, 'smooth')
    expect(writes).toEqual([])
  })

  it('not the press that asked for it, still being told', () => {
    vi.advanceTimersByTime(100)
    const { box } = chat()
    const press = new Event('pointerdown')
    Object.defineProperty(press, 'timeStamp', { value: performance.now() - 5 })
    const jump = startJump(box, () => false)
    page.dispatchEvent(press)
    expect(jump.wanted()).toBe(true)
  })
})

describe('whatever keeps a chat at its end is told of a jump', () => {
  it('by the event every keeper of its end hears', () => {
    const { box } = chat(), heard = vi.fn()
    box.addEventListener(READER_SCROLL_EVENT, heard)
    tellJump(box)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('the pin of a chat still loading lets the box go', () => {
    const frames: (() => void)[] = []
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const { box } = chat()
    const draw = () => { for (const f of frames.splice(0)) f() }
    const stop = pinBottomWhileLoading({ box: () => box, over: () => false, held: () => false, selecting: () => false, loading: () => true, pinned: () => {}, tookOver: () => {} })
    box.scrollTop = 100
    draw()
    const pinned = box.scrollTop
    expect(pinned, 'it pins until then').toBeGreaterThan(100)
    tellJump(box)
    box.scrollTop = LANDED
    draw()
    draw()
    expect(box.scrollTop).toBe(LANDED)
    stop()
  })
})
