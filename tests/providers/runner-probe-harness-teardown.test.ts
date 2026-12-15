/**
 * The runner probe harness's teardown (tests/helpers/runner-probe-harness.ts probeTeardown) ends
 * every runner a test made: no timer of one runs on into a later test. 2026-12-15: a runner's 60 s
 * activeProcessing safety timeout, armed by an earlier test of host-resume.test.ts, fired inside
 * S-B N1 in a batch of 62 files (load 163) and ran processNext on that test's store: the hand-over
 * marks read on the loop, the stores opened again after their folder went, and the next test
 * started on rows the earlier one wrote.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('runner-probe-harness-teardown'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { harness, probeSetup, probeTeardown, SID } from '../helpers/runner-probe-harness.js'

type Internals = {
  setActiveProcessing(sid: string, batchCount: number): void
  retryAfterDeliveryThrow(sid: string): void
  armBudgetRetry(sid: string): void
  armSlowHostRetry(sid: string, ids: readonly string[], why: 'start' | 'send' | 'link'): number
  acpDestroyed: boolean
}

/** Every armed clock a runner keeps in a map of its own, by the map's name: a timer, or an entry holding one. */
function armedClocks(runner: object): string[] {
  const isTimer = (x: unknown) => !!x && typeof x === 'object' && typeof (x as { unref?: unknown }).unref === 'function'
  return Object.entries(runner).flatMap(([name, v]) => v instanceof Map
    ? [...v.values()].filter((e) => isTimer(e) || (!!e && typeof e === 'object' && isTimer((e as { timer?: unknown }).timer))).map(() => name)
    : [])
}

describe('the runner probe harness teardown', () => {
  it('ends every runner its test made, and every clock each one armed', async () => {
    await probeSetup()
    const runners = [harness({ running: false }), harness({ running: false, task: 'gate-task-b' })].map((h) => h.runner as unknown as Internals)
    // A turn in flight (its 60 s safety timer), a delivery that threw (its retry clock), a budget
    // check still undecided and a host slow to answer (their clocks), as a delivery a test left
    // would leave them; the second runner's slow-host clock runs without a budget one.
    runners.forEach((r, i) => {
      r.setActiveProcessing(SID, 1)
      r.retryAfterDeliveryThrow(SID)
      if (i === 0) r.armBudgetRetry(SID)
      r.armSlowHostRetry(SID, [], 'send')
    })
    expect(runners.map((r) => armedClocks(r).sort())).toEqual([
      ['activeProcessingTimers', 'budgetRetries', 'deliveryThrowRetries', 'slowHostRetries'],
      ['activeProcessingTimers', 'deliveryThrowRetries', 'slowHostRetries'],
    ])
    await probeTeardown()
    expect(runners.map((r) => r.acpDestroyed)).toEqual([true, true])
    // Any map of timers the runner keeps, a new one too: none is armed after the teardown.
    expect(runners.map((r) => armedClocks(r))).toEqual([[], []])
    // And a delivery that resumes after the destroy arms none again.
    runners[0].setActiveProcessing(SID, 1)
    expect(armedClocks(runners[0])).toEqual([])
  })
})
