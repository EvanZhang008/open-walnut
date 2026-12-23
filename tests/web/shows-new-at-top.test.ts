/**
 * A card that enters a list of threads above what he sees (web/src/components/org/
 * shows-new-at-top.ts, the one rule every view of these threads calls): at the very top with no
 * field being typed in it is drawn in view; once he scrolled, or while he types, nothing moves.
 * The browser side is tests/e2e/browser/thread-feed-stable-rules.spec.ts (R3, three cases); the
 * rule's hook on real inputs is tests/web/shows-new-at-top-inputs.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AT_TOP_PX, freeAtTop, listTopOf, showsNewAtTop, writingOver } from '../../web/src/components/org/shows-new-at-top'
import { roomAfterLetIn } from '../../web/src/hooks/scroll-anchor'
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
  it('the mic key says so from his press on it (the mic still opening), while it records and while its words still arrive', () => {
    const micKey = fs.readFileSync(`${process.cwd()}/web/src/components/common/MicButton.tsx`, 'utf8')
    expect(micKey).toContain('const busyNow = isRecording || isTranscribing;')
    // The seconds between his press and the first sound are a dictation too: a card drawn above then pushed his field away.
    expect(micKey).toContain('const dictating = busyNow || micOpening;')
    expect(micKey).toContain('useEffect(() => (dictating ? holdDictationAt(() => wrapperRef.current) : undefined), [dictating]);')
  })
  it('typing: the focus in a field of the list; a key of it, or a field outside it, is not', () => {
    expect(listTopOf(list(0, [field]), doc(field)).typing).toBe(true)
    expect(listTopOf(list(0, [key]), doc(key)).typing).toBe(false)
    expect(listTopOf(list(0), doc(field)).typing).toBe(false)
    expect(listTopOf(list(0), doc(null)).typing).toBe(false)
  })
})

describe('his writing lasts until the input that left the field has ended, and no longer (writingOver, freeAtTop)', () => {
  it('over at the end of ANY input of his, once he writes in no field and no press is down', () => {
    expect(writingOver({ typing: false, pressed: false })).toBe(true)
    // No card is asked for: an input in the card he wrote in (its Send), in another, or outside the list ends it alike.
    expect(writingOver.length).toBe(1)
  })
  it('not over while he still writes (a focused field, a live dictation), nor while a press is down (its end asks again)', () => {
    expect(writingOver({ typing: true, pressed: false })).toBe(false)
    expect(writingOver({ typing: false, pressed: true })).toBe(false)
    expect(writingOver({ typing: true, pressed: true })).toBe(false)
  })
  it('the list is free at the very top only while he writes in no field and no press of his is still to end', () => {
    expect(freeAtTop({ atTop: true, typing: false, pressed: false })).toBe(true)
    // A card drawn at the top while a press is down moves what he presses on before his click.
    expect(freeAtTop({ atTop: true, typing: false, pressed: true })).toBe(false)
    expect(freeAtTop({ atTop: true, typing: true, pressed: false })).toBe(false)
    expect(freeAtTop({ atTop: false, typing: false, pressed: false })).toBe(false)
    // Nothing else is asked: no memory of where he wrote can keep the list from being free.
    expect(freeAtTop.length).toBe(1)
  })
  it('the list takes its order at the end of his input, never at a field\'s blur, and nothing lands on his return while he writes', () => {
    const read = (f: string) => fs.readFileSync(`${process.cwd()}/web/src/components/org/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    const order = read('kept-order.ts')
    // A blur is the START of a press: a list sorted again then moves under the pointer before the click.
    expect(order).not.toMatch(/focusout|blur|onDictationChange/)
    expect(order).toContain('const free = back.current || top.free();')
    expect(order).toMatch(/if \(document\.visibilityState !== 'visible' \|\| !stale\.current \|\| listTopOf\(root\)\.typing\) return;/)
    // The feed's R5 asks the same: his return lands nothing while he writes.
    expect(read('useFeedHold.ts')).toContain("if (document.visibilityState === 'visible' && !listTopOf(rootRef.current).typing) land(")
    const rule = read('shows-new-at-top.ts')
    // The repo's one mechanism for "never at a press's start" (let-go-input.ts), no second one; told of
    // his inputs anywhere on the page, and of none of the cards they were in.
    expect(rule).toContain('useLetGoOnInput(on, ended, true);')
    expect(rule).toContain('return onDictationChange(ended);')
    expect(rule).not.toMatch(/cardsHolding|inside|focusin/)
    // Read from what is true now: the focus, the dictation, the press, the scroll. Nothing remembered can stick.
    expect(rule).toContain('const at = { ...listTopOf(rootRef.current), pressed: pressPending() };')
    expect(rule).toContain('return freeAtTop(at);')
    expect(rule).not.toMatch(/addEventListener\('(pointerdown|pointerup|mousedown|mouseup|click|keydown|keyup|focusout|blur)'/)
  })
})

describe('both walls of the Threads list read the one rule', () => {
  const read = (f: string) => fs.readFileSync(`${process.cwd()}/web/src/${f}`, 'utf8')
  it('the feed (where a card lands) and the scroll keeper (what holds) call it, and none reads the box\'s top itself', () => {
    const feed = read('components/org/useFeedHold.ts')
    const hold = read('components/org/useThreadsHold.ts')
    // Every entering card, whatever landingOf would say of it: at the very top nothing waits behind a dot.
    expect(feed).toContain("const how = free.has(t.id) || (top ??= atTop()) ? 'now' : landingAt(root, placeY(root, place, sections), view);")
    expect(feed).toContain('atTop: () => boolean = () => showsNewAtTopIn(root)')
    expect(hold).toContain('const top = useShowsNewAtTop(stable, rootRef);')
    expect(hold).toContain('useKeptOrder(stable, lists, rootRef, top)')
    // `feedOn`: the feed's hold runs on the List's cards only (feedHoldOn), and still reads the one rule.
    expect(hold).toMatch(/useFeedHold\(feedOn, rootRef, sections, [^\n]*, top\.free\);/)
    expect(hold).toContain('const topFree = feedOf?.never ? undefined : top.free;')
    expect(hold).toMatch(/useScrollAnchor\([^\n]*\(\) => readCard\(rootRef\.current, pointer\.current\)[^\n]*, topFree\);/)
    for (const src of [feed, hold]) expect(src).not.toMatch(/scrollTop\s*(<=|===|<)\s*[01]\b/)
  })
  // Structural: a second view of these threads cannot use the parts that draw or hold an entering
  // card (the feed, the kept order, the scroll keeper) without taking the rule from its one file.
  // It does not see a view outside components/org, nor one that draws entering cards with code of
  // its own that uses none of these parts.
  it('every file under components/org that decides to draw or hold an entering card imports the rule', () => {
    const ORG = `${process.cwd()}/web/src/components/org`
    const DECIDES = /\b(useScrollAnchor|useFeedHold|useKeptOrder|waitingIn|landingOf|keptOrder|orderNow)\(/
    const RULE = /import \{[^}]*\b(showsNewAtTop|showsNewAtTopIn|useShowsNewAtTop|listTopOf)\b[^}]*\} from '\.\/shows-new-at-top'/
    const files: string[] = []
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else if (/\.tsx?$/.test(e.name)) files.push(f) } }
    walk(ORG)
    const without = files.filter((f) => {
      const code = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
      return DECIDES.test(code) && !RULE.test(code)
    }).map((f) => path.relative(ORG, f))
    expect(without, 'take the rule from ./shows-new-at-top (showsNewAtTop, showsNewAtTopIn or useShowsNewAtTop), never a copy of it').toEqual([])
    // And the rule's two facts are read in its file only: no other file here asks whether a box is at its very top.
    const own = files.filter((f) => path.basename(f) !== 'shows-new-at-top.ts' && /AT_TOP_PX|scrollTop\s*(<=|<)\s*1\b/.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''))).map((f) => path.relative(ORG, f))
    expect(own).toEqual([])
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
  it('two rows with one key (a card and its Watching copy), one of them leaving: a row that only left, held', () => {
    expect(aboveChanged(['a', 'w', 'b', 'w'], ['a', 'w', 'b'])).toBe(false)
    expect(aboveChanged(['a', 'w', 'b', 'w'], ['a', 'b', 'w'])).toBe(false)
    expect(aboveChanged(['w', 'w'], ['w'])).toBe(false)
    // The copy entering is a row that entered; the two changing places with another row is a new order.
    expect(aboveChanged(['a', 'w', 'b'], ['a', 'w', 'b', 'w'])).toBe(true)
    expect(aboveChanged(['w', 'a', 'w'], ['w', 'w', 'a'])).toBe(true)
  })
  it('the rows above are recorded whenever the box has the rule, whatever it says then: a dictation ending brings no new pick', () => {
    const keeper = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(keeper).toContain('if (a) a.above = topFreeRef.current ? rowsAbove(box, rowsRef.current, a.el, rowKeyRef.current) : undefined;')
    expect(keeper).not.toContain('a.above = topFreeRef.current?.()')
  })
  it('room kept at the top goes to the row let in first: no blank band above it (roomAfterLetIn)', () => {
    // 120 px of room, a 90 px card let in: 30 px stay. A taller card takes it all, never below 0.
    expect(roomAfterLetIn(120, 90)).toBe(30)
    expect(roomAfterLetIn(120, 300)).toBe(0)
    expect(roomAfterLetIn(0, 90)).toBe(0)
    // A held row that went up (the order changed, nothing taller above) takes none.
    expect(roomAfterLetIn(120, -40)).toBe(120)
    const keeper = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(keeper).toContain('if (letIn && room.top.px > 0) room.top.set(box, roomAfterLetIn(room.top.px, went));')
  })
  it('the keeper asks only while the list may show new things at its top, and reads the pointer\'s row as ever', () => {
    const keeper = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(keeper).toContain('const letIn = !!held && !!place && !!held.above && topFreeRef.current?.() === true && aboveChanged(held.above, rowsAbove(box, rowsRef.current, place.el, rowKeyRef.current));')
    expect(keeper).toContain('if (held && place && !letIn) {')
    expect(keeper).toContain('pickAnchor(box, rowsRef.current, anchor.current?.el ?? null, reading, stillRef.current, look())')
  })
})
