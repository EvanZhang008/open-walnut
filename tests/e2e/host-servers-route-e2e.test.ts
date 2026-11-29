/**
 * /api/host-servers and the config write, on a real server
 * (docs/plan/walnut-servers-everywhere.md, "A server on a host"): who may turn a
 * host's Walnut on, what lands in config.yaml, and that the Remote Hosts editor,
 * which sends the whole hosts map without it, never turns one off.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import fs from 'node:fs/promises'
import net from 'node:net'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getConfig, updateConfig } from '../../src/core/config-manager.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { CLOUD_BOX_HOST_ALIAS, setCloudBoxState } from '../../src/core/hosts/cloud-box-host.js'

let server: HttpServer
let port: number

const SESSION = { 'content-type': 'application/json', 'x-walnut-caller-sid': 'sess-1' }
const PERSON = { 'content-type': 'application/json' }
// The copies choice the route reports with defaults filled in (no `copies` in the config yet).
/** Every kind on, the same defaults for every replica. */
const DEFAULT_COPIES = { sessions: true, requests: true, boards: true, inbox: true, inbox_bodies: true, routines: true, conversations: true, prefs: true, config: true, personas: true, conversation_bodies: true }

function api(pathname: string, init?: RequestInit) {
  return fetch(`http://localhost:${port}${pathname}`, init)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as net.AddressInfo).port
  // Off as a host, so nothing dials it.
  await updateConfig({ hosts: { devbox: { hostname: 'devbox.invalid', label: 'Dev box', enabled: false } } })
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a host\'s Walnut, as a setting', () => {
  it('lists every host, off', async () => {
    const res = await api('/api/host-servers')
    expect(res.status).toBe(200)
    const body = await res.json() as { hosts: Array<Record<string, any>>; providers: unknown[] }
    expect(body.hosts).toEqual([expect.objectContaining({
      hostKey: 'devbox', label: 'Dev box',
      // Off as a host, so off by default too (follower-default.ts); never set by the person.
      settings: { enabled: false, chosenBy: 'default', expose: { enabled: false, provider: null, options: {} }, copies: DEFAULT_COPIES },
    })])
    expect(Array.isArray(body.providers)).toBe(true)
  })

  it('a session may not turn one on, here or through the config write; its Retry changes nothing', async () => {
    expect((await api('/api/host-servers/devbox', { method: 'PUT', headers: SESSION, body: JSON.stringify({ enabled: true }) })).status).toBe(403)
    // Retry redoes only what the person set up, so a session on this machine may press it (2026-10-27).
    const retry = await api('/api/host-servers/devbox/retry', { method: 'POST', headers: SESSION })
    expect(retry.status).toBe(200)
    expect(((await retry.json()) as { host: { settings: { enabled: boolean } } }).host.settings.enabled).toBe(false)
    // A session on another host is not at this machine: still refused.
    expect((await api('/api/host-servers/devbox/retry', { method: 'POST', headers: { ...SESSION, 'x-walnut-origin': 'host:devbox' } })).status).toBe(403)
    const viaConfig = await api('/api/config', {
      method: 'PUT', headers: SESSION,
      body: JSON.stringify({ hosts: { devbox: { hostname: 'devbox.invalid', enabled: false, server: { enabled: true } } } }),
    })
    expect(viaConfig.status).toBe(403)
    expect((await getConfig()).hosts?.devbox?.server).toBeUndefined()
  })

  it('the person at this machine turns it on, with a tunnel; it waits for the host', async () => {
    const changed: unknown[] = []
    bus.subscribe('test-host-servers-config', (event) => { changed.push(event.data) }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
    const res = await api('/api/host-servers/devbox', {
      method: 'PUT', headers: PERSON,
      body: JSON.stringify({ enabled: true, expose: { enabled: true, provider: 'mytunnel', options: { name: 'devbox' } } }),
    })
    expect(res.status).toBe(200)
    const { host } = await res.json() as { host: Record<string, any> }
    expect(host.settings).toEqual({ enabled: true, chosenBy: 'user', expose: { enabled: true, provider: 'mytunnel', options: { name: 'devbox' } }, copies: DEFAULT_COPIES })
    expect((await getConfig()).hosts?.devbox?.server).toEqual({ enabled: true, expose: { enabled: true, provider: 'mytunnel', options: { name: 'devbox' } } })
    // Settings (and the Remote Hosts card) re-read the config on this.
    bus.unsubscribe('test-host-servers-config')
    expect(changed).toEqual([expect.objectContaining({ config: expect.objectContaining({ hosts: expect.objectContaining({ devbox: expect.objectContaining({ server: expect.objectContaining({ enabled: true }) }) }) }) })])
    const view = await (async () => {
      for (let i = 0; i < 50; i++) {
        const h = ((await (await api('/api/host-servers')).json()) as { hosts: Array<Record<string, any>> }).hosts[0]!
        if (h.view?.phase === 'waiting-for-host') return h.view
        await new Promise((r) => setTimeout(r, 100))
      }
      return null
    })()
    expect(view).toMatchObject({ enabled: true, phase: 'waiting-for-host' })
    // A change of one field keeps the rest.
    await api('/api/host-servers/devbox', { method: 'PUT', headers: PERSON, body: JSON.stringify({ expose: { enabled: false } }) })
    expect((await getConfig()).hosts?.devbox?.server).toEqual({ enabled: true, expose: { enabled: false, provider: 'mytunnel', options: { name: 'devbox' } } })
  })

  it('the Remote Hosts editor sending the hosts map without it keeps it, from the person and from a session', async () => {
    const before = (await getConfig()).hosts?.devbox?.server
    const map = { devbox: { hostname: 'devbox.invalid', label: 'Dev box 2', enabled: false } }
    expect((await api('/api/config', { method: 'PUT', headers: PERSON, body: JSON.stringify({ hosts: map }) })).status).toBe(200)
    expect((await getConfig()).hosts?.devbox).toMatchObject({ label: 'Dev box 2', server: before })
    expect((await api('/api/config', { method: 'PUT', headers: SESSION, body: JSON.stringify({ hosts: { ...map, devbox: { ...map.devbox, label: 'Dev box 3' } } }) })).status).toBe(200)
    expect((await getConfig()).hosts?.devbox).toMatchObject({ label: 'Dev box 3', server: before })
  })

  it('says what is wrong with a bad change', async () => {
    const put = (body: unknown) => api('/api/host-servers/devbox', { method: 'PUT', headers: PERSON, body: JSON.stringify(body) })
    expect((await put({ enabled: 'yes' })).status).toBe(400)
    expect((await put({ expose: { provider: 'Not An Id' } })).status).toBe(400)
    expect((await put({ expose: { options: { name: 'x'.repeat(201) } } })).status).toBe(400)
    expect((await api('/api/host-servers/nohost', { method: 'PUT', headers: PERSON, body: '{}' })).status).toBe(404)
  })

  it('saves the copied kinds; the inbox turned off turns its letter bodies off too', async () => {
    const put = (body: unknown) => api('/api/host-servers/devbox', { method: 'PUT', headers: PERSON, body: JSON.stringify(body) })
    expect((await put({ copies: { inbox_bodies: 'yes' } })).status).toBe(400)
    expect((await put({ copies: { letters: true } })).status).toBe(400)
    expect((await put({ copies: { inbox_bodies: true } })).status).toBe(200)
    expect((await getConfig()).hosts?.devbox?.server).toMatchObject({ copies: { inbox_bodies: true } })
    const off = await put({ copies: { inbox: false } })
    expect(((await off.json()) as { host: { settings: { copies: unknown } } }).host.settings.copies).toEqual({ ...DEFAULT_COPIES, inbox: false, inbox_bodies: false })
    expect(((await getConfig()).hosts?.devbox?.server as { copies?: unknown })?.copies).toEqual({ inbox_bodies: false, inbox: false })
    // On again: the bodies stay off until chosen again.
    const on = await put({ copies: { inbox: true } })
    expect(((await on.json()) as { host: { settings: { copies: unknown } } }).host.settings.copies).toEqual({ ...DEFAULT_COPIES, inbox_bodies: false })
  })

  it('a copies change of the wrong shape is a 400 that writes nothing; a good one merges with the stored choice', async () => {
    const put = (body: unknown) => api('/api/host-servers/devbox', { method: 'PUT', headers: PERSON, body: JSON.stringify(body) })
    const stored = async () => ((await getConfig()).hosts?.devbox?.server as { copies?: Record<string, boolean> } | undefined)?.copies
    const before = await stored()
    expect(before).toEqual({ inbox_bodies: false, inbox: true })
    for (const copies of [null, [], [true], 'sessions', 7, true, { sessions: null }, { sessions: 1 }, { sessions: 'false' }]) {
      const res = await put({ copies })
      const error = ((await res.json()) as { error?: string }).error
      expect([JSON.stringify(copies), res.status, error]).toEqual([JSON.stringify(copies), 400, 'copies names only sessions, requests, boards, inbox, inbox_bodies, routines, conversations, prefs, config, personas, conversation_bodies, each true or false'])
    }
    // A bad choice beside a good field writes neither.
    expect((await put({ enabled: false, copies: [] })).status).toBe(400)
    expect(await stored()).toEqual(before)
    expect((await getConfig()).hosts?.devbox?.server).toMatchObject({ enabled: true })
    // One kind per change: each keeps the choices stored before it.
    expect((await put({ copies: { sessions: false } })).status).toBe(200)
    const res = await put({ copies: { boards: false } })
    expect(res.status).toBe(200)
    expect(await stored()).toEqual({ ...before, sessions: false, boards: false })
    expect(((await res.json()) as { host: { settings: { copies: unknown } } }).host.settings.copies)
      .toEqual({ ...DEFAULT_COPIES, inbox_bodies: false, sessions: false, boards: false })
    // A change of another field, or an empty choice, keeps the stored one.
    expect((await put({ expose: { enabled: false } })).status).toBe(200)
    expect((await put({ copies: {} })).status).toBe(200)
    expect(await stored()).toEqual({ ...before, sessions: false, boards: false })
    // Back on: stored as chosen, reported with the defaults filled in.
    expect((await put({ copies: { sessions: true, boards: true } })).status).toBe(200)
    expect(await stored()).toEqual({ ...before, sessions: true, boards: true })
  })

  // The one feature the cloud box leaves out, on purpose: the companion is a Walnut server itself.
  it('the cloud box: left out of the list, and asked for by name, says why in a sentence instead of a 404', async () => {
    setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'ready', checkedAt: null })
    try {
      expect(Object.keys((await getConfig()).hosts ?? {})).toContain(CLOUD_BOX_HOST_ALIAS)
      const list = (await (await api('/api/host-servers')).json()) as { hosts: Array<{ hostKey: string }> }
      expect(list.hosts.map((h) => h.hostKey)).toEqual(['devbox'])
      const why = 'Cloud is a Walnut server itself (the cloud companion), so no host server of this Mac runs there.'
      for (const [method, route, body] of [
        ['PUT', `/api/host-servers/${CLOUD_BOX_HOST_ALIAS}`, JSON.stringify({ enabled: true })],
        ['POST', `/api/host-servers/${CLOUD_BOX_HOST_ALIAS}/retry`, undefined],
        ['POST', `/api/host-servers/${CLOUD_BOX_HOST_ALIAS}/expose/retry`, undefined],
      ] as const) {
        const res = await api(route, { method, headers: PERSON, ...(body ? { body } : {}) })
        expect(res.status, route).toBe(409)
        expect(await res.json(), route).toEqual({ error: why, code: 'cloud_box_is_a_walnut_server' })
      }
      expect((await api('/api/host-servers/no-such-box/retry', { method: 'POST', headers: PERSON })).status).toBe(404)
    } finally {
      setCloudBoxState(null)
    }
  })

  it('turning it off writes it off', async () => {
    expect((await api('/api/host-servers/devbox', { method: 'PUT', headers: PERSON, body: JSON.stringify({ enabled: false }) })).status).toBe(200)
    expect((await getConfig()).hosts?.devbox?.server).toMatchObject({ enabled: false })
  })

  it('a host removed from config.yaml while its server is on is torn down', async () => {
    await api('/api/host-servers/devbox', { method: 'PUT', headers: PERSON, body: JSON.stringify({ enabled: true }) })
    const phase = async () => ((await (await api('/api/host-servers')).json()) as { hosts: Array<{ hostKey: string }> }).hosts
    await expect.poll(async () => (await import('../../src/core/host-server/index.js')).getHostServerManager()?.view('devbox').phase, { timeout: 5_000 }).toBe('waiting-for-host')
    // The person removes it in the Remote Hosts editor: the whole map, without it. Only a page
    // removes an entry by leaving it out (core/config-section-write.ts), so this write carries
    // what the Settings page sends (web/src/api/config.ts).
    const page = { ...PERSON, origin: `http://localhost:${port}`, 'sec-fetch-mode': 'cors', 'x-walnut-config-write': 'merge' }
    expect((await api('/api/config', { method: 'PUT', headers: page, body: JSON.stringify({ hosts: {} }) })).status).toBe(200)
    expect(await phase()).toEqual([])
    await expect.poll(async () => (await import('../../src/core/host-server/index.js')).getHostServerManager()?.view('devbox').phase, { timeout: 5_000 }).toBe('off')
  })
})
