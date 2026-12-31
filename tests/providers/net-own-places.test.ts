/**
 * walnut-net's config.json names places on this machine: the server's port file (each link that comes
 * in is piped to the port it holds), its key and its control socket. The server's runtime dir moves at
 * a reboot (lib/daemon-dir.ts serviceStartDir), and only net.configure wrote the config, which the
 * leader sends over a link that needs the port file: a host moved so was on the network, and no link
 * ever reached its server again (2026-12-31).
 *
 * So at its start a server makes the config say what net.configure would write there now, whole: a
 * field added to the config later that names a place fails the first test until a start follows it too.
 *
 * No walnut-net is needed: the spawn is a stand-in that reads its config once, at its start, as the
 * real one does with these fields.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { createNetSupervisor, parseNetConfig, type NetDeps } from '../../src/providers/net-core.js'
import { netConfigFileText, netConfigTextHere } from '../../src/providers/net-config-core.js'
import { defaultAdoptIo, type AdoptIo } from '../../src/providers/net-adopt.js'

const SELF = 'b'.repeat(64)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-own-')))
afterAll(() => { if (root.includes('wn-net-own-')) fs.rmSync(root, { recursive: true, force: true }) })

/** How long a takeover may take on a busy machine; it is done in milliseconds. */
const SOON = { timeout: 8_000 }

const REQ = { relays: ['https://relay.example.test'], members: [{ id: 'd'.repeat(64), name: 'laptop', accept: true }] }

interface Run { pid: number; alive: boolean; portFile: string; goodAtStart: string | null; end: () => void }

/** A machine whose walnut-net answers its ops and ends on a stop or a signal. */
function machine(stateDir: string) {
  const runs: Run[] = []
  const logs: string[] = []
  const spawn: NetDeps['spawn'] = (cmd, args) => {
    const p = new EventEmitter() as ChildProcess
    const stdout = new PassThrough()
    const pid = 43000 + runs.length
    Object.assign(p, { stdout, stderr: new PassThrough(), stdin: new PassThrough(), pid, unref: () => {} })
    if (args[0] === 'id') {
      setTimeout(() => { stdout.write(JSON.stringify({ id: SELF }) + '\n'); setImmediate(() => p.emit('exit', 0, null)) }, 1)
      return p
    }
    const configFile = args[2]!
    const text = fs.readFileSync(configFile, 'utf8')
    const cfg = JSON.parse(text) as { control: string; daemonPortFile: string }
    const runningFile = path.join(stateDir, 'running.json')
    const startedAt = Date.now()
    const sha = createHash('sha256').update(fs.readFileSync(cmd)).digest('hex')
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8')
      sock.on('error', () => { /* the caller left */ })
      sock.on('data', (d: string) => {
        const { op } = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
        const lease = args.includes('--lease-secs') ? { secs: 45, leftMs: 45_000 } : null
        const hello = { ok: true, version: '0.4.3', protocol: 5, pid, startedAt, binary: { path: cmd, sha256: sha }, configSha256: createHash('sha256').update(text).digest('hex'), lease }
        sock.end(JSON.stringify(op === 'hello' ? hello : { ok: true, restart: false, peers: [] }) + '\n')
        if (op === 'stop') me.end()
      })
    })
    const me: Run = {
      pid, alive: true, portFile: cfg.daemonPortFile,
      goodAtStart: fs.existsSync(path.join(stateDir, 'config.last-good.json')) ? fs.readFileSync(path.join(stateDir, 'config.last-good.json'), 'utf8') : null,
      end: () => {
        if (!me.alive) return
        me.alive = false
        server.close()
        fs.rmSync(cfg.control, { force: true })
        fs.rmSync(runningFile, { force: true })
        setImmediate(() => p.emit('exit', 0, null))
      },
    }
    Object.assign(p, { kill: () => { me.end(); return true } })
    runs.push(me)
    server.listen(cfg.control, () => {
      if (args.includes('--lease-secs')) fs.writeFileSync(runningFile, JSON.stringify({ pid, startedAt, version: '0.4.3', protocol: 5, binary: { path: cmd, sha256: sha }, config: configFile, control: cfg.control, leaseSecs: 45 }), { mode: 0o600 })
      stdout.write(JSON.stringify({ event: 'ready', id: SELF, protocol: 5 }) + '\n')
    })
    return p
  }
  const of = (pid: number) => runs.find((r) => r.pid === pid)
  const io: AdoptIo = {
    ...defaultAdoptIo,
    startOf: async (pid) => (of(pid)?.alive ? { id: `start-${pid}`, ms: Date.now() } : null),
    alive: (pid) => !!of(pid)?.alive,
    signal: (pid) => { of(pid)?.end() },
  }
  return { runs, logs, spawn, io }
}

function setup(name: string, survives: boolean) {
  const dir = path.join(root, name)
  const stateDir = path.join(dir, 'net')
  const bin = path.join(dir, 'walnut-net')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(bin, 'walnut-net')
  const m = machine(stateDir)
  const at = (runtime: string) => {
    fs.mkdirSync(path.join(dir, runtime), { recursive: true })
    const portFile = path.join(dir, runtime, 'daemon.port')
    fs.writeFileSync(portFile, '1\n')
    return { portFile, s: createNetSupervisor({ spawn: m.spawn, stateDir, portFile, bin: () => bin, survivesRestart: survives, holdMs: 40, adoptIo: m.io, log: (_level, msg) => { m.logs.push(msg) } }) }
  }
  return { m, at, read: (file: string) => fs.readFileSync(path.join(stateDir, file), 'utf8') }
}

describe('walnut-net finds a Walnut server whose runtime dir moved', () => {
  it('a start writes the config net.configure would write there, and starts walnut-net on it', async () => {
    const { m, at, read } = setup('moved', false)
    const old = at('tmp')
    await old.s.configure(REQ)
    await old.s.stop()
    expect(JSON.parse(read('config.json')).daemonPortFile).toBe(old.portFile)

    const now = at('home')
    now.s.start()
    await vi.waitFor(async () => expect(await now.s.status()).toMatchObject({ running: true }))
    expect(m.runs.at(-1)!.portFile).toBe(now.portFile)
    const cfg = JSON.parse(read('config.json')) as { key: string; control: string }
    const configured = netConfigFileText(parseNetConfig(REQ), { self: SELF, keyFile: cfg.key, portFile: now.portFile, control: now.s.controlPath })
    expect(read('config.json')).toBe(configured)
    // A rollback puts back nothing that names the old place: read before the ready line writes it anew.
    expect(m.runs.at(-1)!.goodAtStart).toBe(configured)
    await now.s.stop()
  })

  it('one left running by the server before is started again: a reload keeps the old place', async () => {
    const { m, at } = setup('survivor', true)
    const old = at('tmp')
    await old.s.configure(REQ)
    await old.s.shutdown()
    expect(m.runs.map((r) => r.alive)).toEqual([true])

    const now = at('home')
    now.s.start()
    await vi.waitFor(async () => {
      expect(await now.s.status()).toMatchObject({ running: true })
      expect(m.runs.filter((r) => r.alive).map((r) => r.portFile)).toEqual([now.portFile])
    }, SOON)
    expect(m.logs).toContain('walnut-net taken over from the previous Walnut server')
    await now.s.stop()
    expect(m.runs.filter((r) => r.alive)).toEqual([])
  })

  it('a server that shuts down while it looks at that one leaves the next server to do it', async () => {
    const { m, at } = setup('cut', true)
    const old = at('tmp')
    await old.s.configure(REQ)
    await old.s.shutdown()

    const cut = at('home')
    cut.s.start()
    await cut.s.shutdown()
    expect(m.runs.map((r) => r.alive)).toEqual([true])

    const now = at('home')
    now.s.start()
    await vi.waitFor(() => expect(m.runs.filter((r) => r.alive).map((r) => r.portFile)).toEqual([now.portFile]), SOON)
    await now.s.stop()
  })

  it('a server that stops while it starts that one again leaves none running', async () => {
    const { m, at } = setup('stopping', true)
    const old = at('tmp')
    await old.s.configure(REQ)
    await old.s.shutdown()
    const now = at('home')
    now.s.start()
    await vi.waitFor(() => expect(m.runs[0].alive).toBe(false), { ...SOON, interval: 1 })
    await now.s.stop()
    expect(m.runs.filter((r) => r.alive)).toEqual([])
    expect(await now.s.status()).toMatchObject({ running: false })
  })

  it('a server where it was before writes nothing', () => {
    const at = { keyFile: '/h/net.key', portFile: '/h/daemon.port', control: '/h/ctl.sock' }
    const text = netConfigFileText(parseNetConfig(REQ), { self: SELF, ...at })
    expect(netConfigTextHere(text, at)).toBeNull()
    // Not a config a server wrote: left as it is.
    for (const other of ['{ half', '{}', 'null', '[]']) expect(netConfigTextHere(other, at)).toBeNull()
    expect(netConfigTextHere(text, { ...at, portFile: '/new/daemon.port' })).toBe(text.replace('/h/daemon.port', '/new/daemon.port'))
  })
})
