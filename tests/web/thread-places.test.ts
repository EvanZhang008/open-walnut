/** The places a node's Threads come from and what his choice of them shows (web/src/components/org/thread-places.ts). Made-up names. */
import { describe, expect, it } from 'vitest'
import { NO_CHOICE, choiceShowing, hiddenHere, hiddenPlaces, isPlaceChoice, kidsOf, placeAt, placeOf, placeShows, placeSteps, placeTick, placeTree, showHiddenHere, tickPlace, type PlaceThread, type PlaceViewer, type PlacedThread } from '../../web/src/components/org/thread-places'

const HOME = { id: 'v1', title: 'Home VP' }, BAKERY = { id: 'v2', title: 'Bakery VP' }
const row = (id: string, where?: PlaceThread['where'], over: Partial<PlaceThread> = {}): PlaceThread => ({ id, ...(where ? { where, owner: { task_id: `o-${id}`, title: id } } : {}), ...over })
const kitchen = (id: string, leader: string) => row(id, { project: 'Kitchen', vp: HOME, leader: { id: leader, title: leader } })
const ROWS = [
  row('a'), kitchen('b', 'doors'), kitchen('c', 'doors'), kitchen('d', 'pipes'),
  row('e', { project: 'Garden', vp: HOME, leader: { id: 'herbs', title: 'herbs' } }),
  row('f', { vp: HOME }), row('g', { project: 'Ovens', vp: BAKERY, leader: { id: 'bread', title: 'bread' } }), row('h', undefined, { owner: { task_id: 'x', title: 'x' } }),
]
const placed = (rows: readonly PlaceThread[], viewer: PlaceViewer = 'main'): PlacedThread[] => rows.map((t) => { const steps = placeSteps(t, viewer, 'CEO'); return { id: t.id, at: placeOf(steps), steps, needs: true, closed: !!t.closed } })
const tree = (rows = ROWS, viewer: PlaceViewer = 'main', hidden: string[] = [], rank = new Map<string, number>(), seen = new Map()) => placeTree(placed(rows, viewer), hidden, rank, seen)
const KITCHEN = 'vp:v1/p:kitchen', GARDEN = 'vp:v1/p:garden'
const shown = (c = NO_CHOICE, rows = ROWS) => placed(rows).filter((t) => placeShows(t.at, c)).map((t) => t.id).join('')

describe('the places of a Threads list', () => {
  it('the CEO reads VPs first, then projects, then leaders, each with what needs him', () => {
    const top = tree()
    expect(top.map((p) => [p.label, p.count])).toEqual([['Asked CEO directly', 1], ['Home VP', 5], ['A task below', 1], ['Bakery VP', 1]])
    expect(top[1]!.kids.map((p) => [p.label, p.count])).toEqual([['Asked Home VP directly', 1], ['Kitchen', 3], ['Garden', 1]])
    expect(placeAt(top, KITCHEN)!.kids.map((p) => [p.label, p.count])).toEqual([['doors', 2], ['pipes', 1]])
  })
  it('a VP starts at its projects, a task that leads others at the tasks below it, and every thread has one place', () => {
    expect(tree(ROWS, 'lead').map((p) => p.label)).toContain('Kitchen')
    expect(tree([kitchen('b', 'doors'), kitchen('d', 'pipes')], 'task').map((p) => p.label)).toEqual(['doors', 'pipes'])
    for (const viewer of ['main', 'lead', 'task'] as const) expect(tree(ROWS, viewer).reduce((n, p) => n + p.count, 0), viewer).toBe(ROWS.length)
  })
  it('a slash in a project\'s name is no level, and one project never covers another that begins with its name', () => {
    const rows = [row('a', { project: 'Food', leader: { id: 't1', title: 't1' } }), row('b', { project: 'Food/Wine', leader: { id: 't2', title: 't2' } })]
    expect(tree(rows, 'lead').map((p) => p.count)).toEqual([1, 1])
    expect(placed(rows, 'lead').filter((t) => placeShows(t.at, { only: 'p:food', hidden: [] })).map((t) => t.id)).toEqual(['a'])
  })
  it('a place with one place below it still opens when that one holds several: the way to a leader is never shut', () => {
    const under = (leaders: string[]) => tree(leaders.map((l) => row(l, { project: 'Ovens', vp: BAKERY, leader: { id: l, title: l } })))[0]!
    expect(kidsOf(under(['t1', 't2'])).map((p) => p.label)).toEqual(['t1', 't2'])
    expect(kidsOf(under(['t1']))).toEqual([])
  })
  it('no row moves while he is there: a place keeps its order when counts change, stays when its last thread leaves, and a new one comes last', () => {
    const rank = new Map<string, number>(), seen = new Map()
    tree(ROWS, 'main', [], rank, seen)
    const later = tree([row('n', { project: 'Books', vp: { id: 'v3', title: 'Study VP' } }), ...['1', '2', '3', '4', '5', '6'].map((i) => row(i, { project: 'Ovens', vp: BAKERY })), row('a')], 'main', [], rank, seen)
    expect(later.map((p) => [p.label, p.count])).toEqual([['Asked CEO directly', 1], ['Home VP', 0], ['A task below', 0], ['Bakery VP', 6], ['Study VP', 1]])
  })
})

describe('what his choice shows', () => {
  it('one place, all places, and all but the ones he hid', () => {
    expect(shown()).toBe('abcdefgh')
    expect(shown({ ...NO_CHOICE, only: KITCHEN })).toBe('bcd')
    expect(shown({ ...NO_CHOICE, only: `${KITCHEN}/t:doors` })).toBe('bc')
    expect(shown({ ...NO_CHOICE, hidden: [KITCHEN] })).toBe('aefgh')
  })
  it('looking at a place leaves what he hid as it was, and a hidden place he looks at shows', () => {
    const c = { ...NO_CHOICE, hidden: [GARDEN] }
    expect(shown({ ...c, only: 'vp:v1' })).toBe('bcdf')
    expect(shown({ ...c, only: GARDEN })).toBe('e')
  })
  it('a tick hides a place and the counts leave it out; hiding the place he looks at goes back to all', () => {
    const c = tickPlace({ ...NO_CHOICE, only: `${KITCHEN}/t:doors` }, tree(), KITCHEN)
    expect(c).toEqual({ only: null, hidden: [KITCHEN], kind: 'all' })
    const top = tree(ROWS, 'main', c.hidden)
    expect([placeAt(top, 'vp:v1')!.count, placeAt(top, KITCHEN)!.count]).toEqual([2, 3])
    expect([placeTick(placeAt(top, 'vp:v1')!, c.hidden), placeTick(placeAt(top, KITCHEN)!, c.hidden)]).toEqual(['some', 'none'])
    expect(hiddenHere(placed(ROWS), c)).toBe(3)
    expect(hiddenHere(placed(ROWS), { ...c, only: 'vp:v2' }), 'nothing hidden in the place he looks at').toBe(0)
  })
  it('Show them brings back what he hid of the place he looks at, and nothing else he hid', () => {
    const c = { ...NO_CHOICE, hidden: [GARDEN, 'vp:v2'] }
    expect(showHiddenHere({ ...c, only: 'vp:v1' }).hidden).toEqual(['vp:v2'])
    expect(showHiddenHere(c).hidden).toEqual([])
  })
  it('a hidden place that is not here now is no row to count, and stays hidden', () => {
    expect(hiddenPlaces(tree(), [GARDEN, 'vp:gone'])).toBe(1)
  })
  it('a tick inside a hidden place brings back that one alone', () => {
    const c = tickPlace({ ...NO_CHOICE, hidden: ['vp:v1'] }, tree(), `${KITCHEN}/t:pipes`)
    expect(shown(c)).toBe('adgh')
    expect(shown(tickPlace(c, tree(), 'vp:v1'))).toBe('abcdefgh')
  })
  it('a jump to a thread his choice leaves out shows it and keeps what he hid', () => {
    const at = placed(ROWS)[4]!.at
    expect(choiceShowing({ ...NO_CHOICE, only: KITCHEN }, at)).toEqual(NO_CHOICE)
    const c = choiceShowing({ ...NO_CHOICE, hidden: [GARDEN] }, at)
    expect([shown(c), c.hidden]).toEqual(['e', [GARDEN]])
  })
  it('takes back only a choice it could have kept', () => {
    expect(isPlaceChoice(NO_CHOICE)).toBe(true)
    for (const v of [null, 'all', {}, { only: 3, hidden: [], kind: 'all' }, { only: null, hidden: [1], kind: 'all' }, { only: null, hidden: [], kind: 'x' }]) expect(isPlaceChoice(v)).toBe(false)
  })
})
