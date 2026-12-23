/**
 * A card that enters a list of threads above what he sees (web/src/components/org/
 * shows-new-at-top.ts, the one rule every view of these threads calls): at the very top with no
 * field being typed in it is drawn in view; once he scrolled, or while he types, nothing moves.
 * The browser side is tests/e2e/browser/thread-feed-stable-rules.spec.ts (R3, three cases).
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AT_TOP_PX, listTopOf, showsNewAtTop } from '../../web/src/components/org/shows-new-at-top'
import { aboveChanged } from '../../web/src/hooks/scroll-anchor-rows'
import { holdDictationAt, onDictationChange } from '../../web/src/utils/dictation-live'

describe('the rule (showsNewAtTop)', () => {
  it('at the very top, typing in no field: the new card is drawn in view', () => {
    expect(showsNewAtTop({ atTop: true, typing: false })).toBe(true)
  })
  it('scrolled down, or typing in a field: nothing moves (the top dot goes to it)', () => {
    expect(showsNewAtTop({ atTop: false, typing: false })).toBe(false)
    expect(showsNewAtTop({ atTop: true, typing: true })).toBe(false)
    expect(showsNewAtTop({ atTop: false, typing: true })).toBe(false)
  })
})

describe('where he is in a list (listTopOf)', () => {
  const g = globalThis as { getComputedStyle?: unknown }
  const was = g.getComputedStyle
  beforeEach(() => { g.getComputedStyle = (el: { overflowY?: string }) => ({ overflowY: el.overflowY ?? 'visible' }) })
  afterEach(() => { g.getComputedStyle = was })
  const field = { tagName: 'TEXTAREA' }
  const key = { tagName: 'BUTTON' }
  const list = (scrollTop: number, inside: unknown[] = []) => {
    const box = { overflowY: 'auto', scrollTop, parentElement: null }
    return { parentElement: box, contains: (el: unknown) => inside.includes(el) } as unknown as HTMLElement
  }
  const doc = (activeElement: unknown) => ({ activeElement }) as Pick<Document, 'activeElement'>

  it('the very top is the box at scroll 0, within a pixel', () => {
    expect(listTopOf(list(0), doc(null)).atTop).toBe(true)
    expect(listTopOf(list(AT_TOP_PX), doc(null)).atTop).toBe(true)
    expect(listTopOf(list(AT_TOP_PX + 1), doc(null)).atTop).toBe(false)
    expect(listTopOf(list(400), doc(null)).atTop).toBe(false)
  })
  it('a list in no scrolling box is at its top; no list is at none', () => {
    expect(listTopOf({ parentElement: null, contains: () => false } as unknown as HTMLElement, doc(null)).atTop).toBe(true)
    expect(listTopOf(null, doc(null))).toEqual({ atTop: false, typing: false })
  })
  it('dictating into a field of the list is typing, wherever the focus is; a dictation elsewhere, or one that ended, is not', () => {
    const mic = { tagName: 'DIV' }
    const here = list(0, [mic])
    const told: number[] = []
    const off = onDictationChange(() => told.push(1))
    expect(listTopOf(here, doc(null)).typing).toBe(false)
    const end = holdDictationAt(() => mic as unknown as Element)
    // Recording, or its words still arriving: the focus on nothing, or on a key outside the list.
    expect(listTopOf(here, doc(null)).typing).toBe(true)
    expect(listTopOf(here, doc(key)).typing).toBe(true)
    expect(showsNewAtTop(listTopOf(here, doc(null)))).toBe(false)
    // Another list (the mic key is not in it) is not being typed in.
    expect(listTopOf(list(0), doc(null)).typing).toBe(false)
    end()
    expect(listTopOf(here, doc(null)).typing).toBe(false)
    expect(showsNewAtTop(listTopOf(here, doc(null)))).toBe(true)
    // A mic key that left the page while its dictation ran names no field.
    const gone = holdDictationAt(() => null)
    expect(listTopOf(here, doc(null)).typing).toBe(false)
    gone()
    off()
    expect(told).toHaveLength(4)
  })
  it('the mic key says so while it records or its words still arrive, and the list draws its order again when it ends', () => {
    const micKey = fs.readFileSync(`${process.cwd()}/web/src/components/common/MicButton.tsx`, 'utf8')
    expect(micKey).toContain('useEffect(() => (busyNow ? holdDictationAt(() => wrapperRef.current) : undefined), [busyNow]);')
    expect(micKey).toContain('const busyNow = isRecording || isTranscribing;')
    expect(fs.readFileSync(`${process.cwd()}/web/src/components/org/kept-order.ts`, 'utf8')).toContain('const offDictation = onDictationChange(ask);')
  })
  it('typing: the focus in a field of the list; a key of it, or a field outside it, is not', () => {
    expect(listTopOf(list(0, [field]), doc(field)).typing).toBe(true)
    expect(listTopOf(list(0, [key]), doc(key)).typing).toBe(false)
    expect(listTopOf(list(0), doc(field)).typing).toBe(false)
    expect(listTopOf(list(0), doc(null)).typing).toBe(false)
  })
})

describe('both walls of the Threads list read the one rule', () => {
  const read = (f: string) => fs.readFileSync(`${process.cwd()}/web/src/${f}`, 'utf8')
  it('the feed (where a card lands) and the scroll keeper (what holds) call it, and none reads the box\'s top itself', () => {
    const feed = read('components/org/useFeedHold.ts')
    const hold = read('components/org/useThreadsHold.ts')
    expect(feed).toContain("at === 'above' && (top ??= showsNewAtTopIn(root))")
    expect(hold).toContain('const topFree = () => stable && showsNewAtTopIn(rootRef.current)')
    expect(hold).toMatch(/useScrollAnchor\([^\n]*\(\) => readCard\(rootRef\.current, pointer\.current\)[^\n]*, topFree\);/)
    for (const src of [feed, hold]) expect(src).not.toMatch(/scrollTop\s*(<=|===|<)\s*[01]\b/)
  })
})

describe('what the keeper lets in at the very top: a change in which rows stand above the held row, or in their order (aboveChanged)', () => {
  it('a card entered above it, or came from below it: let in', () => {
    expect(aboveChanged(['a', 'b'], ['n', 'a', 'b'])).toBe(true)
    expect(aboveChanged([], ['n'])).toBe(true)
    expect(aboveChanged(['a'], ['a', 'c'])).toBe(true)
  })
  it('a card placed again above it (the list taking its true order): let in', () => {
    expect(aboveChanged(['a', 'b', 'c'], ['c', 'a', 'b'])).toBe(true)
  })
  it('the same rows in the same order, whatever their size (a card written live, a fold of its own): held', () => {
    expect(aboveChanged(['a', 'b'], ['a', 'b'])).toBe(false)
    expect(aboveChanged([], [])).toBe(false)
  })
  it('a row above that only left: held, as a close above always was', () => {
    expect(aboveChanged(['a', 'b', 'c'], ['a', 'c'])).toBe(false)
  })
  it('the keeper asks only while the list may show new things at its top, and reads the pointer\'s row as ever', () => {
    const keeper = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(keeper).toContain('const letIn = !!held && !!place && !!held.above && topFreeRef.current?.() === true && aboveChanged(held.above, rowsAbove(box, rowsRef.current, place.el, rowKeyRef.current));')
    expect(keeper).toContain('if (held && place && !letIn) {')
    expect(keeper).toContain('pickAnchor(box, rowsRef.current, anchor.current?.el ?? null, reading, stillRef.current, look())')
  })
})
