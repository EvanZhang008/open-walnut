/**
 * The old groups by request status (the retired request view's rule, kept for the statuses the cards'
 * Tree and status lines read): where a thread the old list drew
 * in each group stands now, by its newest request's status (src/core/org/thread-requests.ts
 * requestsOf and openThreadStatus). The rule held (the QA walk of 2026-12-09 on a copy of real data):
 * an open thread never puts its request into Done only because it waits on someone else, a request
 * of a thread handed to others reads In progress, and nothing the old list showed him by default is
 * hidden by default in the new one.
 *
 * Enumerated from the source: every old group (THREAD_GROUPS), every reason behind Waiting, Working
 * and the results group (WAIT_REASONS, WORK_REASONS, READ_REASONS) and every thread state
 * (THREAD_STATES, through tests/core/org/thread-shapes.ts) has its row in WHERE, so a new group,
 * reason or state fails here until it says where it goes. The sweep walks each shape with every
 * kind of reply (its old answer slot beside it), with no task, a task, a task below, and with every
 * task lookup the web hands the groups, and asserts every (group, reason) pair was reached, not only
 * named. The table is docs/reference/threads.md's
 * "The old groups on the new screen". Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { THREAD_STATES, type OrgThread } from '../../../src/core/org/threads-model.js'
import { READ_REASONS, THREAD_GROUPS, WAIT_REASONS, WORK_REASONS, setDoneKindRead, setStatusReads, setWorkingByTaskRead, threadGroupWhy, type ReadReason, type ThreadGroup, type WaitReason, type WorkReason, type WorkingTasks } from '../../../src/core/org/thread-groups.js'
import { listedForHim, setChoiceReadsRead, snoozedNow } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { requestsOf, type RequestStatus, type RequestThread, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { NOW, ago, threadShapes } from './thread-shapes'

/**
 * Where a thread of an old group or reason goes on the new screen:
 *   shown     its newest request is in Needs you, For your information or In progress (never Done)
 *   done      Done (a closed thread)
 *   any       any group: the old group was folded by default too and the request may be finished
 *   snoozed   the Snoozed list at the end, as before
 *   old card  the section of old cards above the groups (a thread of a task below)
 *   as idle   where the same thread goes with nothing at work: the new screen reads the stored
 *             thread, never the task list, so a task at work moves nothing there (a pending one
 *             reads In progress anyway; a result he read, or one acknowledged and not placed in
 *             Waiting or Working, reads as it would with the task stopped)
 */
type Where = 'shown' | 'done' | 'any' | 'snoozed' | 'old card' | 'as idle'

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
  done_task_needs: 'old card',
  result_read: 'any',
  placed_waiting: 'shown',
  placed_closed: 'any',
  pending: 'shown',
  no_one_working: 'shown',
}
const BY_WORK: Record<WorkReason, Where> = { task_working: 'as idle', node_working: 'shown', placed_working: 'shown', still_owed: 'shown', own_word: 'shown' }
const BY_READ: Record<ReadReason, Where> = { unread_reply: 'shown', result_in: 'shown', chose_unread: 'shown' }

function tableOf(group: ThreadGroup, why: string | undefined): Where {
  if (group === 'waiting') return BY_WAIT[why as WaitReason]
  if (group === 'working') return BY_WORK[why as WorkReason]
  if (group === 'read') return BY_READ[why as ReadReason]
  return BY_GROUP[group]
}

/**
 * Where its old group sends a thread. An open thread of a task below is drawn with its old card
 * whatever its old group (the retired request view's old cards), or in the Snoozed list while
 * snoozed; every other thread goes by its row.
 */
function whereOf(t: OrgThread, group: ThreadGroup, why: string | undefined): Where {
  if (t.owner && !t.closed) return snoozedNow(t, NOW) ? 'snoozed' : 'old card'
  return tableOf(group, why)
}

/** Interim words with news for him (the write did not say they only tell), and a result. */
const NEWS = 'The small seed trays hold forty cells and the large ones twenty; the potting bench fits six of either, so pick a size before Friday.'
const RESULT = 'The seed trays are on the potting bench.'
const HOLD = 'On it.'
const AT = ago(500_000)
const READ_AT = ago(400_000)

const reply = (kind: ThreadReply['kind'], read: boolean, extra: Partial<ThreadReply> = {}): ThreadReply => ({
  name: 'A1', at: AT, filedAt: AT, kind, text: RESULT, from: kind === 'ask' ? 'ask' : 'answer',
  ...(read ? { acted: { at: READ_AT, how: 'ack' as const } } : {}), ...extra,
})

/**
 * The replies a request can hold, as the stage 1 store files them, with the old layer the same store
 * keeps beside them (the answer slot of his message and its read mark), so the old list reads the same words.
 */
interface Variant { replies: ThreadReply[]; answer?: { text: string; at: string; part: true; interim?: true }; read?: true }
const VARIANTS: Record<string, Variant> = {
  'no reply': { replies: [] },
  'holding words': { replies: [reply('working', false, { text: HOLD })], answer: { text: HOLD, at: AT, part: true, interim: true } },
  'update unread': { replies: [reply('update', false, { text: NEWS })], answer: { text: NEWS, at: AT, part: true, interim: true } },
  'update read': { replies: [reply('update', true, { text: NEWS })], answer: { text: NEWS, at: AT, part: true, interim: true }, read: true },
  'answer unread': { replies: [reply('answer', false)], answer: { text: RESULT, at: AT, part: true } },
  'answer read': { replies: [reply('answer', true)], answer: { text: RESULT, at: AT, part: true }, read: true },
  'a decision': { replies: [reply('ask', false, { ask: 'Small or large trays?', options: ['Small', 'Large'] })] },
}

/** The shape as one numbered request with these replies, its old layer beside them. */
const numbered = (t: OrgThread, v: Variant): OrgThread => ({
  ...t, tno: 1,
  messages: [{ ...t.messages[0]!, req: 1, round: 'A', replies: v.replies, ...(v.answer ? { answer: v.answer } : {}), ...(v.read ? { readAt: READ_AT } : {}) }],
}) as unknown as OrgThread

const newestStatus = (t: RequestThread | OrgThread): RequestStatus => requestsOf(t as unknown as RequestThread).at(-1)!.status

/** Who the thread is with: nobody, a task its node handed it to, a task below it popped up from (one holding that task's ask too). */
const WITH: Record<string, Partial<OrgThread>> = {
  'no task': {},
  'a task': { tasks: ['t-bed'] },
  'a task below': { owner: { task_id: 't-below', title: 'Seed bed' } } as Partial<OrgThread>,
  // Its question is that task's own ask: it reaches him through the task's status, never as a card above.
  'a task below holding its ask': { owner: { task_id: 't-below', title: 'Seed bed' }, heldAsk: { id: 'ask-seedbed01', ask: 'Which seed mix for the bed?', was: 'needs' } } as unknown as Partial<OrgThread>,
}
const NODE = 't-shed'
/** What works now, as the web hands the groups its lookup: none given, nothing, its tasks, its node. */
const WORK: Record<string, WorkingTasks | undefined> = {
  'no lookup': undefined,
  'nothing working': new Set(),
  'its task working': new Set(['t-bed', 't-below']),
  'its node working': new Set([NODE]),
}

/** A question of his nobody answered keeps an answered thread in progress, on the old list too: walked by status on its own below. */
const STILL_OWED = 'still_owed'
/** Every (group, reason) pair the old list can give. */
const ALL_PAIRS = [
  ...THREAD_GROUPS.filter((g) => g !== 'waiting' && g !== 'working' && g !== 'read').map((g) => `${g}/`),
  ...Object.keys(WAIT_REASONS).map((w) => `waiting/${w}`),
  ...Object.keys(WORK_REASONS).map((w) => `working/${w}`),
  ...Object.keys(READ_REASONS).map((w) => `read/${w}`),
].sort()

/** The switches that open the old list's every way in: replies as cards, the finished kind, threads by their tasks. */
function allWaysIn(on: boolean): void {
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on)
  setDoneKindRead(() => ({ counts: on, group: false }))
  setWorkingByTaskRead(() => on)
}

describe('every old group, reason and state says where it goes on the new screen', () => {
  beforeAll(() => allWaysIn(true))
  afterAll(() => allWaysIn(false))

  it('the table names every old group and every reason, and nothing else', () => {
    expect(new Set([...Object.keys(BY_GROUP), 'waiting', 'working', 'read'])).toEqual(new Set(THREAD_GROUPS))
    expect(Object.keys(BY_WAIT).sort()).toEqual(Object.keys(WAIT_REASONS).sort())
    expect(Object.keys(BY_WORK).sort()).toEqual(Object.keys(WORK_REASONS).sort())
    expect(Object.keys(BY_READ).sort()).toEqual(Object.keys(READ_REASONS).sort())
  })

  it('every thread shape, with every kind of reply, every task and every task at work, lands where its old group says', () => {
    const reached = new Set<string>()
    const states = new Set<string>()
    let n = 0
    // The shapes' own `listed` is left to the old list's rule (listedForHim), read on each thread as built.
    for (const { t: shape, name } of threadShapes().filter((x) => !x.listed)) {
      for (const [withName, extra] of Object.entries(WITH)) {
        for (const done of [false, true]) {
          if (done && shape.state !== 'answered') continue
          for (const [variant, v] of Object.entries(VARIANTS)) {
            const t = numbered({ ...shape, ...extra, ...(done ? { doneAt: ago(300_000) } : {}) } as OrgThread, v)
            const listed = listedForHim([t], NOW).includes(t)
            const s = newestStatus(t)
            for (const [workName, working] of Object.entries(WORK)) {
              const why = threadGroupWhy(t, listed, NOW, working, NODE)
              const pair = `${why.group}/${why.why ?? ''}`
              const label = `${name} with ${withName}${done ? ' said done' : ''}, ${variant}, ${workName}: old ${pair}, new ${s}`
              let where = whereOf(t, why.group, why.why)
              expect(where, `${label}: no row`).toBeDefined()
              if (where === 'as idle') {
                const idle = threadGroupWhy(t, listed, NOW, new Set(), NODE)
                where = whereOf(t, idle.group, idle.why)
              }
              reached.add(pair)
              states.add(t.state)
              n++
              if (where === 'shown') expect(s, label).not.toBe('done')
              if (where === 'done') expect(s, label).toBe('done')
              if (where === 'old card') expect(t.owner && !t.closed && !snoozedNow(t, NOW), label).toBeTruthy()
              if (where === 'snoozed') expect(!t.closed && snoozedNow(t, NOW), label).toBe(true)
            }
          }
        }
      }
    }
    // A completed task's row, listed above for his reply on its way and never for a decision (its
    // reasons, `above`, leave out `his`: thread-popup.ts poppedRow projects them, no stored thread holds
    // them): the old list keeps it in Waiting, and the new screen draws it with its old card.
    for (const { t: shape, name } of threadShapes().filter((x) => !x.t.closed && x.t.state === 'needs')) {
      const t = {
        ...shape, owner: { task_id: 't-below', title: 'Seed bed' }, above: ['on_its_way'],
        messages: [...shape.messages, { id: `${shape.id}-w`, at: ago(100_000), text: 'Use the finer net.', via: 'follow-up', delivery: { state: 'pending', at: ago(100_000) } }],
      } as unknown as OrgThread
      const listed = listedForHim([t], NOW).includes(t)
      const why = threadGroupWhy(t, listed, NOW, new Set(), NODE)
      const pair = `${why.group}/${why.why ?? ''}`
      const where = whereOf(t, why.group, why.why)
      const label = `${name}, a completed task's row with his reply on its way: old ${pair}`
      expect(where, `${label}: no row`).toBeDefined()
      if (where === 'old card') expect(t.owner && !t.closed && !snoozedNow(t, NOW), label).toBeTruthy()
      reached.add(pair)
      n++
    }
    // His choice on a decision that left another box of the card unread (threads_choice_reads_box): the
    // old list keeps the card in the results group for that box, whatever its state. Its own switch,
    // so the sweep above reads the list as it reads with it off.
    setChoiceReadsRead(() => true)
    try {
      for (const { t: shape, name } of threadShapes().filter((x) => !x.listed && !x.t.closed && !x.t.owner && ['new', 'working', 'pending'].includes(x.t.state))) {
        const asked = numbered(shape, VARIANTS['a decision']!)
        const t = {
          ...asked, opener: { text: 'The seed trays came cracked.', at: ago(900_000), from: 'node' },
          messages: [...asked.messages.map((m) => ({ ...m, readsNothing: true })), { id: `${shape.id}-c`, at: ago(100_000), text: 'Small', via: 'follow-up', chose: true, notLive: true, readsNothing: true }],
        } as unknown as OrgThread
        const listed = listedForHim([t], NOW).includes(t)
        const why = threadGroupWhy(t, listed, NOW, new Set(), NODE)
        const pair = `${why.group}/${why.why ?? ''}`
        const where = whereOf(t, why.group, why.why)
        const label = `${name}, his choice left a box unread: old ${pair}, new ${newestStatus(t)}`
        expect(where, `${label}: no row`).toBeDefined()
        if (where === 'shown') expect(newestStatus(t), label).not.toBe('done')
        reached.add(pair)
        n++
      }
    } finally { setChoiceReadsRead(() => false) }
    expect(n).toBeGreaterThan(10_000)
    // Every way into the old list's groups was walked, not only named: a new reason the sweep cannot reach fails here.
    expect([...reached].sort()).toEqual(ALL_PAIRS)
    // Every state the store can hold was walked (a new state joins THREAD_STATES and so this sweep).
    expect([...states].sort()).toEqual([...THREAD_STATES].sort())
  })
})

describe('the reason only a group by status gives', () => {
  beforeAll(() => { allWaysIn(true); setStatusReads(() => true) })
  afterAll(() => { allWaysIn(false); setStatusReads(() => false) })

  it('a thread the node calls answered over a question of his with only holding words is WIP, and its request is not Done', () => {
    const owed = threadShapes().filter((x) => !x.listed && x.t.state === 'answered').flatMap(({ t: shape, name }) => Object.entries(VARIANTS).map(([variant, v]) => ({ t: numbered(shape, v), label: `${name}, ${variant}` })))
      .filter(({ t }) => threadGroupWhy(t, false, NOW, new Set(), NODE).why === STILL_OWED)
    expect(owed.length).toBeGreaterThan(0)
    for (const { t, label } of owed) {
      expect(threadGroupWhy(t, false, NOW, new Set(), NODE).group, label).toBe('working')
      expect(BY_WORK[STILL_OWED]).toBe('shown')
      expect(newestStatus(t), label).not.toBe('done')
    }
  })
})

describe('the cases the QA walk found, in garden data', () => {
  const base = (extra: Partial<OrgThread>): OrgThread => ({
    id: 'th-aaaa00000001', title: 'Compost bins', state: 'answered', createdAt: ago(9e6), updatedAt: ago(1e6),
    messages: [{ id: 'tm-aaaa00000001', at: ago(3e6), text: 'Can the compost bins go by the shed?', via: 'chat' }], ...extra,
  }) as OrgThread
  const one = (t: OrgThread, replies: ThreadReply[]): OrgThread => numbered(t, { replies })

  it('a thread handed to another team, its answer read: In progress, never Done (old Waiting)', () => {
    const t = base({ state: 'pending' })
    expect(threadGroupWhy(t, false, NOW)).toEqual({ group: 'waiting', why: 'pending' })
    expect(newestStatus(one(t, [reply('answer', true)]))).toBe('working')
  })

  it('placed in Waiting after his Acknowledge: In progress; Acknowledged while the node decides: Done', () => {
    const acked = { state: 'pending' as const, ackedAt: ago(1e6) }
    const waiting = base({ ...acked, ackPlaced: { to: 'waiting', by: 'node', at: ago(9e5), why: 'the joiner comes on Friday' } } as Partial<OrgThread>)
    expect(threadGroupWhy(waiting, false, NOW).group).toBe('waiting')
    expect(newestStatus(one(waiting, [reply('answer', true)]))).toBe('working')
    const deciding = base({ ...acked, messages: [{ ...base({}).messages[0]!, answer: { text: 'The gate is oiled.', at: ago(2e6) } }] } as Partial<OrgThread>)
    expect(threadGroupWhy(deciding, false, NOW).group).toBe('known')
    expect(newestStatus(one(deciding, [reply('answer', true)]))).toBe('done')
  })

  it('a quiet thread handed on with its first post unread: In progress (old Waiting), an unread result: For your information', () => {
    const quiet = base({ state: 'pending', messages: [], opener: { text: 'The council collects green waste on Mondays now.', at: ago(3e6), from: 'node' } } as Partial<OrgThread>)
    const withOpener = { ...quiet, tno: 1, opener: { ...quiet.opener!, req: 1, round: 'A', replies: [{ ...reply('update', false), from: 'opener' }] } } as unknown as RequestThread
    expect(newestStatus(withOpener)).toBe('working')
    expect(newestStatus(one(base({ state: 'pending' }), [reply('answer', false)]))).toBe('fyi')
    // A summary line is no news on a thread someone else has (the old list's rule).
    expect(newestStatus(one(base({ state: 'pending' }), [reply('update', false, { from: 'summary' })]))).toBe('working')
  })

  it('interim words with news under his follow-up on a thread handed on: For your information (old Done, unread reply)', () => {
    allWaysIn(true)
    try {
      const msgs = [
        { id: 'tm-aaaa00000001', at: ago(3e6), text: 'Can the compost bins go by the shed?', via: 'chat', req: 1, round: 'A', replies: [reply('answer', true)], answer: { text: RESULT, at: AT, part: true }, readAt: READ_AT },
        { id: 'tm-aaaa00000002', at: ago(3e5), text: 'And will the council take the old one?', via: 'follow-up', req: 2, round: 'B', replies: [{ ...reply('update', false, { text: NEWS }), name: 'B1', at: ago(2e5), filedAt: ago(2e5) }], answer: { text: NEWS, at: ago(2e5), part: true, interim: true } },
      ]
      for (const extra of [{}, { ackedAt: ago(4e5) }]) {
        const t = { ...base({ state: 'pending', ...extra } as Partial<OrgThread>), tno: 2, messages: msgs } as unknown as OrgThread
        const listed = listedForHim([t], NOW).includes(t)
        expect(threadGroupWhy(t, listed, NOW)).toMatchObject({ group: 'read', why: 'unread_reply' })
        expect(requestsOf(t as unknown as RequestThread).map((r) => r.status)).toEqual(['done', 'fyi'])
      }
    } finally { allWaysIn(false) }
  })

  it('the node says it waits on him with no decision stored, its words read: Needs you', () => {
    expect(newestStatus(one(base({ state: 'needs' }), [reply('answer', true)]))).toBe('needs')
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
    expect(newestStatus(one(base({}), [reply('answer', true)]))).toBe('done')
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
    expect(newestStatus(one(base({ state: 'pending', closed: { by: 'human', at: ago(6e4), how: 'acked' } } as Partial<OrgThread>), [reply('update', false)]))).toBe('done')
  })
})
