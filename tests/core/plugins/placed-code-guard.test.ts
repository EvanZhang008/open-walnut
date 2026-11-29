/**
 * The ways out of a placed plugin's code besides fetch and node:http(s) (src/core/plugins/
 * placed-code-guard.ts), on a host replica with its leader-counted sender installed: a socket, a
 * datagram, a WebSocket or Bun.connect to a host that is not this machine is refused outside a send
 * the leader counted and counted inside one; a child process, a worker or a shell is refused in any
 * plugin scope; loopback, Walnut's own calls and code outside a plugin scope go as before. Fake hosts
 * only: an account host is `api.example.invalid` (refused before any lookup), and the one connection
 * let out goes to 192.0.2.1 (a documentation range nothing answers), destroyed at once.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import net, { connect as namedConnect } from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import { get as namedHttpGet, request as namedHttpRequest } from 'node:http'
import http2 from 'node:http2'
import dgram from 'node:dgram'
import childProcess, { spawn as namedSpawn, execSync as namedExecSync } from 'node:child_process'
import workerThreads from 'node:worker_threads'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-placed-code-guard'))

const doors = await import('../../../src/core/leader/switch/doors.js')
const outward = await import('../../../src/core/plugins/outward-send.js')
const guard = await import('../../../src/core/plugins/copy-network-guard.js')

const ACCOUNT = 'api.example.invalid'
const NOWHERE = '192.0.2.1'
const PLUGIN = 'acme-relay'
const reports: Array<[string, string]> = []
const bun = (globalThis as { Bun?: Record<string, (...a: unknown[]) => unknown> }).Bun
// Taken before the guard is installed, as a plugin's module top may.
const earlyShell = bun?.$
let server: net.Server
let port: number
const accepted: string[] = []
const open = new Set<net.Socket>()

const asPlugin = <T>(fn: () => T): T => outward.runAsPlugin(PLUGIN, fn)
const counted = <T>(fn: () => Promise<T>): Promise<T> => outward.runAsPlugin(PLUGIN, () => outward.withOutwardSend('relay-send-1', fn, { pluginId: PLUGIN }))
const REFUSED = new RegExp(`${PLUGIN} opened .* with no send id`)
const NO_PROCESS = new RegExp(`${PLUGIN} started .*: this machine runs it for Walnut's leader, which cannot count`)
const quiet = <S extends { on(e: string, f: () => void): unknown }>(s: S): S => { s.on('error', () => {}); return s }

beforeAll(async () => {
  server = net.createServer((s) => { accepted.push('tcp'); open.add(s); s.on('close', () => open.delete(s)); s.end() })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as net.AddressInfo).port
  doors.installReplicaOutwardSender({ async begin() {}, report(opId, outcome) { reports.push([opId, outcome]) } })
  guard.guardPluginNetworkOnCopy()
})

afterAll(async () => {
  doors.installReplicaOutwardSender(null)
  doors.holdAccountDoorsUntilLeader(null)
  // A WebSocket's half-made connection may linger: the server closes with every socket it accepted.
  for (const s of open) s.destroy()
  await new Promise<void>((r) => server.close(() => r()))
})

describe('sockets (node:net, and what reaches it)', () => {
  it('net.connect, a named import, net.createConnection, a Socket, tls.connect and http2.connect to an account host are refused before anything leaves', () => {
    asPlugin(() => {
      expect(() => net.connect(443, ACCOUNT)).toThrow(REFUSED)
      expect(() => namedConnect({ host: ACCOUNT, port: 443 })).toThrow(/opened a socket \(node:net\) to api\.example\.invalid/)
      expect(() => net.createConnection({ host: ACCOUNT, port: 443 })).toThrow(REFUSED)
      expect(() => new net.Socket().connect(443, ACCOUNT)).toThrow(REFUSED)
      expect(() => tls.connect({ host: ACCOUNT, port: 443 })).toThrow(REFUSED)
      expect(() => http2.connect(`https://${ACCOUNT}`)).toThrow(REFUSED)
    })
  })

  it('an http request taken by a named import (which the http guard does not see on Bun) is refused at its socket', () => {
    asPlugin(() => {
      expect(() => quiet(namedHttpRequest({ host: ACCOUNT, method: 'POST', path: '/v1/x' })).end()).toThrow(REFUSED)
    })
  })

  it('the http guard\'s own judged request is not judged twice: a read it let through opens its socket', async () => {
    await asPlugin(async () => {
      const req = quiet(http.get({ host: NOWHERE, port: 9, path: '/' }))
      req.destroy()
      // The same read by a named import is judged only at its socket: refused, fail closed.
      expect(() => quiet(namedHttpGet({ host: NOWHERE, port: 9, path: '/' }))).toThrow(REFUSED)
    })
  })

  it('loopback goes, and so does Walnut\'s own call a plugin awaits (asWalnut), and code outside a plugin scope', async () => {
    accepted.length = 0
    const roundTrip = (s: net.Socket) => new Promise<void>((r) => { s.on('close', () => r()); s.on('error', () => r()) })
    await asPlugin(() => roundTrip(net.connect(port, '127.0.0.1')))
    await asPlugin(() => outward.asWalnut(() => { const s = quiet(net.connect(443, NOWHERE)); s.destroy() }))
    quiet(net.connect(443, NOWHERE)).destroy()
    expect(accepted).toEqual(['tcp'])
  })

  it('inside a send the leader counted it goes, and counts as the send\'s write', async () => {
    reports.length = 0
    await counted(async () => { quiet(net.connect(443, NOWHERE)).destroy() })
    expect(reports).toEqual([[`plugin-backend:${PLUGIN}:relay-send-1`, 'sent']])
  })
})

describe('datagrams and WebSockets', () => {
  it('a datagram to an account host is refused; one to this machine goes', async () => {
    const s = dgram.createSocket('udp4')
    try {
      asPlugin(() => expect(() => s.send('x', 53, ACCOUNT)).toThrow(/opened a datagram socket \(node:dgram\) to api\.example\.invalid/))
      asPlugin(() => expect(() => s.connect(53, ACCOUNT)).toThrow(/opened a datagram socket \(node:dgram\) to api\.example\.invalid/))
      await asPlugin(() => new Promise<void>((r, j) => s.send('x', port, '127.0.0.1', (err) => (err ? j(err) : r()))))
    } finally { s.close() }
  })

  it('a WebSocket to an account host is refused; one to this machine is made', () => {
    asPlugin(() => {
      expect(() => new WebSocket(`wss://${ACCOUNT}/stream`)).toThrow(/opened a WebSocket to api\.example\.invalid/)
      const ok = new WebSocket(`ws://127.0.0.1:${port}/`)
      ok.onerror = () => {}
      ok.close()
    })
    expect(new WebSocket(`ws://127.0.0.1:${port}/`)).toBeInstanceOf(WebSocket)
  })
})

describe('child processes and workers: refused in any plugin scope, a counted send too', () => {
  it('spawn (named too), exec, execFile, fork and the sync forms are refused; nothing runs', async () => {
    asPlugin(() => {
      expect(() => childProcess.spawn('true')).toThrow(NO_PROCESS)
      expect(() => namedSpawn('true')).toThrow(NO_PROCESS)
      expect(() => childProcess.exec('true')).toThrow(NO_PROCESS)
      expect(() => childProcess.execFile('true')).toThrow(NO_PROCESS)
      expect(() => childProcess.spawnSync('true')).toThrow(NO_PROCESS)
      expect(() => childProcess.execFileSync('true')).toThrow(NO_PROCESS)
      expect(() => namedExecSync('true')).toThrow(NO_PROCESS)
    })
    await expect(counted(async () => childProcess.spawn('true'))).rejects.toThrow(NO_PROCESS)
  })

  it('a worker thread is refused', () => {
    asPlugin(() => {
      expect(() => new workerThreads.Worker('0', { eval: true })).toThrow(/started a worker thread/)
      if (typeof (globalThis as { Worker?: unknown }).Worker === 'function') {
        expect(() => new (globalThis as unknown as { Worker: new (u: string) => unknown }).Worker('data:text/javascript,0')).toThrow(/started a worker thread/)
      }
    })
  })

  it('outside a plugin scope a child process runs as before', () => {
    expect(childProcess.spawnSync('true').status).toBe(0)
  })
})

describe.skipIf(!bun)('Bun\'s own ways', () => {
  it('Bun.spawn and Bun.spawnSync are refused; Bun.connect and Bun.udpSocket to an account host reject', async () => {
    await asPlugin(async () => {
      expect(() => bun!.spawn(['true'])).toThrow(NO_PROCESS)
      expect(() => bun!.spawnSync(['true'])).toThrow(NO_PROCESS)
      await expect(bun!.connect({ hostname: ACCOUNT, port: 443, socket: { data() {} } }) as Promise<unknown>).rejects.toThrow(/opened a socket \(Bun\.connect\) to api\.example\.invalid/)
      await expect(bun!.udpSocket({ connect: { hostname: ACCOUNT, port: 53 } }) as Promise<unknown>).rejects.toThrow(/opened a datagram socket \(Bun\.udpSocket\) to api\.example\.invalid/)
      // An unconnected one is made; each datagram is judged by its address.
      const u = await bun!.udpSocket({}) as { send(d: string, p: number, a: string): unknown; sendMany(l: unknown[]): unknown; close(): void }
      try {
        expect(() => u.send('x', 53, ACCOUNT)).toThrow(/to api\.example\.invalid/)
        expect(() => u.sendMany(['x', 53, '127.0.0.1', 'y', 53, ACCOUNT])).toThrow(/to api\.example\.invalid/)
        expect(() => u.send('x', port, '127.0.0.1')).not.toThrow()
      } finally { u.close() }
    })
  })

  it('every Bun shell is refused where it starts, nothing run: Bun.$, what it derives, a Shell, and one taken before the install', async () => {
    type Run = { then: Promise<unknown>['then']; run(): unknown; quiet(): Promise<unknown>; text(): Promise<string>; json(): Promise<unknown>; lines(): AsyncIterable<string>; arrayBuffer(): Promise<unknown>; bytes(): Promise<unknown>; blob(): Promise<unknown> }
    type Sh = ((s: TemplateStringsArray, ...v: unknown[]) => Run) & { nothrow(): Sh; throws(b: boolean): Sh; cwd(d: string): Sh; env(e: Record<string, string>): Sh }
    const $ = bun!.$ as unknown as Sh & { Shell: new () => Sh }
    const marker = path.join(os.tmpdir(), `walnut-shell-guard-${process.pid}`)
    const SHELL = /started a shell \(Bun\.\$\)/
    const shells: Array<[string, () => Sh]> = [
      ['Bun.$', () => $],
      ['a Bun.$ taken before the install', () => earlyShell as unknown as Sh],
      ['Bun.$.nothrow()', () => $.nothrow()],
      ['Bun.$.throws(false)', () => $.throws(false)],
      ['Bun.$.cwd()', () => $.cwd(os.tmpdir())],
      ['Bun.$.env()', () => $.env({ ACME: '1' })],
      ['new Bun.$.Shell()', () => new $.Shell()],
      ['new Bun.$.Shell().cwd().env().nothrow()', () => new $.Shell().cwd(os.tmpdir()).env({ ACME: '1' }).nothrow()],
    ]
    await asPlugin(async () => {
      for (const [name, make] of shells) {
        const sh = make()
        await expect(sh`touch ${marker}`, name).rejects.toThrow(SHELL)
        await expect(sh`touch ${marker}`.quiet(), `${name}.quiet()`).rejects.toThrow(SHELL)
        await expect(sh`touch ${marker}`.text(), `${name}.text()`).rejects.toThrow(SHELL)
        await expect(sh`touch ${marker}`.json(), `${name}.json()`).rejects.toThrow(SHELL)
        await expect(sh`touch ${marker}`.arrayBuffer(), `${name}.arrayBuffer()`).rejects.toThrow(SHELL)
        await expect(sh`touch ${marker}`.bytes(), `${name}.bytes()`).rejects.toThrow(SHELL)
        await expect(sh`touch ${marker}`.blob(), `${name}.blob()`).rejects.toThrow(SHELL)
        await expect((async () => { for await (const _ of sh`touch ${marker}`.lines()) { /* none */ } })(), `${name}.lines()`).rejects.toThrow(SHELL)
        expect(() => sh`touch ${marker}`.run(), `${name}.run()`).toThrow(SHELL)
      }
    })
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(marker)).toBe(false)
  })

  it('outside a plugin scope Bun.spawnSync and the shell run as before', async () => {
    expect((bun!.spawnSync(['true']) as { exitCode: number }).exitCode).toBe(0)
    const out = await (bun!.$ as unknown as (s: TemplateStringsArray) => { quiet(): Promise<{ stdout: Buffer }> })`echo walnut`.quiet()
    expect(out.stdout.toString().trim()).toBe('walnut')
  })
})

describe('the parts', () => {
  it('a socket\'s target: options, (port, host), net.connect\'s normalized [options, cb], a unix path', async () => {
    const { socketTarget } = await import('../../../src/core/plugins/placed-code-guard.js')
    expect(socketTarget([{ host: 'a.example', port: 1 }])).toBe('a.example')
    expect(socketTarget([[{ host: 'b.example', port: 1 }, null]])).toBe('b.example')
    expect(socketTarget([443, 'c.example'])).toBe('c.example')
    expect(socketTarget([443])).toBe('localhost')
    expect(socketTarget([{ path: '/tmp/x.sock' }])).toBeNull()
    expect(socketTarget(['/tmp/x.sock'])).toBeNull()
  })

  it('with no leader-counted sender (the leader, a copy, the experiment off) nothing is refused', () => {
    doors.installReplicaOutwardSender(null)
    try {
      asPlugin(() => {
        quiet(net.connect(443, NOWHERE)).destroy()
        expect(childProcess.spawnSync('true').status).toBe(0)
      })
    } finally {
      doors.holdAccountDoorsUntilLeader(null)
      doors.installReplicaOutwardSender({ async begin() {}, report(opId, outcome) { reports.push([opId, outcome]) } })
    }
  })
})
