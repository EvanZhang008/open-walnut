/**
 * POST /api/leader-hosts/setup/stop (routes/leader-hosts-setup.ts, core/leader/switch/standby-stop.ts): 404 with the
 * experiment off; a caller off this machine reads only and a session is refused (the person's, as the undo); no
 * standby copy 409. The takeover on is turned off in config.yaml first; a read back of the standby's watch that does
 * not show `off` after that answers 409 standby_unconfirmed and stops nothing; one that does removes `standby` from
 * config.yaml, and GET /api/leader-hosts says it stopped. POST /setup/takeover-off turns the takeover alone off with
 * the same read back (409 takeover_unconfirmed until it shows `off`; the copies run on). The witnesses' notes are a
 * stand-in (switch-notes.ts): their real read is the rehearsal's.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-hosts-standby-stop'))

const h = vi.hoisted(() => ({ notes: null as null | Array<{ step: string; at: string }>, reads: 0 }))
vi.mock('../../../src/core/leader/switch/switch-notes.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/leader/switch/switch-notes.js')>(),
  notesAccessOf: async () => ({ places: [], here: { machineId: 'machine-a', root: '/x' }, walnutId: 'wal-1' }),
  readSwitchNotes: async () => {
    h.reads++
    return new Map((h.notes ?? []).map((n) => [ 'machine-b', { switchId: 'watch', machine: 'machine-b', ...n } ]))
  },
}))

import express from 'express'
import request from 'supertest'
import YAML from 'yaml'
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig, _resetWriteLockForTest } from '../../../src/core/config-manager.js'
import { leaderHostsRouter } from '../../../src/web/routes/leader-hosts.js'
import { resetStandbyStopForTests } from '../../../src/core/leader/switch/standby-stop.js'

function app() {
  const a = express()
  a.use(express.json())
  // The device the auth middleware names, and the console mark of its record (middleware/auth.ts deviceName, deviceConsole).
  a.use((req, _res, next) => { const d = req.headers['x-test-device']; if (typeof d === 'string') (req as { deviceName?: string }).deviceName = d; const c = req.headers['x-test-console']; if (typeof c === 'string') (req as { deviceConsole?: string }).deviceConsole = c; next() })
  a.use('/api/leader-hosts', leaderHostsRouter)
  return a
}
const PHONE = { 'x-walnut-origin': 'remote-http' }
const SESSION = { 'x-walnut-caller-sid': 'sess-1' }
const stop = (headers: Record<string, string> = {}, body: Record<string, unknown> = {}) => request(app()).post('/api/leader-hosts/setup/stop').set(headers).send(body)
const takeoverOff = (headers: Record<string, string> = {}, body: Record<string, unknown> = {}) => request(app()).post('/api/leader-hosts/setup/takeover-off').set(headers).send(body)
const TAKEOVER_ON = { enabled: true, after_s: 600, max_behind_s: 300 }
const stored = () => YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')) as Record<string, any>
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

beforeEach(async () => {
  _resetWriteLockForTest()
  resetStandbyStopForTests()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  h.notes = [{ step: 'off', at: ago(60_000) }]
  h.reads = 0
  const root = path.join(WALNUT_HOME, 'switch')
  await updateConfig({
    experimental: { switchable_leader: true },
    hosts: { 'cloud-box': { hostname: 'cloud-box.example.net' } },
    standby: { dir: path.join(root, 'b-copy'), host: 'cloud-box' },
    leader_switch: {
      witnesses: [{ id: 'w1', url: 'https://companion.example.net/leader-witness', key: 'a'.repeat(64) }, { id: 'w2', host: 'cloud-box' }, { id: 'w3', machine: 'machine-a' }],
      machines: [
        { id: 'machine-a', home: WALNUT_HOME, standby_dir: path.join(root, 'a-standby'), port: 4950 },
        { id: 'machine-b', home: path.join(root, 'b-home'), standby_dir: path.join(root, 'b-standby'), port: 4951, host_key: 'cloud-box' },
      ],
    },
  } as never)
})
afterEach(() => { fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

describe('POST /api/leader-hosts/setup/stop', () => {
  it('not there with the experiment off; a phone and a session are refused; nothing is read or written', async () => {
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect((await stop()).status).toBe(404)
    await updateConfig({ experimental: { switchable_leader: true } } as never)
    expect([(await stop(PHONE)).status, (await stop(PHONE)).body.code]).toEqual([403, 'not_on_this_machine'])
    expect([(await stop(SESSION)).status, (await stop(SESSION)).body.code]).toEqual([403, 'person_at_this_machine'])
    expect(h.reads).toBe(0)
    expect(stored().standby?.host).toBe('cloud-box')
  })

  it('a watch that may take over: 409 standby_unconfirmed with why, the copy kept', async () => {
    h.notes = [{ step: 'watching', at: ago(10_000) }]
    const r = await stop()
    expect([r.status, r.body.code, r.body.readBack, r.body.stopped]).toEqual([409, 'standby_unconfirmed', 'active', false])
    expect(r.body.error).toBe("Not stopped: cloud-box has not confirmed it won't take over (at its last check, cloud-box's watch still watches to take over). The copy still runs.")
    expect(stored().standby?.host).toBe('cloud-box')
  })

  it('a stop confirmed for another host than the one keeping the copy: 409 standby_moved, nothing read or written', async () => {
    await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: { enabled: true, after_s: 600, max_behind_s: 300 } } } as never)
    const r = await stop({}, { host: 'spare-box' })
    expect([r.status, r.body.code]).toEqual([409, 'standby_moved'])
    expect(r.body.error).toBe('The standby copy is kept on cloud-box now, not spare-box: nothing was done. Read the page again.')
    expect(h.reads).toBe(0)
    expect([stored().standby?.host, stored().leader_switch.takeover.enabled]).toEqual(['cloud-box', true])
    // The host it was confirmed for: the stop goes on (here to the read back, the takeover turned off first).
    const named = await stop({}, { host: 'cloud-box' })
    expect([named.status, named.body.readBack, named.body.takeoverTurnedOff]).toEqual([409, 'not-yet', true])
    expect(named.body.error).toMatch(/\. Your main Walnut turned the automatic takeover off for it\. The copy still runs\.$/)
  })

  it('the takeover on: turned off first; the older off note stops nothing; a newer one stops the copies', async () => {
    await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: { enabled: true, after_s: 600, max_behind_s: 300 } } } as never)
    const first = await stop()
    expect([first.status, first.body.readBack, first.body.takeoverTurnedOff]).toEqual([409, 'not-yet', true])
    expect(stored().leader_switch.takeover.enabled).toBe(false)
    expect(stored().standby?.host).toBe('cloud-box')
    h.notes = [{ step: 'off', at: new Date(Date.now() + 1_000).toISOString() }]
    const again = await stop()
    expect([again.status, again.body.stopped]).toEqual([200, true])
    expect(stored().standby).toBeUndefined()
  })

  it('an off note: the copies stop, the page says so, and a second stop finds no copy', async () => {
    const r = await stop()
    expect([r.status, r.body.stopped, r.body.host]).toEqual([200, true, 'cloud-box'])
    expect(stored().standby).toBeUndefined()
    expect(stored().leader_switch.witnesses).toHaveLength(3)
    const facts = await request(app()).get('/api/leader-hosts')
    expect([facts.body.standby, facts.body.standbyStop?.stopped, facts.body.standbyStop?.host]).toEqual([null, true, 'cloud-box'])
    expect([(await stop()).status, (await stop()).body.code]).toEqual([409, 'no_standby'])
  })
})

describe('POST /api/leader-hosts/setup/takeover-off', () => {
  beforeEach(async () => { await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: TAKEOVER_ON } } as never) })

  it('not there with the experiment off; a phone and a session are refused; the takeover stays on', async () => {
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect((await takeoverOff()).status).toBe(404)
    await updateConfig({ experimental: { switchable_leader: true } } as never)
    expect([(await takeoverOff(PHONE)).status, (await takeoverOff(PHONE)).body.code]).toEqual([403, 'not_on_this_machine'])
    expect([(await takeoverOff(SESSION)).status, (await takeoverOff(SESSION)).body.code]).toEqual([403, 'person_at_this_machine'])
    expect([h.reads, stored().leader_switch.takeover.enabled]).toEqual([0, true])
  })

  it('the old leader\'s window through its console turns it off; a phone\'s device does not', async () => {
    const phone = await takeoverOff({ ...PHONE, 'x-test-device': 'evan-phone' }, { host: 'cloud-box' })
    expect([phone.status, phone.body.code, stored().leader_switch.takeover.enabled]).toEqual([403, 'not_on_this_machine', true])
    const consoleOfB = await takeoverOff({ ...PHONE, 'x-test-device': 'console-machine-b', 'x-test-console': 'machine-b' }, { host: 'cloud-box' })
    expect([consoleOfB.status, consoleOfB.body.code, stored().leader_switch.takeover.enabled]).toEqual([409, 'takeover_unconfirmed', false])
    // Its page acts too.
    expect((await request(app()).get('/api/leader-hosts').set({ ...PHONE, 'x-test-device': 'console-machine-b', 'x-test-console': 'machine-b' })).body.canAct).toBe(true)
    expect((await request(app()).get('/api/leader-hosts').set({ ...PHONE, 'x-test-device': 'evan-phone' })).body.canAct).toBe(false)
  })

  it('the console reaches only the takeover\'s settings and the stop: every other setup route stays this machine\'s', async () => {
    const atConsole = { ...PHONE, 'x-test-device': 'console-machine-b', 'x-test-console': 'machine-b' }
    const before = fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')
    for (const route of ['/setup', '/setup/check', '/setup/restart', '/setup/witnesses', '/setup/copy', '/setup/undo']) {
      const res = await request(app()).post(`/api/leader-hosts${route}`).set(atConsole).send({ host: 'cloud-box' })
      expect([res.status, res.body.code], route).toEqual([403, 'not_on_this_machine'])
    }
    expect(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).toBe(before)
  })

  it('off in config.yaml, the copy kept; not confirmed until a newer off note; the page reads both states', async () => {
    const first = await takeoverOff({}, { host: 'cloud-box' })
    expect([first.status, first.body.code, first.body.readBack, first.body.turnedOff]).toEqual([409, 'takeover_unconfirmed', 'not-yet', true])
    expect(first.body.error).toBe("Turned off here, not confirmed by cloud-box yet (cloud-box's watch has not checked since the takeover was turned off; it does once the next copy lands): until it reads the change it may still take over.")
    expect([stored().leader_switch.takeover.enabled, stored().standby?.host]).toEqual([false, 'cloud-box'])
    const pending = (await request(app()).get('/api/leader-hosts')).body
    expect([pending.section.takeover, pending.takeoverOff?.confirmed, pending.takeoverOff?.host]).toEqual([null, false, 'cloud-box'])
    // Its next check, with the change: pressed again, read back again, confirmed; the copy still kept.
    h.notes = [{ step: 'off', at: new Date(Date.now() + 1_000).toISOString() }]
    const again = await takeoverOff({}, { host: 'cloud-box' })
    expect([again.status, again.body.confirmed, again.body.turnedOff]).toEqual([200, true, false])
    expect(stored().standby?.host).toBe('cloud-box')
    expect((await request(app()).get('/api/leader-hosts')).body.takeoverOff?.confirmed).toBe(true)
  })

  it('a restart keeps the unconfirmed turn-off for the page; turned on again by hand, it is gone', async () => {
    expect((await takeoverOff({}, { host: 'cloud-box' })).status).toBe(409)
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'leader-switch', 'takeover-off.json'))).toBe(true)
    resetStandbyStopForTests()
    expect((await request(app()).get('/api/leader-hosts')).body.takeoverOff).toMatchObject({ confirmed: false, host: 'cloud-box', code: 'not-yet' })
    await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: TAKEOVER_ON } } as never)
    expect((await request(app()).get('/api/leader-hosts')).body.takeoverOff).toBeNull()
    resetStandbyStopForTests()
    expect((await request(app()).get('/api/leader-hosts')).body.takeoverOff).toBeNull()
  })

  it('Check again (check: true) never writes: on again by hand, 409 takeover_on and it stays on', async () => {
    const r = await takeoverOff({}, { host: 'cloud-box', check: true })
    expect([r.status, r.body.code, h.reads, stored().leader_switch.takeover.enabled]).toEqual([409, 'takeover_on', 0, true])
  })

  it('confirmed for another host than the one keeping the copy: 409 standby_moved, nothing read or written', async () => {
    const r = await takeoverOff({}, { host: 'spare-box' })
    expect([r.status, r.body.code, h.reads, stored().leader_switch.takeover.enabled]).toEqual([409, 'standby_moved', 0, true])
  })
})

describe('POST /api/leader-hosts/setup/takeover-limits', () => {
  const limits = (headers: Record<string, string> = {}, body: Record<string, unknown> = {}) => request(app()).post('/api/leader-hosts/setup/takeover-limits').set(headers).send(body)
  const atConsole = { ...PHONE, 'x-test-device': 'console-machine-b', 'x-test-console': 'machine-b' }
  beforeEach(async () => { await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: TAKEOVER_ON } } as never) })

  it('not there with the experiment off; a phone and a session are refused; nothing is written', async () => {
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect((await limits({}, { afterS: 1_800 })).status).toBe(404)
    await updateConfig({ experimental: { switchable_leader: true } } as never)
    expect([(await limits(PHONE, { afterS: 1_800 })).status, (await limits({ ...PHONE, 'x-test-device': 'evan-phone' }, { afterS: 1_800 })).body.code]).toEqual([403, 'not_on_this_machine'])
    expect((await limits(SESSION, { afterS: 1_800 })).body.code).toBe('person_at_this_machine')
    expect(stored().leader_switch.takeover).toEqual(TAKEOVER_ON)
  })

  it('the person here, and at the old leader\'s console, save the wait and the limit: config.yaml has them, the rest as it was', async () => {
    const was = stored()
    const r = await limits({}, { afterS: 1_800 })
    expect([r.status, r.body.saved, r.body.changed]).toEqual([200, { afterS: 1_800, maxBehindS: 300 }, true])
    expect(stored().leader_switch.takeover).toEqual({ enabled: true, after_s: 1_800, max_behind_s: 300 })
    const c = await limits(atConsole, { maxBehindS: 60 })
    expect([c.status, c.body.saved]).toEqual([200, { afterS: 1_800, maxBehindS: 60 }])
    expect(stored().leader_switch.takeover).toEqual({ enabled: true, after_s: 1_800, max_behind_s: 60 })
    // Nothing else of config.yaml changed.
    const now = stored()
    now.leader_switch.takeover.after_s = was.leader_switch.takeover.after_s
    now.leader_switch.takeover.max_behind_s = was.leader_switch.takeover.max_behind_s
    expect(now).toEqual(was)
    // The page reads what is saved; the standby's copy holds no batch here, so no value is claimed for it, and the
    // save waits for its next copy.
    const page = (await request(app()).get('/api/leader-hosts')).body
    expect(page.section.takeover).toEqual({ afterS: 1_800, maxBehindS: 60 })
    expect(page.section.takeoverInUse).toEqual({ standby: null, savedAt: expect.any(Number) })
  })

  it('a value off the choices: 400; the takeover off: 409 takeover_off, and turning it on is never this route', async () => {
    expect([(await limits({}, { afterS: 601 })).status, (await limits({}, { afterS: 601 })).body.code]).toEqual([400, 'bad_value'])
    await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: { ...TAKEOVER_ON, enabled: false } } } as never)
    const off = await limits({}, { afterS: 300 })
    expect([off.status, off.body.code]).toEqual([409, 'takeover_off'])
    expect(stored().leader_switch.takeover).toEqual({ ...TAKEOVER_ON, enabled: false })
  })

  it('the takeover turned off between the read and the write: the writer, under the config lock, writes nothing', async () => {
    const { productionTakeoverLimitsDeps } = await import('../../../src/core/leader/switch/takeover-limits.js')
    const deps = await productionTakeoverLimitsDeps(WALNUT_HOME)
    expect(deps.current()).toEqual({ afterS: 600, maxBehindS: 300 })
    await updateConfig({ leader_switch: { ...stored().leader_switch, takeover: { ...TAKEOVER_ON, enabled: false } } } as never)
    const text = fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')
    expect(await deps.write({ afterS: 1_800, maxBehindS: 60 })).toBe(false)
    expect(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')).toBe(text)
  })
})
