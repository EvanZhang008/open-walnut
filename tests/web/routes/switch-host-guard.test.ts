/**
 * While a leader switch runs from this home, the hosts it needs keep their links (routes/switch-host-guard.ts,
 * core/leader/switch/switch-host-needs.ts): the host it moves the main Walnut to and every host that keeps one of its
 * witnesses. An edit of such a host's row, turning it or its Walnut off and removing it answer 409 switch_needs_host
 * with the reason, and nothing is written; a row sent back as it is, and any other host, pass. With the experiment off,
 * no switch, or a switch that ended, nothing is refused. GET /api/leader-hosts names what the switch needs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-switch-host-guard'))

const h = vi.hoisted(() => ({ removed: [] as string[] }))
vi.mock('../../../src/core/net/net-mac.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/net/net-mac.js')>(),
  removeMachine: async (host: string) => { h.removed.push(host); return { ok: true } },
}))
vi.mock('../../../src/core/leader/switch/boot.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/leader/switch/boot.js')>(),
  currentLeaderPermit: () => ({ machine: 'machine-a', trial: false, runtime: { status: () => ({ state: 'leading', mayAct: true, remainingMs: 60_000 }), readWitnesses: async () => ({ sightings: [] }) } }),
}))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { getConfig, updateConfig, _resetWriteLockForTest } from '../../../src/core/config-manager.js'
import { configRouter } from '../../../src/web/routes/config.js'
import { hostServersRouter } from '../../../src/web/routes/host-servers.js'
import { hostsNetRouter } from '../../../src/web/routes/hosts-net.js'
import { leaderHostsRouter } from '../../../src/web/routes/leader-hosts.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { switchStateFile, type SwitchState } from '../../../src/core/leader/switch/flow.js'
import { resetCloudBoxStateForTest, setCloudBoxState } from '../../../src/core/hosts/cloud-box-host.js'
import { hostCutRefusal } from '../../../src/web/routes/switch-host-guard.js'

function app() {
  const a = express()
  a.use(express.json())
  // The device the auth middleware names, and the console mark of its record (middleware/auth.ts deviceName, deviceConsole).
  a.use((req, _res, next) => { const d = req.headers['x-test-device']; if (typeof d === 'string') (req as { deviceName?: string }).deviceName = d; const c = req.headers['x-test-console']; if (typeof c === 'string') (req as { deviceConsole?: string }).deviceConsole = c; next() })
  a.use('/api/config', configRouter)
  a.use('/api/host-servers', hostServersRouter)
  a.use('/api/hosts/net', hostsNetRouter)
  a.use('/api/leader-hosts', leaderHostsRouter)
  a.use(errorHandler)
  return a
}

const HOSTS = {
  'cloud-box': { hostname: 'cloud-box.example.net', enabled: true },
  'spare-box': { hostname: 'spare-box.example.net', enabled: true },
  'home-pc': { hostname: 'home-pc.example.net', enabled: true },
}
const SPARE_WORDS = 'spare-box waits for the switch to cloud-box to end: spare-box keeps witness 3, which the switch needs.'

function openSwitch(over: Partial<SwitchState> = {}) {
  const st: SwitchState = {
    id: '20261203T094500-abc123', from: 'machine-a', to: 'machine-b', sourceHome: WALNUT_HOME, targetHome: '/b/home', standbyDir: '/b/standby',
    reverseStandbyDir: '/a/standby', sourceVersion: '0.0.0', sourceWasRunning: true, step: 'handover',
    log: [{ step: 'preflight', at: '2026-12-03T09:45:00.000Z' }, { step: 'handover', at: '2026-12-03T09:45:20.000Z' }], startedAt: '2026-12-03T09:45:00.000Z', ...over,
  }
  fs.mkdirSync(path.dirname(switchStateFile(WALNUT_HOME)), { recursive: true })
  fs.writeFileSync(switchStateFile(WALNUT_HOME), JSON.stringify(st))
}

/** The Remote Hosts editor's write: a page's, so the section is written whole (a row left out is removed). */
const putHosts = (hosts: Record<string, unknown>) => request(app()).put('/api/config').set('sec-fetch-site', 'same-origin').send({ hosts })
const stored = async () => (await getConfig()).hosts as Record<string, { hostname?: string; enabled?: boolean }>

beforeEach(async () => {
  _resetWriteLockForTest()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  h.removed = []
  const root = path.join(WALNUT_HOME, 'switch')
  await updateConfig({
    experimental: { switchable_leader: true },
    hosts: structuredClone(HOSTS),
    standby: { dir: path.join(root, 'b-copy'), host: 'cloud-box' },
    leader_switch: {
      witnesses: [
        { id: 'w1', url: 'https://companion.example.net/leader-witness', key: 'a'.repeat(64) },
        { id: 'w2', host: 'cloud-box' },
        { id: 'w3', host: 'spare-box' },
      ],
      machines: [
        { id: 'machine-a', home: WALNUT_HOME, standby_dir: path.join(root, 'a-standby'), port: 4950 },
        { id: 'machine-b', home: path.join(root, 'b-home'), standby_dir: path.join(root, 'b-standby'), port: 4951, host_key: 'cloud-box' },
      ],
    },
  } as never)
})
afterEach(() => {
  resetCloudBoxStateForTest()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('a running switch keeps the links it needs', () => {
  it('no switch: any host may change, turn off or go', async () => {
    expect((await putHosts({ ...HOSTS, 'spare-box': { hostname: 'spare-2.example.net', enabled: false } })).status).toBe(200)
    expect((await stored())['spare-box']).toMatchObject({ hostname: 'spare-2.example.net', enabled: false })
    expect((await request(app()).delete('/api/hosts/net/machines/spare-box')).status).toBe(200)
    expect(h.removed).toEqual(['spare-box'])
    const facts = await request(app()).get('/api/leader-hosts')
    expect(facts.body.switchNeeds).toBeNull()
  })

  it('a host that keeps a witness: its edit, turning it off and removing it are refused with why, nothing written', async () => {
    openSwitch()
    for (const hosts of [
      { ...HOSTS, 'spare-box': { hostname: 'spare-2.example.net', enabled: true } },
      { ...HOSTS, 'spare-box': { hostname: 'spare-box.example.net', enabled: false } },
      { 'cloud-box': HOSTS['cloud-box'], 'home-pc': HOSTS['home-pc'] },
    ]) {
      const res = await putHosts(hosts)
      expect([res.status, res.body.code, res.body.field, res.body.error], JSON.stringify(hosts)).toEqual([409, 'switch_needs_host', 'hosts.spare-box', SPARE_WORDS])
    }
    expect((await stored())['spare-box']).toMatchObject({ hostname: 'spare-box.example.net', enabled: true })
    // An agent's write merges the rows it names: one that leaves spare-box out leaves it as it is.
    expect((await request(app()).put('/api/config').send({ hosts: { 'home-pc': HOSTS['home-pc'] } })).status).toBe(200)
    expect((await stored())['spare-box']).toMatchObject({ hostname: 'spare-box.example.net', enabled: true })
    const off = await request(app()).put('/api/host-servers/spare-box').send({ enabled: false })
    expect([off.status, off.body.code, off.body.error]).toEqual([409, 'switch_needs_host', SPARE_WORDS])
    const gone = await request(app()).delete('/api/hosts/net/machines/spare-box')
    expect([gone.status, gone.body.code]).toEqual([409, 'switch_needs_host'])
    expect(h.removed).toEqual([])
  })

  it('the old leader\'s window through its console turns a host\'s Walnut on or off as the person (option 1); a phone does not', async () => {
    const remote = { 'x-walnut-origin': 'remote-http' }
    const phone = await request(app()).put('/api/host-servers/home-pc').set({ ...remote, 'x-test-device': 'test-phone' }).send({ enabled: false })
    expect([phone.status, phone.body.code]).toEqual([403, 'person_at_this_machine'])
    const retryPhone = await request(app()).post('/api/host-servers/home-pc/retry').set({ ...remote, 'x-test-device': 'test-phone' }).send({})
    expect(retryPhone.status).toBe(403)
    // The console turns home-pc's Walnut off: written, as from this machine's own window.
    const atConsole = { ...remote, 'x-test-device': 'console-machine-a', 'x-test-console': 'machine-a' }
    const done = await request(app()).put('/api/host-servers/home-pc').set(atConsole).send({ enabled: false })
    expect(done.status).toBe(200)
    expect(((await stored())['home-pc'] as { server?: { enabled?: boolean } }).server?.enabled).toBe(false)
    // A device only named so (no mark in its record) is a device like any other.
    const named = await request(app()).put('/api/host-servers/home-pc').set({ ...remote, 'x-test-device': 'console-machine-a' }).send({ enabled: true })
    expect([named.status, named.body.code]).toEqual([403, 'person_at_this_machine'])
    // Past the person's check: the switch's own hold answers for a host it needs, the rest goes through.
    openSwitch()
    const held = await request(app()).put('/api/host-servers/spare-box').set({ ...remote, 'x-test-device': 'console-machine-a', 'x-test-console': 'machine-a' }).send({ enabled: false })
    expect([held.status, held.body.code]).toEqual([409, 'switch_needs_host'])
    const asSession = await request(app()).put('/api/host-servers/home-pc').set({ ...remote, 'x-test-device': 'console-machine-a', 'x-test-console': 'machine-a', 'x-walnut-caller-sid': 'sess-1' }).send({ enabled: false })
    expect(asSession.status).toBe(403)
  })

  it('the host the switch goes to is held too, with its own reason', async () => {
    openSwitch()
    const res = await putHosts({ ...HOSTS, 'cloud-box': { hostname: 'cloud-box.example.net', enabled: true, port: 2222 } })
    expect([res.status, res.body.field, res.body.error]).toEqual([409, 'hosts.cloud-box',
      'cloud-box waits for the switch to cloud-box to end: the switch is moving your main Walnut to cloud-box, and cloud-box keeps witness 2, which the switch needs.'])
  })

  it('the same rows sent back, another host changed, a host Walnut turned on: all pass', async () => {
    openSwitch()
    expect((await putHosts(structuredClone(HOSTS))).status).toBe(200)
    expect((await putHosts({ ...HOSTS, 'home-pc': { hostname: 'home-pc.example.net', enabled: false } })).status).toBe(200)
    expect((await stored())['home-pc']?.enabled).toBe(false)
    expect((await request(app()).delete('/api/hosts/net/machines/home-pc')).status).toBe(200)
    expect(h.removed).toEqual(['home-pc'])
    const on = await request(app()).put('/api/host-servers/spare-box').send({ enabled: true })
    expect(on.body.code).not.toBe('switch_needs_host')
  })

  it('GET /api/leader-hosts names each host the switch needs while it runs', async () => {
    openSwitch()
    const res = await request(app()).get('/api/leader-hosts')
    expect(res.body.section?.problem ?? null).toBeNull() // the settings parse: the needs come from them
    expect(res.body.switchNeeds).toEqual({ 'cloud-box': { target: true, witnesses: ['w2'] }, 'spare-box': { witnesses: ['w3'] } })
  })

  it('a switch that ended, or the experiment off, holds nothing', async () => {
    for (const step of ['done', 'rolled-back'] as const) {
      openSwitch({ step })
      expect((await putHosts({ ...HOSTS, 'spare-box': { hostname: `spare-${step}.example.net`, enabled: true } })).status, step).toBe(200)
    }
    openSwitch()
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect((await putHosts({ ...HOSTS, 'spare-box': { hostname: 'spare-off.example.net', enabled: false } })).status).toBe(200)
    expect((await request(app()).delete('/api/hosts/net/machines/spare-box')).status).toBe(200)
    expect(h.removed).toEqual(['spare-box'])
  })
  it('the paired companion\'s own row (getConfig adds it, no page writes it) is never needed: a page save passes', async () => {
    setCloudBoxState({ domain: 'companion.example.net', secure: true, capability: 'ok' } as never)
    expect(Object.keys((await getConfig()).hosts ?? {})).toContain('__cloudbox__')
    openSwitch()
    const facts = await request(app()).get('/api/leader-hosts')
    expect(Object.keys(facts.body.switchNeeds ?? {}).sort()).toEqual(['cloud-box', 'spare-box'])
    expect((await putHosts({ ...HOSTS, 'home-pc': { hostname: 'home-pc-2.example.net', enabled: true } })).status).toBe(200)
  })

  it('while the switch runs: a needed host\'s tunnel and the host network\'s relay wait too; revoking its door says to cancel first', async () => {
    openSwitch()
    const tunnel = await request(app()).put('/api/host-servers/spare-box').send({ expose: { enabled: false } })
    expect([tunnel.status, tunnel.body.code]).toEqual([409, 'switch_needs_host'])
    // Its Walnut started again (an update) and its tunnel restarted: both could cut the link.
    for (const p of ['/api/host-servers/spare-box/retry', '/api/host-servers/spare-box/expose/retry']) {
      const r = await request(app()).post(p).send({})
      expect([p, r.status, r.body.code, r.body.error]).toEqual([p, 409, 'switch_needs_host', SPARE_WORDS])
    }
    const relay = await request(app()).put('/api/hosts/net/relay').send({ relay: 'off' })
    expect([relay.status, relay.body.code, relay.body.field]).toEqual([409, 'switch_needs_host', 'relay'])
    expect((await hostCutRefusal('spare-box', { standby: false, then: 'Cancel the switch first (under its row) to revoke it now.' }))?.error)
      .toBe(`${SPARE_WORDS} Cancel the switch first (under its row) to revoke it now.`)
  })

  it('the standby copy\'s host: turning it or its Walnut off and removing it wait until the copy is stopped; an edit passes', async () => {
    const words = "cloud-box holds your standby copy: stop the standby copy first (cloud-box's Details, Stop...)."
    for (const hosts of [{ ...HOSTS, 'cloud-box': { hostname: 'cloud-box.example.net', enabled: false } }, { 'spare-box': HOSTS['spare-box'], 'home-pc': HOSTS['home-pc'] }]) {
      const res = await putHosts(hosts)
      expect([res.status, res.body.code, res.body.error]).toEqual([409, 'standby_host', words])
    }
    expect((await request(app()).put('/api/host-servers/cloud-box').send({ enabled: false })).body.code).toBe('standby_host')
    expect((await request(app()).delete('/api/hosts/net/machines/cloud-box')).body.code).toBe('standby_host')
    expect(h.removed).toEqual([])
    // Its address may change (outside a switch), its tunnel too, and a revoke of its door is never held by the copy.
    expect((await putHosts({ ...HOSTS, 'cloud-box': { hostname: 'cloud-box-2.example.net', enabled: true } })).status).toBe(200)
    expect(await hostCutRefusal('cloud-box', { standby: false })).toBeNull()
    // The copy stopped (no standby section): it goes as any host.
    await updateConfig({ standby: null } as never)
    expect((await request(app()).delete('/api/hosts/net/machines/cloud-box')).status).toBe(200)
  })
})

describe('this machine\'s own host row stays while leader_switch names this machine', () => {
  const OWN = 'home-pc'
  const WORDS = "home-pc is this machine's own row: the next main Walnut reaches this machine by it after a switch. It stays while leader_switch names this machine."

  /** This machine is machine-a, kept under the host row home-pc (its host_key), as the leading machine's config has it. */
  async function nameThisMachine(hostKey: string | null = OWN) {
    fs.mkdirSync(path.join(WALNUT_HOME, 'machine'), { recursive: true })
    fs.writeFileSync(path.join(WALNUT_HOME, 'machine', 'machine-id'), 'machine-a\n')
    vi.stubEnv('WALNUT_MACHINE_ID_FILE', path.join(WALNUT_HOME, 'machine', 'machine-id'))
    const cfg = await getConfig()
    const ls = structuredClone(cfg.leader_switch) as { machines: Array<Record<string, unknown>> }
    if (hostKey) ls.machines[0].host_key = hostKey
    await updateConfig({ leader_switch: ls } as never)
  }
  afterEach(() => { vi.unstubAllEnvs() })

  it('removing it, or turning it off, is refused with its words and nothing is written', async () => {
    await nameThisMachine()
    for (const hosts of [
      { 'cloud-box': HOSTS['cloud-box'], 'spare-box': HOSTS['spare-box'] },
      { ...HOSTS, [OWN]: { hostname: 'home-pc.example.net', enabled: false } },
    ]) {
      const res = await putHosts(hosts)
      expect([res.status, res.body.code, res.body.field, res.body.error], JSON.stringify(hosts)).toEqual([409, 'own_host_row', `hosts.${OWN}`, WORDS])
    }
    expect(Object.keys(await stored()).sort()).toEqual(['cloud-box', 'home-pc', 'spare-box'])
    expect((await stored())[OWN].enabled).toBe(true)
  })

  it('its label names it in the words', async () => {
    await updateConfig({ hosts: { ...structuredClone(HOSTS), [OWN]: { hostname: 'home-pc.example.net', enabled: true, label: 'Desk PC' } } } as never)
    await nameThisMachine()
    const res = await putHosts({ 'cloud-box': HOSTS['cloud-box'], 'spare-box': HOSTS['spare-box'] })
    expect([res.status, res.body.error]).toEqual([409, WORDS.replace('home-pc is', 'Desk PC is')])
  })

  it('a machine with no host_key is kept under its id', async () => {
    await updateConfig({ hosts: { ...structuredClone(HOSTS), 'machine-a': { hostname: 'a.example.net', enabled: true } } } as never)
    await nameThisMachine(null)
    const res = await putHosts({ ...HOSTS })
    expect([res.status, res.body.code, res.body.field]).toEqual([409, 'own_host_row', 'hosts.machine-a'])
  })

  it('its hostname, user and port may be edited, and a row sent back as it is passes', async () => {
    await nameThisMachine()
    const edited = await putHosts({ ...HOSTS, [OWN]: { hostname: 'home-pc-2.example.net', user: 'sam', port: 2222, enabled: true } })
    expect(edited.status).toBe(200)
    expect((await stored())[OWN]).toMatchObject({ hostname: 'home-pc-2.example.net', enabled: true })
    expect((await putHosts({ ...(await stored()) })).status).toBe(200)
  })

  it('an agent\'s merging write that drops the row (null) is refused too; a row already off may stay off', async () => {
    await nameThisMachine()
    const merged = await request(app()).put('/api/config').send({ hosts: { [OWN]: null } })
    expect([merged.status, merged.body.code]).toEqual([409, 'own_host_row'])
    expect(Object.keys(await stored())).toContain(OWN)
    await updateConfig({ hosts: { ...structuredClone(HOSTS), [OWN]: { hostname: 'home-pc.example.net', enabled: false } } } as never)
    expect((await putHosts({ ...HOSTS, [OWN]: { hostname: 'home-pc.example.net', enabled: false } })).status).toBe(200)
  })

  it('a row of another machine is still removable, and turning one off passes', async () => {
    await nameThisMachine()
    expect((await putHosts({ 'cloud-box': HOSTS['cloud-box'], [OWN]: HOSTS[OWN] })).status).toBe(200)
    expect((await putHosts({ 'cloud-box': HOSTS['cloud-box'], [OWN]: HOSTS[OWN], 'spare-box': { hostname: 'spare-box.example.net', enabled: false } })).status).toBe(200)
  })

  it('the host network\'s Remove of that row is refused too', async () => {
    await nameThisMachine()
    const own = await request(app()).delete(`/api/hosts/net/machines/${OWN}`)
    expect([own.status, own.body.code, own.body.field, own.body.error]).toEqual([409, 'own_host_row', `hosts.${OWN}`, WORDS])
    expect((await request(app()).delete('/api/hosts/net/machines/spare-box')).status).toBe(200)
    expect(h.removed).toEqual(['spare-box'])
  })

  it('nothing changes with the experiment off, or when leader_switch does not name this machine', async () => {
    await nameThisMachine()
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect((await putHosts({ 'cloud-box': HOSTS['cloud-box'], 'spare-box': HOSTS['spare-box'] })).status).toBe(200)
    await updateConfig({ experimental: { switchable_leader: true }, hosts: structuredClone(HOSTS) } as never)
    fs.writeFileSync(path.join(WALNUT_HOME, 'machine', 'machine-id'), 'machine-z\n')
    expect((await putHosts({ 'cloud-box': HOSTS['cloud-box'], 'spare-box': HOSTS['spare-box'] })).status).toBe(200)
  })
})

