/**
 * SO_REUSEPORT only for a handover's window (src/web/handover/front.ts share/unshare): a server's
 * port is exclusive, so no other socket binds it, from its cold start, and again once a handover
 * ended; only between the old server's "ok" and the new one's takeover may a second socket bind it.
 *
 * The second socket here is this test's own (SO_REUSEPORT set, as a co-binder would set it). Run as
 * root it also tries as another user (uid 65534). As the same user it is the harder case: on macOS a
 * socket without SO_REUSEPORT refuses every second bind before the kernel compares users, and Linux
 * never lets another user share a port, so a bind this account cannot make, no other account can.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import * as glue from '../../../src/web/handover/server-glue.js'
import { takeOverFromPeer } from '../../../src/web/handover/takeover.js'
import { encode, handoverSocketPath, handoverTokenFile, lineReader, type HandoverMessage } from '../../../src/web/handover/protocol.js'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

const log = () => {}

function tempHome(): string {
  const root = fs.mkdtempSync(path.join('/tmp', 'how-'))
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

async function until(test: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** A second socket's bind of the port with SO_REUSEPORT, as this user: 'bound' or the error code. */
async function coBind(port: number): Promise<string> {
  return new Promise((resolve) => {
    const l = net.createServer()
    l.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'))
    l.listen({ port, host: '127.0.0.1', reusePort: true }, () => l.close(() => resolve('bound')))
  })
}

/** The same bind as another user (uid 65534), only when this test runs as root; null otherwise. */
function coBindAsOtherUser(port: number): string | null {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return null
  const script = `const n=require('node:net');const l=n.createServer();l.once('error',e=>{console.log(e.code);process.exit(0)});l.listen({port:${port},host:'127.0.0.1',reusePort:true},()=>{console.log('bound');l.close()})`
  const r = spawnSync(process.execPath, ['-e', script], { uid: 65534, gid: 65534, encoding: 'utf8', timeout: 20_000 })
  return r.stdout.trim() || `failed: ${r.stderr.trim().slice(0, 200)}`
}

/** The old server's glue on a cold front with its door open; its stop (on go) is the handover's quiesce, then released. */
async function oldServer(home: string, port: number): Promise<void> {
  const app = http.createServer((_q, s) => s.end('old'))
  expect(await glue.listenThroughFront({ server: app, port, host: '127.0.0.1', wanted: true, log })).toBe(true)
  glue.onHandoverRequest(() => {
    void (async () => {
      await glue.quiesceIfHandover({ http: app, stopWatchdog: () => {}, log })
      await glue.finishHandover()
    })()
    return true
  })
  expect(await glue.openHandoverDoorAfterListen({ home, accepting: () => true, leavingMark: () => {}, log })).toBe(true)
  cleanup.push(async () => { glue.onHandoverRequest(null); await glue.finishHandover(); await glue.endHandoverStop(); app.close(); app.closeAllConnections?.() })
}

/** A new server that says hello and nothing more: answers once the door said ok, and its connection to end. */
async function helloOnly(home: string): Promise<() => void> {
  const c = net.connect(handoverSocketPath(home))
  const got: HandoverMessage[] = []
  c.on('error', () => {})
  c.on('data', lineReader((m) => got.push(m)))
  await new Promise<void>((r) => c.once('connect', () => r()))
  c.write(encode({ t: 'hello', token: fs.readFileSync(handoverTokenFile(home), 'utf8'), pid: 4242 }))
  await until(() => got.some((m) => m.t === 'ok'), 'ok')
  cleanup.push(() => c.destroy())
  return () => c.destroy()
}

describe('SO_REUSEPORT only for a handover\'s window', () => {
  it('a cold start\'s port is exclusive; a hello opens it; a new server that goes without go closes it again', async () => {
    const home = tempHome()
    const port = await freePort()
    await oldServer(home, port)
    expect(await coBind(port)).toBe('EADDRINUSE')
    const other = coBindAsOtherUser(port)
    if (other !== null) expect(other).toBe('EADDRINUSE')

    const leave = await helloOnly(home)
    // Between ok and go: the new server may bind beside it.
    expect(await coBind(port)).toBe('bound')
    leave()
    await until(async () => (await coBind(port)) === 'EADDRINUSE', 'the port exclusive again')
    // It still serves, through the listener the swaps put in place.
    const body = await new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/' }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve(b)) }).on('error', reject)
    })
    expect(body).toBe('old')
  })

  it('after a takeover the new server\'s port is exclusive too', async () => {
    const home = tempHome()
    const port = await freePort()
    await oldServer(home, port)
    const t = await takeOverFromPeer({ home, port, host: '127.0.0.1', log, exitWaitMs: 0 })
    cleanup.push(() => t.front.closeListener())
    expect(t.coBound).toBe(true)
    expect(t.front.shared).toBe(false)
    expect(await coBind(port)).toBe('EADDRINUSE')
    const other = coBindAsOtherUser(port)
    if (other !== null) expect(other).toBe('EADDRINUSE')
    t.front.attach(http.createServer((_q, s) => s.end('new')))
    t.front.open()
    const body = await new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve(b)) }).on('error', reject)
    })
    expect(body).toBe('new')
  })
})

describe('a swap that cannot take the kind it wants', () => {
  it('keeps a listener of the other kind, logs an error, and the next swap gets the wanted kind once the port allows it', async () => {
    const { bindFront } = await import('../../../src/web/handover/front.js')
    const port = await freePort()
    const logs: Array<{ level: string; msg: string }> = []
    const front = await bindFront({ port, host: '127.0.0.1', open: true, swapRetryMs: 300, log: (level, msg) => { logs.push({ level, msg }) } })
    cleanup.push(() => front.closeListener())
    front.attach(http.createServer((_q, s) => s.end('front')))
    expect(await front.share()).toBe(true)
    // A third socket binds beside it in the window and stays.
    const third = net.createServer()
    await new Promise<void>((r) => third.listen({ port, host: '127.0.0.1', reusePort: true }, () => r()))
    cleanup.push(() => new Promise<void>((r) => third.close(() => r())))
    expect(await front.unshare()).toBe(false)
    expect(front.listening).toBe(true)
    expect(front.shared).toBe(true)
    expect(logs.some((l) => l.level === 'error' && /could not take the kind of listener it wants/.test(l.msg))).toBe(true)
    // The third goes: the next unshare takes the port alone again.
    await new Promise<void>((r) => third.close(() => r()))
    expect(await front.unshare()).toBe(true)
    expect(front.shared).toBe(false)
    expect(await coBind(port)).toBe('EADDRINUSE')
  })

  it('with no listener left it never stays off the port: it keeps binding until it holds it again', async () => {
    const { bindFront } = await import('../../../src/web/handover/front.js')
    const port = await freePort()
    const logs: Array<{ level: string; msg: string }> = []
    const front = await bindFront({ port, host: '127.0.0.1', open: true, swapRetryMs: 300, log: (level, msg) => { logs.push({ level, msg }) } })
    cleanup.push(() => front.closeListener())
    front.attach(http.createServer((_q, s) => s.end('front')))
    // Every bind of this port fails for now, as when another socket took it in the swap's gap.
    let refuse = true
    const realListen = net.Server.prototype.listen
    const spy = vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server, ...args: unknown[]) {
      if (refuse && (args[0] as { port?: number } | undefined)?.port === port) {
        setImmediate(() => this.emit('error', Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' })))
        return this
      }
      return (realListen as (...a: unknown[]) => net.Server).apply(this, args)
    })
    cleanup.push(() => spy.mockRestore())
    expect(await front.share()).toBe(false)
    expect(front.listening).toBe(false)
    expect(logs.some((l) => l.level === 'error' && /could not bind its port again; it keeps trying/.test(l.msg))).toBe(true)
    // Still trying after the swap itself gave up.
    const afterSwap = spy.mock.calls.length
    await until(() => spy.mock.calls.length > afterSwap, 'a bind after the swap gave up', 5_000)
    // The port is free again: the front holds it, of the kind it wanted, and answers on it.
    refuse = false
    await until(() => front.listening, 'the front to hold its port again', 10_000)
    // A try that bound the other kind (its wanted bind was refused just before the port came free)
    // heads back to the wanted kind by itself.
    await until(() => front.shared, 'the front to hold the kind it wanted', 10_000)
    expect(front.shared).toBe(true)
    expect(logs.some((l) => l.level === 'info' && /holds its port again/.test(l.msg))).toBe(true)
    const body = await new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve(b)) }).on('error', reject)
    })
    expect(body).toBe('front')
  })
})
