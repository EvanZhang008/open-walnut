/**
 * How long the primary's link to its companion was down (src/core/leader/companion-heard.ts), told by what its
 * own process manager answers to each frame for the companion:
 *   - a bridge that lost its network takes frames until it is given up: only when the companion was last heard counts;
 *   - a short drop is none, a long one is kept with its two ends, a process manager that does not say when is taken
 *     at its word that the frame went out;
 *   - heard at a time later than now, the clock was set back: it starts again, and says so;
 *   - the frame's sender hands the answer over, and the process manager says how long ago, with its link down too.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('companion-heard'))
const pm = vi.hoisted(() => ({ reply: {} as Record<string, unknown> }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: () => ({ hasCapability: () => true, send: async () => pm.reply }) }))

import { _resetCompanionHeardForTesting, clockSetBacks, companionLinkTimes, noteCompanionHeard } from '../../../src/core/leader/companion-heard.js'
import { SHORT_BREAK_MS } from '../../../src/core/leader/protocol.js'
import { createDaemonBridgeRelays } from '../../../src/providers/daemon-bridge-relays.js'
import { forwardMobileEventToBridge } from '../../../src/web/routes/events-v1.js'

const T = 1_800_000_000_000, S = 1_000
beforeEach(() => _resetCompanionHeardForTesting(T))

describe('the primary\'s link to its companion', () => {
  it('a lost network: frames still go out for a minute, and the link is down since the companion was last heard', () => {
    for (const s of [15, 30, 45]) noteCompanionHeard({ relayed: true, heardMsAgo: 5 * S }, T + s * S)
    expect(companionLinkTimes(T + 50 * S)).toMatchObject({ connected: true, disconnectedSince: null, lastLongBreak: null })
    // Heard last at 40 s; the process manager gives the link up at 95 s and dials, and is heard again at 640 s.
    for (const s of [60, 75, 90]) noteCompanionHeard({ relayed: true, heardMsAgo: (s - 40) * S }, T + s * S)
    for (const s of [105, 600]) noteCompanionHeard({ relayed: false, heardMsAgo: (s - 40) * S }, T + s * S)
    expect(companionLinkTimes(T + 600 * S)).toMatchObject({ connected: false, disconnectedSince: T + 40 * S, lostBy: T + 40 * S + SHORT_BREAK_MS })
    noteCompanionHeard({ relayed: true, heardMsAgo: 2 * S }, T + 642 * S)
    expect(companionLinkTimes(T + 645 * S)).toEqual({ connected: true, disconnectedSince: null, connectPhaseSince: T + 640 * S, lastLongBreak: { from: T + 40 * S, to: T + 640 * S } })
  })

  it('a short drop is none; one that does not say when is taken at its word; no answer says nothing', () => {
    noteCompanionHeard({ relayed: false }, T + 15 * S)
    noteCompanionHeard({ relayed: true }, T + 30 * S)
    expect(companionLinkTimes(T + 30 * S).lastLongBreak).toBeNull()
    for (const said of [undefined, null, {}, { relayed: false }]) noteCompanionHeard(said, T + 90 * S)
    expect(companionLinkTimes(T + 90 * S)).toMatchObject({ connected: false, disconnectedSince: T + 30 * S })
  })

  it('the clock set back an hour: silence counts from then, told at the next frame, answered or not, and at the next look', () => {
    for (const how of ['answered', 'not answered', 'looked at']) {
      _resetCompanionHeardForTesting(T)
      noteCompanionHeard({ relayed: true, heardMsAgo: 0 }, T + 60 * S)
      const was = clockSetBacks(), back = T - 3_600 * S
      if (how === 'answered') noteCompanionHeard({ relayed: true, heardMsAgo: 1 * S }, back)
      else if (how === 'not answered') noteCompanionHeard({ relayed: false }, back)
      expect(companionLinkTimes(back + 1), how).toMatchObject({ connected: true, lastLongBreak: null })
      expect(clockSetBacks(), how).toBe(was + 1)
      expect(companionLinkTimes(back + 60 * S), how).toMatchObject({ connected: false })
    }
  })

  it('a frame that did not go out says nothing of what the companion heard, however lately it spoke', () => {
    for (const s of [15, 30, 45, 60]) noteCompanionHeard({ relayed: false, heardMsAgo: 0 }, T + s * S)
    expect(companionLinkTimes(T + 60 * S)).toMatchObject({ connected: false, disconnectedSince: T })
  })

  it('each frame for the companion hands over its answer', async () => {
    _resetCompanionHeardForTesting(Date.now() - 600 * S)
    pm.reply = { relayed: false }
    await forwardMobileEventToBridge('leader-heartbeat', {})
    expect(companionLinkTimes().connected).toBe(false)
    pm.reply = { relayed: true, heardMsAgo: 0 }
    await forwardMobileEventToBridge('leader-heartbeat', {})
    expect(companionLinkTimes()).toMatchObject({ connected: true, lastLongBreak: expect.anything() })
  })

  it('the process manager says how long ago the companion was heard, with its link up and with it down', () => {
    const said: Array<Record<string, unknown>> = []
    const link = { connId: 'c1', lastInbound: Date.now() - 50 * S, adapter: {} as object | null, uplink: { send: () => 'sent', queuedBytes: 0 } }
    const { cmdMobileEvent } = createDaemonBridgeRelays({
      walnutScope: { foreign: () => false, askedHome: () => '' }, gatewayClientHomes: new WeakMap(), bridgeLinkFor: () => link,
      sendOk: (_ws: object, _id: number, data: Record<string, unknown>) => { said.push(data) }, sendError: () => {},
    } as never)
    cmdMobileEvent({} as never, 1, { kind: 'leader-heartbeat', data: {} })
    link.adapter = null
    cmdMobileEvent({} as never, 2, { kind: 'leader-heartbeat', data: {} })
    expect(said).toEqual([expect.objectContaining({ relayed: true, connId: 'c1' }), expect.objectContaining({ relayed: false })])
    for (const s of said) expect(s.heardMsAgo).toBeGreaterThanOrEqual(50 * S)
  })
})
