/**
 * Guard: a thread says one status, and its group is that status's (2026-12-23, the user's list: a card
 * in Waiting read WIP, one in Needs you read "Needs you"). Every thread shape of thread-shapes.ts,
 * with its task at work, idle, or not known, and every place an Acknowledge leaves it in, is put through
 * the status function and the group function. A thread his view lists for words he has not read is his by
 * the old read marks (threadGroupWhy `stands`), so it is asked only for the word it stands on.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listedForHim } from '../../../src/core/org/thread-view.js'
import { threadGroupWhy, threadStateOf, setDoneKindRead, setStatusReads, setWorkingByTaskRead, type ThreadGroup } from '../../../src/core/org/thread-groups.js'
import { threadStatus, type ThreadStatus5 } from '../../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { NOW, ago, threadShapes } from './thread-shapes'

const GROUPS_OF: Record<ThreadStatus5, readonly ThreadGroup[]> = {
  decide: ['needs'], read: ['read', 'needs'], wip: ['working'], wait: ['waiting'], done: ['finished', 'done', 'archived'],
}
const WORK = [undefined, new Set<string>(), new Set(['task-garden'])]

beforeEach(() => { setDoneKindRead(() => ({ counts: true, group: true })); setWorkingByTaskRead(() => true) })
afterEach(() => { setDoneKindRead(() => ({ counts: false, group: false })); setWorkingByTaskRead(() => false) })

const acks: Array<Partial<OrgThread>> = [
  {}, { ackedResult: true }, { ackedResult: false },
  ...(['working', 'waiting', 'closed'] as const).flatMap((to) => (['node', 'walnut'] as const).map((by) => ({ ackedResult: true, ackPlaced: { to, by, at: ago(1e5) } }) as Partial<OrgThread>)),
].map((x) => ({ state: 'pending', ackedAt: ago(5e5), reactedAt: ago(5e5), ...x }) as Partial<OrgThread>)

describe('one status, one group', () => {
  const rows = [
    ...threadShapes().filter((x) => !x.listed).map((x) => ({ name: x.name, t: x.t })),
    ...acks.map((extra) => ({ name: `acked ${JSON.stringify(extra)}`, t: { id: 'th-acked0000001', title: 'Beans', messages: [], createdAt: ago(9e6), updatedAt: ago(1e6), opener: { from: 'node', at: ago(9e6), text: 'The beans are in.', by: 'agent' }, known: { through: 'opener', at: ago(5e5), by: 'human' }, ...extra } as unknown as OrgThread })),
  ].flatMap((r) => [r, { name: `${r.name} with a task`, t: { ...r.t, tasks: ['task-garden'] } as OrgThread }])

  it('holds for every shape he has nothing unread on', () => {
    expect(rows.length).toBeGreaterThan(100)
    const wrong: string[] = []
    for (const { name, t } of rows) for (const working of WORK) {
      const status = threadStatus(t, NOW, [], { working })
      const { group } = threadGroupWhy(t, false, NOW, working)
      // Needs you goes by the stored state, the status by the question that stands, until a decision is its own message's status alone.
      if (status === 'decide' || status === 'read' || group === 'needs') continue
      if (!GROUPS_OF[status].includes(group)) wrong.push(`${name} at work=${working ? working.size : 'unknown'}: ${status} in ${group}`)
    }
    expect([...new Set(wrong)]).toEqual([])
  })

  it('with the switch on, holds for every shape, unread ones too, listed or not, and lists what needs him', () => {
    setStatusReads(() => true)
    try {
      const all = [...rows, ...threadShapes().filter((x) => x.listed).map((x) => ({ name: x.name, t: x.t }))]
        // The same threads as a lead's list holds them: of a task below.
        .flatMap((x) => [x, { name: `${x.name}, of a task below`, t: { ...x.t, owner: { task_id: 'task-shed', title: 'Shed', at: ago(1e6) } } as unknown as OrgThread }])
      const wrong: string[] = []
      for (const { name, t } of all) for (const working of WORK) for (const listed of [true, false]) {
        const status = threadStatus(t, NOW, [], { working })
        const { group } = threadGroupWhy(t, listed, NOW, working)
        if (!GROUPS_OF[status].includes(group)) wrong.push(`${name} at work=${working ? working.size : 'unknown'}: ${status} in ${group}`)
        if (!t.owner && !t.closed && (status === 'read' || status === 'decide') !== (listedForHim([t], NOW).length > 0)) wrong.push(`${name}: ${status}, listed ${listedForHim([t], NOW).length}`)
      }
      expect([...new Set(wrong)]).toEqual([])
    } finally { setStatusReads(() => false) }
  })

  it('gives a Board card no state from a result he acknowledged, as the server groups it', () => {
    setDoneKindRead(() => ({ counts: true, group: false }))
    const over = rows.find((r) => r.name === `acked ${JSON.stringify({ state: 'pending', ackedAt: ago(5e5), reactedAt: ago(5e5), ackedResult: true })} with a task`)!.t
    for (const working of WORK) {
      expect(threadStatus(over, NOW, [], { working })).toBe('done')
      expect(threadStateOf([over], NOW, working)).toBeNull()
    }
  })
})
