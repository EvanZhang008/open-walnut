/**
 * After a wake, a real server's background jobs take turns behind the app (src/core/background-turns.ts), wired as
 * production wires them: startServer turns the windows on (ServerOptions.wakeTurns, since a vitest server keeps them
 * off), the request logger counts the app's requests, and the git tick and a runPeriodic clock each ask for a turn.
 *
 * The wake is the Mac's: the wall clock jumps two hours while the monotonic clock runs on, the due timers fire first
 * (the git tick, a periodic clock), and the sleep probe looks only after them. The window runs on a shorter clock, the
 * same rules; the app asks every 50 ms for its first second awake.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer, tickGitForTest } from '../../src/web/server.js'
import { __setWakeTimingForTest, wakeWindowOpen } from '../../src/core/background-turns.js'
import { runPeriodic, type PeriodicHandle } from '../../src/core/periodic-task.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../src/lib/sleep-ledger.js'
import { log } from '../../src/logging/index.js'

const TWO_HOURS = 2 * 60 * 60_000
const LINE = 'after a wake: background jobs took their turns'
let server: HttpServer
let port = 0
let jump = 0
const previousDisableSearch = process.env.WALNUT_DISABLE_SEARCH

beforeAll(async () => {
  process.env.WALNUT_DISABLE_SEARCH = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  // A wall clock the test can jump while the monotonic one runs on (installed before the server looks at it).
  __resetSleepLedgerForTest({ now: () => Date.now() + jump, monoNow: () => performance.now() })
  server = await startServer({ port: 0, dev: true, wakeTurns: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
})

afterAll(async () => {
  await stopServer()
  __resetSleepLedgerForTest(null)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  if (previousDisableSearch === undefined) delete process.env.WALNUT_DISABLE_SEARCH
  else process.env.WALNUT_DISABLE_SEARCH = previousDisableSearch
})

describe('a server after a wake', () => {
  it('holds the git tick and a periodic clock while the app asks, then runs them one at a time, with one line', async () => {
    const info = vi.spyOn(log.web, 'info')
    __setWakeTimingForTest({ quietMs: 300, gapMs: 50, capMs: 3_000, windowMaxMs: 15_000, appIdleMs: 250, appWaitMaxMs: 5_000, logWaitMaxMs: 5_000 })
    const runs: Array<{ start: number; end: number }> = []
    let handle: PeriodicHandle | null = null
    try {
      handle = runPeriodic('wake-e2e-clock', 60 * 60_000, 60_000, async () => {
        const start = performance.now()
        await new Promise((r) => setTimeout(r, 100))
        runs.push({ start, end: performance.now() })
      })
      // Answering is ready before the wake.
      expect((await fetch(`http://localhost:${port}/api/sessions`)).status).toBe(200)

      jump += TWO_HOURS
      const wokeAt = performance.now()
      const gitTick = tickGitForTest()
      expect(gitTick, 'the git tick runs on this server').not.toBe(false)
      handle.kick()
      noteSleepSinceLastLook()
      expect(wakeWindowOpen()).toBe(true)
      expect(runs).toEqual([])

      // The app's first second awake: a request every 50 ms, each answered while the jobs wait.
      let lastAsk = 0
      while (performance.now() - wokeAt < 1_000) {
        const res = await fetch(`http://localhost:${port}/api/sessions`)
        expect(res.status).toBe(200)
        lastAsk = performance.now()
        expect(runs, 'no job ran while the app asked').toEqual([])
        await new Promise((r) => setTimeout(r, 50))
      }
      await gitTick
      const deadline = performance.now() + 12_000
      while (!info.mock.calls.some((c) => c[0] === LINE) && performance.now() < deadline) await new Promise((r) => setTimeout(r, 100))

      expect(runs).toHaveLength(1)
      expect(runs[0]!.start).toBeGreaterThanOrEqual(lastAsk)
      const line = info.mock.calls.find((c) => c[0] === LINE)
      expect(line, 'the window closed with its line').toBeDefined()
      const turns = (line![1] as { turns: string[] }).turns
      const git = turns.findIndex((t) => t.startsWith('git-tick wait='))
      const clock = turns.findIndex((t) => t.startsWith('wake-e2e-clock wait='))
      // Both took a turn, the git tick first (its place in the order), each waiting out the app's requests.
      expect(git, turns.join(' | ')).toBeGreaterThanOrEqual(0)
      expect(clock, turns.join(' | ')).toBeGreaterThan(git)
      for (const t of [turns[git]!, turns[clock]!]) {
        expect(t).toMatch(/run=\d+ms/)
        expect(Number(/wait=(\d+)ms/.exec(t)![1]), t).toBeGreaterThanOrEqual(Math.floor(lastAsk - wokeAt))
      }
      expect(wakeWindowOpen()).toBe(false)
    } finally {
      handle?.stop()
      info.mockRestore()
    }
  }, 30_000)
})
