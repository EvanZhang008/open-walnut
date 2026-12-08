/**
 * A relayed `walnut` call that reaches its server after the caller on the host stopped waiting is
 * not run (gateway-core.ts relayCameLateMs, gateway-answer.ts serveRelayedCall).
 *
 * 2026-12-07: a host sent `task_pin_set` at 18:07:07Z to a Mac whose lid had just closed and told
 * its caller `hub_timeout` 20 s later; the frame sat in the Mac's socket and the Mac ran the write
 * in a dark wake at 18:09:11Z, a write its caller knew as failed. A `task_send` sent at 18:07:18Z
 * was sent again by its session after its timeout, and both copies were delivered.
 *
 * The router is a stand-in that counts what ran; the sleep ledger runs on a test clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const routed = vi.hoisted(() => ({ ran: [] as string[] }))
vi.mock('../../../src/core/peers/capability-router.js', () => ({
  handleGatewayCapability: async (_capability: string, _sid: string, payload: { name?: string }) => {
    routed.ran.push(String(payload?.name))
    return { ok: true, result: { ran: payload?.name } }
  },
}))

import { relayedCallOf, resetRelayedCallsForTest, serveRelayedCall, type RelayedCall } from '../../../src/core/peers/gateway-answer.js'
import { isLateRelayRefusal, lateRefusalOfEarlierAttempt, lateRelayRefusal, RELAY_LATE_MARGIN_MS, relayCameLateMs, relayGoesAgainWhenLate } from '../../../src/providers/gateway-core.js'
import { hostClockBehindMs, resetRelayClocksForTest } from '../../../src/core/peers/relay-late.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../../src/lib/sleep-ledger.js'

/** The server machine's two clocks: `sleep` moves the wall clock only, `run` both. */
const clock = { wall: 1_796_666_800_000, mono: 5_000 }
const run = (ms: number) => { clock.wall += ms; clock.mono += ms; noteSleepSinceLastLook() }
const sleep = (ms: number) => { clock.wall += ms }

beforeEach(() => {
  clock.wall = 1_796_666_800_000
  clock.mono = 5_000
  __resetSleepLedgerForTest({ now: () => clock.wall, monoNow: () => clock.mono })
  routed.ran.length = 0
  resetRelayedCallsForTest()
  resetRelayClocksForTest()
})
afterEach(() => __resetSleepLedgerForTest(null))

/** A relay as the host's daemon sends it at the server's `clock.wall` (the two clocks agree unless `hostAheadMs`). */
function relay(o: { relayId: number; op: string; callerWaitsMs?: number; sent?: boolean; hostAheadMs?: number }): RelayedCall {
  const call = relayedCallOf({
    relayId: o.relayId, instanceId: 'd-1-test', capability: 'tools.call', callerSid: 'external', payload: { name: o.op, args: {} },
    ...(o.callerWaitsMs !== undefined ? { callerWaitsMs: o.callerWaitsMs } : {}),
    ...(o.sent === false ? {} : { sentAtMs: clock.wall + (o.hostAheadMs ?? 0) }),
  })
  if (!call) throw new Error('not a relay')
  return call
}

/** Serve `call` as received now; the answers sent on the link. `before`: what happens between its arrival and its turn. */
async function serve(call: RelayedCall, before?: () => Promise<void>): Promise<Array<Record<string, unknown>>> {
  const sent: Array<Record<string, unknown>> = []
  await serveRelayedCall(call, {
    hostKey: 'devbox', hasCapability: () => true, label: 'test', receivedAt: clock.wall, deadlineMs: 20_000,
    ...(before ? { before } : {}),
    send: async (reply) => { sent.push(reply); return true },
  })
  return sent
}
/** The refusal of the attempt `call` is. */
const refusalOf = (call: RelayedCall) => lateRelayRefusal(call.relayId, call.sentAtMs as number)

describe('a relay that reaches its server after its caller stopped waiting', () => {
  it('2026-12-07: a write sent as the lid closed, read in a dark wake 123 s later, is not run and is answered as late', async () => {
    run(1_000)
    const pin = relay({ relayId: 330, op: 'task_pin_set', callerWaitsMs: 20_000 })
    sleep(122_000)
    run(1_000)
    expect(await serve(pin)).toEqual([refusalOf(pin)])
    expect(routed.ran).toEqual([])
  })

  it('both attempts of one relay that waited out the sleep are refused, each by its own wait', async () => {
    run(1_000)
    const first = relay({ relayId: 331, op: 'task_send', callerWaitsMs: 90_000 })
    run(4_000)
    const second = relay({ relayId: 331, op: 'task_send', callerWaitsMs: 86_000 })
    sleep(110_000)
    run(1_000)
    expect(await serve(first)).toEqual([refusalOf(first)])
    expect(await serve(second)).toEqual([refusalOf(second)])
    expect(refusalOf(first).detail.sentAtMs).toBeLessThan(refusalOf(second).detail.sentAtMs)
    expect(routed.ran).toEqual([])
  })

  it('a late relay is not kept as answered: a later attempt of it that is in time runs', async () => {
    run(1_000)
    const before = relay({ relayId: 7, op: 'task_update', callerWaitsMs: 20_000 })
    sleep(60_000)
    run(1_000)
    expect(await serve(before)).toEqual([refusalOf(before)])
    // The host slept as well, still holds the call, and sends it once more.
    const again = relay({ relayId: 7, op: 'task_update', callerWaitsMs: 15_000 })
    run(200)
    expect(await serve(again)).toEqual([expect.objectContaining({ relayId: 7, result: { ran: 'task_update' } })])
    expect(routed.ran).toEqual(['task_update'])
  })

  it('a relay that ran before the sleep and is asked again after it gets its first answer, not the refusal', async () => {
    run(1_000)
    const first = relay({ relayId: 9, op: 'task_update', callerWaitsMs: 30_000 })
    run(100)
    const answers = await serve(first)
    expect(answers[0]).toMatchObject({ relayId: 9, result: { ran: 'task_update' } })
    const again = relay({ relayId: 9, op: 'task_update', callerWaitsMs: 20_000 })
    sleep(300_000)
    run(1_000)
    const later = await serve(again)
    expect(later).toHaveLength(1)
    expect(isLateRelayRefusal(later[0].detail)).toBe(false)
    expect(routed.ran).toEqual(['task_update'])
  })

  it('the frame is the first thing handled after the wake (no look at the clocks since the sleep): still late', async () => {
    run(1_000)
    const pin = relay({ relayId: 12, op: 'task_pin_set', callerWaitsMs: 20_000 })
    sleep(122_000)
    clock.wall += 300
    clock.mono += 300
    expect(await serve(pin)).toEqual([refusalOf(pin)])
    expect(routed.ran).toEqual([])
  })

  it('the frame came in time and the machine slept before the call\'s turn: not run, and a later attempt in time still runs', async () => {
    run(1_000)
    const pin = relay({ relayId: 13, op: 'task_pin_set', callerWaitsMs: 20_000 })
    run(300)
    // Asleep while the call waits for what comes before it (the host's journal, the listen).
    expect(await serve(pin, async () => { sleep(122_000); run(500) })).toEqual([refusalOf(pin)])
    expect(routed.ran).toEqual([])
    const again = relay({ relayId: 13, op: 'task_pin_set', callerWaitsMs: 15_000 })
    run(200)
    expect(await serve(again)).toEqual([expect.objectContaining({ relayId: 13, result: { ran: 'task_pin_set' } })])
    expect(routed.ran).toEqual(['task_pin_set'])
  })

  it('a second attempt that comes while the first waits, and the machine sleeps: each is judged on its own, the one in time runs once', async () => {
    run(1_000)
    const first = relay({ relayId: 14, op: 'task_update', callerWaitsMs: 20_000 })
    run(300)
    let second: Promise<Array<Record<string, unknown>>> | undefined
    let again: RelayedCall | undefined
    const firstSent = await serve(first, async () => {
      await Promise.resolve()
      sleep(122_000)
      run(500)
      // The host slept as well and sends the relay again, in time, before the first got its turn.
      again = relay({ relayId: 14, op: 'task_update', callerWaitsMs: 15_000 })
      run(100)
      second = serve(again)
      await Promise.resolve()
    })
    expect(firstSent).toEqual([refusalOf(first)])
    expect(await second).toEqual([expect.objectContaining({ relayId: 14, result: { ran: 'task_update' } })])
    expect(routed.ran).toEqual(['task_update'])
    expect(again && refusalOf(first).detail.sentAtMs < (again.sentAtMs as number)).toBe(true)
  })

  it('two more attempts that come while the first waits out the sleep: the call runs once, and both get that answer', async () => {
    run(1_000)
    const first = relay({ relayId: 15, op: 'task_update', callerWaitsMs: 20_000 })
    run(300)
    const later: Array<Promise<Array<Record<string, unknown>>>> = []
    const firstSent = await serve(first, async () => {
      // The first attempt is in the memo by now, as it is once a real wait (the journal, the listen) began.
      await Promise.resolve()
      sleep(122_000)
      run(500)
      // The host slept as well: it sends the relay again as it wakes, and once more a moment later.
      later.push(serve(relay({ relayId: 15, op: 'task_update', callerWaitsMs: 15_000 })))
      run(100)
      later.push(serve(relay({ relayId: 15, op: 'task_update', callerWaitsMs: 14_000 })))
      await Promise.resolve()
    })
    expect(firstSent).toEqual([refusalOf(first)])
    const answers = await Promise.all(later)
    expect(routed.ran).toEqual(['task_update'])
    // One of the two ran it; the other took that answer from the memo.
    for (const sent of answers) expect(sent).toEqual([{ relayId: 15, result: { ran: 'task_update' } }])
  })

  it.each([
    ['this machine slept, but for less than the caller waits', { waits: 90_000, slept: 30_000, ahead: 0, sent: true }],
    ['no sleep: a slow link, or a host whose clock is two minutes behind', { waits: 20_000, slept: 0, ahead: -120_000, sent: true }],
    ['an older daemon, which names no send time', { waits: 20_000, slept: 122_000, ahead: 0, sent: false }],
    ['a caller that names no wait', { waits: undefined, slept: 122_000, ahead: 0, sent: true }],
  ])('runs as before: %s', async (_name, o) => {
    run(1_000)
    const call = relay({ relayId: 3, op: 'task_update', callerWaitsMs: o.waits, sent: o.sent, hostAheadMs: o.ahead })
    if (o.slept) sleep(o.slept)
    run(1_000)
    expect(await serve(call)).toEqual([expect.objectContaining({ relayId: 3, result: { ran: 'task_update' } })])
    expect(routed.ran).toEqual(['task_update'])
  })
})

describe('two machines whose clocks differ', () => {
  it('a host two minutes behind, once a relay of it crossed with no sleep near: one sent after a wake is not taken for late', async () => {
    run(120_000)
    expect((await serve(relay({ relayId: 20, op: 'task_list', callerWaitsMs: 20_000, hostAheadMs: -120_000 })))[0]).toMatchObject({ result: { ran: 'task_list' } })
    expect(hostClockBehindMs('devbox')).toBe(120_000)
    sleep(300_000)
    run(2_000)
    const fresh = relay({ relayId: 21, op: 'task_update', callerWaitsMs: 20_000, hostAheadMs: -120_000 })
    run(200)
    expect(await serve(fresh)).toEqual([expect.objectContaining({ result: { ran: 'task_update' } })])
  })

  it('a host two minutes ahead, once a relay of it crossed: one that waited out a sleep is still late', async () => {
    run(120_000)
    await serve(relay({ relayId: 22, op: 'task_list', callerWaitsMs: 20_000, hostAheadMs: 120_000 }))
    expect(hostClockBehindMs('devbox')).toBe(-120_000)
    run(120_000)
    const pin = relay({ relayId: 23, op: 'task_pin_set', callerWaitsMs: 20_000, hostAheadMs: 120_000 })
    sleep(122_000)
    run(1_000)
    expect(await serve(pin)).toEqual([refusalOf(pin)])
  })

  it('a relay that waited out a sleep says nothing of the clocks', async () => {
    run(1_000)
    const pin = relay({ relayId: 24, op: 'task_pin_set', callerWaitsMs: 20_000 })
    sleep(122_000)
    run(1_000)
    await serve(pin)
    expect(hostClockBehindMs('devbox')).toBe(0)
  })

  it('a clock that was set: three relays in a row well above the old reading start the readings afresh', async () => {
    run(120_000)
    await serve(relay({ relayId: 26, op: 'task_list', callerWaitsMs: 20_000 }))
    expect(hostClockBehindMs('devbox')).toBe(0)
    // The host's clock is set back by a minute: its relays now read a minute behind.
    for (const relayId of [27, 28]) {
      run(1_000)
      await serve(relay({ relayId, op: 'task_list', callerWaitsMs: 20_000, hostAheadMs: -60_000 }))
      expect(hostClockBehindMs('devbox')).toBe(0)
    }
    run(1_000)
    await serve(relay({ relayId: 29, op: 'task_list', callerWaitsMs: 20_000, hostAheadMs: -60_000 }))
    expect(hostClockBehindMs('devbox')).toBe(60_000)
  })

  it('before any relay crossed, a host behind by more than the wait has a relay sent just after a wake refused, by name of its own attempt', async () => {
    run(1_000)
    sleep(300_000)
    run(2_000)
    const fresh = relay({ relayId: 25, op: 'task_update', callerWaitsMs: 20_000, hostAheadMs: -120_000 })
    run(200)
    expect(await serve(fresh)).toEqual([refusalOf(fresh)])
    expect(routed.ran).toEqual([])
  })
})

describe('the rules', () => {
  it('late only with a send time, a wait, a sleep, and more than the margin past the wait', () => {
    const at = 1_000_000
    const late = (o: Partial<Parameters<typeof relayCameLateMs>[0]>) => relayCameLateMs({ sentAtMs: at, callerWaitsMs: 20_000, receivedAt: at + 123_000, sleptMs: 122_000, ...o })
    expect(late({})).toBe(103_000)
    expect(late({ sleptMs: 0 })).toBeNull()
    expect(late({ sentAtMs: undefined })).toBeNull()
    expect(late({ callerWaitsMs: undefined })).toBeNull()
    expect(late({ receivedAt: at + 20_000 + RELAY_LATE_MARGIN_MS })).toBeNull()
    expect(late({ receivedAt: at + 20_000 + RELAY_LATE_MARGIN_MS + 1 })).toBe(RELAY_LATE_MARGIN_MS + 1)
  })

  it('a held relay refused as late goes once more while its caller has time, never twice', () => {
    const goes = (o: Partial<Parameters<typeof relayGoesAgainWhenLate>[0]>) => relayGoesAgainWhenLate({ late: true, wentAgain: false, leftMs: 10_000, minMs: 2_000, ...o })
    expect(goes({})).toBe(true)
    expect(goes({ wentAgain: true })).toBe(false)
    expect(goes({ leftMs: 1_999 })).toBe(false)
    expect(goes({ late: false })).toBe(false)
    expect(isLateRelayRefusal(lateRelayRefusal(1, 500).detail)).toBe(true)
    expect(isLateRelayRefusal({ retryAfterMs: 5 })).toBe(false)
    expect(isLateRelayRefusal(undefined)).toBe(false)
  })

  it('a late refusal of an attempt before the relay\'s last one is told apart from one of the last', () => {
    const detail = lateRelayRefusal(1, 500).detail
    expect(lateRefusalOfEarlierAttempt(detail, 900)).toBe(true)
    expect(lateRefusalOfEarlierAttempt(detail, 500)).toBe(false)
    expect(lateRefusalOfEarlierAttempt(detail, undefined)).toBe(false)
    expect(lateRefusalOfEarlierAttempt({ retryAfterMs: 5 }, 900)).toBe(false)
  })
})
