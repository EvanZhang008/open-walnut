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
 *  - the second wall (kept-order.ts keptOrder): wherever he is (at the very top too, typing or
 *    not, back at the window or not), a card that stays in its section keeps the place this visit
 *    drew it at, whatever order a later read serves and whatever new content it got; only a card
 *    entering it is placed by the order, after the nearest kept card the order puts before it. The
 *    true order is what a new visit draws (the list mounted anew: nothing drawn yet).
 * The browser side (nothing he sees moves, the dots, his click and Enter, his return) is
 * tests/e2e/browser/thread-feed-stable.spec.ts and thread-feed-stable-rules.spec.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { landingOf } from '../../web/src/components/org/useFeedHold'
import { feedSections } from '../../web/src/components/org/useThreadsHold'
import { feedItems } from '../../web/src/components/org/FeedDots'
import fs from 'node:fs'
import { inDrawnSection, keptOrder, withBack } from '../../web/src/components/org/kept-order'
import { showsNewAtTop } from '../../web/src/components/org/shows-new-at-top'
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
  it('a waiting card he dealt with in a card floating over the page has no dot; one beside it that is new keeps the dot of both', () => {
    const quiet = { ...feed(['n1', 'n2', 'n3']), quiet: new Set(['n1', 'n3']) }
    expect(shape(feedItems([card('a'), card('n1'), card('n2'), card('b'), card('n3')], quiet, draw))).toEqual(['a', 'dot:n1+n2', 'b'])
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
  it('cards his Undo of a Hide all puts back stand where they stood, wherever the true order has them now', () => {
    const left = new Map([['b', ['a']], ['c', ['a', 'b']]]), now = [card('a'), card('d'), card('e'), card('c'), card('b')]
    const drawn = withBack(['a', 'd', 'e'], ids(now), left, () => true)
    expect(ids(keptOrder(now, drawn))).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(withBack(['a', 'd', 'e'], ids(now), left, () => false), 'one that comes back by itself enters by the true order').toEqual(['a', 'd', 'e'])
    expect(withBack(['d'], ['d', 'b'], left, () => true), 'what stood over it is gone: first').toEqual(['b', 'd'])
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

describe('a card he is in stays in the section it was drawn in (inDrawnSection)', () => {
  const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const drawn = new Map([['read', ['a', 'b']], ['working', ['c']]])
  it('a reply that makes a Working card one to read leaves it there while he is in it, and only then', () => {
    const lists = { read: [c, a, b], working: [] as Array<{ id: string }> }
    expect(inDrawnSection(lists, drawn, () => new Set<string>(['c']))).toEqual({ read: [a, b], working: [c] })
    expect(inDrawnSection(lists, drawn, () => new Set<string>(['a']))).toBe(lists)
    expect(inDrawnSection(lists, drawn, () => new Set<string>())).toBe(lists)
  })
  it('asks where he is, which measures the page, only when a drawn card changed its section', () => {
    let asked = 0
    const inside = () => { asked++; return new Set(['c']) }
    const news = { id: 'n' }
    const plain = { read: [news, b, a], working: [c] }
    expect(inDrawnSection(plain, drawn, inside)).toBe(plain)
    expect(asked).toBe(0)
    inDrawnSection({ read: [c, a, b], working: [] }, drawn, inside)
    expect(asked).toBe(1)
  })
  it('a section no longer drawn does not hold it', () => {
    const lists = { read: [c, a, b] }
    expect(inDrawnSection(lists, drawn, () => new Set<string>(['c']))).toBe(lists)
  })
})

describe('one rule for a new card and a card with new content, wherever he is: a drawn card keeps its place for the whole visit, the true order is a new visit\'s (keptOrder)', () => {
  const c = (id: string, at: string) => ({ id, at })
  const ids = (l: readonly { id: string }[]) => l.map((t) => t.id)
  const drawn = ['a', 'b', 'c']
  // c got new content, and n is new: the list (newest first) leads with them.
  const list = [c('n', '5'), c('c', '4'), c('a', '3'), c('b', '2')]
  it('scrolled down or typing: nothing is placed again; new content keeps its card where it was drawn, a new card enters by the order', () => {
    expect(ids(keptOrder(list, drawn))).toEqual(['n', 'a', 'b', 'c'])
    expect(ids(keptOrder([c('c', '4'), c('a', '3'), c('b', '2')], drawn))).toEqual(['a', 'b', 'c'])
  })
  it('a new visit (the list mounted anew, nothing drawn yet): the true order, the card with new content at the top of its section', () => {
    expect(keptOrder(list, undefined)).toBe(list)
    expect(ids(keptOrder([c('c', '4'), c('a', '3'), c('b', '2')], undefined))).toEqual(['c', 'a', 'b'])
    // Within the visit the same read moves nothing, at the very top and not typing too.
    expect(ids(keptOrder([c('c', '4'), c('a', '3'), c('b', '2')], drawn))).toEqual(['a', 'b', 'c'])
  })
  it('wherever he is the order is the kept one: the shared rule never frees it, and the order has no way to ask', () => {
    const at = [{ atTop: true, typing: false }, { atTop: true, typing: true }, { atTop: false, typing: false }, { atTop: false, typing: true }]
    expect(at.map((a) => showsNewAtTop(a))).toEqual([false, false, false, false])
    // One order whatever the place: keptOrder takes the list and what was drawn, nothing of where he is.
    expect(keptOrder.length).toBe(2)
    expect(ids(keptOrder(list, drawn))).toEqual(['n', 'a', 'b', 'c'])
    const order = fs.readFileSync(`${process.cwd()}/web/src/components/org/kept-order.ts`, 'utf8')
    expect(order, 'no second order function that could draw the true order within a visit').not.toMatch(/orderNow|free\b/)
  })
  it('the list keeps the order of the visit whoever asks, and keeps no content key of its own', () => {
    const order = fs.readFileSync(`${process.cwd()}/web/src/components/org/kept-order.ts`, 'utf8')
    const hold = fs.readFileSync(`${process.cwd()}/web/src/components/org/useThreadsHold.ts`, 'utf8')
    expect(order).toContain('out[key] = keptOrder(list, were && from ? withBack(')
    // The hook itself never draws the true order within a visit: no ask of his, no return, no rule.
    expect(order.slice(order.indexOf('export function useKeptOrder'))).not.toMatch(/orderNow|top\.free|back\.current|addEventListener/)
    expect(hold).toContain('const kept = useKeptOrder(stable, lists, inside, feedOf?.order, ')
    // Another order is another view, or his own press on the Time view's dot (thread-news.tsx useTimeTurn): never a write of the page's.
    expect(order).toContain('last.current.view === view ? last.current.drawn : NONE_DRAWN')
    expect(hold).not.toContain('changedForHimAt')
    expect(order).not.toContain('keyOf')
  })
})
