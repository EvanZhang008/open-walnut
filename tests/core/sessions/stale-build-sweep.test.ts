/**
 * The stale-build sweep (src/core/sessions/stale-build-sweep.ts): one process after another, one sweep at a
 * time, soon after a host connects and on its own period. The per-process judgement is
 * ClaudeCodeSession.restartStaleWalnutServer (tests/providers/walnut-mcp-turn-tools.test.ts).
 */
import { describe, it, expect } from 'vitest'
import { createStaleBuildSweep, STALE_BUILD_SWEEP_EVERY_MS, type StaleBuildTarget } from '../../../src/core/sessions/stale-build-sweep.js'

function clock() {
  let now = 0
  let id = 0
  let timers: Array<{ at: number; fn: () => void; id: number }> = []
  return {
    setTimer: (fn: () => void, ms: number) => { const t = { at: now + ms, fn, id: ++id }; timers.push(t); return t.id },
    clearTimer: (t: unknown) => { timers = timers.filter((x) => x.id !== t) },
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (!next || next.at > end) break
        timers.shift()
        now = next.at
        next.fn()
        await new Promise((r) => setImmediate(r))
      }
      now = end
    },
    pending: () => timers.length,
  }
}

const target = (calls: string[], name: string, restarts: boolean, gate?: Promise<void>): StaleBuildTarget => ({
  async restartStaleWalnutServer() { calls.push(name); await gate; return restarts },
})

describe('the stale-build sweep', () => {
  it('asks every process in turn and counts the restarts', async () => {
    const calls: string[] = []
    const logs: Array<Record<string, unknown>> = []
    const sweep = createStaleBuildSweep({ targets: () => [target(calls, 'a', true), target(calls, 'b', false), target(calls, 'c', true)], log: (_m, d) => logs.push(d) })
    expect(await sweep.sweep('test')).toBe(2)
    expect(calls).toEqual(['a', 'b', 'c'])
    expect(logs).toEqual([{ why: 'test', restarted: 2 }])
  })

  it('takes the processes from an async list (the runner reads its live records), and a list that fails is none', async () => {
    const calls: string[] = []
    const sweep = createStaleBuildSweep({ targets: async () => [target(calls, 'held', true), target(calls, 'attached', true)], log: () => {} })
    expect(await sweep.sweep('test')).toBe(2)
    expect(calls).toEqual(['held', 'attached'])
    const broken = createStaleBuildSweep({ targets: () => Promise.reject(new Error('store unreadable')), log: () => {} })
    expect(await broken.sweep('test')).toBe(0)
  })

  it('a process that throws is passed over', async () => {
    const calls: string[] = []
    const bad: StaleBuildTarget = { restartStaleWalnutServer: () => Promise.reject(new Error('gone')) }
    const sweep = createStaleBuildSweep({ targets: () => [bad, target(calls, 'b', true)], log: () => {} })
    expect(await sweep.sweep('test')).toBe(1)
    expect(calls).toEqual(['b'])
  })

  it('runs one at a time; one asked meanwhile runs once after it', async () => {
    const calls: string[] = []
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const sweep = createStaleBuildSweep({ targets: () => [target(calls, 'a', false, gate)], log: () => {} })
    const first = sweep.sweep('one')
    void sweep.sweep('two')
    void sweep.sweep('three')
    await new Promise((r) => setImmediate(r))
    expect(calls).toEqual(['a'])
    open()
    await first
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))
    expect(calls).toEqual(['a', 'a'])
  })

  it('soon() runs once at the earliest time asked, and the period keeps sweeping until stop()', async () => {
    const calls: string[] = []
    const c = clock()
    const sweep = createStaleBuildSweep({ targets: () => [target(calls, 'a', false)], log: () => {}, setTimer: c.setTimer, clearTimer: c.clearTimer })
    sweep.soon(60_000, 'host connected')
    sweep.soon(90_000, 'later ask')
    sweep.soon(30_000, 'sooner ask')
    await c.advance(30_000)
    expect(calls).toHaveLength(1)
    await c.advance(60_000)
    expect(calls).toHaveLength(1)
    sweep.start()
    await c.advance(STALE_BUILD_SWEEP_EVERY_MS)
    expect(calls).toHaveLength(2)
    await c.advance(STALE_BUILD_SWEEP_EVERY_MS)
    expect(calls).toHaveLength(3)
    sweep.stop()
    expect(c.pending()).toBe(0)
    sweep.soon(1, 'after stop')
    await c.advance(STALE_BUILD_SWEEP_EVERY_MS)
    expect(calls).toHaveLength(3)
  })
})
