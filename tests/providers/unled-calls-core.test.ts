/**
 * How long a call of a session on the companion's own machine waits while the primary does not answer, and
 * when the companion is asked before it leads (src/providers/unled-calls-core.ts). On real processes:
 * tests/e2e/companion-own-machine-first-minute-e2e.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { ASK_AGAIN_WORDS, OWN_SERVER_ANSWER_MS, OWN_SERVER_WAIT_MS, UNLED_AFTER_MS, askAgainSoon, createUnledCalls, isWaitCall } from '../../src/providers/unled-calls-core.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'

const HOME = '/fixture/walnut-home'
function machine(over: { own?: boolean; led?: { epoch: number; ownServer?: true } | null; age?: number; linked?: boolean; announced?: number } = {}) {
  const m = { own: true, led: null as { epoch: number; ownServer?: true } | null, age: 60_000, linked: true, now: 1_000, announced: undefined as number | undefined, ...over }
  const calls = createUnledCalls({
    onCompanionMachine: () => m.own, recordOf: () => ({ walnutId: 'w1', epoch: 4 }), backupLead: () => (m.led ? { walnutId: 'w1', ...m.led } : null),
    primaryAgeMs: () => m.age, announcedUntil: () => m.announced, linked: () => m.linked, now: () => m.now,
  })
  return { m, calls }
}

describe('a call while nobody leads', () => {
  it('is as on any host until the companion says that it is this machine\'s own server, and on every other machine', () => {
    const { m, calls } = machine()
    expect([calls.companion(HOME), calls.waitBy(HOME, false), calls.lookAgainMs(HOME)]).toEqual([null, undefined, undefined])
    // News once: what waits already then goes by it (cmdLeaderWitness wakes the waiting calls).
    expect([calls.say('w1', false), calls.say('w1', true), calls.say('w1', true)]).toEqual([false, true, false])
    expect(calls.companion(HOME)).toEqual({ walnutId: 'w1', epoch: 4 })
    calls.say('w1', undefined) // an older companion's round names nothing: what was said stands
    expect(calls.ownMachine(HOME)).toBe(true)
    calls.say('w1', false)
    expect(calls.companion(HOME)).toBeNull()
    calls.say('w1', true)
    m.own = false
    expect([calls.companion(HOME), calls.waitBy(HOME, false)]).toEqual([null, undefined])
  })

  it('asks the companion once the primary was unheard for the moment a blip takes, and looks again by itself at that time', () => {
    const { m, calls } = machine({ age: 1_000 })
    calls.say('w1', true)
    expect(calls.companion(HOME)).toBeNull()
    expect(calls.lookAgainMs(HOME)).toBe(UNLED_AFTER_MS - 1_000 + 1)
    m.age = UNLED_AFTER_MS
    expect(calls.companion(HOME)).not.toBeNull()
    expect(calls.lookAgainMs(HOME)).toBeUndefined()
    m.linked = false
    expect(calls.lookAgainMs(HOME)).toBeGreaterThan(0)
  })

  it('never asks without a lead while the companion leads, and bounds the waits then too', () => {
    const { calls } = machine({ led: { epoch: 5, ownServer: true } })
    expect(calls.companion(HOME)).toBeNull()
    expect(calls.waitBy(HOME, false)).toBe(1_000 + OWN_SERVER_WAIT_MS)
  })

  it('no call takes 15 s: its waits and the last answer end together, and a wait asked for keeps its own time', () => {
    const { m, calls } = machine()
    calls.say('w1', true)
    expect(OWN_SERVER_ANSWER_MS).toBeLessThan(15_000)
    const by = calls.waitBy(HOME, false)!
    expect(calls.askMs(by, undefined)).toBe(OWN_SERVER_ANSWER_MS)
    m.now += OWN_SERVER_WAIT_MS
    expect(calls.askMs(by, 90_000)).toBe(OWN_SERVER_ANSWER_MS - OWN_SERVER_WAIT_MS)
    expect(calls.askMs(undefined, 90_000)).toBe(90_000)
    expect(isWaitCall('tools.call', { name: 'approval_wait' })).toBe(true)
    expect(isWaitCall('tools.call', { name: 'task_get' })).toBe(false)
    expect(calls.waitBy(HOME, true)).toBeUndefined()
  })
})

describe('a restart the primary announced', () => {
  it('is waited for: the companion is not asked and no wait ends before its time, and then both count from its end', () => {
    const { m, calls } = machine({ announced: 91_000 })
    calls.say('w1', true)
    expect(calls.companion(HOME)).toBeNull()
    const by = calls.waitBy(HOME, false)!
    expect(by).toBe(91_000 + OWN_SERVER_WAIT_MS)
    expect(calls.lookAgainMs(HOME)).toBe(90_001)
    expect(calls.settledInMs(HOME, { passes: 'no', final: true })).toBeUndefined()
    m.now = 91_000; m.announced = undefined
    expect(calls.companion(HOME)).not.toBeNull()
    expect(calls.waitBy(HOME, false, by)).toBe(by)
  })
  it('announced while the call waits, it moves that call\'s end', () => {
    const { m, calls } = machine()
    calls.say('w1', true)
    const by = calls.waitBy(HOME, false)!
    m.announced = 60_000
    expect(calls.waitBy(HOME, false, by)).toBe(60_000 + OWN_SERVER_WAIT_MS)
  })
})

describe('a machine the companion says the waits of', () => {
  it('bounds them as on its own, and asks the companion nothing before it leads', () => {
    const { m, calls } = machine({ own: false })
    expect([calls.boundsWaits(HOME), calls.waitBy(HOME, false)]).toEqual([false, undefined])
    expect([calls.say('w1', false, true), calls.say('w1', false, true)]).toEqual([true, false])
    expect([calls.boundsWaits(HOME), calls.ownMachine(HOME), calls.companion(HOME)]).toEqual([true, false, null])
    expect(calls.waitBy(HOME, false)).toBe(m.now + OWN_SERVER_WAIT_MS)
    expect(calls.waitBy(HOME, true)).toBeUndefined()
    // The switch goes off: as on any machine again. Of another Walnut nothing was said.
    expect(calls.say('w1', false, false)).toBe(true)
    expect(calls.boundsWaits(HOME)).toBe(false)
    calls.say('w2', undefined, true)
    expect(calls.boundsWaits(HOME)).toBe(false)
  })
})

describe('an answer no wait changes', () => {
  it('stands once a blip would be over, at once for a call that comes later', () => {
    const { m, calls } = machine({ age: 1_000 })
    calls.say('w1', true)
    expect(calls.settledInMs(HOME, { passes: 'no', final: false })).toBe(UNLED_AFTER_MS - 1_000)
    m.age = 20_000
    expect(calls.settledInMs(HOME, { passes: 'no', final: false })).toBe(0)
    expect(calls.settledInMs(HOME, { passes: 'leader', final: true })).toBe(0)
    expect(calls.settledInMs(HOME, { passes: 'leader', final: false })).toBeUndefined()
    m.own = false
    expect(calls.settledInMs(HOME, { passes: 'no', final: true })).toBeUndefined()
  })
})

describe('a relay with no answer yet', () => {
  it('leaves a primary silent for the wait, and counts again from the last time it was heard', () => {
    const { m, calls } = machine({ age: 50_000 })
    m.now = 100_000
    expect(calls.silentAgainMs(HOME, m.now - OWN_SERVER_WAIT_MS, null)).toBe(0)
    expect(calls.silentAgainMs(HOME, m.now - 4_000, null)).toBe(OWN_SERVER_WAIT_MS - 4_000)
    // Back a moment ago, on whatever link: at work on it, or sending it again.
    m.age = 1_000
    expect(calls.silentAgainMs(HOME, m.now - 30_000, null)).toBe(OWN_SERVER_WAIT_MS - 1_000)
    // Heard just a full wait ago: looked at once more, after the answer of a ping could be there.
    m.age = OWN_SERVER_WAIT_MS - 5
    expect(calls.silentAgainMs(HOME, m.now - 30_000, null)).toBeGreaterThan(1_000)
  })
  it('a primary back with no way to send the relay again gets one more count, no more', () => {
    const { m, calls } = machine({ age: 1_000 })
    m.now = 100_000
    expect(calls.silentAgainMs(HOME, m.now - 30_000, { looked: false })).toBeGreaterThan(0)
    expect(calls.silentAgainMs(HOME, m.now - 30_000, { looked: true })).toBe(0)
  })
  it('waits out a restart the primary announced', () => {
    const { m, calls } = machine({ announced: 130_000 })
    m.now = 100_000
    expect(calls.silentAgainMs(HOME, m.now - 30_000, { looked: true })).toBe(30_000 + OWN_SERVER_WAIT_MS)
  })
})

describe('the answer at the end of a wait', () => {
  const none: GatewayResponse = { ok: false, error: { code: 'hub_unreachable', message: 'no primary server connected' } }
  it('says that it comes back and when to ask again, where asking again helps', () => {
    expect(askAgainSoon(none, { passes: 'leader', notLeading: false, led: false, primaryHere: false })).toEqual({ ok: false, error: { code: 'hub_unreachable', message: ASK_AGAIN_WORDS, retryAfterMs: UNLED_AFTER_MS } })
    expect(askAgainSoon(none, { passes: 'leader', notLeading: true, led: true, primaryHere: false })).toMatchObject({ error: { message: ASK_AGAIN_WORDS } })
  })
  it('in a restart the primary announced it says that, and when it is over; after it that it is not back: no one takes over then', () => {
    const at = (restartLeftMs: number, led = false) => askAgainSoon(none, { passes: 'leader', notLeading: led, led, primaryHere: false, restartLeftMs }) as Extract<GatewayResponse, { ok: false }>
    expect(at(42_400).error).toMatchObject({ message: expect.stringMatching(/is restarting\. .*Ask again in 43 seconds/), retryAfterMs: 42_400 })
    expect(at(200).error.retryAfterMs).toBe(UNLED_AFTER_MS)
    expect(at(0).error).toMatchObject({ message: expect.stringMatching(/not back yet/), retryAfterMs: 60_000 })
    for (const left of [42_400, 0]) expect(at(left).error.message).not.toMatch(/taking over/)
    // The companion did take the lead, and is looking for it again: that is what is so.
    expect(at(0, true).error.message).toBe(ASK_AGAIN_WORDS)
  })
  it('leaves every other answer as it is', () => {
    const ok: GatewayResponse = { ok: true, result: {} }
    expect(askAgainSoon(ok, { passes: 'leader', notLeading: false, led: false, primaryHere: false })).toBe(ok)
    expect(askAgainSoon(none, { passes: 'no', notLeading: false, led: false, primaryHere: false })).toBe(none)
    expect(askAgainSoon(none, { passes: 'leader', notLeading: false, led: true, primaryHere: false })).toBe(none)
    // The primary is back and takes this machine over: what it says of that is so, these words are not.
    expect(askAgainSoon(none, { passes: 'leader', notLeading: false, led: false, primaryHere: true })).toBe(none)
  })
})
