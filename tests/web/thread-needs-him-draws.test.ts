/**
 * The Threads tab's number is said for the node by the list drawn under it (thread-needs-him.ts
 * useNeedsHim): a count said again with the same cards in it draws the node that reads it. One send
 * on a card drew the node about two times more for a number that never moved (2026-12-30).
 *
 * Held here, with real React on a DOM, for every input the count reads (the names are read from
 * `NeedsHimList` in the source, so a new one is held from the day it is added):
 *   an input that is new with the same in it   the reader is drawn 0 times, the list keeps its set
 *   the same cards in another order            the same
 *   one card in for another                    the list has the new cards, the reader is drawn 0 times
 *   the cards that need him changed            the reader has the new number once the commit's own
 *                                              effects have run, with no timer and no frame between
 *   they changed in a draw React dropped       the reader has the new number at the list's next draw that
 *                                              reaches the page (2026-12-31: it kept the old one)
 *   the list counts no more (gone, not in      the reader reads the node's rows, at once
 *   groups, another node)
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { drawnGroups, groupThreads } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'
import { mountForDrops } from './helpers/dropped-draw'
import type { NeedsHimList } from '../../web/src/components/org/thread-needs-him'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({ threads_sweep: true }), useExperimental: () => true, experimentalOn: () => false }))

const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
const doc = dom.document as unknown as Document
const mod = await import('../../web/src/components/org/thread-needs-him')

const NOW = Date.UTC(2026, 11, 23, 10, 0, 30)
const at = (min: number) => new Date(NOW + min * 60_000).toISOString()
/** A decision that waits for him. */
const asks = (n: number): OrgThread => ({
  id: `th-00000000ae0${n}`, title: `Plan herb border ${n}`, state: 'needs', openedBy: 'node', reply: 'Dig it now or in spring?', replyAt: at(-60 + n),
  options: [{ id: 'o1', label: 'Now' }], messages: [], tasks: [], artifacts: [], createdAt: at(-60), updatedAt: at(-50 + n),
} as unknown as OrgThread)

/** What a list of `rows` hands the count, everything in it new. */
const inputs = (rows: OrgThread[], node = 'node-1'): NeedsHimList => ({
  node, place: 'org-rail', rows: structuredClone(rows), groups: drawnGroups(groupThreads(structuredClone(rows), NOW)),
  stays: new Map() as NeedsHimList['stays'], listed: new Set(rows.map((t) => t.id)), triage: new Set<string>(), shared: new Set<string>(), now: NOW,
})
/** The names of `NeedsHimList`, as the source has them. */
const FIELDS = (() => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/components/org/thread-needs-him.ts'), 'utf8')
  const body = /export interface NeedsHimList \{\n([\s\S]*?)\n\}/.exec(source)![1]!
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]! as keyof NeedsHimList)
})()
/** Whose list it is and where: they name the reader, and nothing is counted from them. */
const NAMES_THE_READER = new Set<string>(['node', 'place'])

/** What the tab read at each of its draws, and the set the list handed on at each of its own. */
let tab: Array<number | null>
let sets: Array<ReadonlySet<string> | null>
let root: ReturnType<typeof createRoot>
const Tab = ({ node, rows }: { node: string; rows: OrgThread[] }) => { tab.push(mod.useNeedsHimCount(node, rows)); return null }
const List = ({ list }: { list: NeedsHimList }) => { sets.push(mod.useNeedsHim(list)); return null }
/** The node's own rows: none needs him, so a tab that reads them says 0 and never a list's number. */
const OWN: OrgThread[] = []
const TAB = h(Tab, { key: 'tab', node: 'node-1', rows: OWN })
/** Draw these lists beside the tab (the same element each time: only what it reads draws it). No timer runs: what a frame or a timer would bring later is not seen. */
const draw = (...lists: Array<NeedsHimList | null>) => act(() => { root.render([TAB, ...lists.map((list, i) => (list ? h(List, { key: `list-${i}`, list }) : null))]) })

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  tab = []
  sets = []
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host as unknown as Element)
})
afterEach(() => { act(() => root.unmount()); vi.useRealTimers() })

describe('the same cards counted again', () => {
  const counted = FIELDS.filter((f) => !NAMES_THE_READER.has(f))

  it('every input of the count is made here', () => {
    expect(counted.length).toBeGreaterThan(5)
    expect(Object.keys(inputs([])).sort(), 'NeedsHimList has an input this file does not make: add it to `inputs`').toEqual([...FIELDS].sort())
  })

  it.each([...counted.map((f) => [f, [f]] as const), ['all of them', counted] as const])('new with the same in it: %s', (_name, fields) => {
    const first = inputs([asks(1), asks(2)])
    draw(first)
    expect(tab.at(-1)).toBe(2)
    const drawn = tab.length
    const again = inputs([asks(1), asks(2)])
    for (let i = 0; i < 3; i++) draw({ ...first, ...Object.fromEntries(fields.map((f) => [f, f === 'now' ? NOW + i + 1 : again[f]])) })
    expect(sets.length, 'the list itself was drawn').toBe(4)
    expect(tab.length - drawn, 'the tab drawn for a number that did not move').toBe(0)
    expect(new Set(sets).size, 'the sets the list handed on').toBe(1)
  })

  it('in another order, as an update of the lower card brings', () => {
    draw(inputs([asks(1), asks(2)]))
    const drawn = tab.length
    const moved = [{ ...asks(1), replyAt: at(-1), updatedAt: at(-1) }, asks(2)]
    expect(mod.needsHimOfRows(moved, NOW), 'the two change places').toEqual([...mod.needsHimOfRows([asks(1), asks(2)], NOW)].reverse())
    draw(inputs(moved))
    expect(tab.length - drawn, 'the tab drawn for a number that did not move').toBe(0)
    expect(new Set(sets).size, 'the sets the list handed on').toBe(1)
  })
})

describe('the cards that need him changed', () => {
  it('more and fewer: the tab has each number in the same commit\'s effects, drawn once, with nothing between', () => {
    draw(inputs([asks(1)]))
    expect(tab.at(-1)).toBe(1)
    tab = []
    draw(inputs([asks(1), asks(2), asks(3)]))
    expect(tab).toEqual([3])
    draw(inputs([asks(3)]))
    expect(tab).toEqual([3, 1])
    draw(inputs([]))
    expect(tab).toEqual([3, 1, 0])
    draw(inputs([asks(2)]))
    expect(tab).toEqual([3, 1, 0, 1])
  })

  it('one for another: the list hands on the new cards, and the next change is still said', () => {
    draw(inputs([asks(1)]))
    const drawn = tab.length
    draw(inputs([asks(2)]))
    expect([...sets.at(-1)!]).toEqual([asks(2).id])
    expect(tab.at(-1)).toBe(1)
    expect(tab.length - drawn, 'the tab drawn for a number that did not move').toBe(0)
    draw(inputs([asks(2), asks(3)]))
    expect(tab.at(-1)).toBe(2)
  })
})

describe('the cards that need him changed in a draw React dropped', () => {
  it.each([['fewer', [asks(1), asks(2)], [asks(2)], 1], ['more', [asks(1)], [asks(1), asks(2), asks(3)], 3], ['none', [asks(1)], [], 0]] as const)('%s: the tab has the new number at the list\'s next draw', (_name, first, then, n) => {
    let list = inputs([...first])
    const at = mountForDrops(() => { sets.push(mod.useNeedsHim(list)) }, TAB)
    expect(tab.at(-1)).toBe(first.length)
    list = inputs([...then])
    at.dropped()
    at.drawn()
    expect(sets.at(-1)!.size, 'the list').toBe(n)
    expect(tab.at(-1), 'the tab').toBe(n)
    const drawn = tab.length
    at.drawn()
    at.dropped()
    at.drawn()
    expect(tab.length - drawn, 'the tab drawn again for the same number').toBe(0)
    at.unmount()
  })

  it('two lists of one node: each says its own, and the one left is read when the other goes', () => {
    draw(inputs([asks(1)]), inputs([asks(1), asks(2)]))
    expect(tab.at(-1)).toBe(2)
    draw(inputs([asks(1)]), null)
    expect(tab.at(-1)).toBe(1)
  })
})

describe('the list counts no more', () => {
  it('no cards and no count are not the same: a list with none hands on an empty set, one drawn in no groups hands on none', () => {
    const none = inputs([])
    draw(none)
    expect(sets.at(-1)).toEqual(new Set())
    draw({ ...none, groups: null })
    expect(sets.at(-1)).toBeNull()
    draw(inputs([]))
    expect(sets.at(-1)).toEqual(new Set())
  })

  it.each([
    ['it is gone', null],
    ['it is drawn in no groups', { ...inputs([asks(1)]), groups: null }],
    ['it shows another node', inputs([asks(1)], 'node-2')],
    ['it is drawn in another place', { ...inputs([asks(1)]), place: 'chat-pane' as const }],
  ] as const)('%s: the tab reads the node\'s rows at once, and the list again when it is back', (_name, next) => {
    draw(inputs([asks(1)]))
    expect(tab.at(-1)).toBe(1)
    draw(next)
    expect(tab.at(-1)).toBe(0)
    draw(inputs([asks(1)]))
    expect(tab.at(-1)).toBe(1)
  })

  it('a list that goes takes back its own number only, also when the one after it counted the same cards', () => {
    draw(inputs([asks(1)]))
    draw(inputs([asks(1)]), inputs([asks(1)]))
    draw(null, inputs([asks(1)]))
    expect(tab.at(-1)).toBe(1)
    draw(null, null)
    expect(tab.at(-1)).toBe(0)
  })
})
