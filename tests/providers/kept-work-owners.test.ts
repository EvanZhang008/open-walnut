/**
 * The owners of kept work (src/lib/kept-work.ts) keep working after a test's end cancelled theirs,
 * a destroyed runner starts no drain, and a test's end that gives up on work forgets it.
 *
 * 2026-12-15, review of the kept-work commits: a test's end cancelled the stale-build sweep's timer
 * through the table, but the sweep still held it (soonTimer), so a sweep made once for a file never
 * swept again in its later tests; the runner's armedDrains and thread-answers' armed set kept the
 * cancelled entries. A drain after a first line stored late (claude-code-session.ts, after
 * enqueueUntilStored) ran on a destroyed runner and nobody waited for it. One test's end that timed
 * out kept the work it reported, and every later test's end timed out on it again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-kept-work-owners'))

import { SessionRunner } from '../../src/providers/claude-code-session.js'
import { createStaleBuildSweep } from '../../src/core/sessions/stale-build-sweep.js'
import { keepRunning, keptWork } from '../../src/lib/kept-work.js'
import { endKeptWork, RUNNING_MAX_MS } from '../helpers/end-kept-work.js'
import { SETTLE_MAX_MS } from '../helpers/background-work.js'

interface RunnerInside {
  armedDrains: Set<() => void>
  scheduleAcpDrainAfterDeath(session: unknown): void
  drainOnceStored(session: unknown, sid: string, stored: Promise<unknown>): void
}
const inside = (r: SessionRunner) => r as unknown as RunnerInside
const acp = (n: number) => ({ sessionId: `acp-kept-${n}`, runtimeId: `rt-kept-${n}` })
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A runner whose drains are counted, never run. */
function countingRunner(): { runner: SessionRunner; drains: () => number } {
  const runner = new SessionRunner('/bin/true')
  let n = 0
  vi.spyOn(runner as unknown as { drainAcpQueue: () => Promise<void> }, 'drainAcpQueue').mockImplementation(async () => { n++ })
  return { runner, drains: () => n }
}

describe('a runner and a sweep made once for the file', () => {
  let shared: ReturnType<typeof countingRunner>
  let swept = 0
  let sweep: ReturnType<typeof createStaleBuildSweep>
  beforeAll(() => {
    shared = countingRunner()
    sweep = createStaleBuildSweep({ targets: () => { swept++; return [] }, log: () => {} })
    sweep.start()
  })
  afterAll(() => { sweep.stop(); shared.runner.destroy() })

  it('arms a drain and a sweep, and ends while both are still to come', () => {
    inside(shared.runner).scheduleAcpDrainAfterDeath(acp(1))
    sweep.soon(60_000, 'host devbox connected')
    expect(inside(shared.runner).armedDrains.size).toBe(1)
    // The backstop and the sweep after the connect.
    expect(keptWork('staleBuildSweep').armed.size).toBe(2)
  })

  it('in the next test, still sweeps and drains, its backstop armed again', async () => {
    // The end of the test before cancelled both: their owners forgot them.
    expect(inside(shared.runner).armedDrains.size).toBe(0)
    expect(keptWork('staleBuildSweep').armed.size).toBe(0)
    // A sweep later than the one cancelled: refused while the sweep still held the cancelled timer.
    sweep.soon(120_000, 'host devbox connected')
    expect(keptWork('staleBuildSweep').armed.size).toBe(2)
    sweep.soon(50, 'host devbox connected')
    expect(keptWork('staleBuildSweep').armed.size).toBe(2)
    await vi.waitFor(() => expect(swept).toBe(1), { timeout: 3_000 })
    inside(shared.runner).scheduleAcpDrainAfterDeath(acp(2))
    await vi.waitFor(() => expect(shared.drains()).toBe(1), { timeout: 4_000 })
    expect(inside(shared.runner).armedDrains.size).toBe(0)
  })
})

describe('a destroyed runner starts no drain', () => {
  it('a drain after a death, or after a first line stored late, does not run once its runner is destroyed', async () => {
    const gone = countingRunner()
    let storedGone!: () => void
    inside(gone.runner).scheduleAcpDrainAfterDeath(acp(3))
    inside(gone.runner).drainOnceStored(acp(4), 'acp-kept-4', new Promise<void>((r) => { storedGone = r }))
    gone.runner.destroy()
    storedGone()

    // The same, on a runner that lives: both drain (the test can see a drain).
    const live = countingRunner()
    let storedLive!: () => void
    inside(live.runner).scheduleAcpDrainAfterDeath(acp(5))
    inside(live.runner).drainOnceStored(acp(6), 'acp-kept-6', new Promise<void>((r) => { storedLive = r }))
    storedLive()
    await vi.waitFor(() => expect(live.drains()).toBe(2), { timeout: 4_000 })
    expect(gone.drains()).toBe(0)
    live.runner.destroy()
  })
})

describe('a test\'s end that gives up on work', () => {
  it('names the test that set it off, and forgets it, so the next end does not fail on it', async () => {
    const w = keptWork('ownersProbe')
    void keepRunning(w, new Promise(() => {}))
    await expect(endKeptWork(100)).rejects.toThrow(
      /kept work still ran 100 ms after this test ended: ownersProbe x1 \(set off by tests\/providers\/kept-work-owners\.test\.ts > .*names the test that set it off/,
    )
    expect(w.running.size).toBe(0)
    await expect(endKeptWork(100)).resolves.toBeTypeOf('number')
  })

  it('gives up before any config\'s hook timeout would', () => {
    const repo = process.cwd()
    const read = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8')
    const own = (text: string) => { const m = /hookTimeout: ([\d_]+)/.exec(text); return m ? Number(m[1].replace(/_/g, '')) : undefined }
    const base = own(read('vitest.config.ts'))!
    const effective: Array<[string, number]> = []
    for (const f of fs.readdirSync(repo).filter((n) => /^vitest(\.[\w-]+)?\.config\.ts$/.test(n))) {
      const text = read(f)
      // The configs whose tests run the end hook: the base, every config built on it, any that lists it.
      const runsHook = f === 'vitest.config.ts' || /from '\.\/vitest\.config(\.js)?'/.test(text) || text.includes('kept-work-end')
      if (runsHook) effective.push([f, own(text) ?? base])
    }
    expect(effective.length).toBeGreaterThanOrEqual(5)
    for (const [f, ms] of effective) {
      expect(RUNNING_MAX_MS, f).toBeLessThan(ms)
      expect(SETTLE_MAX_MS, f).toBeLessThan(ms)
    }
  })
})
