/**
 * The Mac hands the caller's thread on from a send its host delivered by itself (2026-12-11: with
 * host_call_entry on, ten named hand-offs between two sessions of one host tagged no thread). The
 * host journals the send's hand-off on its `delivery` record (send-rules.ts handOffOf); the drain
 * runs it after the delivery's own effects (offline-handover.ts handOffOfDelivery), once: a record
 * drained again after an ack that did not arrive is a ledger hit, never a second hand-off. A reply,
 * or a delivery that carries none, hands nothing on. Drained late (the Mac was away), a named
 * thread still goes but nothing is guessed (thread-handoff-run.ts HOST_HANDOFF_GUESS_MS).
 *
 * What's real: the handover's rounds, takes and ledger against a fake v2 host journal, and
 * handOffOfHostDelivery. Stubbed: the task store, the phase writes, and the hand-off's parties.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-host-handoff'))
vi.mock('../../src/ops/index.js', () => ({ executeOp: vi.fn(), getOp: () => undefined }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask: async (id: string) => ({ id, phase: 'IN_PROGRESS', updated_at: '2026-01-01T00:00:00.000Z' }) }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => null }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession: vi.fn() }))
vi.mock('../../src/core/org/retired-lead.js', () => ({ retiredLead: async () => null }))
vi.mock('../../src/core/phase.js', () => ({ adoptOnInput: vi.fn(async () => {}), applySessionPhase: vi.fn(async () => {}), PROGRAM_RUN_SEND_SOURCE: 'program-run' }))
vi.mock('../../src/core/sessions/plugin-run.js', () => ({ programRunDelivery: async () => false }))
vi.mock('../../src/core/org/team-asks.js', () => ({ noteTeamAsk: vi.fn(async () => {}) }))
const handOffParties = vi.hoisted(() => vi.fn(async () => ({ refused: 'You keep no Threads.' })))
vi.mock('../../src/core/org/thread-handoff.js', async (orig) => ({ ...(await orig<object>()), handOffParties }))

import { runOfflineHandover, _resetOfflineHandoverForTesting } from '../../src/core/offline-handover.js'
import { HOST_HANDOFF_GUESS_MS, handOffOfHostDelivery } from '../../src/core/org/thread-handoff-run.js'
import { adoptOnInput } from '../../src/core/phase.js'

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
  beforeEach(() => { handOffParties.mockClear(); vi.mocked(adoptOnInput).mockClear(); _resetOfflineHandoverForTesting() })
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

describe('handOffOfHostDelivery: drained late, nothing is guessed', () => {
  beforeEach(() => handOffParties.mockClear())

  it('a reply asked with no thread named guesses only while fresh; a named thread goes either way', async () => {
    const asked = { fromSessionId: A, toSessionId: B, toTaskId: TASK_B, requestId: 'rq-0b0b0b0b0b0b', handOff: { text: 'net the berries' } }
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
