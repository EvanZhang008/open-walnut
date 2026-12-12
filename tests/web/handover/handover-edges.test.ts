/**
 * The edges of a handover (src/web/handover/) the review of 2026-12-11 named, each with real sockets:
 *
 *   - the old server's leaving mark is written at go, once its stop is going and before its first await
 *     (the launcher must never hand back a stopping old server as current), and never for a stop refused;
 *   - no `released` while a step of the old one's stop still runs; after `released` the new one waits
 *     for the old process to exit (bounded), so two processes never own the home at once;
 *   - a refusal after go: the new one lets go of the port and fails at once;
 *   - a client that resets while held at the gate does not end the process;
 *   - the quiesce closes idle keep-alive connections at once and a busy one after its answer;
 *   - through the front, a request's socket has the real local port and remote address (local-trust.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { bindFront } from '../../../src/web/handover/front.js'
import { HandoverError, takeOverFromPeer } from '../../../src/web/handover/takeover.js'
import { quiesceForHandover } from '../../../src/web/handover/quiesce.js'
import * as glue from '../../../src/web/handover/server-glue.js'
import { beginShutdownSteps, shutdownStep, shutdownStepsStillRunning } from '../../../src/web/shutdown-steps.js'
import { resumeLeaderClocks } from '../../../src/lib/leader-clocks.js'
import { LOCAL_HOST, reserveOp } from '../../../src/core/offline-merge/ledger.js'
import { encode, handoverSocketPath, handoverTokenFile, lineReader, type HandoverMessage } from '../../../src/web/handover/protocol.js'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

function tempHome(): string {
  const root = fs.mkdtempSync(path.join('/tmp', 'hoe-'))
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

async function until(test: () => boolean, what: string, ms = 5_000): Promise<void> {
  const end = Date.now() + ms
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const log = () => {}

/** A client of the door: hello, then go once ok came. Answers what the door said and when it closed. */
async function sayGo(home: string): Promise<{ got: HandoverMessage[]; closed: () => boolean }> {
  const token = fs.readFileSync(handoverTokenFile(home), 'utf8')
  const c = net.connect(handoverSocketPath(home))
  const got: HandoverMessage[] = []
  let closed = false
  c.on('error', () => {})
  c.on('close', () => { closed = true })
  c.on('data', lineReader((m) => {
    got.push(m)
    if (m.t === 'ok') c.write(encode({ t: 'go', bound: true }))
  }))
  await new Promise<void>((r) => c.once('connect', () => r()))
  c.write(encode({ t: 'hello', token, pid: 4242 }))
  cleanup.push(() => c.destroy())
  return { got, closed: () => closed }
}

/** The old server's glue (server-glue.ts) on a cold front with its door open, as server.ts runs it. */
async function oldGlue(home: string, events: string[]): Promise<void> {
  const port = await freePort()
  const app = http.createServer((_q, s) => s.end('old'))
  expect(await glue.listenThroughFront({ server: app, port, host: '127.0.0.1', wanted: true, log })).toBe(true)
  glue.onHandoverRequest(() => { events.push('stop'); return true })
  expect(await glue.openHandoverDoorAfterListen({ home, accepting: () => true, leavingMark: () => { events.push('leaving') }, log })).toBe(true)
  // A stop left pending (no finish in the test) is finished here, so the next test's go is not refused.
  cleanup.push(async () => { glue.onHandoverRequest(null); await glue.finishHandover(); await glue.endHandoverStop(); app.close(); app.closeAllConnections?.() })
}

describe('the old server at go and at its end', () => {
  it('writes the launcher\'s leaving mark at go, once its stop is going, in the same tick', async () => {
    const home = tempHome()
    const events: string[] = []
    await oldGlue(home, events)
    await sayGo(home)
    await until(() => events.includes('stop'), 'the stop')
    expect(events).toEqual(['stop', 'leaving'])
    expect(glue.handoverStopPending()).toBe(true)
  })

  it('says no released while a step of its stop still runs; says it once every step finished', async () => {
    const home = tempHome()
    await oldGlue(home, [])
    const peer = await sayGo(home)
    await until(() => glue.handoverStopPending(), 'go')
    beginShutdownSteps({ bailMs: 20_000 })
    let finish: () => void = () => {}
    await shutdownStep('a slow store', () => new Promise<void>((r) => { finish = r }), { budgetMs: 20 })
    expect(shutdownStepsStillRunning()).toEqual(['a slow store'])
    await glue.finishHandover()
    await until(() => peer.closed(), 'the connection ended')
    expect(peer.got.map((m) => m.t)).toEqual(['ok'])
    finish()
    await until(() => shutdownStepsStillRunning().length === 0, 'the step ended')

    const home2 = tempHome()
    await glue.endHandoverStop()
    await oldGlue(home2, [])
    const peer2 = await sayGo(home2)
    await until(() => glue.handoverStopPending(), 'go')
    beginShutdownSteps({ bailMs: 20_000 })
    await glue.finishHandover()
    await until(() => peer2.got.some((m) => m.t === 'released'), 'released')
  })

  it('a freed but still running write, then a handover: no released until its handler ended; released once it did', async () => {
    const home = tempHome()
    await oldGlue(home, [])
    const peer = await sayGo(home)
    await until(() => glue.handoverStopPending(), 'go')
    beginShutdownSteps({ bailMs: 20_000 })
    // Its client left 120 s ago: the orphan timer freed its op id, but its handler still runs.
    const held = reserveOp({ hostKey: LOCAL_HOST, home: '/data/walnut-marina', opId: 'op-freed-running' }, { route: 'POST /api/tasks' })
    if (!held.owner) throw new Error('expected the owner')
    held.release()
    await glue.finishHandover()
    await until(() => peer.closed(), 'the connection ended')
    // No released: the new server waits for this process's exit, which marks the write cut first.
    expect(peer.got.map((m) => m.t)).toEqual(['ok'])
    held.finish(null)

    const home2 = tempHome()
    await glue.endHandoverStop()
    await oldGlue(home2, [])
    const peer2 = await sayGo(home2)
    await until(() => glue.handoverStopPending(), 'go')
    beginShutdownSteps({ bailMs: 20_000 })
    await glue.finishHandover()
    await until(() => peer2.got.some((m) => m.t === 'released'), 'released')
  })
})

/** A stand-in old server's door: ok with `pid`, then `afterGo` decides what it says. */
async function standInDoor(home: string, pid: number, afterGo: (s: net.Socket) => void): Promise<void> {
  fs.mkdirSync(path.dirname(handoverTokenFile(home)), { recursive: true, mode: 0o700 })
  fs.writeFileSync(handoverTokenFile(home), 'edge-token-0123456789', { mode: 0o600 })
  const door = net.createServer((s) => {
    s.on('error', () => {})
    s.on('data', lineReader((m) => {
      if (m.t === 'hello') s.write(encode({ t: 'ok', pid }))
      if (m.t === 'go') afterGo(s)
    }))
  })
  await new Promise<void>((r) => door.listen(handoverSocketPath(home), () => r()))
  cleanup.push(() => door.close())
}

describe('a go the old server cannot act on', () => {
  it('writes no leaving mark when the stop is refused, and refuses the go', async () => {
    const home = tempHome()
    const port = await freePort()
    const app = http.createServer((_q, s) => s.end('old'))
    expect(await glue.listenThroughFront({ server: app, port, host: '127.0.0.1', wanted: true, log })).toBe(true)
    const events: string[] = []
    glue.onHandoverRequest(() => { events.push('refused'); return false })
    await glue.openHandoverDoorAfterListen({ home, accepting: () => true, leavingMark: () => { events.push('leaving') }, log })
    cleanup.push(async () => { glue.onHandoverRequest(null); await glue.endHandoverStop(); app.close(); app.closeAllConnections?.() })
    const peer = await sayGo(home)
    await until(() => peer.got.some((m) => m.t === 'refused'), 'the refusal')
    expect(events).toEqual(['refused'])
    expect(glue.handoverStopPending()).toBe(false)
  })

  it('a stop that threw: no released, the connection just ends', async () => {
    const home = tempHome()
    await oldGlue(home, [])
    const peer = await sayGo(home)
    await until(() => glue.handoverStopPending(), 'go')
    beginShutdownSteps({ bailMs: 20_000 })
    await glue.finishHandover({ stopFinished: false })
    await until(() => peer.closed(), 'the connection ended')
    expect(peer.got.map((m) => m.t)).toEqual(['ok'])
  })
})

describe('the new server after go', () => {
  it('after released, waits for the old process to exit before it takes the home', async () => {
    const home = tempHome()
    const old = spawn('sleep', ['30'], { stdio: 'ignore' })
    cleanup.push(() => { try { old.kill('SIGKILL') } catch { /* gone */ } })
    let killedAt = 0
    await standInDoor(home, old.pid!, (s) => {
      s.write(encode({ t: 'released', pid: old.pid! }))
      setTimeout(() => { killedAt = Date.now(); old.kill('SIGKILL') }, 300)
    })
    const t = await takeOverFromPeer({ home, port: await freePort(), host: '127.0.0.1', log, exitWaitMs: 5_000 })
    cleanup.push(() => t.front.closeListener())
    expect(killedAt).toBeGreaterThan(0)
    expect(Date.now()).toBeGreaterThanOrEqual(killedAt)
  })

  it('an old process that said released and lingers past the bound: taken over with a warning', async () => {
    const home = tempHome()
    const old = spawn('sleep', ['30'], { stdio: 'ignore' })
    cleanup.push(() => { try { old.kill('SIGKILL') } catch { /* gone */ } })
    await standInDoor(home, old.pid!, (s) => s.write(encode({ t: 'released', pid: old.pid! })))
    const warned: string[] = []
    const t = await takeOverFromPeer({ home, port: await freePort(), host: '127.0.0.1', exitWaitMs: 200, log: (level, msg) => { if (level === 'warn') warned.push(msg) } })
    cleanup.push(() => t.front.closeListener())
    expect(warned.join('\n')).toMatch(/said released and still runs/)
  })

  it('a refusal after go: the new one lets go of the port and fails at once', async () => {
    const home = tempHome()
    const port = await freePort()
    await standInDoor(home, process.pid, (s) => s.write(encode({ t: 'refused', why: 'a leader switch stops it' })))
    // At once: the wait for released (10 minutes here) would outlast the test.
    const err = await takeOverFromPeer({ home, port, host: '127.0.0.1', log, releasedWaitMs: 600_000 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HandoverError)
    expect(String((err as Error).message)).toMatch(/refused after go \(a leader switch stops it\)/)
    // Its front is gone: nothing listens on the port (a co-bind would not show it; a connect does).
    const refused = await new Promise<string>((resolve) => {
      const c = net.connect(port, '127.0.0.1')
      c.once('connect', () => { c.destroy(); resolve('connected') })
      c.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'))
    })
    expect(refused).toBe('ECONNREFUSED')
  })
})

describe('the front', () => {
  it('a client that resets while held at the gate, then the 503 to it, does not end the process', async () => {
    const port = await freePort()
    const front = await bindFront({ port, host: '127.0.0.1', holdMaxMs: 60_000 })
    cleanup.push(() => front.closeListener())
    const c = net.connect(port, '127.0.0.1')
    c.on('error', () => {})
    await new Promise<void>((r) => c.once('connect', () => r()))
    c.write('GET / HTTP/1.1\r\nHost: x\r\n')
    await until(() => front.heldCount() === 1, 'the socket held')
    ;(c as net.Socket & { resetAndDestroy(): void }).resetAndDestroy()
    await new Promise((r) => setTimeout(r, 100))
    front.turnAwayHeld()
    await new Promise((r) => setTimeout(r, 200))
    // Still here, and the gate still opens for the next one.
    const app = http.createServer((_q, s) => s.end('alive'))
    front.attach(app)
    front.open()
    cleanup.push(() => app.closeAllConnections?.())
    const body = await new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, agent: false }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve(b)) }).on('error', reject)
    })
    expect(body).toBe('alive')
  })

  it('gives a request the real local port and remote address, as local-trust.ts reads them for an Origin check', async () => {
    const port = await freePort()
    const front = await bindFront({ port, host: '127.0.0.1', open: true })
    cleanup.push(() => front.closeListener())
    const app = http.createServer((req, res) => {
      res.end(JSON.stringify({ localPort: req.socket.localPort, remoteAddress: req.socket.remoteAddress, origin: req.headers.origin }))
    })
    front.attach(app)
    cleanup.push(() => app.closeAllConnections?.())
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/tasks', agent: false, headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' } }, (res) => {
        let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve(b))
      })
      req.on('error', reject)
      req.end('{}')
    })
    expect(JSON.parse(body)).toEqual({ localPort: port, remoteAddress: '127.0.0.1', origin: `http://127.0.0.1:${port}` })
  })

  it('the quiesce closes an idle keep-alive connection at once and a busy one after its answer', async () => {
    const port = await freePort()
    const front = await bindFront({ port, host: '127.0.0.1', open: true })
    cleanup.push(() => front.closeListener())
    const slowRes: { end?: () => void } = {}
    const app = http.createServer((req, res) => {
      if (req.url === '/slow') { slowRes.end = () => res.end('slow done'); return }
      res.end('quick')
    })
    front.attach(app)
    cleanup.push(() => { app.closeAllConnections?.(); resumeLeaderClocks() })
    const idleAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const busyAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    cleanup.push(() => { idleAgent.destroy(); busyAgent.destroy() })
    // The client's socket, from the request (Bun clears res.socket once the answer ended).
    const get = (agent: http.Agent, p: string) => new Promise<{ body: string; socket: net.Socket }>((resolve, reject) => {
      let socket: net.Socket | null = null
      const req = http.get({ host: '127.0.0.1', port, path: p, agent }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve({ body: b, socket: socket! })) })
      req.on('socket', (s) => { socket = s as net.Socket })
      req.on('error', reject)
    })
    const idle = await get(idleAgent, '/')
    let idleClosed = false
    idle.socket.on('close', () => { idleClosed = true })
    const slow = get(busyAgent, '/slow')
    await until(() => slowRes.end !== undefined, 'the slow request in flight')
    const r = await quiesceForHandover({ front, http: app, stopWatchdog: () => {}, closeSockets: async () => 0 })
    expect(r.idle).toBe(1)
    await until(() => idleClosed, 'the idle connection closed')
    slowRes.end!()
    const done = await slow
    expect(done.body).toBe('slow done')
    let busyClosed = done.socket.destroyed
    done.socket.on('close', () => { busyClosed = true })
    await until(() => busyClosed, 'the busy connection closed after its answer')
  })
})
