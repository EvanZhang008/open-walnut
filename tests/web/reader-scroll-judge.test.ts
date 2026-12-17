/**
 * Was this scroll of a chat box the reader's (web/src/components/sessions/reader-scroll-judge.ts)?
 * The rule the reading place records by, run on timelines of its own.
 *
 * 2026-12-16, WebKit trace of tests/e2e/browser/session-reading-place.spec.ts on a busy host: the
 * page heard a 600 px wheel and got the box's scroll for it 2.3 s later, past the second the rule
 * gave his input, so his place was not kept and Main came back to the place before his wheel.
 * 2026-11-25: a fling that coasted past INPUT_SCROLL_MS was kept where the second ran out, mid-way.
 * 2026-12-17 review: a coast counted from such a late scroll took any move the same way for 3 s,
 * so a layout clamp seconds later was saved as his place. The browser flows are that spec and
 * session-reader-split.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  INPUT_SCROLL_MS, MOMENTUM_MAX_MS, WHEEL_OWED_MS, readerScrollJudge, wheelAsks, wheelOwed, wheelPx,
  type ReaderInput,
} from '../../web/src/components/sessions/reader-scroll-judge'

/** A judge seated at `top`, with helpers that feed it a page shown at 0. */
function box(top = 4000, width = 800) {
  const j = readerScrollJudge()
  j.seat(top)
  let at = top
  const wheel = (when: number, asks: number) => j.input({ type: 'wheel', at: when, width, asks })
  const press = (when: number, type: ReaderInput['type'] = 'pointerdown') => j.input({ type, at: when, width })
  /** The box moved `by` px at `when`: his? */
  const scroll = (when: number, by: number, w = width) => { at += by; return j.scrolled(at, when, w, 0) }
  return { j, wheel, press, scroll }
}

describe('the scroll his wheel asked for is his, however late it comes', () => {
  it('a late scroll the wheel\'s way, up to what it asked, is his', () => {
    const owed = wheelOwed()
    owed.asked(600, 1000)
    owed.asked(100, 1100)
    expect(owed.takes(600, 3300, 0), 'the first part, 2.3 s late').toBe(true)
    expect(owed.takes(100, 4900, 0), 'the rest').toBe(true)
    expect(owed.takes(10, 5000, 0), 'nothing is owed any more').toBe(false)
  })

  it('a scroll the other way, past what was asked, or too late, is not', () => {
    const back = wheelOwed()
    back.asked(-300, 1000)
    expect(back.takes(120, 1500, 0), 'the other way').toBe(false)
    const past = wheelOwed()
    past.asked(300, 1000)
    expect(past.takes(900, 1500, 0), 'more than the wheel asked').toBe(false)
    expect(past.takes(100, 1600, 0), 'and nothing is owed after it').toBe(false)
    const late = wheelOwed()
    late.asked(300, 1000)
    expect(late.takes(300, 1000 + WHEEL_OWED_MS, 0)).toBe(false)
  })

  it('a wheel before the page now shown was shown is another page\'s', () => {
    const owed = wheelOwed()
    owed.asked(300, 1000)
    expect(owed.takes(300, 1500, 1200)).toBe(false)
  })

  it('a wheel the other way starts over', () => {
    const owed = wheelOwed()
    owed.asked(300, 1000)
    owed.asked(-200, 1100)
    expect(owed.takes(100, 1500, 0)).toBe(false)
    expect(owed.takes(-200, 1600, 0)).toBe(true)
  })

  it('a press or a key ends what is owed: what scrolls next is its doing', () => {
    const owed = wheelOwed()
    owed.asked(300, 1000)
    owed.clear()
    expect(owed.takes(300, 1500, 0)).toBe(false)
  })
})

describe('what a wheel asks of the box', () => {
  type Node = { scrollHeight: number; clientHeight: number; scrollTop: number; parentElement: Node | null }
  const box = { scrollHeight: 5000, clientHeight: 800, scrollTop: 4000, parentElement: null, contains: () => true } as Node & { contains: () => boolean }
  const row: Node = { scrollHeight: 60, clientHeight: 60, scrollTop: 0, parentElement: box }
  const code: Node = { scrollHeight: 900, clientHeight: 300, scrollTop: 0, parentElement: row }
  const asks = (target: Node, deltaY: number, { overflow = 'auto', ctrlKey = false } = {}) =>
    wheelAsks(box as unknown as HTMLElement, { deltaY, deltaMode: 0, ctrlKey, target: target as unknown as EventTarget }, () => overflow)

  it('no more than its room, and nothing when a scroller inside takes it', () => {
    box.scrollTop = 4000
    expect(asks(row, 600), 'down: 200 px of room left').toBe(200)
    expect(asks(row, -600)).toBe(-600)
    expect(asks(code, 600), 'the code block takes it').toBe(0)
    expect(asks(code, -600), 'the code block is at its top: the box takes it').toBe(-600)
    expect(asks(code, 600, { overflow: 'hidden' }), 'a box that only clips takes no wheel').toBe(200)
    box.scrollTop = 4200
    expect(asks(row, 600), 'at its end').toBe(0)
  })

  it('nothing for a pinch or a zoom, or a sideways wheel', () => {
    box.scrollTop = 4000
    expect(asks(row, -600, { ctrlKey: true })).toBe(0)
    expect(asks(row, 0)).toBe(0)
  })

  it('lines and pages count as px', () => {
    expect(wheelPx({ deltaY: 120, deltaMode: 0 }, 800)).toBe(120)
    expect(wheelPx({ deltaY: 3, deltaMode: 1 }, 800)).toBe(120)
    expect(wheelPx({ deltaY: -1, deltaMode: 2 }, 800)).toBe(-800)
  })
})

describe('a scroll of the box is his only by the rule', () => {
  it('within the second after his input, and not after it with nothing owed', () => {
    const b = box()
    b.press(1000)
    expect(b.scroll(1000 + INPUT_SCROLL_MS - 1, -50)).toBe(true)
    expect(b.scroll(1000 + INPUT_SCROLL_MS + 500, -50), 'a layout move, later').toBe(false)
  })

  it('his wheel\'s scroll 2.3 s late is his (the 2026-12-16 trace)', () => {
    const b = box()
    b.wheel(1000, -600)
    expect(b.scroll(3300, -600)).toBe(true)
  })

  it('a fling coasts his way for MOMENTUM_MAX_MS after his wheel, any size, and stops at a turn or a press', () => {
    const b = box()
    b.wheel(1000, -120)
    expect(b.scroll(1100, -120)).toBe(true)
    expect(b.scroll(2500, -40)).toBe(true)
    expect(b.scroll(3900, -60), 'still inside the window').toBe(true)
    expect(b.scroll(1100 + MOMENTUM_MAX_MS + 10, -6), 'past it (counted from his wheel\'s scroll, 100 ms after it)').toBe(false)
    const turn = box()
    turn.wheel(1000, -120)
    turn.scroll(1100, -120)
    expect(turn.scroll(2200, 30), 'the other way, past the second after his wheel').toBe(false)
    const press = box()
    press.wheel(1000, -120)
    press.scroll(1100, -120)
    press.press(1200)
    expect(press.scroll(2300, -30), 'after a press: the press\'s doing').toBe(false)
  })

  it('a press starts no coast: past its second, a move his way is not his', () => {
    const b = box()
    b.press(1000)
    expect(b.scroll(1500, -50)).toBe(true)
    expect(b.scroll(2100, -50)).toBe(false)
  })

  it('a fling that coasts on from his wheel\'s late scroll is his, past the wheel\'s 3 s', () => {
    const b = box()
    b.wheel(1000, -120)
    expect(b.scroll(3000, -120), 'the wheel\'s scroll, 2 s late').toBe(true)
    // The spec's coast: 6 px a frame for 1.8 s after the wheel landed.
    let all = true
    for (let t = 3016; t <= 4800; t += 16) all &&= b.scroll(t, -6)
    expect(all, 'every part of the coast').toBe(true)
  })

  it('a coast after a late scroll that WebKit eased out in shrinking parts is his', () => {
    const b = box()
    b.wheel(1000, -120)
    // The wheel's scroll comes 2 s late, in parts that ease out to a pixel.
    expect([b.scroll(3000, -70), b.scroll(3016, -35), b.scroll(3032, -12), b.scroll(3048, -2), b.scroll(3064, -1)]).toEqual([true, true, true, true, true])
    let all = true
    for (let t = 3080; t <= 4900; t += 16) all &&= b.scroll(t, -6)
    expect(all, 'the 6 px coast that follows').toBe(true)
  })

  it('after a late scroll, a jump the same way is no coast: a layout clamp seconds later is not his (the 8 s chain)', () => {
    const b = box(4000)
    // Wheel up near the end; its scroll comes 2 s late; then the turn ends and the streaming row
    // shrinks by 300 px, which clamps the box up by as much, past the 3 s after the wheel (inside
    // them, any move his way is his momentum, as it always was).
    b.wheel(1000, -100)
    expect(b.scroll(3000, -100)).toBe(true)
    expect(b.scroll(4500, -300), 'the clamp, 3.5 s after the wheel').toBe(false)
    const chain = box(4000)
    chain.wheel(1000, -100)
    chain.scroll(5900, -100)
    expect(chain.scroll(8800, -300), 'nearly 8 s after the wheel').toBe(false)
  })

  it('another width, a typed key, a page shown since: not his', () => {
    const w = box()
    w.wheel(1000, -100)
    expect(w.scroll(1100, -100, 640), 'the box narrowed').toBe(false)
    const typed = box()
    typed.j.input({ type: 'keydown', at: 1000, width: 800, typing: true })
    expect(typed.scroll(1100, -40), 'a key in the composer is no input of his').toBe(false)
    const shown = readerScrollJudge()
    shown.seat(4000)
    shown.input({ type: 'wheel', at: 1000, width: 800, asks: -100 })
    expect(shown.scrolled(3900, 1100, 800, 1050), 'his wheel was on the page before').toBe(false)
  })
})

describe('the reading place records by the judge', () => {
  it('feeds it every input and scroll of the box, and a press in the box ends his run', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/useReadingPlace.ts'), 'utf-8')
    expect(src).toMatch(/const judge = readerScrollJudge\(\);/)
    expect(src).toMatch(/asks: e\.type === 'wheel' \? wheelAsks\(el, e as WheelEvent\) : 0,/)
    expect(src).toMatch(/if \(!judge\.scrolled\(el\.scrollTop, performance\.now\(\), el\.clientWidth, shownAt\.current\)\) \{/)
    expect(src).toMatch(/const now = \(\) => \{ judge\.endRun\(\);/)
    expect(src).toMatch(/for \(const t of BOX_INPUTS\) el\.addEventListener\(t, onInput/)
    expect(src).toMatch(/for \(const t of PAGE_INPUTS\) document\.addEventListener\(t, onInput/)
    expect(src, 'the rule lives in reader-scroll-judge.ts only').not.toMatch(/runDir|boxInputAt|INPUT_SCROLL_MS|MOMENTUM_MAX_MS/)
  })
})
