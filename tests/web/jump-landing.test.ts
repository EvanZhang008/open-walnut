/**
 * A jump to a row of a session chat ends with the row where the jump puts it (jump-landing.ts), and never moves the
 * chat once the reader acted. 2026-12-27: the first press on an older message, on a page just loaded, left the chat
 * some 20,900 px from the row it had marked: whatever keeps a loading chat at its end had not been told of the jump.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JUMP_QUIET_MS, jumpShortBy, startJump, tellJump } from '../../web/src/components/sessions/jump-landing'
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer'

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 100 })

/** A chat 600 px tall with 10,000 px of rows, and one row of 100 px at 5,000. */
function chat() {
  const box = Object.assign(new EventTarget(), {
    scrollTop: 9_400, scrollHeight: 10_000, clientHeight: 600,
    getBoundingClientRect: () => rect(0, 600),
  })
  const scrolled = vi.fn(() => { box.scrollTop = 4_750 })
  const row = { getBoundingClientRect: () => rect(5_000 - box.scrollTop, 100), scrollIntoView: scrolled }
  return { box: box as unknown as HTMLElement, row: row as unknown as Element, scrolled }
}
const scrollTo = (box: HTMLElement, top: number) => { box.scrollTop = top; box.dispatchEvent(new Event('scroll')) }

describe('a jump until its row has landed', () => {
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
    const e = new Event(type)
    Object.defineProperty(e, 'timeStamp', { value: performance.now() + 1_000 })
    on.dispatchEvent(e)
  }

  it('tells the box, by the event every keeper of its end hears', () => {
    const { box } = chat(), heard = vi.fn()
    box.addEventListener(READER_SCROLL_EVENT, heard)
    tellJump(box)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('says how far the row still is, as far as the box can go', () => {
    const { box, row } = chat()
    expect(jumpShortBy(box, row)).toBe(4_750 - 9_400)
    box.scrollTop = 4_750
    expect(jumpShortBy(box, row)).toBe(0)
  })

  it('goes to the row once when its scroll was cut short on the way', () => {
    const { box, row, scrolled } = chat()
    startJump(box, () => false).scrolling(() => row)
    scrollTo(box, 8_000)
    vi.advanceTimersByTime(JUMP_QUIET_MS - 1)
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(JUMP_QUIET_MS - 1)
    expect(scrolled, 'not while it is on its way').not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(scrolled).toHaveBeenCalledTimes(1)
    // It is over: what moves the chat later is not the jump's.
    scrollTo(box, 1_000)
    vi.advanceTimersByTime(10_000)
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when the row landed, or the chat is placed by something else by then', () => {
    const landed = chat()
    startJump(landed.box, () => false).scrolling(() => landed.row)
    scrollTo(landed.box, 4_750)
    vi.advanceTimersByTime(10_000)
    expect(landed.scrolled).not.toHaveBeenCalled()
    const away = chat()
    startJump(away.box, () => true).scrolling(() => away.row)
    vi.advanceTimersByTime(10_000)
    expect(away.scrolled).not.toHaveBeenCalled()
  })

  it.each([['wheel', 'box'], ['touchstart', 'box'], ['pointerdown', 'page'], ['keydown', 'page']] as const)('a %s on the %s ends it', (type, where) => {
    const { box, row, scrolled } = chat()
    const jump = startJump(box, () => false)
    jump.scrolling(() => row)
    act(where === 'box' ? box : page, type)
    expect(jump.wanted()).toBe(false)
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(10_000)
    expect(scrolled).not.toHaveBeenCalled()
  })
})

describe('whatever keeps a chat at its end is told of a jump', () => {
  const src = (f: string) => readFileSync(join(__dirname, '../../web/src/components/sessions', f), 'utf8')
  const chatSrc = src('SessionChatHistory.tsx')

  it('the box is taken for it: the event every keeper hears, and the forced follow of a first load', () => {
    const take = chatSrc.slice(chatSrc.indexOf('const takeBoxForJump = '), chatSrc.indexOf('const beginJump = '))
    expect(take).toContain('tellJump(el)')
    expect(take).toContain('readerTookOver.current = true')
    expect(take).toContain('isAtBottom.current = false')
  })

  it('at the press and again as it scrolls, in both ways a jump is made', () => {
    const place = chatSrc.slice(chatSrc.indexOf('const jumpToPlace = '), chatSrc.indexOf('const jumpToRow = '))
    const row = chatSrc.slice(chatSrc.indexOf('const jumpToRow = '), chatSrc.indexOf("addEventListener('expand-to-message'"))
    for (const [jump, scroll] of [[place, 'target.scrollIntoView('], [row, 'flashChatRow(']] as const) {
      const began = jump.indexOf('beginJump(el)'), taken = jump.lastIndexOf('takeBoxForJump(el)')
      expect(began).toBeGreaterThan(-1)
      expect(taken).toBeGreaterThan(began)
      expect(jump.indexOf(scroll)).toBeGreaterThan(taken)
    }
  })

  it('the load pin and the chase to the end of a box laid out anew both hear it', () => {
    for (const f of ['load-bottom-pin.ts', 'useLineAnchor.ts']) expect(src(f), f).toContain('addEventListener(READER_SCROLL_EVENT,')
  })
})
