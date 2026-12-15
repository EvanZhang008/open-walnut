/**
 * The leader's own delivery of a session it took back from its host (host-handover.ts
 * takeSessionBack, deliverSessionHere) is never awaited by its caller, so it outlives the take-back.
 * A test's teardown awaits it (_settleHostJudgedSendForTesting) before its store goes: one that ran
 * on dialled this machine's daemon after its test, and that connect opened the next test's stores
 * (2026-12-01, host-resume.test.ts "writes nothing after").
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-leader-delivery-settle'))

import { deliverSessionHere, setLeaderDelivery } from '../../src/providers/host-handover.js'
import { _settleHostJudgedSendForTesting } from '../../src/providers/host-judged-send.js'

const sleep = (ms: number) => new Promise<'open'>((r) => setTimeout(() => r('open'), ms))

afterEach(() => setLeaderDelivery(null))

describe('a leader delivery that outlives its take-back', () => {
  it('holds the settle a test ends with until it ends', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let done = false
    setLeaderDelivery(async () => { await gate; done = true })
    deliverSessionHere('30000000-0000-4000-8000-0000000000c1')
    const settled = _settleHostJudgedSendForTesting().then(() => 'settled' as const)
    expect(await Promise.race([settled, sleep(150)])).toBe('open')
    release()
    expect(await settled).toBe('settled')
    expect(done).toBe(true)
  })

  it('one that fails still ends the settle', async () => {
    setLeaderDelivery(async () => { throw new Error('the delivery failed on purpose') })
    deliverSessionHere('30000000-0000-4000-8000-0000000000c2')
    // It resolves (never rejects) with whether it had work to wait for (settleBackgroundWork goes round on it).
    await expect(_settleHostJudgedSendForTesting()).resolves.toBeTypeOf('boolean')
  })
})
