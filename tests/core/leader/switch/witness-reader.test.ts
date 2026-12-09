/**
 * Remote witnesses are read by a running leader server, never by a command-line process: the server's
 * runtime reads them over its own links (GET /api/leader/witnesses), and the switch preflight and
 * `walnut leader status` ask it. With none running the reader says so. A world of three remote witnesses
 * on loopback doors, a real runtime and the real route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { blankEvidence, startWitnessMachine, loopbackCall, type WitnessMachine } from '../../../helpers/witness-machines.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { setUpRemoteWitness } from '../../../../src/core/leader/switch/witness-transport.js'
import { NoLeaderServerToRead, makeWitnessReader } from '../../../../src/core/leader/switch/witness-reader.js'
import { PREFLIGHT_READ_WAIT_MS } from '../../../../src/core/leader/switch/source-job.js'
import type { RemoteCall } from '../../../../src/core/leader/switch/witness-transport.js'
import type { LeaderSwitchSettings, RemoteWitnessPlace } from '../../../../src/core/leader/switch/settings.js'

let current: { runtime: PermitRuntime; machine: string; trial: boolean } | null = null
vi.mock('../../../../src/core/leader/switch/boot.js', () => ({ currentLeaderPermit: () => current }))

const WALNUT = 'walnut-test-1'
const LIST = ['w1', 'w2', 'w3']
const PLACES: RemoteWitnessPlace[] = LIST.map((id, i) => ({ id, host: `m${i + 1}` }))

let root = ''
let machines: WitnessMachine[] = []
let settings: LeaderSwitchSettings
let runtime: PermitRuntime | null = null
let server: http.Server | null = null
let base = ''

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'witness-reader-'))
  machines = await Promise.all(PLACES.map((p) => startWitnessMachine({ host: p.host, root: path.join(root, p.host), walnutId: WALNUT })))
  const call = loopbackCall(Object.fromEntries(machines.map((m) => [m.host, m])))
  for (const p of PLACES) await setUpRemoteWitness(p, LIST, WALNUT, blankEvidence(LIST, p.id), call)
  settings = {
    witnesses: PLACES,
    machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standbyDir: path.join(root, id, 'standby'), port: 4900 + i })),
    backWindowHours: 24,
    // The default parameters: a witness machine serves with them (the settings never change them), and refuses a record of another validity.
    params: { ...DEFAULT_PERMIT_PARAMS },
  }
  fs.mkdirSync(settings.machines[0]!.home, { recursive: true })
  runtime = await startPermitRuntime({ home: settings.machines[0]!.home, holderId: 'machine-a', settings, trial: false, net: { remote: call, walnutId: WALNUT } })
  current = { runtime, machine: 'machine-a', trial: false }
  const { leaderSwitchRouter } = await import('../../../../src/web/routes/leader-switch.js')
  const app = express()
  app.use('/api/leader', leaderSwitchRouter)
  server = http.createServer(app)
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
})
afterEach(async () => {
  await runtime?.stop()
  setOutwardDoorChecker(null)
  current = null
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server?.closeAllConnections?.()
  await Promise.all(machines.map((m) => m.close()))
  fs.rmSync(root, { recursive: true, force: true })
})

const api = (method: string, urlPath: string) => fetch(`${base}${urlPath}`, { method }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) as unknown }))

describe('reading remote witnesses through the running leader server', () => {
  it('the server leads on three remote witnesses and its route returns the record a majority holds', async () => {
    expect(runtime!.decision, JSON.stringify(runtime!.status())).toMatchObject({ kind: 'lead' })
    const r = await api('GET', '/api/leader/witnesses')
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ok: true, agreed: true, answered: 3, of: 3, standing: { holder: 'machine-a', by: 'machine-a' }, leading: true, behind: [] })
  })

  it('the reader carries what the server says of the witnesses behind it, and whether it leads (the preflight waits on them)', async () => {
    const read = makeWitnessReader('machine-a-switch-reader', settings, () => [{ api }])
    expect(await read()).toMatchObject({ answered: 3, leading: true, behind: [] })
    // As a server answers: a witness behind, then a server that no longer leads (no list: not known).
    const told = (json: unknown) => makeWitnessReader('r', settings, () => [{ api: async () => ({ status: 200, json }) }])()
    expect(await told({ ok: true, agreed: true, answered: 3, standing: null, leading: true, behind: ['w2'] })).toEqual({ standing: null, answered: 3, leading: true, behind: ['w2'] })
    expect(await told({ ok: true, agreed: true, answered: 3, standing: null, leading: false })).toEqual({ standing: null, answered: 3, leading: false })
    // Who answered, from the server's sightings: a witness found absent (it holds nothing) is no answer of a record.
    const sightings = [{ witness: 'w1', held: true, epoch: 0 }, { witness: 'w3', held: true, epoch: 0 }, { witness: 'w2', held: false, epoch: null, absent: true }]
    expect(await told({ ok: true, agreed: true, answered: 2, standing: null, leading: true, behind: [], sightings })).toEqual({ standing: null, answered: 2, leading: true, behind: [], heard: ['w1', 'w3'] })
    // The real route says it too.
    expect(await read()).toMatchObject({ heard: ['w1', 'w2', 'w3'] })
  })

  it('the reader returns it, and the preflight rule (a majority answered, the old leader named) holds with one witness down', async () => {
    machines[2]!.setUp(false)
    const read = makeWitnessReader('machine-a-switch-reader', settings, () => [{ api }])
    const got = await read()
    expect(got.answered).toBe(2)
    expect(got.standing).toMatchObject({ holder: 'machine-a' })
  })

  it('with no server to ask it says so plainly, and does not read the witnesses itself', async () => {
    const read = makeWitnessReader('machine-a-switch-reader', settings, () => [])
    await expect(read()).rejects.toBeInstanceOf(NoLeaderServerToRead)
    await expect(read()).rejects.toThrow(/no running leader server here reads them, and no majority of them is reached without a leader link/)
    // The switch's own read (a machine's ways a and b) is asked next: its reading when it has a majority, else the same refusal.
    const reading = { standing: null, answered: 2 }
    await expect(makeWitnessReader('r', settings, () => [], async () => reading)()).resolves.toEqual(reading)
    await expect(makeWitnessReader('r', settings, () => [], async () => null)()).rejects.toBeInstanceOf(NoLeaderServerToRead)
    // A server that is down answers no differently.
    const dead = makeWitnessReader('x', settings, () => [{ api: () => Promise.reject(new Error('ECONNREFUSED')) }])
    await expect(dead()).rejects.toBeInstanceOf(NoLeaderServerToRead)
  })

  it('the preflight\'s read hears a witness whose door just went down over its link; a one-ask read does not', async () => {
    // Each witness has a door (way b, tried first) and a link (way c) to the same record. While the doors answer, the
    // leader's reads go by them; then w3's door closes every connection at once (the no-link e2e's red control: dev box 2's
    // door down, A's link to it up). The leader still reaches w3, so the switch's preflight must count it.
    await runtime!.stop()
    const link = loopbackCall(Object.fromEntries(machines.map((m) => [m.host, m])))
    const doorDown = new Set<string>()
    const doorAsked: string[] = []
    const door: RemoteCall = (place, urlPath, body, done) => {
      doorAsked.push(place.id)
      if (doorDown.has(place.id)) { done(null); return }
      return link(place, urlPath, body, done)
    }
    const twoWays = { ...settings, witnesses: PLACES.map((p) => ({ ...p, url: `https://${p.host}.invalid/leader-witness`, key: 'k'.repeat(43) })) }
    const start = () => startPermitRuntime({ home: settings.machines[0]!.home, holderId: 'machine-a', settings: twoWays, trial: false, net: { remote: link, direct: door, walnutId: WALNUT } })
    const read = makeWitnessReader('machine-a-source-job', twoWays, () => [{ api }])
    for (const [waitMs, answered] of [[undefined, 2], [PREFLIGHT_READ_WAIT_MS, 3]] as const) {
      // A fresh leader each time: its reads went by the doors, and w3's door is the way it would ask next.
      await runtime!.stop()
      doorDown.clear()
      runtime = await start()
      current = { runtime, machine: 'machine-a', trial: false }
      expect(runtime.decision, JSON.stringify(runtime.status())).toMatchObject({ kind: 'lead' })
      expect(await read()).toMatchObject({ answered: 3 })
      doorDown.add('w3')
      doorAsked.length = 0
      const got = await read(waitMs)
      expect(doorAsked, `wait ${waitMs}`).toContain('w3')
      expect(got, `wait ${waitMs}`).toMatchObject({ answered, standing: { holder: 'machine-a' } })
    }
  }, 30_000)

  it('a trial start or no permit runtime answers 409: it cannot read remote witnesses', async () => {
    current = { ...current!, trial: true }
    expect((await api('GET', '/api/leader/witnesses')).status).toBe(409)
    current = null
    expect((await api('GET', '/api/leader/witnesses')).status).toBe(409)
  })

  it('all-local witnesses are read in this process, with no server at all', async () => {
    const local = { ...settings, witnesses: [{ id: 'w1', dir: path.join(root, 'nope') }, { id: 'w2', dir: path.join(root, 'nope2') }, { id: 'w3', dir: path.join(root, 'nope3') }] }
    const got = await makeWitnessReader('x', local, () => [])()
    expect(got.answered).toBe(0)
  })
})
