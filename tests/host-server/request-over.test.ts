/**
 * requestOver (src/core/host-server/request-over.ts) bounds its own wait: a stream that is already connected (a
 * daemon's relayed stream, a unix socket) gets no socket timeout from http.request's `timeout` option, so a peer that
 * takes the connection and never answers would hold the caller for good. The bound is idle time: a long answer or
 * upload that keeps moving is never cut. Real unix sockets on a temp dir.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { TOTAL_FACTOR, requestOver } from '../../src/core/host-server/request-over.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rq-over-'))
const servers: net.Server[] = []
const peers: net.Socket[] = []
afterAll(async () => {
  for (const p of peers) p.destroy()
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()))
  fs.rmSync(base, { recursive: true, force: true })
})

async function listen(name: string, onConnection: (s: net.Socket) => void): Promise<string> {
  const sock = path.join(base, `${name}.sock`)
  const srv = net.createServer((s) => { peers.push(s); onConnection(s) })
  servers.push(srv)
  await new Promise<void>((r) => srv.listen(sock, () => r()))
  return sock
}

async function connect(sock: string): Promise<net.Socket> {
  const s = net.connect({ path: sock })
  await new Promise((r) => s.once('connect', r))
  return s
}

describe('requestOver on a stream that is already connected', () => {
  it('a peer that takes the connection and never answers: rejected near its bound, the stream destroyed', async () => {
    const sock = await listen('silent', (s) => { s.pause() })
    const s = await connect(sock)
    // Cut by its idle bound (the 500 ms named), not the whole call's 5 s one; a hang fails on the test's timeout.
    await expect(requestOver(s, 'GET', '/x', null, 500)).rejects.toThrow(/did not answer within 500 ms/)
    expect(s.destroyed).toBe(true)
  }, 10_000)

  it('a stream closed before the call: rejected at once, with the error it closed with if any', async () => {
    const sock = await listen('closed', (s) => { s.resume() })
    const plain = await connect(sock)
    plain.destroy()
    await expect(requestOver(plain, 'POST', '/x', Buffer.from('{}'), 60_000)).rejects.toThrow(/closed before the request was written/)
    const failed = await connect(sock)
    failed.on('error', () => {})
    failed.destroy(new Error('the link dropped'))
    await expect(requestOver(failed, 'POST', '/x', Buffer.from('{}'), 60_000)).rejects.toThrow('the link dropped')
  }, 10_000)

  it('a peer that reads the request and never answers: the same', async () => {
    const sock = await listen('reads', (s) => { s.resume() })
    const s = await connect(sock)
    await expect(requestOver(s, 'POST', '/x', Buffer.from('{"a":1}'), 400)).rejects.toThrow(/did not answer within/)
  }, 10_000)

  it('an answer that keeps coming past the bound, a chunk each 200 ms for 1.6 s: never cut (the bound is idle time)', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      let n = 0
      const t = setInterval(() => { res.write(`part ${n}\n`); if (++n === 8) { clearInterval(t); res.end() } }, 200)
    })
    const sock = path.join(base, 'slow-answer.sock')
    await new Promise<void>((r) => srv.listen(sock, () => r()))
    try {
      const r = await requestOver(await connect(sock), 'GET', '/x', null, 600)
      expect((await r.text()).split('\n').filter(Boolean)).toHaveLength(8)
    } finally { await new Promise<void>((r) => srv.close(() => r())) }
  }, 10_000)

  it('a large upload the peer reads slowly past the bound: never cut while it moves', async () => {
    const body = Buffer.alloc(8 * 1024 * 1024, 7)
    // The idle bound the call gets (and so its whole-call bound, ten times it) and the peer's pause per
    // piece (about 128 of them) are both deadlines of this one race: they stretch alike on a busy machine.
    const idleMs = loadScaled(300)
    const srv = http.createServer((req, res) => {
      let got = 0
      req.on('data', (c: Buffer) => {
        got += c.length
        // Read a while, then hold off: the writer waits on backpressure, then moves again.
        req.pause()
        setTimeout(() => req.resume(), loadScaled(20))
      })
      req.on('end', () => { res.writeHead(200); res.end(String(got)) })
    })
    const sock = path.join(base, 'slow-read.sock')
    await new Promise<void>((r) => srv.listen(sock, () => r()))
    try {
      const t0 = Date.now()
      const r = await requestOver(await connect(sock), 'POST', '/x', body, idleMs)
      expect(await r.text()).toBe(String(body.length))
      // It did run past its bound (else this proves nothing about the idle reset).
      expect(Date.now() - t0).toBeGreaterThan(idleMs)
    } finally { await new Promise<void>((r) => srv.close(() => r())) }
  }, 30_000)
})

describe('the whole call\'s bound', () => {
  it('a peer that drips a byte just inside the idle bound is cut at TOTAL_FACTOR times it', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      const t = setInterval(() => { if (!res.writableEnded) res.write('.') }, 100)
      res.on('close', () => clearInterval(t))
    })
    const sock = path.join(base, 'drip.sock')
    await new Promise<void>((r) => srv.listen(sock, () => r()))
    try {
      const t0 = Date.now()
      await expect(requestOver(await connect(sock), 'GET', '/x', null, 200)).rejects.toThrow(/did not finish its answer within 2s/)
      const took = Date.now() - t0
      // The message names the whole call's bound (2s), so that bound cut it; it cannot fire early.
      expect(took).toBeGreaterThanOrEqual(200 * TOTAL_FACTOR - 50)
    } finally { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())) }
  }, 15_000)
})

describe('no stream goes to http.request with only the socket timeout option', () => {
  it('every http.request over a given connection in src/ bounds its wait itself (requestOver), not by `timeout:`', () => {
    const root = path.resolve(__dirname, '../../src')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) {
          const src = fs.readFileSync(p, 'utf8')
          for (const m of src.matchAll(/http\.request\(\{/g)) {
            // The options literal: up to its `as http.RequestOptions` (how every such call here is written), else its line.
            const ahead = src.slice(m.index!, m.index! + 800)
            const end = ahead.indexOf('as http.RequestOptions')
            const opts = end >= 0 ? ahead.slice(0, end) : ahead.split('\n')[0]!
            if (/createConnection\s*:/.test(opts) && /\btimeout\s*:/.test(opts)) offenders.push(`${path.relative(root, p)}:${src.slice(0, m.index).split('\n').length}`)
          }
        }
      }
    }
    walk(root)
    // A stream already connected never fires that option (createConnection hands it over connected): use requestOver.
    expect(offenders).toEqual([])
  })
})
