/**
 * The Mac hands the caller's thread on from a send its host delivered by itself (2026-12-11: with
 * host_call_entry on, ten named hand-offs between two sessions of one host tagged no thread). The
 * host journals the send's hand-off on its `delivery` record (send-rules.ts handOffOf); the drain
 * runs it after the delivery's own effects (offline-handover.ts handOffOfDelivery), once: a record
 * drained again after an ack that did not arrive is a ledger hit, never a second hand-off. A reply,
 * or a delivery that carries none, hands nothing on. Drained late (the Mac was away), a named
 * thread still goes but nothing is guessed (thread-handoff-run.ts HOST_HANDOFF_GUESS_MS). Once per
 * message: a record drained again at another rev (the host dropped its words) runs no second hand-off
 * (review r1 C M2). A named thread refused at the drain is told to the caller once (A M1), as a note
 * that rides its next turn and wakes nothing, and only while the send is fresh; a named thread that
 * already sits on the target (a repeated send, or a drain run again after a stop between the move and
 * its ledger row) is no refusal and tells nothing (review r2 A M1, B m1, A m3). The named
 * thread is really tagged: the caller's thread lists the target, and only his messages written before
 * the send are held as handed on, at the send's time (B M1, M2).
 *
 * What's real: the handover's rounds, takes and ledger against a fake v2 host journal,
 * handOffOfHostDelivery, handOffThread and the handed-on notes. Stubbed: the task store, the phase
 * writes, the hand-off's parties, the threads store and the caller notice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-host-handoff'))
vi.mock('../../src/ops/index.js', () => ({ executeOp: vi.fn(), getOp: () => undefined }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask: async (id: string) => ({ id, phase: 'IN_PROGRESS', updated_at: '2026-01-01T00:00:00.000Z' }), updateTaskRaw: vi.fn(async () => ({ changed: false })), listTasksByIds: async (ids: string[]) => ids.map((id) => ({ id, title: `Title of ${id}`, phase: id === 'task-hedge' ? 'COMPLETE' : 'IN_PROGRESS' })) }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => null }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession: vi.fn() }))
vi.mock('../../src/core/org/retired-lead.js', () => ({ retiredLead: async () => null }))
vi.mock('../../src/core/phase.js', () => ({ adoptOnInput: vi.fn(async () => {}), applySessionPhase: vi.fn(async () => {}), PROGRAM_RUN_SEND_SOURCE: 'program-run', OFFLINE_PEER_DELIVERY_SOURCE: 'offline-handover-peer' }))
vi.mock('../../src/core/sessions/plugin-run.js', () => ({ programRunDelivery: async () => false }))
vi.mock('../../src/core/org/team-asks.js', () => ({ noteTeamAsk: vi.fn(async () => {}) }))
const handOffParties = vi.hoisted(() => vi.fn(async (): Promise<Record<string, unknown>> => ({ refused: 'You keep no Threads.' })))
vi.mock('../../src/core/org/thread-handoff.js', async (orig) => ({ ...(await orig<object>()), handOffParties }))
const NODE = 'mnodeaaa-0001'
const SENT_AT = Date.now() - 120_000
const THREAD = {
  id: 'th-0a1b2c3d4e5f', title: 'Spring seed order', state: 'working', tasks: [] as string[],
  messages: [
    { id: 'm-before', from: 'user', text: 'which seeds go in first?', at: new Date(SENT_AT - 60_000).toISOString() },
    { id: 'm-after', from: 'user', text: 'and the onions?', at: new Date(SENT_AT + 60_000).toISOString() },
  ],
}
const store = vi.hoisted(() => ({ readThreads: vi.fn(async () => ({ threads: [] as unknown[] })), patchThread: vi.fn(async () => ({})) }))
vi.mock('../../src/core/org/threads-store.js', () => store)
const handOffTo = vi.hoisted(() => vi.fn((): { id: string } | undefined => undefined))
vi.mock('../../src/core/org/thread-follow.js', async (orig) => ({ ...(await orig<object>()), handOffTo }))
const tellCallers = vi.hoisted(() => vi.fn(async () => 1))
vi.mock('../../src/core/sessions/caller-notice.js', async (orig) => ({ ...(await orig<object>()), tellCallers }))

import { runOfflineHandover, _resetOfflineHandoverForTesting } from '../../src/core/offline-handover.js'
import { HOST_HANDOFF_GUESS_MS, handOffOfHostDelivery } from '../../src/core/org/thread-handoff-run.js'
import { adoptOnInput } from '../../src/core/phase.js'
import { handedOnFor } from '../../src/core/org/thread-handed-on.js'
import { rowRides } from '../../src/core/sessions/wake-policy.js'
import { splitLeadingRiders } from '../../src/lib/history-walnut-riders.js'
import { lookupJournaled } from '../../src/core/offline-merge/ledger.js'
import { WALNUT_HOME } from '../../src/constants.js'

/**
 * The rider outcomes of the phone app on the App Store (1.0.2, build 165, 2026-11-11:
 * ios-native/Walnut/Timeline/TimelineInboundMessage.swift riderOutcomes then). A notice in front of
 * his message with an outcome off this list makes that app draw his words inside the notice row.
 */
const RELEASED_PHONE_RIDERS = [
  'moved', 'folder-moved', 'restarted', 'org-update', 'status', 'waiting', 'handed-over', 'timeout', 'task-routing-policy', 'answer-withdrawn',
  'completed', 'error', 'stopped', 'blocked',
]

const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
const TASK_B = 'mtaskbbb-0002'
let hostN = 0

/** A v2 host journal: drain hands over what is not acked; `failAcks` acks that never arrive. */
function host(records: Array<Record<string, unknown>>, o: { failAcks?: number } = {}) {
  let kept = records.slice()
  let failAcks = o.failAcks ?? 0
  const conn = {
    hostKey: `handoff-host-${++hostN}`, journalV2: true, alive: () => false,
    send: async (cmd: string, params?: Record<string, unknown>) => {
      if (cmd === 'offline.drain') return { ok: true, records: kept, now: Date.now() }
      if (cmd === 'offline.ack') {
        if (failAcks-- > 0) throw new Error('link cut before the ack')
        const seqs = (params?.seqs as number[]) ?? []
        kept = kept.filter((r) => !seqs.includes(r.seq as number))
      }
      return { ok: true }
    },
  }
  return { conn, kept: () => kept }
}

const delivery = (seq: number, over: Record<string, unknown> = {}) => ({
  v: 2, seq, opId: `op-garden-${hostN}-${seq}`, rev: 1, at: Date.now(), online: true, kind: 'delivery',
  fromSessionId: A, toSessionId: B, toTaskId: TASK_B, messageId: `qm-host-garden-${seq}`, ...over,
})

describe('the drain hands the thread on from a send its host delivered', () => {
  beforeEach(() => { vi.clearAllMocks(); _resetOfflineHandoverForTesting() })
  afterEach(() => _resetOfflineHandoverForTesting())

  it('a named thread is handed on to the task the send went to, after the delivery\'s own effects', async () => {
    const h = host([delivery(1, { handOff: { thread: 'th-0a1b2c3d4e5f' } })])
    await runOfflineHandover(h.conn)
    expect(handOffParties).toHaveBeenCalledTimes(1)
    expect(handOffParties).toHaveBeenCalledWith(A, TASK_B)
    expect(vi.mocked(adoptOnInput).mock.invocationCallOrder[0]).toBeLessThan(handOffParties.mock.invocationCallOrder[0]!)
    expect(h.kept()).toEqual([])
  })

  it('once: drained again after an ack that never arrived, it is a ledger hit', async () => {
    const h = host([delivery(2, { handOff: { thread: 'th-0a1b2c3d4e5f' } })], { failAcks: 1 })
    await runOfflineHandover(h.conn).catch(() => undefined)
    expect(h.kept()).toHaveLength(1)
    await runOfflineHandover(h.conn)
    expect(h.kept()).toEqual([])
    expect(handOffParties).toHaveBeenCalledTimes(1)
  })

  it('the named thread is tagged: it lists the target, and only his messages written before the send are held, at its time', async () => {
    handOffParties.mockResolvedValueOnce({ from: { id: NODE, title: 'Garden lead', org_role: 'lead' }, target: { id: TASK_B, title: 'Seed sorter' }, p: { byId: new Map() } })
    store.readThreads.mockResolvedValueOnce({ threads: [THREAD] })
    const h = host([delivery(8, { at: SENT_AT, messageId: 'qm-host-garden-tag', handOff: { thread: THREAD.id } })])
    await runOfflineHandover(h.conn)
    expect(store.patchThread).toHaveBeenCalledWith(NODE, THREAD.id, { add_tasks: [TASK_B] }, `task:${NODE}`)
    // His waiting message is held as handed to B by a turn that ended just after the send; the one he wrote since is not.
    expect(handedOnFor('m-before', new Date(SENT_AT + 1_000).toISOString())).toEqual([TASK_B])
    expect(handedOnFor('m-after')).toBeUndefined()
    expect(tellCallers).not.toHaveBeenCalled()
  })

  it('once per message: the record drained again at another rev (its words dropped) hands nothing on a second time', async () => {
    const h = host([delivery(9, { messageId: 'qm-host-garden-rev', handOff: { asks: true }, requestId: 'rq-0e0e0e0e0e0e', handOffText: 'net the berries' })], { failAcks: 1 })
    await runOfflineHandover(h.conn).catch(() => undefined)
    expect(h.kept()).toHaveLength(1)
    const [r] = h.kept()
    h.kept().splice(0, 1, { ...r, rev: 2, handOffText: undefined, wordsEvicted: true })
    await runOfflineHandover(h.conn)
    expect(h.kept()).toEqual([])
    expect(handOffParties).toHaveBeenCalledTimes(1)
  })

  it('a named thread refused at the drain is told to the caller\'s session, once, as a note that wakes nothing', async () => {
    const h = host([delivery(10, { messageId: 'qm-host-garden-no', handOff: { thread: 'th-0f0f0f0f0f0f' } })], { failAcks: 1 })
    await runOfflineHandover(h.conn).catch(() => undefined)
    const [r] = h.kept()
    h.kept().splice(0, 1, { ...r, rev: 2 })
    await runOfflineHandover(h.conn)
    expect(tellCallers).toHaveBeenCalledTimes(1)
    expect((tellCallers.mock.calls[0] as unknown[])[0]).toEqual([{ callerSid: A, op: 'task_send', taskId: TASK_B, reason: 'You keep no Threads.' }])
    const words = ((tellCallers.mock.calls[0] as unknown[])[1] as (i: unknown[]) => string)([])
    expect(words).toContain('Thread th-0f0f0f0f0f0f it named was not handed on: You keep no Threads.')
    // It rides the caller's next turn (sessions/wake-policy.ts): never a turn of its own, never a call for a new send.
    expect(rowRides(words)).toBe(true)
    // An outcome every released phone app folds off the message it rides in front of (review r3: a new one wrapped his words).
    const outcome = /outcome="([^"]+)"/.exec(words)?.[1]
    expect(RELEASED_PHONE_RIDERS).toContain(outcome)
    expect(splitLeadingRiders(`${words}\n\nplant the onions next`)?.body).toBe('plant the onions next')
    expect(words).not.toMatch(/name the right one/)
  })

  it('a refusal drained past the hand-off window (a backlog the Mac drained hours later) tells nothing', async () => {
    const late = Date.now() - 3 * 3600_000
    const h = host([delivery(12, { at: late, messageId: 'qm-host-garden-late', handOff: { thread: 'th-0f0f0f0f0f0f' } })])
    await runOfflineHandover(h.conn)
    expect(handOffParties).toHaveBeenCalledTimes(1)
    expect(tellCallers).not.toHaveBeenCalled()
    expect(h.kept()).toEqual([])
  })

  it('a named thread already on the target\'s Threads (the same thread named to the same task again) is no refusal: nothing told', async () => {
    const moved = { ...THREAD, closed: true, movedTo: { task: TASK_B, title: 'Seed sorter', thread: 'th-1a1a1a1a1a1a' } }
    handOffParties.mockResolvedValueOnce({ from: { id: NODE, title: 'Garden lead', org_role: 'lead' }, target: { id: TASK_B, title: 'Seed sorter' }, p: { byId: new Map() } })
    store.readThreads.mockResolvedValueOnce({ threads: [moved] })
    const h = host([delivery(13, { messageId: 'qm-host-garden-again', handOff: { thread: THREAD.id } })])
    await runOfflineHandover(h.conn)
    expect(handOffParties).toHaveBeenCalledTimes(1)
    expect(tellCallers).not.toHaveBeenCalled()
    expect(store.patchThread).not.toHaveBeenCalled()
  })

  it('moved to another task than the one the send went to: a real refusal, told', async () => {
    const elsewhere = { ...THREAD, closed: true, movedTo: { task: 'mtaskccc-0003', title: 'Bed planner', thread: 'th-2b2b2b2b2b2b' } }
    handOffParties.mockResolvedValueOnce({ from: { id: NODE, title: 'Garden lead', org_role: 'lead' }, target: { id: TASK_B, title: 'Seed sorter' }, p: { byId: new Map() } })
    store.readThreads.mockResolvedValueOnce({ threads: [elsewhere] })
    const h = host([delivery(14, { messageId: 'qm-host-garden-else', handOff: { thread: THREAD.id } })])
    await runOfflineHandover(h.conn)
    expect(tellCallers).toHaveBeenCalledTimes(1)
    expect(((tellCallers.mock.calls[0] as unknown[])[0] as Array<{ reason: string }>)[0].reason).toContain('is on Bed planner\'s Threads already (mtaskccc-0003)')
  })

  it('a stop between the ledger row and the notice never tells twice: the row is written before the notice', async () => {
    const h = host([delivery(15, { messageId: 'qm-host-garden-stop', handOff: { thread: 'th-0f0f0f0f0f0f' } })])
    const key = { hostKey: h.conn.hostKey, home: WALNUT_HOME, opId: 'handoff:qm-host-garden-stop', rev: 1 }
    let rowAtNotice: unknown = 'not told'
    tellCallers.mockImplementationOnce(async () => { rowAtNotice = lookupJournaled(key); return 1 })
    await runOfflineHandover(h.conn)
    expect(tellCallers).toHaveBeenCalledTimes(1)
    expect(rowAtNotice).toBeTruthy()
  })

  it('a named thread already with the lead a worker on another lead\'s team hands it to (handOffTo) is no refusal: nothing told', async () => {
    const LEAD = 'mleadddd-0004'
    const atLead = { ...THREAD, closed: true, movedTo: { task: LEAD, title: 'Orchard lead', thread: 'th-3c3c3c3c3c3c' } }
    handOffParties.mockResolvedValueOnce({ from: { id: NODE, title: 'Garden lead', org_role: 'lead' }, target: { id: TASK_B, title: 'Seed sorter' }, p: { byId: new Map() } })
    handOffTo.mockReturnValueOnce({ id: LEAD })
    store.readThreads.mockResolvedValueOnce({ threads: [atLead] })
    const h = host([delivery(16, { messageId: 'qm-host-garden-lead', handOff: { thread: THREAD.id } })])
    await runOfflineHandover(h.conn)
    expect(handOffParties).toHaveBeenCalledTimes(1)
    expect(tellCallers).not.toHaveBeenCalled()
    expect(store.patchThread).not.toHaveBeenCalled()
  })

  it('the send\'s answer could say nothing, so the drain tells the sender what its card lists now, waking nothing', async () => {
    const parties = { from: { id: NODE, title: 'Garden lead', org_role: 'lead' }, target: { id: TASK_B, title: 'Seed sorter' }, p: { byId: new Map() } }
    handOffParties.mockResolvedValueOnce(parties)
    store.readThreads.mockResolvedValueOnce({ threads: [{ ...THREAD, tasks: ['task-hedge'] }] })
    store.patchThread.mockResolvedValueOnce({ ...THREAD, tasks: ['task-hedge', TASK_B] })
    await runOfflineHandover(host([delivery(11, { messageId: 'qm-host-garden-list', handOff: { thread: THREAD.id } })]).conn)
    expect(tellCallers).toHaveBeenCalledTimes(1)
    const text = (tellCallers.mock.calls[0] as unknown as [unknown, () => string])[1]()
    expect(text).toContain('names 2 tasks to him')
    expect(text).toContain('task-hedge "Title of task-hedge" (complete)')
    expect(text).toContain(`thread_update {"id":"${THREAD.id}","drop_tasks":["<its id>"]}`)
    expect(rowRides(text)).toBe(true)
    // The only task on its card: nothing to look over, nothing told.
    tellCallers.mockClear()
    handOffParties.mockResolvedValueOnce(parties)
    store.readThreads.mockResolvedValueOnce({ threads: [THREAD] })
    store.patchThread.mockResolvedValueOnce({ ...THREAD, tasks: [TASK_B] })
    await runOfflineHandover(host([delivery(12, { messageId: 'qm-host-garden-alone', handOff: { thread: THREAD.id } })]).conn)
    expect(tellCallers).not.toHaveBeenCalled()
  })

  it('a session\'s task start continued here (follower.send, no sender): the delivery or the resume hands on as `by`', async () => {
    const h = host([
      delivery(5, { fromSessionId: '', handOff: { thread: 'th-0a1b2c3d4e5f', by: A } }),
      { v: 2, seq: 6, opId: `op-garden-${hostN}-6`, rev: 1, at: Date.now(), online: true, kind: 'resume', sid: B, taskId: TASK_B, messageId: 'qm-host-garden-6', handOff: { thread: 'th-0f1e2d3c4b5a', by: A } },
    ])
    await runOfflineHandover(h.conn)
    expect(handOffParties.mock.calls).toEqual([[A, TASK_B], [A, TASK_B]])
    expect(h.kept()).toEqual([])
  })

  it('a reply, or a delivery that carries no hand-off (an older host), hands nothing on', async () => {
    const h = host([delivery(3, { reply: true, requestId: 'rq-0a0a0a0a0a0a', handOff: { thread: 'th-0a1b2c3d4e5f' } }), delivery(4)])
    await runOfflineHandover(h.conn)
    expect(handOffParties).not.toHaveBeenCalled()
    expect(h.kept()).toEqual([])
  })
})

describe('handOffOfHostDelivery: drained late, no waiting thread is named', () => {
  beforeEach(() => { handOffParties.mockClear(); tellCallers.mockClear(); store.patchThread.mockClear() })

  it('the crash window (the move ran, its ledger row did not): the run again finds the thread on the target and stays silent', async () => {
    const parties = { from: { id: NODE, title: 'Garden lead', org_role: 'lead' }, target: { id: TASK_B, title: 'Seed sorter' }, p: { byId: new Map() } }
    const sent = { fromSessionId: A, toSessionId: B, toTaskId: TASK_B, handOff: { thread: THREAD.id } }
    // The first run moves it (the drain stopped before it wrote `handoff:<messageId>`).
    handOffParties.mockResolvedValueOnce(parties)
    store.readThreads.mockResolvedValueOnce({ threads: [THREAD] })
    const first = await handOffOfHostDelivery(sent, TASK_B, 1_000)
    expect(first?.refused).toBeUndefined()
    expect(store.patchThread).toHaveBeenCalledWith(NODE, THREAD.id, { add_tasks: [TASK_B] }, `task:${NODE}`)
    // The drain after the restart runs it again: the thread now sits with B.
    handOffParties.mockResolvedValueOnce(parties)
    store.readThreads.mockResolvedValueOnce({ threads: [{ ...THREAD, closed: true, movedTo: { task: TASK_B, title: 'Seed sorter', thread: 'th-1a1a1a1a1a1a' } }] })
    expect(await handOffOfHostDelivery(sent, TASK_B, 2_000)).toBeNull()
    expect(tellCallers).not.toHaveBeenCalled()
  })

  it('a reply asked with no thread named looks for his waiting threads only while fresh; a named thread goes either way', async () => {
    const asked = { fromSessionId: A, toSessionId: B, toTaskId: TASK_B, requestId: 'rq-0b0b0b0b0b0b', handOff: { asks: true } }
    await handOffOfHostDelivery(asked, TASK_B, HOST_HANDOFF_GUESS_MS + 1)
    expect(handOffParties).not.toHaveBeenCalled()
    await handOffOfHostDelivery(asked, TASK_B, 1_000)
    expect(handOffParties).toHaveBeenCalledTimes(1)
    const named = await handOffOfHostDelivery({ ...asked, handOff: { thread: 'th-0a1b2c3d4e5f' } }, TASK_B, HOST_HANDOFF_GUESS_MS + 1)
    expect(handOffParties).toHaveBeenCalledTimes(2)
    // A refusal for a named thread is the hand-off's answer (logged at the drain).
    expect(named).toMatchObject({ refused: 'You keep no Threads.' })
    expect(await handOffOfHostDelivery({ ...asked, fromSessionId: '' }, TASK_B, 0)).toBeNull()
  })
})
