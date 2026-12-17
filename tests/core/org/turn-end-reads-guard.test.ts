/**
 * A turn's chat read (thread-answers.ts, armed 1.5 s after the result) never runs in a later test
 * than the one whose turn armed it (src/lib/kept-work.ts, tests/setup/kept-work-end.ts).
 *
 * 2026-12-15, reply-card-queued-questions-host.test.ts: the last turn of one test armed its read,
 * which ran in the next test after that test's first turn and filed an answer the test checked was
 * not filed yet. Red in 3 of 9 container batch runs at load 69 to 103.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-end-reads-guard'))

import { bus, EventNames } from '../../../src/core/event-bus.js'
import { startThreadAnswers } from '../../../src/core/org/thread-answers.js'
import { keptWork } from '../../../src/lib/kept-work.js'
import { endKeptWork } from '../../helpers/end-kept-work.js'

const turnEndReads = keptWork('turnEndReads')

const repo = process.cwd()
const SID = '70000000-0000-4000-8000-0000000000e2'
let handle: { stop: () => void } | null = null

afterEach(async () => {
  vi.useRealTimers()
  handle?.stop(); handle = null
  bus.unsubscribe('org-thread-answers')
})

/** The thread answers started, and its subscription on the bus (it subscribes after an import). */
async function started(): Promise<void> {
  handle = startThreadAnswers()
  await vi.waitFor(() => { expect(bus.has('org-thread-answers')).toBe(true) }, { timeout: 5_000, interval: 10 })
}

/** A turn's result on the bus, its handlers run. */
async function turnEnds(turnGen: number): Promise<void> {
  bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, turnGen, result: 'done', isError: false }, ['*'], { source: 'test' })
  await bus.handlersSettled()
}

describe('a turn\'s chat read stays in the test whose turn armed it', () => {
  it('a turn end arms its read where a test\'s end finds it; the end drops it, so it never runs after', async () => {
    await started()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await turnEnds(2)
    expect(turnEndReads.armed.size).toBe(1)
    // Under the same clock, so the drop clears that very timer (nothing runs: no wait on a clock).
    expect(await endKeptWork()).toBe(1)
    expect(turnEndReads.armed.size).toBe(0)
    // Its time comes and goes: nothing runs.
    vi.advanceTimersByTime(5_000)
    expect(turnEndReads.running.size).toBe(0)
  })

  it('left alone, the armed read runs at its time and counts as running until it ends; a test\'s end waits it out', async () => {
    await started()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await turnEnds(3)
    vi.advanceTimersByTime(1_600)
    expect(turnEndReads.armed.size).toBe(0)
    expect(turnEndReads.running.size).toBe(1)
    vi.useRealTimers()
    expect(await endKeptWork()).toBe(0)
    expect(turnEndReads.running.size).toBe(0)
  })

  it('a stopped server\'s armed read is dropped, never run on its store', async () => {
    await started()
    await turnEnds(4)
    expect(turnEndReads.armed.size).toBe(1)
    handle!.stop(); handle = null
    expect(turnEndReads.armed.size).toBe(0)
  })

  it('every delayed read in thread-answers.ts is armed where the test\'s end finds it, and every read runs counted', () => {
    const src = fs.readFileSync(path.join(repo, 'src/core/org/thread-answers.ts'), 'utf8')
    // No bare timer of the settle wait: each goes through armKept, where a test's end finds it.
    expect(src).not.toMatch(/setTimeout\([^;]*RESULT_SETTLE_MS\)/s)
    expect(src).not.toMatch(/\}, RESULT_SETTLE_MS\)/)
    expect(src).toMatch(/armKept\(turnEndReadWork, RESULT_SETTLE_MS,/)
    expect(src).toMatch(/running\.set\(taskId, keepRunning\(turnEndReadWork, run\)\)/)
  })

  it('every config that runs the server\'s tests ends each test with the hook', () => {
    for (const config of ['vitest.config.ts', 'vitest.e2e.config.ts']) {
      expect(fs.readFileSync(path.join(repo, config), 'utf8'), config).toContain("'tests/setup/kept-work-end.ts'")
    }
  })
})
