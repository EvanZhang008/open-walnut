/**
 * The session cache's background read of a session at a batch's end is left to an open chat that
 * reads the session itself at that moment (web/src/cache/session-cache.ts readsTurnEnds).
 *
 * 2026-12-12 (task 9bceb9f2), tests/e2e/browser/app-responsiveness-budget.spec.ts red in main's
 * full runs: on a runner with four workers a send read its open chat's history three times. One
 * read was this cache's delta, 3 ms after `session:batch-completed`, beside the chat's own reads
 * for the same turn end (its coalesced bump of the batch's end and the stream's end).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ws = vi.hoisted(() => ({ handlers: new Map<string, Array<(data: unknown) => void>>() }))
const api = vi.hoisted(() => ({ fetchSessionHistory: vi.fn(async () => ({ messages: [], total: 0, delta: true })) }))

vi.mock('@/api/ws', () => ({
  wsClient: {
    onEvent: (name: string, cb: (data: unknown) => void) => { ws.handlers.set(name, [...(ws.handlers.get(name) ?? []), cb]) },
    offEvent: () => {},
    subscribeAll: () => () => {},
    onConnectionChange: () => () => {},
    sendRpc: async () => null,
  },
}))
vi.mock('@/api/sessions', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchSessionHistory: api.fetchSessionHistory }))

const { __resetForTesting, readsTurnEnds, trackSession } = await import('@/cache/session-cache')

const SID = 'session-turn-end-readers'
const batchCompleted = () => { for (const cb of ws.handlers.get('session:batch-completed') ?? []) cb({ sessionId: SID, count: 1, messageIds: ['q-1'] }) }
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

beforeEach(() => {
  __resetForTesting()
  api.fetchSessionHistory.mockClear()
  trackSession(SID)
})

describe('a batch\'s end of a tracked session', () => {
  it('is read by the cache when no open chat reads the session (a background session)', async () => {
    batchCompleted()
    await settle()
    expect(api.fetchSessionHistory).toHaveBeenCalledTimes(1)
  })

  it('is left to the open chat that reads it, and read by the cache again once the chat lets go', async () => {
    const first = readsTurnEnds(SID)
    const second = readsTurnEnds(SID) // a second shown chat of the same session (a split, a popout)
    batchCompleted()
    await settle()
    expect(api.fetchSessionHistory).not.toHaveBeenCalled()
    first()
    first() // a release called twice counts once
    batchCompleted()
    await settle()
    expect(api.fetchSessionHistory).not.toHaveBeenCalled()
    second()
    batchCompleted()
    await settle()
    expect(api.fetchSessionHistory).toHaveBeenCalledTimes(1)
  })
})
