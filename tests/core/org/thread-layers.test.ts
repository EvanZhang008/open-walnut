/**
 * Threads under a parent (experiment threads_layers; core/org/thread-layers.ts, thread-layers-view.ts),
 * on invented garden threads: the store's rules (one level, a real thread or only a name, merge, split,
 * the menu's places) and the one line a card carries, "Part of <parent title>" (2026-12-03: nothing is
 * nested, every thread is its own card). The browser spec (tests/e2e/browser/thread-layers.spec.ts)
 * walks what he sees; the view function's answer it draws from is checked here.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { branchFor, branchesAfterMerge, LayerRefusal, nameParent, normalizeBranchOf, renameParent, splitBranch, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { moveTargets, parentLines, threadParents } from '../../../src/core/org/thread-layers-view.js'
import { groupThreads, threadCounts } from '../../../src/core/org/thread-groups.js'
import { mergeThreads, moveThreadIn, normalizeThreads, splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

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
    // A cycle on disk (hand-edited) reads without hanging, and every thread is still its own card in its own group.
    const a = thread('Apples', 'working', 5)
    const b = thread('Pears', 'working', 4)
    const cyc = [{ ...a, branchOf: under(b) }, { ...b, branchOf: under(a) }]
    expect(groupThreads(cyc, NOW).working.map((t) => t.id).sort()).toEqual([a.id, b.id].sort())
    expect(parentLines(cyc, true).size).toBeLessThanOrEqual(2)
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

describe('the line a card carries: "Part of <parent title>", nothing of the parent besides', () => {
  const beds = thread('Raised beds', 'working', 30, { reply: 'Beds: the long summary of the parent.' })
  const paths = thread('Paths: gravel or bark', 'needs', 5, { branchOf: under(beds) })
  const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
  const water = thread('Water', 'working', 10, { branchOf: under(beds) })
  const all = [beds, paths, soil, water]

  it('every branch has a line with its parent\'s id and title; the parent and a thread under none have none', () => {
    const lines = parentLines(all, true)
    expect([...lines.keys()].sort()).toEqual([paths.id, soil.id, water.id].sort())
    for (const t of [paths, soil, water]) expect(lines.get(t.id)).toEqual({ id: beds.id, title: 'Raised beds', named: false, linkable: true, walnut: false })
    expect(lines.has(beds.id)).toBe(false)
  })

  it('the line holds no description, state or count of the parent', () => {
    expect(Object.keys(parentLines(all, true).get(soil.id)!).sort()).toEqual(['id', 'linkable', 'named', 'title', 'walnut'])
  })

  it('each thread stays in the group its own state gives it, whatever its parent (no card holds another)', () => {
    const g = groupThreads(all, NOW)
    expect(g.needs.map((t) => t.id)).toEqual([paths.id])
    expect(g.read.map((t) => t.id)).toEqual([soil.id])
    expect(g.working.map((t) => t.id).sort()).toEqual([beds.id, water.id].sort())
  })

  it('a named parent has a title and no card to go to; a parent that is not in the list cannot be linked', () => {
    const seeds = thread('Seed order', 'answered', 10, { branchOf: { id: 'tp-aaaaaaaaaaaa', name: 'Spring orders', by: 'human', at: AT } })
    expect(parentLines([seeds], true).get(seeds.id)).toMatchObject({ id: 'tp-aaaaaaaaaaaa', title: 'Spring orders', named: true, linkable: false })
    // A branch that moved to another lead keeps its parent's name there; the parent is not in that list.
    const there = moveThreadIn(file([]), soil, { task: 'garden-lead', title: 'Garden' }, 'human', AT).file.threads
    expect(parentLines(there, true).get(soil.id)).toMatchObject({ id: beds.id, title: 'Raised beds', named: false, linkable: false })
  })

  it('a parent closed or acknowledged is still the title the branch names, and a link while it is in the list', () => {
    const shut = { ...beds, closed: { how: 'acked' as const, at: AT, by: 'human' as const } }
    expect(parentLines([shut, soil], true).get(soil.id)).toMatchObject({ title: 'Raised beds', linkable: true })
  })

  it('a link never ends nowhere: a parent that is a thread of a task below, or a merged record, is plain text', () => {
    const below = thread('Task below ask', 'answered', 9, { owner: { task: 'x', title: 'y' } } as unknown as Partial<OrgThread>)
    const branch = thread('Under the ask', 'answered', 8, { branchOf: under(below) })
    expect(parentLines([below, branch], true).get(branch.id)).toMatchObject({ id: below.id, linkable: false, named: false })
    const merged = thread('Beds again', 'answered', 7, { closed: { how: 'merged', at: AT, by: 'human' }, mergedInto: { id: beds.id, title: beds.title, at: AT, by: 'human' } } as unknown as Partial<OrgThread>)
    const soilTwo = thread('Soil two', 'answered', 6, { branchOf: under(merged) })
    expect(parentLines([beds, merged, soilTwo], true).get(soilTwo.id)).toMatchObject({ id: merged.id, linkable: false })
    // A parent drawn as a card (open, or closed and acknowledged) still links.
    expect(parentLines([beds, soil], true).get(soil.id)).toMatchObject({ linkable: true })
  })

  it('a thread of a task below has no line (its parent is that task\'s, never this node\'s)', () => {
    const popped = { ...soil, owner: { task: 'x', title: 'y' } } as unknown as OrgThread
    expect(parentLines([beds, popped], true).size).toBe(0)
  })

  it('a placement of Walnut\'s says so (the one-click Take out) and only while its switch is on', () => {
    const placed = thread('Mulch', 'answered', 8, { branchOf: under(beds, 'agent', 'walnut') })
    expect(parentLines([beds, placed], true).get(placed.id)?.walnut).toBe(true)
    expect(parentLines([beds, placed], false).has(placed.id)).toBe(false)
    // A session's placement is drawn whatever the switch, with no Take out.
    const said = thread('Edging', 'answered', 7, { branchOf: under(beds, 'task:garden-lead', 'said') })
    expect(parentLines([beds, said], false).get(said.id)).toMatchObject({ walnut: false })
  })

  it('counts count threads, as without a parent', () => {
    const plain = all.map(({ branchOf: _b, ...t }) => t as OrgThread)
    expect(threadCounts(all, NOW)).toEqual(threadCounts(plain, NOW))
  })

  it('a parent chain reads one level: the line names the root', () => {
    const chained = { ...water, branchOf: under(soil) }
    expect(parentLines([beds, soil, chained], true).get(chained.id)?.id).toBe(beds.id)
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
})
