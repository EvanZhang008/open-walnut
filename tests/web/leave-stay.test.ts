/**
 * The scroll keeper's release waits in a box while a copy holds in it (web/src/components/org/leave-scroll.ts
 * stayBox, SCROLL_STAY_ATTR), and never for good: a count an end never took back heals once no copy is
 * left in the box (healStay, called as a close ends and as its list stops), and a copy handed to the next
 * list (handoff, then take) is counted again before the mark goes, so no release runs in between.
 * On a DOM (linkedom); the frame callbacks are run by the test.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

let mod: typeof import('../../web/src/components/org/leave-scroll')
let doc: Document
let frames: Array<() => void> = []
const nextFrame = () => { const now = frames; frames = []; for (const f of now) f() }
const STAY = 'data-scroll-stay'
const REPICK = 'walnut-scroll-repick'

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  doc = dom.document as unknown as Document
  g.Event = (dom.window as unknown as Record<string, unknown>).Event
  g.requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length }
  mod = await import('../../web/src/components/org/leave-scroll')
})
beforeEach(() => { frames = [] })

function boxWith(copies: number): { box: HTMLElement; repicks: () => number } {
  const box = doc.createElement('div')
  for (let i = 0; i < copies; i++) { const c = doc.createElement('li'); c.setAttribute('data-testid', 'thread-leaving'); box.appendChild(c) }
  doc.body.appendChild(box)
  let n = 0
  box.addEventListener(REPICK, () => { n++ })
  return { box, repicks: () => n }
}

describe('the release waits while a copy holds, never for good', () => {
  it('counts two closes: the mark goes a frame after the last one ends, with one repick', () => {
    const { box, repicks } = boxWith(2)
    mod.stayBox(box)
    mod.stayBox(box)
    mod.unstayBox(box)
    nextFrame()
    expect(box.hasAttribute(STAY), 'one close still holds').toBe(true)
    mod.unstayBox(box)
    expect(box.hasAttribute(STAY), 'a frame on, not at once').toBe(true)
    nextFrame()
    expect(box.hasAttribute(STAY)).toBe(false)
    expect(repicks()).toBe(1)
  })

  it('heals a count an end never took back once no copy is left in the box', () => {
    const { box, repicks } = boxWith(1)
    mod.stayBox(box)
    mod.stayBox(box)
    mod.unstayBox(box)
    mod.healStay(box)
    nextFrame()
    expect(box.hasAttribute(STAY), 'a copy still in the box: it waits').toBe(true)
    box.querySelector('[data-testid="thread-leaving"]')!.remove()
    mod.healStay(box)
    nextFrame()
    expect(box.hasAttribute(STAY), 'no copy left: the count left above zero goes').toBe(false)
    expect(repicks()).toBe(1)
    // And the box counts afresh from there.
    mod.stayBox(box)
    expect(box.hasAttribute(STAY)).toBe(true)
    mod.unstayBox(box)
    nextFrame()
    expect(box.hasAttribute(STAY)).toBe(false)
  })

  it('a copy handed to the next list is counted again before the mark goes: no release in between', () => {
    const { box, repicks } = boxWith(1)
    mod.stayBox(box)
    mod.unstayBox(box)
    mod.stayBox(box)
    nextFrame()
    expect(box.hasAttribute(STAY)).toBe(true)
    expect(repicks(), 'no repick in the handoff').toBe(0)
    mod.unstayBox(box)
    nextFrame()
    expect(box.hasAttribute(STAY)).toBe(false)
    expect(repicks()).toBe(1)
  })

  it('a box that never held a copy is left alone', () => {
    const { box, repicks } = boxWith(0)
    mod.healStay(box)
    mod.healStay(null)
    mod.unstayBox(box)
    nextFrame()
    expect(box.hasAttribute(STAY)).toBe(false)
    expect(repicks()).toBe(0)
  })
})
