/**
 * A thread, or one request of it, that says wip while nobody works on it (src/core/org/thread-wip-left.ts):
 * which ones its session is told of, once for one standing, and never beside the overdue reminder.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setConversationStatus } from '../../../src/core/org/conversation-status-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { emptyThreads, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { atWorkOrAbove, wipLeftDue, wipLeftLine, wipToldMark } from '../../../src/core/org/thread-wip-left.js'

const NODE = 'task-garden'
const T0 = Date.parse('2026-12-10T08:00:00Z')
const MIN = 60_000
const iso = (min: number) => new Date(T0 + min * MIN).toISOString()
const NOBODY = new Set<string>()

beforeEach(() => { setThreadsRequests(true); setConversationStatus(true) })
afterEach(() => { setThreadsRequests(false); setConversationStatus(false) })

/** His ask, read by the node and answered with "on it" only. */
const wip = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-9a4de0000001', title: 'Rose bed', titled: true, state: 'working', by: `task:${NODE}`, createdAt: iso(0), updatedAt: iso(1),
  messages: [{ id: 'tm-9a4de0000001', at: iso(0), text: 'plant the roses', via: 'chat', req: 7, readAt: iso(1), answer: { at: iso(1), text: 'On it.', interim: true } }],
  ...over,
} as unknown as OrgThread)
const due = (t: OrgThread, working: ReadonlySet<string> | undefined = NOBODY, min = 10) => wipLeftDue(t as never, NODE, working as never, T0 + min * MIN, 10 * MIN)

describe('who is at work', () => {
  it('a task at work, and every task above it', () => {
    const task = (id: string, state: string, parent?: string) => ({ id, phase: 'IN_PROGRESS', user_status: { state }, ...(parent ? { parent_task_id: parent } : {}) }) as never
    expect([...atWorkOrAbove([task('a', 'waiting'), task('b', 'waiting', 'a'), task('c', 'working', 'b'), task('d', 'needs')])].sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('a wip nobody works on', () => {
  it('is named with the request the node said "on it" to', () => {
    const f = due(wip())!
    expect(f).toEqual({ on: 'tm-9a4de0000001', requests: [7], since: iso(1) })
    expect(wipLeftLine(wip(), f, '9 minutes ago')).toBe('- th-9a4de0000001 "Rose bed" (#7): wip, last written 9 minutes ago.')
  })

  it.each<[string, Partial<OrgThread>, ReadonlySet<string> | undefined]>([
    ['its node works', {}, new Set([NODE])],
    ['a task on it works', { tasks: ['task-spade'] } as never, new Set(['task-spade'])],
    ['who works is not known', {}, undefined],
    ['it is closed', { closed: { how: 'acked', at: iso(2), by: 'human' } } as never, NOBODY],
    ['it waits on him', { state: 'needs' }, NOBODY],
    ['it was put aside', { state: 'pending', snoozed: { until: iso(300), at: iso(2), by: `task:${NODE}` } } as never, NOBODY],
    ['the node never wrote on it', { state: 'new' }, NOBODY],
  ])('nobody is told when %s', (_why, over, working) => {
    expect(working === undefined ? wipLeftDue(wip(over) as never, NODE, undefined, T0 + 10 * MIN, 10 * MIN) : due(wip(over), working)).toBeNull()
  })

  it('once: told again only after his next message, a state that changed, or a note that never went', () => {
    const told = wip({ wipTold: wipToldMark(due(wip())!, iso(10), false) })
    expect(due(told, NOBODY, 24 * 60)).toBeNull()
    const more = { ...told, messages: [...told.messages, { ...told.messages[0]!, id: 'tm-9a4de0000002', at: iso(20), readAt: iso(21), answer: { at: iso(21), text: 'On it.', interim: true } }] } as OrgThread
    expect(due(more, NOBODY, 30)).toMatchObject({ on: 'tm-9a4de0000002' })
    const pending = wip({ wipTold: wipToldMark(due(wip())!, iso(10), true) })
    expect(due(pending, NOBODY, 19)).toBeNull()
    expect(due(pending, NOBODY, 21)).not.toBeNull()
    const file = { ...emptyThreads(NODE), threads: [told] } as ThreadsFile
    const latest = updateThread(file, told.id, { latest: 'Digging' } as never, `task:${NODE}`, iso(30)).thread
    expect(latest.wipTold).toBeTruthy()
    expect(updateThread(file, told.id, { state: 'pending' }, `task:${NODE}`, iso(30)).thread.wipTold).toBeUndefined()
  })

  it('is not named by this and the overdue reminder both', () => {
    const later = T0 + 5 * 60 * MIN
    const overdue = threadsDueRecheck([wip()], later)
    expect(overdue).toHaveLength(1)
    expect(threadsDueRecheck([wip({ wipTold: wipToldMark(due(wip())!, iso(10), false) })], later)).toEqual([])
    const reminded = wip({ recheck: { since: overdue[0]!.overdue.since, at: iso(299) } } as never)
    expect(wipLeftDue(reminded as never, NODE, NOBODY as never, later, 10 * MIN)).toBeNull()
  })
})
