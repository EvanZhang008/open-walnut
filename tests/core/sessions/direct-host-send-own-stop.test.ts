/**
 * A stop a host made for itself while the primary is away (replica/away-stops.ts) is told to the primary alone.
 * The companion's next message for that session went out under the stop it knew of, and the host refused every
 * one of them as older than its own. A message that came after that stop goes out under it; an older one does not.
 *
 * Mocked: the bridge (the host's answers) and the two stores beside it. Real: deliverDirectToHost. The whole
 * way on real processes: tests/e2e/away-own-sessions-led-e2e.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({ alive: true, stop: { id: 'stop-of-devbox', agoMs: 5_000 } as { id: string; agoMs: number } | null, sent: [] as Array<[string, unknown]> }))
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  BridgeOfflineError: class BridgeOfflineError extends Error {},
  bridgeRequest: vi.fn(async (_host: string, cmd: string, params: Record<string, unknown>) => {
    if (cmd === 'status') return { exists: true, alive: host.alive, sendMarkers: true }
    if (cmd !== 'send' && cmd !== 'bridgeResume') return {}
    host.sent.push([cmd, params.stopFence])
    if (host.stop && params.stopFence === host.stop.id) return cmd === 'send' ? { ok: true } : { ok: true, pid: 7 }
    // This host's clock runs an hour ahead: only the time since the stop counts.
    const hostNowMs = Date.now() + 3_600_000
    return { ok: false, reason: 'session_stopped', ...(host.stop ? { stoppedAt: host.stop.id, stoppedAtMs: hostNowMs - host.stop.agoMs, hostNowMs } : {}) }
  }),
}))
vi.mock('../../../src/core/send-outcomes.js', () => ({ markDirectIntent: async () => {}, clearDirectIntent: async () => {} }))
vi.mock('../../../src/core/sessions/cloud-stop-fence.js', () => ({ stopSupersedes: async () => null, sessionReplaced: async () => false }))

import { deliverDirectToHost } from '../../../src/core/sessions/direct-host-send.js'

const send = (agoMs: number) => deliverDirectToHost({ host: 'devbox', sessionId: 'sid-bed', text: 'water bed B', messageId: `pm-${Math.random()}`, stopFence: null, card: undefined, acceptedAt: Date.now() - agoMs })

describe.each([['a running session', true, 'send'], ['a stopped session', false, 'bridgeResume']] as const)('a message from the companion to %s its host stopped before', (_what, alive, cmd) => {
  beforeEach(() => { host.alive = alive; host.stop = { id: 'stop-of-devbox', agoMs: 5_000 }; host.sent.length = 0 })

  it('goes out under that stop when it came after it', async () => {
    expect(await send(0)).toMatchObject({ ok: true })
    expect(host.sent).toEqual([[cmd, null], [cmd, 'stop-of-devbox']])
  })

  it('stays refused when it is older, or when the host names no settled stop', async () => {
    expect(await send(60_000)).toMatchObject({ ok: false, code: 'session_stopped' })
    host.stop = null
    expect(await send(0)).toMatchObject({ ok: false, code: 'session_stopped' })
    expect(host.sent).toEqual([[cmd, null], [cmd, null]])
  })
})
