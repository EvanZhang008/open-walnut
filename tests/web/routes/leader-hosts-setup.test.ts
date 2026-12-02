/**
 * /api/leader-hosts/setup (src/web/routes/leader-hosts-setup.ts): not there with the experiment off; a paired device
 * reads only; a session on this machine may check, but only the person at this computer saves (the witnesses decide
 * who may write, as PUT /api/config's leader_switch rule); a save writes both sections into config.yaml once, and the
 * page's facts then carry its record; the restart, the witnesses' setup and the copy's Retry each refuse with a code
 * when they have nothing to do; the undo, only the person's, only while no witness was set up. The host facts are
 * stand-ins (setup-facts.ts productionSetupDeps); the writes are real (writeSetupSections, removeSetupSections).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-hosts-setup-route'))

vi.mock('../../../src/core/leader/switch/setup-facts.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/leader/switch/setup-facts.js')>()
  const { WALNUT_HOME } = await import('../../../src/constants.js')
  const { readHomeConfigRaw } = await import('../../../src/core/leader/switch/settings.js')
  return {
    ...real,
    productionSetupDeps: async () => ({
      home: WALNUT_HOME, now: () => Date.now(), me: () => 'mac-1', port: () => 3456, hereStandbyDir: () => path.join(WALNUT_HOME, '..', 'standby-here'),
      placeFacts: async () => ({
        me: 'mac-1',
        hosts: [
          { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true },
          { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: true },
        ],
        companion: { url: 'https://box.example.test/leader-witness' },
      }),
      hostHome: async () => '/home/me', hostFree: () => ({ freeBytes: 100e9, at: 1 }), homeBytes: async () => 1e9,
      hostWalnut: async () => ({ version: '0.0.0' }), ourVersion: () => '0.0.0', launcher: () => ['walnut'], linkUp: () => true,
      readWitnesses: async (ws: Array<{ id: string }>) => ws.map((w) => ({ id: w.id, seen: 'absent' as const })),
      configState: () => { const raw = readHomeConfigRaw(WALNUT_HOME); return { flag: true, hasSwitch: raw.leader_switch != null, hasStandby: raw.standby != null } },
      writeSections: real.writeSetupSections,
      startCopy: async () => {},
      leads: () => true,
    }),
  }
})

import express from 'express'
import request from 'supertest'
import YAML from 'yaml'
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { leaderHostsRouter } from '../../../src/web/routes/leader-hosts.js'
import { setRestartHandler } from '../../../src/core/self-update/live-update.js'
import { stopSetupFollow } from '../../../src/core/leader/switch/setup-follow.js'
import { readSetupRecord, writeSetupRecord } from '../../../src/core/leader/switch/setup-record.js'

function app() {
  const a = express()
  a.use(express.json())
  a.use('/api/leader-hosts', leaderHostsRouter)
  return a
}
const PHONE = { 'x-walnut-origin': 'remote-http' }
const SESSION = { 'x-walnut-caller-sid': 'sess-1' }
const BODY = { host: 'cloud-box', witnesses: ['host:cloud-box', 'companion', 'host:spare-box'] }
const POSTS = ['/check', '', '/restart', '/witnesses', '/copy', '/undo']

beforeEach(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { switchable_leader: true }, hosts: { 'cloud-box': { hostname: 'cloud-box.example.net' }, 'spare-box': { hostname: 'spare-box.example.net' } } } as never)
})
afterEach(() => {
  setRestartHandler(null)
  stopSetupFollow()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('/api/leader-hosts/setup', () => {
  it('with the experiment off every route is not there, and nothing is written', async () => {
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    for (const p of POSTS) expect((await request(app()).post(`/api/leader-hosts/setup${p}`).send(BODY)).status, p).toBe(404)
    expect(YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).leader_switch).toBeUndefined()
  })

  it('a paired device reads only: 403 on every route', async () => {
    for (const p of POSTS) {
      const r = await request(app()).post(`/api/leader-hosts/setup${p}`).set(PHONE).send(BODY)
      expect(r.status, p).toBe(403)
      expect(r.body.code, p).toBe('not_on_this_machine')
    }
  })

  it('a session on this machine checks, but only the person saves', async () => {
    const c = await request(app()).post('/api/leader-hosts/setup/check').set(SESSION).send(BODY)
    expect(c.status).toBe(200)
    expect(c.body.check.ready).toBe(true)
    const s = await request(app()).post('/api/leader-hosts/setup').set(SESSION).send(BODY)
    expect(s.status).toBe(403)
    expect(s.body.code).toBe('person_at_this_machine')
    expect(YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).leader_switch).toBeUndefined()
  })

  it('the person saves once: both sections in config.yaml, the record in the page\'s facts, a second save refused', async () => {
    const before = await request(app()).get('/api/leader-hosts')
    expect(before.body.setup.record).toBeNull()
    expect(before.body.setup.places.length).toBeGreaterThan(0)
    const s = await request(app()).post('/api/leader-hosts/setup').send(BODY)
    expect(s.status).toBe(200)
    expect(s.body.record).toMatchObject({ host: 'cloud-box', machine: 'm-cloud' })
    const cfg = YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8'))
    expect(cfg.standby).toMatchObject({ host: 'cloud-box', dir: '/home/me/.open-walnut-standby' })
    expect(cfg.leader_switch.witnesses.map((w: { id: string }) => w.id)).toEqual(['w1', 'w2', 'w3'])
    expect(cfg.leader_switch.witnesses.some((w: { key?: string }) => w.key)).toBe(false)
    const after = await request(app()).get('/api/leader-hosts')
    expect(after.body.setup).toMatchObject({ record: { host: 'cloud-box', initRunning: false }, permitLoaded: false })
    expect(after.body.setup.places).toBeUndefined()
    const again = await request(app()).post('/api/leader-hosts/setup').send(BODY)
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('already_set_up')
  })

  it('a pick that is not ready is refused with the check, and nothing is written', async () => {
    const r = await request(app()).post('/api/leader-hosts/setup').send({ host: 'cloud-box', witnesses: ['companion', 'host:spare-box', 'host:spare-box'] })
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('not_ready')
    expect(r.body.check.problems).toContain('spare-box is picked twice')
    expect(YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).standby).toBeUndefined()
    expect((await request(app()).post('/api/leader-hosts/setup/check').send({ host: 'nope', witnesses: BODY.witnesses })).status).toBe(404)
    expect((await request(app()).post('/api/leader-hosts/setup/check').send({ host: 'cloud-box' })).status).toBe(400)
  })

  it('the restart: nothing to restart for, then no way to restart, then a restart through the server\'s own handler', async () => {
    expect((await request(app()).post('/api/leader-hosts/setup/restart')).body.code).toBe('no_setup')
    await request(app()).post('/api/leader-hosts/setup').send(BODY)
    const none = await request(app()).post('/api/leader-hosts/setup/restart')
    expect(none.status).toBe(409)
    expect(none.body.code).toBe('no_restart')
    const handler = vi.fn()
    setRestartHandler(handler)
    expect((await request(app()).get('/api/leader-hosts')).body.setup.canRestart).toBe(true)
    const r = await request(app()).post('/api/leader-hosts/setup/restart').set(SESSION)
    expect(r.status).toBe(202)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1), { timeout: 4_000 })
  })

  it('the witnesses\' setup waits for the restart; the copy\'s Retry needs a copy running', async () => {
    await request(app()).post('/api/leader-hosts/setup').send(BODY)
    const w = await request(app()).post('/api/leader-hosts/setup/witnesses')
    expect(w.status).toBe(409)
    expect(w.body.code).toBe('restart_first')
    const c = await request(app()).post('/api/leader-hosts/setup/copy')
    expect(c.status).toBe(409)
    expect(c.body.code).toBe('no_copy')
  })

  it('the undo: only the person; nothing to undo; both sections and the record gone, the setup offered again', async () => {
    expect((await request(app()).post('/api/leader-hosts/setup/undo')).body.code).toBe('no_setup')
    await request(app()).post('/api/leader-hosts/setup').send(BODY)
    const s = await request(app()).post('/api/leader-hosts/setup/undo').set(SESSION)
    expect(s.status).toBe(403)
    expect(s.body.code).toBe('person_at_this_machine')
    const u = await request(app()).post('/api/leader-hosts/setup/undo')
    expect(u.status).toBe(200)
    expect(u.body).toEqual({ undone: true, restart: 'none' })
    const cfg = YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8'))
    expect(cfg.standby).toBeUndefined()
    expect(cfg.leader_switch).toBeUndefined()
    expect(cfg.hosts['cloud-box']).toBeTruthy()
    expect(readSetupRecord(WALNUT_HOME)).toBeNull()
    const page = (await request(app()).get('/api/leader-hosts')).body
    expect(page.setup.record).toBeNull()
    expect(page.setup.places.length).toBeGreaterThan(0)
    expect((await request(app()).post('/api/leader-hosts/setup').send(BODY)).status).toBe(200)
  })

  it('the undo is refused once a witness was set up, and changes nothing', async () => {
    await request(app()).post('/api/leader-hosts/setup').send(BODY)
    writeSetupRecord(WALNUT_HOME, { ...readSetupRecord(WALNUT_HOME)!, init: { at: 1, ok: false, results: [{ witness: 'w2', ok: true, made: true }] } })
    const u = await request(app()).post('/api/leader-hosts/setup/undo')
    expect(u.status).toBe(409)
    expect(u.body.code).toBe('witnesses_set_up')
    expect(YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).leader_switch).toBeTruthy()
  })

  it('a record with no sections beside it (a save cut short) is not shown, and the setup is offered', async () => {
    writeSetupRecord(WALNUT_HOME, { v: 1, host: 'cloud-box', machine: 'm-cloud', savedAt: 1, witnesses: [] })
    const page = (await request(app()).get('/api/leader-hosts')).body
    expect(page.setup.record).toBeNull()
    expect(page.setup.places.length).toBeGreaterThan(0)
    expect((await request(app()).post('/api/leader-hosts/setup').send(BODY)).status).toBe(200)
    expect(readSetupRecord(WALNUT_HOME)?.witnesses).toHaveLength(3)
  })

  it('sections typed in meanwhile are never merged into: the save is refused under the config\'s lock', async () => {
    const real = await vi.importActual<typeof import('../../../src/core/leader/switch/setup-facts.js')>('../../../src/core/leader/switch/setup-facts.js')
    await updateConfig({ standby: { host: 'spare-box', dir: '/elsewhere' } } as never)
    expect(await real.writeSetupSections({ standby: { host: 'cloud-box' }, leader_switch: { witnesses: [] } } as never)).toBe(false)
    expect(YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).standby).toEqual({ host: 'spare-box', dir: '/elsewhere' })
  })
})
