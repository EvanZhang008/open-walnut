/**
 * A copy of a card that left, shrunk to its one line while it stays (leave-motion-stay.ts holdInStay, D2
 * of 2026-12-11), is held so its line is in view and what he read stays still:
 *  - its top in view: its top held (1440 and 800 px);
 *  - its top cut by the list's top edge (a card taller than a phone's view, read at its foot): its bottom
 *    where the card's bottom was, the rows below it unmoved (2026-12-11, 390 px: the top held out of
 *    sight left the list's view empty);
 *  - and the list's motion tells the keeper the moment the copy shrinks, so the engine's clamp of the
 *    box's scroll is put back, never read as his scroll (800 px: the copy and the card above moved 138 px).
 *  - in a box no keeper holds (the new Threads screen's old cards: the put back not taken), the close
 *    motion holds the line in view itself by the same rule, once (2026-12-12, round 17 finding B).
 * The browser walks are the every-press news case (tests/e2e/browser/thread-list-every-press-stays.spec.ts)
 * and the old cards' moved-out cases (tests/e2e/browser/thread-request-view-old-cards.spec.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { cutReadTop, hisSince, putBackEvent, shrunkCopyTop } from '../../web/src/hooks/scroll-anchor'
import { holdShrunkLine, lineFrom } from '../../web/src/components/org/leave-scroll'
import { blankComments } from '../helpers/source-literals'

describe('a copy that shrank to its line holds the edge he sees', () => {
  it('its top in view: the top is held', () => {
    expect(shrunkCopyTop(83, 250, 48)).toBe(83)
    expect(shrunkCopyTop(0, 250, 48)).toBe(0)
  })

  it('its top cut by the top edge: its bottom stays where the card ended', () => {
    // 390 px: the card 329 px tall, its top 130 px above the view; the line 48 px.
    expect(shrunkCopyTop(-130, 329, 48)).toBe(151)
  })

  it('the card showed less than the line: the line at the view\'s top edge, whole', () => {
    expect(shrunkCopyTop(-300, 320, 48)).toBe(0)
  })

  it('cut by both edges (the card taller than the view): the line at the view\'s bottom edge, never below it', () => {
    // 800 px (r14): the view 197 px tall, the card's top 120 px above it and its bottom 120 px below.
    expect(shrunkCopyTop(-120, 437, 48, 197)).toBe(149)
    // Its bottom inside the view: held where the card ended, as before.
    expect(shrunkCopyTop(-130, 329, 48, 400)).toBe(151)
  })

  it('no height read, or no shrink: the top as held', () => {
    expect(shrunkCopyTop(-130, undefined, 48)).toBe(-130)
    expect(shrunkCopyTop(-130, 329, 329)).toBe(-130)
    expect(shrunkCopyTop(-130, 100, 140)).toBe(-130)
  })

  it('the keeper reads it for a held copy only, and the list\'s motion tells the keeper when its copy shrinks', () => {
    const hook = blankComments(fs.readFileSync('web/src/hooks/useScrollAnchor.ts', 'utf8'))
    expect(hook).toMatch(/const copyHeld = \(held: Anchor, place: \{ el: Element \}\) => place\.el === held\.el && !place\.el\.matches\(rowsRef\.current\)/)
    expect(hook).toMatch(/const now = place\.el\.getBoundingClientRect\(\)\.height;\s*const at = copyHeld\(held, place\) \? shrunkCopyTop\(place\.top, held\.height, now, box\.clientHeight\)/)
    // The row he reads, cut there, holds its seen edge by its own rule (cutReadTop); any other row its top.
    expect(hook).toMatch(/: held\.read && place\.el === held\.el \? cutReadTop\(place\.top, held\.height, now, box\.clientHeight, hisSince\(held, input\.current\)\) : place\.top;/)
    // The same test holds the copy through its own shrink with nothing of his read (the node's move, r13).
    expect(hook).toMatch(/\(kept && copyHeld\(held, place\)\)/)
    const motion = blankComments(fs.readFileSync('web/src/components/org/leave-motion.ts', 'utf8'))
    const stay = motion.slice(motion.indexOf('function stay('), motion.indexOf('function begin('))
    expect(stay).toMatch(/stayInPlace\(g, went,[\s\S]*\}\);\s*putBackTold\(\[g\]\);\s*\}/)
  })

  it('a box no keeper holds: the motion holds the line by the same rule in the box that scrolls, and leaves a line in view as it is', () => {
    const boxOf = (scrollTop: number, parent: HTMLElement | null = null) => ({ getBoundingClientRect: () => ({ top: 100 }), clientTop: 0, clientHeight: 300, scrollHeight: 2000, scrollTop, querySelectorAll: () => [], parentElement: parent }) as unknown as HTMLElement
    const lineAt = (b: HTMLElement, top: number) => ({ getBoundingClientRect: () => ({ top: 100 + top - (b.scrollTop - 500), height: 48 }) }) as unknown as HTMLElement
    // 800 px (r17): the card's top 130 px above the view, 329 px tall; its line would sit above the view.
    const cut = boxOf(500)
    holdShrunkLine(lineAt(cut, -130), { box: cut, top: -130, height: 329 })
    expect(cut.scrollTop, 'the line\'s bottom where the card ended (151 px down the view)').toBe(500 - 130 - 151)
    // In view already: nothing moves.
    const seen = boxOf(500)
    holdShrunkLine(lineAt(seen, 40), { box: seen, top: 40, height: 329 })
    expect(seen.scrollTop).toBe(500)
    // The motion's box only clips sideways (its overflow-y reads auto, it never scrolls): the box above it is read.
    const clips = { ...boxOf(0, cut), scrollHeight: 300 } as unknown as HTMLElement
    const getCS = globalThis.getComputedStyle
    globalThis.getComputedStyle = (() => ({ overflowY: 'auto' })) as unknown as typeof getComputedStyle
    try { expect(lineFrom(clips, lineAt(cut, 0)).box).toBe(cut) } finally { globalThis.getComputedStyle = getCS }
  })

  it('the shrink took its box\'s own overflow away: the line is still read in that box, never the box above it', () => {
    // The side panel's list a little taller than its view, the moved card most of it: once its line is
    // all that is left, the list fits, and a walk up would read the line against the panel's body (N1).
    const outer = { getBoundingClientRect: () => ({ top: -200 }), clientTop: 0, clientHeight: 600, scrollHeight: 3000, scrollTop: 0, querySelectorAll: () => [], parentElement: null } as unknown as HTMLElement
    const list = { getBoundingClientRect: () => ({ top: 100 }), clientTop: 0, clientHeight: 300, scrollHeight: 300, scrollTop: 40, querySelectorAll: () => [], parentElement: outer } as unknown as HTMLElement
    const line = { getBoundingClientRect: () => ({ top: 140, height: 48 }) } as unknown as HTMLElement
    const getCS = globalThis.getComputedStyle
    globalThis.getComputedStyle = (() => ({ overflowY: 'auto' })) as unknown as typeof getComputedStyle
    try { holdShrunkLine(line, { box: list, top: 40, height: 329 }) } finally { globalThis.getComputedStyle = getCS }
    expect(list.scrollTop, 'the line 40 px down its own list\'s view: in view, nothing written').toBe(40)
  })

  it('a keeper takes the put back, and the motion holds the line only where none did', () => {
    expect(putBackEvent(false).cancelable, 'the keeper can take it').toBe(true)
    const motion = blankComments(fs.readFileSync('web/src/components/org/leave-motion.ts', 'utf8'))
    expect(motion).toMatch(/holdShrunkLines\(gs, !b\.dispatchEvent\(putBackEvent\(/)
    const scroll = blankComments(fs.readFileSync('web/src/components/org/leave-scroll.ts', 'utf8'))
    expect(scroll).toMatch(/if \(!taken && g\.state === 'stay' && g\.shrunk\) holdShrunkLine\(g\.wrap \?\? g\.el, g\.shrunk\); g\.shrunk = null;/)
    const hook = blankComments(fs.readFileSync('web/src/hooks/useScrollAnchor.ts', 'utf8'))
    expect(hook).toMatch(/const onPutBack = \(e: Event\) => \{ e\.preventDefault\(\); keep\(/)
  })
})

describe('the row he reads, cut by the top edge, holds the edge he sees when news changes its height', () => {
  it('cut at its top, its foot in view: news drawn into it goes upward, its bottom holds', () => {
    // 390 px (2026-12-12): the card 329 px tall, its top 130 px above a 400 px view; news grew it 40 px.
    expect(cutReadTop(-130, 329, 369, 400, false)).toBe(-170)
    // Shorter by news: its bottom holds, its top comes down.
    expect(cutReadTop(-130, 329, 289, 400, false)).toBe(-90)
  })

  it('its top in view, cut by both edges, no height read or no change: its top as held', () => {
    expect(cutReadTop(20, 329, 369, 400, false)).toBe(20)
    expect(cutReadTop(-130, 600, 640, 400, false), 'its bottom below the view: no edge of it is seen').toBe(-130)
    expect(cutReadTop(-130, undefined, 369, 400, false)).toBe(-130)
    expect(cutReadTop(-130, 329, 329.2, 400, false)).toBe(-130)
  })

  it('a change his own input made (what he opened inside it): its top holds, the opening where he pressed', () => {
    expect(cutReadTop(-130, 329, 369, 400, true)).toBe(-130)
    expect(hisSince({ at: 10 }, { at: 12, down: false })).toBe(true)
    expect(hisSince({ at: 10 }, { at: 5, down: true }), 'a pointer held down').toBe(true)
    expect(hisSince({ at: 10 }, { at: 5, down: false })).toBe(false)
  })
})
