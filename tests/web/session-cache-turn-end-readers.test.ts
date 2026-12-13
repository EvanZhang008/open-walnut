/**
 * The session cache's background read of a session at a batch's end is left to an open chat that
 * reads the session itself at that moment (web/src/cache/session-cache.ts readsTurnEnds).
 *
 * 2026-12-12 (task 9bceb9f2), tests/e2e/browser/app-responsiveness-budget.spec.ts red in main's
 * full runs: on a runner with four workers a send read its open chat's history three times. One
 * read was this cache's delta, 3 ms after `session:batch-completed`, beside the chat's own reads
 * for the same turn end (its coalesced bump of the batch's end and the stream's end).
 */
import fs from 'node:fs'
import path from 'node:path'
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
// Counts the walks over a history for id evidence (the cost of a write that collects nothing).
const evidence = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@/cache/promote-blocks', async (orig) => {
  const m = await orig<typeof import('@/cache/promote-blocks')>()
  return { ...m, buildIdOnlyEvidence: (rows: Parameters<typeof m.buildIdOnlyEvidence>[0]) => { evidence.calls++; return m.buildIdOnlyEvidence(rows) } }
})

const { __resetForTesting, getStreamState, initStreamState, readsTurnEnds, setHistoryCache, trackSession } = await import('@/cache/session-cache')

const SID = 'session-turn-end-readers'
const batchCompleted = () => { for (const cb of ws.handlers.get('session:batch-completed') ?? []) cb({ sessionId: SID, count: 1, messageIds: ['q-1'] }) }
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

beforeEach(() => {
  __resetForTesting()
  api.fetchSessionHistory.mockClear()
  evidence.calls = 0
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

  // 2026-12-13 (review of d7ddd88323): the cache's delta was also where it reclaimed the stream
  // blocks history absorbed, so with a chat kept open (for days) its stream state only grew.
  it('a chat that reads each turn\'s end itself leaves no absorbed stream blocks behind', async () => {
    const release = readsTurnEnds(SID)
    const rows: Array<{ role: 'assistant'; text: string; msgId: string }> = []
    for (let turn = 1; turn <= 5; turn++) {
      const held = getStreamState(SID)?.blocks ?? []
      initStreamState(SID, [...held, { type: 'text', content: `answer ${turn}`, msgId: `m-${turn}` }], false)
      batchCompleted()
      await settle()
      // The chat's own read of the turn's end, written to the cache as useSessionHistory does.
      rows.push({ role: 'assistant', text: `answer ${turn}`, msgId: `m-${turn}` })
      setHistoryCache(SID, { messages: [...rows] as never, msgCount: rows.length })
    }
    expect(api.fetchSessionHistory).not.toHaveBeenCalled()
    expect(getStreamState(SID)?.blocks ?? []).toEqual([])
    release()
  })

  it('an earlier page loaded in front brings no new rows: a block only its text matches stays', () => {
    const release = readsTurnEnds(SID)
    const row = (n: number) => ({ role: 'assistant' as const, text: `answer ${n}`, msgId: `m-${n}` })
    setHistoryCache(SID, { messages: [row(3)] as never, msgCount: 3, baseOffset: 2 })
    // A live block of the next turn whose words are, by chance, an earlier row's.
    initStreamState(SID, [{ type: 'text', content: 'answer 2' }], false)
    setHistoryCache(SID, { messages: [row(1), row(2), row(3)] as never, msgCount: 3, baseOffset: 0 })
    expect(getStreamState(SID)?.blocks).toEqual([{ type: 'text', content: 'answer 2' }])
    release()
  })

  it('a write with no stream block to collect walks no history', () => {
    const release = readsTurnEnds(SID)
    const rows = Array.from({ length: 50 }, (_, i) => ({ role: 'assistant' as const, text: `row ${i}`, msgId: `m-${i}` }))
    setHistoryCache(SID, { messages: rows as never, msgCount: rows.length })
    initStreamState(SID, [], false) // a stream state with nothing left in it
    setHistoryCache(SID, { messages: rows as never, msgCount: rows.length })
    expect(evidence.calls).toBe(0)
    release()
  })

  // The reader the e2e send guard relies on: the chat holds it while it is shown, and only when it
  // reads its own history at a turn's end (not in its timeline mode, which reads none).
  it('SessionChatHistory holds a turn-end reader while it is shown', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(src).toMatch(/readTimeline \|\| !sessionId \? undefined : whileShown\(shownSignal, \(\) => readsTurnEnds\(sessionId\)\)/)
  })
})
