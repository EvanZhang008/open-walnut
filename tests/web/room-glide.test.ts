/**
 * The rows' glide to their place after the keeper's room at the top went (web/src/hooks/room-glide.ts;
 * the ackhold4 review, item 1, 2026-12-05): a new glide that replaces one still playing starts where
 * the rows are drawn now, the old one's offset left carried into it, so two releases within a
 * glide's time (about 0.3 s) never jump. A glide here is a fake of the Web Animations API whose
 * translate follows its clock in a straight line; the rows are linkedom elements.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { document } = parseHTML('<!doctype html><html><body></body></html>')

/** A glide's clock and its translate, from its two keyframes (`0 <px>px` to `0 0`), in a straight line. */
class FakeGlide {
  currentTime = 0
  playState: 'running' | 'finished' = 'running'
  readonly effect: { target: Element; getComputedTiming: () => { endTime: number } }
  constructor(readonly el: Element, readonly from: number, readonly ms: number) {
    this.effect = { target: el, getComputedTiming: () => ({ endTime: ms }) }
  }
  offset(): number { return this.playState === 'finished' ? 0 : this.from * (1 - Math.min(1, Number(this.currentTime) / this.ms)) }
  finish(): void { this.currentTime = this.ms; this.playState = 'finished' }
}
const playing = new Map<Element, FakeGlide>()
const yOf = (frames: Keyframe[]) => Number(String(frames[0]!.translate).split(' ')[1]!.replace('px', ''))

function rows(n: number): HTMLElement {
  const box = document.createElement('div')
  for (let i = 0; i < n; i++) {
    const el = document.createElement('div') as unknown as HTMLElement & { animate: unknown }
    el.getClientRects = (() => [{ top: 0 }]) as unknown as HTMLElement['getClientRects']
    el.animate = (frames: Keyframe[], o: KeyframeAnimationOptions) => {
      const g = new FakeGlide(el, yOf(frames), Number(o.duration))
      playing.set(el, g)
      return g
    }
    box.appendChild(el)
  }
  document.body.appendChild(box)
  return box
}
const drawnAt = (el: Element) => playing.get(el)?.offset() ?? 0

let glide: typeof import('../../web/src/hooks/room-glide')
const realStyle = (globalThis as { getComputedStyle?: unknown }).getComputedStyle
const realHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement
beforeAll(async () => {
  // The drawn translate of a row, as the browser's computed style gives it while a glide plays.
  ;(globalThis as { getComputedStyle?: unknown }).getComputedStyle = (el: Element) => ({ translate: drawnAt(el) ? `0px ${drawnAt(el)}px` : 'none' })
  ;(globalThis as { HTMLElement?: unknown }).HTMLElement = document.defaultView!.HTMLElement
  glide = await import('../../web/src/hooks/room-glide')
})
afterAll(() => {
  ;(globalThis as { getComputedStyle?: unknown }).getComputedStyle = realStyle
  ;(globalThis as { HTMLElement?: unknown }).HTMLElement = realHTMLElement
})

describe('a glide that replaces one still playing', () => {
  it('starts where the rows are drawn: the old offset left plus the new shift, the old one ended', () => {
    const box = rows(3)
    const first = glide.glideRows(box, 100) as unknown as FakeGlide[]
    expect(first).toHaveLength(3)
    // Half way: the rows are drawn 50 px below their place.
    for (const g of first) g.currentTime = g.ms / 2
    const kids = Array.from(box.children)
    expect(kids.map(drawnAt)).toEqual([50, 50, 50])
    expect(glide.glideLeft(first as unknown as Animation[])).toBe(50)
    // A second release moves their place 40 px up: they glide from 90 px, where they are drawn.
    const next = glide.glideOn(first as unknown as Animation[], box, 40) as unknown as FakeGlide[]
    expect(first.every((g) => g.playState === 'finished'), 'the old glides ended').toBe(true)
    expect(next.map((g) => g.from)).toEqual([90, 90, 90])
    expect(kids.map(drawnAt), 'no jump: drawn where they were, 50 px + the 40 px the place moved').toEqual([90, 90, 90])
  })

  it('with none playing it starts from the shift alone', () => {
    const box = rows(2)
    const done = glide.glideRows(box, 60) as unknown as FakeGlide[]
    for (const g of done) g.finish()
    expect(glide.glideLeft(done as unknown as Animation[])).toBe(0)
    expect((glide.glideOn(done as unknown as Animation[], box, 30) as unknown as FakeGlide[]).map((g) => g.from)).toEqual([30, 30])
    expect((glide.glideOn([], box, -24) as unknown as FakeGlide[]).map((g) => g.from)).toEqual([-24, -24])
  })

  it('a row the commit took away is not read: the offset comes from one still in the page', () => {
    const box = rows(3)
    const first = glide.glideRows(box, 80) as unknown as FakeGlide[]
    for (const g of first) g.currentTime = g.ms / 4
    box.firstElementChild!.remove()
    expect(glide.glideLeft(first as unknown as Animation[])).toBe(60)
  })
})
