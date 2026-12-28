/**
 * The HTTP server closes in bounded time whatever is still open on it
 * (src/web/http-close.ts). 2026-11-10: every deploy's graceful shutdown ran into
 * the 7 s bail, waiting on a long poll still open. One case per kind of open
 * connection: a request still being answered, an idle keep-alive socket, a
 * request whose headers never finished arriving, and an open stream.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { closeHttpServer, HTTP_DRAIN_GRACE_MS, HTTP_KEEP_ALIVE_MS, keepIdleConnections } from '../../src/web/http-close.js'
import { timersRanOut, withTimersStopped } from '../helpers/wall-clock-cures.js'

const servers: http.Server[] = []
const sockets: net.Socket[] = []
afterEach(() => {
  for (const s of sockets.splice(0)) s.destroy()
  for (const s of servers.splice(0)) { s.closeAllConnections?.(); s.close() }
})

/** Resolves once the server holds the connection or request it names: the tests wait on that, never on a clock. */
interface Seen { request: (url: string) => Promise<void>; connection: () => Promise<void> }

async function serve(): Promise<{ server: http.Server; port: number; seen: Seen }> {
  const waiters = new Map<string, Array<() => void>>()
  const hit = (key: string) => { for (const w of waiters.get(key) ?? []) w(); waiters.delete(key) }
  const seenOnce = (key: string) => new Promise<void>((r) => { waiters.set(key, [...(waiters.get(key) ?? []), r]) })
  const server = http.createServer((req, res) => {
    hit(`req:${req.url}`)
    if (req.url === '/hang') return // a long poll that outlives any shutdown
    if (req.url === '/stream') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return }
    if (req.url === '/slow') { setTimeout(() => res.end('late'), 200); return }
    res.end('ok')
  })
  server.on('connection', () => hit('conn'))
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const seen: Seen = { request: (url) => seenOnce(`req:${url}`), connection: () => seenOnce('conn') }
  return { server, port: (server.address() as net.AddressInfo).port, seen }
}

/** Write `text` on a raw socket and wait until it is accepted. */
async function raw(port: number, text: string): Promise<net.Socket> {
  const s = net.connect(port, '127.0.0.1')
  sockets.push(s)
  s.on('error', () => {})
  await new Promise<void>((r) => s.once('connect', () => r()))
  s.write(text)
  return s
}

/**
 * Closes `server` with what each case holds open on it, which never ends by itself (a request never
 * answered, a socket the test keeps, headers never finished, a stream never ended): a close that
 * waited on it would never settle and the test would fail on its timeout, so settling at all proves
 * it is bounded, on any machine. `ranOut` names the timers that ran out meanwhile (the grace).
 */
async function close(server: http.Server, opts?: Parameters<typeof closeHttpServer>[1]): Promise<number[]> {
  const { outcome, ranOut } = await timersRanOut(() => closeHttpServer(server, opts))
  expect(outcome.status).toBe('fulfilled')
  return ranOut
}

describe('closeHttpServer', () => {
  it('a request still being answered is cut after the grace', async () => {
    const { server, port, seen } = await serve()
    const held = seen.request('/hang')
    await raw(port, 'GET /hang HTTP/1.1\r\nHost: x\r\n\r\n')
    await held
    // Cut by the grace's own timer, once it ran out: the request had its grace first.
    expect(await close(server)).toContain(HTTP_DRAIN_GRACE_MS)
  })

  it('an idle keep-alive socket does not hold it', async () => {
    const { server, port } = await serve()
    const s = await raw(port, 'GET / HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n')
    await new Promise<void>((r) => s.once('data', () => r()))
    await close(server)
  })

  it('a request whose headers never finished does not hold it', async () => {
    const { server, port, seen } = await serve()
    const accepted = seen.connection()
    await raw(port, 'POST /x HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n')
    await accepted
    await close(server)
  })

  it('an open stream does not hold it', async () => {
    const { server, port } = await serve()
    const s = await raw(port, 'GET /stream HTTP/1.1\r\nHost: x\r\n\r\n')
    await new Promise<void>((r) => s.once('data', () => r()))
    await close(server)
  })

  it('a short request in flight still gets its answer', async () => {
    const { server, port, seen } = await serve()
    const arrived = seen.request('/slow')
    const answer = new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/slow', agent: false }, (res) => {
        let body = ''
        res.on('data', (c) => { body += c })
        res.on('end', () => resolve(body))
      }).on('error', reject)
    })
    await arrived
    const closing = closeHttpServer(server)
    expect(await answer).toBe('late')
    await closing
  })

  it('dropConnections cuts everything at once', async () => {
    const { server, port, seen } = await serve()
    const held = seen.request('/hang')
    await raw(port, 'GET /hang HTTP/1.1\r\nHost: x\r\n\r\n')
    await held
    // With setTimeout stopped, a close that waited for the grace would never settle: it waits on no timer.
    await withTimersStopped(() => closeHttpServer(server, { dropConnections: true }))
  })
})

describe('keepIdleConnections', () => {
  it('tells the client the connection stays open past what a tunnel or a proxy keeps', async () => {
    const { server, port } = await serve()
    keepIdleConnections(server)
    const s = await raw(port, 'GET / HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n')
    const head = await new Promise<string>((r) => s.once('data', (d) => r(String(d))))
    expect(HTTP_KEEP_ALIVE_MS).toBeGreaterThan(90_000)
    expect(head).toMatch(new RegExp(`^Keep-Alive: timeout=${HTTP_KEEP_ALIVE_MS / 1000}\\b`, 'im'))
  })

  it('every server that serves the app keeps its idle connections', () => {
    for (const [file, made] of [['web/server.ts', 'httpServer)'], ['web/connect-door.ts', 'http.createServer((req, res) => opts.app(req, res))'],
      ['web/expose-runtime.ts', 'http.createServer((req, res) => { if (!answerTunnelProbe('], ['replica/console-door.ts', 'http.createServer(handler)']]) {
      expect(fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8'), file).toContain(`keepIdleConnections(${made}`)
    }
  })
})
