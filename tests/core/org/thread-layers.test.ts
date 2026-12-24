/**
 * Threads under a parent (experiment threads_layers; core/org/thread-layers.ts, thread-layers-view.ts),
 * on invented garden threads: the store's rules (one level, a real thread or only a name, merge, split,
 * the menu's places) and the one line a card carries, "Parent: <parent title>" (2026-12-03: nothing is
 * nested, every thread is its own card). The browser spec (tests/e2e/browser/thread-layers.spec.ts)
 * walks what he sees; the view function's answer it draws from is checked here.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { branchFor, branchesAfterMerge, LayerRefusal, nameParent, normalizeBranchOf, openedForBranch, renameParent, splitBranch, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
import { setBranchKeepsParent, threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { moveTargets, parentLines, parentTarget, rootParents, threadParents } from '../../../src/core/org/thread-layers-view.js'
import { NO_OTHER_UNDER_PARENT } from '../../../src/core/org/thread-card-words.js'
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

afterEach(() => { threadsLayersFlag.forget(); setBranchKeepsParent(false) })

describe('rule 1: parents nest without limit', () => {
  it('a branch of a branch hangs under it, at write and at read; a client of one level reads the top', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'working', 20, { branchOf: under(beds) })
    const mix = thread('Compost mix', 'answered', 10)
    const stored = branchFor(file([beds, soil, mix]), mix.id, { id: soil.id, via: 'moved' }, 'human', AT)
    expect(stored).toMatchObject({ id: soil.id, name: 'Soil for the beds' })
    const chained = { ...mix, branchOf: under(soil) }
    expect(threadParents([beds, soil, chained]).get(chained.id)?.id).toBe(soil.id)
    expect(rootParents([beds, soil, chained]).get(chained.id)).toEqual({ id: beds.id, title: 'Raised beds', named: false })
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

describe('rule 2: a parent is a thread, one that only groups included', () => {
  it('a thread parent reads its title; a grouping parent reads its name, renamed on every branch', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil for the beds', 'answered', 20, { branchOf: under(beds) })
    expect(threadParents([beds, soil]).get(soil.id)).toEqual({ id: beds.id, title: 'Raised beds', named: false })
    const seeds = thread('Seed order', 'answered', 10)
    const bulbs = thread('Bulb order', 'working', 9)
    const named = nameParent(file([seeds, bulbs]), 'Spring orders', [seeds.id, bulbs.id], 'task:garden-lead', AT, 'said')
    expect(named.parent.id).toMatch(/^th-/)
    const renamed = renameParent(named.file, named.parent.id, 'Orders for spring', 'human', AT).file
    const parents = threadParents(renamed.threads)
    expect([...parents.values()].map((p) => p.title)).toEqual(['Orders for spring', 'Orders for spring'])
    expect(renamed.threads.filter((t) => !t.group).every((t) => t.branchOf?.by === 'human' && t.branchOf.via === 'said')).toBe(true)
    expect(parents.get(seeds.id)).toEqual({ id: named.parent.id, title: 'Orders for spring', named: false })
  })

  it('a named parent nobody carries is refused unless its name comes with it (an Undo of the last one)', () => {
    const seeds = thread('Seed order', 'answered', 10)
    expect(() => branchFor(file([seeds]), seeds.id, { id: 'tp-abcdef123456', via: 'moved' }, 'human', AT)).toThrow(/No named parent/)
    expect(branchFor(file([seeds]), seeds.id, { id: 'tp-abcdef123456', name: 'Spring orders', via: 'moved' }, 'human', AT)?.name).toBe('Spring orders')
  })
})

describe('the line a card carries: "Parent: <parent title>", nothing of the parent besides', () => {
  const beds = thread('Raised beds', 'working', 30, { reply: 'Beds: the long summary of the parent.' })
  const paths = thread('Paths: gravel or bark', 'needs', 5, { branchOf: under(beds) })
  const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
  const water = thread('Water', 'working', 10, { branchOf: under(beds) })
  const all = [beds, paths, soil, water]

  it('every branch has a line with its parent\'s id and title; the parent and a thread under none have none', () => {
    const lines = parentLines(all, true)
    expect([...lines.keys()].sort()).toEqual([paths.id, soil.id, water.id].sort())
    for (const t of [paths, soil, water]) {
      // The other cards under the same parent, in the list's order: where the title goes when its parent is no thread here.
      expect(lines.get(t.id)).toEqual({ id: beds.id, title: 'Raised beds', named: false, held: true, siblings: [paths, soil, water].filter((o) => o !== t).map((o) => o.id), walnut: false })
    }
    expect(lines.has(beds.id)).toBe(false)
  })

  it('the line holds no description, state or count of the parent', () => {
    expect(Object.keys(parentLines(all, true).get(soil.id)!).sort()).toEqual(['held', 'id', 'named', 'siblings', 'title', 'walnut'])
  })

  it('each thread stays in the group its own state gives it, whatever its parent (no card holds another)', () => {
    const g = groupThreads(all, NOW)
    expect(g.needs.map((t) => t.id)).toEqual([paths.id])
    expect(g.read.map((t) => t.id)).toEqual([soil.id])
    expect(g.working.map((t) => t.id).sort()).toEqual([beds.id, water.id].sort())
  })

  it('a named parent has a title and no card of its own: the other cards under it are where its title goes', () => {
    const named = { id: 'tp-aaaaaaaaaaaa', name: 'Spring orders', by: 'human', at: AT }
    const seeds = thread('Seed order', 'answered', 10, { branchOf: named })
    const tools = thread('Tool order', 'answered', 9, { branchOf: named })
    const pots = thread('Pot order', 'answered', 8, { branchOf: named })
    expect(parentLines([seeds], true).get(seeds.id)).toMatchObject({ id: 'tp-aaaaaaaaaaaa', title: 'Spring orders', named: true, held: false, siblings: [] })
    expect(parentLines([seeds, tools, pots], true).get(seeds.id)).toMatchObject({ held: false, siblings: [tools.id, pots.id] })
    expect(parentLines([seeds, tools, pots], true).get(pots.id)).toMatchObject({ held: false, siblings: [seeds.id, tools.id] })
    // A branch that moved to another lead keeps its parent's name there; the parent is not in that list.
    const there = moveThreadIn(file([]), soil, { task: 'garden-lead', title: 'Garden' }, 'human', AT).file.threads
    expect(parentLines(there, true).get(soil.id)).toMatchObject({ id: beds.id, title: 'Raised beds', named: false, held: false, siblings: [] })
  })

  it('the title is always a button with somewhere to go: the parent held, else the other cards under it one per click, else disabled with why', () => {
    // A parent thread the node holds: every click goes to its own card.
    const held = parentLines(all, true).get(soil.id)!
    expect([0, 1, 2].map((c) => parentTarget(held, c))).toEqual([0, 1, 2].map(() => ({ to: beds.id, goes: 'parent' })))
    // A named parent of three: the other two cards in the list's order, round again.
    const named = { id: 'tp-bbbbbbbbbbbb', name: 'Autumn orders', by: 'human', at: AT }
    const bulbs = thread('Bulb order', 'answered', 10, { branchOf: named })
    const mulch = thread('Mulch order', 'answered', 9, { branchOf: named })
    const twine = thread('Twine order', 'answered', 8, { branchOf: named })
    const line = parentLines([bulbs, mulch, twine], true).get(bulbs.id)!
    expect([0, 1, 2].map((c) => parentTarget(line, c).to)).toEqual([mulch.id, twine.id, mulch.id])
    expect(parentTarget(line, 0)).toMatchObject({ goes: 'sibling' })
    // A parent that moved away from this list (no thread here, not named) goes to its other cards too.
    const there = moveThreadIn(moveThreadIn(file([]), soil, { task: 'garden-lead', title: 'Garden' }, 'human', AT).file, paths, { task: 'garden-lead', title: 'Garden' }, 'human', AT).file.threads
    const moved = parentLines(there, true).get(soil.id)!
    expect(moved.held).toBe(false)
    expect(parentTarget(moved, 0)).toEqual({ to: paths.id, goes: 'sibling' })
    // A named parent with no other card here: nowhere, and the title says why.
    const alone = parentLines([bulbs], true).get(bulbs.id)!
    expect(parentTarget(alone, 0)).toEqual({ to: undefined, why: NO_OTHER_UNDER_PARENT })
  })

  it('a parent closed or acknowledged is still the title the branch names, and a thread the node holds while it is in the list', () => {
    const shut = { ...beds, closed: { how: 'acked' as const, at: AT, by: 'human' as const } }
    expect(parentLines([shut, soil], true).get(soil.id)).toMatchObject({ title: 'Raised beds', held: true })
  })

  it('the title never ends nowhere: a parent that is a thread of a task below, or a merged record, is no thread the node holds', () => {
    const below = thread('Task below ask', 'answered', 9, { owner: { task: 'x', title: 'y' } } as unknown as Partial<OrgThread>)
    const branch = thread('Under the ask', 'answered', 8, { branchOf: under(below) })
    expect(parentLines([below, branch], true).get(branch.id)).toMatchObject({ id: below.id, held: false, named: false })
    const merged = thread('Beds again', 'answered', 7, { closed: { how: 'merged', at: AT, by: 'human' }, mergedInto: { id: beds.id, title: beds.title, at: AT, by: 'human' } } as unknown as Partial<OrgThread>)
    const soilTwo = thread('Soil two', 'answered', 6, { branchOf: under(merged) })
    expect(parentLines([beds, merged, soilTwo], true).get(soilTwo.id)).toMatchObject({ id: merged.id, held: false })
    // A parent drawn as a card (open, or closed and acknowledged) is held.
    expect(parentLines([beds, soil], true).get(soil.id)).toMatchObject({ held: true })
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

  it('a parent chain: the line names the thread right above', () => {
    const chained = { ...water, branchOf: under(soil) }
    expect(parentLines([beds, soil, chained], true).get(chained.id)?.id).toBe(soil.id)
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
    const merged = branchesAfterMerge([{ ...beds, branchOf: under(bedsAgain) }], bedsAgain, beds.id)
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

  it('Move under lists every thread that would make no cycle, a sub-thread with none of its own too, and no closed one it would be refused under', () => {
    const beds = thread('Raised beds', 'working', 30)
    const soil = thread('Soil', 'answered', 20, { branchOf: under(beds) })
    const lawn = thread('Lawn', 'working', 10)
    const done = thread('Fence', 'answered', 5, { closed: { how: 'acked', at: AT, by: 'human' } })
    expect(moveTargets([beds, soil, lawn, done], lawn.id).map((t) => t.id)).toEqual([beds.id, soil.id])
    expect(moveTargets([beds, soil, lawn, done], soil.id).map((t) => t.id).sort()).toEqual([beds.id, lawn.id].sort())
    // Nothing below the thread is offered, at any depth: soil is a parent now, and it hangs under beds.
    const mix = thread('Compost mix', 'answered', 4, { branchOf: under(soil) })
    expect(moveTargets([beds, soil, mix, lawn], beds.id).map((t) => t.id)).toEqual([lawn.id])
    expect(moveTargets([beds, soil, mix, lawn], soil.id).map((t) => t.id)).toEqual([beds.id, lawn.id])
    // A parent he closed takes no thread (branchFor refuses it): offered only to the one that hangs there now, as the menu marks it.
    const shut = { ...beds, closed: done.closed }
    expect(moveTargets([shut, soil, lawn], lawn.id).map((t) => t.id)).toEqual([soil.id])
    expect(moveTargets([shut, soil, lawn], soil.id).map((t) => t.id)).toEqual([beds.id, lawn.id])
    for (const id of moveTargets([shut, soil, mix, lawn], lawn.id).map((t) => t.id)) expect(branchFor(file([shut, soil, mix, lawn]), lawn.id, { id, via: 'moved' }, 'human', AT)?.id).toBe(id)
  })

  it('Move under lists the parents first, then the other threads newest change first', () => {
    const beds = thread('Raised beds', 'working', 300)
    const soil = thread('Soil', 'answered', 290, { branchOf: under(beds) })
    const old = thread('Fence paint', 'working', 200)
    const fresh = thread('Rain barrel', 'working', 5)
    const mid = thread('Seed order', 'working', 60)
    const me = thread('Lawn', 'working', 1)
    expect(moveTargets([old, soil, fresh, beds, me, mid], me.id).map((t) => t.title)).toEqual(['Raised beds', 'Rain barrel', 'Seed order', 'Fence paint', 'Soil'])
  })

  it('threads_branch_keeps_parent on: a session\'s sub-card under a card Walnut closed opens that card again within the day; his own close, his own move and an old close stay', () => {
    const closedAt = (min: number) => new Date(NOW - min * 60_000).toISOString()
    const walnutShut = (min: number) => thread('Raised beds', 'answered', 40, { closed: { how: 'acked', at: closedAt(min), by: 'agent', settled: 'chat' } })
    const hang = (p: OrgThread, by: string, via: ThreadBranchOf['via']) => {
      const edging = thread('Brick edging', 'answered', 1)
      const f = withBranch(file([p, edging]), edging.id, branchFor(file([p, edging]), edging.id, { id: p.id, via }, by, AT), { by, at: AT })
      return { edging, out: openedForBranch(f, edging.id, AT) }
    }
    // threads_branch_keeps_parent off: the branch stands under the closed card, as on main.
    expect(hang(walnutShut(5), 'task:garden-lead', 'said').out.opened).toBeNull()
    setBranchKeepsParent(true)
    const beds = walnutShut(5)
    const { edging, out } = hang(beds, 'task:garden-lead', 'said')
    expect(out.opened).toBe(beds.id)
    const opened = out.file.threads.find((t) => t.id === beds.id)!
    expect(opened.closed).toBeUndefined()
    expect(opened.state).toBe('answered')
    expect(opened.messages).toEqual(beds.messages)
    expect(out.file.threads.find((t) => t.id === edging.id)!.branchOf?.id).toBe(beds.id)
    // Past the day of its close: the branch stands, the card stays closed.
    expect(hang(walnutShut(25 * 60), 'task:garden-lead', 'said').out.opened).toBeNull()
    // His own move under it is his act, not a session's line: nothing opened here.
    expect(hang(walnutShut(5), 'human', 'moved').out.opened).toBeNull()
    // He closed it himself: the branch is refused before any reopen.
    const his = thread('Fence', 'answered', 40, { closed: { how: 'acked', at: closedAt(5), by: 'human' } })
    expect(() => hang(his, 'task:garden-lead', 'said')).toThrow(LayerRefusal)
  })
})
