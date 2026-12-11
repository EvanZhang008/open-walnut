/**
 * /api/leader-hosts/switch (src/web/routes/leader-hosts-switch.ts): not there with the experiment off; a caller off
 * this machine or a session on it is refused, only the person at this computer moves the main Walnut; a start goes
 * only to a machine of leader_switch.machines, only on a ready readiness check of that host from the last 10 minutes,
 * only while this Walnut holds the permission and no switch is open; it starts the command's source job with the
 * server's env cleaned (side.ts cleanStartEnv: no session identity) and labels its begin `window`. A cancel is
 * refused once the switch only goes forward; a resume before the commit takes the start's gate. GET /api/leader-hosts
 * carries the switch and whether a start is offered. The job's start is a stand-in here (switch-command.ts is
 * mocked); its real run is the rehearsal's.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import type { ReadinessCheckState } from '../../../src/core/leader/switch/readiness.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-hosts-switch-route'))

const h = vi.hoisted(() => ({
  check: null as ReadinessCheckState | null,
  mayAct: true,
  starts: [] as Array<{ home: string; switchId: string; to: string; env?: NodeJS.ProcessEnv }>,
  /** How the next started job ends: never (it runs), or at once with these log lines. */
  jobEnds: null as string | null,
  restarts: [] as Array<{ home: string; cancel: boolean; env?: NodeJS.ProcessEnv }>,
}))

vi.mock('../../../src/core/leader/switch/boot.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/leader/switch/boot.js')>(),
  currentLeaderPermit: () => ({ machine: 'machine-a', trial: false, runtime: { status: () => ({ state: 'leading', mayAct: h.mayAct, remainingMs: 60_000 }), readWitnesses: async () => ({ sightings: [] }) } }),
}))
vi.mock('../../../src/core/leader/switch/readiness.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/leader/switch/readiness.js')>(),
  readinessCheck: () => h.check,
}))
vi.mock('../../../src/core/leader/switch/switch-command.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/leader/switch/switch-command.js')>()
  const { SwitchRefused, readSwitchState } = await import('../../../src/core/leader/switch/flow.js')
  return {
    ...real,
    startSourceJobFor: (o: { home: string; switchId: string; to: string; env?: NodeJS.ProcessEnv }) => {
      h.starts.push(o)
      if (h.jobEnds === null) return { log: '', from: 0, pid: 4242, exit: new Promise(() => {}) }
      const log = `${o.home}/source-job.log`
      fs.writeFileSync(log, 'an earlier switch\nrefused: an older refusal\n')
      const from = fs.statSync(log).size
      fs.appendFileSync(log, h.jobEnds)
      return { log, from, pid: 4243, exit: Promise.resolve({ code: 1, signal: null }) }
    },
    restartSwitchJobs: async (o: { home: string; cancel: boolean; env?: NodeJS.ProcessEnv }) => {
      if (!readSwitchState(o.home)) throw new SwitchRefused('no switch from this home is under way')
      h.restarts.push(o)
      return { before: readSwitchState(o.home), log: '', sourceExit: o.cancel ? null : Promise.resolve({ code: 0, signal: null }) }
    },
  }
})

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { leaderHostsRouter } from '../../../src/web/routes/leader-hosts.js'
import { resetWindowSwitchForTests, windowBeganBy } from '../../../src/core/leader/switch/window-switch.js'
import { switchStateFile, type SwitchState } from '../../../src/core/leader/switch/flow.js'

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
const POSTS: Array<[string, Record<string, unknown>]> = [['', { host: 'cloud-box' }], ['/cancel', {}], ['/resume', {}]]

const ready = (over: Partial<ReadinessCheckState> = {}): ReadinessCheckState => ({
  id: 'c1', host: 'cloud-box', machine: 'machine-b', startedAt: Date.now() - 60_000, finishedAt: Date.now() - 30_000, rows: [], verdict: 'ready', ...over,
})
function openSwitch(over: Partial<SwitchState> = {}) {
  const st: SwitchState = {
    id: '20261202T094500-abc123', from: 'machine-a', to: 'machine-b', sourceHome: WALNUT_HOME, targetHome: '/b/home', standbyDir: '/b/standby',
    reverseStandbyDir: '/a/standby', sourceVersion: '0.0.0', sourceWasRunning: true, step: 'handover',
    log: [{ step: 'preflight', at: '2026-12-02T09:45:00.000Z' }, { step: 'handover', at: '2026-12-02T09:45:20.000Z' }], startedAt: '2026-12-02T09:45:00.000Z', ...over,
  }
  fs.mkdirSync(path.dirname(switchStateFile(WALNUT_HOME)), { recursive: true })
  fs.writeFileSync(switchStateFile(WALNUT_HOME), JSON.stringify(st))
}

beforeEach(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  h.check = ready(); h.mayAct = true; h.starts = []; h.restarts = []; h.jobEnds = null
  const root = path.join(WALNUT_HOME, 'switch')
  await updateConfig({
    experimental: { switchable_leader: true },
    hosts: { 'cloud-box': { hostname: 'cloud-box.example.net' }, 'spare-box': { hostname: 'spare-box.example.net' } },
    standby: { dir: path.join(root, 'b-copy'), host: 'cloud-box' },
    leader_switch: {
      witnesses: ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) })),
      machines: [
        { id: 'machine-a', home: WALNUT_HOME, standby_dir: path.join(root, 'a-standby'), port: 4950 },
        { id: 'machine-b', home: path.join(root, 'b-home'), standby_dir: path.join(root, 'b-standby'), port: 4951, host_key: 'cloud-box' },
      ],
    },
  } as never)
})
afterEach(() => {
  resetWindowSwitchForTests()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('/api/leader-hosts/switch', () => {
  it('with the experiment off every route is not there, and no job starts', async () => {
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    for (const [p, body] of POSTS) expect((await request(app()).post(`/api/leader-hosts/switch${p}`).send(body)).status, p).toBe(404)
    expect(h.starts).toEqual([])
  })

  it('a caller off this machine reads only, and a session on it is refused: only the person moves the main Walnut', async () => {
    openSwitch()
    for (const [p, body] of POSTS) {
      const phone = await request(app()).post(`/api/leader-hosts/switch${p}`).set(PHONE).send(body)
      expect([phone.status, phone.body.code], p).toEqual([403, 'not_on_this_machine'])
      const session = await request(app()).post(`/api/leader-hosts/switch${p}`).set(SESSION).send(body)
      expect([session.status, session.body.code], p).toEqual([403, 'person_at_this_machine'])
    }
    expect([h.starts, h.restarts]).toEqual([[], []])
  })

  it('the old leader\'s window through its console is the person at a machine of the leader set; another device is not', async () => {
    openSwitch()
    const consoleOf = (machine: string) => ({ ...PHONE, 'x-test-device': `console-${machine}`, 'x-test-console': machine })
    const other = await request(app()).post('/api/leader-hosts/switch/cancel').set(consoleOf('machine-c')).send({})
    expect([other.status, other.body.code]).toEqual([403, 'not_on_this_machine'])
    const session = await request(app()).post('/api/leader-hosts/switch/cancel').set({ ...consoleOf('machine-b'), ...SESSION }).send({})
    expect([session.status, session.body.code]).toEqual([403, 'not_on_this_machine'])
    expect(h.restarts).toEqual([])
    const ok = await request(app()).post('/api/leader-hosts/switch/cancel').set(consoleOf('machine-b')).send({})
    expect([ok.status, ok.body]).toEqual([202, { restarted: false }])
    expect(h.restarts).toMatchObject([{ home: WALNUT_HOME, cancel: true }])
  })

  it('a start names a host row that is a machine of leader_switch.machines', async () => {
    expect((await request(app()).post('/api/leader-hosts/switch').send({})).status).toBe(400)
    const r = await request(app()).post('/api/leader-hosts/switch').send({ host: 'spare-box' })
    expect([r.status, r.body.code]).toEqual([409, 'not_a_machine'])
    expect(h.starts).toEqual([])
  })

  it('a start goes only on a ready check of that host from the last 10 minutes, while this Walnut holds the permission', async () => {
    const codes: string[] = []
    for (const set of [
      () => { h.check = null },
      () => { h.check = ready({ finishedAt: Date.now() - 11 * 60_000 }) },
      () => { h.check = ready({ host: 'spare-box' }) },
      () => { h.check = ready({ verdict: 'one-way' }) },
      () => { h.mayAct = false },
    ]) {
      h.check = ready(); h.mayAct = true; set()
      const r = await request(app()).post('/api/leader-hosts/switch').send({ host: 'cloud-box' })
      expect(r.status).toBe(409)
      codes.push(r.body.code)
    }
    expect(codes).toEqual(['check_first', 'check_first', 'check_first', 'not_ready', 'not_the_leader'])
    expect(h.starts).toEqual([])
  })

  it('a start runs the command\'s source job with the env cleaned, labels its begin window, and a second waits for the first', async () => {
    process.env.WALNUT_SESSION_ID = 'sess-of-this-server'
    try {
      const r = await request(app()).post('/api/leader-hosts/switch').send({ host: 'cloud-box' })
      expect(r.status).toBe(202)
      expect(h.starts).toHaveLength(1)
      expect(h.starts[0]).toMatchObject({ home: WALNUT_HOME, switchId: r.body.switchId, to: 'machine-b' })
      expect(h.starts[0]!.env?.WALNUT_SESSION_ID).toBeUndefined()
      expect(windowBeganBy(r.body.switchId, 'machine-b')).toEqual({ machine: 'machine-a', via: 'window' })
      expect(windowBeganBy(r.body.switchId, 'machine-x')).toBeNull()
    } finally { delete process.env.WALNUT_SESSION_ID }
    // Before its job wrote a record: the window reads it as starting, and a second start waits for it.
    const starting = (await request(app()).get('/api/leader-hosts')).body.switch
    expect(starting).toMatchObject({ to: 'machine-b', host: 'cloud-box', step: 'preflight', running: true, cancellable: false, startedBy: { via: 'window' } })
    const early = await request(app()).post('/api/leader-hosts/switch').send({ host: 'cloud-box' })
    expect([early.status, early.body.code]).toEqual([409, 'switch_under_way'])
    expect(h.starts).toHaveLength(1)
  })

  it('a job that refused before it wrote a record: the window shows its refusal as it wrote it, never an earlier one', async () => {
    h.jobEnds = 'leader switch: checking\nrefused: the standby copy is 9 min behind\n'
    expect((await request(app()).post('/api/leader-hosts/switch').send({ host: 'cloud-box' })).status).toBe(202)
    // Its refusal is read once, at its exit. The read gives its plan part 3 s (PLAN_DEADLINE_MS), and the
    // first one loads the plugin and session layers, seconds on a busy machine: the wait names its time.
    await vi.waitFor(async () => expect((await request(app()).get('/api/leader-hosts')).body.switch)
      .toMatchObject({ step: 'rolled-back', running: false, refused: 'the standby copy is 9 min behind' }), { timeout: 20_000 })
    // It ended: a new start goes again.
    h.jobEnds = null
    expect((await request(app()).post('/api/leader-hosts/switch').send({ host: 'cloud-box' })).status).toBe(202)
  })

  it('a cancel: refused with no switch, and once the switch only goes forward; before that it asks the job', async () => {
    const none = await request(app()).post('/api/leader-hosts/switch/cancel').send({})
    expect([none.status, none.body.code]).toEqual([409, 'no_switch'])
    openSwitch({ step: 'hand-off', commit: 13 })
    const late = await request(app()).post('/api/leader-hosts/switch/cancel').send({})
    expect([late.status, late.body.code, late.body.error]).toEqual([409, 'not_cancellable', 'switch 20261202T094500-abc123 was committed: it only goes forward now'])
    expect(h.restarts).toEqual([])
    openSwitch()
    const ok = await request(app()).post('/api/leader-hosts/switch/cancel').send({})
    expect([ok.status, ok.body]).toEqual([202, { restarted: false }])
    expect(h.restarts).toMatchObject([{ home: WALNUT_HOME, cancel: true }])
  })

  it('a resume before the commit takes the start\'s gate; a committed one only goes forward', async () => {
    openSwitch()
    h.check = ready({ verdict: 'one-way' })
    const gated = await request(app()).post('/api/leader-hosts/switch/resume').send({})
    expect([gated.status, gated.body.code]).toEqual([409, 'not_ready'])
    h.check = null
    expect((await request(app()).post('/api/leader-hosts/switch/resume').send({})).body.code).toBe('not_ready')
    expect(h.restarts).toEqual([])
    h.check = ready()
    expect((await request(app()).post('/api/leader-hosts/switch/resume').send({})).status).toBe(202)
    openSwitch({ step: 'hand-off', commit: 13 })
    h.check = null
    const forward = await request(app()).post('/api/leader-hosts/switch/resume').send({})
    expect([forward.status, forward.body]).toEqual([202, { restarted: true }])
    expect(h.restarts.map((r) => r.cancel)).toEqual([false, false])
  })

  it('GET /api/leader-hosts carries the switch and whether the window offers a start to the checked host', async () => {
    const calm = (await request(app()).get('/api/leader-hosts')).body
    expect(calm.switch).toBeNull()
    expect(calm.switchOffer).toEqual({ host: 'cloud-box', refusal: null })
    openSwitch()
    const busy = (await request(app()).get('/api/leader-hosts')).body
    expect(busy.switch).toMatchObject({ id: '20261202T094500-abc123', to: 'machine-b', host: 'cloud-box', step: 'handover', cancellable: true, committed: false, running: false })
    expect(busy.switchOffer.refusal.code).toBe('switch_under_way')
    // Its resume takes the start's gate of the host it goes to: open on the fresh ready check, closed one-way.
    expect(busy.switchResume).toEqual({ host: 'cloud-box', refusal: null })
    h.check = ready({ verdict: 'one-way' })
    expect((await request(app()).get('/api/leader-hosts')).body.switchResume.refusal.code).toBe('not_ready')
    openSwitch({ step: 'hand-off', commit: 13 })
    expect((await request(app()).get('/api/leader-hosts')).body.switchResume).toBeNull()
    h.check = null
    expect((await request(app()).get('/api/leader-hosts')).body.switchOffer).toBeNull()
  })
})
