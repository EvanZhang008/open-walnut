/**
 * A placed plugin's routes and agent tools, forwarded by the leader to the replica that runs it
 * (the experiment plugin_backend_on_host): core/plugins/backend-forward.ts and backend-op-forward.ts
 * on the leader's side, replica/backend-door.ts behind the replica's real leader door on the other,
 * joined by a real socket as the host link's stream would join them. Fake plugins and names only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import express, { Router } from 'express'
import http from 'node:http'
import net from 'node:net'
import request from 'supertest'
import { z } from 'zod'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { createMockPlugin } from '../plugin-test-utils.js'
import { createLeaderDoor } from '../../../src/replica/leader-door.js'
import { createBackendDoor } from '../../../src/replica/backend-door.js'
import type { DeviceCopy } from '../../../src/host-server/device-copy.js'
import { backendOpCatalogue, backendRouteForward, callBackendOp, forwardBackendRoute, type BackendForwardDeps } from '../../../src/core/plugins/backend-forward.js'
import { dropForwardedOps, forwardOpOf, forwardPluginOps } from '../../../src/core/plugins/backend-op-forward.js'
import { definePluginOp, getOp } from '../../../src/ops/registry.js'
import { executeOp } from '../../../src/ops/executor.js'
import { callPluginOp } from '../../../src/core/plugins/server-api.js'
import { ambientCallerOrigin, LOCAL_ORIGIN, withCallerOrigin } from '../../../src/lib/caller-origin.js'
import { JobRouteError } from '../../../src/core/plugin-jobs/serve.js'
import { createPluginBodyParser, createPluginRouteDispatcher } from '../../../src/web/plugin-route-dispatcher.js'
import { BACKEND_OP_PATH, BACKEND_OPS_PATH } from '../../../src/lib/plugin-backend-names.js'
import { actionSendId, withActionId } from '../../../src/core/plugins/outward-send.js'

const closers: Array<() => Promise<void>> = []
let doorPort = 0
let silentPort = 0
let fakeReplicaPort = 0

/** Listen on a free port; its close ends every socket it took, so a test's end never waits on one. */
function listen(server: net.Server): Promise<number> {
  const sockets = new Set<net.Socket>()
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  closers.push(() => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()) }))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)))
}
const connect = (port: number) => new Promise<net.Socket>((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1', () => resolve(s))
  s.once('error', reject)
})

beforeAll(async () => {
  // Machine A's replica: plugin `acme` runs there, `other` does not.
  const registry = new IntegrationRegistry()
  const router = Router()
  router.get('/', (req, res) => res.json({ from: 'machine-a', origin: req.headers['x-walnut-origin'] ?? null, auth: req.headers.authorization ?? null }))
  const echo = Router()
  echo.post('/', (req, res) => res.status(201).json({ got: req.body }))
  // A write that makes two sends, telling the ids they are counted under.
  const book = Router()
  book.post('/', (_req, res) => res.json({ ids: [actionSendId('acme-book'), actionSendId('acme-book')] }))
  registry.register('acme', createMockPlugin({ id: 'acme', httpRoutes: [{ method: 'get', path: '/status', handler: router }, { method: 'post', path: '/echo', handler: echo }, { method: 'post', path: '/book', handler: book }] }))
  registry.register('other', createMockPlugin({ id: 'other', httpRoutes: [{ method: 'get', path: '/status', handler: router }] }))
  const leaderDoor = createLeaderDoor({
    devices: { put: async () => ({}) } as unknown as DeviceCopy,
    pluginBackends: createBackendDoor({ registry, runs: (id) => id === 'acme' }),
  })
  const doorServer = net.createServer((s) => leaderDoor.accept(s))
  doorPort = await listen(doorServer)
  closers.push(() => leaderDoor.close())
  // On machine A, the plugin's own op (its agent tool).
  closers.push(async () => { d.dispose() })
  const d = definePluginOp('acme', {
    name: 'acme_hello', title: 'Hello', description: 'Says hello from machine A.',
    input: { name: z.string() },
    handler: async (args) => ({ hello: args.name, from: 'machine-a' }),
    tags: { readonly: true, remote: 'allow' },
  })
  // A tool a session on another host may not run, and one that calls it as plugin code does
  // (walnut.ops.call: as this machine, lowered by the origin in effect), telling the origin it ran under.
  const wipe = definePluginOp('acme', {
    name: 'acme_wipe', title: 'Wipe', description: 'Clears the cache on machine A.',
    input: {},
    handler: async () => ({ wiped: true }),
    tags: { readonly: true, remote: 'deny' },
  })
  const nested = definePluginOp('acme', {
    name: 'acme_nested', title: 'Nested', description: 'Runs the wipe from inside.',
    input: {},
    handler: async () => ({ origin: ambientCallerOrigin() ?? null, nested: await callPluginOp('acme', 'acme_wipe', {}, LOCAL_ORIGIN, undefined, 'plugin-code') }),
    tags: { readonly: true, remote: 'allow' },
  })
  const booking = definePluginOp('acme', {
    name: 'acme_book', title: 'Book', description: 'Books a slot on machine A.',
    input: {},
    handler: async () => ({ ids: [actionSendId('acme-book'), actionSendId('acme-book')] }),
    tags: { readonly: false, remote: 'allow' },
  })
  closers.push(async () => { wipe.dispose(); nested.dispose(); booking.dispose() })
  // A machine that takes the stream and never answers.
  const silent = net.createServer((s) => { s.on('error', () => {}) })
  silentPort = await listen(silent)
  // Another replica's door, for the tools forwarded under a name this process does not hold.
  const fake = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url === BACKEND_OPS_PATH) res.end(JSON.stringify({ ops: [{ name: 'beta_ping', title: 'Ping', description: 'Pings machine A.', inputSchema: { type: 'object', properties: { n: { type: 'number' } } }, readonly: false }, { name: 'task_get', title: 'Not its own', description: 'x', inputSchema: { type: 'object' }, readonly: true }] }))
      else if (req.url === BACKEND_OP_PATH) res.end(JSON.stringify({ ok: true, result: { pong: JSON.parse(body).args.n } }))
      else { res.statusCode = 404; res.end('{}') }
    })
  })
  const fakeServer = net.createServer((s) => fake.emit('connection', s))
  fakeReplicaPort = await listen(fakeServer)
})

afterAll(async () => { for (const c of closers.reverse()) await c() }, 20_000)

function deps(o: Partial<BackendForwardDeps> & { port?: number } = {}): BackendForwardDeps {
  return {
    heldOn: (id) => (id === 'acme' || id === 'other' || id === 'beta' ? 'marina' : null),
    open: (host) => (host === 'marina' ? connect(o.port ?? doorPort) : null),
    pluginName: (id) => (id === 'acme' ? 'Acme' : id),
    hostLabel: () => 'Marina',
    timeoutMs: 400,
    ...o,
  }
}
const get = (path: string, headers: Record<string, string> = {}) => ({ pluginId: 'acme', method: 'GET', path, headers, body: Buffer.alloc(0) })

let probes = 0
/** The call id the executor hands a handler of an op of this kind called under `callId`. */
async function proxyCallIdOf(tags: { readonly: boolean }, callId: string): Promise<string | null> {
  const name = `acme_probe_${++probes}`
  const probe = definePluginOp('acme', { name, title: 'Probe', description: 'Tells its call id.', input: {}, handler: async (_a, _c, caller) => ({ callId: caller?.callId ?? null }), tags: { ...tags, remote: 'allow' } })
  try {
    const r = await executeOp(name, {}, { origin: LOCAL_ORIGIN, callerPluginId: 'acme', callId })
    return (r as { result: { callId: string | null } }).result.callId
  } finally { probe.dispose() }
}

describe('a placed plugin\'s routes, forwarded', () => {
  it('reach the replica that runs it, run there for the leader\'s caller, never with the caller\'s credentials', async () => {
    const r = await forwardBackendRoute(deps(), get('/status', { 'x-walnut-origin': '__local__', authorization: 'Bearer secret' }))
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body.toString())).toEqual({ from: 'machine-a', origin: '__local__', auth: null })
    const posted = await forwardBackendRoute(deps(), { pluginId: 'acme', method: 'POST', path: '/echo', headers: { 'content-type': 'application/json' }, body: Buffer.from('{"a":1}') })
    expect(posted.status).toBe(201)
    expect(JSON.parse(posted.body.toString())).toEqual({ got: { a: 1 } })
  })

  it('run there under exactly the origin the leader forwarded, never a higher one', async () => {
    const seen = async (headers: Record<string, string>) => JSON.parse((await forwardBackendRoute(deps(), get('/status', headers))).body.toString()).origin
    // A session on another host stays that host; a paired client stays one; the person at the leader stays local.
    expect(await seen({ 'x-walnut-origin': 'host:devbox' })).toBe('host:devbox')
    expect(await seen({ 'x-walnut-origin': 'remote-http' })).toBe('remote-http')
    expect(await seen({ 'x-walnut-origin': '__local__' })).toBe('__local__')
    // None (an older leader): remote-http, as before. Anything that is no origin: the lowest class.
    expect(await seen({})).toBe('remote-http')
    expect(await seen({ 'x-walnut-origin': 'admin' })).toBe('unknown')
    expect(await seen({ 'x-walnut-origin': 'host:a, __local__' })).toBe('unknown')
  })

  it('a plugin the machine does not run there answers so, never a hang', async () => {
    const r = await forwardBackendRoute(deps(), { ...get('/status'), pluginId: 'other' })
    expect(r.status).toBe(404)
    expect(JSON.parse(r.body.toString())).toMatchObject({ code: 'plugin_not_here' })
  })

  it('the machine not connected: 503 at once, naming it', async () => {
    // The forward's deadline is ten minutes, longer than any test may run: only the at-once answer returns.
    const err = await forwardBackendRoute(deps({ open: () => null, timeoutMs: 600_000 }), get('/status')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(JobRouteError)
    expect(err).toMatchObject({ status: 503, code: 'host_reconnecting', message: 'Acme runs on Marina, which is not answering' })
  })

  it('the machine takes the request and never answers: answered within the deadline, a write as one that may have run', async () => {
    // The machine never answers: only the forward's own deadline can return each request.
    const read = await forwardBackendRoute(deps({ port: silentPort }), get('/status')).catch((e: unknown) => e)
    expect(read).toMatchObject({ status: 503, code: 'host_reconnecting', message: 'Acme runs on Marina, which is not answering' })
    const write = await forwardBackendRoute(deps({ port: silentPort }), { pluginId: 'acme', method: 'POST', path: '/echo', headers: {}, body: Buffer.from('{}') }).catch((e: unknown) => e)
    expect(write).toMatchObject({ status: 504, code: 'host_no_answer' })
    expect((write as Error).message).toContain('Acme runs on Marina, which is not answering; the change may have gone through there')
  })

  it('the leader\'s dispatcher forwards a held plugin\'s requests, and only while it is held', async () => {
    let held = true
    const forward = backendRouteForward(deps({ heldOn: (id) => (held && id === 'acme' ? 'marina' : null) }))
    const leader = new IntegrationRegistry()
    const app = express()
    app.use('/api/plugins/:pluginId', createPluginBodyParser(leader, false, forward.serves))
    app.use('/api/plugins', createPluginRouteDispatcher(leader, { forwards: forward }))
    app.use((_req, res) => { res.status(404).json({ error: 'not here' }) })
    const ok = await request(app).get('/api/plugins/acme/status')
    expect(ok.status).toBe(200)
    expect(ok.body.from).toBe('machine-a')
    held = false
    expect((await request(app).get('/api/plugins/acme/status')).status).toBe(404)
  })

  it('held with no machine running it yet (a boot hold, the record\'s hold): 503 with the words, never a 404', async () => {
    const why = 'Placed on Marina, the machine that led before the switch: it waits for that machine to say whether it runs it there.'
    const forward = backendRouteForward(deps({ heldOn: () => null, elsewhere: (id) => (id === 'acme' ? why : null) }))
    const leader = new IntegrationRegistry()
    const app = express()
    app.use('/api/plugins/:pluginId', createPluginBodyParser(leader, false, forward.serves))
    app.use('/api/plugins', createPluginRouteDispatcher(leader, { forwards: forward }))
    app.use((_req, res) => { res.status(404).json({ error: 'not here' }) })
    const held = await request(app).post('/api/plugins/acme/send').send({ k: 1 })
    expect(held.status).toBe(503)
    expect(held.headers['retry-after']).toBe('5')
    expect(held.body.error).toBe(`Acme does not run on this machine now: ${why}`)
    expect((await request(app).get('/api/plugins/zeta/status')).status).toBe(404)
  })
})

describe('a placed plugin\'s agent tools, forwarded', () => {
  it('its op list comes with input schemas, and a call runs on the machine that runs it', async () => {
    // The real deadline: the first op call there loads every core op.
    const slow = deps({ timeoutMs: 10_000 })
    const ops = await backendOpCatalogue(slow, 'acme')
    expect(ops.map((o) => o.name).sort()).toEqual(['acme_book', 'acme_hello', 'acme_nested', 'acme_wipe'])
    expect(ops.find((o) => o.name === 'acme_hello')!.inputSchema).toMatchObject({ type: 'object', properties: { name: { type: 'string' } } })
    expect(await callBackendOp(slow, 'acme', 'acme_hello', { name: 'marina' }, { readonly: true })).toMatchObject({ hello: 'marina', from: 'machine-a' })
    // A sign-in that ran out there is that machine's, not the leader's (real use looks for its letter).
    const signedOut = definePluginOp('acme', {
      name: 'acme_signed_out', title: 'Signed out', description: 'Its sign-in ran out.', input: {},
      handler: async () => { throw Object.assign(new Error('Sign in again.'), { authKind: 'sign-in-required' }) },
      tags: { readonly: true, remote: 'allow' },
    })
    try {
      await expect(callBackendOp(slow, 'acme', 'acme_signed_out', {}, { readonly: true })).rejects.toMatchObject({ message: 'Sign in again.', authKind: 'sign-in-required', authHost: slow.heldOn('acme') })
    } finally { signedOut.dispose() }
    // Never an op the plugin does not own there.
    await expect(callBackendOp(slow, 'acme', 'task_get', { id: 'x' }, { readonly: true })).rejects.toThrow(/acme has no op task_get on this machine/)
  })

  it('a tool runs there under the caller\'s origin here: a session on another host is refused a remote-deny op there as here, a local person is not', async () => {
    const slow = deps({ timeoutMs: 10_000 })
    const entry = (await backendOpCatalogue(slow, 'acme')).find((o) => o.name === 'acme_nested')!
    // The leader's own proxy of it (the name is taken in this one process, so it is built, not registered),
    // called as the executor calls a handler: under the call's origin.
    const proxy = forwardOpOf(slow, 'acme', entry)
    const viaLeader = (origin: string) => withCallerOrigin(origin, () => proxy.handler!({}, async () => ({}), { kind: 'agent' })) as Promise<{ origin: string; nested: { ok: boolean; message?: string; result?: unknown } }>
    // What the leader itself answers a session on another host for the remote-deny op.
    const here = await executeOp('acme_wipe', {}, { origin: 'host:devbox', callerPluginId: 'acme' })
    expect(here).toMatchObject({ ok: false, message: expect.stringMatching(/acme_wipe is local-only \(destructive\): a session on another host cannot run it/) })

    const remote = await viaLeader('host:devbox')
    expect(remote.origin).toBe('host:devbox')
    expect(remote.nested).toMatchObject({ ok: false, message: (here as { message: string }).message })

    const person = await viaLeader(LOCAL_ORIGIN)
    expect(person.origin).toBe(LOCAL_ORIGIN)
    expect(person.nested).toEqual({ ok: true, result: { wiped: true } })

    // A paired client stays one there; a call with no origin (an older leader) runs as remote-http, as before.
    expect((await viaLeader('remote-http')).origin).toBe('remote-http')
    expect(await callBackendOp(slow, 'acme', 'acme_nested', {}, { readonly: true })).toMatchObject({ origin: 'remote-http' })
    // A value that is no origin runs as the lowest class, refused as a remote host is.
    const odd = await callBackendOp(slow, 'acme', 'acme_nested', {}, { readonly: true, origin: 'admin' }) as { origin: string; nested: { ok: boolean } }
    expect(odd).toMatchObject({ origin: 'unknown', nested: { ok: false } })
  })

  // Review round 3 (R2): a copy of an agent's write forwarded again (its retry after a 504 "may have
  // gone through") drew new random send ids there, so the leader's permit counted it as a new send.
  it('a write runs there as the call the leader names: every copy of it makes the same sends, a call with no id new ones', async () => {
    const slow = deps({ timeoutMs: 10_000 })
    const derived = (id: string) => withActionId(id, () => [actionSendId('acme-book'), actionSendId('acme-book')])
    const entry = (await backendOpCatalogue(slow, 'acme')).find((o) => o.name === 'acme_book')!
    const proxy = forwardOpOf(slow, 'acme', entry)
    const viaLeader = (callId?: string) => proxy.handler!({}, async () => ({}), { kind: 'agent', ...(callId ? { callId } : {}) }) as Promise<{ ids: string[] }>
    const first = await viaLeader('oc-acmebook01')
    expect(first.ids).toEqual(derived('call:oc-acmebook01'))
    expect(new Set(first.ids).size).toBe(2)
    expect((await viaLeader('oc-acmebook01')).ids).toEqual(first.ids)
    expect((await viaLeader('oc-acmebook02')).ids).not.toContain(first.ids[0])
    expect((await viaLeader()).ids).not.toEqual((await viaLeader()).ids)
    // A value that is no call id names nothing: new ids, as with none.
    const odd = (await callBackendOp(slow, 'acme', 'acme_book', {}, { readonly: false, callId: 'not a call id' })) as { ids: string[] }
    expect(odd.ids).not.toEqual(derived('call:not a call id'))
    // The leader's executor hands a write's call id to the handler, a read's never.
    expect(await proxyCallIdOf({ readonly: false }, 'oc-acmebook03')).toBe('oc-acmebook03')
    expect(await proxyCallIdOf({ readonly: true }, 'oc-acmebook04')).toBeNull()
  })

  it('a route write runs there as the client\'s op id names it; a write without one makes new sends', async () => {
    const post = (headers: Record<string, string>) => forwardBackendRoute(deps(), { pluginId: 'acme', method: 'POST', path: '/book', headers: { 'content-type': 'application/json', ...headers }, body: Buffer.from('{}') })
      .then((r) => JSON.parse(r.body.toString()).ids as string[])
    const first = await post({ 'x-walnut-op-id': 'op-acme-book-1' })
    expect(first).toEqual(withActionId('op:op-acme-book-1', () => [actionSendId('acme-book'), actionSendId('acme-book')]))
    expect(await post({ 'x-walnut-op-id': 'op-acme-book-1' })).toEqual(first)
    expect(await post({})).not.toEqual(await post({}))
  })

  it('are registered here as forwards while it is held, only under its own prefix, and go when it runs here again', async () => {
    const names = await forwardPluginOps(deps({ port: fakeReplicaPort }), 'beta')
    expect(names).toEqual(['beta_ping'])
    const op = getOp('beta_ping')!
    expect(op.tags).toMatchObject({ readonly: false, remote: 'deny' })
    expect(await op.handler!({ n: 7 }, async () => ({}), { kind: 'agent' })).toEqual({ pong: 7 })
    dropForwardedOps('beta')
    expect(getOp('beta_ping')).toBeUndefined()
  })
})
