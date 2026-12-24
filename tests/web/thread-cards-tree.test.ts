/**
 * What the Threads list's Tree holds (web/src/components/org/thread-cards-tree-model.ts inFamilies).
 *
 * The guard of the class: the Tree is the List with each sub-thread under its parent, never a second
 * list with its own groups, order or rows. 2026-12-23 a first-use walk found the Tree still the retired
 * view's tree: 28 rows sorted only by time, the threads that needed a decision scattered among them
 * with no mark, each row a number of its own that no card carried. So:
 *   - with no sub-thread, the Tree's lists ARE the List's, for every list and every state;
 *   - with sub-threads, every thread that is in no family keeps its place, each family stands where
 *     its first member stands in the List, and every record is drawn once;
 *   - the source holds one row, one grouping and one order: the Tree file draws no row of its own and
 *     sorts nothing.
 * Made-up threads only.
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { inFamilies, parentsHere, rowCard } from '../../web/src/components/org/thread-cards-tree-model'
import { taskLabelOf } from '../../web/src/components/org/thread-tree-row'
import type { OrgThread } from '../../web/src/api/org-threads'
import { statusTree } from '../../src/core/org/thread-status5'
import { FOR_HIM_GROUPS, THREAD_GROUPS, groupThreads, type ThreadGroup } from '../../src/core/org/thread-groups'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
const NOW = Date.parse(at(600))
function thread(id: string, title: string, min: number, extra: Record<string, unknown> = {}): OrgThread {
  return {
    id, title, state: 'answered', createdAt: at(min), updatedAt: at(min + 1),
    messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }],
    ...extra,
  } as unknown as OrgThread
}
const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: at(0), via: 'said' } })
const from = (task: string, title: string) => ({ owner: { task_id: task, title } })
/** It waits on his decision: a question with choices. */
const ASKS = { state: 'needs', options: ['Yes', 'No'] }
const closed = (min: number) => ({ closed: { how: 'acked', at: at(min), by: 'human' } })

/** The List's groups of `all`, as OrgThreads makes them (thread-groups.ts groupThreads). */
const listOf = (all: readonly OrgThread[]) => groupThreads(all as never, NOW) as unknown as Record<ThreadGroup, OrgThread[]>
const treeOf = (all: readonly OrgThread[]) => inFamilies(listOf(all), THREAD_GROUPS, parentsHere(all, true))
const ids = (lists: Record<ThreadGroup, OrgThread[]>) => Object.fromEntries(THREAD_GROUPS.map((g) => [g, lists[g].map((t) => `${t.id}${t.owner ? `@${t.owner.task_id}` : ''}`)]))

const STATES = ['needs', 'answered', 'working', 'pending', 'new'] as const
/** A sweep of made-up threads over every state, own and from below, open and closed, none under a parent. */
function sweep(): OrgThread[] {
  const out: OrgThread[] = []
  let n = 0
  for (const state of STATES) for (const below of [false, true]) for (const shut of [false, true]) {
    n++
    out.push(thread(`th-sweep${String(n).padStart(6, '0')}`, `Topic ${n}`, n * 3, { state, ...(below ? from(`task-${n % 3}`, `Task ${n % 3}`) : {}), ...(shut ? closed(n * 3 + 2) : {}) }))
  }
  return out
}

describe('the Tree is the List: the same groups in the same order', () => {
  it('with no sub-thread, every group of the Tree holds the List\'s threads in the List\'s order', () => {
    const all = sweep()
    const tree = treeOf(all)
    expect(ids(tree.lists)).toEqual(ids(listOf(all)))
    expect(tree.child.size).toBe(0)
    expect(tree.named.size).toBe(0)
    // The sweep reaches the groups he reads first and the folded ones.
    for (const g of ['needs', 'working', 'done'] as const) expect(tree.lists[g].length, g).toBeGreaterThan(0)
    expect(THREAD_GROUPS.filter((g) => tree.lists[g].length > 0).length).toBeGreaterThanOrEqual(4)
  })

  // The whole class: whatever sub-threads a list holds, a thread in no family never moves, and a
  // family stands at its first member's place. Each case hangs some of the sweep's own threads under others.
  const own = sweep().filter((t) => !t.owner)
  const CASES: Array<[string, Array<[number, number]>]> = [
    ['one sub-thread under a parent in the same group', [[1, 0]]],
    ['a sub-thread that needs him under a parent at work', [[0, 4]]],
    ['a closed sub-thread under an open parent', [[1, 2]]],
    ['two parents, sub-threads in several groups', [[2, 0], [3, 0], [5, 4], [7, 4]]],
    ['every other thread under the first', own.slice(1).map((_, i) => [i + 1, 0] as [number, number]).filter((_, i) => i % 2 === 0)],
  ]
  it.each(CASES)('%s', (_name, pairs) => {
    const parentOf = new Map(pairs.map(([c, p]) => [own[c]!.id, own[p]!.id]))
    const all = sweep().map((t) => (!t.owner && parentOf.has(t.id) ? { ...t, ...under(parentOf.get(t.id)!) } as OrgThread : t))
    const list = listOf(all)
    const tree = treeOf(all)
    const flatList = THREAD_GROUPS.flatMap((g) => list[g].map((t) => ({ g, t })))
    const flatTree = THREAD_GROUPS.flatMap((g) => tree.lists[g].map((t) => ({ g, t })))
    // Every record once.
    expect(flatTree.map((x) => x.t).sort((a, b) => a.id.localeCompare(b.id) || Number(!!a.owner) - Number(!!b.owner))).toEqual(flatList.map((x) => x.t).sort((a, b) => a.id.localeCompare(b.id) || Number(!!a.owner) - Number(!!b.owner)))
    // The family of a record: its parent's id, or its own.
    const fam = (t: OrgThread) => (t.owner ? `${t.id}@${t.owner.task_id}` : parentOf.get(t.id) ?? t.id)
    // The Tree's families, in the order drawn, with the group each stands in ...
    const treeFams = flatTree.filter((x, i) => flatTree.findIndex((y) => fam(y.t) === fam(x.t)) === i).map((x) => `${x.g}:${fam(x.t)}`)
    // ... are the List's, each at its first member's place.
    const listFams = flatList.filter((x, i) => flatList.findIndex((y) => fam(y.t) === fam(x.t)) === i).map((x) => `${x.g}:${fam(x.t)}`)
    expect(treeFams).toEqual(listFams)
    // A family is drawn together: its parent, then its sub-threads in the List's order, each one indent in.
    for (const [child, parent] of parentOf) {
      const at = flatTree.findIndex((x) => x.t.id === parent && !x.t.owner)
      const subs = flatList.filter((x) => !x.t.owner && parentOf.get(x.t.id) === parent).map((x) => x.t.id)
      expect(flatTree.slice(at + 1, at + 1 + subs.length).map((x) => x.t.id), `under ${parent}`).toEqual(subs)
      expect(tree.child.has(all.find((t) => t.id === child && !t.owner)!), child).toBe(true)
    }
    expect(tree.child.size).toBe(parentOf.size)
  })

  it('what needs him is never drawn lower than the List draws it: a sub-thread that needs him brings its family to Needs you', () => {
    const all = [
      thread('th-aaaaaa000001', 'Plan the fair', 1, { state: 'working' }),
      thread('th-aaaaaa000002', 'Pick the hall', 2, { state: 'needs', ...under('th-aaaaaa000001') }),
      thread('th-aaaaaa000003', 'Print the flyers', 3, { state: 'working', ...under('th-aaaaaa000001') }),
      thread('th-aaaaaa000004', 'Choose the date', 4, { state: 'needs' }),
    ]
    expect(ids(listOf(all)).needs).toEqual(['th-aaaaaa000004', 'th-aaaaaa000002'])
    const tree = treeOf(all)
    expect(ids(tree.lists).needs).toEqual(['th-aaaaaa000004', 'th-aaaaaa000001', 'th-aaaaaa000002', 'th-aaaaaa000003'])
    expect(tree.lists.working).toEqual([])
    expect([...tree.child.keys()].map((t) => t.id).sort()).toEqual(['th-aaaaaa000002', 'th-aaaaaa000003'])
  })

  it('sub-threads of a named parent stand together under its name, where the first of them stands', () => {
    const all = [
      thread('th-aaaaaa000001', 'Book the van', 1, { state: 'working', ...under('tp-abcdef123456', 'Office move') }),
      thread('th-aaaaaa000002', 'Measure the desks', 2, { state: 'needs', ...under('tp-abcdef123456', 'Office move') }),
      thread('th-aaaaaa000003', 'Water the plants', 3, { state: 'needs' }),
    ]
    const tree = treeOf(all)
    expect(ids(tree.lists).needs).toEqual(['th-aaaaaa000003', 'th-aaaaaa000002', 'th-aaaaaa000001'])
    expect([...tree.named].map(([t, name]) => [t.id, name])).toEqual([['th-aaaaaa000002', 'Office move']])
    expect(tree.child.size).toBe(2)
  })

  it('every level stands at its real depth, right under the thread above it, in the List\'s order at each; the family stands with its most urgent member', () => {
    const [beds, soil, mix, sand, edging] = [1, 2, 3, 4, 5].map((i) => `th-bbbbbb00000${i}`)
    const all = [
      thread(beds!, 'Raised beds', 1, { state: 'working' }),
      thread(soil!, 'Soil', 2, { state: 'working', ...under(beds!) }),
      thread(mix!, 'Compost mix', 3, { state: 'working', ...under(soil!) }),
      thread(sand!, 'Sand', 4, { ...ASKS, ...under(mix!) }),
      thread(edging!, 'Edging', 5, { state: 'working', ...under(beds!), ...closed(6) }),
      thread('th-bbbbbb000006', 'Water the plants', 7, ASKS),
    ]
    const tree = treeOf(all)
    expect(tree.lists.needs.map((t) => `${'  '.repeat(tree.child.get(t) ?? 0)}${t.title}`)).toEqual(['Water the plants', 'Raised beds', '  Soil', '    Compost mix', '      Sand', '  Edging'])
    expect(tree.lists.working).toEqual([])
  })

  it('a thread whose parent is drawn stays under it when that one\'s own parent is not drawn', () => {
    const top = thread('th-bbbbbb000001', 'Raised beds', 1)
    const mid = thread('th-bbbbbb000002', 'Soil', 2, under(top.id))
    const low = thread('th-bbbbbb000003', 'Compost mix', 3, under(mid.id))
    const tree = inFamilies({ open: [low, mid] }, ['open'], parentsHere([top, mid, low], true))
    expect(tree.lists.open).toEqual([mid, low])
    expect([tree.child.get(mid), tree.child.get(low)]).toEqual([undefined, 1])
  })

  it('a parent that only groups is a row over what is below it, where the first of them stands; with nothing below, it is with what is over', () => {
    const group = { id: 'th-bbbbbb000006', title: 'Spring orders', state: 'working', messages: [], group: true, opener: { text: 'Spring orders', at: at(9), from: 'node', by: 'agent' }, createdAt: at(9), updatedAt: at(9), by: 'agent', ackedAt: at(9), closed: { how: 'acked', at: at(9), by: 'agent' } } as unknown as OrgThread
    const seeds = thread('th-bbbbbb000007', 'Seed order', 10, { ...ASKS, ...under(group.id) })
    const tree = treeOf([group, seeds])
    expect(ids(tree.lists).needs).toEqual([group.id, seeds.id])
    expect([tree.child.get(group), tree.child.get(seeds)]).toEqual([undefined, 1])
    expect(tree.lists.needs.length + tree.lists.working.length + tree.lists.done.length).toBe(2)
    expect(ids(treeOf([group]).lists).done).toEqual([group.id])
  })

  it('a parent that is not in the lists (filtered out, or in Pending triage) leaves its sub-thread at its own place', () => {
    const parent = thread('th-aaaaaa000001', 'Plan the fair', 1, { state: 'working' })
    const sub = thread('th-aaaaaa000002', 'Pick the hall', 2, { state: 'needs', ...under('th-aaaaaa000001') })
    const all = [parent, sub]
    const lists = listOf([sub])
    const tree = inFamilies(lists, THREAD_GROUPS, parentsHere(all, true))
    expect(ids(tree.lists)).toEqual(ids(lists))
    expect(tree.child.size).toBe(0)
  })

  it('a thread says what is below it exactly where the Tree draws it there, whatever the parent between them is', () => {
    const [TOP, MID, LOW] = ['th-dddddd000001', 'th-dddddd000002', 'th-dddddd000003']
    const kinds: Record<string, { mid: Record<string, unknown>; parent: boolean }> = {
      open: { mid: {}, parent: true },
      closed: { mid: closed(12), parent: true },
      'one that only groups': { mid: { messages: [], opener: { text: 'Beds', at: at(1), from: 'node', by: 'agent' }, group: true, ...closed(12) }, parent: true },
      'moved to another task': { mid: { movedTo: { task: 'task-gone', title: 'Hinges', at: at(13), by: 'agent' }, ...closed(13) }, parent: false },
      'moved, its record emptied': { mid: { messages: [], movedTo: { task: 'task-gone', title: 'Hinges', at: at(13), by: 'agent' }, ...closed(13) }, parent: false },
      merged: { mid: { mergedInto: { id: 'th-dddddd000009', at: at(13), by: 'agent' }, ...closed(13) }, parent: false },
      'with no word of anyone': { mid: { messages: [] }, parent: false },
    }
    for (const [kind, { mid, parent }] of Object.entries(kinds)) {
      const all = [thread(TOP, 'Dig the beds', 10, { state: 'working' }), thread(MID, 'Oil the hinge', 11, { ...under(TOP), ...mid }), thread(LOW, 'Which soil', 12, { ...under(MID), ...ASKS })]
      const tree = inFamilies({ all }, ['all'], parentsHere(all, true))
      const says = statusTree(all as never, NOW)
      expect(says.get(LOW)!.own.thread, kind).toBe('decide')
      expect(tree.child.get(all[2]!), `${kind}: how deep the Tree draws it`).toBe(parent ? 2 : undefined)
      expect(says.get(TOP)!.tree, `${kind}: what the top says`).toBe(parent ? 'decide' : says.get(TOP)!.own.thread)
    }
  })

  it('one row per thread id: a thread moved to a task below is drawn as its record from below, not as the pointer left here', () => {
    const pointer = thread('th-cccccc000001', 'Repaint the gate', 10, { movedTo: { task: 'task-gate', title: 'Gate paint', at: at(11), by: 'agent' }, closed: { how: 'dropped', at: at(11), by: 'agent' } })
    const record = thread('th-cccccc000001', 'Repaint the gate', 10, { ...from('task-gate', 'Gate paint'), state: 'needs' })
    const alone = thread('th-cccccc000002', 'Oil the hinge', 12, { movedTo: { task: 'task-gone', title: 'Hinges', at: at(13), by: 'agent' }, closed: { how: 'dropped', at: at(13), by: 'agent' } })
    const lists = { open: [record], closed: [pointer, alone] }
    const tree = inFamilies(lists, ['open', 'closed'], new Map())
    expect(tree.lists.open).toEqual([record])
    // A pointer whose record did not come up here keeps its row.
    expect(tree.lists.closed).toEqual([alone])
    expect(rowCard(record)).toEqual({ id: 'th-cccccc000001', owner: 'task-gate' })
    expect(rowCard(alone)).toEqual({ id: 'th-cccccc000002' })
  })

  /**
   * A family's group is one fact of its threads, never of what he folded (2026-12-23 review: with a
   * parent in a folded Working and a closed sub-thread, opening Closed moved the live parent under
   * "Closed" and Working's count dropped; folding Needs you moved a needing sub-thread into Working).
   * The whole class: every pair of groups a parent and its sub-thread can stand in.
   */
  describe('a family\'s group never depends on what is folded', () => {
    type Make = (id: string, title: string, min: number, extra?: Record<string, unknown>) => OrgThread
    const groupOf = (lists: Record<ThreadGroup, OrgThread[]>, id: string) => THREAD_GROUPS.find((g) => lists[g].some((t) => t.id === id))!
    /** A thread the List draws in each group the made-up states reach: read from the List's own grouping, never assumed. */
    const MAKE = new Map<ThreadGroup, Make>()
    for (const state of STATES) for (const shut of [false, true]) {
      const make: Make = (id, title, min, extra) => thread(id, title, min, { state, ...(shut ? closed(min + 2) : {}), ...extra })
      const g = groupOf(listOf([make('th-aaaaaa000009', 'Alone', 5)]), 'th-aaaaaa000009')
      if (!MAKE.has(g)) MAKE.set(g, make)
    }
    const MADE = [...MAKE.keys()]
    /** The groups of what is over: no live thread is drawn there. */
    const OVER: readonly ThreadGroup[] = ['finished', 'done', 'archived']
    const PAIRS = MADE.flatMap((p) => MADE.map((c) => [p, c] as const))

    it('the model is never told what is folded', () => {
      expect(inFamilies.length, 'inFamilies takes the lists, their order and the parents: no fold').toBe(3)
      const src = readFileSync(join(process.cwd(), 'web/src/components/org/OrgThreads.tsx'), 'utf8')
      expect(src).toContain('const drawn = useDrawnLists(cardsTree, hold, THREAD_GROUPS, byTime ? NO_LISTS : { snoozed, hidden, closed });')
      const view = readFileSync(join(process.cwd(), 'web/src/components/org/thread-cards-tree.tsx'), 'utf8')
      expect(view).toContain('const f = families(groups, order);')
      expect(view).toContain('const f = families(flat, FLAT_LISTS);')
    })

    it('the List\'s order puts what is for him first and what is over last: the rule below stands on it', () => {
      expect(THREAD_GROUPS.slice(0, FOR_HIM_GROUPS.length)).toEqual([...FOR_HIM_GROUPS])
      expect(THREAD_GROUPS.slice(-OVER.length)).toEqual([...OVER])
      // The made-up threads reach the group that needs him, one at work and one of what is over.
      expect(MADE).toEqual(expect.arrayContaining(['needs', 'working']))
      expect(MADE.some((g) => OVER.includes(g)), MADE.join()).toBe(true)
      expect(MADE.length).toBeGreaterThanOrEqual(4)
    })

    it.each(PAIRS)('a parent in %s with a sub-thread in %s: one group, a group for him is never left, a live parent never stands with what is over', (p, c) => {
      const parent = MAKE.get(p)!('th-aaaaaa000001', 'Plan the fair', 10)
      const sub = MAKE.get(c)!('th-aaaaaa000002', 'Pick the hall', 20, under('th-aaaaaa000001'))
      const other = MAKE.get(c)!('th-aaaaaa000003', 'Water the plants', 30)
      const all = [parent, sub, other]
      const list = listOf(all)
      expect([groupOf(list, parent.id), groupOf(list, sub.id)], 'the List draws them where the case says').toEqual([p, c])
      const tree = treeOf(all).lists
      // The family stands together, in the group of its first member in the List's order.
      const at = groupOf(tree, parent.id)
      expect(groupOf(tree, sub.id), 'the family is in one group').toBe(at)
      expect(at).toBe(THREAD_GROUPS.indexOf(p) <= THREAD_GROUPS.indexOf(c) ? p : c)
      // A member the List draws in a group that is for him: the family is in a group that is for him.
      if (FOR_HIM_GROUPS.includes(p) || FOR_HIM_GROUPS.includes(c)) expect(FOR_HIM_GROUPS, `${at} is for him`).toContain(at)
      // A live parent never stands with what is over.
      if (!parent.closed) expect(OVER, `a live parent in ${at}`).not.toContain(at)
      // A thread in no family keeps its group.
      expect(groupOf(tree, other.id)).toBe(c)
    })
  })

  it('every record once, whatever the stored parents say: a ring of parents draws no row twice', () => {
    const a = thread('th-aaaaaa000001', 'Plan the fair', 1)
    const b = thread('th-aaaaaa000002', 'Pick the hall', 2)
    const d = thread('th-aaaaaa000003', 'Print the flyers', 3)
    const line = (id: string, title: string) => ({ id, title, named: false, held: true, siblings: [] })
    const ring = new Map([[a.id, line(b.id, b.title)], [b.id, line(a.id, a.title)], [d.id, line(a.id, a.title)]]) as never
    for (const order of [[b, a, d], [a, b, d], [d, b, a]]) {
      const tree = inFamilies({ open: order }, ['open'], ring)
      expect(tree.lists.open.map((t) => t.id).sort(), order.map((t) => t.id).join()).toEqual([a.id, b.id, d.id])
    }
  })

  it('a record merged away is not drawn beside the live thread from below under its id', () => {
    const merged = thread('th-cccccc000003', 'Sand the gate', 10, { mergedInto: { id: 'th-cccccc000009', title: 'Repaint the gate', at: at(11), by: 'agent' }, closed: { how: 'merged', at: at(11), by: 'agent' } })
    const record = thread('th-cccccc000003', 'Sand the gate', 10, { ...from('task-gate', 'Gate paint'), state: 'needs' })
    const tree = inFamilies({ open: [record], closed: [merged] }, ['open', 'closed'], new Map())
    expect(tree.lists.open).toEqual([record])
    expect(tree.lists.closed).toEqual([])
  })

  it('the flat lists go the same way: a family stands in the first list one of its threads is in', () => {
    const parent = thread('th-aaaaaa000001', 'Plan the fair', 1)
    const sub = thread('th-aaaaaa000002', 'Pick the hall', 2, under('th-aaaaaa000001'))
    const other = thread('th-aaaaaa000003', 'Water the plants', 3)
    const tree = inFamilies({ open: [other, sub], snoozed: [], hidden: [parent], closed: [] }, ['open', 'snoozed', 'hidden', 'closed'], parentsHere([parent, sub, other], true))
    expect(tree.lists.open.map((t) => t.id)).toEqual(['th-aaaaaa000003', 'th-aaaaaa000001', 'th-aaaaaa000002'])
    expect(tree.lists.hidden).toEqual([])
  })
})

describe('a row names the task its card names in the List', () => {
  it('a thread of a task below says that task, as its card does', () => {
    expect(taskLabelOf(thread('th-bbbbbb000001', 'Order the paper', 7, from('task-paper', 'Paper supply')), 'Lead')).toMatchObject({ words: 'From Paper supply', from: 'below' })
  })
  it('a thread moved here says the task it came from', () => {
    expect(taskLabelOf(thread('th-bbbbbb000002', 'Check the invoice', 8, { movedFrom: { task: 'task-paper', title: 'Paper supply' } }), 'Lead')).toMatchObject({ words: 'Moved here from Paper supply' })
  })
  it('a thread he or this task opened here names no other task', () => {
    expect(taskLabelOf(thread('th-bbbbbb000003', 'Fix the printer', 9), 'Lead')).toBeNull()
  })
})

/**
 * One row, one grouping, one order. The Tree's files draw no row and no group of their own and sort
 * nothing: a second copy of any of them is how the Tree and the List came apart.
 */
describe('the Tree has no row, group or order of its own', () => {
  const dir = join(process.cwd(), 'web/src/components/org')
  const codeOf = (rel: string) => readFileSync(join(dir, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const view = codeOf('thread-cards-tree.tsx')
  const model = codeOf('thread-cards-tree-model.ts')

  it('the retired view\'s tree is gone', () => {
    for (const f of ['request-view-tree.tsx', 'request-view-tree-model.ts']) expect(existsSync(join(dir, f)), f).toBe(false)
  })
  it('the rows read one store that stays the same object, and a card asks the Tree for its own row only', () => {
    // A context value made new on each read of the node drew every row again for one thread's change.
    expect(view).toMatch(/const \[store\] = useState\(/)
    expect(view).toMatch(/<TreeRowContext\.Provider value=\{store\}>/)
    expect(codeOf('thread-fold.tsx')).toMatch(/const row = useTreeRowLook\(t\);/)
    expect(codeOf('thread-tree-row.ts')).toMatch(/useSyncExternalStore\(/)
  })
  it('the Tree draws no row of its own: no <li>, no button, no state dot, no count line, no number', () => {
    for (const own of ['<li', '<button', '<ul', 'GROUP_DOT', 'threadNo', 'threadLabel', 'pageCounts', 'DisclosureButton']) {
      expect(view.includes(own), `${own} in thread-cards-tree.tsx`).toBe(false)
      expect(model.includes(own), `${own} in thread-cards-tree-model.ts`).toBe(false)
    }
  })
  it('the Tree sorts nothing and groups nothing: its lists are the List\'s, given to it', () => {
    for (const own of ['.sort(', 'localeCompare', 'changedForHimAt', 'orderedForHim', 'groupThreads', 'threadGroupOf', 'createdAt', 'updatedAt']) {
      expect(view.includes(own), `${own} in thread-cards-tree.tsx`).toBe(false)
      expect(model.includes(own), `${own} in thread-cards-tree-model.ts`).toBe(false)
    }
  })
  it('the list draws each of its lists once, for both views, with its own card', () => {
    const list = codeOf('OrgThreads.tsx')
    // One draw of each list component: the Tree is a frame around them (inTree), never a second draw.
    for (const part of ['<OrgThreadsByState', '<OrgThreadsFlat']) expect(list.split(part).length - 1, part).toBe(1)
    expect(list).toMatch(/inTree\(cardsTree\.tree \? \{/)
    expect(list).toMatch(/groups=\{drawn\.groups\}/)
    expect(view).toMatch(/return frame \? <TreeFrame \{\.\.\.frame\}>\{lists\}<\/TreeFrame> : lists;/)
    // The row is the folded card's own line, told it is in the Tree by the one context.
    const fold = codeOf('thread-fold.tsx')
    expect(fold).toMatch(/folded: drawnFolded \|\| !!treeRow/)
    expect(fold.match(/className=\{`org-thread-folded/g)).toHaveLength(1)
  })
})
