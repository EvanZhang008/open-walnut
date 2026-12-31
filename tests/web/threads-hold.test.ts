/**
 * A Threads list holds still while the user reads it (web/src/components/org/useThreadsHold.ts).
 * Seen 2026-11-23: the list kept moving and flickering under the reader; 2026-11-25: a new card
 * above still shifted the page. The pure order step, which card he reads (the focus's, the pointer's),
 * the hold's reasons (pointer or focus), and a guard that every list OrgThreads draws goes through
 * the hold (a list added beside them would move under his pointer again). The browser half: tests/e2e/browser/threads-hold-still.spec.ts.
 */
import fs from 'node:fs'
import { describe, it, expect } from 'vitest'
import { variablesOf } from '../helpers/source-calls'
import { inHeldOrder, readCard, somethingUnder, THREAD_CARD_ROWS } from '../../web/src/components/org/useThreadsHold'
import { LIST_BAR } from '../../web/src/components/org/thread-focus'
import { stepHold } from '../../web/src/components/org/hold-order'
import { anchoredScrollTop, keptStep, carriedTop, endClamp, enginePull, putBackPull, quietSinceRender, heldPlace, holdsRows, moreRoom, releaseScrollTop, roomBelow, SCROLL_INPUT_EVENTS, slackStep, standInStep, stepScrollInput, type ScrollInput } from '../../web/src/hooks/scroll-anchor'
import { THREAD_GROUPS } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'

const t = (id: string) => ({ id }) as OrgThread

describe('the held order of a Threads list', () => {
  it('keeps the held places, puts a newcomer after them in its own order, and drops one that left', () => {
    const at = new Map([['a', 0], ['b', 1], ['c', 2]])
    expect(inHeldOrder([t('c'), t('x'), t('a'), t('y'), t('b')], at).map((x) => x.id)).toEqual(['a', 'b', 'c', 'x', 'y'])
    expect(inHeldOrder([t('c'), t('a')], at).map((x) => x.id)).toEqual(['a', 'c'])
    // No hold: the list as it came (the map is its own order).
    const own = new Map([['c', 0], ['a', 1]])
    expect(inHeldOrder([t('c'), t('a')], own).map((x) => x.id)).toEqual(['c', 'a'])
  })

  it('anchors on the cards themselves, and on a card not drawn yet (its title: cards-soon.tsx), and on the Time view\'s conversations', () => {
    expect(THREAD_CARD_ROWS).toBe('[data-testid="org-thread"], [data-testid="org-thread-soon"], [data-testid="thread-time-item"]')
  })

  it('every list OrgThreads draws of open threads goes through the hold', () => {
    const src = fs.readFileSync(`${process.cwd()}/web/src/components/org/OrgThreads.tsx`, 'utf8')
    // With threads_feed_stable the same hold keeps the list still its one way (useThreadsHold's `feedOf`).
    expect(src).toContain('const hold = useThreadsHold(rootRef, plain, groups, stable ? {')
    // The pointer and the focus both reach the hold: the root spreads every handler.
    expect(src).toContain('onClick={onEntityClick} {...hold.handlers}>')
    // What is drawn is derived from the hold in ONE place (thread-cards-tree.tsx useDrawnLists): the List
    // draws the held lists as they are, the Tree the same held lists with each family together, so
    // neither moves under his pointer. The list hands that place the hold itself, never a list of its own.
    expect(src).toContain('const drawn = useDrawnLists(cardsTree, hold, THREAD_GROUPS, below);')
    expect(src.split('useDrawnLists(').length - 1, 'one call').toBe(1)
    expect(src).toMatch(/<OrgThreadsByState [^\n]*groups=\{drawn\.groups\}/)
    expect(src).toContain('const flatDrawn = drawn.flat;')
    // The open list is drawn from the held order: the flat layout (OrgThreadsFlat.tsx) is handed it.
    expect(src).toMatch(/<OrgThreadsFlat [^\n]*open=\{flatDrawn\.open\} hidden=\{flatDrawn\.hidden\} snoozed=\{flatDrawn\.snoozed\} closed=\{flatDrawn\.closed\}/)
    // The one place reads the groups and the open cards from the hold alone, and where the hold keeps the
    // plain list's other lists (threads_feed_stable: `rest`) those too; the Tree's lists are made of these.
    const tree = fs.readFileSync(`${process.cwd()}/web/src/components/org/thread-cards-tree.tsx`, 'utf8')
    const place = tree.slice(tree.indexOf('export function useDrawnLists'), tree.indexOf('/**\n * `node`: what the choice is kept by'))
    expect(place).toContain('const { groups, open, rest } = hold;')
    expect(place).toContain('const flat = { open, snoozed: rest?.snoozed ?? below.snoozed, hidden: rest?.hidden ?? below.hidden, closed: rest?.closed ?? below.closed };')
    expect(place).toContain('if (!on) return { groups, flat, families: null };')
    expect(place).toContain('const f = families(groups, order); return { groups: f.lists, flat, families: f };')
    expect(place).toContain('const f = families(flat, FLAT_LISTS);')
    // Nothing else in it makes a list: no filter, no sort, no map.
    for (const own of ['.filter(', '.sort(', '.map(']) expect(place.replace(/\/\*[\s\S]*?\*\//g, '').includes(own), `${own} in useDrawnLists`).toBe(false)
    const flat = fs.readFileSync(`${process.cwd()}/web/src/components/org/OrgThreadsFlat.tsx`, 'utf8')
    expect(flat).toMatch(/\{feedItems\(open, feed, \(t\) => card\(t\)\)\}/)
    // The open list and the groups are never drawn from the unheld arrays.
    expect(src).not.toMatch(/\{open\.map\(\(t\) => card\(t\)\)\}/)
    expect(src).not.toMatch(/open=\{open\}/)
    expect(src).not.toMatch(/groups=\{groups\}/)
    // Nor from the hold past the one place: a second reader of the held lists would be a second derivation.
    expect(src).not.toMatch(/(?:groups|open|hidden|snoozed|closed)=\{[^}]*hold\./)
  })

  it('the boxes that scroll a Threads list leave Chromium\'s own anchoring off (one keeper in both engines)', () => {
    const css = fs.readFileSync(`${process.cwd()}/web/src/styles/org-threads.css`, 'utf8')
    // Every box that holds an OrgThreads and scrolls: the Org rail, the pane beside a chat, Threads only.
    const rule = css.match(/([^{}]*)\{ overflow-anchor: none; \}/)?.[1] ?? ''
    for (const box of ['.org-rail-body', '.session-threads-body', '.threads-only-view']) expect(rule, box).toContain(`${box}:has(> .org-threads)`)
  })
})

/** A fake card: a box from `top` to `bottom`, inside `root` (`box: false`: drawn with no box, inside a fold). */
function fakeDom(cards: Array<{ id: string; top: number; bottom: number; box?: boolean }>) {
  type El = { id: string; closest: (s: string) => El | null; getBoundingClientRect: () => { top: number; bottom: number }; getClientRects: () => unknown[] }
  const els: El[] = cards.map((c) => {
    const none = c.box === false
    const el: El = { id: c.id, closest: (s) => (s === THREAD_CARD_ROWS ? el : null), getBoundingClientRect: () => (none ? { top: 0, bottom: 0 } : { top: c.top, bottom: c.bottom }), getClientRects: () => (none ? [] : [{}]) }
    return el
  })
  const inner = { id: 'box-in-b', tagName: 'TEXTAREA', closest: (s: string) => (s === THREAD_CARD_ROWS ? els[1] : null) }
  // A fold's head the keyboard moved to.
  const head = { id: 'group-head', tagName: 'BUTTON', matches: (q: string) => q === ':focus-visible', closest: () => null }
  // A card's button Chromium focused on a click.
  const clicked = { id: 'clicked-in-a', tagName: 'BUTTON', matches: () => false, closest: (s: string) => (s === THREAD_CARD_ROWS ? els[0] : null) }
  // A key of the bar row kept at the list's top (the List / Tree switch) the keyboard moved to.
  const barKey = { id: 'bar-key', tagName: 'BUTTON', matches: (q: string) => q === ':focus-visible', closest: (s: string) => (s === '[data-thread-list-bar]' ? { id: 'bar' } : null) }
  const body = { id: 'body' }
  const root = { contains: (x: unknown) => x === inner || x === head || x === clicked || x === barKey || els.includes(x as El) || x === root, querySelectorAll: () => els, children: els } as unknown as HTMLElement
  const doc = (active: unknown, at: (y: number) => unknown) => ({ activeElement: active, body, elementFromPoint: (_x: number, y: number) => at(y) }) as unknown as Document
  return { els, inner, head, clicked, barKey, body, root, doc }
}

describe('the card he reads', () => {
  const d = fakeDom([{ id: 'a', top: 0, bottom: 100 }, { id: 'b', top: 110, bottom: 200 }, { id: 'c', top: 210, bottom: 300 }])
  const under = (y: number) => d.els.find((e) => e.getBoundingClientRect().top <= y && e.getBoundingClientRect().bottom > y) ?? d.head
  it('is the card holding the focus, wherever the pointer is', () => {
    expect((readCard(d.root, { x: 5, y: 250 }, d.doc(d.inner, under)) as unknown as { id: string }).id).toBe('b')
  })
  it('is the card under the pointer when the focus is not in the list, or is a clicked button\'s', () => {
    expect((readCard(d.root, { x: 5, y: 250 }, d.doc(d.body, under)) as unknown as { id: string }).id).toBe('c')
    expect((readCard(d.root, { x: 5, y: 250 }, d.doc(d.clicked, under)) as unknown as { id: string }).id).toBe('c')
    expect(readCard(d.root, null, d.doc(d.clicked, under))).toBeNull()
  })
  it('between cards (a group head, a line), is the first card below the pointer', () => {
    expect((readCard(d.root, { x: 5, y: 105 }, d.doc(d.body, under)) as unknown as { id: string }).id).toBe('b')
  })
  it('a focused element that is no card (a fold\'s head) is held itself', () => {
    expect(readCard(d.root, null, d.doc(d.head, under))).toBe(d.head)
  })
  // 2026-12-22: the Tab key had reached the List / Tree switch, in the bar row kept at the list's top.
  // That row stands still while the rows scroll: held as the row he reads, each wheel step was read
  // as the rows moving and scrolled again, to the list's end and back. It is never the row he reads.
  it('a keyboard focus on a key of the bar row kept at the list\'s top is no row he reads', () => {
    expect(readCard(d.root, null, d.doc(d.barKey, under))).toBeNull()
    expect((readCard(d.root, { x: 5, y: 250 }, d.doc(d.barKey, under)) as unknown as { id: string }).id).toBe('c')
    expect(somethingUnder(d.root, null, d.doc(d.barKey, under))).toBe(false)
    // The attribute the fake answers to is the one the bar row is drawn with.
    expect(LIST_BAR).toBe('data-thread-list-bar')
  })
  // 2026-11-25, a review: below every card (a folded group's head under Done) the list itself was
  // held, whose top never moves, and a new card above pushed everything he saw by its height.
  it('below every card (a fold\'s head under them), is the card right above the pointer', () => {
    expect((readCard(d.root, { x: 5, y: 900 }, d.doc(d.body, under)) as unknown as { id: string }).id).toBe('c')
  })
  it('below every card, skips a card drawn with no box (inside a folded group)', () => {
    const f = fakeDom([{ id: 'a', top: 0, bottom: 100 }, { id: 'b', top: 110, bottom: 200 }, { id: 'folded', top: 0, bottom: 0, box: false }])
    expect((readCard(f.root, { x: 5, y: 400 }, f.doc(f.body, () => f.head)) as unknown as { id: string }).id).toBe('b')
    // Between cards, a boxless one is never the card below either.
    const g = fakeDom([{ id: 'a', top: 0, bottom: 100 }, { id: 'folded', top: 0, bottom: 0, box: false }, { id: 'c', top: 210, bottom: 300 }])
    expect((readCard(g.root, { x: 5, y: 150 }, g.doc(g.body, () => g.head)) as unknown as { id: string }).id).toBe('c')
  })
  it('with no card at all (or none with a box), is the list itself: he is still at it', () => {
    const e = fakeDom([])
    expect(readCard(e.root, { x: 5, y: 50 }, e.doc(e.body, () => e.head))).toBe(e.root)
    const f = fakeDom([{ id: 'folded', top: 0, bottom: 0, box: false }])
    expect(readCard(f.root, { x: 5, y: 50 }, f.doc(f.body, () => f.head))).toBe(f.root)
  })
  // 2026-12-25: he acknowledged one, the pointer left the list, and an answer in the card above moved it 72 px.
  it('is the card he last pressed on while the pointer is on none of them; the one he points at or types in comes first', () => {
    const [a, , c] = d.els as unknown as Element[]
    const id = (el: Element | null) => (el as unknown as { id: string } | null)?.id
    expect(id(readCard(d.root, null, d.doc(d.body, under), false, c))).toBe('c')
    expect(id(readCard(d.root, { x: 5, y: 105 }, d.doc(d.body, under), false, a)), 'between cards').toBe('a')
    expect(id(readCard(d.root, { x: 5, y: 150 }, d.doc(d.body, under), false, c)), 'under the pointer').toBe('b')
    expect(id(readCard(d.root, null, d.doc(d.inner, under), false, c)), 'typed in').toBe('b')
    // The bar row says nothing of the rows: with nothing pressed, the first one whole in view holds (useScrollAnchor `still`).
    const bar = () => d.barKey
    expect(readCard({ ...d.root, contains: () => true } as never, { x: 5, y: 5 }, d.doc(d.body, bar))).toBeNull()
    expect(id(readCard({ ...d.root, contains: () => true } as never, { x: 5, y: 5 }, d.doc(d.body, bar), false, c))).toBe('c')
  })
  it('is nothing when he is at neither: the list holds the top of the view, and nothing at the very top', () => {
    expect(readCard(d.root, null, d.doc(d.body, under))).toBeNull()
    expect(readCard(null, { x: 5, y: 5 }, d.doc(d.body, under))).toBeNull()
  })
})

// 2026-12-05, Threads only: the pointer rested where Pending triage's head had been, below the cards,
// over the list's bare box; the card above it was held with 243 to 318 px of room above the list.
describe('something of the list where he is (the keeper may make room at the top only then)', () => {
  const d = fakeDom([{ id: 'a', top: 0, bottom: 100 }, { id: 'b', top: 110, bottom: 200 }])
  const at = (hit: unknown) => () => hit
  it('is a part of a row under the pointer, a gap with a row below it, or his focus in a card', () => {
    expect(somethingUnder(d.root, { x: 5, y: 50 }, d.doc(d.body, at(d.els[0])))).toBe(true)
    expect(somethingUnder(d.root, { x: 5, y: 105 }, d.doc(d.body, at(d.root)))).toBe(true)
    expect(somethingUnder(d.root, { x: 5, y: 105 }, d.doc(d.body, at(d.head)))).toBe(true)
    expect(somethingUnder(d.root, null, d.doc(d.inner, at(null)))).toBe(true)
  })
  it('is not the list\'s bare box past the top of its last row (beside it too), what lies outside it, or no pointer', () => {
    expect(somethingUnder(d.root, { x: 500, y: 150 }, d.doc(d.body, at(d.root)))).toBe(false)
    expect(somethingUnder(d.root, { x: 5, y: 900 }, d.doc(d.body, at(d.root)))).toBe(false)
    expect(somethingUnder(d.root, { x: 5, y: 900 }, d.doc(d.body, at(d.body)))).toBe(false)
    expect(somethingUnder(d.root, null, d.doc(d.clicked, at(d.els[0])))).toBe(false)
    expect(somethingUnder(null, { x: 5, y: 50 }, d.doc(d.body, at(d.els[0])))).toBe(false)
  })
  // 2026-12-05, the ackhold4 review: a tall card above the last, short one left in one commit; the
  // pointer low on the short card read past every row in the layout after it, and the card slid up.
  it('is what was under the pointer at his last move while it is still a drawn part of a row, whatever the layout after a commit says', () => {
    const part = (drawn: boolean, connected = true) => ({ isConnected: connected, getClientRects: () => (drawn ? [{}] : []) })
    const shown = part(true), gone = part(true, false), hidden = part(false)
    const root = { ...d.root, contains: (x: unknown) => x === shown || x === gone || x === hidden || d.root.contains(x) } as unknown as HTMLElement
    const past = d.doc(d.body, at(root))
    expect(somethingUnder(root, { x: 5, y: 900 }, past), 'the layout alone: past every row').toBe(false)
    expect(somethingUnder(root, { x: 5, y: 900 }, past, shown as unknown as Element), 'his last move was on a row still drawn').toBe(true)
    // Gone from the page, drawn no more (a group's head whose group emptied), the list's own box or
    // nothing of the list: the layout answers, as before.
    for (const last of [gone, hidden, root, d.body]) expect(somethingUnder(root, { x: 5, y: 900 }, past, last as unknown as Element)).toBe(false)
    expect(somethingUnder(root, null, past, shown as unknown as Element), 'no pointer').toBe(false)
  })
  // 2026-12-08, a task's own Threads grouped by state: the head he clicked (Pending triage) left the
  // page with its group at a reply's end, Working's head was drawn where it stood, under the still
  // pointer, and the room kept for the head he clicked stayed above the list for good.
  it('is nothing when what he pointed at left the page, whatever row the layout put under the still pointer since', () => {
    const part = (drawn: boolean, connected = true) => ({ isConnected: connected, getClientRects: () => (drawn ? [{}] : []) })
    const gone = part(true, false), hidden = part(false)
    const root = { ...d.root, contains: (x: unknown) => x === gone || x === hidden || d.root.contains(x) } as unknown as HTMLElement
    const onRow = d.doc(d.body, at(d.els[0]))
    expect(somethingUnder(root, { x: 5, y: 50 }, onRow), 'the layout alone: a row under the pointer').toBe(true)
    expect(somethingUnder(root, { x: 5, y: 50 }, onRow, gone as unknown as Element), 'what he pointed at is gone').toBe(false)
    // Still in the page but drawn no more (inside a fold), the list's own box, outside the list: the layout answers.
    for (const last of [hidden, root, d.body]) expect(somethingUnder(root, { x: 5, y: 50 }, onRow, last as unknown as Element)).toBe(true)
  })
  // 2026-12-05 review: a wheel scroll with a still pointer moves the rows, and an engine may send no
  // pointer move after it; the remembered element would then answer for a place he no longer points at.
  it('what was under the pointer is dropped at every input that scrolls the rows under it (the wheel, a finger, a scrolling key)', () => {
    const src = fs.readFileSync(`${process.cwd()}/web/src/components/org/useThreadsHold.ts`, 'utf8')
    expect(src).toContain("const DROP_ON = ['wheel', 'touchmove', 'keydown'] as const;")
    expect(src).toContain("const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);")
    // The handler read whole, whatever else it does (tests/helpers/source-calls.ts).
    expect(variablesOf(src, 'drop')[0]).toMatch(/if \(e\.type !== 'keydown' \|\| SCROLL_KEYS\.has\(\(e as KeyboardEvent\)\.key\)\)\s+hit\.current = null;/)
    expect(src).toContain('for (const t of DROP_ON) window.addEventListener(t, drop, { capture: true, passive: true });')
    // Only a move of his (pointAt: a pointer move or entering the list, threads-hold-still-enter.test.ts) writes
    // it, and every scroll input above is one of the keeper's.
    expect(src.match(/hit\.current = e\.target instanceof Element \? e\.target : null;/g)).toHaveLength(1)
    for (const t of ['wheel', 'touchmove', 'keydown']) expect(SCROLL_INPUT_EVENTS as readonly string[]).toContain(t)
  })
})

// What readCard returns for "he is at the list" with no card to hold (the list itself) is never held
// as a row: its top does not move when cards come and go inside it (useScrollAnchor's readAnchor).
describe('a box or a list of rows is never the row being read', () => {
  const el = (inner: unknown) => ({ querySelector: (s: string) => (s === THREAD_CARD_ROWS ? inner : null) }) as unknown as Element
  const box = el({}) as unknown as HTMLElement
  it('the box itself, or anything holding a row, is a container', () => {
    expect(holdsRows(box, THREAD_CARD_ROWS, box)).toBe(true)
    expect(holdsRows(box, THREAD_CARD_ROWS, el({}))).toBe(true)
  })
  it('a card (no row inside) or a fold\'s head is a row to hold', () => {
    expect(holdsRows(box, THREAD_CARD_ROWS, el(null))).toBe(false)
  })
})

// WebKit pulls a box at its end up by the height of a card moved in the DOM above the view (his
// leaving lets the order follow, a card goes to another group), and never gives it back: on a
// commit, that pull is no scroll of his, and the card goes back where he saw it.
describe('a pull at the end of the range that no input made', () => {
  const mark = { atEnd: true, at: 1000 }
  const none = { at: 500, down: false }
  it('is the engine\'s when the mark sat at the end, the commit moved the box up, and nothing scrolled since', () => {
    expect(enginePull(mark, 5056, 4670, none)).toBe(386)
    // Taken out of the mark's scroll, the card goes back where it stood on screen.
    expect(anchoredScrollTop({ top: 200, scrollTop: 5056 - 386 }, 586, 4670, 5056)).toBe(5056)
  })
  it('a scroll made before the commit\'s render (a jump of the page, a test) is never undone', () => {
    // Scrolled to the top, then a commit that moved nothing.
    expect(enginePull(mark, 0, 0, none)).toBe(0)
    // Scrolled a little up, then a commit that pulled 193 more: only the pull.
    expect(enginePull(mark, 4800, 4607, none)).toBe(193)
  })
  it('is his after a wheel, a key, a touch or with a pointer held down (a scrollbar drag)', () => {
    expect(enginePull(mark, 5056, 4670, { at: 1200, down: false })).toBe(0)
    expect(enginePull(mark, 5056, 4670, { at: 500, down: true })).toBe(0)
  })
  it('is none when the mark was not at the end, nothing was read before the commit, or the box is not higher', () => {
    expect(enginePull({ ...mark, atEnd: false }, 5056, 4670, none)).toBe(0)
    expect(enginePull({}, 5056, 4670, none)).toBe(0)
    expect(enginePull(mark, null, 4670, none)).toBe(0)
    expect(enginePull(mark, 5056, 5056, none)).toBe(0)
    expect(enginePull(mark, 5056, 5200, none)).toBe(0)
  })
  // 2026-12-13, WebKit at 800 px: his Approve swapped the approval's live box for its greyed one in one
  // commit, the box short of its end was pulled 57 px (its Follow up 158 px), and the card moved on screen.
  it('short of the end too, when no scroll of the page\'s own came since the render (quiet): the commit\'s own pull', () => {
    expect(enginePull({ atEnd: false, at: 1000 }, 123, 66, none, true)).toBe(57)
    // Taken out of the mark's scroll, the card (57 px lower on screen) goes back where it stood.
    expect(anchoredScrollTop({ top: 160, scrollTop: 123 - 57 }, 217, 66, 217)).toBe(123)
    // His input since the render, or a pointer held down, still makes it his; a box not higher pulls nothing.
    expect(enginePull({ atEnd: false, at: 1000 }, 123, 66, { at: 1200, down: false }, true)).toBe(0)
    expect(enginePull({ atEnd: false, at: 1000 }, 123, 66, { at: 500, down: true }, true)).toBe(0)
    expect(enginePull({ atEnd: false, at: 1000 }, 123, 123, none, true)).toBe(0)
    expect(enginePull({ atEnd: false, at: 1000 }, null, 66, none, true)).toBe(0)
  })
  // Review of 5b7f82e7ad: a render that yields across frames (useTasks' transition) read S0; his wheel's tail
  // then scrolled 60 px up and its scroll event picked the row again at S1. Read from S0 as the engine's,
  // the keep wrote the box back to S0 and undid his scroll.
  it('short of the end only in the frame its render began, the row not picked again since: his scroll between them is never undone', () => {
    const render = { at: 1000, marks: 3, frames: 7 }
    // The same frame, nothing since: the commit's own pull (his Approve, his Follow up).
    expect(quietSinceRender(render, { at: 900 }, { marks: 3, frames: 7 })).toBe(true)
    expect(quietSinceRender(render, {}, { marks: 3, frames: 7 })).toBe(true)
    // His scroll's event picked the row again after the render began; a frame was drawn in between
    // (a wheel's tail, a fling, applied at a frame); a scroll of the page's own: never short of the end.
    expect(quietSinceRender(render, { at: 1010 }, { marks: 3, frames: 7 })).toBe(false)
    expect(quietSinceRender(render, { at: 900 }, { marks: 3, frames: 8 })).toBe(false)
    expect(quietSinceRender(render, { at: 900 }, { marks: 4, frames: 7 })).toBe(false)
    // Then the old rule: his 60 px short of the end are his; at the end of the range the pull is still put back.
    const quiet = quietSinceRender(render, { at: 1010 }, { marks: 3, frames: 7 })
    expect(enginePull({ atEnd: false, at: 1000 }, 1000, 940, none, quiet)).toBe(0)
    expect(enginePull({ atEnd: true, at: 1000 }, 1000, 940, none, quiet)).toBe(60)
  })
  // 2026-11-25: WebKit pulled 376px in a commit of the list alone, which the ResizeObserver saw first.
  // WebKit also blurs a focused box as its card is removed: the owner's repick comes in that commit.
  it('is read on a commit (from the render), on a child\'s resize and on the owner\'s repick (from the mark), never on a scroll, in a box that knows the row being read', () => {
    const hook = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(hook).toContain("const since = from === 'commit' ? before.current : from === 'mark' || from === 'repick' ? held.scrollTop : null;")
    expect(hook).toMatch(/const pickRead = \(\) => \{[\s\S]{0,80}keep\(box, 'repick'\);/)
    expect(hook).toContain('box.addEventListener(SCROLL_REPICK_EVENT, pickRead);')
    // On a commit his input and the page's own scrolls are counted from the render; else from the mark.
    expect(hook).toContain("const pulledFrom = from === 'commit' ? { atEnd: held.atEnd, at: beforeAt.current.at } : held;")
    // Short of the end only on a commit, in its render's frame (quietSinceRender); a resize and a repick keep the end-only rule.
    expect(hook).toContain("const quiet = from === 'commit' && quietSinceRender(beforeAt.current, held, { marks: programmaticScrollCount(), frames: framesDrawn(false) });")
    // As its width changes, any keep, its scroll event too: laid out shorter on the way, the box is pulled up short of its end as well.
    expect(hook).toContain(': since !== null && readingRef.current ? resizePull(box, held, since) || enginePull(pulledFrom, since, box.scrollTop, input.current, quiet) : 0;')
    expect(hook).toContain("if (!mine && held && readingRef.current && resizePull(box, held, held.scrollTop) > 0) return keep(box, 'mark');")
    expect(hook).toContain('beforeAt.current = { at: performance.now(), marks: programmaticScrollCount(), frames: framesDrawn(before.current !== null) };')
    // Two keeps as a commit: the render's own, and the page shown again (hidden Home, 2026-12-10), which
    // reads no pull: it clears the scroll read before the render first, so `since` is null there.
    expect(hook.match(/keep\(box, 'commit'\)/g)).toHaveLength(2)
    expect(hook.match(/before\.current = null;\s*keep\(box, 'commit'\);/g)).toHaveLength(1)
    expect(hook).toContain("new ResizeObserver(() => keep(box, 'mark'))")
  })
})

// 2026-12-02, macOS WebKit: a card answered 97px from the end of the list, put back in its place by
// the close motion as React removed it: WebKit pulled the box 21px, not at its end, and the hook read
// that as his scroll (a pull was looked for only at the end), so every card on screen moved 21px.
describe('a pull as a row is put back in its place, wherever the box stood', () => {
  const mark = { scrollTop: 29, at: 1000 }
  it('is the engine\'s when the box is higher than at the mark, and his own press that closed it is no scroll', () => {
    expect(putBackPull(mark, 8, { at: 900, down: false }, false)).toBe(21)
    expect(putBackPull(mark, 8, { at: 1200, down: false }, true)).toBe(21)
    // Taken out of the mark's scroll, the card goes back where it stood on screen; read as his scroll, it stayed moved.
    expect(anchoredScrollTop({ top: 94, scrollTop: 29 - 21 }, 115, 8, 126)).toBe(29)
    expect(anchoredScrollTop({ top: 94, scrollTop: 29 }, 115, 8, 126)).toBe(8)
  })
  it('is his after any other input since the mark, or with a pointer held down; none when the box is not higher', () => {
    expect(putBackPull(mark, 8, { at: 1200, down: false }, false)).toBe(0)
    expect(putBackPull(mark, 8, { at: 900, down: true }, true)).toBe(0)
    expect(putBackPull(mark, 29, { at: 900, down: false }, false)).toBe(0)
    expect(putBackPull(mark, 40, { at: 900, down: false }, false)).toBe(0)
  })
})

// 2026-11-25, a review: a press with no release (a ctrl-click's context menu, a native drag on macOS)
// left the pointer down, and the engine's pull was never taken out again until his next click.
describe('a pointer held down, and what lets it go', () => {
  const step = (events: Array<string | [string, number]>, from: ScrollInput = { at: 0, down: false }) =>
    events.reduce((input, e, i) => stepScrollInput(input, typeof e === 'string' ? { type: e } : { type: e[0], buttons: e[1] }, 100 * (i + 1)), from)
  it('a press holds it down until it goes up, is cancelled, or a native drag ends', () => {
    expect(step(['pointerdown'])).toEqual({ at: 100, down: true })
    expect(step(['pointerdown', 'pointerup'])).toEqual({ at: 100, down: false })
    expect(step(['pointerdown', 'pointercancel'])).toEqual({ at: 100, down: false })
    expect(step(['pointerdown', 'dragend'])).toEqual({ at: 100, down: false })
  })
  it('a press with no release lets go at the next move with no button, wheel or key', () => {
    expect(step(['pointerdown', ['pointermove', 0]]).down).toBe(false)
    expect(step(['pointerdown', 'wheel'])).toEqual({ at: 200, down: false })
    expect(step(['pointerdown', 'keydown'])).toEqual({ at: 200, down: false })
    // A move with a button pressed is a drag: still down.
    expect(step(['pointerdown', ['pointermove', 1]]).down).toBe(true)
  })
  it('a letter typed in a text field is no scroll; a key that moves its caret by lines is, and so is any key elsewhere', () => {
    const typed = stepScrollInput({ at: 0, down: false }, { type: 'keydown', key: 'n', inField: true }, 500)
    expect(typed).toEqual({ at: 0, down: false })
    expect(stepScrollInput({ at: 0, down: true }, { type: 'keydown', key: 'n', inField: true }, 500)).toEqual({ at: 0, down: false })
    expect(stepScrollInput({ at: 0, down: false }, { type: 'keydown', key: 'PageDown', inField: true }, 500)).toEqual({ at: 500, down: false })
    expect(stepScrollInput({ at: 0, down: false }, { type: 'keydown', key: ' ' }, 500)).toEqual({ at: 500, down: false })
    // So the engine's pull, at the end of the list, is still put back while he types.
    expect(enginePull({ atEnd: true, at: 100 }, 5056, 4670, typed)).toBe(386)
  })
  it('a move stamps no time (it scrolls nothing), a touch does and keeps the press', () => {
    expect(step([['pointermove', 0]])).toEqual({ at: 0, down: false })
    expect(step(['pointerdown', 'touchmove'])).toEqual({ at: 200, down: true })
  })
  it('after a context menu\'s press, the engine\'s pull is put back again once the pointer moves', () => {
    const mark = { atEnd: true, at: 1000 }
    const pressed = step(['pointerdown'])
    expect(enginePull(mark, 5056, 4670, pressed)).toBe(0)
    expect(enginePull(mark, 5056, 4670, stepScrollInput(pressed, { type: 'pointermove', buttons: 0 }, 900))).toBe(386)
  })
  it('the hook steps its input on every one of these events, on the window', () => {
    const hook = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(hook).toContain('for (const t of SCROLL_INPUT_EVENTS) window.addEventListener(t, onInput, { capture: true, passive: true })')
    expect(hook).toContain('stepScrollInput(input.current,')
    expect([...SCROLL_INPUT_EVENTS]).toEqual(expect.arrayContaining(['wheel', 'keydown', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragend', 'touchstart', 'touchmove']))
  })
})

// 2026-11-25, a review: the card he reads (a Needs you card he answers) went to another group and was
// drawn again there; the hold let go with no correction, and every card he saw moved by 186px.
describe('the place of the card he reads, once that card leaves it', () => {
  const at = (el: string | null, top: number | undefined, ok: boolean) => ({ el, top, ok })
  it('is the card itself while it is there and in its order', () => {
    expect(heldPlace([at('his', 200, true), at('next', 400, true), at('prev', 50, true)])).toEqual({ el: 'his', top: 200 })
  })
  it('is the card drawn right before it once it left, else the one right after it', () => {
    expect(heldPlace([at('his', 200, false), at('prev', 50, true), at('next', 400, true)])).toEqual({ el: 'prev', top: 50 })
    expect(heldPlace([at('his', 200, false), at(null, undefined, false), at('next', 400, true)])).toEqual({ el: 'next', top: 400 })
    // A neighbour with no box when it was picked (inside a fold) was never measured: not a place.
    expect(heldPlace([at('his', 200, false), at('prev', undefined, true), at('next', 400, true)])).toEqual({ el: 'next', top: 400 })
  })
  it('is nothing when none of them is still there: a row is picked afresh', () => {
    expect(heldPlace([at('his', 200, false), at('next', 400, false), at('prev', 50, false)])).toBeNull()
    expect(heldPlace([])).toBeNull()
  })
  // 2026-11-25: holding the card after a tall one pushed the cards above it down, with room at the top.
  // Away (2026-11-25), the card at the top of the view going to another group moved the whole view:
  // the card after it, still in view, holds it then. Only a box with `reading` (the Threads lists).
  it('the hook asks for it in a box with `reading` only: the card before the read one first, away the one after; the row he reads, or a stand-in, stays until he moves, scrolls or leaves', () => {
    const hook = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    // Away, only a row that is gone: one that only moved in the order (his leaving lets it follow) is let go.
    expect(hook).toContain('const near = !held || !readingRef.current ? [] : held.read ? [prev!, next!] : drawn(held.el) ? [] : held.foot !== undefined ? [prev!, next!] : [next!, prev!];')
    expect(hook).toContain('if (!mine && anchor.current) anchor.current.stand = false;')
    // 2026-11-25: a commit read a still pointer again, picked the card above his, and the next line pushed his 38px.
    // readNow: the card his own jump brought into view while it holds (scroll-jump-hold.test.ts), else the owner's `reading`.
    expect(hook).toContain("const kept = from === 'commit' || from === 'mark' || from === 'putback';")
    expect(hook).toContain("const still = !!held && !!place && (kept || (from === 'repick' && place.el !== held.el)) && ((held.read ? readNow(box) !== null : stand) || (kept && copyHeld(held, place)));")
    expect(hook).toContain('return jumped.current?.el ?? readingRef.current?.() ?? null;')
    expect(hook).toContain('anchor.current = still ? standIn(box, place!.el, !!held!.read, stand) ?? pick(box) : pick(box);')
  })
})

describe('the reasons a list is held', () => {
  const none = { pointer: false, focus: false }
  it('the first reason takes the order, a second keeps it, the last to go lets it follow', () => {
    const a = stepHold(none, 'focus', true)
    expect(a).toEqual({ reasons: { pointer: false, focus: true }, act: 'take' })
    const b = stepHold(a.reasons, 'pointer', true)
    expect(b.act).toBe('keep')
    const c = stepHold(b.reasons, 'pointer', false)
    expect(c).toEqual({ reasons: { pointer: false, focus: true }, act: 'keep' })
    expect(stepHold(c.reasons, 'focus', false)).toEqual({ reasons: none, act: 'free' })
  })
  it('a reason that was not there going away changes nothing', () => {
    expect(stepHold(none, 'pointer', false).act).toBe('keep')
  })
})

// The browser matrix (tests/e2e/browser/threads-hold-matrix.spec.ts) is the guard of the position:
// every kind of element the list draws, and every group, must be a change it runs above a card.
describe('the hold-still matrix covers everything that can stand above a card', () => {
  const root = process.cwd()
  // Its columns (CHANGES) and the tables naming one for every element and group live beside it.
  const spec = fs.readFileSync(`${root}/tests/e2e/browser/threads-hold-changes.ts`, 'utf8')
  const table = (name: string) => {
    const body = spec.slice(spec.indexOf(`const ${name}`), spec.indexOf('\n}\n', spec.indexOf(`const ${name}`)))
    return new Map([...body.matchAll(/^\s+'?([\w-]+)'?: '([^']+)',$/gm)].map((m) => [m[1], m[2]]))
  }
  const changes = new Set([...spec.matchAll(/^\s+name: '([^']+)',/gm)].map((m) => m[1]))
  const covered = (change: string) => change.startsWith('none: ') || changes.has(change)

  it('every element kind OrgThreadsByState and OrgThreadsWatching draw has its row and its change', () => {
    const kinds = new Set<string>()
    for (const f of ['OrgThreadsByState.tsx', 'OrgThreadsWatching.tsx']) {
      const src = fs.readFileSync(`${root}/web/src/components/org/${f}`, 'utf8')
      for (const m of src.matchAll(/(?:data-testid|testId)="([\w-]+)"/g)) kinds.add(m[1])
    }
    const rows = table('ABOVE_A_CARD')
    expect([...kinds].filter((k) => !rows.has(k)), 'element kinds with no row in ABOVE_A_CARD').toEqual([])
    expect([...rows].filter(([, c]) => !covered(c)).map(([k]) => k), 'rows naming no change of CHANGES').toEqual([])
  })

  it('every group (and Watching) has its row and its change', () => {
    const rows = table('GROUPS_ABOVE')
    expect([...THREAD_GROUPS, 'watching'].filter((g) => !rows.has(g))).toEqual([])
    expect([...rows].filter(([, c]) => !covered(c)).map(([g]) => g)).toEqual([])
  })

  it('a scroll event puts the row back before it picks again (a commit between the two moved it)', () => {
    const hook = fs.readFileSync(`${root}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(hook).toMatch(/const onScroll = \(\) => \{[\s\S]*?\n      keep\(box\);\n    \};/)
    expect(hook).not.toMatch(/const onScroll = \(\) => \{ anchor\.current = pick\(box\); \};/)
  })

  it('the Threads list tells the anchor which card he reads, and that a card drawn again under its thread id is the same card', () => {
    const src = fs.readFileSync(`${root}/web/src/components/org/useThreadsHold.ts`, 'utf8')
    expect(src).toContain("useScrollAnchor(boxRef, THREAD_CARD_ROWS, !!feedOf?.alone, () => readCard(rootRef.current, pointer.current, document, moved.current, press.card()), threadRowKey, () => somethingUnder(rootRef.current, pointer.current, document, hit.current), stable, THREAD_CARD_PARTS, topFree, stable ? THREAD_GROUP_HEADS : undefined, () => viewOf(rootRef.current!))")
    // Both forms of a card (open, and folded to its line by its ×) carry the key.
    const fold = fs.readFileSync(`${root}/web/src/components/org/thread-fold.tsx`, 'utf8')
    expect(fold).toContain('data-thread-id={t.id}')
    expect(fold).toContain('data-group={badge.group}')
  })
})

// What no scroll can hold (a card above left while he read near the top) the box holds with room
// at its top, while he is at the list; leaving lets it go (useScrollAnchor).
describe('room at the top for the card he reads', () => {
  it('takes what the scroll lacks, and gives it back first when something above grows again', () => {
    // At 20px a card of 300px above leaves: the scroll can go up 20px, the room takes the other 280.
    const raw = anchoredScrollTop({ top: 400, scrollTop: 20 }, 100, 20, 5000, -Infinity)
    expect(raw).toBe(-280)
    expect(slackStep(0, raw)).toEqual({ slack: 280, scrollTop: 0 })
    // Nothing more moved: the room stays.
    expect(slackStep(280, 0)).toEqual({ slack: 280, scrollTop: 0 })
    // A new card of 120px above: the room shrinks, nothing scrolls.
    expect(slackStep(280, 120)).toEqual({ slack: 160, scrollTop: 0 })
    // One taller than the room: the room goes, the rest is scrolled.
    expect(slackStep(160, 250)).toEqual({ slack: 0, scrollTop: 90 })
    // Nothing moved: nothing changes.
    expect(slackStep(0, 40)).toEqual({ slack: 0, scrollTop: 40 })
  })

  it('room that stays: none is made, and what is no longer needed goes first', () => {
    expect(keptStep(10, 0), 'nothing changed').toEqual({ slack: 10, scrollTop: 0 })
    expect(keptStep(10, -30), 'more left above: no more room than there is').toEqual({ slack: 10, scrollTop: 0 })
    expect(keptStep(10, 4), 'something above grew').toEqual({ slack: 6, scrollTop: 0 })
    expect(keptStep(10, 25)).toEqual({ slack: 0, scrollTop: 15 })
  })
  it('the usual hold never goes below the top', () => {
    expect(anchoredScrollTop({ top: 400, scrollTop: 20 }, 100, 20, 5000)).toBe(0)
  })
  it('leaving goes back to the very top when he was there and did not scroll; else nothing on screen moves', () => {
    expect(releaseScrollTop({ fromTop: true, scrolled: false }, 0, 194)).toBe(0)
    expect(releaseScrollTop({ fromTop: true, scrolled: false }, 300, 0)).toBe(0)
    expect(releaseScrollTop({ fromTop: true, scrolled: true }, 0, 194)).toBe(194)
    expect(releaseScrollTop({ fromTop: false, scrolled: false }, 0, 800)).toBe(800)
    // The room goes with the hold: the scroll takes it out, so the rows stay where they are.
    expect(releaseScrollTop({ fromTop: false, scrolled: true }, 100, 640)).toBe(540)
  })
})

// 2026-11-25, the lead: at the end of the list the card he read went to another group, the list got
// 186px shorter below the place he read, and every card above it moved down by 380px (useScrollAnchor).
describe('room at the bottom for the card he reads', () => {
  it('holds the place past the true end: the scroll with no ceiling, the room what the end lacks', () => {
    // At the end (4749), his place needs 380px more scroll than the list has below it.
    const raw = anchoredScrollTop({ top: 97, scrollTop: 4749 }, 477, 4749, 4749, -Infinity, Infinity)
    expect(raw).toBe(5129)
    expect(roomBelow(raw, 4749)).toBe(380)
    // Capped at the end (every other box), the same hold falls short.
    expect(anchoredScrollTop({ top: 97, scrollTop: 4749 }, 477, 4749, 4749)).toBe(4749)
  })
  it('is none while the scroll stays inside the true end', () => {
    expect(roomBelow(4000, 4749)).toBe(0)
    expect(roomBelow(4749, 4749)).toBe(0)
  })
  // 2026-12-05: a box at 0 whose rows were 30 px shorter than it kept 30 px of room: its end, read
  // with the room taken out, stood at -30, and the room held itself up at every keep.
  // 2026-12-05, Threads only: 243 px of room kept a card where it was, above a list shorter than its
  // box, with nothing of the list under the pointer.
  it('a row held with no room at the top (nothing of the list where he is) is held by the scroll alone: the room goes, never below the top', () => {
    // No scroll to hold it (raw below 0): no room, the box at its top, the rows glide up.
    expect(standInStep(0, -243)).toEqual({ slack: 0, scrollTop: 0 })
    // Room kept for his own row before (120 px), counted in raw: it goes, the scroll takes what it can.
    expect(standInStep(120, 300)).toEqual({ slack: 0, scrollTop: 180 })
    expect(standInStep(120, 60)).toEqual({ slack: 0, scrollTop: 0 })
    // His own row keeps its room (slackStep), as before.
    expect(slackStep(0, -243)).toEqual({ slack: 243, scrollTop: 0 })
  })
  it('is none at the very top, however short the rows are; a scroll below the top of a short list still gets what it lacks', () => {
    expect(roomBelow(0, -30)).toBe(0)
    expect(roomBelow(0, -400)).toBe(0)
    expect(roomBelow(20, -30)).toBe(50)
  })
  // 2026-12-10, the old list at 1440 px: a 422 px list in a 799 px box, news drew a 344 px group (350 px
  // with its gap) above the card he had followed up. Its end read 0 (scrollHeight is never below the
  // box), so 350 px of room let the scroll reach only 323: everything in view moved down 27 px.
  it('under a list shorter than its box, what the range still lacks is added once more, then nothing', () => {
    expect(roomBelow(350, 0)).toBe(350)
    // With 350 px the box's range is 772 + 350 - 799 = 323: 27 px short.
    expect(moreRoom(350, 350, 323)).toBe(377)
    expect(moreRoom(377, 350, 350)).toBe(377)
    // A list far shorter than its box (range still 0): the step adds the whole lack; the next read, once it overflows, is exact.
    expect(moreRoom(100, 100, 0)).toBe(200)
  })
  it('shrinks to what the view still stands in, so giving it back moves nothing on screen', () => {
    // A line of 38px drawn below: the true end grows, the room shrinks by as much.
    expect(roomBelow(5129, 4787)).toBe(342)
    // He scrolls up 200px out of it: what is left below his view goes.
    expect(Math.min(342, roomBelow(4929, 4787))).toBe(142)
    expect(Math.min(142, roomBelow(4700, 4787))).toBe(0)
  })
  it('is made by a box that knows the row being read only, and trimmed on his own scroll', () => {
    const hook = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(hook).toContain('roomFor(box, step.scrollTop, roomBelow(step.scrollTop, end));')
    expect(hook).toContain('if (!mine) trimBelow(box);')
    // Only a box with `reading` makes room; any other box keeps its layout (its corrections stay capped).
    expect(hook.match(/roomFor\(box, /g)).toHaveLength(2)
    expect(hook).toContain('if (readingRef.current) roomFor(box, to, Math.max(room.bottom.px, roomBelow(to, endOf(box))));')
    expect(hook).toMatch(/if \(readingRef\.current\) \{[\s\S]{0,300}const end = endOf\(box\);/)
    expect(hook).toContain('write(box, anchoredScrollTop(mark, top, box.scrollTop, max));')
  })
})

// 2026-11-25: the line of the card he answered faded at the end of the list; WebKit clamped the box
// to its new end and sent that scroll before the ResizeObserver saw the line go, and the card above
// moved 38px, read as his own scroll.
describe('the engine clamp at the end is no scroll of his', () => {
  const still: ScrollInput = { at: 100, down: false }
  const mark = { top: 107, scrollTop: 5056, atEnd: true, at: 200 }
  it('is a clamp when the mark sat at the end, nothing he did came since, and the box sits at its new end', () => {
    expect(endClamp(mark, 5018, 5018, still)).toBe(true)
  })
  it('is his scroll when he scrolled since the mark, pressed, or left the end', () => {
    expect(endClamp(mark, 5018, 5018, { at: 300, down: false })).toBe(false)
    expect(endClamp(mark, 5018, 5018, { at: 100, down: true })).toBe(false)
    expect(endClamp(mark, 4600, 5056, still)).toBe(false)
    expect(endClamp({ ...mark, atEnd: false }, 5018, 5018, still)).toBe(false)
  })
  it('is put back from the mark, in a box with reading only', () => {
    const hook = fs.readFileSync(`${process.cwd()}/web/src/hooks/useScrollAnchor.ts`, 'utf8')
    expect(hook).toContain("if (!mine && held && readingRef.current && endClamp(held, box.scrollTop, box.scrollHeight - box.clientHeight, input.current)) return keep(box, 'mark');")
  })
})

describe('a row put back by a whole-pixel scroll is held at its place (carriedTop)', () => {
  it('a part of a pixel off its place is the scroll\'s rounding: the place is kept, and ten such steps never add up', () => {
    expect(carriedTop(277.1, 276.7)).toBe(277.1)
    expect(carriedTop(277.1, 277.6)).toBe(277.1)
    // Ten steps of 23.4 px above the row, each scrolled 23: held from where it stood, 4 px in all.
    let held = 277.1, top = 277.1, drifted = 277.1
    for (let i = 0; i < 10; i++) {
      top -= 23.4
      const to = Math.round(held - top)
      top += to
      held = carriedTop(held, top)
      drifted += Math.round(23.4) - 23.4
    }
    expect(Math.abs(top - 277.1)).toBeLessThan(1)
    expect(Math.abs(drifted - 277.1)).toBeGreaterThan(3.9)
  })
  it('a pixel or more off is where the row stands now (the scroll could not hold it)', () => {
    expect(carriedTop(277.1, 276.1)).toBe(276.1)
    expect(carriedTop(277.1, 240)).toBe(240)
  })
})
