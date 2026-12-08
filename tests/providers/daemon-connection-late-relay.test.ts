/**
 * On the leader's link (daemon-connection.ts handleGatewayRequest): a relay's attempt that came after
 * its caller stopped waiting is refused beside the relay's answer, never as it.
 *
 * The link sends one answer per relay however often the host asks (answersGoingUp, keyed by the
 * host's run and the relay id). 2026-12-08 review: with the late refusal sent the same way, a host
 * and a server that both slept made a second copy of the write. The server read attempt 1 (late)
 * and attempt 2 (in time) together after its wake; the refusal of attempt 1 was "the relay's answer
 * going up", so attempt 2's real answer was dropped as a repeat of it, and the host, told "nothing
 * ran", sent the call again.
 *
 * The router is a stand-in; the clocks are this process's, moved ahead to make a sleep.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-late-relay-link-test'))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import * as router from '../../src/core/peers/capability-router.js'
import { resetRelayedCallsForTest } from '../../src/core/peers/gateway-answer.js'
import { resetRelayClocksForTest } from '../../src/core/peers/relay-late.js'
import { lateRelayRefusal } from '../../src/providers/gateway-core.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../src/lib/sleep-ledger.js'

type Internals = { handleGatewayRequest: (e: unknown) => Promise<void> }

const realNow = Date.now.bind(Date)
/** How far the wall clock was moved ahead of the monotonic one: the sleeps so far. */
let slept = 0
const sleep = (ms: number) => { slept += ms }

beforeEach(() => {
  slept = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + slept)
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => realNow() })
  resetRelayedCallsForTest()
  resetRelayClocksForTest()
})
afterEach(() => {
  vi.restoreAllMocks()
  __resetSleepLedgerForTest(null)
  DaemonConnection.resetGatewayRelaysForTest()
})

const frame = (over: Record<string, unknown>) => ({
  ev: 'gateway-request', relayId: 41, instanceId: 'd-7', capability: 'tools.call', callerSid: 'external',
  payload: { name: 'task_pin_set', args: {} }, ...over,
})

describe('a late attempt and one in time of the same relay, read together after a sleep', () => {
  it('the late one is refused by its own send time, and the answer of the one that ran still goes up', async () => {
    const conn = new DaemonConnection('devbox', null)
    const results: Array<Record<string, unknown>> = []
    /** The host takes the refusal only once this resolves: the real answer is ready before then. */
    let takeRefusal: () => void = () => {}
    const refusalTaken = new Promise<void>((resolve) => { takeRefusal = resolve })
    vi.spyOn(conn, 'send').mockImplementation((async (cmd: string, params: Record<string, unknown>) => {
      if (cmd !== 'gateway-result') return { ok: true }
      results.push(params)
      if ((params.detail as { late?: unknown } | undefined)?.late === true) await refusalTaken
      return { ok: true }
    }) as never)
    const ran: unknown[] = []
    vi.spyOn(router, 'handleGatewayCapability').mockImplementation(async (...args: unknown[]) => { ran.push(args[2]); return { ok: true, result: { pinned: true } } })

    noteSleepSinceLastLook()
    const firstSentAt = Date.now()
    sleep(122_000)
    // The host slept as well, woke first and sent the relay again with the time its caller has left.
    const secondSentAt = Date.now() - 400
    const link = conn as unknown as Internals
    const first = link.handleGatewayRequest(frame({ sentAtMs: firstSentAt, callerWaitsMs: 20_000 }))
    const second = link.handleGatewayRequest(frame({ sentAtMs: secondSentAt, callerWaitsMs: 15_000 }))
    await second
    takeRefusal()
    await first

    expect(ran).toHaveLength(1)
    expect(results).toEqual([
      lateRelayRefusal(41, firstSentAt),
      { relayId: 41, result: { pinned: true } },
    ])
    // The host asks once more (its attempt timer): the answer it took already, never a second run.
    await link.handleGatewayRequest(frame({ sentAtMs: Date.now(), callerWaitsMs: 10_000 }))
    expect(ran).toHaveLength(1)
    expect(results[2]).toMatchObject({ relayId: 41, errorCode: 'internal', error: 'this relay was answered already' })
  })
})
