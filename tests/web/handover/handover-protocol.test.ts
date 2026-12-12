/**
 * The handover between two servers of one home (src/web/handover/), in one process: the old side's
 * port front and door, the new side's takeover (hello, bind beside, go, released), the gate.
 * Real sockets on a free port and a temp home; no Walnut server is booted (the e2e test does that,
 * tests/e2e/restart-handover-e2e.test.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { bindFront, type PortFront } from '../../../src/web/handover/front.js'
import { openHandoverDoor, type HandoverDoor, type HandoverRequest } from '../../../src/web/handover/door.js'
import { HandoverError, takeOverFromPeer } from '../../../src/web/handover/takeover.js'
import { encode, handoverSocketPath, handoverTokenFile, lineReader, type HandoverMessage } from '../../../src/web/handover/protocol.js'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

function tempHome(): string {
  const root = fs.mkdtempSync(path.join('/tmp', 'ho-'))
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }))
  return path.join(root, 'home')
}

async function freePort(): Promise<number> {
  const s = net.createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as net.AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

function app(tag: string, onSlow?: () => void): http.Server {
  const s = http.createServer((req, res) => {
    if (req.url === '/slow') { onSlow?.(); setTimeout(() => res.end(`${tag} slow`), 300); return }
    res.end(tag)
  })
  cleanup.push(() => s.closeAllConnections?.())
  return s
}

/** A fresh connection each time: refused or reset connections are errors, never retried. */
function get(port: number, p = '/'): Promise<{ status: number; body: string; ms: number }> {
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, agent: false, headers: { connection: 'close' } }, (res) => {
      let body = ''
      res.on('data', (d) => { body += d })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, ms: Date.now() - t0 }))
    })
    req.on('error', reject)
  })
}

const log = () => {}

async function until(test: () => boolean, what: string, ms = 5_000): Promise<void> {
  const end = Date.now() + ms
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function oldServer(home: string, port: number, onGo: (req: HandoverRequest, front: PortFront) => void): Promise<{ front: PortFront; door: HandoverDoor }> {
  const front = await bindFront({ port, host: '127.0.0.1', open: true })
  front.attach(app('old'))
  const door = (await openHandoverDoor({ home, accepting: () => true, log, share: () => front.share(), unshare: () => front.unshare(), onGo: (req) => { onGo(req, front); return true } }))!
  cleanup.push(() => door.close())
  cleanup.push(() => front.closeListener())
  return { front, door }
}

describe('a handover between two servers on one port', () => {
  it('nothing is refused: requests go to the old one, wait at the new one\'s gate, then the new one answers', async () => {
    const home = tempHome()
    const port = await freePort()
    let goSeen: HandoverRequest | null = null
    await oldServer(home, port, (req, front) => {
      goSeen = req
      // The old one's stop: its listener first, then (later) released.
      void front.closeListener().then(() => setTimeout(() => void req.released(), 400))
    })
    expect((await get(port)).body).toBe('old')
    const results: Array<{ status: number; body: string } | Error> = []
    let probing = true
    const prober = (async () => {
      while (probing) {
        results.push(await get(port).catch((e: Error) => e))
        await new Promise((r) => setTimeout(r, 20))
      }
    })()
    await until(() => results.length >= 3, 'the old one answering the prober')
    const t = await takeOverFromPeer({ home, port, host: '127.0.0.1', log })
    expect(goSeen).toMatchObject({ peerPid: process.pid, bound: true })
    expect(t.coBound).toBe(true)
    expect(t.peerPid).toBe(process.pid)
    // The new one's routes are ready: it opens the gate.
    await new Promise((r) => setTimeout(r, 150))
    const fresh = app('new')
    t.front.attach(fresh)
    t.front.open()
    cleanup.push(() => t.front.closeListener())
    await new Promise((r) => setTimeout(r, 200))
    probing = false
    await prober
    const errors = results.filter((r) => r instanceof Error)
    expect(errors).toEqual([])
    const bodies = (results as Array<{ body: string }>).map((r) => r.body)
    expect(bodies[0]).toBe('old')
    expect(bodies.at(-1)).toBe('new')
    // Every answer is old ones first, then new ones: no request answered by a server that let go.
    expect(bodies.join(',')).toMatch(/^(old,)*(new,)*new$/)
    // A request waited at the gate through the old one's 400 ms to released.
    expect(t.front.longestHoldMs()).toBeGreaterThan(300)
    // Through the attached front the http server reads as listening on the port.
    expect(fresh.listening).toBe(true)
    expect((fresh.address() as net.AddressInfo).port).toBe(port)
  })

  it('a hello with the wrong token is refused and the old one serves on', async () => {
    const home = tempHome()
    const port = await freePort()
    let went = false
    await oldServer(home, port, () => { went = true })
    fs.writeFileSync(handoverTokenFile(home), 'not-the-token')
    await expect(takeOverFromPeer({ home, port, host: '127.0.0.1', log })).rejects.toThrow(/did not accept \(token\)/)
    expect(went).toBe(false)
    expect((await get(port)).body).toBe('old')
  })

  it('a new server that says hello and dies before go changes nothing', async () => {
    const home = tempHome()
    const port = await freePort()
    let went = false
    await oldServer(home, port, () => { went = true })
    const token = fs.readFileSync(handoverTokenFile(home), 'utf8')
    const c = net.connect(handoverSocketPath(home))
    const got: HandoverMessage[] = []
    c.on('data', lineReader((m) => got.push(m)))
    await new Promise<void>((r) => c.once('connect', () => r()))
    c.write(encode({ t: 'hello', token, pid: 12345 }))
    while (got.length === 0) await new Promise((r) => setTimeout(r, 10))
    expect(got[0]).toMatchObject({ t: 'ok', pid: process.pid })
    c.destroy()
    await new Promise((r) => setTimeout(r, 100))
    expect(went).toBe(false)
    expect((await get(port)).body).toBe('old')
    // The door still answers the next one.
    const again = net.connect(handoverSocketPath(home))
    await new Promise<void>((r) => again.once('connect', () => r()))
    again.destroy()
  })

  it('an old server that never lets go: the new one gives up before it took anything', async () => {
    const home = tempHome()
    const port = await freePort()
    await oldServer(home, port, () => { /* never released; this process (the "old" pid) stays alive */ })
    const err = await takeOverFromPeer({ home, port, host: '127.0.0.1', log, releasedWaitMs: 300 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HandoverError)
    expect(String((err as Error).message)).toMatch(/did not let go/)
    // Its front was let go: the old one still answers every request.
    for (let i = 0; i < 5; i++) expect((await get(port)).body).toBe('old')
  })

  it('an old server that does not open its port (an older one, or a plain listen): the new one binds the moment the old let go (option 1)', async () => {
    const home = tempHome()
    const port = await freePort()
    const plain = app('old')
    await new Promise<void>((r) => plain.listen(port, '127.0.0.1', () => r()))
    const door = (await openHandoverDoor({
      home, accepting: () => true, log,
      onGo: (req) => {
        expect(req.bound).toBe(false)
        plain.close()
        plain.closeAllConnections?.()
        setTimeout(() => void req.released(), 50)
        return true
      },
    }))!
    cleanup.push(() => door.close())
    const t = await takeOverFromPeer({ home, port, host: '127.0.0.1', log })
    expect(t.coBound).toBe(false)
    t.front.attach(app('new'))
    t.front.open()
    cleanup.push(() => t.front.closeListener())
    expect((await get(port)).body).toBe('new')
  })

  it('no door (the old server cannot hand over): the new one fails at once', async () => {
    const home = tempHome()
    await expect(takeOverFromPeer({ home, port: await freePort(), log })).rejects.toThrow(/no door/)
  })
})

describe('the gate', () => {
  it('a socket held past its bound gets 503 with the handover header, then the gate still opens for the rest', async () => {
    const port = await freePort()
    const front = await bindFront({ port, host: '127.0.0.1', holdMaxMs: 150 })
    cleanup.push(() => front.closeListener())
    const r = await get(port)
    expect(r.status).toBe(503)
    expect(front.heldCount()).toBe(0)
    front.attach(app('new'))
    const later = get(port)
    await until(() => front.heldCount() === 1, 'the request held at the gate')
    front.open()
    expect((await later).body).toBe('new')
  })

  it('close() on the attached server waits for the connections, as Node\'s does; the cut ends them', async () => {
    const port = await freePort()
    const front = await bindFront({ port, host: '127.0.0.1', open: true })
    let inFlight = false
    const s = app('x', () => { inFlight = true })
    front.attach(s)
    const slow = get(port, '/slow')
    await until(() => inFlight, 'the slow request in flight')
    let closed = false
    s.close(() => { closed = true })
    await expect(get(port)).rejects.toThrow()
    expect((await slow).body).toBe('x slow')
    for (let i = 0; i < 50 && !closed; i++) await new Promise((r) => setTimeout(r, 20))
    expect(closed).toBe(true)
  })
})
