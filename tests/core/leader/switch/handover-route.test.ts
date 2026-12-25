/**
 * POST /api/leader/handover when the network's hosts are not all told after the handover record (the retell wait
 * runs out): the route takes the handover back through the noted switch, so the take-back takes the host steps back
 * once it stands, is tried again every 5 s while it does not, and marks the switch taken back (a handover again under
 * that id is refused). The real route and the real switch state (final-stop.ts); the runtime, the copy link and the
 * host steps are stand-ins that record what they were asked. Also the switch stop: a copy link that cannot be
 * held makes this server not stop at all (the switch waits for its stop again).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { eventually, watchTimers } from '../../../helpers/wall-clock-cures.js'

const calls: string[] = []
let cancels: Array<{ ok: boolean; why?: string }> = []
let state = 'leading'
const runtime = {
  handover: async (to: string) => { calls.push(`handover ${to}`); state = 'handed-over'; return { ok: true, record: { number: 7 } } },
  cancel: async () => {
    const r = cancels.shift() ?? { ok: true }
    calls.push(`cancel ${r.ok ? 'stood' : 'short'}`)
    if (r.ok) state = 'leading'
    return r
  },
  status: () => ({ state }),
}
let permit: { runtime: typeof runtime; machine: string; trial: boolean } | null = null
const peer = { kind: 'daemon' as const, ready: async () => null, close: () => { calls.push('peer close') }, hold: async () => {}, unhold: () => {} }
const settings = {
  witnesses: [], backWindowHours: 24, commitWindowMs: 120_000, stopWaitMs: 120_000,
  machines: [
    { id: 'machine-a', home: '/a/home', standbyDir: '/a/standby', port: 1, hostKey: 'machine-a' },
    { id: 'machine-b', home: '/b/home', standbyDir: '/b/standby', port: 2, hostKey: 'machine-b' },
  ],
}

// Every home path of the routes in a temp dir (never ~/.open-walnut).
vi.mock('../../../../src/constants.js', async () => (await import('../../../helpers/mock-constants.js')).createMockConstants('walnut-handover-route'))
vi.mock('../../../../src/core/leader/switch/boot.js', () => ({ currentLeaderPermit: () => permit }))
// What the switch stop's steps after its 202 answer: a session in the data home that does not stop, a stop not taken.
const stopCtl = vi.hoisted(() => ({ sessionRefusal: null as string | null, taken: true }))
vi.mock('../../../../src/web/server.js', () => ({
  listeningAddress: () => null, onPlainStop: () => {}, switchStopAvailable: () => true,
  requestSwitchStop: () => { calls.push('switch stop requested'); return stopCtl.taken },
}))
let configHosts: Record<string, unknown> = { 'machine-b': {} }
vi.mock('../../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ standby: { dir: '/b/standby', host: 'machine-b' }, hosts: configHosts }) }))
vi.mock('../../../../src/core/leader/switch/home-sessions.js', async (orig) => {
  const real = await orig<typeof import('../../../../src/core/leader/switch/home-sessions.js')>()
  return {
    ...real,
    stopHomeSessions: async (o: Parameters<typeof real.stopHomeSessions>[0]) => stopCtl.sessionRefusal
      ? { ok: false, rows: 1, stopped: { turn: 0, idle: 0 }, moves: 1, ends: [], others: [], unread: 0, ms: 1, why: stopCtl.sessionRefusal }
      : real.stopHomeSessions(o),
  }
})
vi.mock('../../../../src/core/hosts/fleet.js', () => ({ getFleetHost: async () => null }))
vi.mock('../../../../src/core/leader/switch/before-handover.js', () => ({ beforeHandover: async () => ({ ok: true }) }))
vi.mock('../../../../src/core/leader/switch/console-credential.js', () => ({ withdrawConsole: async () => { calls.push('console withdrawn'); return { files: [] } } }))
vi.mock('../../../../src/core/leader/switch/witness-transport.js', () => ({ thisWalnutId: async () => 'walnut-1' }))
vi.mock('../../../../src/core/leader/switch/peer.js', () => ({ peerFor: async () => peer }))
vi.mock('../../../../src/core/leader/switch/settings.js', async (orig) => ({ ...(await orig<object>()), readHomeSwitchConfig: () => ({ settings }) }))
vi.mock('../../../../src/core/leader/switch/final-stop.js', async (orig) => ({ ...(await orig<object>()), beginRefusal: () => null }))
const began = vi.hoisted(() => [] as unknown[])
vi.mock('../../../../src/core/leader/switch/leader-relay-door.js', async (orig) => ({ ...(await orig<object>()), recordBegin: async (o: unknown) => { began.push(o) } }))
// The standby runner's batches the switch stop's last look takes: each answers the next of `looks` (a caught-up one by default).
const caughtUp = { ok: true, manifest: {}, commit: { batch: 9, unchanged: false, written: 1, deleted: 0 }, stats: { totalMs: 1_200, sentBytes: 4096 } }
let looks: unknown[] = []
vi.mock('../../../../src/core/standby/runner.js', () => ({ standbyRunner: () => ({ runOnce: async () => { calls.push('look'); return looks.shift() ?? caughtUp } }) }))
// What this machine's daemon would say of the follower the handover sets up (host-follow-ready.ts): null, it takes it.
const daemonCtl = vi.hoisted(() => ({ refusal: null as string | null, code: 'host_daemon_update', asked: [] as Array<{ home: string; leaderHome: string }>, offAtHandover: null as string | null }))
vi.mock('../../../../src/core/leader/switch/handover-host-steps.js', () => ({
  beforeHandoverRefusal: async (c: { home: string; target: { home: string } }) => {
    daemonCtl.asked.push({ home: c.home, leaderHome: c.target.home })
    return daemonCtl.refusal ? { why: daemonCtl.refusal, code: daemonCtl.code } : null
  },
  // This machine's rows looked at again at the handover (a row turned off since the begin).
  oldMachineServiceRefusal: async () => (daemonCtl.offAtHandover ? { why: daemonCtl.offAtHandover, code: 'old_machine_service_off' } : null),
  beforeHandoverRecord: async () => { calls.push('host steps before'); return { ok: true } },
  afterHandoverRecord: async () => { calls.push('retell'); return { ok: false, why: 'retellNetMembers: not told: box-net-only' } },
  retellWaitMs: () => 60_000,
  undoHostSteps: async () => { calls.push('host steps undone') },
}))

let server: http.Server | null = null
let base = ''
beforeEach(async () => {
  calls.length = 0
  looks = []
  stopCtl.sessionRefusal = null
  stopCtl.taken = true
  state = 'leading'
  permit = { runtime, machine: 'machine-a', trial: false }
  ;(await import('../../../../src/core/leader/switch/final-stop.js')).forgetHandedOver()
  const { leaderSwitchRouter } = await import('../../../../src/web/routes/leader-switch.js')
  const app = express()
  app.use(express.json())
  app.use('/api/leader', leaderSwitchRouter)
  server = http.createServer(app)
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
})
afterEach(async () => {
  ;(await import('../../../../src/core/leader/switch/final-stop.js')).forgetHandedOver()
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
})

const handover = (switchId: string) => fetch(`${base}/api/leader/handover`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'machine-b', switchId }) })
  .then(async (r) => ({ status: r.status, json: await r.json() as { ok: boolean; why?: string } }))
/**
 * Every wait here is for a step that must come (a stop given up, a retry): the test's own timeout bounds it, never a
 * span of wall clock (a 5 s one ran out at random on a busy machine, 2026-12-02). A failed test says what was asked.
 */
const until = (what: string, fn: () => boolean) => eventually(what, fn, () => calls, 100)

describe('a handover whose retell of the network did not stand', () => {
  it('is taken back: the host steps are undone once the cancel stands, and the switch id is marked taken back', async () => {
    cancels = [{ ok: true }]
    const r = await handover('20261124T000000-aaaaaa')
    expect(r.status).toBe(409)
    expect(r.json.why).toMatch(/^the handover is taken back: retellNetMembers: not told: box-net-only/)
    expect(calls).toEqual(['host steps before', 'handover machine-b', 'retell', 'cancel stood', 'peer close', 'console withdrawn', 'host steps undone'])
    const { handedOverSwitch, wasTakenBack } = await import('../../../../src/core/leader/switch/final-stop.js')
    expect(handedOverSwitch()).toBeNull()
    expect(wasTakenBack('20261124T000000-aaaaaa')).toBe(true)
    // The same switch again: refused (its target side holds the first handover's number).
    const again = await handover('20261124T000000-aaaaaa')
    expect(again.status).toBe(409)
    expect(again.json.why).toMatch(/took the handover of switch 20261124T000000-aaaaaa back/)
  })

  it('a cancel that does not stand is tried again 5 s later, and the host steps are undone only once one stands', async () => {
    cancels = [{ ok: false, why: 'the cancel record did not reach a majority of the witnesses' }, { ok: true }]
    // The retry's timer, by its delay: the second cancel comes when a 5 s one runs out, not the stop wait's 120 s.
    const { handedOverSwitch, wasTakenBack } = await import('../../../../src/core/leader/switch/final-stop.js')
    const retry = watchTimers(5_000)
    try {
      const r = await handover('20261124T000000-bbbbbb')
      expect(r.status).toBe(409)
      expect(r.json.why).toMatch(/could not be taken back yet, it is tried again every 5 s/)
      expect(calls).not.toContain('host steps undone')
      expect(retry.armed()).toBeGreaterThanOrEqual(1)
      expect(handedOverSwitch()?.phase).toBe('waiting')
      await until('the second cancel', () => calls.includes('host steps undone'))
      expect(retry.fired()).toBeGreaterThanOrEqual(1)
    } finally { retry.stop() }
    expect(calls.filter((c) => c.startsWith('cancel'))).toEqual(['cancel short', 'cancel stood'])
    expect(handedOverSwitch()).toBeNull()
    expect(wasTakenBack('20261124T000000-bbbbbb')).toBe(true)
  }, 20_000)
})

describe('a row of this machine turned off between the begin and the handover', () => {
  it('is refused at the handover with its own code, before anything is readied or handed over', async () => {
    daemonCtl.offAtHandover = 'machine-a would be left with no Walnut running there for machine-b: (test)'
    try {
      const r = await handover('20261201T000000-aaaaad')
      expect(r.status).toBe(409)
      expect(r.json).toMatchObject({ ok: false, why: daemonCtl.offAtHandover, code: 'old_machine_service_off', machine: 'machine-a' })
      // No console minted to withdraw, no host step, no record: only the copy link opened for it is closed.
      expect(calls).toEqual(['peer close'])
      expect(state).toBe('leading')
    } finally { daemonCtl.offAtHandover = null }
  })
})

describe('the switch stop when the copy link cannot be held', () => {
  it('does not stop the server: the stop is abandoned and the switch waits for its stop again', async () => {
    const { noteHandedOver, handedOverSwitch } = await import('../../../../src/core/leader/switch/final-stop.js')
    state = 'handed-over'
    let unheld = 0
    const failing = { ...peer, hold: async () => { calls.push('hold'); throw new Error('the daemon on machine-b does not answer') }, unhold: () => { unheld++ } }
    noteHandedOver({ switchId: '20261124T000000-cccccc', to: 'machine-b', peer: failing as never, commitDeadline: Date.now() + 120_000, stopWaitMs: 120_000, onStopWaitOver: () => {} })
    const r = await fetch(`${base}/api/leader/switch/final-stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ switchId: '20261124T000000-cccccc' }) })
    expect(r.status).toBe(202)
    await until('the stop to be given up', () => handedOverSwitch()?.phase === 'waiting')
    expect(calls).toEqual(['look', 'hold'])
    expect(calls).not.toContain('switch stop requested')
    expect(unheld).toBe(1)
  })
})

describe('a switch stop given up after its 202 says why, where the source job waiting for the server reads it', () => {
  const failing = { ...peer, hold: async () => { throw new Error('the daemon on machine-b does not answer') } }
  it.each([
    ['a session in the data home that does not stop', '20261124T000000-hhhhhh', peer, () => { stopCtl.sessionRefusal = 'a session in the data home did not stop for the switch, so the old home could still change after the final batch: Main (s-1): Not stopped: the host\'s daemon records this session as started by another Walnut' }, /^a session in the data home did not stop for the switch, so .*started by another Walnut$/],
    ['a copy link that cannot be held', '20261124T000000-iiiiii', failing, () => {}, /^the copy link to machine-b could not be held for the stop: the daemon on machine-b does not answer$/],
    ['a stop this process cannot start', '20261124T000000-jjjjjj', peer, () => { stopCtl.taken = false }, /^the switch stop could not start in this process/],
  ])('%s: the server leads on, and its stop result says so with the reason', async (_name, switchId, link, arrange, why) => {
    const [{ noteHandedOver, handedOverSwitch }, { readFinalStopResult }, { WALNUT_HOME }] = await Promise.all([
      import('../../../../src/core/leader/switch/final-stop.js'), import('../../../../src/core/leader/switch/records.js'), import('../../../../src/constants.js'),
    ])
    state = 'handed-over'
    arrange()
    noteHandedOver({ switchId, to: 'machine-b', peer: link as never, commitDeadline: Date.now() + 120_000, stopWaitMs: 120_000, onStopWaitOver: () => {} })
    const r = await fetch(`${base}/api/leader/switch/final-stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ switchId }) })
    expect(r.status).toBe(202)
    await until('the stop to be given up', () => handedOverSwitch()?.phase === 'waiting')
    expect(readFinalStopResult(WALNUT_HOME, switchId)).toEqual({ switchId, ok: false, abandoned: true, why: expect.stringMatching(why), at: expect.any(String) })
  })
})

describe('the switch stop\'s last look', () => {
  // The commit window is 120 s here: the look's budget is 30 s.
  it('a write after the catch-up the copy link cannot carry in time: the stop is refused, nothing stopped, the handover can be taken back', async () => {
    const { noteHandedOver, handedOverSwitch, beginTakeBack } = await import('../../../../src/core/leader/switch/final-stop.js')
    state = 'handed-over'
    noteHandedOver({ switchId: '20261124T000000-ffffff', to: 'machine-b', peer: peer as never, commitDeadline: Date.now() + 120_000, stopWaitMs: 120_000, onStopWaitOver: () => {} })
    // 1.2 GB written after the catch-up, at 2.5 MB/s: 480 s, then 540 s with what came meanwhile.
    const slow = (ms: number) => ({ ...caughtUp, stats: { totalMs: ms, sentBytes: 1_200_000_000 } })
    looks = [slow(480_000), slow(540_000)]
    const r = await fetch(`${base}/api/leader/switch/final-stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ switchId: '20261124T000000-ffffff' }) })
    expect(r.status).toBe(409)
    expect(((await r.json()) as { why: string }).why).toMatch(/^the standby fell behind after its catch-up, so the final batch would not fit in the commit window \(nothing stopped; the handover is being taken back\): .*falls further behind/)
    expect(calls).toEqual(['look', 'look'])
    expect(calls).not.toContain('switch stop requested')
    // Not in a stop: the cancel the source job sends next takes the handover back.
    expect(handedOverSwitch()?.phase).toBe('waiting')
    expect(beginTakeBack().ok).toBe(true)
  })

  it('caught up (a batch within the budget): the stop goes ahead', async () => {
    const { noteHandedOver } = await import('../../../../src/core/leader/switch/final-stop.js')
    state = 'handed-over'
    noteHandedOver({ switchId: '20261124T000000-gggggg', to: 'machine-b', peer: peer as never, commitDeadline: Date.now() + 120_000, stopWaitMs: 120_000, onStopWaitOver: () => {} })
    const r = await fetch(`${base}/api/leader/switch/final-stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ switchId: '20261124T000000-gggggg' }) })
    expect(r.status).toBe(202)
    await until('the stop', () => calls.includes('switch stop requested'))
    expect(calls[0]).toBe('look')
  })
})

describe('the routes that read the copy link answer within their deadline', () => {
  it('GET /switch/target: a link that does not answer is said so within 10 s, not left hanging', async () => {
    const { noteHandedOver } = await import('../../../../src/core/leader/switch/final-stop.js')
    const silent = { ...peer, readFile: () => new Promise(() => {}) }
    noteHandedOver({ switchId: '20261124T000000-dddddd', to: 'machine-b', peer: silent as never, commitDeadline: Date.now() + 120_000, stopWaitMs: 120_000, onStopWaitOver: () => {} })
    // The read never answers: only the route's own 10 s deadline (named in its answer) lets it reply.
    const r = await fetch(`${base}/api/leader/switch/target?switchId=20261124T000000-dddddd`)
    expect(r.status).toBe(502)
    expect(((await r.json()) as { why: string }).why).toMatch(/could not be read: the copy link did not answer within 10 s/)
  }, 20_000)

  it('POST /switch/check: an old report that cannot be cleared stops the check (no job), and the peer is closed', async () => {
    const started: string[] = []
    Object.assign(peer, {
      writeFile: async () => { throw new Error('fs.write on machine-b: read-only file system') },
      verify: async () => ({ drift: 0 }),
      startTargetJob: async (id: string) => { started.push(id); return { ok: true } },
      readFile: async () => ({ problems: [] }),
    })
    try {
      const r = await fetch(`${base}/api/leader/switch/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'machine-b', switchId: '20261124T000000-eeeeee' }) })
      expect(r.status).toBe(409)
      expect(((await r.json()) as { why: string }).why).toMatch(/the last check report on machine-b could not be cleared: fs.write on machine-b: read-only/)
      expect(started).toEqual([])
      expect(calls).toEqual(['peer close'])
    } finally {
      for (const k of ['writeFile', 'verify', 'startTargetJob', 'readFile']) delete (peer as Record<string, unknown>)[k]
    }
  })
})

describe('the begin a source job asks on loopback', () => {
  const begin = (body: Record<string, unknown>) => fetch(`${base}/api/leader/switch/begin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, json: await r.json() as { ok: boolean; startedBy?: unknown } }))

  it('a forwarded begin this server lost by a restart is read as its relay door kept it; what a request says counts for nothing', async () => {
    began.length = 0
    const { WALNUT_HOME } = await import('../../../../src/constants.js')
    const { forwardedBeginFile } = await import('../../../../src/core/leader/switch/leader-relay-door.js')
    const { writeDurableJson } = await import('../../../../src/core/leader/switch/records.js')
    const kept = '20261124T000000-bbbbbb'
    writeDurableJson(forwardedBeginFile(WALNUT_HOME, kept), { switchId: kept, to: 'machine-b', by: { machine: 'machine-b', via: 'forwarded' }, hostKey: 'machine-b', at: new Date().toISOString() })
    try {
      // Kept by the door: its job's begin answers who began it, and records nothing again.
      expect((await begin({ to: 'machine-b', switchId: kept })).json).toEqual({ ok: true, startedBy: { machine: 'machine-b', via: 'forwarded' }, homeSessions: 'no session works in the data home', oldMachine: expect.any(String) })
      // No record kept: a body that says it was forwarded is this machine's own command.
      const other = await begin({ to: 'machine-b', switchId: '20261124T000000-cccccc', forwardedBy: 'machine-b', startedBy: { machine: 'machine-b', via: 'forwarded' } })
      expect(other.json).toEqual({ ok: true, startedBy: { machine: 'machine-a', via: 'cli' }, homeSessions: 'no session works in the data home', oldMachine: expect.any(String) })
      expect(began).toEqual([{ switchId: '20261124T000000-cccccc', from: 'machine-a', to: 'machine-b', by: { machine: 'machine-a', via: 'cli' } }])
    } finally { fs.rmSync(forwardedBeginFile(WALNUT_HOME, kept), { force: true }) }
  })

  it('refuses before anything changes when this machine\'s daemon would refuse the new leader\'s follower at the handover', async () => {
    began.length = 0
    daemonCtl.asked.length = 0
    daemonCtl.refusal = 'this machine\'s daemon is older than host-server-switch-back-v1 (test)'
    try {
      const r = await begin({ to: 'machine-b', switchId: '20261130T000000-aaaaaa' })
      expect(r.status).toBe(409)
      expect(r.json).toMatchObject({ ok: false, why: daemonCtl.refusal, code: 'host_daemon_update', machine: 'machine-a' })
      // Asked for the new leader's data dir as the switch names it; nothing recorded, nothing handed over.
      const { WALNUT_HOME } = await import('../../../../src/constants.js')
      expect(daemonCtl.asked).toEqual([{ home: WALNUT_HOME, leaderHome: '/b/home' }])
      expect(began).toEqual([])
      expect(calls).toEqual(['peer close'])
      daemonCtl.refusal = null
      expect((await begin({ to: 'machine-b', switchId: '20261130T000000-aaaaab' })).json).toMatchObject({ ok: true })
    } finally { daemonCtl.refusal = null }
  })

  it('refuses before anything changes when the new leader would hold this machine\'s Walnut turned off (its own code)', async () => {
    began.length = 0
    calls.length = 0
    daemonCtl.refusal = 'machine-a would be left with no Walnut running there for machine-b: (test)'
    daemonCtl.code = 'old_machine_service_off'
    try {
      const r = await begin({ to: 'machine-b', switchId: '20261130T000000-aaaaac' })
      expect(r.status).toBe(409)
      expect(r.json).toMatchObject({ ok: false, why: daemonCtl.refusal, code: 'old_machine_service_off', machine: 'machine-a' })
      expect(began).toEqual([])
      expect(calls).toEqual(['peer close'])
    } finally { daemonCtl.refusal = null; daemonCtl.code = 'host_daemon_update' }
  })

  it('says plainly when the old machine becomes a host Walnut cannot reach, and only then', async () => {
    const target = settings.machines[1] as { doors?: string[] }
    const was = process.env.WALNUT_HOST_RUNS_SESSIONS
    let n = 0
    const said = async () => (await begin({ to: 'machine-b', switchId: `20261124T000000-d${String(++n).padStart(5, '0')}` })).json as { ok: boolean; oldMachine?: string }
    try {
      // A door row (no host-network id, no row of its own) and no doors named for the new leader: nothing will dial it.
      expect((await said()).oldMachine).toBe('the old machine becomes a host Walnut cannot reach: machine-b would reach machine-a only through its door '
        + '(it is on no host network), and its host service will not dial one, since leader_switch.machines names no doors for machine-b. '
        + 'It does not connect later by itself, not when the door opens and not when its service starts again: open the door before the switch, '
        + 'or afterwards replace machine-a\'s door row on Remote Hosts with one machine-b can dial (SSH or the host network)')
      // Doors named, and no host runs sessions: the new leader keeps its door closed.
      target.doors = ['wss://machine-b.example']
      process.env.WALNUT_HOST_RUNS_SESSIONS = '0'
      expect((await said()).oldMachine).toMatch(/cannot reach: .*since machine-b keeps its door closed while no host runs sessions/)
      // A door row an earlier switch wrote reads the same.
      configHosts = { 'machine-b': {}, 'machine-a': { hostname: 'machine-a.walnut-door.invalid', transport: 'door' } }
      expect((await said()).oldMachine).toMatch(/cannot reach/)
      // The door opens (doors named, a host runs sessions): its service dials it, nothing to say.
      process.env.WALNUT_HOST_RUNS_SESSIONS = '1'
      expect(await said()).not.toHaveProperty('oldMachine')
      // A row of the person's own (kept as it is by the switch), with the door closed again: theirs, nothing to say.
      process.env.WALNUT_HOST_RUNS_SESSIONS = '0'
      configHosts = { 'machine-b': {}, 'machine-a': { hostname: 'a.example', user: 'me' } }
      expect(await said()).not.toHaveProperty('oldMachine')
    } finally {
      delete target.doors
      configHosts = { 'machine-b': {} }
      if (was === undefined) delete process.env.WALNUT_HOST_RUNS_SESSIONS
      else process.env.WALNUT_HOST_RUNS_SESSIONS = was
    }
  })
})

describe('a resumed source job asking for the stop again while it runs', () => {
  it('is told the server is in its switch stop already, though its permission is gone by then', async () => {
    const { noteHandedOver, beginSwitchStop } = await import('../../../../src/core/leader/switch/final-stop.js')
    state = 'handed-over'
    noteHandedOver({ switchId: '20261129T150945-554e21', to: 'machine-b', peer: peer as never, commitDeadline: Date.now() + 120_000, stopWaitMs: 120_000, onStopWaitOver: () => {} })
    expect(beginSwitchStop('20261129T150945-554e21').ok).toBe(true)
    // The stop closed the permit (the 2026-11-29 rehearsal: the resume was told "does not hold the write permission").
    permit = null
    const r = await fetch(`${base}/api/leader/switch/final-stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ switchId: '20261129T150945-554e21' }) })
    expect(r.status).toBe(409)
    expect((await r.json() as { why?: string }).why).toBe('this server is in its switch stop already')
    // Another switch id is not this stop: the permit check answers as before.
    const other = await fetch(`${base}/api/leader/switch/final-stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ switchId: '20261129T150945-ffffff' }) })
    expect((await other.json() as { why?: string }).why).toBe('this server does not hold the write permission')
  })
})
