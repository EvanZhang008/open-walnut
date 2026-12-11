/**
 * Guard: a request that carries this replica's in-process credential never leaves this process,
 * whoever it names (replica/write-actor.ts replicaCallers, the rules front.ts gives the dispatcher).
 *
 * 2026-12-11: a trigger check's `walnut tools call trigger_list` names no session and no plugin job.
 * The dispatcher took only a call naming one of those as this host's own, so this one went to the
 * cloud companion (leading while the Mac was away) with the in-process credential, which only this
 * process knows: every check run got 401 "Invalid or revoked token". Each caller shape below is one
 * member of that class; a new header a caller sends must not make it a forwarded request.
 */
import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import http from 'node:http'
import type net from 'node:net'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getSelfCallToken, setSelfApiRoot } from '../../src/lib/self-api-root.js'
import { createDispatcher, type DispatchDeps } from '../../src/replica/dispatch.js'
import { replicaCallers } from '../../src/replica/write-actor.js'

/** Every shape of this host's own call: what its headers name beside the in-process credential. */
const CALLERS: Record<string, Record<string, string>> = {
  'a session': { 'x-walnut-caller-sid': 'aaaaaaaa-1111-4111-8111-111111111111' },
  'a plugin job': { 'x-walnut-caller-sid': 'external', 'x-walnut-plugin-id': 'acme', 'x-walnut-plugin-job': 'sync' },
  'a trigger check': { 'x-walnut-caller-sid': 'external', 'x-walnut-caller-trigger': 'tc-proof' },
  'a script with no session': { 'x-walnut-caller-sid': 'external', 'x-walnut-caller-kind': 'automation' },
  'a call naming nobody': {},
}

const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage
const rules = replicaCallers((token) => token === 'dev-token')

let self = ''
const servers: http.Server[] = []
let connects = 0

async function serve(route: DispatchDeps['route']): Promise<number> {
  const dispatcher = createDispatcher({
    route,
    asOf: () => 1,
    connect: async () => { connects++; throw new Error('a self call was forwarded') },
    suspect: () => {},
    ownUpgrade: (_req, socket) => { socket.end() },
    log: () => {},
    followerOp: async () => ({ ok: true, seq: 1 }),
    followerOpCap: () => true,
    ...rules,
  })
  const server = http.createServer((rq, res) => dispatcher.middleware(rq, res, () => {
    // The replica's own route: it answers here (a write would run through its replicaWrite).
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ here: true, write: !!rq.replicaWrite }))
  }))
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return (server.address() as net.AddressInfo).port
}

function call(port: number, method: string, p: string, headers: Record<string, string>): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const rq = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = ''
      res.on('data', (c) => { text += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null }))
    })
    rq.on('error', reject)
    rq.end(method === 'GET' ? undefined : '{}')
  })
}

const ports: Record<string, number> = {}
beforeAll(async () => {
  // A listening replica's own root, with its in-process credential on (server.ts on a host replica).
  setSelfApiRoot('http://127.0.0.1:45998', { credential: true })
  self = getSelfCallToken() ?? ''
  ports['the companion leads'] = await serve(() => ({ kind: 'companion', origin: 'https://companion.example' }))
  ports['the Mac leads'] = await serve(() => ({ kind: 'leader' }))
  ports['nobody leads'] = await serve(() => ({ kind: 'alone', why: 'mac-away' }))
})
afterAll(async () => {
  setSelfApiRoot(null)
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))))
})

describe('the in-process credential never leaves this process', () => {
  it('every caller shape with it is this process\'s own call and a known caller', () => {
    expect(self).toBeTruthy()
    for (const [who, headers] of Object.entries(CALLERS)) {
      const r = req({ authorization: `Bearer ${self}`, ...headers })
      expect({ who, self: rules.selfCall(r), known: rules.authorized(r) }).toEqual({ who, self: true, known: true })
    }
  })

  it('without it no header makes one: a device is known, anything else is neither', () => {
    for (const headers of Object.values(CALLERS)) {
      expect(rules.selfCall(req({ authorization: 'Bearer dev-token', ...headers }))).toBe(false)
      expect(rules.authorized(req({ authorization: 'Bearer dev-token', ...headers }))).toBe(true)
      expect(rules.selfCall(req({ authorization: 'Bearer forged', ...headers }))).toBe(false)
      expect(rules.authorized(req({ authorization: 'Bearer forged', ...headers }))).toBe(false)
      expect(rules.selfCall(req(headers))).toBe(false)
    }
  })

  it('answered here, never forwarded, for every caller shape, whoever leads, read or write', async () => {
    connects = 0
    for (const [lead, port] of Object.entries(ports)) {
      for (const [who, headers] of Object.entries(CALLERS)) {
        const h = { authorization: `Bearer ${self}`, ...headers }
        const read = await call(port, 'GET', '/api/v1/routines', h)
        expect({ lead, who, status: read.status, here: read.json?.here }).toEqual({ lead, who, status: 200, here: true })
        const write = await call(port, 'PATCH', '/api/v1/tasks/t1', h)
        expect({ lead, who, status: write.status, json: write.json }).toEqual({ lead, who, status: 200, json: { here: true, write: true } })
      }
    }
    expect(connects).toBe(0)
  })

  it('a WebSocket with it stays here too; a phone\'s goes to whoever leads', async () => {
    let own = 0
    const dispatcher = createDispatcher({
      route: () => ({ kind: 'companion', origin: 'https://companion.example' }),
      asOf: () => 1, connect: async () => { connects++; throw new Error('forwarded') }, suspect: () => {},
      ownUpgrade: (_req, socket) => { own++; socket.end() }, log: () => {}, ...rules,
    })
    connects = 0
    for (const headers of Object.values(CALLERS)) {
      dispatcher.upgrade(req({ authorization: `Bearer ${self}`, ...headers }), new PassThrough(), Buffer.alloc(0))
    }
    expect({ own, connects }).toEqual({ own: Object.keys(CALLERS).length, connects: 0 })
    dispatcher.upgrade(req({ authorization: 'Bearer dev-token' }), new PassThrough(), Buffer.alloc(0))
    await vi.waitFor(() => expect(connects).toBe(1))
  })

  // The rules above are what the real front gives its dispatcher, for every replica: never behind a
  // capability or an option (a gate on host-local-calls is how a trigger check's call was forwarded).
  it('front.ts spreads replicaCallers unconditionally into its dispatcher', () => {
    const src = fs.readFileSync(new URL('../../src/replica/front.ts', import.meta.url), 'utf8')
    const lines = src.split('\n').filter((l) => l.includes('replicaCallers('))
    expect(lines.map((l) => l.trim())).toEqual(['...replicaCallers((token) => verifyReplicaToken(token) !== null),'])
    expect(src).not.toMatch(/\bselfCall\s*:/)
    expect(src).not.toMatch(/\bauthorized\s*:/)
  })

  it('a phone\'s read still goes to whoever leads', async () => {
    connects = 0
    await call(ports['the companion leads']!, 'GET', '/api/v1/routines', { authorization: 'Bearer dev-token' }).catch(() => null)
    expect(connects).toBeGreaterThan(0)
  })
})
