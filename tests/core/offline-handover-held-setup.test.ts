/**
 * Set-up calls a host held for the leader while it was away (offline-host-core.ts holdWrite,
 * MAC_DRAINS `held-setup`: a usage_watch write, a kept-local trigger_create) are replayed here once
 * through the op, as the session that made them, under the call's own id (offline-handover.ts
 * HELD_OPS). A replay the leader refuses tells that session and sends the user no letter, and is
 * never tried again; one the leader cannot take now (a 5xx, a timeout) is kept for a retry.
 * The op executor is stubbed; the host side is tests/providers/offline-host-held-setup.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-held-setup'))
const executeOp = vi.hoisted(() => vi.fn())
const getTask = vi.hoisted(() => vi.fn(async () => { throw new Error('a held set-up call never reads a task') }))
const deliverToSession = vi.hoisted(() => vi.fn(async () => undefined))
const sendLetter = vi.hoisted(() => vi.fn(async () => ({ id: 'letter-1' })))
vi.mock('../../src/ops/index.js', () => ({ executeOp }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => ({ claudeSessionId: sid, taskId: 'mtaskaaa-0001' }) }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession }))
vi.mock('../../src/core/human-inbox/store.js', () => ({ sendLetter }))

import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'

const SID = 'eeeeeeee-6666-4666-8666-666666666666'

async function replay(records: OfflineRecord[]) {
  let drained = false
  const acks: number[] = []
  const result = await runOfflineHandover({
    hostKey: 'devbox',
    send: async (cmd, params) => {
      if (cmd === 'offline.ack') { acks.push(Number(params?.upTo)); return { ok: true } }
      if (cmd !== 'offline.drain') return { ok: true }
      if (drained) return { ok: true, records: [] }
      drained = true
      return { ok: true, records }
    },
  })
  return { result, acks }
}

const held = (seq: number, op: string, args: Record<string, unknown>, callId: string): OfflineRecord => ({
  seq, at: Date.parse('2026-12-08T02:22:51.000Z'), kind: 'op', op, args, callerSid: SID, callId, opId: `held-${callId.slice(3).split('_').join('-')}`,
} as OfflineRecord)

const exempt = (seq: number, callId = 'oc-exempt12_0001') => held(seq, 'usage_watch', { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch', task: 'mtaskaaa-0001' }, callId)
const setWatch = (seq: number) => held(seq, 'usage_watch', { action: 'set', targets: ['op:task_send'], check_after: '24h', task: 'mtaskaaa-0001' }, 'oc-setwatch_0001')
const ownTrigger = (seq: number) => held(seq, 'trigger_create', { run: 'test -f /tmp/marina-ready', prompt: 'marina is ready', description: 'wait for marina', every: '5m' }, 'oc-trigger1_0001')

describe('offline handover: set-up calls a host held for the leader', () => {
  beforeEach(() => {
    executeOp.mockReset(); getTask.mockClear(); deliverToSession.mockClear(); sendLetter.mockClear()
    _setHandoverBackoffForTesting(null)
  })

  it('replays a held usage_watch set and a held trigger_create once, as their session, under the call\'s own id, and acks them', async () => {
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const { result, acks } = await replay([setWatch(1), ownTrigger(2)])
    expect(result).toMatchObject({ records: 2, replayed: 2, failed: 0 })
    expect(executeOp.mock.calls.map(([name, args, ctx]) => [name, (args as Record<string, unknown>).action ?? null, ctx.callerSid, ctx.callerHost, ctx.callId])).toEqual([
      ['usage_watch', 'set', SID, 'devbox', 'oc-setwatch_0001'],
      ['trigger_create', null, SID, 'devbox', 'oc-trigger1_0001'],
    ])
    // A held trigger_create carries no id: the leader names the trigger.
    expect((executeOp.mock.calls[1]![1] as Record<string, unknown>).id).toBeUndefined()
    expect(getTask).not.toHaveBeenCalled()
    expect(acks).toEqual([2])
    expect(deliverToSession).not.toHaveBeenCalled()
  })

  it('a replay the leader refuses tells the session that made it, sends no letter, and is not tried again', async () => {
    executeOp.mockResolvedValue({ ok: false, status: 403, message: 'Walnut API error (not_yours): Task mtaskbbb-0002 is not this task and not one it leads' })
    const first = await replay([exempt(5)])
    expect(first.result).toMatchObject({ failed: 1 })
    expect(first.acks).toEqual([5])
    expect(deliverToSession).toHaveBeenCalledOnce()
    const told = (deliverToSession.mock.calls[0] as unknown as [unknown, { enqueueText: string }])[1].enqueueText
    expect(told).toContain('usage_watch')
    expect(told).toContain('not this task')
    expect(sendLetter).not.toHaveBeenCalled()
    // Its retry (the host's ack lost, the record drained again) meets the ledger: no second run.
    executeOp.mockClear()
    await replay([exempt(5)])
    expect(executeOp).not.toHaveBeenCalled()
  })

  it('a held trigger_create whose arguments the real executor refuses is a refusal told to its session: acked, no letter, nothing waits behind it', async () => {
    // Round 1 review: the "tried again unless isRefusal" rule of a create the host armed took the
    // executor's "Invalid arguments for ..." for a passing failure: retried 5 s, 30 s, 2 min with
    // every later record of the host waiting, then given up into a letter to the user.
    const real = await vi.importActual<typeof import('../../src/ops/index.js')>('../../src/ops/index.js')
    executeOp.mockImplementation(real.executeOp)
    const bad = held(31, 'trigger_create', { run: 'test -f /tmp/marina-ready', prompt: 'marina is ready', description: 'wait for marina', every: '5m', timeoutSeconds: 0 }, 'oc-badtrig1_0001')
    const direct = await real.executeOp('trigger_create', { ...(bad as { args: Record<string, unknown> }).args }, { callerSid: SID, callerHost: 'devbox' })
    expect(direct).toMatchObject({ ok: false, invalidArgs: true })
    expect(String((direct as { message?: string }).message)).toMatch(/^Invalid arguments for trigger_create/)
    const { result, acks } = await replay([bad])
    expect(result).toMatchObject({ failed: 1 })
    expect((result as { pending?: boolean }).pending).toBeFalsy()
    expect(acks).toEqual([31])
    expect(deliverToSession).toHaveBeenCalledOnce()
    expect((deliverToSession.mock.calls[0] as unknown as [unknown, { enqueueText: string }])[1].enqueueText).toContain('Invalid arguments for trigger_create')
    expect(sendLetter).not.toHaveBeenCalled()
  })

  it('a create the host armed (its record carries the trigger it runs) keeps its rule: an answer that is no API refusal is tried again', async () => {
    const real = await vi.importActual<typeof import('../../src/ops/index.js')>('../../src/ops/index.js')
    executeOp.mockImplementation(real.executeOp)
    _setHandoverBackoffForTesting([60_000])
    const armed = { ...held(32, 'trigger_create', { id: 'mxe9armd-ab12', run: 'true', prompt: 'p', description: 'd', every: '5m', timeoutSeconds: 0 }, 'oc-armedtr_0001'), callId: undefined, opId: 'op-armed-1', trigger: { id: 'mxe9armd-ab12' } } as unknown as OfflineRecord
    const { acks } = await replay([armed])
    expect(acks).toEqual([])
    expect(deliverToSession).not.toHaveBeenCalled()
    _setHandoverBackoffForTesting(null)
  })

  it('a held own-task write names a task only by an explicit task: a thread\'s or a watched task\'s id is none', async () => {
    // 2026-12-08 (held-own-task): `id` of thread_update is a thread, `id` of task_watch the task it watches.
    executeOp.mockResolvedValue({ ok: false, status: 409, message: 'Walnut API error (not_org_node): Only Main, the leads and a task the user turned Threads on for keep Threads.' })
    const records = [
      held(41, 'thread_update', { id: 'th-abc123', state: 'working' }, 'oc-thrupd1_0001'),
      held(42, 'task_watch', { id: 'mtaskbbb-0002', every: '1h' }, 'oc-twatch1_0001'),
    ]
    const { result, acks } = await replay(records)
    expect(result).toMatchObject({ failed: 2 })
    expect(acks).toEqual([42])
    // Each refusal is told to its session, naming the op; neither id is read as the task written.
    expect(deliverToSession).toHaveBeenCalled()
    const told = deliverToSession.mock.calls.map((c) => (c as unknown as [unknown, { enqueueText: string }])[1].enqueueText).join('\n')
    expect(told).toContain('thread_update')
    expect(told).toContain('task_watch')
    expect(told).not.toContain('th-abc123')
    expect(told).not.toContain('mtaskbbb-0002')
    expect(sendLetter).not.toHaveBeenCalled()
  })

  it('a replay the leader cannot take now (a 5xx, a timeout) is kept for a retry, never taken as a refusal', async () => {
    for (const answer of [
      { ok: false, status: 503, retry: true, message: 'Walnut API error (503): busy' },
      { ok: false, lost: true, message: 'timed out' },
    ]) {
      _setHandoverBackoffForTesting([60_000])
      executeOp.mockReset()
      executeOp.mockResolvedValue(answer)
      const { acks } = await replay([exempt(7, `oc-retry${answer.lost ? 'lost' : '5xx'}_0001`)])
      expect(acks).toEqual([])
      expect(deliverToSession).not.toHaveBeenCalled()
    }
    _setHandoverBackoffForTesting(null)
  })
})
