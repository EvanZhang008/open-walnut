/**
 * A message or a memory write a host held while the Walnut server was away
 * (offline-host-core.ts holdWrite, MAC_DRAINS `held-op`) is replayed on the server through
 * the same op, once, as the session that made it, under the record's own call id
 * (src/core/offline-handover.ts). The op executor is stubbed; the host side is
 * tests/providers/offline-host-held-writes.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-held'))
const executeOp = vi.hoisted(() => vi.fn())
const getTask = vi.hoisted(() => vi.fn(async () => { throw new Error('a held write never reads a task') }))
// The executor is stubbed; with no op registry a held write's arguments are judged as given (offline-merge/held-replace.ts).
vi.mock('../../src/ops/index.js', () => ({ executeOp, getOp: () => undefined }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => null }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession: vi.fn() }))

import { log } from '../../src/logging/index.js'
import { runOfflineHandover } from '../../src/core/offline-handover.js'
import { PEER_REPEAT_REFUSAL, PEER_SAME_MESSAGE_REFUSAL } from '../../src/core/peers/peer-throttle.js'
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

const held = (seq: number, op: string, args: Record<string, unknown>): OfflineRecord => ({
  seq, at: Date.parse('2026-11-13T04:01:00.000Z'), kind: 'op', op, args, callerSid: SID, opId: `held-call-${seq}`,
} as OfflineRecord)

describe('offline handover: writes a host held for the server', () => {
  beforeEach(() => { executeOp.mockReset(); getTask.mockClear() })

  it('replays each once through its op, as the caller, under its own call id, and acks them', async () => {
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const { result, acks } = await replay([
      held(1, 'task_send', { task: 'msjfj3no', message: 'The CR is out', messageId: 'qm-host-call-1' }),
      held(2, 'task_send', { in_reply_to: ['rq-111111', 'rq-222222'], title: 'Done', text: 'Landed', messageId: 'qm-host-call-2' }),
      held(3, 'agent_memory_write', { content: 'land tonight', task: 'mtaskaaa-0001' }),
    ])
    expect(result).toMatchObject({ records: 3, replayed: 3, failed: 0 })
    expect(executeOp.mock.calls.map(([name, args, ctx]) => [name, (args as Record<string, unknown>).messageId ?? null, ctx.callerSid, ctx.callerHost])).toEqual([
      ['task_send', 'qm-host-call-1', SID, 'devbox'],
      ['task_send', 'qm-host-call-2', SID, 'devbox'],
      ['agent_memory_write', null, SID, 'devbox'],
    ])
    // Each under its own call id: a replay after a lost answer meets the first one's writes.
    const ids = executeOp.mock.calls.map(([, , ctx]) => ctx.callId)
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
    expect(new Set(ids).size).toBe(3)
    expect(getTask).not.toHaveBeenCalled()
    expect(acks).toEqual([3])
  })

  it('a write held under its caller\'s call id replays under that id, so the caller\'s own retry meets it', async () => {
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const rec = { ...held(6, 'agent_memory_write', { content: 'land tonight', task: 'mtaskaaa-0001' }), callId: 'oc-abcdef12_3456' } as OfflineRecord
    await replay([rec])
    expect(executeOp.mock.calls[0][2].callId).toBe('oc-abcdef12_3456')
    // A board write with a call id on it still goes under the journal's own (only held writes carry one).
    executeOp.mockClear()
    await replay([{ ...held(7, 'board_edit', { task: 'mtaskaaa-0001' }), callId: 'oc-abcdef12_3456' } as OfflineRecord])
    expect(executeOp.mock.calls[0][2].callId).not.toBe('oc-abcdef12_3456')
    // A Board write the host held (kept local: marked `held`) is the caller's call: under its id.
    executeOp.mockClear()
    await replay([{ ...held(8, 'board_edit', { edits: [{ old: 'a', new: 'b' }] }), callId: 'oc-bedit123_3456', held: true } as OfflineRecord])
    expect(executeOp.mock.calls[0][2].callId).toBe('oc-bedit123_3456')
  })

  const throttled = (words: string) => ({ ok: false as const, retry: true as const, status: 429, code: 'throttled', retryAfterMs: 299_000,
    message: `Walnut API error (throttled): peer send throttled${words} — do not retry in a loop` })

  it('a held send the server refuses as the very message it already took (same id) is taken as done: no retry, no letter, and what follows it goes on', async () => {
    // 2026-12-07: a session's same message was held twice while the leader slept. The first copy was
    // delivered; the second was refused "throttled" (a repeat), retried inside the repeat window until
    // given up, lettered to the user, and nine later records waited three minutes behind it.
    // The first copy is taken; the second, the same id again, gets the server's "this very message" refusal.
    let copies = 0
    executeOp.mockImplementation(async (_op: string, args: Record<string, unknown>) =>
      (args.messageId === 'qm-numbers' && ++copies > 1 ? throttled(`: ${PEER_SAME_MESSAGE_REFUSAL}`) : { ok: true, result: {} }))
    const errors = vi.spyOn(log.session, 'error')
    const warns = vi.spyOn(log.session, 'warn')
    const infos = vi.spyOn(log.session, 'info')
    try {
      const { result, acks } = await replay([
        held(11, 'task_send', { to: 'mleadaaa-0001', text: 'the numbers are in', messageId: 'qm-numbers' }),
        held(12, 'task_send', { to: 'mleadaaa-0001', text: 'the numbers are in', messageId: 'qm-numbers' }),
        held(13, 'agent_memory_write', { content: 'told the lead', task: 'mtaskaaa-0001' }),
      ])
      expect(result).toMatchObject({ records: 3, replayed: 2, failed: 0 })
      // Each tried once, the one after the copy in the same round; all three acked.
      expect(executeOp.mock.calls.map(([name, args]) => [name, (args as Record<string, unknown>).messageId ?? null])).toEqual([
        ['task_send', 'qm-numbers'], ['task_send', 'qm-numbers'], ['agent_memory_write', null],
      ])
      expect(acks).toEqual([13])
      expect(errors.mock.calls.filter(([m]) => String(m) === 'offline handover: record failed')).toEqual([])
      expect(warns.mock.calls.filter(([m]) => String(m) === 'offline handover: queued write refused')).toEqual([])
      expect(infos.mock.calls.find(([m]) => String(m) === 'offline handover: a held send is a second copy of one already sent; dropped')?.[1])
        .toMatchObject({ op: 'task_send', seq: 12, callerSid: SID })
    } finally { errors.mockRestore(); warns.mockRestore(); infos.mockRestore() }
  })

  it('the same words under another id are another message: refused at once as online (the sender told), never retried, and what follows goes on', async () => {
    executeOp.mockImplementation(async (_op: string, args: Record<string, unknown>) => (args.messageId === 'qm-nudge-2' ? throttled(`: ${PEER_REPEAT_REFUSAL}`) : { ok: true, result: {} }))
    const warns = vi.spyOn(log.session, 'warn')
    try {
      const { result, acks } = await replay([
        held(21, 'session_send', { to: 'mleadaaa-0001', text: 'continue', messageId: 'qm-nudge-1' }),
        held(22, 'session_send', { to: 'mleadaaa-0001', text: 'continue', messageId: 'qm-nudge-2' }),
        held(23, 'agent_memory_write', { content: 'nudged twice', task: 'mtaskaaa-0001' }),
      ])
      expect(result).toMatchObject({ records: 3, replayed: 2, failed: 1 })
      expect(executeOp).toHaveBeenCalledTimes(3)
      expect(acks).toEqual([23])
      expect(warns.mock.calls.find(([m]) => String(m) === 'offline handover: queued write refused')?.[1]).toMatchObject({ op: 'session_send', seq: 22, callerSid: SID })
      expect(warns.mock.calls.filter(([m]) => String(m) === 'drain record failed')).toEqual([])
    } finally { warns.mockRestore() }
  })

  it('a send refused for the sender\'s rate, or another op answered with a repeat\'s words, is still tried again', async () => {
    executeOp.mockResolvedValue(throttled(''))
    expect((await replay([held(14, 'task_send', { to: 'mleadaaa-0001', text: 'one of many' })])).acks).toEqual([])
    // The same words on an op that is no send say nothing was sent.
    executeOp.mockResolvedValue(throttled(`: ${PEER_SAME_MESSAGE_REFUSAL}`))
    expect((await replay([held(15, 'agent_memory_write', { content: 'x', task: 'mtaskaaa-0001' })])).acks).toEqual([])
  })

  it('a server that cannot take it now keeps it for a retry; a refusal is told to the caller and names no target task', async () => {
    executeOp.mockResolvedValue({ ok: false, unreachable: true, message: 'fetch failed' })
    expect((await replay([held(4, 'task_send', { task: 'msjfj3no', message: 'hi' })])).acks).toEqual([])
    executeOp.mockResolvedValue({ ok: false, message: 'Walnut API error (not_found): no task msjfj3no' })
    const warns = vi.spyOn(log.session, 'warn')
    try {
      const refused = await replay([held(5, 'task_send', { task: 'msjfj3no', message: 'hi' })])
      expect(refused.result).toMatchObject({ failed: 1 })
      expect(refused.acks).toEqual([5])
      const line = warns.mock.calls.find(([m]) => String(m) === 'offline handover: queued write refused')
      expect(line?.[1]).toMatchObject({ op: 'task_send', callerSid: SID })
      expect((line?.[1] as Record<string, unknown>).taskId).toBeUndefined()
    } finally { warns.mockRestore() }
  })
})
