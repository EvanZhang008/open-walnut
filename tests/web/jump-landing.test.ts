/**
 * A jump in a session chat has one owner from the press to the landing (jump-landing.ts): it ends with the message or the
 * passage where the jump puts it, and never moves the chat once the reader acted. 2026-12-27: the first press on an older
 * message, on a page just loaded, left the chat some 20,900 px from the row it had marked (whatever keeps a loading chat
 * at its end had not been told of the jump), and a key typed while the chat was on its way let it run on for 9,404 px;
 * a key made while the page was still busy with his press was taken for one made before it (9,428 px).
 * The chat's own part, in a browser: tests/e2e/browser/thread-jump-one-on-screen.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer'
import { pinBottomWhileLoading } from '../../web/src/components/sessions/load-bottom-pin'

/** What the page hears of every press and key, as the module listens to it from the start. */
const told: Record<string, (e: { isTrusted: boolean; timeStamp: number; target?: EventTarget; type?: string; pointerType?: string; detail?: number; repeat?: boolean; preventDefault?: () => void }) => void> = {}
vi.stubGlobal('window', { addEventListener: (type: string, f: (typeof told)[string]) => { told[type] = f } })
const { JUMP_QUIET_MS, passageBy, pressNumber, rowBy, startJump, tellJump } = await import('../../web/src/components/sessions/jump-landing')
vi.unstubAllGlobals()

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 100 })
/** What he is told when a jump cannot go there. */
const missing = vi.fn()
beforeEach(() => { missing.mockClear() })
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
  let drawn = true
  const el = box as unknown as HTMLElement
  Object.assign(box, { getClientRects: () => (drawn ? [{}] : []) })
  return { box: el, draw: (is: boolean) => { drawn = is }, writes, row: row as unknown as Element, aim: () => rowBy(el, row as unknown as Element) }
}
const scrollTo = (box: HTMLElement, top: number) => { box.scrollTop = top; box.dispatchEvent(new Event('scroll')) }

let page: EventTarget
beforeEach(() => {
  vi.useFakeTimers()
  told.click!({ isTrusted: true, timeStamp: performance.now() })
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

let frames: (() => void)[] = []
const frame = () => { for (const f of frames.splice(0)) f() }
beforeEach(() => { frames = []; vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f)) })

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
    startJump(box, () => false, missing).go(aim, 'smooth')
    startJump(box, () => false, missing).go(() => 5_000, 'auto')
    expect(writes).toEqual([{ top: LANDED, behavior: 'smooth' }, { top: 9_400, behavior: 'auto' }])
  })

  it('is over at once when its scroll is not smooth: what scrolls next stands', () => {
    const { box, writes, aim } = chat()
    const jump = startJump(box, () => false, missing)
    jump.go(aim, 'auto')
    expect(jump.wanted()).toBe(false)
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(10_000)
    expect(writes).toEqual([{ top: LANDED, behavior: 'auto' }])
  })

  it('goes the rest of the way once when its scroll was cut short', () => {
    const { box, writes, aim } = chat()
    startJump(box, () => false, missing).go(aim, 'smooth')
    scrollTo(box, 8_000)
    vi.advanceTimersByTime(JUMP_QUIET_MS - 1)
    scrollTo(box, 7_000)
    vi.advanceTimersByTime(JUMP_QUIET_MS - 1)
    expect(writes, 'not while it is on its way').toHaveLength(1)
    vi.advanceTimersByTime(1)
    frame(); frame(); frame()
    expect(writes.slice(1), 'its own scroll ended, then the rest').toEqual([{ top: 7_000, behavior: 'instant' }, { top: LANDED, behavior: 'instant' }])
    // It is over: what moves the chat later is not the jump's.
    scrollTo(box, 1_000)
    vi.advanceTimersByTime(10_000)
    frame()
    expect(writes).toHaveLength(3)
  })

  // 2026-12-27: a slow frame held the page up while the browser scrolled on without it: no scroll was heard of, and the way
  // it went came on top of what the jump wrote. The chat stood past the row by as much, up to its end.
  describe('while a slow frame hides the scroll still under way', () => {
    /** Quiet at 7,000, with the browser further on by `pieces`, told in the frames that come. */
    const held = (pieces: number[]) => {
      const c = chat()
      const jump = startJump(c.box, () => false, missing)
      jump.go(c.aim, 'smooth')
      scrollTo(c.box, 7_000)
      vi.advanceTimersByTime(JUMP_QUIET_MS)
      const next = () => { const by = pieces.shift(); if (by) scrollTo(c.box, c.box.scrollTop + by); frame() }
      return { ...c, jump, next }
    }

    it.each([[[-1_500]], [[-1_500, -400]], [[0, -1_500]], [[-1_500, 0, -400]]])('it ends at its aim, never past it (%j)', (pieces) => {
      const { box, writes, next } = held(pieces)
      for (let i = 0; i < 9; i += 1) next()
      expect(box.scrollTop).toBe(LANDED)
      expect(writes.at(-1)).toEqual({ top: LANDED, behavior: 'instant' })
      expect(frames).toEqual([])
    })

    it('a box that something else moves in every frame is let go', () => {
      const { box, jump, writes } = held([])
      box.scrollTo = ((to: { top: number }) => { writes.push(to); box.scrollTop = 7_000 }) as never
      for (let i = 0; i < 100 && frames.length; i += 1) frame()
      expect(frames).toEqual([])
      expect(jump.wanted()).toBe(false)
    })

    it('and an act of his meanwhile leaves the chat where it is', () => {
      const { box, jump, next } = held([-1_500])
      next()
      act(box, 'wheel')
      for (let i = 0; i < 9; i += 1) next()
      expect(jump.wanted()).toBe(false)
      expect(box.scrollTop).toBe(5_500)
    })
  })

  it.each([
    ['it landed', () => false, LANDED],
    ['the chat is placed by something else by then', () => true, 7_000],
  ] as const)('writes nothing more when %s', (_why, gone, top) => {
    const { box, writes, aim } = chat()
    startJump(box, gone, missing).go(aim, 'smooth')
    scrollTo(box, top)
    vi.advanceTimersByTime(10_000)
    expect(writes).toHaveLength(1)
  })
})

describe('any act of his ends it', () => {
  it.each(ACTS)('a %s on the %s stops the scroll under way where it is', (type, where) => {
    const { box, writes, aim } = chat()
    const jump = startJump(box, () => false, missing)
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
    const jump = startJump(box, () => false, missing)
    expect(jump.wanted()).toBe(true)
    act(where === 'box' ? box : page, type)
    expect(jump.wanted()).toBe(false)
    jump.go(aim, 'smooth')
    expect(writes).toEqual([])
  })

  /** `type` made at `at`, told now. */
  const late = (type: string, at: number) => { const e = new Event(type); Object.defineProperty(e, 'timeStamp', { value: at }); page.dispatchEvent(e) }

  it('counted from his press, not from when a busy page got to it: a key made in between ends it, one before it does not', () => {
    vi.advanceTimersByTime(1_000)
    const pressed = performance.now()
    vi.advanceTimersByTime(1_200)
    told.click!({ isTrusted: true, timeStamp: pressed })
    // A click the page makes itself says nothing of his press.
    told.click!({ isTrusted: false, timeStamp: performance.now() })
    const { box } = chat()
    const jump = startJump(box, () => false, missing)
    late('pointerdown', pressed - 80)
    late('keydown', pressed)
    expect(jump.wanted(), 'the press that asked for it, still being told').toBe(true)
    late('keydown', pressed + 450)
    expect(jump.wanted()).toBe(false)
  })
})

// 2026-12-27: a list that asks for a jump shuts on the first click, so the second of a double click fell on the chat and was
// taken for an act of his: Back stopped on its way, some 5,000 to 75,000 px short, 10 times of 10, and was gone from the list.
describe('the second click of the double click that asked for it', () => {
  const chatText = new EventTarget()
  /** An event of the mouse after the press that asked for the jump, on `target`, heard by the page first. */
  const mouse = (type: string, detail: number, target: EventTarget = chatText) => {
    const e = new Event(type, { cancelable: true })
    for (const [k, value] of Object.entries({ timeStamp: performance.now(), detail, target, pointerType: 'mouse' })) Object.defineProperty(e, k, { value })
    told[type]?.({ isTrusted: true, type, pointerType: 'mouse', timeStamp: performance.now(), target, detail, preventDefault: () => e.preventDefault() })
    page.dispatchEvent(e)
    return e
  }
  const onItsWay = () => {
    const back = new EventTarget()
    told.click!({ isTrusted: true, timeStamp: performance.now(), target: back })
    const c = chat()
    const jump = startJump(c.box, () => false, missing)
    jump.go(c.aim, 'smooth')
    scrollTo(c.box, 7_000)
    vi.advanceTimersByTime(20)
    return { ...c, jump, back }
  }

  it('is no act of his: the jump goes on, and what came under the pointer is not pressed', () => {
    const { jump, writes } = onItsWay()
    mouse('pointerdown', 0)
    expect(mouse('mousedown', 2).defaultPrevented, 'no word selected').toBe(true)
    vi.advanceTimersByTime(20)
    expect(mouse('click', 2).defaultPrevented).toBe(true)
    expect(jump.wanted()).toBe(true)
    expect(writes).toHaveLength(1)
    expect(mouse('click', 2).defaultPrevented, 'that one click only').toBe(false)
  })

  it('is not of what came under the pointer when the jump is there already either, until he presses anew', () => {
    const { jump, box } = onItsWay()
    scrollTo(box, LANDED)
    vi.advanceTimersByTime(JUMP_QUIET_MS)
    expect(jump.wanted(), 'there').toBe(false)
    mouse('pointerdown', 0)
    expect(mouse('mousedown', 2).defaultPrevented).toBe(true)
    expect(mouse('click', 2).defaultPrevented).toBe(true)
    mouse('pointerdown', 0)
    expect(mouse('mousedown', 1).defaultPrevented, 'a word of his own choosing').toBe(false)
    expect(mouse('mousedown', 2).defaultPrevented).toBe(false)
  })

  it('on what he pressed first it is that one\'s own to act on, and one press with the first', () => {
    const { jump, back } = onItsWay()
    const press = pressNumber()
    mouse('pointerdown', 0, back)
    expect(mouse('mousedown', 2, back).defaultPrevented).toBe(false)
    expect(mouse('click', 2, back).defaultPrevented).toBe(false)
    expect(jump.wanted()).toBe(true)
    mouse('mousedown', 3, back)
    expect(pressNumber(), 'two clicks, and three').toBe(press)
    mouse('mousedown', 1, back)
    expect(pressNumber(), 'pressed anew').toBe(press + 1)
    const now = { isTrusted: true, timeStamp: performance.now() }
    told.keydown!({ ...now, type: 'keydown' })
    expect(pressNumber(), 'a key').toBe(press + 2)
    told.keydown!({ ...now, type: 'keydown', repeat: true })
    expect(pressNumber(), 'the same key, held').toBe(press + 2)
    told.pointerdown!({ ...now, type: 'pointerdown', pointerType: 'touch' })
    expect(pressNumber(), 'a finger').toBe(press + 3)
  })

  it('a click that begins anew ends the jump, and so does a press the page is told of in no other way', () => {
    const anew = onItsWay()
    mouse('pointerdown', 0)
    expect(mouse('mousedown', 1).defaultPrevented).toBe(false)
    expect(anew.jump.wanted()).toBe(false)
    expect(anew.writes.slice(1)).toEqual([{ top: 7_000, behavior: 'instant' }])
    const prevented = onItsWay()
    mouse('pointerdown', 0)
    vi.advanceTimersByTime(1)
    expect(prevented.jump.wanted()).toBe(false)
  })
})

describe('a chat that is not drawn yet', () => {
  it('is gone to at once when it is, else in the frame that draws it, once', () => {
    const { box, draw } = chat(), go = vi.fn()
    startJump(box, () => false, missing).whenDrawn(go)
    expect(go).toHaveBeenCalledTimes(1)
    draw(false)
    startJump(box, () => false, missing).whenDrawn(go)
    frame(); frame()
    expect(go, 'a box that is not drawn cannot be scrolled').toHaveBeenCalledTimes(1)
    draw(true)
    frame(); frame()
    expect(go).toHaveBeenCalledTimes(2)
  })

  it('takes him nowhere once he acted while it came', () => {
    const { box, draw } = chat(), go = vi.fn()
    draw(false)
    const jump = startJump(box, () => false, missing)
    jump.whenDrawn(go)
    act(page, 'keydown')
    draw(true)
    frame()
    expect(go).not.toHaveBeenCalled()
    expect(jump.wanted()).toBe(false)
  })

  it('is let go when it never comes, and he is told', () => {
    const { box, draw } = chat(), go = vi.fn()
    draw(false)
    const jump = startJump(box, () => false, missing)
    jump.whenDrawn(go)
    for (let i = 0; i < 500 && frames.length; i += 1) frame()
    expect(frames, 'no frame asked for any more').toEqual([])
    expect(go).not.toHaveBeenCalled()
    expect(jump.wanted()).toBe(false)
    expect(missing.mock.calls).toEqual([['undrawn']])
  })

  // 2026-12-27: looked for once, two frames after it was asked for, a row drawn in the third was never gone to, and nothing was said.
  it('waits for a row for as long as the page takes to draw it, and says nothing', () => {
    const { box } = chat(), go = vi.fn()
    let row: string | null = null
    startJump(box, () => false, missing).when(() => row, go)
    for (let i = 0; i < 60; i += 1) frame()
    expect(go).not.toHaveBeenCalled()
    row = 'his message'
    frame(); frame()
    expect(go.mock.calls).toEqual([['his message']])
    expect(missing).not.toHaveBeenCalled()
  })

  it('a row that never comes: he is told, once, and what waited for the jump goes on', () => {
    const { box } = chat(), go = vi.fn(), instead = vi.fn()
    const jump = startJump(box, () => false, missing)
    jump.when(() => null, go, instead)
    for (let i = 0; i < 500 && frames.length; i += 1) frame()
    jump.miss('gone')
    expect(missing.mock.calls).toEqual([['undrawn']])
    expect(instead).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
  })

  it('he acts while it waits for a row: it is his own end, so nothing is said', () => {
    const { box } = chat(), instead = vi.fn()
    startJump(box, () => false, missing).when(() => null, vi.fn(), instead)
    act(page, 'keydown')
    frame(); frame()
    expect(instead).toHaveBeenCalledTimes(1)
    expect(missing).not.toHaveBeenCalled()
    expect(frames).toEqual([])
  })
})

describe('the end of the chat a jump starts from', () => {
  it('is no place he came to until the jump is where it goes', () => {
    const { box, aim } = chat()
    const jump = startJump(box, () => false, missing)
    expect(jump.onWay(), 'the box is not its own yet').toBe(false)
    jump.take()
    expect(jump.onWay()).toBe(true)
    jump.go(aim, 'smooth')
    expect(jump.onWay()).toBe(true)
    box.scrollTop = LANDED
    expect(jump.onWay()).toBe(false)
    box.scrollTop = 9_400
    jump.end()
    expect(jump.onWay()).toBe(false)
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
