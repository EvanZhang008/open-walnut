/**
 * Public relays (a service other people run) are used only by someone who picked them
 * (2026-12-26, docs/reference/host-network.md "Choosing the relay"). The real sync over a config
 * kept in memory, for each user it can meet: a new install, one upgraded while already linked
 * through public relays, one with a relay of its own, and one who gives that relay up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MAC = 'a'.repeat(64)
const BOX = 'b'.repeat(64)
const COMPANION_RELAY = 'https://relay.example.invalid'
type Doc = { net?: Record<string, unknown>; hosts?: Record<string, unknown> }
const h = vi.hoisted(() => ({
  doc: {} as { net?: Record<string, unknown>; hosts?: Record<string, unknown> },
  writes: 0,
  paired: false,
  running: null as string | null,
  links: [] as Array<Record<string, unknown>>,
  configs: [] as Array<{ to: 'mac' | 'box'; body: Record<string, unknown> }>,
}))

vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => structuredClone(h.doc) }))
vi.mock('../../../src/core/config-store.js', () => ({
  modifyConfigDoc: async (fn: (doc: Doc) => { write: boolean; result: unknown }) => {
    const doc = structuredClone(h.doc)
    const r = fn(doc)
    if (r.write) { h.doc = doc; h.writes += 1 }
    return r.result
  },
}))
vi.mock('../../../src/core/pairing-targets.js', () => ({
  getCloudPairingEndpointAsync: async () => (h.paired ? { origin: 'https://companion.example.invalid', token: 't' } : null),
}))
vi.mock('../../../src/integrations/cloud-bridge-config.js', () => ({ machineProofHeaders: async () => ({}) }))
vi.mock('../../../src/core/hosts/link.js', () => ({ link: async () => ({ hasCapability: () => true, send: async (cmd: string, body: Record<string, unknown>) => {
  if (cmd === 'net.identity') return { ok: true, endpointId: 'a'.repeat(64) }
  if (cmd === 'net.configure') h.configs.push({ to: 'mac', body })
  return { ok: true }
} }) }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  peekDaemonConnection: () => ({
    connected: true,
    hasCapability: () => true,
    send: async (cmd: string, body: Record<string, unknown>) => { if (cmd === 'net.configure') h.configs.push({ to: 'box', body }); return { ok: true } },
  }),
}))
vi.mock('../../../src/core/net/net-seen.js', () => ({
  machineLinks: async () => h.links, noteSeen: async () => {}, runningChoice: async () => h.running, waitForModes: async () => true,
}))
vi.mock('../../../src/core/net/net-rows.js', () => ({
  joinedOf: () => ({}), localMembers: () => [{ id: 'a'.repeat(64), name: 'Mac', role: 'mac' }, { id: 'b'.repeat(64), name: 'box', role: 'host' }],
  markRemoving: vi.fn(), netRows: () => [], removalsPending: async () => [], setJoined: vi.fn(), netHostname: (name: string) => name,
  reconcileHosts: async () => ({ added: [], removed: [] }),
}))
vi.mock('../../../src/core/net/net-local.js', () => ({ clearLeftovers: async () => {}, leftoverJoins: async () => [] }))
vi.mock('../../../src/core/net/net-where.js', () => ({ keepWhere: async () => {}, noteWhere: vi.fn(), withWhere: (members: unknown) => members }))

import { relayNow, resetNetForTest, retellNet, setRelay, syncNet } from '../../../src/core/net/net-mac.js'

const box = { box: { hostname: 'box.walnut-net.invalid', transport: 'net', endpoint: BOX, enabled: true } }
const modes = (to: 'mac' | 'box') => h.configs.filter((c) => c.to === to).map((c) => c.body.relayMode ?? 'own')

/** One sync, with every machine told. */
async function sync(opts?: { enable: boolean }) {
  h.configs = []
  const s = await syncNet(opts)
  expect(s.error).toBeNull()
  if (s.enabled) await vi.waitFor(() => { expect(modes('mac').length).toBeGreaterThan(0); expect(modes('box').length).toBeGreaterThan(0) })
  return s
}

beforeEach(() => {
  process.env.WALNUT_NET_ACTIVE = '1'
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
    members: [{ id: MAC, name: 'Mac', role: 'mac' }, { id: BOX, name: 'box', role: 'host' }], relays: [COMPANION_RELAY], relayRoots: [],
  }), { status: 200 }))
  h.doc = {}; h.writes = 0; h.paired = false; h.running = null; h.links = []; h.configs = []
})
afterEach(() => { resetNetForTest(); vi.unstubAllGlobals(); delete process.env.WALNUT_NET_ACTIVE })

describe('public relays only when picked', () => {
  it('a new install: turned on with no relay, still so after a restart; a pick turns them on everywhere', async () => {
    h.doc = { hosts: box }
    expect((await relayNow()).relay).toBe('none')
    await sync()
    expect(h.doc.net).toBeUndefined()

    await sync({ enable: true })
    expect(h.doc.net).toEqual({ enabled: true, relay: 'none' })
    // A restart reads the same config and never takes it for an older Walnut's.
    resetNetForTest()
    h.running = 'none'
    await sync()
    expect(new Set([...modes('mac'), ...modes('box')])).toEqual(new Set(['none']))

    h.configs = []
    await setRelay('public')
    await vi.waitFor(() => { expect(modes('mac')).toContain('public'); expect(modes('box')).toContain('public') })
    expect(h.doc.net).toEqual({ enabled: true, relay: 'public' })
  })

  it('upgraded while on public relays it never picked: stays on them, and turning the network on again changes nothing', async () => {
    h.doc = { net: { enabled: true }, hosts: box }
    h.running = 'public'
    expect((await relayNow()).relay).toBe('public')
    await sync()
    await sync({ enable: true })
    expect(new Set([...modes('mac'), ...modes('box')])).toEqual(new Set(['public']))
    expect((await relayNow()).relay).toBe('public')
    expect(h.writes).toBe(0)
  })

  it('its own relay: used as before, said in config once, and never public relays after it is given up', async () => {
    h.doc = { net: { enabled: true }, hosts: box }
    h.paired = true
    h.running = 'own'
    await sync()
    await sync()
    expect(new Set([...modes('mac'), ...modes('box')])).toEqual(new Set(['own']))
    expect(h.doc.net).toEqual({ enabled: true, relay: 'own' })
    expect(h.writes).toBe(1)

    h.paired = false
    await sync()
    expect(modes('mac')).toContain('none')
    expect(modes('mac')).not.toContain('public')
    expect(modes('box')).not.toContain('public')
  })

  it('a machine that needs a relay is not told No relay when the companion is given up, so pairing it again finds it', async () => {
    h.doc = { net: { enabled: true, relay: 'own' }, hosts: box }
    h.running = 'own'
    h.links = [{ host: 'box', name: 'The box', connected: true, path: 'relay', own: ['10.0.0.5:41000'] }]
    h.configs = []
    expect((await syncNet()).error).toBeNull()
    expect(modes('mac')).toEqual(['none'])
    expect(modes('box')).toEqual([])
    // Nor by any later push, linked directly by then or not; paired again, it is told as ever.
    expect((await syncNet()).error).toBeNull()
    expect((await retellNet()).missed).toEqual([{ host: 'box', why: expect.stringContaining('needs a relay') }])
    expect(modes('box')).toEqual([])
    h.paired = true
    await sync()
    expect(new Set([...modes('mac'), ...modes('box')])).toEqual(new Set(['own']))
    h.paired = false
    // One it reaches with no relay is told as before.
    resetNetForTest()
    h.links = [{ host: 'box', name: 'The box', connected: true, path: 'direct', at: '192.168.1.7:41000', own: ['192.168.1.7:41000'] }]
    await sync()
    expect(modes('box')).toContain('none')
  })

  it('a pick of public relays made before pairing a companion is still the user\'s after it is given up', async () => {
    h.doc = { net: { enabled: true, relay: 'public' }, hosts: box }
    h.paired = true
    expect((await sync()).relay).toBe('own')
    h.paired = false
    expect((await sync()).relay).toBe('public')
  })
})
