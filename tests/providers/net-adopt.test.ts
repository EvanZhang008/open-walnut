/**
 * walnut-net survives a restart of the daemon (experiment net_survives_restart, net-adopt.ts and
 * net-core.ts). Before it, every restart of the Walnut server stopped walnut-net and dropped every host
 * link for about 8 s (2026-12-11: 15 production restarts, walnut-net "stopping SIGTERM" after each).
 *
 * No walnut-net is needed: a stand-in "machine" runs fake walnut-net processes that outlive the
 * supervisor that started them (each one is a control socket answering hello, hold, stop and reload,
 * and a running.json, as walnut-net 0.4.0 writes it). Every case is a supervisor stopping and the next
 * one starting on the same net state dir.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { createNetSupervisor, type NetDeps } from '../../src/providers/net-core.js'
import { defaultAdoptIo, type AdoptIo } from '../../src/providers/net-adopt.js'

const SELF = 'c'.repeat(64)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-adopt-')))
const machines: Array<ReturnType<typeof machine>> = []
afterAll(() => {
  // What a case left running (it outlived its supervisor) ends with the suite.
  for (const m of machines) for (const r of m.alive()) r.die(null, 'SIGTERM')
  if (root.includes('wn-net-adopt-')) fs.rmSync(root, { recursive: true, force: true })
})

const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')

interface FakeNet { pid: number; args: string[]; opts: SpawnOptions; bin: string; alive: boolean; leased: boolean; proc: ChildProcess; die: (code: number | null, sig: string | null) => void; silence: () => void }

/** One machine: the fake walnut-net processes, by pid, and everything asked of them. */
function machine() {
  const procs = new Map<number, FakeNet>()
  const ops: Array<{ pid: number; op: string }> = []
  const signals: Array<{ pid: number; sig: string }> = []
  let nextPid = 51000
  let restartOnReload = false
  // The start time of a pid cannot be read (then it is not taken over: no signal could be checked).
  let startUnread = false
  const spawn: NetDeps['spawn'] = (cmd, args, opts) => {
    const p = new EventEmitter() as ChildProcess
    const stdout = new PassThrough()
    Object.assign(p, { stdout, stderr: new PassThrough(), stdin: new PassThrough(), unref: () => {} })
    if (args[0] === 'id') {
      Object.assign(p, { pid: nextPid++ })
      setTimeout(() => stdout.write(JSON.stringify({ id: SELF }) + '\n'), 1)
      setTimeout(() => p.emit('exit', 0, null), 20)
      return p
    }
    const pid = nextPid++
    const configFile = args[2]!
    const leased = args.includes('--lease-secs')
    let cfgText = fs.readFileSync(configFile, 'utf8')
    const control = (JSON.parse(cfgText) as { control: string }).control
    const running = path.join(path.dirname(configFile), 'running.json')
    const binSha = sha(fs.readFileSync(cmd))
    const startedAt = Date.now()
    const me: FakeNet = { pid, args: [...args], opts, bin: cmd, alive: true, leased, proc: p, die: () => {}, silence: () => {} }
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8')
      sock.on('data', (d: string) => {
        const req = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
        ops.push({ pid, op: req.op })
        const answer = (v: Record<string, unknown>) => sock.end(JSON.stringify(v) + '\n')
        if (req.op === 'hello') {
          return answer({ ok: true, version: '0.4.0', protocol: 5, pid, startedAt, binary: { path: cmd, sha256: leased ? binSha : null }, configSha256: sha(cfgText), lease: leased ? { secs: 45, leftMs: 45_000 } : null })
        }
        if (req.op === 'hold') return answer({ ok: true, lease: leased ? { secs: 45, leftMs: 45_000 } : null })
        if (req.op === 'stop') { answer({ ok: true }); setTimeout(() => me.die(0, null), 5); return }
        if (req.op === 'reload') {
          cfgText = fs.readFileSync(configFile, 'utf8')
          if (restartOnReload) { answer({ ok: true, restart: true }); setTimeout(() => me.die(75, null), 5); return }
          return answer({ ok: true })
        }
        answer({ ok: true, peers: [] })
      })
    })
    me.die = (code, sig) => {
      if (!me.alive) return
      me.alive = false
      server.close()
      fs.rmSync(control, { force: true })
      try { if ((JSON.parse(fs.readFileSync(running, 'utf8')) as { pid: number }).pid === pid) fs.rmSync(running) } catch { /* none */ }
      // Only the supervisor that started it hears its exit (its parent); a later one sees it go.
      p.emit('exit', code, sig)
    }
    // Hung: its pid lives on, its socket answers nothing.
    me.silence = () => { server.close(); fs.rmSync(control, { force: true }) }
    Object.assign(p, { pid, kill: (sig?: string) => { signals.push({ pid, sig: sig ?? 'SIGTERM' }); setTimeout(() => me.die(null, sig ?? 'SIGTERM'), 5); return true } })
    procs.set(pid, me)
    server.listen(control, () => {
      if (leased) fs.writeFileSync(running, JSON.stringify({ pid, startedAt, version: '0.4.0', protocol: 5, binary: { path: cmd, sha256: binSha }, config: configFile, control, leaseSecs: 45 }), { mode: 0o600 })
      stdout.write(JSON.stringify({ event: 'ready', id: SELF, control, protocol: 5 }) + '\n')
    })
    return p
  }
  // What a supervisor that did not start a process reads of it: its start time, alive, a signal.
  const io: AdoptIo = {
    ...defaultAdoptIo,
    startOf: async (pid) => (procs.get(pid)?.alive && !startUnread ? { id: `start-${pid}`, ms: Date.now() } : null),
    alive: (pid) => !!procs.get(pid)?.alive,
    signal: (pid, sig) => { signals.push({ pid, sig }); procs.get(pid)?.die(null, sig) },
  }
  const runs = () => [...procs.values()]
  const alive = () => runs().filter((r) => r.alive)
  return { spawn, io, ops, signals, procs, runs, alive, set restartOnReload(v: boolean) { restartOnReload = v }, set startUnread(v: boolean) { startUnread = v } }
}

function setup(name: string) {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  const portFile = path.join(dir, 'daemon.port')
  fs.writeFileSync(portFile, '1\n')
  const binA = path.join(dir, 'walnut-net-a')
  const binB = path.join(dir, 'walnut-net-b')
  fs.writeFileSync(binA, 'walnut-net build a')
  fs.writeFileSync(binB, 'walnut-net build b')
  const m = machine()
  machines.push(m)
  const stateDir = path.join(dir, 'net')
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = []
  const supervisor = (opts: { survives: boolean; bin?: string | null; previousBin?: string }) => createNetSupervisor({
    spawn: m.spawn, stateDir, portFile, bin: () => (opts.bin === undefined ? binA : opts.bin), survivesRestart: opts.survives, holdMs: 40, silentEndMs: 0, adoptIo: m.io,
    log: (_level, msg, fields) => { logs.push({ msg, fields }) },
    ...(opts.previousBin ? { previousBin: () => opts.previousBin!, fetchBin: () => new Promise<string>(() => {}) } : {}),
  })
  return { m, stateDir, binA, binB, supervisor, logs, configFile: path.join(stateDir, 'config.json') }
}

const holdsOf = (m: ReturnType<typeof machine>, pid: number) => m.ops.filter((o) => o.pid === pid && o.op === 'hold').length

describe('walnut-net survives a restart of the daemon (net_survives_restart)', () => {
  it('starts it on a lease, detached with stdin closed, holds it, and leaves it running at shutdown', async () => {
    const { m, supervisor, configFile } = setup('lease')
    const a = supervisor({ survives: true })
    expect((await a.configure({ relayMode: 'none', members: [] })).running).toBe(true)
    const [first] = m.runs()
    expect(first.args).toEqual(['run', '--config', configFile, '--lease-secs', '45'])
    expect(first.opts.detached).toBe(true)
    expect((first.opts.stdio as unknown[])[0]).toBe('ignore')
    await vi.waitFor(() => expect(holdsOf(m, first.pid)).toBeGreaterThanOrEqual(2))
    expect(await a.status()).toMatchObject({ running: true, pid: first.pid, leased: true, adopted: false })

    await a.shutdown()
    expect(m.signals).toEqual([])
    expect(m.ops.filter((o) => o.op === 'stop')).toEqual([])
    expect(first.alive).toBe(true)
  })

  it('the next daemon takes the running one over: no new start, no reload of the same config, held again', async () => {
    const { m, supervisor } = setup('adopt')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()

    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, pid: first.pid, leased: true, adopted: true, endpointId: SELF }))
    expect(m.runs()).toHaveLength(1)
    expect(m.ops.filter((o) => o.op === 'reload')).toEqual([])
    const before = holdsOf(m, first.pid)
    await vi.waitFor(() => expect(holdsOf(m, first.pid)).toBeGreaterThanOrEqual(before + 2))
    // Calls go to it as to a child of its own.
    expect(await b.networkChange()).toMatchObject({ sent: true })

    // A config the server changes reaches it by a reload, as before.
    await b.configure({ relayMode: 'none', members: [{ id: 'd'.repeat(64), name: 'host' }] })
    expect(m.ops.filter((o) => o.op === 'reload')).toHaveLength(1)
    expect(m.runs()).toHaveLength(1)

    // And it is left running again for the daemon after this one.
    await b.shutdown()
    expect(first.alive).toBe(true)
    const c = supervisor({ survives: true })
    c.start()
    await vi.waitFor(async () => expect(await c.status()).toMatchObject({ running: true, pid: first.pid, adopted: true }))
    await c.stop()
    await vi.waitFor(() => expect(first.alive).toBe(false))
  })

  it('a binary that changed: the running one is asked to stop over its socket, then the new one starts', async () => {
    const { m, supervisor, binB } = setup('binary')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()

    const b = supervisor({ survives: true, bin: binB })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, leased: true, adopted: false }))
    expect(m.ops).toContainEqual({ pid: first.pid, op: 'stop' })
    expect(first.alive).toBe(false)
    expect(m.alive().map((r) => r.bin)).toEqual([binB])
    // Never signalled: the stop on its own socket ended it.
    expect(m.signals).toEqual([])
  })

  it('running.json naming another pid is not taken over: that one is stopped and a new one starts', async () => {
    const { m, supervisor, stateDir } = setup('mismatch')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const file = path.join(stateDir, 'running.json')
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), pid: 1234 }))

    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }))
    expect(first.alive).toBe(false)
    expect(m.alive()).toHaveLength(1)
    expect(m.alive()[0].pid).not.toBe(first.pid)
  })

  it('one taken over that dies is seen by its watch and started again', async () => {
    const { m, supervisor } = setup('crash')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ pid: first.pid, adopted: true }))

    first.die(null, 'SIGKILL')
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }), { timeout: 10_000 })
    expect(m.alive()).toHaveLength(1)
    expect(m.alive()[0].pid).not.toBe(first.pid)
    expect((await b.status()).restarts).toBeGreaterThanOrEqual(1)
  })

  it('a reload that needs a new endpoint ends the one taken over, and the next starts at once', async () => {
    const { m, supervisor } = setup('restart')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ pid: first.pid, adopted: true }))

    m.restartOnReload = true
    await b.configure({ relayMode: 'none', members: [{ id: 'e'.repeat(64), name: 'host' }] })
    m.restartOnReload = false
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }))
    expect(first.alive).toBe(false)
    expect(m.alive()).toHaveLength(1)
  })

  it('enabled:false ends the one taken over (over its socket) and starts none', async () => {
    const { m, supervisor } = setup('disable')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ pid: first.pid, adopted: true }))

    expect(await b.configure({ enabled: false })).toMatchObject({ running: false })
    expect(first.alive).toBe(false)
    expect(m.ops).toContainEqual({ pid: first.pid, op: 'stop' })
    expect(m.alive()).toEqual([])
  })

  it('rollback: a daemon with the experiment off meets the leased one, asks it to stop, then starts it as before', async () => {
    const { m, supervisor, configFile } = setup('rollback')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()

    const old = supervisor({ survives: false })
    old.start()
    await vi.waitFor(async () => expect(await old.status()).toMatchObject({ running: true }))
    expect(m.ops).toContainEqual({ pid: first.pid, op: 'stop' })
    expect(first.alive).toBe(false)
    const [now] = m.alive()
    expect(now.args).toEqual(['run', '--config', configFile, '--exit-on-stdin-eof'])
    expect(now.opts.detached).toBe(false)
    // Off: its shutdown ends it, as before.
    await old.shutdown()
    await vi.waitFor(() => expect(now.alive).toBe(false))
  })

  it('a walnut-net whose start time cannot be read is not taken over: it is asked to stop over its socket', async () => {
    const { m, supervisor } = setup('unread')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    m.startUnread = true
    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }))
    m.startUnread = false
    expect(m.ops).toContainEqual({ pid: first.pid, op: 'stop' })
    expect(m.alive().map((r) => r.pid)).not.toContain(first.pid)
  })

  it('one taken over that stops answering (its pid alive) is ended after two missed looks, and only then a new one starts', async () => {
    const { m, supervisor, logs } = setup('hung')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor({ survives: true })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ pid: first.pid, adopted: true }))

    first.silence()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }), { timeout: 10_000 })
    // Never two: the hung one was signalled (after its start check) and gone before the new start.
    expect(m.signals).toContainEqual({ pid: first.pid, sig: 'SIGTERM' })
    expect(first.alive).toBe(false)
    expect(m.alive()).toHaveLength(1)
    // Its exit names why it ended (the new start's ready line clears lastError).
    expect(logs).toContainEqual(expect.objectContaining({ msg: 'walnut-net exited', fields: expect.objectContaining({ why: expect.stringContaining('stopped answering') }) }))
  })

  it('a daemon stopped while it looks at the one running leaves it alone (its lease, or the next daemon, decides)', async () => {
    const { m, supervisor } = setup('stopping')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor({ survives: true })
    b.start()
    await b.stop()
    expect(first.alive).toBe(true)
    expect(m.ops.filter((o) => o.op === 'stop')).toEqual([])
    expect(m.signals).toEqual([])
    expect(m.runs()).toHaveLength(1)
  })

  it('while this version downloads, the one running the older download is kept, not replaced twice', async () => {
    const { m, supervisor, binA } = setup('previous')
    const a = supervisor({ survives: true })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    // The next daemon is a newer version, not downloaded yet; binA is its older download.
    const b = supervisor({ survives: true, bin: null, previousBin: binA })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, pid: first.pid, adopted: true }))
    expect(m.runs()).toHaveLength(1)
    expect(m.ops.filter((o) => o.op === 'stop')).toEqual([])
  })

  it('a host daemon takes the experiment from the leader in net.configure and keeps it for its restarts', async () => {
    const { m, supervisor, stateDir } = setup('told')
    const a = supervisor({ survives: false })
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    expect(first.leased).toBe(false)
    await a.configure({ relayMode: 'none', members: [], survivesRestart: true })
    expect(fs.readFileSync(path.join(stateDir, 'survives-restart'), 'utf8').trim()).toBe('1')
    // Told while it ran as before: that one is not restarted for it, and ends at this shutdown.
    expect(m.runs()).toHaveLength(1)
    expect(first.alive).toBe(true)
    await a.shutdown()
    await vi.waitFor(() => expect(first.alive).toBe(false))
    // The next daemon (nothing in its own options) starts on a lease, and leaves it running.
    const b = supervisor({ survives: false })
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, leased: true }))
    const [second] = m.alive()
    await b.shutdown()
    expect(second.alive).toBe(true)
    // Told off again: the daemon after that takes it over no more, and ends it.
    const c = supervisor({ survives: false })
    c.start()
    await vi.waitFor(async () => expect(await c.status()).toMatchObject({ running: true }))
    await c.configure({ relayMode: 'none', members: [], survivesRestart: false })
    expect(fs.readFileSync(path.join(stateDir, 'survives-restart'), 'utf8').trim()).toBe('0')
    await c.shutdown()
    await vi.waitFor(() => expect(m.alive()).toEqual([]))
  })
})
