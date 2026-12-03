/**
 * The budget panel's poll (GET /api/usage/sessions/:sid) never waits on a dial: a host that is not
 * connected now answers host_reconnecting at once while its dial goes on, and a connected host's
 * read answers by its request ceiling. 2026-12-02: while clouddev was away (02:00 to 02:09Z) every
 * poll waited its whole 4.5 s on the dial `link().connect()` ran, about a hundred of them, and the
 * route's p95 was 4.8 s against its 2 s watch.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('session-budget-poll'))

type State = 'connected' | 'fails-fast' | 'dialing' | 'cold'
const pool = vi.hoisted(() => ({ state: 'connected' as State, dials: 0, sendMs: 0 }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: { box: { hostname: 'box' } } }) }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async () => ({ claudeSessionId: 'sid-box', engine: 'claude', cwd: '/w', host: 'box' }),
  listNonTerminalSessions: async () => [],
}))
vi.mock('../../../src/providers/daemon-connection.js', () => {
  const budget = { limitUsd: 10, spentUsd: 1, state: 'active', revision: 1 }
  const conn = {
    // A host not connected: the dial hangs (dialing, idle) or fails at once (a failure the pool knows).
    connect: () => {
      if (pool.state === 'connected') return Promise.resolve()
      pool.dials++
      return pool.state === 'fails-fast' ? Promise.reject(new Error('dial failed: unreachable')) : new Promise(() => {})
    },
    hasCapability: () => true,
    send: () => new Promise((r) => setTimeout(() => r({ ok: true, result: { budget, checkedAt: null } }), pool.sendMs)),
  }
  return {
    getDaemonConnection: async () => conn,
    getConnectedDaemonConnection: () => (pool.state === 'connected' ? conn : null),
    daemonConnectWouldWait: () => pool.state,
    probeDaemonLiveness: async () => true,
    daemonHeardBytes: () => -1,
    daemonLinkSilent: () => false,
    daemonRoundTripMs: () => 0,
    waitDaemonHandover: async () => false,
  }
})

import { BUDGET_READ_DEADLINE_MS, getSessionBudget } from '../../../src/core/usage/session-budget.js'
import { timersArmed } from '../../helpers/wall-clock-cures.js'
import { linkFailureKind } from '../../../src/providers/link-failure.js'

async function poll(): Promise<{ value?: unknown; err?: unknown }> {
  try { return { value: await getSessionBudget('sid-box') } } catch (err) { return { err } }
}

beforeEach(() => { pool.state = 'connected'; pool.dials = 0; pool.sendMs = 0 })

describe('the budget poll never waits on a dial', () => {
  it.each(['dialing', 'cold', 'fails-fast'] as const)('a host %s answers host_reconnecting at once', async (state) => {
    pool.state = state
    const { outcome, delays } = await timersArmed(() => getSessionBudget('sid-box'))
    expect(outcome.status, `a ${state} host must answer, not read`).toBe('rejected')
    const err = outcome.status === 'rejected' ? outcome.reason : undefined
    // 'no-link' is the at-once answer (host_reconnecting); the poll's own 4.5 s deadline, which a
    // poll that waited on the dial would run into, answers 'no-answer' (the first tag wins).
    expect(linkFailureKind(err), 'answered as the host\'s link (503 host_reconnecting) before the poll\'s deadline').toBe('no-link')
    // No wait was armed but that deadline: a dial cap or a retry would arm one of its own.
    expect(delays.filter((ms) => ms > 0 && ms !== BUDGET_READ_DEADLINE_MS)).toEqual([])
  })

  it('an idle host starts its dial, so the next poll finds it connected', async () => {
    pool.state = 'cold'
    await poll()
    expect(pool.dials).toBe(1)
    pool.state = 'connected'
    const got = await poll()
    expect(got.value).toMatchObject({ sessionId: 'sid-box', budget: { limitUsd: 10 } })
  })

  it('a connected host answers its budget', async () => {
    const got = await poll()
    expect(got.err).toBeUndefined()
    expect(got.value).toMatchObject({ sessionId: 'sid-box' })
  })
})
