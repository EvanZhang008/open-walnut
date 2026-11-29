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
import { dropForwardedOps, forwardPluginOps } from '../../../src/core/plugins/backend-op-forward.js'
import { definePluginOp, getOp } from '../../../src/ops/registry.js'
import { JobRouteError } from '../../../src/core/plugin-jobs/serve.js'
import { createPluginBodyParser, createPluginRouteDispatcher } from '../../../src/web/plugin-route-dispatcher.js'
import { BACKEND_OP_PATH, BACKEND_OPS_PATH } from '../../../src/lib/plugin-backend-names.js'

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
  registry.register('acme', createMockPlugin({ id: 'acme', httpRoutes: [{ method: 'get', path: '/status', handler: router }, { method: 'post', path: '/echo', handler: echo }] }))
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

describe('a placed plugin\'s routes, forwarded', () => {
  it('reach the replica that runs it, run there for the caller lowered to remote, never with the caller\'s credentials', async () => {
    const r = await forwardBackendRoute(deps(), get('/status', { 'x-walnut-origin': '__local__', authorization: 'Bearer secret' }))
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body.toString())).toEqual({ from: 'machine-a', origin: 'remote-http', auth: null })
    const posted = await forwardBackendRoute(deps(), { pluginId: 'acme', method: 'POST', path: '/echo', headers: { 'content-type': 'application/json' }, body: Buffer.from('{"a":1}') })
    expect(posted.status).toBe(201)
    expect(JSON.parse(posted.body.toString())).toEqual({ got: { a: 1 } })
  })

  it('a plugin the machine does not run there answers so, never a hang', async () => {
    const r = await forwardBackendRoute(deps(), { ...get('/status'), pluginId: 'other' })
    expect(r.status).toBe(404)
    expect(JSON.parse(r.body.toString())).toMatchObject({ code: 'plugin_not_here' })
  })

  it('the machine not connected: 503 at once, naming it', async () => {
    const at = Date.now()
    const err = await forwardBackendRoute(deps({ open: () => null }), get('/status')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(JobRouteError)
    expect(err).toMatchObject({ status: 503, code: 'host_reconnecting', message: 'Acme runs on Marina, which is not answering' })
    expect(Date.now() - at).toBeLessThan(200)
  })

  it('the machine takes the request and never answers: answered within the deadline, a write as one that may have run', async () => {
    const at = Date.now()
    const read = await forwardBackendRoute(deps({ port: silentPort }), get('/status')).catch((e: unknown) => e)
    expect(read).toMatchObject({ status: 503, code: 'host_reconnecting', message: 'Acme runs on Marina, which is not answering' })
    const write = await forwardBackendRoute(deps({ port: silentPort }), { pluginId: 'acme', method: 'POST', path: '/echo', headers: {}, body: Buffer.from('{}') }).catch((e: unknown) => e)
    expect(write).toMatchObject({ status: 504, code: 'host_no_answer' })
    expect((write as Error).message).toContain('Acme runs on Marina, which is not answering; the change may have gone through there')
    expect(Date.now() - at).toBeLessThan(3_000)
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
})

describe('a placed plugin\'s agent tools, forwarded', () => {
  it('its op list comes with input schemas, and a call runs on the machine that runs it', async () => {
    // The real deadline: the first op call there loads every core op.
    const slow = deps({ timeoutMs: 10_000 })
    const ops = await backendOpCatalogue(slow, 'acme')
    expect(ops.map((o) => o.name)).toEqual(['acme_hello'])
    expect(ops[0]!.inputSchema).toMatchObject({ type: 'object', properties: { name: { type: 'string' } } })
    expect(await callBackendOp(slow, 'acme', 'acme_hello', { name: 'marina' }, { readonly: true })).toMatchObject({ hello: 'marina', from: 'machine-a' })
    // Never an op the plugin does not own there.
    await expect(callBackendOp(slow, 'acme', 'task_get', { id: 'x' }, { readonly: true })).rejects.toThrow(/acme has no op task_get on this machine/)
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
