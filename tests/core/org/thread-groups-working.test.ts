/**
 * A thread whose task is working is drawn In progress, not Waiting (experiment threads_working_by_task;
 * src/core/org/thread-groups.ts threadGroupOf, thread-at-work.ts). Waiting is only for what really
 * waits: his snooze, a decision asked in a task, something outside, a placement that says so.
 * Invented data throughout.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREAD_STATES, type OrgThread } from '../../../src/core/org/threads-model.js'
import {
  ARCHIVE_AFTER_MS, FOR_HIM_GROUPS, THREAD_GROUPS, WAIT_REASONS, WORK_REASONS, groupThreads, setWorkingByTaskRead, threadCounts, backingNode, threadGroupOf, threadGroupWhy, threadStateOf, threadsForHim, workingTaskIds,
} from '../../../src/core/org/thread-groups.js'
import { listedForHim } from '../../../src/core/org/thread-view.js'
import { NOW, ago, threadShapes } from './thread-shapes'

const on = (v: boolean) => setWorkingByTaskRead(() => v)
afterEach(() => on(false))

const th = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-aaaaaaaaaaaa', title: 'Seed trays', state: 'pending', createdAt: ago(9e6), updatedAt: ago(1e6),
  messages: [{ id: 'tm-aaaaaaaaaaaa', at: ago(9e6), text: 'Order seed trays', via: 'chat' as const }], tasks: ['t-1'], ...over,
}) as OrgThread
/** The same with his question answered. */
const answered = { messages: [{ ...th().messages[0]!, answer: { text: 'They are on their way.', at: ago(8e6) } }] } as Partial<OrgThread>
const below = (over: Partial<OrgThread> = {}) => th({ owner: { task_id: 't-1', title: 'Trays' }, ...over })
const task = (id: string, state: 'working' | 'waiting' | 'needs', phase = 'IN_PROGRESS') => ({ id, phase, user_status: { state } }) as never

const WORKING = new Set(['t-1'])
const NONE = new Set<string>()

describe('which tasks are working', () => {
  it('reads the status he reads: only an open task in Working', () => {
    const set = workingTaskIds([task('a', 'working'), task('b', 'waiting'), task('c', 'needs'), task('d', 'working', 'COMPLETE')])
    expect([...set]).toEqual(['a'])
  })
})

describe('a thread handed to a task (switch on)', () => {
  it('is Working while the task works, Waiting once it parks, Waiting once it completes, Waiting with no task', () => {
    on(true)
    expect(threadGroupOf(th(), false, NOW, workingTaskIds([task('t-1', 'working')]))).toBe('working')
    expect(threadGroupOf(th(), false, NOW, workingTaskIds([task('t-1', 'waiting')]))).toBe('waiting')
    expect(threadGroupOf(th(), false, NOW, workingTaskIds([task('t-1', 'working', 'COMPLETE')]))).toBe('waiting')
    expect(threadGroupOf(th({ tasks: [] }), false, NOW, WORKING)).toBe('waiting')
    expect(threadGroupOf(th({ tasks: undefined }), false, NOW, WORKING)).toBe('waiting')
  })

  it('is Working when any one of its tasks works', () => {
    on(true)
    expect(threadGroupOf(th({ tasks: ['t-9', 't-1'] }), false, NOW, WORKING)).toBe('working')
  })

  it('a result he already read (answered, not listed) is over, whatever its task does', () => {
    on(true)
    expect(threadGroupOf(th({ ...answered, state: 'answered' }), false, NOW, WORKING)).toBe('known')
    expect(threadGroupOf(th({ ...answered, state: 'answered' }), false, NOW, NONE)).toBe('known')
    expect(threadGroupOf(th({ state: 'answered' }), false, NOW, NONE), 'nobody answered his question').toBe('working')
  })

  it('an acknowledged result stays over, whatever its task does, until the node places it', () => {
    on(true)
    const acked = { ...answered, ackedAt: ago(1e6) }
    expect(threadGroupOf(th(acked), false, NOW, WORKING)).toBe('known')
    expect(threadGroupOf(th({ ...acked, ackPlaced: { to: 'waiting', by: 'node', at: ago(9e5) } }), false, NOW, WORKING)).toBe('waiting')
    expect(threadGroupOf(th({ ...acked, ackPlaced: { to: 'working', by: 'node', at: ago(9e5) } }), false, NOW, NONE)).toBe('working')
    expect(threadGroupOf(th({ ...acked, ackPlaced: { to: 'working', by: 'walnut', at: ago(9e5) } }), false, NOW, WORKING)).toBe('known')
    expect(threadGroupOf(th({ ...acked, ackPlaced: { to: 'closed', by: 'walnut', at: ago(9e5) } }), false, NOW, NONE)).toBe('known')
    // Read while its work went on (no result on it yet): the node's work.
    expect(threadGroupOf(th({ ...acked, ackedResult: false }), false, NOW, NONE)).toBe('working')
  })
})

describe('a thread of a task below, not listed for him (switch on)', () => {
  it('goes by its own state, a pending one by its task, and a result read there is over', () => {
    on(true)
    expect(threadGroupOf(below({ state: 'working' }), false, NOW, WORKING)).toBe('working')
    expect(threadGroupOf(below({ state: 'new' }), false, NOW, WORKING)).toBe('working')
    expect(threadGroupOf(below({ state: 'pending' }), false, NOW, WORKING)).toBe('working')
    expect(threadGroupOf(below({ state: 'pending' }), false, NOW, NONE)).toBe('waiting')
    expect(threadGroupOf(below({ ...answered, state: 'answered' }), false, NOW, WORKING)).toBe('known')
    expect(threadGroupOf(below({ ...answered, state: 'answered' }), false, NOW, NONE)).toBe('known')
  })

  it('a decision he is not asked here (needs, not listed) waits', () => {
    on(true)
    expect(threadGroupOf(below({ state: 'needs' }), false, NOW, WORKING)).toBe('waiting')
  })

  it('listed for him it is his, as before', () => {
    on(true)
    expect(threadGroupOf(below({ state: 'needs' }), true, NOW, WORKING)).toBe('needs')
    expect(threadGroupOf(below({ ...answered, state: 'answered' }), true, NOW, WORKING)).toBe('read')
  })
})

describe('what stays Waiting or unchanged even with a working task (switch on)', () => {
  it('his snooze, a decision asked in a task, and a thread placed in Waiting after Acknowledge', () => {
    on(true)
    const snoozed = { until: new Date(NOW + 3_600_000).toISOString(), at: ago(6e4) }
    expect(threadGroupOf(th({ snoozed }), false, NOW, WORKING)).toBe('waiting')
    expect(threadGroupOf(below({ state: 'working', snoozed }), false, NOW, WORKING)).toBe('waiting')
    const askedIn = { task: 't-1', title: 'Trays', ask: 'Which size?', via: 'owner' as const }
    expect(threadGroupOf(th({ askedIn }), false, NOW, WORKING)).toBe('waiting')
    expect(threadGroupOf(below({ state: 'working', askedIn }), false, NOW, WORKING)).toBe('waiting')
    expect(threadGroupOf(th({ ackedAt: ago(1e6), ackPlaced: { to: 'waiting', by: 'node', at: ago(9e5) } }), false, NOW, WORKING)).toBe('waiting')
  })

  it('Needs you, Done, Closed and Archived', () => {
    on(true)
    expect(threadGroupOf(th({ state: 'needs' }), true, NOW, WORKING)).toBe('needs')
    expect(threadGroupOf(th({ state: 'answered' }), true, NOW, WORKING)).toBe('read')
    expect(threadGroupOf(th({ closed: { how: 'acked', at: ago(6e4), by: 'human' } as never }), false, NOW, WORKING)).toBe('done')
    expect(threadGroupOf(th({ closed: { how: 'acked', at: ago(ARCHIVE_AFTER_MS), by: 'human' } as never }), false, NOW, WORKING)).toBe('archived')
  })
})

describe('with the switch off, or no lookup given, every case reads as before', () => {
  it('every thread shape, with and without an owner, gives the same group', () => {
    for (const { t, listed, name } of threadShapes()) {
      for (const shape of [t, { ...t, owner: { task_id: 't-1', title: 'Trays' } } as OrgThread, { ...t, tasks: ['t-1'] } as OrgThread]) {
        on(false)
        const before = threadGroupOf(shape, listed, NOW)
        expect(threadGroupOf(shape, listed, NOW, WORKING), `${name}: switch off`).toBe(before)
        on(true)
        expect(threadGroupOf(shape, listed, NOW), `${name}: no lookup`).toBe(before)
      }
    }
  })

  it('with the switch on, no thread moves anywhere but between Waiting and Working', () => {
    on(true)
    for (const { t, listed, name } of threadShapes()) {
      for (const shape of [t, { ...t, owner: { task_id: 't-1', title: 'Trays' } } as OrgThread, { ...t, tasks: ['t-1'] } as OrgThread]) {
        const off = threadGroupOf(shape, listed, NOW)
        for (const working of [WORKING, NONE]) {
          const now = threadGroupOf(shape, listed, NOW, working)
          expect(THREAD_GROUPS, name).toContain(now)
          if (now !== off) {
            expect(['waiting', 'working', 'known'], `${name}: ${off} -> ${now}`).toContain(off)
            expect(['waiting', 'working'], `${name}: ${off} -> ${now}`).toContain(now)
          }
        }
      }
    }
  })

  it('no number that counts for him changes, whatever the tasks do', () => {
    on(true)
    const list = threadShapes().map((x) => ({ ...x.t, ...(x.listed ? {} : {}), owner: undefined }) as OrgThread)
    const all = [...list, ...list.map((t, i) => ({ ...t, id: `th-${i.toString(16).padStart(11, 'f')}x`, owner: { task_id: 't-1', title: 'Trays' } }) as OrgThread)]
    const lit = threadsForHim(all, NOW).map((t) => t.id)
    expect(lit.length).toBeGreaterThan(0)
    const groups = groupThreads(all, NOW, WORKING)
    expect(groups.needs.length + groups.read.length).toBe(lit.length)
    for (const g of FOR_HIM_GROUPS) expect(groupThreads(all, NOW, NONE)[g].map((t) => t.id)).toEqual(groups[g].map((t) => t.id))
    expect(threadCounts(all, NOW).shown).toBe(lit.length)
    expect(listedForHim(all, NOW).length).toBeGreaterThan(0)
  })
})

describe('the task a thread lists, read by its Board chip', () => {
  it('a task\'s own pending thread reads working while one of its tasks works', () => {
    on(true)
    expect(threadStateOf([th()], NOW, WORKING)?.state).toBe('working')
    expect(threadStateOf([th()], NOW, NONE)?.state).toBe('waiting')
    expect(threadStateOf([th()], NOW)?.state).toBe('waiting')
    on(false)
    expect(threadStateOf([th()], NOW, WORKING)?.state).toBe('waiting')
  })
})

describe('a thread with tasks that says new or working (switch on)', () => {
  const lead = 'lead-1'
  // The node id the callers pass: an org lead's is left out (backingNode), a plain task's is its own.
  const asLead = backingNode({ id: lead, org_role: 'lead' })
  const asPlain = backingNode({ id: lead })
  const handed2 = (state = 'working') => th({ state, tasks: ['t-1', 't-2'] })
  it('a thread of a task below is Working only while its task works, and Waiting (no_one_working) otherwise', () => {
    on(true)
    for (const state of ['new', 'working']) {
      expect(threadGroupWhy(below({ state }), false, NOW, WORKING), `${state}, task working`).toEqual({ group: 'working', why: 'task_working' })
      expect(threadGroupWhy(below({ state }), false, NOW, workingTaskIds([task('t-1', 'waiting')])), `${state}, task parked`).toEqual({ group: 'waiting', why: 'no_one_working' })
      expect(threadGroupWhy(below({ state }), false, NOW, workingTaskIds([task('t-1', 'working', 'COMPLETE')])), `${state}, task finished`).toEqual({ group: 'waiting', why: 'no_one_working' })
    }
  })

  it('the listing node never backs a thread of a task below', () => {
    on(true)
    expect(threadGroupOf(below({ state: 'working' }), false, NOW, new Set([lead]), asPlain)).toBe('waiting')
  })

  it('a node\'s thread handed to two tasks: Waiting while both are parked, Working when one starts, Waiting when it parks again', () => {
    on(true)
    const parked = new Set<string>()
    expect(threadGroupWhy(handed2(), false, NOW, parked, asLead)).toEqual({ group: 'waiting', why: 'no_one_working' })
    expect(threadGroupWhy(handed2(), false, NOW, new Set(['t-2']), asLead)).toEqual({ group: 'working', why: 'task_working' })
    expect(threadGroupWhy(handed2(), false, NOW, parked, asLead)).toEqual({ group: 'waiting', why: 'no_one_working' })
  })

  it('a plain task working on its own thread backs it, with its subtasks parked', () => {
    on(true)
    expect(threadGroupWhy(handed2(), false, NOW, new Set([lead]), asPlain)).toEqual({ group: 'working', why: 'node_working' })
    expect(threadGroupOf(handed2(), false, NOW, new Set([lead]))).toBe('waiting')
  })

  it('a thread whose only task is completed or deleted reads Waiting (no_one_working): nothing is left to back it', () => {
    on(true)
    const only = th({ state: 'working', tasks: ['t-1'] })
    expect(threadGroupWhy(only, false, NOW, workingTaskIds([task('t-1', 'working', 'COMPLETE')]), asLead)).toEqual({ group: 'waiting', why: 'no_one_working' })
    // Deleted: the task is not in the list at all, so no task is working.
    expect(threadGroupWhy(only, false, NOW, workingTaskIds([task('t-9', 'working')]), asLead)).toEqual({ group: 'waiting', why: 'no_one_working' })
    expect(threadGroupWhy(below({ state: 'working' }), false, NOW, workingTaskIds([]), asLead)).toEqual({ group: 'waiting', why: 'no_one_working' })
  })

  it('a lead in a turn backs nothing: its thread with both tasks parked is Waiting', () => {
    on(true)
    expect(asLead).toBeUndefined()
    for (const role of ['main', 'lead', 'router']) {
      expect(backingNode({ id: lead, org_role: role }), role).toBeUndefined()
    }
    expect(backingNode({ id: lead, org_role: undefined })).toBe(lead)
    expect(threadGroupWhy(handed2(), false, NOW, new Set([lead]), asLead)).toEqual({ group: 'waiting', why: 'no_one_working' })
    // Its tasks still back it, the lead working or not.
    expect(threadGroupWhy(handed2(), false, NOW, new Set([lead, 't-2']), asLead)).toEqual({ group: 'working', why: 'task_working' })
  })

  it('a thread with no tasks and no owner keeps the node\'s own word, whatever the node does', () => {
    on(true)
    for (const working of [new Set<string>(), new Set([lead])]) {
      expect(threadGroupWhy(th({ state: 'working', tasks: [] }), false, NOW, working, asPlain)).toEqual({ group: 'working', why: 'own_word' })
      expect(threadGroupWhy(th({ state: 'new', tasks: undefined }), false, NOW, working, asLead)).toEqual({ group: 'working', why: 'own_word' })
    }
  })

  it('a pending thread with a working task is Working, as before this rule', () => {
    on(true)
    expect(threadGroupWhy(th(), false, NOW, WORKING)).toEqual({ group: 'working', why: 'task_working' })
    expect(threadGroupWhy(th(), false, NOW, new Set(['lead-1']), asPlain)).toEqual({ group: 'waiting', why: 'pending' })
  })

  it('with the switch off, or no lookup, the word stands as before', () => {
    on(false)
    expect(threadGroupOf(handed2(), false, NOW, NONE, asLead)).toBe('working')
    expect(threadGroupOf(below({ state: 'working' }), false, NOW, NONE, asLead)).toBe('waiting')
    on(true)
    expect(threadGroupOf(handed2(), false, NOW)).toBe('working')
  })

  it('every state x tasks x task-working x node-working x lead: Working always has a named backer, and the counts never move', () => {
    on(true)
    for (const state of THREAD_STATES) {
      for (const shape of ['own', 'tasks', 'below'] as const) {
        for (const taskWorks of [false, true]) {
          for (const nodeWorksNow of [false, true]) for (const isLead of [false, true]) {
            for (const listed of [false, true]) {
              const t = shape === 'own' ? th({ state, tasks: [] }) : shape === 'tasks' ? th({ state }) : below({ state })
              const working = new Set([...(taskWorks ? ['t-1'] : []), ...(nodeWorksNow ? [lead] : [])])
              const got = threadGroupWhy(t, listed, NOW, working, isLead ? asLead : asPlain)
              const name = `${state} ${shape} task=${taskWorks} node=${nodeWorksNow} lead=${isLead} listed=${listed}`
              if (got.group === 'working') {
                expect(Object.keys(WORK_REASONS), name).toContain(got.why)
                if (got.why === 'task_working') expect(taskWorks, name).toBe(true)
                if (got.why === 'node_working') expect([nodeWorksNow, shape, isLead], name).toEqual([true, 'tasks', false])
                // A thread with tasks that says new or working never reads Working on the word alone.
                if (shape !== 'own' && (state === 'new' || state === 'working') && !listed) expect(got.why, name).not.toBe('own_word')
              }
              if (got.group === 'waiting') expect(Object.keys(WAIT_REASONS), name).toContain(got.why)
              // The groups that wait on him are the same with and without the lookup.
              const plain = threadGroupOf(t, listed, NOW)
              if (FOR_HIM_GROUPS.includes(plain) || FOR_HIM_GROUPS.includes(got.group)) expect(got.group, name).toBe(plain)
            }
          }
        }
      }
    }
  })
})
