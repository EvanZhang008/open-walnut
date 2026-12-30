/** The cluster's API client (src/pods/kube.ts) against a stand-in HTTPS server on loopback, with a certificate made for the run. */
import fs from 'node:fs'
import https from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { inClusterKube } from '../../src/pods/kube.js'
import { PodsError } from '../../src/pods/protocol.js'
import { makeLoopbackCert } from '../helpers/loopback-tls.js'

interface Seen { method?: string; url?: string; auth?: string; type?: string; body: string }

let dir: string
let server: https.Server
let seen: Seen[]
let answer: (req: IncomingMessage, res: ServerResponse) => void

const json = (status: number, body: unknown) => (_: IncomingMessage, res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}
const setToken = (t: string) => fs.writeFileSync(path.join(dir, 'token'), t)
const failure = async (p: Promise<unknown>): Promise<PodsError> => {
  const err = await p.then(() => { throw new Error('it resolved') }, (e: unknown) => e)
  expect(err).toBeInstanceOf(PodsError)
  return err as PodsError
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-kube-'))
  const cert = makeLoopbackCert(dir)
  fs.copyFileSync(cert.certFile, path.join(dir, 'ca.crt'))
  server = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => parts.push(c))
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(parts).toString('utf8') })
      answer(req, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
  fs.rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  seen = []
  answer = json(200, {})
  setToken('token-one\n')
  vi.stubEnv('KUBERNETES_SERVICE_HOST', '127.0.0.1')
  vi.stubEnv('KUBERNETES_SERVICE_PORT', String((server.address() as AddressInfo).port))
})
afterEach(() => { vi.unstubAllEnvs() })

describe('inClusterKube', () => {
  it('reads the token from disk again for every request', async () => {
    const kube = inClusterKube({ dir })
    await kube.get('/a')
    setToken('token-two\n')
    await kube.get('/b')
    expect(seen.map((s) => s.auth)).toEqual(['Bearer token-one', 'Bearer token-two'])
  })

  it('answers the parsed JSON of a 2xx, characters split across chunks included, and {} for an empty one', async () => {
    const kube = inClusterKube({ dir })
    const text = Buffer.from(JSON.stringify({ items: ['é'] }))
    const cut = text.indexOf(0xc3) + 1
    answer = (_, res) => { res.writeHead(200); res.write(text.subarray(0, cut)); setTimeout(() => res.end(text.subarray(cut)), 20) }
    expect(await kube.get('/api/v1/pods?x=1')).toEqual({ items: ['é'] })
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/api/v1/pods?x=1', type: undefined, body: '' })
    answer = (_, res) => { res.writeHead(202).end() }
    expect(await kube.get('/empty')).toEqual({})
  })

  it('posts JSON, and patches with the merge-patch content type', async () => {
    const kube = inClusterKube({ dir })
    answer = json(201, { made: true })
    expect(await kube.post('/p', { name: 'é' })).toEqual({ made: true })
    await kube.patch('/p/one', { spec: { mode: null } })
    expect(seen[0]).toMatchObject({ method: 'POST', type: 'application/json', body: '{"name":"é"}' })
    expect(seen[1]).toMatchObject({ method: 'PATCH', url: '/p/one', type: 'application/merge-patch+json', body: '{"spec":{"mode":null}}' })
  })

  it('reports a 404 as not_found with the server\'s message', async () => {
    answer = json(404, { kind: 'Status', message: 'pods "one" not found' })
    expect(await failure(inClusterKube({ dir }).get('/one'))).toMatchObject({ status: 404, code: 'not_found', message: 'pods "one" not found' })
  })

  it.each([401, 403, 409, 422, 500, 503])('reports a %i as cluster with the status and the server\'s message', async (status) => {
    answer = json(status, { kind: 'Status', message: 'because of this' })
    expect(await failure(inClusterKube({ dir }).post('/x', {}))).toMatchObject({ status: 502, code: 'cluster', message: `The cluster refused (${status}): because of this` })
  })

  it('quotes the start of an error that is not JSON', async () => {
    answer = (_, res) => { res.writeHead(502).end('bad gateway '.repeat(100)) }
    const err = await failure(inClusterKube({ dir }).get('/x'))
    expect(err.code).toBe('cluster')
    expect(err.message).toBe(`The cluster refused (502): ${'bad gateway '.repeat(100).slice(0, 300)}`)
  })

  it('counts a delete of something gone as done, and still reports any other refusal', async () => {
    const kube = inClusterKube({ dir })
    await expect(kube.del('/there')).resolves.toBeUndefined()
    answer = json(404, { message: 'gone' })
    await expect(kube.del('/gone')).resolves.toBeUndefined()
    expect(seen.map((s) => s.method)).toEqual(['DELETE', 'DELETE'])
    answer = json(403, { message: 'not yours' })
    expect(await failure(kube.del('/kept'))).toMatchObject({ code: 'cluster', message: 'The cluster refused (403): not yours' })
  })

  describe('when no whole answer comes, it is a cluster error too', () => {
    it('a 2xx that is not JSON', async () => {
      answer = (_, res) => { res.writeHead(200).end('<html>') }
      expect((await failure(inClusterKube({ dir }).get('/x'))).code).toBe('cluster')
    })
    it('a connection cut before the answer', async () => {
      answer = (req) => { req.socket.destroy() }
      expect((await failure(inClusterKube({ dir }).get('/x'))).code).toBe('cluster')
    })
    it('a connection cut inside the answer', async () => {
      answer = (req, res) => { res.writeHead(200, { 'content-length': '100' }); res.write('{"a":'); setTimeout(() => req.socket.destroy(), 20) }
      expect((await failure(inClusterKube({ dir }).get('/x'))).code).toBe('cluster')
    })
    it('silence before the answer', async () => {
      answer = () => {}
      expect(await failure(inClusterKube({ dir, timeoutMs: 200 }).get('/x'))).toMatchObject({ code: 'cluster', message: 'the cluster did not answer in 0.2 s' })
    })
    it('silence inside the answer', async () => {
      answer = (_, res) => { res.writeHead(200); res.write('{"a":') }
      expect(await failure(inClusterKube({ dir, timeoutMs: 200 }).get('/x'))).toMatchObject({ code: 'cluster', message: 'the cluster did not answer in 0.2 s' })
    })
    it('a token that cannot be read', async () => {
      fs.rmSync(path.join(dir, 'token'))
      expect((await failure(inClusterKube({ dir }).get('/x'))).code).toBe('cluster')
      expect(seen).toEqual([])
    })
    it('a server whose certificate the account\'s CA did not sign', async () => {
      const other = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-kube-other-'))
      try {
        fs.copyFileSync(makeLoopbackCert(other).certFile, path.join(other, 'ca.crt'))
        fs.writeFileSync(path.join(other, 'token'), 't')
        expect((await failure(inClusterKube({ dir: other }).get('/x'))).code).toBe('cluster')
        expect(seen).toEqual([])
      } finally { fs.rmSync(other, { recursive: true, force: true }) }
    })
  })

  it('refuses to start outside a cluster', () => {
    vi.stubEnv('KUBERNETES_SERVICE_HOST', '')
    expect(() => inClusterKube({ dir })).toThrow('Not in a cluster')
  })
})
