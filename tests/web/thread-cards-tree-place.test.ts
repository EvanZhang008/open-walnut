/**
 * Each view of the Threads list keeps its own place, and the Tree marks the row he came from
 * (web/src/components/org/thread-cards-tree-model.ts placesOf, restoredTop; the mark is
 * thread-cards-tree.tsx treeNav `current`, drawn by TreeFrame's rows). List and Tree are drawn in one scroll box: a view's place is saved
 * when he leaves it and taken again when he comes back by the switch; with none saved it starts at
 * its top. A row of the Tree that took him to a card is saved with its distance from the box's top,
 * so the Tree comes back with that row where it was even when rows moved while he was away.
 *
 * The guard of the class: the Tree's body is drawn, and for every row it draws a key for, that key is
 * `aria-current` exactly when its row is the one he came from. The rows are read from what is drawn,
 * so a new kind of row that opens a card and is not marked fails here. Made-up threads only.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { PLACES_MAX, firstShown, inFamilies, parentsHere, restoredTop, rowReadIn } from '../../web/src/components/org/thread-cards-tree-model'
import { forgetPlaces, keepPlace, placesOf } from '../../web/src/components/org/thread-place-store'
import { TreeFrame } from '../../web/src/components/org/thread-cards-tree'
import { ThreadFoldedItem } from '../../web/src/components/org/thread-fold'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
function thread(id: string, title: string, min: number, extra: Record<string, unknown> = {}): OrgThread {
  return { id, title, state: 'answered', createdAt: at(min), updatedAt: at(min + 1), messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }], ...extra } as unknown as OrgThread
}
const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: at(0), via: 'said' } })
const from = (task: string, title: string) => ({ owner: { task_id: task, title } })
const PARENT = 'tp-abcdef123456'
const all = [
  thread('th-aaaaaa000001', 'Release the catalogue', 1),
  thread('th-aaaaaa000002', 'Pick the cover', 2, under('th-aaaaaa000001')),
  thread('th-aaaaaa000003', 'Book the van', 3, under(PARENT, 'Office move')),
  thread('th-bbbbbb000001', 'Order the paper', 7, from('task-paper', 'Paper supply')),
  thread('th-cccccc000001', 'Repaint the gate', 10, { movedTo: { task: 'task-gate', title: 'Gate paint', at: at(11), by: 'agent' }, closed: { how: 'dropped', at: at(11), by: 'agent' } }),
]
const families = inFamilies({ open: all }, ['open'], parentsHere(all))

describe('each view keeps its own place', () => {
  it('a view with no place saved starts at its top', () => {
    expect(restoredTop(undefined, { top: 480, root: -480, row: null })).toBe(0)
    expect(restoredTop(undefined, { top: 480, root: -480, row: 120 })).toBe(0)
  })

  it('a view left by the switch comes back with the list\'s top where it stood', () => {
    // Left 900 px down; entered at the box's top.
    expect(restoredTop({ root: -900 }, { top: 0, root: 0, row: null })).toBe(900)
    // Entered somewhere else (the other view's scroll): the same place.
    expect(restoredTop({ root: -900 }, { top: 300, root: -300, row: null })).toBe(900)
    expect(restoredTop({ root: 12 }, { top: 0, root: 0, row: null })).toBe(0)
  })

  it('the row a place is read by is one whose head he sees, never one cut by the edge that may come back shorter', () => {
    const rows = [{ id: 'above', top: -400, bottom: 20 }, { id: 'cut', top: 20, bottom: 320 }, { id: 'typing', top: 328, bottom: 900 }]
    expect(rowReadIn(rows, 100, 900)?.id).toBe('typing')
    // One tall card he reads, the next one's head only at the foot of the view: the tall one.
    expect(rowReadIn([{ id: 'tall', top: -400, bottom: 780 }, { id: 'next', top: 788, bottom: 1_200 }], 100, 900)?.id).toBe('tall')
    expect(rowReadIn([], 100, 900)).toBeNull()
  })

  it('the place is what he saw, whatever room the box\'s keeper kept above the list', () => {
    // He left at scroll 1238 with 973 px of room above the list: the list's top stood 265 px above the box's.
    const place = { root: 973 - 1238 }
    // Back, the room gone: scroll 265 is that place, not 1238.
    expect(restoredTop(place, { top: 0, root: 0, row: null })).toBe(265)
    // Back with other room above the list (113 px): 378.
    expect(restoredTop(place, { top: 0, root: 113, row: null })).toBe(378)
  })

  it('a Tree left by a row comes back with that row where it was, wherever the row stands now', () => {
    const place = { root: -240, row: { id: 'th-aaaaaa000001', offset: 150 } }
    // Nothing moved: the row is 150 px from the top at scroll 240.
    expect(restoredTop(place, { top: 240, root: -240, row: 150 })).toBe(240)
    // The Tree opened at its top, the row now 390 px down the box: scroll 240 puts it back at 150.
    expect(restoredTop(place, { top: 0, root: 0, row: 390 })).toBe(240)
    // A reply moved three rows above it (108 px) while he was away: the row is back at 150, not the old scroll position.
    expect(restoredTop(place, { top: 0, root: 0, row: 498 })).toBe(348)
    // A row above it closed (54 px): 186.
    expect(restoredTop(place, { top: 0, root: 0, row: 336 })).toBe(186)
    // It moved to the Tree's first row: the top.
    expect(restoredTop(place, { top: 0, root: 0, row: 40 })).toBe(0)
    // The row is gone (closed into a fold): the list's top where it stood.
    expect(restoredTop(place, { top: 0, root: 0, row: null })).toBe(240)
  })

  it('the List\'s place is the card he reads: the first that shows below the bar, put back where its top stood', () => {
    // The box's top at 100, the bar's bottom at 168. A card cut by the bar still shows below it: it is the one he reads.
    const rows = [{ id: 'a', top: -400, bottom: 120 }, { id: 'b', top: 128, bottom: 168.5 }, { id: 'c', top: 60, bottom: 900 }, { id: 'd', top: 908, bottom: 1300 }]
    expect(firstShown(rows, 168)?.id).toBe('c')
    expect(firstShown(rows, 100)?.id).toBe('a')
    expect(firstShown([], 168)).toBeNull()
    expect(firstShown(rows, 2000)).toBeNull()
    // Saved as the Tree's row is: its top 40 px above the box's top. Back in a list whose cards above
    // it are still their titles (it stands 310 px down), the box scrolls to put it there again.
    const place = { root: -5200, row: { id: 'c', offset: -40 } }
    expect(restoredTop(place, { top: 0, root: 0, row: 310 })).toBe(350)
    // The cards above it drew and pushed it down: taken again, the same card at the same place.
    expect(restoredTop(place, { top: 350, root: -350, row: 1290 })).toBe(1680)
    // The card is gone: the list's top where it stood.
    expect(restoredTop(place, { top: 0, root: 0, row: null })).toBe(5200)
  })

  it('the places are kept by node and view, outside the list: a list that left the page finds its own again', () => {
    forgetPlaces()
    expect(placesOf('task-lead')).toEqual({ node: 'task-lead' })
    keepPlace('task-lead', 'list', { root: -5000, row: { id: 'th-aaaaaa000002', offset: 52 } })
    keepPlace('task-lead', 'tree', { root: -240 })
    keepPlace('task-other', 'list', { root: -90 })
    // Another node's list, and the other view, never move it.
    expect(placesOf('task-lead')).toEqual({ node: 'task-lead', list: { root: -5000, row: { id: 'th-aaaaaa000002', offset: 52 } }, tree: { root: -240 } })
    expect(placesOf('task-other')).toEqual({ node: 'task-other', list: { root: -90 } })
    // The newest place of a view replaces the one before.
    keepPlace('task-lead', 'list', { root: 0 })
    expect(placesOf('task-lead').list).toEqual({ root: 0 })
    expect(placesOf('task-lead').tree).toEqual({ root: -240 })
  })

  it('keeps the nodes he left last, PLACES_MAX at most', () => {
    forgetPlaces()
    keepPlace('first', 'list', { root: -1 })
    for (let i = 0; i < PLACES_MAX - 1; i++) keepPlace(`n${i}`, 'list', { root: -i })
    // Left again: no longer the oldest.
    keepPlace('first', 'tree', { root: -2 })
    keepPlace('one-more', 'list', { root: -3 })
    expect(placesOf('first')).toEqual({ node: 'first', list: { root: -1 }, tree: { root: -2 } })
    expect(placesOf('n0')).toEqual({ node: 'n0' })
    expect(placesOf('one-more').list).toEqual({ root: -3 })
  })

  it('the list keeps no place of its own, saves it as it leaves the page, and takes it as it comes', () => {
    const file = readFileSync(join(process.cwd(), 'web/src/components/org/thread-cards-tree.tsx'), 'utf8')
    const hook = file.slice(file.indexOf('export function useCardsTree'))
    // A place in a ref of the list goes with the list (a look at another tab put it back at its top).
    expect(hook).not.toMatch(/useRef<ViewPlaces/)
    expect(hook).toMatch(/keepPlace\(list, shown,/)
    expect(hook).toMatch(/return \(\) => \{ his\.stop\(\); stop\(\); leave\(\); \};/)
    // As it leaves it stores the place read at rest and reads no box: the page is dirty in that commit,
    // and each read there laid the new page out (home-to-org-commit-reads.ts, Org > Home).
    const leave = hook.slice(hook.indexOf('const leave = useLeanCallback('), hook.indexOf('const leaveFor = useLeanCallback'))
    expect(leave).toMatch(/keepPlace\(list, shown, at\.place\)/)
    for (const read of ['readPlace(', 'scrollBoxOf(', 'getBoundingClientRect', 'getComputedStyle', 'clientHeight', 'scrollTop', 'rowRead(', 'listTopIn(', 'root.current']) expect(leave.includes(read), `${read} as the list leaves`).toBe(false)
    expect(hook).toMatch(/afterScrollOf\(\(\) => root\.current, note\)/)
    expect(hook).toMatch(/if \(back\(\)\) entering\.current = \{ view: shown, restore: true \};/)
  })
})

/** The Tree's rows as they are drawn with `came` the row he came from: each row's id, its indent and whether it is marked. */
function drawnRows(came: string | null): Array<{ id: string; current: boolean; depth: string | null; from: string | null }> {
  const nav = { open: () => {}, current: (t: OrgThread) => t.id === came }
  const html = renderToStaticMarkup(createElement(TreeFrame, { treeRef: { current: null }, nav, name: 'Lead', families, hint: true },
    createElement('ul', null, ...families.lists.open.map((t) => createElement(ThreadFoldedItem, { key: t.id, t, badge: threadBadge(t, true, Date.parse(at(60))), onShow: () => {} })))))
  const { document } = parseHTML(`<html><body>${html}</body></html>`)
  return Array.from(document.querySelectorAll('li[data-thread-id]')).map((row) => ({
    id: (row as Element).getAttribute('data-thread-id') ?? '',
    current: (row as Element).getAttribute('aria-current') === 'true',
    depth: (row as Element).getAttribute('data-depth'),
    from: (row as Element).querySelector('[data-testid="org-thread-from"]')?.textContent ?? null,
  }))
}

describe('the row he came from', () => {
  const rows = drawnRows(null)

  it('the Tree draws the list\'s folded row for every kind of thread, none marked with no row picked', () => {
    const ids = rows.map((k) => k.id)
    expect(ids, 'a sub-thread').toContain('th-aaaaaa000002')
    expect(ids, 'a sub-thread of a named parent').toContain('th-aaaaaa000003')
    expect(ids, 'a thread of a task below').toContain('th-bbbbbb000001')
    expect(ids, 'a moved thread').toContain('th-cccccc000001')
    expect(new Set(ids).size, 'one row per thread').toBe(ids.length)
    expect(rows.filter((k) => k.current)).toEqual([])
    // A sub-thread is one indent in; a row names the task its card names.
    expect(Object.fromEntries(rows.map((k) => [k.id, k.depth]))).toMatchObject({ 'th-aaaaaa000001': '0', 'th-aaaaaa000002': '1', 'th-aaaaaa000003': '1', 'th-bbbbbb000001': '0' })
    expect(rows.find((k) => k.id === 'th-bbbbbb000001')!.from).toBe('From Paper supply')
    expect(rows.find((k) => k.id === 'th-aaaaaa000001')!.from).toBeNull()
  })

  it.each(rows.map((k) => [k.id] as const))('%s: its row is marked exactly when it is the row he came from', (id) => {
    expect(id).not.toBe('')
    for (const row of drawnRows(id)) expect(row.current, `${row.id} with ${id} picked`).toBe(row.id === id)
  })

  it('marks nothing when the row he picked is no longer drawn', () => {
    expect(drawnRows('th-dddddd000009').filter((k) => k.current)).toEqual([])
  })
})

/**
 * A place the box cannot reach yet is taken again only while the pane settles, by the one rule for
 * that (thread-focus.ts whileSettling: his input ends it, and it ends by itself once the list is
 * drawn, FILLING_MAX_MS at most). A wait of its own with no end wrote the box's scroll long after he
 * came back: a card he opened minutes later was pushed away, and a jump to a card was undone
 * (2026-12-22 review).
 */
describe('the place is taken again by the one settling rule, never by a wait of its own', () => {
  const src = (rel: string): string => readFileSync(join(process.cwd(), 'web/src/components/org', rel), 'utf8')
  it('the view keeps no observer, listener or frame loop for it', () => {
    const file = src('thread-cards-tree.tsx')
    // The hook that saves and takes the places (the file's last function).
    const hook = file.slice(file.indexOf('export function useCardsTree'))
    expect(hook.length).toBeGreaterThan(1000)
    expect(hook).toMatch(/whileSettling\(/)
    for (const own of ['ResizeObserver', 'addEventListener(', 'requestAnimationFrame', 'setInterval(', 'setTimeout(']) expect(hook.includes(own), `${own} in useCardsTree`).toBe(false)
  })
  it('the rule ends on his input, when the list is drawn, and at its bound', () => {
    const focus = src('thread-focus.ts')
    const rule = focus.slice(focus.indexOf('export function whileSettling'), focus.indexOf('function scrollToTop'))
    // One that picks no place while his card is a title still ends it as that card is drawn (settling-waits-for-the-card.test.ts).
    expect(rule).toContain('untilHisInput((e) => (waits?.(e) ? (acted = true) : stop()))')
    expect(rule).toMatch(/querySelector\(STAND_IN\) && Date\.now\(\) - from < FILLING_MAX_MS/)
    expect(rule).toMatch(/setTimeout\(ends, SETTLE_MS\)/)
    // The card brought to the top is held by the same rule, with no loop of its own.
    const top = focus.slice(focus.indexOf('function scrollToTop'), focus.indexOf('export function useFocusedThread'))
    expect(top).toMatch(/return whileSettling\(/)
    expect(top.includes('new ResizeObserver')).toBe(false)
  })
})
