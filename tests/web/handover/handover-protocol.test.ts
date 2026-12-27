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
import { spawn } from 'node:child_process'
import { bindFront, type PortFront } from '../../../src/web/handover/front.js'
import { openHandoverDoor, type HandoverDoor, type HandoverRequest } from '../../../src/web/handover/door.js'
import type { PreparedSwap } from '../../../src/providers/daemon-runtime-types.js'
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

/** A connection the kernel reset or refused: what a swap of the front's listener may cause once (front.ts, swaps). */
const isSwapDrop = (e: unknown) => ['ECONNRESET', 'ECONNREFUSED', 'EPIPE'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/**
 * The web client's rule (web/src/api/background-retry.ts): a dropped connection is asked again once.
 * Each such retry is counted in `drops`, so a test holds them to the front's swaps; anything else, or a
 * second drop of the same request, is an error.
 */
async function getAsClient(port: number, drops: { n: number }): Promise<{ status: number; body: string; ms: number } | Error> {
  try { return await get(port) } catch (e) {
    if (!isSwapDrop(e)) return e as Error
    drops.n++
    return get(port).catch((e2: Error) => e2)
  }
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

describe('a server that drains first (a host\'s one Walnut service)', () => {
  /** The old side with a `prepare`; `events` in order. `stop`: what its stop answers. */
  async function draining(prepare: (wanted: () => boolean, events: string[]) => Promise<PreparedSwap>, stop: () => boolean = () => true) {
    const home = tempHome(), port = await freePort(), events: string[] = []
    const front = await bindFront({ port, host: '127.0.0.1', open: true })
    front.attach(app('old'))
    const door = (await openHandoverDoor({
      home, accepting: () => true, log, share: () => front.share(), unshare: () => front.unshare(),
      prepare: (wanted) => prepare(wanted, events),
      onGo: (req) => {
        if (!stop()) return false
        events.push('stop')
        void front.closeListener().then(() => req.released())
        return true
      },
    }))!
    cleanup.push(() => door.close())
    cleanup.push(() => front.closeListener())
    return { home, port, events, front }
  }
  /** A new version's end of the door, spoken by hand, up to `ok`. */
  async function byHand(home: string) {
    const s = net.connect(handoverSocketPath(home))
    s.on('error', () => {})
    const heard: HandoverMessage[] = []
    s.on('data', lineReader((m) => heard.push(m)))
    const hears = (t: HandoverMessage['t']) => until(() => heard.some((m) => m.t === t), t)
    s.write(encode({ t: 'hello', token: fs.readFileSync(handoverTokenFile(home), 'utf8').trim(), pid: 4242 }))
    await hears('ok')
    return { s, heard, hears }
  }
  const ready = (events: string[]): PreparedSwap => ({ undo: () => { events.push('undo') }, commit: () => { events.push('commit') } })

  it('drains, then stops; a drain longer than the wait for `released` is waited out', async () => {
    const o = await draining(async (_w, events) => {
      events.push('drain')
      await new Promise((r) => setTimeout(r, 600))
      return { undo: () => { events.push('undo') }, commit: () => { events.push('commit') } }
    })
    const t = await takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log, releasedWaitMs: 300, exitWaitMs: 0 })
    cleanup.push(() => t.front.closeListener())
    expect(o.events).toEqual(['drain', 'stop', 'commit'])
  })

  it('work that holds it refuses the new version, and it serves on: the next one may ask again', async () => {
    let held = true
    const o = await draining(async (_w, events) => held ? { refused: 'running host_exec jobs must finish first' } : { undo: () => {}, commit: () => { events.push('commit') } })
    await expect(takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log })).rejects.toThrow(/running host_exec jobs/)
    expect(o.events).toEqual([])
    expect((await getAsClient(o.port, { n: 0 }))).toMatchObject({ body: 'old' })
    held = false
    const t = await takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log, exitWaitMs: 0 })
    cleanup.push(() => t.front.closeListener())
    expect(o.events).toEqual(['stop', 'commit'])
  })

  it('a new version that dies while it drains gets the drain taken back, and the port is its own again', async () => {
    let drained: () => void = () => {}, wanted: () => boolean = () => true
    const o = await draining(async (w, events) => {
      wanted = w
      events.push('drain')
      await new Promise<void>((r) => { drained = r })
      return { undo: () => { events.push('undo') }, commit: () => { events.push('commit') } }
    })
    const { s, hears } = await byHand(o.home)
    s.write(encode({ t: 'prepare' }))
    await hears('preparing')
    await until(() => o.events.includes('drain'), 'the drain')
    s.destroy()
    await until(() => !wanted(), 'the old server to see it gone')
    drained()
    await until(() => o.events.includes('undo'), 'the drain taken back')
    expect(o.events).toEqual(['drain', 'undo'])
    // The port was never opened to another socket.
    expect(o.front.swaps).toBe(0)
    expect((await getAsClient(o.port, { n: 0 }))).toMatchObject({ body: 'old' })
  })

  it('answers its port itself for the whole drain: no connection waits at the new one\'s gate', async () => {
    let drained: () => void = () => {}
    const o = await draining(async (_w, events) => {
      events.push('drain')
      await new Promise<void>((r) => { drained = r })
      return ready(events)
    })
    const taking = takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log, exitWaitMs: 0 })
    await until(() => o.events.includes('drain'), 'the drain')
    // Asked for by enough connections that a second listener on the port would get its share of them.
    for (let i = 0; i < 40; i++) expect(await getAsClient(o.port, { n: 0 })).toMatchObject({ body: 'old' })
    expect(o.front.shared).toBe(false)
    drained()
    const t = await taking
    cleanup.push(() => t.front.closeListener())
    expect(t.coBound).toBe(true)
  })

  it('a new version that dies after the drain, before it says go: nothing stops, the drain and the port are taken back', async () => {
    const o = await draining(async (_w, events) => { events.push('drain'); return ready(events) })
    const { s, hears } = await byHand(o.home)
    s.write(encode({ t: 'prepare' }))
    await hears('prepared')
    expect(o.front.shared).toBe(true)
    s.destroy()
    await until(() => o.events.includes('undo'), 'the drain taken back')
    await until(() => !o.front.shared, 'the port taken back')
    expect(o.events).toEqual(['drain', 'undo'])
    // And the next one takes over.
    const t = await takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log, exitWaitMs: 0 })
    cleanup.push(() => t.front.closeListener())
    expect(o.events).toEqual(['drain', 'undo', 'drain', 'stop', 'commit'])
  })

  it('a stop that cannot start gives the drain back, and nothing of it was committed', async () => {
    let how: 'refuses' | 'throws' = 'refuses'
    const o = await draining(async (_w, events) => ready(events), () => { if (how === 'throws') throw new Error('no stop'); return false })
    for (how of ['refuses', 'throws'] as const) {
      await expect(takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log })).rejects.toThrow(/cannot hand over now/)
      await until(() => !o.front.shared, 'the port taken back')
      expect(o.events.splice(0)).toEqual(['undo'])
      expect(await getAsClient(o.port, { n: 0 })).toMatchObject({ body: 'old' })
    }
  })

  it('a commit that fails still ends in the stop, which has begun', async () => {
    const o = await draining(async (_w, events) => ({ undo: () => { events.push('undo') }, commit: () => { throw new Error('a step of it failed') } }))
    const t = await takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log, exitWaitMs: 0 })
    cleanup.push(() => t.front.closeListener())
    expect(o.events).toEqual(['stop'])
  })

  it('a new version that says go without asking for the drain is refused, and one at a time is drained for', async () => {
    const o = await draining(async (w, events) => { events.push('drain'); await until(() => !w(), 'gone'); return ready(events) })
    const first = await byHand(o.home)
    first.s.write(encode({ t: 'go', bound: false }))
    await first.hears('refused')
    expect(o.events).toEqual([])
    const second = await byHand(o.home)
    second.s.write(encode({ t: 'prepare' }))
    await second.hears('preparing')
    await expect(takeOverFromPeer({ home: o.home, port: o.port, host: '127.0.0.1', log })).rejects.toThrow(/another new version/)
    second.s.destroy()
    await until(() => o.events.includes('undo'), 'the drain taken back')
    expect(o.events).toEqual(['drain', 'undo'])
  })
})

describe('a handover between two servers on one port', () => {
  it('nothing is refused: requests go to the old one, wait at the new one\'s gate, then the new one answers', async () => {
    const home = tempHome()
    const port = await freePort()
    let goSeen: HandoverRequest | null = null
    const old = await oldServer(home, port, (req, front) => {
      goSeen = req
      // The old one's stop: its listener first, then (later) released.
      void front.closeListener().then(() => setTimeout(() => void req.released(), 400))
    })
    expect((await get(port)).body).toBe('old')
    const results: Array<{ status: number; body: string } | Error> = []
    const drops = { n: 0 }
    let probing = true
    const prober = (async () => {
      while (probing) {
        results.push(await getAsClient(port, drops))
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
    // A connection dropped only in a swap of a listener (the old one's share, the new one's unshare),
    // at most once each, and asked again it was answered (2026-12-17: one reset under load on clouddev).
    expect(old.front.swaps + t.front.swaps).toBe(2)
    expect(drops.n).toBeLessThanOrEqual(old.front.swaps + t.front.swaps)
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

  it('a connection queued at the listener a swap closes is dropped once, by the kernel, and answered when asked again', async () => {
    const port = await freePort()
    const front = await bindFront({ port, host: '127.0.0.1', open: true })
    front.attach(app('old'))
    cleanup.push(() => front.closeListener())
    expect((await get(port)).body).toBe('old')
    // A client in another process connects, then says so in a file; this process waits for that
    // file without running its event loop, so nobody accepts the connection, and swaps: the kernel
    // queued it at the listener the swap closes (a busy server under load is the same). The swap's
    // close runs in microtasks, ahead of the next accept.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ho-q-'))
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const mark = path.join(dir, 'connected')
    const client = spawn(process.execPath, ['-e', `
      const net = require('node:net'), fs = require('node:fs')
      const s = net.connect({ port: ${port}, host: '127.0.0.1' }, () => {
        fs.writeFileSync(${JSON.stringify(mark)}, '')
        setTimeout(() => s.write('GET / HTTP/1.1\\r\\nhost: x\\r\\nconnection: close\\r\\n\\r\\n'), 300)
      })
      let got = ''
      s.on('data', (d) => { got += d })
      s.on('error', (e) => { console.log(e.code); process.exit(0) })
      s.on('close', () => { console.log(got ? 'answered' : 'closed'); process.exit(0) })
    `], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    client.stdout.on('data', (d: Buffer) => { out += d })
    const done = new Promise<void>((r) => client.once('close', () => r()))
    const t0 = Date.now()
    while (!fs.existsSync(mark) && Date.now() - t0 < 10_000) { /* the event loop does not run: nothing accepts */ }
    expect(fs.existsSync(mark)).toBe(true)
    expect(await front.share()).toBe(true)
    expect(front.swaps).toBe(1)
    await done
    expect(isSwapDrop({ code: out.trim() })).toBe(true)
    // The client's one retry reaches the new listener.
    const drops = { n: 0 }
    const again = await getAsClient(port, drops)
    expect(again).not.toBeInstanceOf(Error)
    expect((again as { body: string }).body).toBe('old')
    expect(front.shared).toBe(true)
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
