/**
 * A quoted hand-off its host delivered by itself, drained by the Mac (thread-handoff-run.ts
 * handOffOfHostDelivery). The quoted thread's mark keeps the time the host delivered the send, not
 * the drain's, so the caller's turn end and its answered check find it as they find an online
 * send's mark. When the caller's turn already ended before the drain (its turn-end settle ran with
 * no mark), the drain settles it then by the lines the caller spoke since the send, once. A
 * replica never runs it on its copy of the threads: only the leader keeps Threads.
 *
 * What's real: handOffOfHostDelivery, handOffThread and listByQuote. Stubbed: the parties, the
 * threads store, the quote match, the turn state and the settle.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handoff-host-quote'))

const NODE = 'mnodeaaa-0001'
const TARGET = 'mtaskbbb-0002'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
const THREAD = { id: 'th-0a1b2c3d4e5f', title: 'Prune the pear trees', state: 'working', tasks: [], messages: [{ id: 'm-1', from: 'user', text: 'prune the pear trees before the frost' }] }

const handOffParties = vi.hoisted(() => vi.fn())
vi.mock('../../../src/core/org/thread-handoff.js', async (orig) => ({ ...(await orig<object>()), handOffParties }))
const store = vi.hoisted(() => ({
  readThreads: vi.fn(async () => ({ threads: [THREAD] })),
  patchThread: vi.fn(async () => ({})),
  noteHandQuoted: vi.fn(async () => {}),
}))
vi.mock('../../../src/core/org/threads-store.js', () => store)
const quotedNow = vi.hoisted(() => vi.fn(async () => [{ thread: THREAD, messages: ['m-1'] }]))
vi.mock('../../../src/core/org/thread-hand-quote.js', async (orig) => ({ ...(await orig<object>()), quotedNow }))
vi.mock('../../../src/core/org/thread-follow.js', async (orig) => ({ ...(await orig<object>()), handOffTo: () => undefined }))
const turnRunning = vi.hoisted(() => ({ value: false }))
vi.mock('../../../src/providers/claude-code-session.js', () => ({ sessionRunner: { isTurnRunning: () => turnRunning.value } }))
vi.mock('../../../src/core/boards/board-team.js', () => ({ resolveBoardCaller: async () => ({ kind: 'task', taskId: NODE }) }))
const settleQuotedAtTurnEnd = vi.hoisted(() => vi.fn(async () => 0))
vi.mock('../../../src/core/org/thread-hand-quote-settle.js', () => ({ settleQuotedAtTurnEnd }))

import { handOffOfHostDelivery } from '../../../src/core/org/thread-handoff-run.js'

const record = { fromSessionId: A, toSessionId: B, toTaskId: TARGET, requestId: 'rq-0c0c0c0c0c0c', handOff: { text: 'net the berries, then prune the pear trees before the frost', asks: true as const } }

describe('a quoted hand-off its host delivered, drained by the Mac', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    turnRunning.value = false
    handOffParties.mockResolvedValue({ from: { id: NODE, org_role: 'lead' }, target: { id: TARGET }, p: { byId: new Map() } })
  })
  afterEach(() => { delete process.env.WALNUT_HOST_SERVER })

  it('the mark keeps the time the host delivered it; the caller\'s turn already ended, so it is settled now, once', async () => {
    const sentAt = Date.now() - 120_000
    const r = await handOffOfHostDelivery(record, TARGET, Date.now() - sentAt, sentAt)
    expect(r?.linked).toEqual([{ id: THREAD.id, title: THREAD.title, quoted: true }])
    expect(store.noteHandQuoted).toHaveBeenCalledTimes(1)
    expect(store.noteHandQuoted.mock.calls[0]).toEqual([NODE, THREAD.id, { task: TARGET, at: new Date(sentAt).toISOString(), messages: ['m-1'], sid: A }])
    expect(settleQuotedAtTurnEnd).toHaveBeenCalledTimes(1)
    expect(settleQuotedAtTurnEnd).toHaveBeenCalledWith({ id: NODE }, A)
  })

  it('the caller is still in the turn that sent it: its own turn end settles the mark', async () => {
    turnRunning.value = true
    const sentAt = Date.now() - 2_000
    await handOffOfHostDelivery(record, TARGET, 2_000, sentAt)
    expect(store.noteHandQuoted.mock.calls[0]?.[2]).toMatchObject({ at: new Date(sentAt).toISOString() })
    expect(settleQuotedAtTurnEnd).not.toHaveBeenCalled()
  })

  it('a start\'s message (no sender on the record) hands on as the session named by `by`', async () => {
    await handOffOfHostDelivery({ fromSessionId: '', toSessionId: B, toTaskId: TARGET, handOff: { text: 'prune the pear trees before the frost', asks: true, by: A } }, TARGET, 1_000, Date.now() - 1_000)
    expect(handOffParties).toHaveBeenCalledWith(A, TARGET)
    expect(store.noteHandQuoted).toHaveBeenCalledTimes(1)
  })

  it('a replica runs none on its copy: only the leader keeps Threads', async () => {
    process.env.WALNUT_HOST_SERVER = '1'
    expect(await handOffOfHostDelivery({ ...record, handOff: { thread: THREAD.id } }, TARGET, 1_000, Date.now() - 1_000)).toBeNull()
    expect(handOffParties).not.toHaveBeenCalled()
    expect(store.readThreads).not.toHaveBeenCalled()
    expect(store.patchThread).not.toHaveBeenCalled()
  })
})
