/** A notice that comes or goes above a list scrolls the list by its height, so nothing he reads moves (web/src/hooks/useHeldInWindow.ts). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { heldShift, holdPays, payWindowShift } from '../../web/src/hooks/useHeldInWindow'
import { keepAt, placeInList } from '../../web/src/hooks/scroll-jump'

const at = (top: number, height: number, width = 900) => ({ top, height, width })

describe('how far a list scrolls for its new place', () => {
  it('by what a notice above it took, and back when it goes', () => {
    expect(heldShift(at(80, 700), at(130, 650))).toBe(50)
    expect(heldShift(at(130, 650), at(80, 700))).toBe(-50)
  })
  it('not at all when its end moved, the pane was sized or moved whole, or it is not drawn', () => {
    expect(heldShift(at(80, 700), at(80, 600))).toBe(0)
    expect(heldShift(at(80, 700), at(180, 700))).toBe(0)
    expect(heldShift(at(80, 700), at(180, 650))).toBe(0)
    expect(heldShift(at(80, 700), at(130, 650, 600))).toBe(0)
    expect(heldShift(at(0, 0, 0), at(130, 650))).toBe(0)
    expect(heldShift(at(130, 650), at(0, 0))).toBe(0)
  })
})

describe('the hold of a box asked to pay before its observer runs', () => {
  it('does nothing for a box nothing holds, runs the hold\'s own step while it holds, and nothing again once it ends', () => {
    const box = {} as Element
    let paid = 0
    payWindowShift(box)
    const end = holdPays(box, () => { paid++ })
    payWindowShift(box)
    expect(paid).toBe(1)
    end()
    payWindowShift(box)
    expect(paid).toBe(1)
  })
  it('is not ended by an older hold of the same box', () => {
    const box = {} as Element
    let paid = ''
    const old = holdPays(box, () => { paid += 'old' })
    holdPays(box, () => { paid += 'new' })
    old()
    payWindowShift(box)
    expect(paid).toBe('new')
  })
})

describe('keepAt, as a notice over the list comes or goes too', () => {
  /** A list whose top is at `y.box` in the window, and a line `y.line` px down in what it scrolls. `pay`: useHeldInWindow's own step, run after layout. */
  const made = () => {
    vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'auto', scrollPaddingTop: '0px' }))
    const y = { box: 129, line: 900 }
    const box = { scrollTop: 600, scrollHeight: 4000, clientHeight: 600, parentElement: null, dispatchEvent: () => true, getBoundingClientRect: () => ({ top: y.box }) } as unknown as HTMLElement
    const line = { parentElement: box, getBoundingClientRect: () => ({ top: y.box + y.line - box.scrollTop }) } as unknown as Element
    let paid = y.box
    return { y, line, pay: () => { box.scrollTop += y.box - paid; paid = y.box }, shows: () => y.box + y.line - box.scrollTop }
  }
  afterEach(() => { vi.unstubAllGlobals() })
  for (const [when, first] of [['in the same commit', false], ['in a commit before it in the same frame, not paid for yet as the place is read', true]] as const) {
    it(`${when}: the notice is made up for once`, () => {
      for (const by of [-35, 50]) {
        const l = made(), stood = l.shows()
        if (first) l.y.box += by
        const was = placeInList(l.line)
        if (!first) l.y.box += by
        // A head 20 px taller above the line.
        l.y.line += 20
        keepAt(l.line, was)
        l.pay()
        expect(l.shows()).toBe(stood)
      }
    })
  }
  it('held to how far it may go, it stops short of that by less than a pixel, never past it: the browser rounds a scroll to whole pixels', () => {
    for (const may of [64.8, 65.2, 0.4]) {
      const l = made(), was = placeInList(l.line), stood = l.shows()
      l.y.line += 98
      keepAt(l.line, was, () => may)
      const went = stood + 98 - l.shows()
      expect([Number.isInteger(went), went <= may, went > may - 1]).toEqual([true, true, true])
    }
  })
  it('counts what goes with the keeper as it lets go: its room over the rows, which at the very top of the list no scroll gives back', () => {
    for (const from of [0, 1, 600]) {
      const l = made(), box = l.line.parentElement as unknown as { scrollTop: number; dispatchEvent: () => boolean }
      let room = 2
      l.y.line += room
      box.scrollTop = from
      // The list's keeper (useScrollAnchor.ts onJump): its room goes, and the list up by as much, as far as it can.
      box.dispatchEvent = () => { l.y.line -= room; box.scrollTop = Math.max(0, box.scrollTop - room); room = 0; return true }
      const was = placeInList(l.line), stood = l.shows()
      l.y.line += 142
      keepAt(l.line, was)
      expect([from, l.shows()]).toEqual([from, stood])
    }
  })
  it('puts the line back at the place given for it', () => {
    const l = made(), was = placeInList(l.line, 300)
    l.y.line += 200
    keepAt(l.line, was)
    expect(l.shows()).toBe(300)
  })
})
