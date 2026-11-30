/**
 * When a host's "session routes not up" (host_runs_sessions_off) says it holds none of a session
 * (src/core/session-channel/host-sessions-off.ts). A plain daemon runs no session side: at once. A
 * one-service host answers so for a few seconds of every start and stop while its runtime still runs
 * the CLIs it judges: only once that lasts for that session, over several asks of it with no answer
 * of the host between, and no CLI of the session runs there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const health = vi.hoisted(() => ({ raised: [] as string[], recovered: [] as string[] }))
vi.mock('../../../src/core/notifications/health-items.js', () => ({
  hostLabel: async (h: string) => h,
  healthConditions: () => ({
    raise: async (key: string) => { health.raised.push(key) },
    recover: async (key: string) => { health.recovered.push(key) },
    reset: () => {},
  }),
}))

import {
  OFF_LASTS_ASKS, OFF_LASTS_MS, OFF_WINDOW_STALE_MS, _resetHostSessionsOffForTesting, _setHostServesProbeForTesting, hostSessionsAnswered, offHoldsNone,
} from '../../../src/core/session-channel/host-sessions-off.js'

afterEach(() => { _resetHostSessionsOffForTesting(); health.raised = []; health.recovered = [] })

const cli = (alive: boolean | null) => vi.fn(async () => alive)

/** OFF_LASTS_ASKS asks of `sid`, the last one at `t0 + OFF_LASTS_MS`: a window that lasted. */
async function lasted(sid: string, t0: number, runs: boolean | null): Promise<boolean> {
  for (let i = 0; i < OFF_LASTS_ASKS - 1; i++) expect(await offHoldsNone('devbox', sid, cli(false), t0 + i)).toBe(false)
  return offHoldsNone('devbox', sid, cli(runs), t0 + OFF_LASTS_MS)
}

describe('a host that answers its session routes are not up', () => {
  it('a plain daemon (its hello says so) holds none at the first ask, its runtime not asked', async () => {
    _setHostServesProbeForTesting(async () => false)
    const runs = cli(true)
    expect(await offHoldsNone('devbox', 's1', runs, 1_000)).toBe(true)
    expect(runs).not.toHaveBeenCalled()
  })

  it.each<[string, boolean | null]>([['a one-service host', true], ['a host nobody can place now', null]])('%s holds none only once off lasts for that session, over several asks, with no CLI of it there', async (_, serves) => {
    _setHostServesProbeForTesting(async () => serves)
    const t0 = 1_000_000
    const dead = cli(false)
    for (let i = 0; i < OFF_LASTS_ASKS + 2; i++) expect(await offHoldsNone('devbox', 's1', dead, t0 + i * 1_000)).toBe(false)
    expect(dead).not.toHaveBeenCalled()
    // Past the window: its CLI still runs there, or nobody says, is no, and the user is told.
    expect(await offHoldsNone('devbox', 's1', cli(true), t0 + OFF_LASTS_MS)).toBe(false)
    expect(await offHoldsNone('devbox', 's1', cli(null), t0 + OFF_LASTS_MS + 1)).toBe(false)
    expect(health.raised).toEqual(['host-sessions-off:devbox:s1', 'host-sessions-off:devbox:s1'])
    expect(await offHoldsNone('devbox', 's1', dead, t0 + OFF_LASTS_MS + 2)).toBe(true)
    expect(health.recovered).toEqual(['host-sessions-off:devbox:s1'])
  })

  it('asks of other sessions never count toward one session\'s window', async () => {
    _setHostServesProbeForTesting(async () => true)
    const t0 = 1_000_000
    for (const sid of ['s1', 's2', 's3', 's4']) expect(await offHoldsNone('devbox', sid, cli(false), t0)).toBe(false)
    // s5's first ask, long after the others began: a window of its own.
    expect(await offHoldsNone('devbox', 's5', cli(false), t0 + OFF_LASTS_MS * 2)).toBe(false)
    expect(await offHoldsNone('devbox', 's5', cli(false), t0 + OFF_LASTS_MS * 2 + 1)).toBe(false)
    expect(await offHoldsNone('devbox', 's5', cli(false), t0 + OFF_LASTS_MS * 2 + 2)).toBe(false)
  })

  // Round 2 review: a window of one restart, never ended, made a later restart's off a hold-none at
  // its second ask, and a session at rest was taken back seconds into a normal start.
  it('any answer of the host\'s session routes ends every window of it: a later restart starts over', async () => {
    _setHostServesProbeForTesting(async () => true)
    const t0 = 1_000_000
    expect(await offHoldsNone('devbox', 's1', cli(false), t0)).toBe(false)
    // Restart 1 is over: a send to any session of the host is answered.
    hostSessionsAnswered('devbox')
    // Restart 2, minutes later: two asks a minute apart are still no.
    expect(await offHoldsNone('devbox', 's1', cli(false), t0 + 5 * 60_000)).toBe(false)
    expect(await offHoldsNone('devbox', 's1', cli(false), t0 + 5 * 60_000 + OFF_LASTS_MS)).toBe(false)
    // Another host's answer ends nothing of this one.
    hostSessionsAnswered('other')
    expect(await offHoldsNone('devbox', 's1', cli(false), t0 + 5 * 60_000 + OFF_LASTS_MS + 1)).toBe(true)
  })

  it('a window that lasted and was then answered says so to the user: its item recovers', async () => {
    _setHostServesProbeForTesting(async () => true)
    expect(await lasted('s1', 1_000_000, true)).toBe(false)
    hostSessionsAnswered('devbox')
    expect(health.recovered).toEqual(['host-sessions-off:devbox:s1'])
  })

  it('an old window nobody heard again starts over', async () => {
    _setHostServesProbeForTesting(async () => true)
    const t0 = 1_000_000
    for (let i = 0; i < OFF_LASTS_ASKS; i++) await offHoldsNone('devbox', 's1', cli(false), t0 + i)
    expect(await offHoldsNone('devbox', 's1', cli(false), t0 + OFF_WINDOW_STALE_MS + 10)).toBe(false)
  })
})
