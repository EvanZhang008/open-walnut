/**
 * The fleet view on the cloud companion (CLOUD_MODE): it holds no daemon link of
 * its own, so each host card says only whether that host's bridge is connected,
 * the companion never lists itself as the primary, and nothing dials.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('host-fleet-cloud', { CLOUD_MODE: true }))
vi.mock('../../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/config-manager.js')>()),
  getConfig: async () => ({ hosts: { devbox: { hostname: 'devbox.example.internal', label: 'Dev box' }, spare: { hostname: 'spare.example.internal' } } }),
}))
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeForHost: (host: string) => ({ connected: host === 'devbox' }),
}))

import { getFleetHost, listFleet } from '../../../src/core/hosts/fleet.js'
import { COMPANION_VIEW_NOTE, MAC_CARD_WORDS, NOT_LINKED_WORDS, LINKED_WORDS } from '../../../src/core/hosts/companion-fleet-words.js'
import { getOp } from '../../../src/ops/index.js'
import { companionFleet, type CompanionEntry } from '../../../src/core/hosts/companion-fleet.js'
import { HostSelectorError, pickFromFleet } from '../../../src/core/hosts/host-select.js'

describe('listFleet on the companion', () => {
  it('lists each host by its bridge, and no primary', async () => {
    const hosts = await listFleet()
    expect(hosts.map((h) => [h.host, h.connection.kind, h.connection.connected])).toEqual([['devbox', 'bridge', true], ['spare', 'bridge', false]])
    expect(hosts[0]).toMatchObject({ now: null, history: null, spend: null, daemon: null, seenBy: 'companion' })
  })

  it('says it is the companion\'s view, and nothing it cannot read as a fact (a host may still be up; no fitness for long jobs)', async () => {
    const [linked, spare] = await listFleet()
    expect(linked!.connection.phaseLabel).toBe(LINKED_WORDS)
    expect(spare!.connection.phaseLabel).toBe(NOT_LINKED_WORDS)
    expect(spare!.connection.phaseLabel).toContain('may still be up')
    for (const h of [linked!, spare!]) {
      expect(h.line).toContain('the cloud companion\'s view')
      expect(h.line.startsWith(`${h.label} (${h.host}): ${h.connection.phaseLabel}`)).toBe(true)
      expect(h.line).not.toMatch(/down|no host server|cloud box runs no sessions/)
      expect(h.placement.longRunning.ok).toBe(false)
      expect(h.placement.longRunning.reasons[0]).toMatch(/reads no host's vitals/)
      expect(h.sessions).toMatchObject({ running: null, why: expect.stringContaining('cloud companion') })
    }
    // The Mac's own card is the Mac's to give: host_get __local__ says so, never "no such host".
    const mac = await getFleetHost('__local__')
    expect(mac).toMatchObject({ host: '__local__', local: true, seenBy: 'companion', connection: { connected: false, phaseLabel: MAC_CARD_WORDS } })
    expect((await getFleetHost('spare'))?.connection.phaseLabel).toBe(NOT_LINKED_WORDS)
  })

  it('host_list\'s answer names the view first and the Mac as left out; host_get\'s line says it is that view', async () => {
    const hosts = await listFleet()
    const list = getOp('host_list')!.mapResult!({ body: { hosts, checkedAt: 1 } } as never) as { outcome: string }
    expect(list.outcome.split('\n')[0]).toBe(COMPANION_VIEW_NOTE)
    expect(list.outcome).toContain('Your Mac (__local__) is not listed')
    const one = getOp('host_get')!.mapResult!({ body: { host: hosts[1] } } as never) as { outcome: string }
    expect(one.outcome).toBe(hosts[1]!.line)
    expect(one.outcome).toContain(NOT_LINKED_WORDS)
  })
})

describe('GET /api/v1/hosts/:host on the companion', () => {
  it('a host its copy of the settings does not name: not known now, never "no host named"', async () => {
    const [{ default: express }, { default: request }, { hostsFleetV1Router }, { errorHandler }] = await Promise.all([
      import('express'), import('supertest'), import('../../../src/web/routes/hosts-fleet-v1.js'), import('../../../src/web/middleware/error-handler.js'),
    ])
    const app = express()
    app.use('/api/v1', hostsFleetV1Router)
    app.use(errorHandler)
    const r = await request(app).get('/api/v1/hosts/laptop')
    expect(r.status).toBe(503)
    expect(r.body.error).toMatchObject({ code: 'needs_leader', why: 'host_not_in_copy' })
    expect(JSON.stringify(r.body)).not.toContain('Walnut has no host')
    expect((await request(app).get('/api/v1/hosts/devbox')).status).toBe(200)
  })
})

describe('a @tag selector on the companion', () => {
  // 2026-12 review: the companion's own card (the cloud box entry) is linked and carried the user's
  // tags, so `@always-on` while the Mac was away could pick the companion, which runs no sessions.
  const entries: CompanionEntry[] = [
    { host: '__local__', label: 'This computer', local: true, kind: 'local', declaredCapabilities: ['always-on'] },
    { host: '__cloudbox__', label: 'Cloud', local: false, kind: 'bridge', declaredCapabilities: ['always-on', 'linux'] },
    { host: 'devbox', label: 'Dev box', local: false, kind: 'ssh-tunnel', declaredCapabilities: ['always-on', 'linux'] },
  ]

  it('never picks the companion itself: a linked host with the tags, else no capable host', () => {
    const linkedDevbox = companionFleet(entries, (h) => h === 'devbox', 1)
    const self = linkedDevbox.find((c) => c.host === '__cloudbox__')!
    expect(self.connection.connected).toBe(true)
    expect(self.capabilities?.tags ?? []).not.toContain('always-on')
    expect(pickFromFleet(linkedDevbox, ['always-on']).host).toBe('devbox')
    expect(pickFromFleet(linkedDevbox, ['linux'], { prefer: [{ host: '__cloudbox__', why: 'is where the caller runs' }] }).host).toBe('devbox')
    const nothingLinked = companionFleet(entries, () => false, 1)
    expect(() => pickFromFleet(nothingLinked, ['always-on'])).toThrow(HostSelectorError)
    try { pickFromFleet(nothingLinked, ['always-on']) } catch (err) {
      expect((err as HostSelectorError).code).toBe('no_capable_host')
      expect((err as HostSelectorError).outOfReach).not.toContain('Cloud (__cloudbox__)')
    }
  })
})
