/**
 * Threads under a parent (experiment threads_layers; core/org/thread-layers.ts, thread-layers-view.ts):
 * one test per rule the user was promised with variant A (2026-12-02), on invented garden threads.
 * Rules 10 and 12 are drawing rules: the browser spec (tests/e2e/browser/thread-layers.spec.ts) walks
 * them; the view function's answer they draw from is checked here too.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { branchFor, branchesAfterMerge, LayerRefusal, nameParent, normalizeBranchOf, renameParent, splitBranch, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { layerFlatLists, layerThreadGroups, moveTargets, threadParents, type LayerEntry, type ParentEntry } from '../../../src/core/org/thread-layers-view.js'
import { groupThreads, threadCounts } from '../../../src/core/org/thread-groups.js'
import { mergeThreads, moveThreadIn, moveThreadOut, normalizeThreads, splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-02T10:00:00.000Z'
let n = 0
const hex = () => (++n).toString(16).padStart(12, '0')

function thread(title: string, state: OrgThread['state'], minutesAgo: number, extra: Partial<OrgThread> = {}): OrgThread {
  const at = new Date(Date.parse(AT) - minutesAgo * 60_000).toISOString()
  return {
    id: `th-${hex()}`, title, state, createdAt: at, updatedAt: at, by: 'human',
    messages: [{ id: `tm-${hex()}`, at, text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { text: 'Done: see the bed plan.', at } } : {}) }],
    ...(state === 'answered' ? { reply: `Latest on ${title.toLowerCase()}`, replyAt: at } : {}),
    ...extra,
  }
}
const under = (p: { id: string; title?: string }, by = 'human', via: ThreadBranchOf['via'] = 'moved'): ThreadBranchOf => ({ id: p.id, ...(p.title ? { name: p.title } : {}), by, at: AT, via })
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'garden-lead', threads })
const NOW = Date.parse(AT)
const layered = (threads: OrgThread[]) => layerThreadGroups(groupThreads(threads, NOW), threads)
const parentIn = (entries: LayerEntry<OrgThread>[]): ParentEntry<OrgThread> | undefined => entries.find((e): e is ParentEntry<OrgThread> => e.kind === 'parent')

afterEach(() => { threadsLayersFlag.forget() })

describe('rule 1: one level only', () => {
  it('a branch of a branch hangs under the same parent, at write and at read', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'working', 20, { branchOf: under(beds) })
    const mix = thread('Compost mix', 'answered', 10)
    // Written under the branch: stored under its root.
    const stored = branchFor(file([beds, soil, mix]), mix.id, { id: soil.id, via: 'moved' }, 'human', AT)
    expect(stored?.id).toBe(beds.id)
    // An older chain (a branch stored under a branch) still reads under the root.
    const chained = { ...mix, branchOf: under(soil) }
    expect(threadParents([beds, soil, chained]).get(chained.id)?.id).toBe(beds.id)
  })

  it('refuses a parent under its own branch: no cycle, ever', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'working', 20, { branchOf: under(beds) })
    expect(() => branchFor(file([beds, soil]), beds.id, { id: soil.id, via: 'moved' }, 'human', AT)).toThrow(LayerRefusal)
    expect(() => branchFor(file([beds]), beds.id, { id: beds.id, via: 'moved' }, 'human', AT), { by: 'human', at: AT }).toThrow(/cannot hang under itself/)
    // A cycle on disk (hand-edited) reads without hanging and draws every card.
    const a = thread('Apples', 'working', 5)
    const b = thread('Pears', 'working', 4)
    const cyc = [{ ...a, branchOf: under(b) }, { ...b, branchOf: under(a) }]
    const groups = layered(cyc)
    expect(groups.working.flatMap((e) => (e.kind === 'card' ? [e.thread.id] : e.rows.map((r) => r.thread.id))).sort()).toEqual([a.id, b.id].sort())
  })
})

describe('rule 2: a parent is a real thread or only a name', () => {
  it('a real thread parent reads its title; a named parent reads its name, renamed on every branch', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'answered', 20, { branchOf: under(beds) })
    expect(threadParents([beds, soil]).get(soil.id)).toEqual({ id: beds.id, title: 'Raised beds', named: false })
    const seeds = thread('Seed order', 'answered', 10)
    const bulbs = thread('Bulb order', 'working', 9)
    const named = nameParent(file([seeds, bulbs]), 'Spring orders', [seeds.id, bulbs.id], 'task:garden-lead', AT, 'said')
    expect(named.parent.id).toMatch(/^tp-/)
    const renamed = renameParent(named.file, named.parent.id, 'Orders for spring', 'human', AT)
    const parents = threadParents(renamed.threads)
    expect([...parents.values()].map((p) => p.title)).toEqual(['Orders for spring', 'Orders for spring'])
    expect(renamed.threads.every((t) => t.branchOf?.by === 'human' && t.branchOf.via === 'said')).toBe(true)
    expect(parents.get(seeds.id)?.named).toBe(true)
  })

  it('a named parent nobody carries is refused unless its name comes with it (an Undo of the last one)', () => {
    const seeds = thread('Seed order', 'answered', 10)
    expect(() => branchFor(file([seeds]), seeds.id, { id: 'tp-abcdef123456', via: 'moved' }, 'human', AT)).toThrow(/No named parent/)
    expect(branchFor(file([seeds]), seeds.id, { id: 'tp-abcdef123456', name: 'Spring orders', via: 'moved' }, 'human', AT)?.name).toBe('Spring orders')
  })
})

describe('rule 3: wherever a branch shows, its parent shows', () => {
  it('a list filtered down to one branch still draws it under its parent, named from the whole node', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'answered', 20, { branchOf: under(beds) })
    const edging = thread('Bed edging', 'answered', 15, { branchOf: under(beds) })
    const all = [beds, soil, edging]
    // The filter left only one branch (an origin filter, a search).
    const shown = layerThreadGroups(groupThreads([soil], NOW), all)
    expect(shown.read).toEqual([{ kind: 'card', key: soil.id, thread: soil, under: { id: beds.id, title: 'Raised beds', card: false } }])
  })

  it('a branch that moved to another lead keeps its parent name in that lead\'s list', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'answered', 20, { branchOf: { ...under(beds), name: 'Raised beds' } })
    const there = moveThreadIn(file([]), soil, { task: 'garden-lead', title: 'Garden' }, 'human', AT).file.threads
    expect(threadParents(there).get(soil.id)).toEqual({ id: beds.id, title: 'Raised beds', named: false })
    expect(layered(there).read[0]).toMatchObject({ kind: 'card', under: { title: 'Raised beds', card: false } })
  })
})

describe('rule 4: counts count threads, never parents', () => {
  it('every number of the node is what it is without layers', () => {
    const beds = thread('Raised beds', 'working', 30)
    const branches = [thread('Soil', 'answered', 20), thread('Edging', 'answered', 19), thread('Paths', 'needs', 18), thread('Water', 'working', 17)].map((t) => ({ ...t, branchOf: under(beds) }))
    const plain = [beds, ...branches.map(({ branchOf: _b, ...t }) => t)]
    expect(threadCounts([beds, ...branches], NOW)).toEqual(threadCounts(plain, NOW))
    // The groups (and so each group head's number) are the same lists.
    const groups = groupThreads([beds, ...branches], NOW)
    expect(groups.read).toHaveLength(2)
    expect(groups.needs).toHaveLength(1)
  })
})

describe('rule 5: a branch that waits on him is alone in Needs you and one row of the parent card', () => {
  it('the card in Needs you is marked with a jump; the row in the parent card says needs', () => {
    const beds = thread('Raised beds', 'working', 30)
    const paths = thread('Paths: gravel or bark', 'needs', 5, { branchOf: under(beds) })
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const g = layered([beds, paths, soil])
    expect(g.needs).toEqual([{ kind: 'card', key: paths.id, thread: paths, under: { id: beds.id, title: 'Raised beds', card: true } }])
    const card = parentIn(g.read)!
    expect(card.rows[0]).toEqual({ thread: paths, kind: 'needs', group: 'needs' })
    // The parent's own thread is no row (2026-12-02 review): its branches are.
    expect(card.counts).toMatchObject({ needs: 1, results: 1, progress: 0, rows: 2 })
    expect(card.self?.thread.id).toBe(beds.id)
  })

  it('with no other branch open there is no parent card: the mark does not jump', () => {
    const beds = thread('Raised beds', 'pending', 30, { closed: { how: 'acked', at: AT, by: 'human' } })
    const paths = thread('Paths', 'needs', 5, { branchOf: under(beds) })
    const water = thread('Water', 'needs', 6, { branchOf: under(beds) })
    const g = layered([beds, paths, water])
    expect(g.needs.map((e) => e.kind === 'card' && e.under?.card)).toEqual([false, false])
  })
})

describe('rule 6: the parent card sits in the group of its most urgent other branch', () => {
  it('To review with a result, else Working, else Waiting; in the place of that branch', () => {
    const beds = thread('Raised beds', 'pending', 40)
    const working = thread('Water', 'working', 3, { branchOf: under(beds) })
    const waiting = thread('Edging', 'pending', 2, { branchOf: under(beds) })
    const other = thread('Lawn mower', 'working', 1)
    let g = layered([beds, working, waiting, other])
    expect(g.working.map((e) => e.kind)).toEqual(['card', 'parent'])
    expect(g.waiting).toEqual([])
    const result = thread('Soil', 'answered', 50, { branchOf: under(beds) })
    g = layered([beds, working, waiting, other, result])
    expect(parentIn(g.read)?.rows).toHaveLength(3)
    expect(parentIn(g.read)?.self?.thread.id).toBe(beds.id)
    expect(g.working.map((e) => e.key)).toEqual([other.id])
    // Waiting only.
    g = layered([beds, waiting])
    expect(parentIn(g.waiting)?.rows.map((r) => r.kind)).toEqual(['progress'])
    expect(parentIn(g.waiting)?.self?.inCard).toBe(true)
  })
})

describe('a lone open branch of a parent thread that is closed or acknowledged is its own card, marked', () => {
  const closed = { how: 'acked' as const, at: AT, by: 'human' as const }
  it('closed parent: no card with one row, in the grouped and the flat layout', () => {
    const beds = thread('Raised beds', 'answered', 30, { closed })
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const g = layered([beds, soil])
    expect(Object.values(g).flat().some((e) => e.kind === 'parent')).toBe(false)
    expect(g.read).toEqual([{ kind: 'card', key: soil.id, thread: soil, under: { id: beds.id, title: 'Raised beds', card: false } }])
    const f = layerFlatLists({ open: [soil], hidden: [], snoozed: [], closed: [beds] }, [beds, soil])
    expect(Object.values(f).flat().some((e) => e.kind === 'parent')).toBe(false)
    expect(f.open).toEqual([{ kind: 'card', key: soil.id, thread: soil, under: { id: beds.id, title: 'Raised beds', card: false } }])
  })

  it('acknowledged parent: no card with one row, in the grouped and the flat layout', () => {
    const beds = thread('Raised beds', 'answered', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const empty = { needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] }
    const g = layerThreadGroups({ ...empty, read: [soil], known: [beds] }, [beds, soil])
    expect(Object.values(g).flat().some((e) => e.kind === 'parent')).toBe(false)
    expect(g.read[0]).toMatchObject({ kind: 'card', key: soil.id, under: { id: beds.id, card: false } })
    // The flat layout: an acknowledged thread is among the closed ones there (drawn alone).
    const f = layerFlatLists({ open: [soil], hidden: [], snoozed: [], closed: [beds] }, [beds, soil])
    expect(Object.values(f).flat().some((e) => e.kind === 'parent')).toBe(false)
    // In progress itself, the parent stands beside its one branch.
    const working = { ...beds, state: 'working' as const }
    const live = layerThreadGroups({ ...empty, read: [soil], working: [working] }, [working, soil])
    expect(parentIn(live.read)?.rows.map((r) => r.thread.id)).toEqual([soil.id])
  })
})

describe('rule 7: a parent goes when its last branch closes', () => {
  it('one open branch left is its own card, marked; none, nothing', () => {
    const seeds = thread('Seed order', 'answered', 10, { branchOf: { id: 'tp-aaaaaaaaaaaa', name: 'Spring orders', by: 'human', at: AT } })
    const bulbs = thread('Bulb order', 'working', 9, { branchOf: { id: 'tp-aaaaaaaaaaaa', name: 'Spring orders', by: 'human', at: AT } })
    expect(parentIn(layered([seeds, bulbs]).read)).toBeDefined()
    const closed = { ...bulbs, closed: { how: 'acked' as const, at: AT, by: 'human' } }
    const g = layered([seeds, closed])
    expect(g.read).toEqual([{ kind: 'card', key: seeds.id, thread: seeds, under: { id: 'tp-aaaaaaaaaaaa', title: 'Spring orders', card: false } }])
    const both = layered([{ ...seeds, closed: closed.closed }, closed])
    expect(Object.values(both).flat().some((e) => e.kind === 'parent')).toBe(false)
  })
})

describe('rule 8: Acknowledge all acknowledges only the branches with a result', () => {
  it('ackable holds the To review rows, never the working or waiting ones', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const edging = thread('Edging', 'answered', 19, { branchOf: under(beds) })
    const water = thread('Water', 'pending', 2, { branchOf: under(beds) })
    const card = parentIn(layered([beds, soil, edging, water]).read)!
    expect(card.ackable.map((t) => t.id).sort()).toEqual([soil.id, edging.id].sort())
  })
})

describe('rule 9: a branch that moved to another lead\'s list still hangs here, with that lead\'s name', () => {
  it('its closed pointer is a moved row of the parent card and stays in Closed', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const water = thread('Water', 'working', 10, { branchOf: under(beds) })
    const left = moveThreadOut(file([beds, soil, water]), water.id, { task: 'orchard-lead', title: 'Orchard' }, 'human', AT, undefined, 'hand', true).file
    const pointer = left.threads.find((t) => t.id === water.id)!
    expect(pointer.branchOf?.id).toBe(beds.id)
    const g = layerThreadGroups(groupThreads(left.threads, NOW + 1000), left.threads)
    const card = parentIn(g.read)!
    expect(card.rows.find((r) => r.thread.id === water.id)).toMatchObject({ kind: 'moved', thread: { movedTo: { title: 'Orchard' } } })
    expect(g.done.find((e) => e.key === water.id)).toMatchObject({ kind: 'card', under: { card: true } })
  })
})

describe('rule 10: what the collapsed card shows (the view\'s half)', () => {
  it('rows sort needs, results, in progress, moved; twenty branches stay twenty rows', () => {
    const beds = thread('Raised beds', 'working', 300)
    const many = Array.from({ length: 20 }, (_, i) => thread(`Bed ${i + 1}`, i < 2 ? 'answered' : 'working', i + 1, { branchOf: under(beds) }))
    const card = parentIn(layered([beds, ...many]).read)!
    expect(card.counts).toMatchObject({ results: 2, progress: 18, rows: 20 })
    expect(card.rows.slice(0, 2).map((r) => r.kind)).toEqual(['result', 'result'])
    expect(card.rows.slice(2).every((r) => r.kind === 'progress')).toBe(true)
  })
})

describe('rule 11: merge is unchanged; a merged thread\'s branches go to the thread it merged into', () => {
  it('two threads of one question merge into one card, and the branches follow the kept one', () => {
    const beds = thread('Raised beds', 'working', 30)
    const bedsAgain = thread('Raised beds again', 'working', 25)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(bedsAgain) })
    const r = mergeThreads(file([beds, bedsAgain, soil]), bedsAgain.id, beds.id, 'human', AT)
    expect(r.file.threads.find((t) => t.id === soil.id)?.branchOf?.id).toBe(beds.id)
    // A thread merged into its own parent hangs under nothing.
    const merged = branchesAfterMerge([{ ...beds, branchOf: under(bedsAgain) }], bedsAgain.id, beds.id)
    expect(merged[0].branchOf).toBeUndefined()
  })
})

describe('the store', () => {
  it('a split hangs the new thread under its source only with the switch on', () => {
    const beds = thread('Raised beds', 'working', 30)
    beds.messages.push({ id: `tm-${hex()}`, at: AT, text: 'and the shed roof', via: 'chat' })
    const r = splitThreadMessage(file([beds]), beds.id, beds.messages[1].id, 'human', AT)
    expect(splitBranch(r.file, r.thread.id, beds.id, 'human', AT).threads.find((t) => t.id === r.thread.id)?.branchOf).toBeUndefined()
    threadsLayersFlag.set(true)
    expect(splitBranch(r.file, r.thread.id, beds.id, 'human', AT).threads.find((t) => t.id === r.thread.id)?.branchOf).toMatchObject({ id: beds.id, via: 'split', by: 'human' })
  })

  it('a stored parent survives a read and a write; a broken one is dropped, never a failure', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const back = normalizeThreads(JSON.parse(JSON.stringify(file([beds, soil]))), 'garden-lead')
    expect(back.threads[1].branchOf).toEqual(soil.branchOf)
    expect(normalizeBranchOf({ id: 'tp-abcdef123456', by: 'human', at: AT }, soil.id)).toBeUndefined()
    expect(normalizeBranchOf({ id: soil.id, by: 'human', at: AT }, soil.id)).toBeUndefined()
    expect(normalizeBranchOf('nonsense', soil.id)).toBeUndefined()
  })

  it('a move under or out moves no clock (no reordering), and take out restores the plain thread', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20)
    const f = withBranch(file([beds, soil]), soil.id, branchFor(file([beds, soil]), soil.id, { id: beds.id, via: 'moved' }, 'human', AT), { by: 'human', at: AT })
    expect(f.threads[1].updatedAt).toBe(soil.updatedAt)
    expect(withBranch(f, soil.id, null, { by: 'agent', at: AT }).threads[1]).toEqual(soil)
  })

  it('Move under lists open top-level threads and parents, never the thread itself or a branch', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const lawn = thread('Lawn', 'working', 10)
    const done = thread('Fence', 'answered', 5, { closed: { how: 'acked', at: AT, by: 'human' } })
    expect(moveTargets([beds, soil, lawn, done], lawn.id).map((t) => t.id)).toEqual([beds.id])
    expect(moveTargets([beds, soil, lawn, done], soil.id).map((t) => t.id).sort()).toEqual([beds.id, lawn.id].sort())
  })

  it('Move under lists the parents first, then the other threads newest change first', () => {
    const beds = thread('Raised beds', 'working', 300)
    const soil = thread('Soil', 'answered', 290, { branchOf: under(beds) })
    const old = thread('Fence paint', 'working', 200)
    const fresh = thread('Rain barrel', 'working', 5)
    const mid = thread('Seed order', 'working', 60)
    const me = thread('Lawn', 'working', 1)
    expect(moveTargets([old, soil, fresh, beds, me, mid], me.id).map((t) => t.title)).toEqual(['Raised beds', 'Rain barrel', 'Seed order', 'Fence paint'])
  })

  it('the flat layout draws the same rule', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const paths = thread('Paths', 'needs', 5, { branchOf: under(beds) })
    const flat = layerFlatLists({ open: [paths, soil], hidden: [beds], snoozed: [], closed: [] }, [beds, soil, paths])
    expect(flat.open.map((e) => e.kind)).toEqual(['card', 'parent'])
    expect(flat.hidden).toEqual([])
    // A thread in progress listed for him (a summary he has not read) is no result: Acknowledge all leaves it.
    const edging = thread('Edging', 'working', 4, { branchOf: under(beds) })
    const card = parentIn(layerFlatLists({ open: [paths, soil, edging], hidden: [beds], snoozed: [], closed: [] }, [beds, soil, paths, edging]).open)!
    expect(card.ackable.map((t) => t.id)).toEqual([soil.id])
    expect(card.rows.find((r) => r.thread.id === edging.id)?.kind).toBe('progress')
  })
})
