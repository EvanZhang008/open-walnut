/**
 * What the Threads list's Tree holds and where its rows go (web/src/components/org/thread-cards-tree-model.ts).
 *
 * The guard of the class: the Tree is a second look at the list's cards, and the list draws every
 * record of the node's read (each open one in a group, each closed one under Closed, a merged one as
 * its line), so every record has a row in the Tree. 2026-12-19 a walk found the threads of tasks below
 * that came up in a node's list drawn as cards there and missing from the Tree (the new screen's tree
 * leaves them out); a review then found the moved and merged ones the list's Closed draws missing too.
 * `missingFromTree` reads every record of the read, so a new kind the Tree leaves out fails here,
 * whatever its fields. Made-up threads only.
 */
import { describe, it, expect } from 'vitest'
import { NO_ROWS, belowCounts, belowGroups, cardsTreeRows, missingFromTree, openBelow, rowCard, type CardsTreeRows } from '../../web/src/components/org/thread-cards-tree-model'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { TreeNode } from '../../web/src/components/org/request-view-tree-model'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
function thread(id: string, title: string, min: number, extra: Record<string, unknown> = {}): OrgThread {
  return {
    id, title, state: 'answered', createdAt: at(min), updatedAt: at(min + 1),
    messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }],
    ...extra,
  } as unknown as OrgThread
}
const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: at(0), via: 'said' } })
const from = (task: string, title: string) => ({ owner: { task_id: task, title } })

const all = [
  thread('th-aaaaaa000001', 'Release the catalogue', 1),
  thread('th-aaaaaa000002', 'Pick the cover', 2, under('th-aaaaaa000001')),
  thread('th-aaaaaa000003', 'Book the van', 3, under('tp-abcdef123456', 'Office move')),
  thread('th-aaaaaa000004', 'Measure the desks', 4, under('tp-abcdef123456', 'Office move')),
  thread('th-aaaaaa000005', 'Rename the tab', 5, { closed: { how: 'acked', at: at(6), by: 'human' } }),
  // Threads of two tasks below that came up here, one of them closed.
  thread('th-bbbbbb000001', 'Order the paper', 7, from('task-paper', 'Paper supply')),
  thread('th-bbbbbb000002', 'Check the invoice', 8, { ...from('task-paper', 'Paper supply'), closed: { how: 'acked', at: at(9), by: 'human' } }),
  thread('th-bbbbbb000003', 'Fix the printer', 9, from('task-printer', 'Printer repair')),
  // The rest the new screen's tree leaves out: a merged copy, a moved copy, a record with no words yet.
  thread('th-cccccc000001', 'Merged away', 10, { mergedInto: 'th-aaaaaa000001', closed: { how: 'dropped', at: at(10), by: 'agent' } }),
  thread('th-cccccc000002', 'Moved away', 11, { movedTo: { task: 'task-elsewhere', title: 'Elsewhere', at: at(11), by: 'agent' }, closed: { how: 'dropped', at: at(11), by: 'agent' } }),
  { ...thread('th-cccccc000003', 'Empty', 12), messages: [] } as unknown as OrgThread,
]
const rows = cardsTreeRows(all, true)

describe('the Tree holds every thread the list draws as a card', () => {
  it('none is missing', () => {
    expect(missingFromTree(all, rows).map((t) => t.id)).toEqual([])
  })
  it('the threads of tasks below are under their task, the open before the closed', () => {
    // Paper supply's closed invoice (closed at minute 9) is as new as the printer's last words (minute 9): the
    // closed thread counts, and the tie goes by id, so Paper supply leads.
    expect(belowGroups(all).map((g) => [g.title, g.threads.map((t) => t.id)])).toEqual([
      ['Paper supply', ['th-bbbbbb000001', 'th-bbbbbb000002']],
      ['Printer repair', ['th-bbbbbb000003']],
    ])
  })
  it('a merged or moved copy and a record with no words are under Moved or merged, newest first', () => {
    expect(rows.other.map((t) => t.id)).toEqual(['th-cccccc000003', 'th-cccccc000002', 'th-cccccc000001'])
  })
  it('a task is placed by its newest change, closed threads too, and named as its newest thread names it', () => {
    const renamed = [
      thread('th-dddddd000001', 'Order toner', 1, from('task-ink', 'Ink')),
      thread('th-dddddd000002', 'Return the cartridge', 30, { ...from('task-ink', 'Ink and toner'), closed: { how: 'acked', at: at(31), by: 'human' } }),
      thread('th-dddddd000003', 'Book the courier', 20, from('task-post', 'Post room')),
    ]
    expect(belowGroups(renamed).map((g) => [g.title, g.threads.map((t) => t.id)])).toEqual([
      ['Ink and toner', ['th-dddddd000001', 'th-dddddd000002']],
      ['Post room', ['th-dddddd000003']],
    ])
  })
  it('an open thread below is seen, so the own tree says no "No open threads"', () => {
    expect(openBelow(rows)).toBe(true)
    expect(openBelow(cardsTreeRows(all.filter((t) => !t.owner || t.closed), true))).toBe(false)
  })
  it('the guard sees a thread left out', () => {
    expect(missingFromTree(all, { ...rows, below: [] }).map((t) => t.id).sort()).toEqual(['th-bbbbbb000001', 'th-bbbbbb000002', 'th-bbbbbb000003'])
    expect(missingFromTree(all, { ...rows, other: [] }).map((t) => t.id).sort()).toEqual(['th-cccccc000001', 'th-cccccc000002', 'th-cccccc000003'])
  })
})

describe('rowCard: the card a row opens', () => {
  it('a thread, a sub-thread, a thread of a task below and a moved one open their own card', () => {
    for (const id of ['th-aaaaaa000001', 'th-aaaaaa000002', 'th-aaaaaa000004', 'th-bbbbbb000002', 'th-cccccc000002']) expect(rowCard(rows, id)).toBe(id)
  })
  it('a named parent opens its first (oldest) sub-thread', () => {
    expect(rows.tree.some((n) => n.id === 'tp-abcdef123456' && !n.t)).toBe(true)
    expect(rowCard(rows, 'tp-abcdef123456')).toBe('th-aaaaaa000003')
  })
  it('an id not in the Tree opens nothing', () => {
    expect(rowCard(rows, 'th-aaaaaa000009')).toBeNull()
    expect(rowCard(NO_ROWS, 'th-aaaaaa000001')).toBeNull()
  })
})

/** Every row's thread id, as many times as the Tree draws it. */
function rowIds({ tree, below, other }: CardsTreeRows): string[] {
  const out: string[] = []
  const walk = (n: TreeNode) => { if (n.t) out.push(n.t.id); n.branches.forEach(walk) }
  tree.forEach(walk)
  for (const g of below) for (const t of g.threads) out.push(t.id)
  for (const t of other) out.push(t.id)
  return out
}

describe('one row per thread id (a list jump goes by id)', () => {
  // A thread moved to a task below: the closed pointer here keeps its id, and its record there came up here.
  const pointer = thread('th-eeeeee000001', 'Order the paper', 3, { movedTo: { task: 'task-paper', title: 'Paper supply', at: at(4), by: 'agent' }, closed: { how: 'dropped', at: at(4), by: 'agent' } })
  const there = thread('th-eeeeee000001', 'Order the paper', 5, { ...from('task-paper', 'Paper supply'), state: 'needs' })
  const withMove = [...all, pointer, there]
  const moved = cardsTreeRows(withMove, true)
  it('a pointer whose thread came up from below has the one row there, where its card is', () => {
    expect(rowIds(moved).filter((id) => id === 'th-eeeeee000001')).toEqual(['th-eeeeee000001'])
    expect(moved.below.find((g) => g.id === 'task-paper')!.threads.map((t) => t.id)).toContain('th-eeeeee000001')
    expect(moved.other.map((t) => t.id)).not.toContain('th-eeeeee000001')
    expect(missingFromTree(withMove, moved)).toEqual([])
  })
  it('no id is drawn twice, whatever the read holds', () => {
    // An open copy a cut-off move left here, beside its record from below; two pointers of one id.
    const copy = thread('th-eeeeee000002', 'Book the hall', 6)
    const copyThere = thread('th-eeeeee000002', 'Book the hall', 7, from('task-hall', 'Hall booking'))
    const twice = thread('th-eeeeee000003', 'Gone twice', 8, { mergedInto: 'th-aaaaaa000001', closed: { how: 'dropped', at: at(8), by: 'agent' } })
    const odd = cardsTreeRows([...withMove, copy, copyThere, twice, { ...twice }], true)
    const ids = rowIds(odd)
    expect(ids.length).toBe(new Set(ids).size)
  })
})

describe('belowCounts: a row of a task below says what its card offers', () => {
  const waiting = { ...thread('th-ffffff000001', 'Pick the supplier', 1, from('task-paper', 'Paper supply')), state: 'needs' } as OrgThread
  it('an open task\'s thread waiting on him needs him', () => {
    expect(belowCounts(waiting)).toMatch(/needs you/i)
  })
  it('a completed task\'s thread, up only for an unread answer, is no decision: for his information', () => {
    const done = { ...waiting, above: ['reply_unread'] } as unknown as OrgThread
    expect(belowCounts(done)).not.toMatch(/needs you/i)
    expect(belowCounts(done)).toMatch(/for your information/i)
  })
  it('a closed one says Closed', () => {
    expect(belowCounts({ ...waiting, closed: { how: 'acked', at: at(2), by: 'human' } } as unknown as OrgThread)).toBe('Closed')
  })
})
