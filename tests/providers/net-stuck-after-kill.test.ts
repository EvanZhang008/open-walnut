/**
 * A walnut-net that was ended and keeps its pid after the SIGKILL never holds up the next one
 * (net-adopt.ts STUCK_AFTER_KILL_MS, net-core.ts watchExit 'stuck', clearRunning's onBeside).
 *
 * A walnut-net the server has taken over can stop answering its control socket. The hold's two
 * missed hellos then end it (SIGTERM, then SIGKILL), but its pid can stay long after the SIGKILL
 * when the kernel is slow to close its sockets. If its exit is told only once the pid is gone, the
 * next walnut-net starts late and every host link waits all that time.
 *
 * The class: every way the supervisor ends a walnut-net (the hold's end of one taken over, the look
 * after a signal ending a child it started, the daemon's own stopChild, a restart for a new endpoint
 * that never finishes exiting, and the start's clearing of one not taken over) must not wait for its pid. Each is covered here: one SIGKILLed that keeps its pid
 * STUCK_AFTER_KILL_MS on is told ended at once, its control socket path is unlinked, the next starts
 * beside it and answers on the same path, and the old one's real exit later changes nothing.
 *
 * The stand-in walnut-net processes are faithful where it matters: a hung one keeps its listener
 * (connections are taken, nothing answers), a SIGKILL it outlives makes it answer nothing ever
 * again, its socket file stays on disk (no code of its own runs to remove it), and a new one
 * refuses to start while a connect to the path succeeds, as native/walnut-net control.rs `bind` does.
 *
 * MACHINE SAFETY: no real process is spawned or signalled; every pid is a stand-in's, in this file's
 * own temp dir.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { createNetSupervisor, type NetDeps } from '../../src/providers/net-core.js'
import { controlInode, unlinkControlSocket } from '../../src/providers/net-control.js'
import { defaultAdoptIo, netHello, NET_SILENT_END_MS, RESTART_EXIT_MS, STUCK_AFTER_KILL_MS, type AdoptIo } from '../../src/providers/net-adopt.js'
import { HUNG_GRACE_MS } from '../../src/providers/net-core-commands.js'

const SELF = 'e'.repeat(64)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-stuck-')))
const servers: net.Server[] = []
const supervisors: Array<{ stop: () => Promise<void> }> = []
afterAll(async () => {
  for (const s of supervisors) await s.stop()
  for (const srv of servers) srv.close()
  if (root.includes('wn-net-stuck-')) fs.rmSync(root, { recursive: true, force: true })
})

const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')

interface FakeNet {
  pid: number
  bin: string
  alive: boolean
  /** It answers its control socket (false: hung, its listener still takes connections). */
  answering: boolean
  /** A SIGKILL leaves its pid (held in the kernel) until `finish()`. */
  stuckOnKill: boolean
  /** It answers `stop` and goes on running. */
  ignoreStop: boolean
  /** The hellos it was sent, answered or not. */
  hellos: number
  signals: string[]
  /** The SIGKILL it outlived finally takes it. */
  finish: () => void
}

function machine() {
  const procs = new Map<number, FakeNet>()
  /** Starts a new walnut-net refused: a connect to its control socket path succeeded. */
  const refused: number[] = []
  let nextPid = 61000
  /** What each start after now is: stuck on SIGKILL, deaf to `stop`. */
  const next = { stuckOnKill: false, ignoreStop: false }
  /** A reload answers `restart: true` (a new endpoint): it then exits 75, or, stuck on its way out, keeps its pid. */
  const reloads = { restart: false }
  const spawn: NetDeps['spawn'] = (cmd, args) => {
    const p = new EventEmitter() as ChildProcess
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    Object.assign(p, { stdout, stderr, stdin: new PassThrough(), unref: () => {}, exitCode: null, signalCode: null })
    if (args[0] === 'id') {
      Object.assign(p, { pid: nextPid++ })
      setTimeout(() => stdout.write(JSON.stringify({ id: SELF }) + '\n'), 1)
      setTimeout(() => p.emit('exit', 0, null), 20)
      return p
    }
    const pid = nextPid++
    const configFile = args[2]!
    const leased = args.includes('--lease-secs')
    const cfgText = fs.readFileSync(configFile, 'utf8')
    const control = (JSON.parse(cfgText) as { control: string }).control
    const running = path.join(path.dirname(configFile), 'running.json')
    const binSha = sha(fs.readFileSync(cmd))
    const startedAt = Date.now()
    const me: FakeNet = { pid, bin: cmd, alive: true, answering: true, stuckOnKill: next.stuckOnKill, ignoreStop: next.ignoreStop, hellos: 0, signals: [], finish: () => {} }
    Object.assign(p, { pid })
    procs.set(pid, me)
    const conns = new Set<net.Socket>()
    const server = net.createServer((sock) => {
      sock.setEncoding('utf8')
      sock.on('error', () => {})
      conns.add(sock)
      sock.on('close', () => conns.delete(sock))
      // Gone: nobody takes this listener's connections (kept open only until the suite ends).
      if (!me.alive) { sock.destroy(); return }
      sock.on('data', (d: string) => {
        const req = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
        if (req.op === 'hello') me.hellos++
        if (!me.answering) return
        const answer = (v: Record<string, unknown>) => sock.end(JSON.stringify(v) + '\n')
        if (req.op === 'hello') return answer({ ok: true, version: '0.4.0', protocol: 5, pid, startedAt, binary: { path: cmd, sha256: leased ? binSha : null }, configSha256: sha(cfgText), lease: leased ? { secs: 45, leftMs: 45_000 } : null })
        if (req.op === 'hold') return answer({ ok: true, lease: leased ? { secs: 45, leftMs: 45_000 } : null })
        if (req.op === 'stop') { answer({ ok: true }); if (!me.ignoreStop) setTimeout(() => die(0, null), 5); return }
        if (req.op === 'network-change') return answer({ ok: true, refreshed: 1 })
        if (req.op === 'reload') {
          if (!reloads.restart) return answer({ ok: true, restart: false })
          answer({ ok: true, restart: true })
          // main.rs: it removes its socket file, then closes its endpoint and exits; a stuck one stays there.
          if (me.stuckOnKill) { me.answering = false; setTimeout(() => closeListener(false), 5) } else setTimeout(() => die(75, null), 5)
          return
        }
        answer({ ok: true, peers: [] })
      })
    })
    servers.push(server)
    let ino: number | null = null
    // Its listener goes, as at a real process's end: its connections reset, the socket file removed by
    // its own exit (`keepFile` false) or left stale, refusing connects (a SIGKILL runs none of its code).
    // Only while the path still names this listener: closing a bound socket may unlink its path, which
    // is a successor's by now otherwise (then it is closed with the suite, and nobody can reach it).
    const closeListener = (keepFile: boolean) => {
      for (const c of conns) c.destroy()
      if (ino === null || controlInode(control) !== ino) return
      const aside = `${control}.gone-${pid}`
      fs.renameSync(control, aside)
      server.close(() => { if (keepFile && !fs.existsSync(control)) fs.renameSync(aside, control); else fs.rmSync(aside, { force: true }) })
    }
    const die = (code: number | null, sig: string | null) => {
      if (!me.alive) return
      me.alive = false
      me.answering = false
      if (sig !== 'SIGKILL') {
        try { if ((JSON.parse(fs.readFileSync(running, 'utf8')) as { pid: number }).pid === pid) fs.rmSync(running) } catch { /* none */ }
      }
      closeListener(sig === 'SIGKILL')
      Object.assign(p, { exitCode: code, signalCode: sig })
      // Only the server that started it hears its exit (its parent); a later one sees its pid go.
      setTimeout(() => p.emit('exit', code, sig), 2)
    }
    me.finish = () => die(null, 'SIGKILL')
    const deliver = (sig: string) => {
      me.signals.push(sig)
      if (!me.alive) return
      if (sig === 'SIGKILL') {
        // Held in the kernel: no code of its own runs again, so its socket never answers again.
        if (me.stuckOnKill) { me.answering = false; return }
        die(null, 'SIGKILL')
        return
      }
      // A hung one never gets to its SIGTERM handler.
      if (me.answering) die(0, null)
    }
    Object.assign(p, { kill: (sig?: string) => { deliver(sig ?? 'SIGTERM'); return true } })
    // native/walnut-net control.rs bind: a path a connect succeeds on is another walnut-net's.
    const bind = () => {
      if (!fs.existsSync(control)) return listen()
      const probe = net.createConnection(control)
      probe.on('connect', () => {
        probe.destroy()
        refused.push(pid)
        me.alive = false
        stderr.write(`Error: control socket: another walnut-net already runs on ${control}\n`)
        Object.assign(p, { exitCode: 1 })
        setTimeout(() => p.emit('exit', 1, null), 2)
      })
      probe.on('error', () => { fs.rmSync(control, { force: true }); listen() })
    }
    const listen = () => server.listen(control, () => {
      ino = controlInode(control)
      if (leased) fs.writeFileSync(running, JSON.stringify({ pid, startedAt, version: '0.4.0', protocol: 5, binary: { path: cmd, sha256: binSha }, config: configFile, control, leaseSecs: 45 }), { mode: 0o600 })
      stdout.write(JSON.stringify({ event: 'ready', id: SELF, control, protocol: 5 }) + '\n')
    })
    bind()
    return p
  }
  // What a server that did not start a process reads of it.
  const io: AdoptIo = {
    ...defaultAdoptIo,
    startOf: async (pid) => (procs.get(pid)?.alive ? { id: `start-${pid}`, ms: 1_000 } : null),
    alive: (pid) => !!procs.get(pid)?.alive,
    signal: (pid, sig) => { const m = procs.get(pid); if (!m) throw new Error('ESRCH'); (spawnedKill.get(pid) ?? (() => {}))(sig) },
  }
  // Signals by pid reach the same stand-in as its ChildProcess.kill.
  const spawnedKill = new Map<number, (sig: string) => void>()
  const wrapped: NetDeps['spawn'] = (cmd, args, opts) => {
    const p = spawn(cmd, args, opts)
    if (p.pid) spawnedKill.set(p.pid, (sig) => { p.kill(sig as NodeJS.Signals) })
    return p
  }
  const runs = () => [...procs.values()]
  return { spawn: wrapped, io, procs, runs, refused, next, reloads }
}

function setup(name: string, opts: { survives: boolean; silentEndMs?: number }) {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  const portFile = path.join(dir, 'daemon.port')
  fs.writeFileSync(portFile, '1\n')
  const binA = path.join(dir, 'walnut-net-a')
  const binB = path.join(dir, 'walnut-net-b')
  fs.writeFileSync(binA, 'walnut-net build a')
  fs.writeFileSync(binB, 'walnut-net build b')
  const m = machine()
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = []
  const clock = { shift: 0 }
  const supervisor = (bin = binA) => {
    const s = createNetSupervisor({
      spawn: m.spawn, stateDir: path.join(dir, 'net'), portFile, bin: () => bin, survivesRestart: opts.survives, holdMs: 40, silentEndMs: opts.silentEndMs ?? 0, adoptIo: m.io,
      now: () => Date.now() + clock.shift,
      log: (_level, msg, fields) => { logs.push({ msg, fields }) },
    })
    supervisors.push(s)
    return s
  }
  const logged = (msg: string) => logs.filter((l) => l.msg === msg)
  return { m, supervisor, logs, logged, clock, binB }
}

const BESIDE = 'walnut-net did not exit after SIGKILL; a new one starts beside it'
const LATE_EXIT = 'walnut-net that did not exit after SIGKILL has now exited'

// 2026-12-31 20:43Z: a Mac with no CPU to give kept walnut-net from running for 14.5 s. Two hellos missed,
// so it was ended just after it ran again, and all 66 host links dropped with it.
describe('a walnut-net that is only starved is not ended', () => {
  it('one taken over that misses more than two looks and answers again before NET_SILENT_END_MS keeps running, never signalled', async () => {
    const { m, supervisor } = setup('starved', { survives: true, silentEndMs: NET_SILENT_END_MS })
    const a = supervisor()
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor()
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, pid: first!.pid, adopted: true }))

    first!.answering = false
    const since = first!.hellos
    // The third unanswered hello is sent only after two were missed.
    await vi.waitFor(() => expect(first!.hellos - since).toBeGreaterThanOrEqual(3), { timeout: 20_000, interval: 50 })
    first!.answering = true
    const back = first!.hellos
    await vi.waitFor(() => expect(first!.hellos - back).toBeGreaterThanOrEqual(3), { timeout: 10_000, interval: 20 })
    expect(first!.signals).toEqual([])
    expect(await b.status()).toMatchObject({ running: true, pid: first!.pid, adopted: true })
    expect(m.runs()).toHaveLength(1)
  }, 40_000)
})

describe('a walnut-net that outlives its SIGKILL never holds up the next one', () => {
  it('one taken over that hangs (the 2026-12-17 wake): ended by the hold, the next answers on the same socket at once, its late exit changes nothing', async () => {
    const { m, supervisor, logged } = setup('adopted', { survives: true })
    const a = supervisor()
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    const b = supervisor()
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, pid: first!.pid, adopted: true }))

    first!.stuckOnKill = true
    first!.answering = false
    // Two missed hellos, a stop nobody answers, SIGTERM, SIGKILL, STUCK_AFTER_KILL_MS, the backoff.
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }), { timeout: 25_000, interval: 100 })
    const now = (await b.status()).pid as number
    expect(now).not.toBe(first!.pid)
    // The old one is still there: the next did not wait for it, and was never refused its socket.
    expect(first!.alive).toBe(true)
    expect(first!.signals).toContain('SIGKILL')
    expect(m.refused).toEqual([])
    expect(logged(BESIDE)).toHaveLength(1)
    expect(logged(BESIDE)[0]!.fields).toMatchObject({ pid: first!.pid, adopted: true, freed: true, afterKillMs: STUCK_AFTER_KILL_MS })
    // The server's calls reach the new one on the same path.
    const hello = await netHello(b.controlPath)
    expect(hello && hello !== 'old' ? hello.pid : null).toBe(now)
    expect(await b.networkChange()).toMatchObject({ sent: true })

    const restarts = (await b.status()).restarts
    first!.finish()
    await vi.waitFor(() => expect(logged(LATE_EXIT)).toHaveLength(1), { timeout: 10_000 })
    expect(logged(LATE_EXIT)[0]!.fields).toMatchObject({ pid: first!.pid })
    // lastError null: a status asked of the hung one that timed out after the next was up is not the next one's error.
    expect(await b.status()).toMatchObject({ running: true, pid: now, adopted: false, restarts, lastError: null })
    expect(m.runs()).toHaveLength(2)
  }, 40_000)

  it('a child it started that the look after a signal ends: the look says the next is up, so host links redial through it at once', async () => {
    const { m, supervisor, logged, clock } = setup('child', { survives: false })
    const s = supervisor()
    await s.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    clock.shift = HUNG_GRACE_MS + 1_000
    first!.stuckOnKill = true
    first!.answering = false
    // The cue (3 s) and the hello after it (5 s) unanswered: ended; SIGKILL 3 s on, stuck 2 s on, the backoff.
    expect(await s.networkChange()).toMatchObject({ restarted: true, ready: true })
    expect(first!.signals).toEqual(['SIGTERM', 'SIGKILL'])
    expect(first!.alive).toBe(true)
    expect(m.refused).toEqual([])
    expect(logged(BESIDE)[0]!.fields).toMatchObject({ pid: first!.pid, adopted: false, freed: true })
    const now = (await s.status()).pid as number
    expect(now).not.toBe(first!.pid)
    const hello = await netHello(s.controlPath)
    expect(hello && hello !== 'old' ? hello.pid : null).toBe(now)

    // Its exit, heard at last as its parent: logged only; the one beside it keeps running, untouched.
    const restarts = (await s.status()).restarts
    first!.finish()
    await vi.waitFor(() => expect(logged(LATE_EXIT)).toHaveLength(1))
    expect(await s.status()).toMatchObject({ running: true, pid: now, restarts })
    expect(m.runs()).toHaveLength(2)
  }, 40_000)

  it('the daemon stopping its child (a binary update) is not held by one that outlives its SIGKILL', async () => {
    const { m, supervisor, logged } = setup('stop-child', { survives: false })
    const s = supervisor()
    await s.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    first!.stuckOnKill = true
    first!.answering = false
    await s.stopChild()
    expect(first!.alive).toBe(true)
    expect(logged(BESIDE)).toHaveLength(1)
    // Its socket path is free for the next one.
    expect(fs.existsSync(s.controlPath)).toBe(false)
    expect((await s.status()).running).toBe(false)
  }, 20_000)

  it('at the start, one not taken over that ignores stop and outlives its SIGKILL: the new one starts beside it', async () => {
    const { m, supervisor, logged, binB } = setup('start', { survives: true })
    m.next.ignoreStop = true
    m.next.stuckOnKill = true
    const a = supervisor()
    await a.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    await a.shutdown()
    m.next.ignoreStop = false
    m.next.stuckOnKill = false
    // Another binary: it is asked to stop, waited for 10 s, SIGKILLed, then STUCK_AFTER_KILL_MS.
    const b = supervisor(binB)
    b.start()
    await vi.waitFor(async () => expect(await b.status()).toMatchObject({ running: true, adopted: false }), { timeout: 30_000, interval: 200 })
    expect(first!.alive).toBe(true)
    expect(first!.signals).toEqual(['SIGKILL'])
    expect(m.refused).toEqual([])
    expect(logged('walnut-net: the one running did not exit after SIGKILL; a new one starts beside it')[0]!.fields).toMatchObject({ pid: first!.pid })
    const now = (await b.status()).pid as number
    const hello = await netHello(b.controlPath)
    expect(hello && hello !== 'old' ? hello.pid : null).toBe(now)

    first!.finish()
    await vi.waitFor(() => expect(logged(LATE_EXIT)).toHaveLength(1), { timeout: 10_000 })
    expect(await b.status()).toMatchObject({ running: true, pid: now })
    expect(m.runs()).toHaveLength(2)
  }, 45_000)

  it('a child that says it restarts (a new endpoint) and keeps its pid on its way out: ended after RESTART_EXIT_MS, the next starts beside it', async () => {
    const { m, supervisor, logged } = setup('restart', { survives: false })
    const s = supervisor()
    await s.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    first!.stuckOnKill = true
    m.reloads.restart = true
    // RESTART_EXIT_MS, SIGTERM, SIGKILL 3 s on, STUCK_AFTER_KILL_MS, then at once (a restart, no backoff):
    // the configure that asked for it sees the next one up.
    expect(await s.configure({ relayMode: 'none', members: [{ id: 'f'.repeat(64), name: 'host' }] })).toMatchObject({ running: true })
    m.reloads.restart = false
    await vi.waitFor(async () => {
      const st = await s.status()
      expect(st.running).toBe(true)
      expect([null, first!.pid]).not.toContain(st.pid)
    }, { timeout: RESTART_EXIT_MS + 3_000 + STUCK_AFTER_KILL_MS + 8_000, interval: 100 })
    expect(first!.alive).toBe(true)
    expect(first!.signals).toEqual(['SIGTERM', 'SIGKILL'])
    expect(m.refused).toEqual([])
    // It had removed its socket file itself: nothing was unlinked for it.
    expect(logged(BESIDE)[0]!.fields).toMatchObject({ pid: first!.pid, freed: false })
    first!.finish()
    await vi.waitFor(() => expect(logged(LATE_EXIT)).toHaveLength(1))
    expect(m.runs()).toHaveLength(2)
  }, 40_000)

  it('one that ends within STUCK_AFTER_KILL_MS of its SIGKILL is waited for as before: nothing starts beside it', async () => {
    const { m, supervisor, logged, clock } = setup('ends', { survives: false })
    const s = supervisor()
    await s.configure({ relayMode: 'none', members: [] })
    const [first] = m.runs()
    clock.shift = HUNG_GRACE_MS + 1_000
    first!.answering = false
    expect(await s.networkChange()).toMatchObject({ restarted: true, ready: true })
    expect(first!.alive).toBe(false)
    expect(logged(BESIDE)).toEqual([])
    expect(logged('walnut-net exited')).toHaveLength(1)
    expect(m.runs()).toHaveLength(2)
  }, 40_000)

  it('the unlink removes only the socket the ended one bound: never the socket of a successor, never another file', async () => {
    const dir = fs.mkdtempSync(path.join(root, 'ino-'))
    const sock = path.join(dir, 'ctl.sock')
    const listen = async () => {
      const srv = net.createServer()
      servers.push(srv)
      await new Promise<void>((r) => srv.listen(sock, () => r()))
      return srv
    }
    await listen()
    const old = controlInode(sock)
    expect(old).not.toBeNull()
    // A successor bound the path after the old one's was removed: a new inode, left alone.
    fs.rmSync(sock)
    await listen()
    expect(controlInode(sock)).not.toBe(old)
    expect(unlinkControlSocket(sock, old)).toBe(false)
    expect(fs.existsSync(sock)).toBe(true)
    // The one it names goes; no inode, nothing goes.
    expect(unlinkControlSocket(sock, null)).toBe(false)
    expect(unlinkControlSocket(sock, controlInode(sock))).toBe(true)
    expect(fs.existsSync(sock)).toBe(false)
    // A file that is not a socket is never removed.
    fs.writeFileSync(sock, 'not a socket')
    expect(controlInode(sock)).toBeNull()
    expect(unlinkControlSocket(sock, fs.lstatSync(sock).ino)).toBe(false)
    expect(fs.existsSync(sock)).toBe(true)
  })
})
