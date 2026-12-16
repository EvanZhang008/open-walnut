/**
 * The extension's poll loop never stays stuck (packages/browser-extension/src/agent.ts agentLoop).
 * 2026-12-15, the user's Chrome: its extension stopped calling Walnut for 14 hours while its
 * background ran on, so agents could not reach the browser. A loop that began no poll for
 * LOOP_STUCK_MS is replaced by the next agent alarm; a loop that is fine is never doubled.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const ev = () => ({ addListener() {}, removeListener() {} })
const fake = { reads: 0, hang: true }
;(globalThis as any).chrome = {
  runtime: { id: 'test', getURL: (p: string) => `chrome-extension://test/${p}`, getManifest: () => ({ version: '0' }), onMessage: ev(), getPlatformInfo: async () => ({}) },
  storage: {
    session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    // agentOn reads the switch here first: a read that never answers is the stuck await.
    local: { get: async () => { fake.reads++; return fake.hang ? new Promise(() => {}) : { agentControl: false } }, set: async () => {}, remove: async () => {} },
    onChanged: ev(),
  },
  tabs: { onCreated: ev(), onRemoved: ev(), onUpdated: ev(), get: async () => { throw new Error('No tab') }, query: async () => [], sendMessage: async () => null },
  windows: { get: async () => ({}), onRemoved: ev() },
  permissions: { contains: async () => true, onRemoved: ev() },
}
;(globalThis as any).fetch = async () => { throw new Error('no network in this test') }

const agent = await import('../../../packages/browser-extension/src/agent')

afterEach(() => { vi.useRealTimers() })

describe('a stuck poll loop is replaced; a live one is not doubled', () => {
  it('within LOOP_STUCK_MS the alarm leaves the running loop alone; after it, a new loop starts', async () => {
    const start = fake.reads
    void agent.agentLoop()
    await vi.waitFor(() => expect(fake.reads).toBeGreaterThan(start))
    const first = fake.reads
    // The alarm a minute later: the loop is not yet stuck by the clock, so this call returns at once and starts nothing.
    await agent.agentLoop()
    expect(fake.reads).toBe(first)
    // Past the limit: the next alarm starts a new loop, which asks again.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + agent.LOOP_STUCK_MS + 1000)
    void agent.agentLoop()
    await vi.waitFor(() => expect(fake.reads).toBeGreaterThan(first))
  })
})
