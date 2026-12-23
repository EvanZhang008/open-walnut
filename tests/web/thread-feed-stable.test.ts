/**
 * A Threads list that keeps still (experiment threads_feed_stable): the parts that need no browser.
 *
 *  - where a new card lands (web/src/components/org/useFeedHold.ts landingOf): R1 a place in the view
 *    with something below waits, R2 one with nothing below lands, R3 a place above the view or before
 *    every row he sees lands above (the keeper holds), R4 one below lands;
 *  - the sections the feed reads, one rule for the groups and the plain list (useThreadsHold.ts
 *    feedSections): the plain list's open cards, snoozed, in progress and closed, each open only as
 *    its fold says;
 *  - the cards drawn with their dots (FeedDots.tsx feedItems): the waiting ones left out, one dot at
 *    the place of each run of them beside a drawn card, none for a section with nothing drawn (its
 *    dot is in the root's layer);
 *  - the second wall (kept-order.ts keptOrder): within one visit a card that stays in its section
 *    keeps the place it was drawn at, whatever order a later read serves; only a card entering it is
 *    placed by the key, after the nearest kept card the key puts before it.
 * The browser side (nothing he sees moves, the dots, his click and Enter, his return) is
 * tests/e2e/browser/thread-feed-stable.spec.ts and thread-feed-stable-rules.spec.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { landingOf } from '../../web/src/components/org/useFeedHold'
import { feedSections } from '../../web/src/components/org/useThreadsHold'
import { feedItems } from '../../web/src/components/org/FeedDots'
import { keptOrder } from '../../web/src/components/org/kept-order'
import type { FeedHold } from '../../web/src/components/org/useFeedHold'

const card = (id: string): OrgThread => ({ id, title: `Row ${id}`, state: 'answered', createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T08:00:00.000Z', messages: [] }) as OrgThread
const VIEW = { top: 100, bottom: 700 }

describe('where a new card lands (landingOf)', () => {
  it('R1: a place in the view with something he sees below it waits', () => {
    expect(landingOf(400, VIEW, true, 900)).toBe('wait')
  })
  it('R2: in the view with nothing below it (the list ends there) it lands at once', () => {
    expect(landingOf(400, VIEW, true, 401)).toBe('now')
  })
  it('R3: above the view, or before every row he sees (the very top of the list), it lands above', () => {
    expect(landingOf(60, VIEW, true, 900)).toBe('above')
    expect(landingOf(101, VIEW, true, 900)).toBe('above')
    expect(landingOf(300, VIEW, false, 900)).toBe('above')
  })
  it('R4: below the view, no mark; nothing to measure, it lands', () => {
    expect(landingOf(699.5, VIEW, true, 900)).toBe('below')
    expect(landingOf(null, VIEW, true, 900)).toBe('now')
  })
})

describe('the sections of a list (feedSections)', () => {
  const folds = (open: Partial<Record<'hidden' | 'snoozed' | 'closed', boolean>>) => ({
    hidden: { open: !!open.hidden, set: () => {} }, snoozed: { open: !!open.snoozed, set: () => {} }, closed: { open: !!open.closed, set: () => {} },
  })
  it('the plain list: its open cards always, the folded lists as their folds say, in the order they are drawn', () => {
    const s = feedSections([card('a')], null, new Set(), { hidden: [card('h')], snoozed: [], closed: [card('c')], folds: folds({ hidden: true }) })
    expect(Object.keys(s.lists)).toEqual(['open', 'snoozed', 'hidden', 'closed'])
    expect([...s.open].sort()).toEqual(['hidden', 'open'])
  })
  it('the groups: each group, open as shown', () => {
    const groups = { needs: [card('n')], read: [card('r')] }
    const s = feedSections([], groups, new Set(['needs']), { hidden: [], snoozed: [], closed: [], folds: folds({}) })
    expect(s.lists).toBe(groups)
    expect([...s.open]).toEqual(['needs'])
  })
})

describe('the cards drawn with their dots (feedItems)', () => {
  const feed = (waiting: string[]): FeedHold => ({ waiting: new Set(waiting), dots: [], above: null, land: () => {}, seen: () => {} })
  // A drawn card is what `draw` gave; a dot is an element whose props name the cards waiting there.
  const shape = (nodes: unknown[]) => nodes.map((x) => {
    const el = x as { key: string; props?: { ids?: string[] } }
    return el.props?.ids ? `dot:${el.props.ids.join('+')}` : el.key
  })
  const draw = (t: OrgThread) => ({ key: t.id }) as never
  it('nothing waits: every card, no dot', () => {
    expect(shape(feedItems([card('a'), card('b')], feed([]), draw))).toEqual(['a', 'b'])
  })
  it('one dot where each run of waiting cards lands, beside a drawn card', () => {
    expect(shape(feedItems([card('a'), card('n1'), card('n2'), card('b'), card('n3')], feed(['n1', 'n2', 'n3']), draw))).toEqual(['a', 'dot:n1+n2', 'b', 'dot:n3'])
  })
  it('a section with nothing drawn draws no dot of its own (the layer has it)', () => {
    expect(shape(feedItems([card('n1')], feed(['n1']), draw))).toEqual([])
  })
})

describe('a card that stays in its section keeps its drawn place within a visit (keptOrder)', () => {
  const ids = (l: readonly OrgThread[]) => l.map((t) => t.id)
  it('the first draw is the server\'s order, the same list back when nothing moved', () => {
    const list = [card('a'), card('b'), card('c')]
    expect(keptOrder(list, undefined)).toBe(list)
    expect(keptOrder(list, ['a', 'b', 'c'])).toBe(list)
  })
  it('a read that serves the kept cards in another order moves none of them', () => {
    expect(ids(keptOrder([card('c'), card('a'), card('b')], ['a', 'b', 'c']))).toEqual(['a', 'b', 'c'])
  })
  it('a card entering goes after the nearest kept card the key puts before it, first when none is', () => {
    expect(ids(keptOrder([card('a'), card('b'), card('n'), card('c')], ['a', 'b', 'c']))).toEqual(['a', 'b', 'n', 'c'])
    expect(ids(keptOrder([card('n'), card('a'), card('b')], ['a', 'b']))).toEqual(['n', 'a', 'b'])
    // Two kept cards the read swapped: the new one stays after the one the key put before it.
    expect(ids(keptOrder([card('b'), card('n'), card('a')], ['a', 'b']))).toEqual(['a', 'b', 'n'])
  })
  it('a card that left is gone, and one that comes back enters again', () => {
    expect(ids(keptOrder([card('a'), card('c')], ['a', 'b', 'c']))).toEqual(['a', 'c'])
    expect(ids(keptOrder([card('a'), card('c'), card('b')], ['a', 'c']))).toEqual(['a', 'c', 'b'])
  })
})

describe('a card with new content is placed again, newest first; any other card keeps its drawn place', () => {
  const key = (t: { id: string; at: string }) => `${t.id} ${t.at}`
  const c = (id: string, at: string) => ({ id, at })
  const ids = (l: readonly { id: string }[]) => l.map((t) => t.id)
  it('new content moves the card to where the list orders it, and a write that changes no content moves none', () => {
    const drawn = [c('a', '3'), c('b', '2'), c('c', '1')].map(key)
    // c got new content: the list (newest first) leads with it, and so does the page.
    expect(ids(keptOrder([c('c', '4'), c('a', '3'), c('b', '2')], drawn, key))).toEqual(['c', 'a', 'b'])
    // The list's order moved with no new content on any card: the page holds.
    expect(ids(keptOrder([c('b', '2'), c('a', '3'), c('c', '1')], drawn, key))).toEqual(['a', 'b', 'c'])
  })
})
