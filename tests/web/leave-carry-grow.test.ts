/**
 * Two rules that keep the list still under him while a close holds it, since the one fade (2026-12-07)
 * starts every close at his press (thread-close-keeps-copies.spec.ts (g) and (j) are the proof in a browser):
 *  - a copy is never carried by another close's motion (web/src/components/org/leave-carry.ts): the close
 *    that moves the row it was pauses where it is drawn until the copy leaves the flow;
 *  - a card above the one he reads that changes its height while a close holds the box is taken by the
 *    scroll (web/src/components/org/leave-grow.ts growthAbove, cardRead).
 * On a DOM (linkedom, no layout); animations are stand-ins with a play state.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

let grow: typeof import('../../web/src/components/org/leave-grow')
let carry: typeof import('../../web/src/components/org/leave-carry')
let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let doc: Document

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  // linkedom's Node has no position constants: the two a browser's has that the rules read.
  g.Node = Object.assign(dom.Node, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 })
  doc = dom.document as unknown as Document
  grow = await import('../../web/src/components/org/leave-grow')
  carry = await import('../../web/src/components/org/leave-carry')
  parts = await import('../../web/src/components/org/leave-motion-parts')
})

/** A list of cards named `names`, as the lists draw them (CARD_ROWS). */
function list(names: string[]): Record<string, HTMLElement> & { root: HTMLElement } {
  const root = doc.createElement('div')
  const out: Record<string, HTMLElement> = {}
  for (const n of names) {
    const c = doc.createElement('div')
    c.dataset.testid = 'org-thread'
    c.dataset.threadId = `th-${n}`
    root.appendChild(c)
    out[n] = c
  }
  doc.body.appendChild(root)
  return Object.assign(out, { root })
}

describe('a card above the one he reads that changes its height is taken by the scroll', () => {
  it('counts the cards before the one he reads, never it or the cards after it', () => {
    const l = list(['up', 'grow', 'reader', 'down'])
    const by = grow.growthAbove([
      { el: l.grow, was: 332.4375, now: 432.4375 },
      { el: l.up, was: 300, now: 280 },
      { el: l.reader, was: 379, now: 400 },
      { el: l.down, was: 332, now: 500 },
    ], l.reader)
    expect(by).toBeCloseTo(80, 5)
  })

  it('leaves out what the close changes itself: a card hidden or shown, a keeper\'s part of a pixel, a card inside a changed one', () => {
    const l = list(['shown', 'hidden', 'part', 'outer', 'reader'])
    const inner = doc.createElement('div')
    l.outer.appendChild(inner)
    expect(grow.growthAbove([
      { el: l.shown, was: 0, now: 320 },
      { el: l.hidden, was: 320, now: 0 },
      { el: l.part, was: 332.4375, now: 332 },
      { el: l.outer, was: 300, now: 340 },
      { el: inner, was: 100, now: 140 },
    ], l.reader)).toBe(40)
  })

  it('holds nothing with no card read', () => {
    const l = list(['grow', 'reader'])
    expect(grow.growthAbove([{ el: l.grow, was: 300, now: 400 }], null)).toBe(0)
  })

  it('at the very top with no card under his pointer, nothing is held (he looks at the start of the list)', () => {
    const l = list(['a', 'b'])
    const box = doc.createElement('div')
    Object.defineProperty(box, 'scrollTop', { value: 0 })
    expect(grow.cardRead(l.root, box, [l.a, l.b])).toBeNull()
  })
})

/** A stand-in animation: a play state that pause, play and cancel change. */
function anim(state: AnimationPlayState = 'running'): Animation {
  const a = { playState: state, pause() { a.playState = 'paused' }, play() { a.playState = 'running' }, cancel() { a.playState = 'idle' } }
  return a as unknown as Animation
}
type G = Parameters<typeof carry.carrierOf>[2] extends Iterable<infer X> ? X : never
const ghost = (el: HTMLElement, slides: Animation[], state = 'out'): G => ({ el, wrap: null, slides, state } as unknown as G)

describe('a copy is never carried by another close\'s motion', () => {
  it('the close moving the row (or a box around it) is its carrier; a close that ended, or one moving other rows, is not', () => {
    const l = list(['first', 'second', 'other'])
    const wait = anim()
    parts.slides.set(l.first, wait)
    const lower = ghost(l.second, [wait])
    expect(carry.carrierOf(l.first, l.root, [lower])).toBe(lower)
    expect(carry.carrierOf(l.other, l.root, [lower])).toBeNull()
    expect(carry.carrierOf(l.first, l.root, [ghost(l.second, [wait], 'done')])).toBeNull()
    const inner = doc.createElement('div')
    l.first.appendChild(inner)
    expect(carry.carrierOf(inner, l.root, [lower]), 'a box around it moves').toBe(lower)
    parts.slides.delete(l.first)
  })

  it('pauses that close where it is drawn until the copy leaves the flow; what a later close took on stays as that close left it', () => {
    const l = list(['up', 'first', 'second'])
    const upWait = anim()
    const firstWait = anim()
    const ended = anim('finished')
    parts.slides.set(l.up, upWait)
    parts.slides.set(l.first, firstWait)
    const lower = ghost(l.second, [upWait, firstWait, ended])
    const upper = ghost(l.first, [], 'fade')
    carry.holdCarrier(upper, l.root, [lower, upper])
    expect([upWait.playState, firstWait.playState, ended.playState]).toEqual(['paused', 'paused', 'finished'])
    // The copy's own close takes the row above on (closeUp's stopSlide cancels its wait).
    upWait.cancel()
    carry.letCarrierGo(upper)
    expect([upWait.playState, firstWait.playState, ended.playState]).toEqual(['idle', 'running', 'finished'])
    carry.letCarrierGo(upper)
    expect(firstWait.playState, 'once').toBe('running')
  })

  it('a card that leaves while no other close moves it pauses nothing', () => {
    const l = list(['a', 'b'])
    const glide = anim()
    const other = ghost(l.b, [glide])
    carry.holdCarrier(ghost(l.a, [], 'fade'), l.root, [other])
    expect(glide.playState).toBe('running')
  })
})

describe('the one leave runs both rules on every surface', () => {
  it('leave-motion.ts holds the carrier as a close begins, lets it go as the copy leaves the flow and at its end, and watches growth while it holds the box', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../web/src/components/org/leave-motion.ts'), 'utf8')
    const body = (name: string) => src.slice(src.indexOf(`function ${name}(`), src.indexOf('\n  }\n', src.indexOf(`function ${name}(`)))
    expect(body('begin')).toContain('holdCarrier(g, root, ghosts)')
    expect(body('collapse')).toContain('letCarrierGo(g)')
    expect(body('collapse')).toContain('keepPlaceAgainstGrowth(')
    expect(body('finish')).toContain('letCarrierGo(g)')
    expect(body('finish')).toContain('growth.stop()')
    expect(body('stop')).toContain('growth?.stop()')
  })
})
