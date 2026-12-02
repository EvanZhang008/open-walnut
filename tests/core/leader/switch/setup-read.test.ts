/**
 * A setup's read of the witnesses it picked, before the save (core/leader/switch/setup-read.ts): a real permit client
 * over a real companion door (TLS on loopback, records on disk) and two hosts' witness routes reached as over the door
 * each host dialed. Each witness is told apart as a first setup will judge it: empty, holding a record of an earlier
 * setup, keeping only a key, a door that keeps a key the read does not have, a host that has not dialed in.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import express from 'express'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createWitnessDoorRouter } from '../../../../src/web/routes/witness-door.js'
import { directWitnessCall } from '../../../../src/core/leader/switch/witness-direct.js'
import { serveWitnessCall, setUpMachineWitness, witnessDir } from '../../../../src/core/leader/switch/witness-route.js'
import { WITNESS_DOOR_PATH } from '../../../../src/core/leader/switch/witness-wire.js'
import { dialedDoorCall, readPickedWitnesses, refusalWords } from '../../../../src/core/leader/switch/setup-read.js'
import { proofSecret } from '../../../../src/utils/hmac-proof.js'
import { blankEvidence } from '../../../helpers/witness-machines.js'
import { httpsDoorPost, makeLoopbackCert, startTlsFront, type LoopbackCert, type TlsFront } from '../../../helpers/loopback-tls.js'

const WALNUT = 'walnut-setup-read-1'
const LIST = ['w1', 'w2', 'w3']
let base = ''
let cert: LoopbackCert
let post: ReturnType<typeof httpsDoorPost>
let server: http.Server
let front: TlsFront
let doorUrl = ''
const rootOf = (name: string) => path.join(base, name, 'leader-witness')

/** A host's service answering witness calls on the socket it dialed (replica/leader-door.ts), for the hosts in `roots`. */
const dialedTo = (roots: Record<string, string>) => (host: string) => (roots[host]
  ? (_m: string, p: string, body: unknown) => serveWitnessCall(p, body, () => ({ via: 'host-door', machineId: host, verifiedWalnutId: WALNUT }), { walnutId: () => WALNUT, root: roots[host]! })
    .then((r) => ({ status: r.status, body: r.body as unknown }))
  : null)

const entries = [{ id: 'w1', machine: 'm-cloud', host: 'cloud-box' }, { id: 'w2', url: '' }, { id: 'w3', machine: 'm-spare', host: 'spare-box' }]
const read = (roots: Record<string, string>, url = doorUrl) => readPickedWitnesses(entries.map((e) => ('url' in e ? { ...e, url } : e)), {
  waitMs: 3_000, walnutId: WALNUT, dialed: dialedTo(roots), direct: directWitnessCall({ post, walnutId: async () => WALNUT }),
})
const seen = (r: Awaited<ReturnType<typeof read>>) => Object.fromEntries(r.map((x) => [x.id, x.seen]))

beforeAll(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-read-'))
  cert = makeLoopbackCert(path.join(base, 'tls'))
  post = httpsDoorPost(cert)
  for (const n of ['cloud', 'spare', 'spare-key', 'spare-old', 'door']) fs.mkdirSync(rootOf(n), { recursive: true })
  const app = express()
  app.use(WITNESS_DOOR_PATH, createWitnessDoorRouter({ root: rootOf('door') }))
  server = http.createServer(app)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  front = await startTlsFront(cert, () => (server.address() as net.AddressInfo).port)
  doorUrl = `https://127.0.0.1:${front.port}${WITNESS_DOOR_PATH}`
})

afterAll(async () => {
  post?.agent.destroy()
  await front?.close()
  await new Promise<void>((r) => { server?.closeAllConnections?.(); server?.close(() => r()) })
  fs.rmSync(base, { recursive: true, force: true })
})

describe('the setup\'s read of its picked witnesses', () => {
  it('three places that hold nothing: each absent, the door\'s with a key the read made up', async () => {
    expect(seen(await read({ 'cloud-box': rootOf('cloud'), 'spare-box': rootOf('spare') }))).toEqual({ w1: 'absent', w2: 'absent', w3: 'absent' })
  })

  it('a host whose witness was set up before: blank (never granted); one that keeps only a key: unreached', async () => {
    expect((await setUpMachineWitness(rootOf('spare-old'), { v: 1, walnutId: WALNUT, witness: 'w3', list: LIST, evidence: blankEvidence(LIST, 'w3') })).status).toBe(200)
    const dir = witnessDir(rootOf('spare-key'), WALNUT, 'w3')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'witness-key'), `${proofSecret()}\n`, { mode: 0o600 })
    expect(seen(await read({ 'cloud-box': rootOf('cloud'), 'spare-box': rootOf('spare-old') })).w3).toBe('blank')
    expect(seen(await read({ 'cloud-box': rootOf('cloud'), 'spare-box': rootOf('spare-key') })).w3).toBe('unreached')
  })

  it('a door that keeps a witness of this Walnut (its own key): the read cannot know what it holds, unreached', async () => {
    expect((await setUpMachineWitness(rootOf('door'), { v: 1, walnutId: WALNUT, witness: 'w2', list: LIST, evidence: blankEvidence(LIST, 'w2'), key: proofSecret() })).status).toBe(200)
    expect(seen(await read({ 'cloud-box': rootOf('cloud'), 'spare-box': rootOf('spare') })).w2).toBe('unreached')
  })

  it('a host that has not dialed this server\'s door, and a door that does not answer: unreached', async () => {
    const r = seen(await read({ 'cloud-box': rootOf('cloud') }, 'https://127.0.0.1:1/leader-witness'))
    expect(r).toEqual({ w1: 'absent', w2: 'unreached', w3: 'unreached' })
  })

  it('the dialed way only: the Walnut id rides each call, and a host not dialed in gets no call', async () => {
    const bodies: unknown[] = []
    const call = dialedDoorCall((h) => (h === 'old-box' ? async (_m, _p, body) => { bodies.push(body); return { status: 403, body: { error: 'not_callable' } } } : null), WALNUT)
    const answer = await new Promise((resolve) => { call({ id: 'w1', host: 'old-box' }, '/x', { v: 1, witness: 'w1', request: { type: 'read' } } as never, resolve) })
    expect(answer).toEqual({ status: 403, body: { error: 'not_callable' } })
    expect(bodies).toEqual([{ v: 1, witness: 'w1', request: { type: 'read' }, walnutId: WALNUT }])
    const none = await new Promise((resolve) => { call({ id: 'w1', host: 'other' }, '/x', {} as never, resolve) })
    expect(none).toBeNull()
  })

  it('a witness that refuses the read is named with why: an older service or the experiment off, a door that keeps its own key', async () => {
    const old = (host: string) => (host === 'cloud-box' ? async () => ({ status: 403, body: { ok: false, error: 'not_callable' } }) : dialedTo({ 'spare-box': rootOf('spare') })(host))
    const r = await readPickedWitnesses(entries.map((e) => ('url' in e ? { ...e, url: doorUrl } : e)), { waitMs: 3_000, walnutId: WALNUT, dialed: old, direct: directWitnessCall({ post, walnutId: async () => WALNUT }) })
    expect(r.find((x) => x.id === 'w1')).toEqual({ id: 'w1', seen: 'unreached', why: refusalWords(403, 'not_callable') })
    expect(refusalWords(403, 'not_callable')).toContain('an older version, or the experiment Switchable leader off there')
    expect(refusalWords(404, 'not_a_witness')).toContain('under another key')
    expect(refusalWords(undefined, undefined)).toBeNull()
  })
})
