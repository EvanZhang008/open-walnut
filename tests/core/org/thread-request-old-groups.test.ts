/**
 * The old groups on the new Threads screen (threads_request_view): where a thread the old list drew
 * in each group stands now, by its newest request's status (src/core/org/thread-requests.ts
 * requestsOf and openThreadStatus). The rule held (the QA walk of 2026-12-09 on a copy of real data):
 * an open thread never puts its request into Done only because it waits on someone else, a request
 * of a thread handed to others reads In progress, and nothing the old list showed him by default is
 * hidden by default in the new one.
 *
 * Enumerated from the source: every old group (THREAD_GROUPS), every reason behind Waiting, Working
 * and the results group (WAIT_REASONS, WORK_REASONS, READ_REASONS) and every thread state
 * (THREAD_STATES, through tests/core/org/thread-shapes.ts) has its row in WHERE, so a new group,
 * reason or state fails here until it says where it goes. The table is docs/reference/threads.md's
 * "The old groups on the new screen". Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { THREAD_STATES, type OrgThread } from '../../../src/core/org/threads-model.js'
import { READ_REASONS, THREAD_GROUPS, WAIT_REASONS, WORK_REASONS, threadGroupWhy, type ReadReason, type ThreadGroup, type WaitReason, type WorkReason } from '../../../src/core/org/thread-groups.js'
import { requestsOf, type RequestStatus, type RequestThread, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { NOW, ago, threadShapes } from './thread-shapes'

/**
 * Where a thread of an old group or reason goes on the new screen:
 *   shown     its newest request is in Needs you, For your information or In progress (never Done)
 *   done      Done (a closed thread)
 *   any       any group: the old group was folded by default too and the request may be finished
 *   snoozed   the Snoozed list at the end, as before
 *   old card  the section of old cards above the groups (a thread of a task below)
 */
type Where = 'shown' | 'done' | 'any' | 'snoozed' | 'old card'

const BY_GROUP: Record<Exclude<ThreadGroup, 'waiting' | 'working' | 'read'>, Where> = {
  needs: 'shown',
  known: 'any',
  finished: 'any',
  done: 'done',
  archived: 'done',
}
const BY_WAIT: Record<WaitReason, Where> = {
  below_not_listed: 'old card',
  snoozed: 'snoozed',
  asked_in_task: 'shown',
  below_needs: 'old card',
  result_read: 'any',
  placed_waiting: 'shown',
  placed_closed: 'any',
  pending: 'shown',
  no_one_working: 'shown',
}
const BY_WORK: Record<WorkReason, Where> = { task_working: 'shown', node_working: 'shown', placed_working: 'shown', own_word: 'shown' }
const BY_READ: Record<ReadReason, Where> = { unread_reply: 'shown', result_in: 'shown' }

function whereOf(group: ThreadGroup, why: string | undefined): Where {
  if (group === 'waiting') return BY_WAIT[why as WaitReason]
  if (group === 'working') return BY_WORK[why as WorkReason]
  if (group === 'read') return BY_READ[why as ReadReason]
  return BY_GROUP[group]
}

const reply = (kind: ThreadReply['kind'], read: boolean, extra: Partial<ThreadReply> = {}): ThreadReply => ({
  name: 'A1', at: ago(2_000_000), filedAt: ago(2_000_000), kind, text: 'The seed trays are on the potting bench.', from: kind === 'ask' ? 'ask' : 'answer',
  ...(read ? { acted: { at: ago(1_500_000), how: 'ack' as const } } : {}), ...extra,
})

/** The replies a request can hold, as the stage 1 store files them. */
const VARIANTS: Record<string, ThreadReply[]> = {
  'no reply': [],
  'holding words': [reply('working', false)],
  'update unread': [reply('update', false)],
  'update read': [reply('update', true)],
  'answer unread': [reply('answer', false)],
  'answer read': [reply('answer', true)],
  'a decision': [reply('ask', false, { ask: 'Small or large trays?', options: ['Small', 'Large'] })],
}

/** The shape as one numbered request with these replies. */
const numbered = (t: OrgThread, replies: ThreadReply[]): RequestThread => ({ ...t, tno: 1, messages: [{ ...t.messages[0]!, req: 1, round: 'A', replies }] }) as unknown as RequestThread

/** His view lists it as the old list would for these words: needs always, a result only while he has not read it. */
const listedAs = (t: OrgThread, replies: ThreadReply[]): boolean =>
  t.state === 'needs' || (t.state === 'answered' && replies.some((r) => !r.acted && (r.kind === 'answer' || r.kind === 'update')))

const newestStatus = (t: RequestThread): RequestStatus => requestsOf(t).at(-1)!.status

describe('every old group, reason and state says where it goes on the new screen', () => {
  it('the table names every old group and every reason, and nothing else', () => {
    expect(new Set([...Object.keys(BY_GROUP), 'waiting', 'working', 'read'])).toEqual(new Set(THREAD_GROUPS))
    expect(Object.keys(BY_WAIT).sort()).toEqual(Object.keys(WAIT_REASONS).sort())
    expect(Object.keys(BY_WORK).sort()).toEqual(Object.keys(WORK_REASONS).sort())
    expect(Object.keys(BY_READ).sort()).toEqual(Object.keys(READ_REASONS).sort())
  })

  it('every thread shape, with every kind of reply, lands where its old group says', () => {
    const seen = new Set<string>()
    let n = 0
    for (const { t, listed, name } of threadShapes()) {
      for (const [variant, replies] of Object.entries(VARIANTS)) {
        if (listed !== listedAs(t, replies)) continue
        const why = threadGroupWhy(t, listed, NOW)
        const where = whereOf(why.group, why.why)
        expect(where, `${name}: no row for ${why.group}/${why.why}`).toBeDefined()
        seen.add(t.state)
        n++
        const s = newestStatus(numbered(t, replies))
        const label = `${name} with ${variant}: old ${why.group}${why.why ? `/${why.why}` : ''}, new ${s}`
        if (where === 'shown') expect(s, label).not.toBe('done')
        if (where === 'done') expect(s, label).toBe('done')
      }
    }
    expect(n).toBeGreaterThan(500)
    // Every state the store can hold was walked (a new state joins THREAD_STATES and so this sweep).
    expect([...seen].sort()).toEqual([...THREAD_STATES].sort())
  })
})

describe('the cases the QA walk found, in garden data', () => {
  const base = (extra: Partial<OrgThread>): OrgThread => ({
    id: 'th-aaaa00000001', title: 'Compost bins', state: 'answered', createdAt: ago(9e6), updatedAt: ago(1e6),
    messages: [{ id: 'tm-aaaa00000001', at: ago(3e6), text: 'Can the compost bins go by the shed?', via: 'chat' }], ...extra,
  }) as OrgThread

  it('a thread handed to another team, its answer read: In progress, never Done (old Waiting)', () => {
    const t = base({ state: 'pending' })
    expect(threadGroupWhy(t, false, NOW)).toEqual({ group: 'waiting', why: 'pending' })
    expect(newestStatus(numbered(t, [reply('answer', true)]))).toBe('working')
  })

  it('placed in Waiting after his Acknowledge: In progress; Acknowledged while the node decides: Done', () => {
    const acked = { state: 'pending' as const, ackedAt: ago(1e6) }
    const waiting = base({ ...acked, ackPlaced: { to: 'waiting', by: 'node', at: ago(9e5), why: 'the joiner comes on Friday' } } as Partial<OrgThread>)
    expect(threadGroupWhy(waiting, false, NOW).group).toBe('waiting')
    expect(newestStatus(numbered(waiting, [reply('answer', true)]))).toBe('working')
    const deciding = base(acked)
    expect(threadGroupWhy(deciding, false, NOW).group).toBe('known')
    expect(newestStatus(numbered(deciding, [reply('answer', true)]))).toBe('done')
  })

  it('a quiet thread handed on with its first post unread: In progress (old Waiting), an unread result: For your information', () => {
    const quiet = base({ state: 'pending', messages: [], opener: { text: 'The council collects green waste on Mondays now.', at: ago(3e6), from: 'node' } } as Partial<OrgThread>)
    const withOpener = { ...quiet, tno: 1, opener: { ...quiet.opener!, req: 1, round: 'A', replies: [{ ...reply('update', false), from: 'opener' }] } } as unknown as RequestThread
    expect(newestStatus(withOpener)).toBe('working')
    expect(newestStatus(numbered(base({ state: 'pending' }), [reply('answer', false)]))).toBe('fyi')
    expect(newestStatus(numbered(base({ state: 'pending' }), [reply('update', false)]))).toBe('working')
  })

  it('the node says it waits on him with no decision stored, its words read: Needs you', () => {
    expect(newestStatus(numbered(base({ state: 'needs' }), [reply('answer', true)]))).toBe('needs')
  })

  it('a follow-up on a thread whose older request holds the decision keeps its own status: one Needs you', () => {
    const t = {
      ...base({ state: 'needs' }), tno: 1,
      messages: [
        { id: 'tm-aaaa00000001', at: ago(3e6), text: 'Which bins?', via: 'chat', req: 1, round: 'A', replies: [reply('ask', false, { ask: 'Wood or plastic?', options: ['Wood', 'Plastic'] })] },
        { id: 'tm-aaaa00000002', at: ago(2e6), text: 'Is larch safe near the pond?', via: 'chat', req: 2, round: 'B' },
      ],
    } as unknown as RequestThread
    expect(requestsOf(t).map((r) => r.status)).toEqual(['needs', 'working'])
  })

  it('a result he read on a thread still answered is Done; an older request keeps its own status', () => {
    expect(newestStatus(numbered(base({}), [reply('answer', true)]))).toBe('done')
    const two = {
      ...base({ state: 'pending' }), tno: 1,
      messages: [
        { id: 'tm-aaaa00000001', at: ago(3e6), text: 'Can the compost bins go by the shed?', via: 'chat', req: 1, round: 'A', replies: [reply('answer', true)] },
        { id: 'tm-aaaa00000002', at: ago(2e6), text: 'And the leaf cage?', via: 'chat', req: 2, round: 'B', replies: [{ ...reply('answer', true), name: 'B1' }] },
      ],
    } as unknown as RequestThread
    expect(requestsOf(two).map((r) => r.status)).toEqual(['done', 'working'])
  })

  it('a closed thread is Done whatever it waited on', () => {
    expect(newestStatus(numbered(base({ state: 'pending', closed: { by: 'human', at: ago(6e4), how: 'acked' } } as Partial<OrgThread>), [reply('update', false)]))).toBe('done')
  })
})
