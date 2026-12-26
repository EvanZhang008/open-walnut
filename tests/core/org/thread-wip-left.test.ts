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
import { taskLines } from '../../../src/core/task-lines.js'
import type { UserStatus, UserStatusInput } from '../../../src/core/user-status.js'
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
  const task = (id: string, status: Record<string, unknown>, parent?: string) => ({ id, phase: 'NEED_ACTION', user_status: status, ...(parent ? { parent_task_id: parent } : {}) }) as never
  const NONE = new Set<string>()

  it('a task at work, and every task above it', () => {
    expect([...atWorkOrAbove([task('a', { state: 'waiting' }), task('b', { state: 'waiting' }, 'a'), task('c', { state: 'working' }, 'b'), task('d', { state: 'needs' })], NONE)].sort()).toEqual(['a', 'b', 'c'])
  })

  /** The lines the status itself derives for a task that asks him, with this going on beside it. */
  const asks = (input: Partial<UserStatusInput>) => {
    const status = { state: 'needs', ask: 'Which colour?' } as UserStatus
    return { ...status, lines: taskLines({ phase: 'NEED_ACTION', processStatus: 'idle', ...input } as UserStatusInput, status, T0) }
  }
  it.each<[string, Partial<UserStatusInput>, boolean, boolean]>([
    ['a background command or a subagent of its session runs', { outliving: ['background'] }, false, true],
    ['its agent team works', { outliving: ['team'] }, false, true],
    ['a build it watches runs', { ownWorkTriggers: ['CI run'] }, true, true],
    ['a trigger watches something outside', { triggers: ['a reply'] }, true, true],
    ['nothing of it runs, no trigger will wake it', {}, false, false],
  ])('it asks him and %s: it and the task above it', (_what, input, woken, works) => {
    const tasks = [task('lead', asks({})), task('worker', asks(input), 'lead')]
    expect([...atWorkOrAbove(tasks, new Set(woken ? ['worker'] : []))].sort()).toEqual(works ? ['lead', 'worker'] : [])
  })

  it('a finished task is not at work, whatever trigger it left', () => {
    expect(atWorkOrAbove([{ id: 'a', phase: 'COMPLETE', user_status: { state: 'done' } } as never], new Set(['a'])).size).toBe(0)
  })
})

describe('a wip nobody works on', () => {
  it('is named with the request the node said "on it" to', () => {
    const f = due(wip())!
    expect(f).toEqual({ on: 'tm-9a4de0000001', requests: [7], since: iso(1), named: ['tm-9a4de0000001'] })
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

  it('his question went to a task the thread does not list: silent while that task works, told once it stopped', () => {
    const handed = wip()
    handed.messages = [{ ...handed.messages[0]!, answer: { ...handed.messages[0]!.answer!, handedTo: ['task-spade'] } }] as never
    const as = (working: boolean) => wipLeftDue(handed as never, NODE, NOBODY as never, T0 + 10 * MIN, 10 * MIN, (id) => (id === 'task-spade' ? { working, at: iso(2) } : undefined))
    expect(as(true)).toBeNull()
    expect(as(false)).toMatchObject({ named: ['tm-9a4de0000001'] })
  })

  it('once: told again only after his next message, or a note that never went; never for what the node writes', () => {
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
    // Its answer to the note, whatever state it says, is no new matter: 2026-12-26 each answer to a reminder made the next one.
    expect(updateThread(file, told.id, { state: 'pending' }, `task:${NODE}`, iso(30)).thread.wipTold).toBeTruthy()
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
