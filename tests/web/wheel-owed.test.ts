/**
 * A wheel's scroll that WebKit brings late is still the reader's (web/src/components/sessions/wheel-owed.ts).
 *
 * 2026-12-16, WebKit trace of tests/e2e/browser/session-reading-place.spec.ts on a busy host: the
 * page heard a 600 px wheel and got the box's scroll for it 2.3 s later, past the second
 * useReadingPlace gave his input, so his place was not kept and Main came back to the place before
 * his wheel. The browser flow is that spec; this is the rule, and the pin that the reading place
 * asks it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { WHEEL_OWED_MS, wheelAsks, wheelOwed, wheelPx } from '../../web/src/components/sessions/wheel-owed'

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

  it('a wheel asks the box for no more than its room, and for nothing when a scroller inside takes it', () => {
    type Node = { scrollHeight: number; clientHeight: number; scrollTop: number; parentElement: Node | null }
    const box = { scrollHeight: 5000, clientHeight: 800, scrollTop: 4000, parentElement: null, contains: () => true } as Node & { contains: () => boolean }
    const row: Node = { scrollHeight: 60, clientHeight: 60, scrollTop: 0, parentElement: box }
    const code: Node = { scrollHeight: 900, clientHeight: 300, scrollTop: 0, parentElement: row }
    const asks = (target: Node, deltaY: number, overflow = 'auto') =>
      wheelAsks(box as unknown as HTMLElement, { deltaY, deltaMode: 0, target: target as unknown as EventTarget }, () => overflow)
    expect(asks(row, 600), 'down: 200 px of room left').toBe(200)
    expect(asks(row, -600)).toBe(-600)
    expect(asks(code, 600), 'the code block takes it').toBe(0)
    expect(asks(code, -600), 'the code block is at its top: the box takes it').toBe(-600)
    expect(asks(code, 600, 'hidden'), 'a box that only clips takes no wheel').toBe(200)
    box.scrollTop = 4200
    expect(asks(row, 600), 'at its end').toBe(0)
  })

  it('lines and pages count as px', () => {
    expect(wheelPx({ deltaY: 120, deltaMode: 0 }, 800)).toBe(120)
    expect(wheelPx({ deltaY: 3, deltaMode: 1 }, 800)).toBe(120)
    expect(wheelPx({ deltaY: -1, deltaMode: 2 }, 800)).toBe(-800)
  })

  it('the reading place asks it for every scroll, and tells it every wheel on the box', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/useReadingPlace.ts'), 'utf-8')
    expect(src).toMatch(/if \(e\.type === 'wheel'\) owed\.asked\(wheelAsks\(el, e as WheelEvent\), inputAt\);/)
    expect(src).toMatch(/if \(e\.type === 'pointerdown' \|\| e\.type === 'keydown'\) \{ runDir = 0; owed\.clear\(\); \}/)
    expect(src).toMatch(/const fromWheel = owed\.takes\(by, t, shownAt\.current\);/)
    expect(src).toMatch(/\|\| fromWheel;/)
    // A fling goes on from his late scroll: the momentum window counts from it.
    expect(src).toMatch(/if \(fromWheel\) boxInputAt = t;/)
  })
})
