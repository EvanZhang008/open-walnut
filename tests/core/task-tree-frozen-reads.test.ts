/**
 * Reads of the store's frozen task list do work by the node, not by the board (2026-12-22, stall
 * profiles of the live server; three of its loop holds: task-tree-index.ts shapeHolds checking
 * every row of a list it had just checked, once per node read; treeAround wrapping and freezing
 * one object per row around a node for the node view, which keeps only the rows; Object.isFrozen
 * on the whole board in the status pass, which in Bun walks every element of a frozen array).
 *
 * - treeAround for many nodes on one frozen list reads each row of the list about once in all, not
 *   once per node;
 * - the status pass asks the board list whether it is frozen once, not twice per pass;
 * - the node view of a lead whose team is the whole board freezes the same few objects for a board
 *   four times as big.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-tree-frozen-reads'))

import type { Task } from '../../src/core/types.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { treeAround } from '../../src/core/task-tree-index.js'
import { completeStatusFacts, type StatusFacts } from '../../src/core/user-status-sync.js'
import { computeNodeView } from '../../src/core/org/node-view-compute.js'

const AT = '2026-12-20T00:00:00.000Z'

/** A frozen row, nested arrays frozen too, as the store hands them out (task-cache-rows.ts freezeCachedTask). */
const row = (id: string, over: Partial<Task> = {}): Task => {
  const t = { id, title: `Task ${id}`, project: 'Orchard', phase: 'IN_PROGRESS', status: 'todo', created_at: AT, ...over } as Task
  if (t.org_leads) Object.freeze(t.org_leads)
  return Object.freeze(t)
}

/** Families of four under top-level tasks, each family in a project of its own: small teams, a big board. */
function familyBoard(n: number): Task[] {
  const out: Task[] = []
  for (let i = 0; out.length < n; i++) {
    const top = `top-${i}`
    out.push(row(top, { project: `P${i}` }))
    for (let k = 0; k < 3 && out.length < n; k++) out.push(row(`${top}-k${k}`, { parent_task_id: top, project: `P${i}` }))
  }
  return out
}

/** The list behind a proxy that counts reads of its rows by index. */
function counted(list: readonly Task[]): { list: readonly Task[]; reads: () => number } {
  let n = 0
  const proxy = new Proxy(list, {
    get(target, key, recv) {
      if (typeof key === 'string' && /^\d+$/.test(key)) n++
      return Reflect.get(target, key, recv)
    },
  })
  return { list: proxy, reads: () => n }
}

afterEach(() => { vi.restoreAllMocks() })

describe('tree reads on one frozen list', () => {
  it('read each row about once for all the nodes, not once per node', () => {
    const N = 2_000
    const { list, reads } = counted(Object.freeze(familyBoard(N)))
    treeAround('top-0-k0', list, { allOpen: true }) // the list's index, shape and teammates: every row once or more
    const before = reads()
    const nodes = Array.from({ length: 50 }, (_, i) => `top-${i * 7 + 1}-k1`)
    for (const id of nodes) expect(treeAround(id, list, { allOpen: true }).length).toBeGreaterThan(0)
    const perNode = (reads() - before) / nodes.length
    // Each node's own family is a few rows; a check of the whole list per node reads all N.
    expect(perNode, `rows read per node read on a list of ${N}`).toBeLessThan(N / 10)
  })
})

describe('the status pass on the store snapshot', () => {
  it('asks the board list whether it is frozen once, however many passes', () => {
    const snapshot = Object.freeze(familyBoard(400))
    const facts = (): StatusFacts => ({ sessions: new Map(), sessionsOf: new Map(), titles: new Map(), letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map() }) as unknown as StatusFacts
    const isFrozen = Object.isFrozen
    let onList = 0
    vi.spyOn(Object, 'isFrozen').mockImplementation((o: unknown) => { if (o === snapshot) onList++; return isFrozen(o) })
    for (let pass = 0; pass < 3; pass++) completeStatusFacts(facts(), snapshot, { snapshot: true })
    expect(onList, 'Object.isFrozen calls on the whole board in three passes').toBeLessThanOrEqual(1)
  })
})

describe('the node view of a lead whose team is the whole board', () => {
  /** A lead of project Orchard, every other task in Orchard: its rows around are the whole board. */
  function leadBoard(n: number): Task[] {
    const out = [row('lead', { org_role: 'lead', project: 'Orchard' })]
    for (let i = 1; i < n; i++) {
      out.push(i === 1
        ? row('asker', { user_status: { state: 'needs', source: 'session', ask: 'Prune the pears this week?', at: AT } as Task['user_status'] })
        : row(`t-${i}`))
    }
    return out
  }
  const threads = [{
    id: 'th-prune', title: 'Pear pruning', state: 'needs', ask: 'Prune the pears this week?', tasks: ['asker'],
    messages: [{ id: 'tm-prune', at: AT, text: 'Prune the pears?', via: 'chat' }], createdAt: AT, updatedAt: AT,
  }] as unknown as OrgThread[]

  async function freezesFor(n: number): Promise<number> {
    const list = Object.freeze(leadBoard(n))
    const freeze = Object.freeze
    let calls = 0
    const spy = vi.spyOn(Object, 'freeze').mockImplementation(<T>(o: T): T => { calls++; return freeze(o) })
    try {
      await computeNodeView('lead', threads, list, { carry: false })
    } finally { spy.mockRestore() }
    return calls
  }

  it('freezes the same few objects for a board four times as big', async () => {
    const small = await freezesFor(500)
    const big = await freezesFor(2_000)
    expect(big - small, `Object.freeze calls: ${small} on 500 tasks, ${big} on 2,000`).toBeLessThan(50)
  })
})
