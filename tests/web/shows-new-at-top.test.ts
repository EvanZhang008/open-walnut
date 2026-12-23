/**
 * A card that enters a list of threads above what he sees (web/src/components/org/
 * shows-new-at-top.ts, the one rule every view of these threads calls): at the very top with no
 * field being typed in it is drawn in view; once he scrolled, or while he types, nothing moves.
 * The browser side is tests/e2e/browser/thread-feed-stable-rules.spec.ts (R3, three cases).
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AT_TOP_PX, listTopOf, showsNewAtTop } from '../../web/src/components/org/shows-new-at-top'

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
    expect(hold).toMatch(/useScrollAnchor\([^\n]*topFree\(\) \? null : readCard[^\n]*, topFree\);/)
    for (const src of [feed, hold]) expect(src).not.toMatch(/scrollTop\s*(<=|===|<)\s*[01]\b/)
  })
})
