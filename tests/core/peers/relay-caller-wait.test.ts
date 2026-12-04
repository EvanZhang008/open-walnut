/**
 * A relayed call carries its caller's wait into the op it runs (gateway-answer.ts callerWaitsMs to
 * capability-router.ts, to executeOp's callerWaitsUntil), so a hold is cut to it (ops/hold-clamp.ts).
 */
import { describe, expect, it, vi } from 'vitest'

const seen: Array<Record<string, unknown>> = []
vi.mock('../../../src/ops/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/ops/index.js')>()
  return {
    ...real,
    executeOp: async (_name: string, _args: Record<string, unknown>, options: Record<string, unknown>) => {
      seen.push(options)
      return { ok: true, result: {} }
    },
  }
})

describe('a relayed call', () => {
  it('runs its op with when its caller stops waiting', async () => {
    const { answerRelayedCall } = await import('../../../src/core/peers/gateway-answer.js')
    const receivedAt = Date.now()
    const reply = await answerRelayedCall(
      { relayId: 1, capability: 'tools.call', callerSid: 'external', payload: { name: 'task_sessions', args: { id: 't1' } }, callerWaitsMs: 60_000 },
      { hostKey: 'devbox', hasCapability: () => false, label: 'test', receivedAt, deadlineMs: 20_000, send: async () => true },
    )
    expect(reply).toMatchObject({ relayId: 1, result: {} })
    expect(seen.at(-1)?.callerWaitsUntil).toBe(receivedAt + 60_000)
  })
})
