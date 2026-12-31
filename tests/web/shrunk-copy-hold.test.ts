/**
 * A copy of a card that left, shrunk to its one line while it stays (leave-motion-stay.ts holdInStay, D2
 * of 2026-12-11), is held so its line is in view and what he read stays still:
 *  - its top in view: its top held (1440 and 800 px);
 *  - its top cut by the list's top edge (a card taller than a phone's view, read at its foot): its bottom
 *    where the card's bottom was, the rows below it unmoved (2026-12-11, 390 px: the top held out of
 *    sight left the list's view empty);
 *  - and the list's motion tells the keeper the moment the copy shrinks, so the engine's clamp of the
 *    box's scroll is put back, never read as his scroll (800 px: the copy and the card above moved 138 px).
 *  - in a box no keeper holds (the put back not taken), the close
 *    motion holds the line in view itself by the same rule, once (2026-12-12, round 17 finding B).
 * The browser walk is the every-press news case (tests/e2e/browser/thread-list-every-press-stays.spec.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { cutReadTop, heldPartIndex, hisSince, putBackEvent, shrunkCopyTop } from '../../web/src/hooks/scroll-anchor'
import { THREAD_CARD_PARTS } from '../../web/src/components/org/useThreadsHold'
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
    expect(hook).toMatch(/const copyHeld = \(held: Anchor, place: \{ el: Element \}\) => place\.el === held\.el && !held\.line && !place\.el\.matches\(rowsRef\.current\)/)
    expect(hook).toMatch(/const now = place\.el\.getBoundingClientRect\(\)\.height;\s*const at = copyHeld\(held, place\) \? shrunkCopyTop\(place\.top, held\.height, now, box\.clientHeight\)/)
    // The row he reads, cut there, holds its seen edge by its own rule (cutReadTop), the part of it he looks at first; any other row its top.
    // The part is read with the box's view: one the box pins at its bottom is not read while the row ends below it (partSeen).
    expect(hook).toMatch(/: \(held\.read \|\| held\.foot !== undefined\) && place\.el === held\.el \? cutReadTop\(place\.top, held\.height, now, box\.clientHeight, hisStill\(held\), partSeen\(held, box\.getBoundingClientRect\(\)\.top, box\.clientHeight\)\) : place\.top;/)
    // His own doing: input of his since the row was read, or an act of his still being laid out on no part of a row (scroll-anchor-changes.ts hisActKeep).
    expect(hook).toMatch(/const hisStill = \(held: Anchor\): boolean => \{\s*const box = attached\.current\?\.box;\s*return hisActKeep\(hisSince\(held, input\.current\) && !\(box && rewraps\(box\)\), !!acts\.current\?\.act\(\), pressed\.current\.length\);\s*\};/)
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

// 2026-12-13 (the task owner's rule): a card he reads, cut by the list's top edge, holds the part of it he
// looks at. thread-reply-stays.spec.ts at 1280 px: the decision box he replied in mid-view, the card's top
// 884 px above the view; the answer drew that box anew (one box with his words and the answer, the card's
// question line above), so the card keeps its top. The every-press news case at 390 px: news took away the
// field he pressed in, in the card's foot, so its bottom holds.
describe('the part of a card cut by the top edge that holds', () => {
  // A 1299 px view; the card from -884 to 1285; its decision box (and the field in it) mid-view.
  const card = { top: -884, bottom: 1285 }
  const earlier = { top: -835, bottom: -51 }
  const decision = { top: -43, bottom: 1206 }
  const field = { top: 1081, bottom: 1197 }
  it('is the part his last press was in while any of it is in view, the innermost', () => {
    expect(heldPartIndex([earlier, { ...decision, pressed: true }, { ...field, pressed: true }], card.top, card.bottom, 1299)).toBe(2)
    expect(heldPartIndex([earlier, { ...decision, pressed: true }, field], card.top, card.bottom, 1299)).toBe(1)
  })
  it('else the part at the middle of what is in view of the card: a press out of view, or none', () => {
    // The middle of 0..1285 is 642.5: the decision box, not the field.
    expect(heldPartIndex([{ ...earlier, pressed: true }, decision, field], card.top, card.bottom, 1299)).toBe(1)
    expect(heldPartIndex([earlier, decision, field], card.top, card.bottom, 1299)).toBe(1)
    // 390 px: the view 271 px, the card from -130 to 199; the field he pressed in from 40 to 190, the middle 99.5 in it.
    expect(heldPartIndex([{ top: -24, bottom: 24 }, { top: 40, bottom: 190 }], -130, 199, 271)).toBe(1)
    // No part at the middle (the card's head, a gap): the part nearest it, never the card's top (review of
    // rsfix2, medium 2); none only when the card has no part with a height.
    expect(heldPartIndex([{ top: -24, bottom: 24 }], -130, 199, 271)).toBe(0)
    expect(heldPartIndex([{ top: 30, bottom: 30 }], -130, 199, 271)).toBe(-1)
  })
  it('the middle in the gap between two parts: the nearer of them holds, so news above moves nothing in view', () => {
    // The 390 px every-press news case scrolled so the middle (99.5) falls in the 6 px gap between two entries,
    // the field and Send under them: the entry below it, 2.5 px off, is nearer than the one above, 3.5 px off.
    const parts = [{ top: -124, bottom: 96 }, { top: 102, bottom: 130 }, { top: 136, bottom: 190 }]
    expect(heldPartIndex(parts, -130, 199, 271)).toBe(1)
    // 40 px of news drawn above it: that entry moved 40 px in the card, the card goes up 40 px and the
    // field and Send under it stay (the card's top held dropped them 40 px).
    expect(cutReadTop(-130, 329, 369, 271, false, { moved: 40, foot: false })).toBe(-170)
    // On the card's head line (above every part, the card's bottom in view at 60, the middle 30): the first
    // part below it, the innermost of those as near (an entry and the field starting on its top line).
    expect(heldPartIndex([{ top: 36, bottom: 56 }, { top: 36, bottom: 50 }], -130, 60, 271)).toBe(1)
  })
  it('holds to the pixel what grew above or below it; gone, the edge it was tied to', () => {
    // Drawn under the box he looks at: the box did not move in the card, the card keeps its top.
    expect(cutReadTop(-884, 2169, 2222, 1299, false, { moved: 0, foot: false })).toBe(-884)
    // Drawn above it, 26 px: the card goes up 26 px and the box stays; cut by both edges the same.
    expect(cutReadTop(-884, 2169, 2222, 1299, false, { moved: 26, foot: false })).toBe(-910)
    expect(cutReadTop(-130, 600, 640, 400, false, { moved: 0, foot: false })).toBe(-130)
    // Gone (drawn anew): out of the card's foot its top holds (1280 px), in its foot its bottom (390 px, 40 px of news).
    expect(cutReadTop(-884, 2169, 2222, 1299, false, { moved: undefined, foot: false })).toBe(-884)
    expect(cutReadTop(-130, 329, 369, 400, false, { moved: undefined, foot: true })).toBe(-170)
    // Its height the same while the part moved in it (a line above it shrank, one below grew): the part
    // still holds (review of rsfix2, minor 2: the card's top held).
    expect(cutReadTop(-884, 2169, 2169, 1299, false, { moved: 26, foot: false })).toBe(-910)
    // Parts not known (any other list): its bottom, as before; his own input since the mark: its top, whatever moved.
    expect(cutReadTop(-130, 329, 369, 400, false)).toBe(-170)
    expect(cutReadTop(-130, 329, 369, 400, true, { moved: 40, foot: false })).toBe(-130)
  })
  it('the Threads lists give the keeper the parts of a card: its boxes, the messages of a Request and its fields', () => {
    expect(THREAD_CARD_PARTS).toBe('[data-testid="org-thread-entry"], [data-testid="org-request-response"], .org-request-top, [data-testid="reply-composer"]')
    const hold = fs.readFileSync(`${process.cwd()}/web/src/components/org/useThreadsHold.ts`, 'utf8')
    expect(hold).toContain('stable, THREAD_CARD_PARTS, topFree, stable ? THREAD_GROUP_HEADS : undefined, () => viewOf(rootRef.current!));')
  })
})
