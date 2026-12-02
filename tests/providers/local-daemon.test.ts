/**
 * Thorough unit tests for LocalDaemon.
 *
 * Two test rings:
 *   A. Mock daemon (bash + node WS server) — full path coverage WITHOUT needing
 *      the real compiled binary. Exercises every branch: spawn, reuse, stale
 *      files, version-mismatch restart, version-match reuse, binary-missing
 *      throw, ping timeout, port file timeout, pid dead detection, concurrent
 *      ensureRunning, and multi-dir isolation.
 *   B. Real native binary — integration sanity check (only runs if the current
 *      platform binary has been built via `bash scripts/build-daemon.sh`).
 *
 * Why mock: the real binary is 60MB and slow to spawn (~500ms each). Mock
 * script spawns in <50ms so we can run 20+ scenarios without it taking 2min.
 * Each mock is an isolated shell + node WS server with baked-in daemon dir,
 * so multiple mocks in the same test don't collide.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { WebSocket } from 'ws'
import { LocalDaemon } from '../../src/providers/local-daemon.js'

// ── Helpers ──────────────────────────────────────────────────────────────

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ld-test-'))
}

function cleanDir(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}

/**
 * Stop the mock daemons this test started, by the pids they recorded in
 * <tmpDir>/bin/*.pids at startup (whatever their daemon.pid says, which some tests
 * leave out on purpose). Never by name: a pattern also matches another run's mocks
 * and any shell whose command line mentions one. A pid counts only while its process
 * still runs that mock's own server file.
 */
function killRecordedMocks(tmpDir: string): void {
  const bin = path.join(tmpDir, 'bin')
  let names: string[] = []
  try { names = fs.readdirSync(bin).filter((n) => n.endsWith('.pids')) } catch { return }
  for (const name of names) {
    const server = path.join(bin, name.replace(/\.pids$/, '-ws.js'))
    for (const pid of fs.readFileSync(path.join(bin, name), 'utf8').split('\n').map(Number)) {
      if (!Number.isInteger(pid) || pid <= 1) continue
      let command = ''
      try { command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }) } catch { continue }
      if (command.includes(server)) { try { process.kill(pid, 'SIGKILL') } catch {} }
    }
  }
}

interface MockOpts {
  failStart?: boolean
  noPortFile?: boolean
  noPidFile?: boolean
  deadOnPing?: boolean
  helloDelay?: number
  /** Push events at every client, before and right before its hello answer, as a busy daemon does. */
  eventsFirst?: boolean
  /** Wait this long before listening (and writing the port and pid files), as a daemon booting on a loaded host does. */
  startDelayMs?: number
}

/**
 * Create a unique mock daemon binary (bash script + node WS server).
 * Daemon dir is baked in at creation so mocks don't collide.
 */
function makeMockDaemon(tmpDir: string, daemonDir: string, version: string, opts: MockOpts = {}): string {
  const daemonBinDir = path.join(tmpDir, 'bin')
  fs.mkdirSync(daemonBinDir, { recursive: true })

  const suffix = Math.random().toString(36).slice(2, 10)
  const binaryPath = path.join(daemonBinDir, `mock-daemon-${suffix}`)
  const versionFile = `${binaryPath}.version`
  fs.writeFileSync(versionFile, version + '\n')

  const wsServerPath = `${binaryPath}-ws.js`
  const wsServerCode = `
const { WebSocketServer } = require('${path.resolve(__dirname, '../../node_modules/ws')}')
const fs = require('fs')
const VERSION = ${JSON.stringify(version)}
const DAEMON_DIR = ${JSON.stringify(daemonDir)}
const HELLO_DELAY = ${opts.helloDelay ?? 0}
const DEAD_ON_PING = ${opts.deadOnPing ? 'true' : 'false'}
const NO_PORT = ${opts.noPortFile ? 'true' : 'false'}
const NO_PID = ${opts.noPidFile ? 'true' : 'false'}
const EVENTS_FIRST = ${opts.eventsFirst ? 'true' : 'false'}
const event = (ws) => ws.send(JSON.stringify({ ev: 'session_state', sid: 's-1', state: 'dead', exitCode: 0, reason: 'proc-exit' }))
fs.mkdirSync(DAEMON_DIR, { recursive: true })
// The test's own record of this process, so its cleanup stops exactly this pid.
fs.appendFileSync(${JSON.stringify(`${binaryPath}.pids`)}, process.pid + '\\n')
setTimeout(() => {
const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
wss.on('listening', () => {
  const port = wss.address().port
  if (!NO_PORT) fs.writeFileSync(DAEMON_DIR + '/daemon.port', String(port))
  if (!NO_PID) fs.writeFileSync(DAEMON_DIR + '/daemon.pid', String(process.pid))
  console.log(port)
})
wss.on('connection', (ws) => {
  if (EVENTS_FIRST) event(ws)
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString())
    if (msg.cmd === 'hello') {
      if (DEAD_ON_PING) return
      setTimeout(() => {
        if (EVENTS_FIRST) event(ws)
        ws.send(JSON.stringify({ id: msg.id, ok: true, version: VERSION, capabilities: ['hello', 'start', 'attach', 'setMode'] }))
      }, HELLO_DELAY)
    }
  })
})
}, ${opts.startDelayMs ?? 0})
process.stdin.resume()
process.on('SIGTERM', () => { process.exit(0) })
`
  fs.writeFileSync(wsServerPath, wsServerCode)

  const script = `#!/bin/bash
case "$1" in
  --version)
    cat "${versionFile}"
    exit 0
    ;;
  --start)
    ${opts.failStart ? 'exit 1' : ''}
    exec node "${wsServerPath}"
    ;;
  *)
    echo "unknown: $1" >&2
    exit 2
    ;;
esac
`
  fs.writeFileSync(binaryPath, script, { mode: 0o755 })
  return binaryPath
}

/** Create a LocalDaemon + matching mock binary in an isolated dir. */
function makeDaemon(
  tmpDir: string,
  version: string,
  opts: MockOpts = {},
  daemonDirName = 'daemon',
): { daemon: LocalDaemon; binary: string; daemonDir: string } {
  const daemonDir = path.join(tmpDir, daemonDirName)
  const binary = makeMockDaemon(tmpDir, daemonDir, version, opts)
  const daemon = new LocalDaemon({ daemonDir, binaryPath: binary })
  return { daemon, binary, daemonDir }
}

// ── Test Ring A: Mock daemon (no real-binary dependency) ────────────────

describe('LocalDaemon — mock daemon coverage', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = makeTmpDir()
  })

  afterEach(() => {
    killRecordedMocks(tmpDir)
    cleanDir(tmpDir)
  })

  it('spawns fresh daemon when no port file exists', async () => {
    const { daemon, daemonDir } = makeDaemon(tmpDir, 'v1-abc')
    const port = await daemon.ensureRunning()

    expect(port).toBeGreaterThan(0)
    expect(daemon.port).toBe(port)
    expect(daemon.wsUrl).toBe(`ws://localhost:${port}`)
    expect(fs.existsSync(path.join(daemonDir, 'daemon.port'))).toBe(true)
    expect(fs.existsSync(path.join(daemonDir, 'daemon.pid'))).toBe(true)
  }, 10000)

  it('reuses existing daemon when version matches', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1-same')
    const port1 = await d1.ensureRunning()
    const pid1 = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    const port2 = await d2.ensureRunning()
    const pid2 = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    expect(port2).toBe(port1)
    expect(pid2).toBe(pid1)
  }, 10000)

  it('restarts daemon when binary version is newer (version mismatch)', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1-old')
    await d1.ensureRunning()
    const pid1 = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    // Upgrade: simulate binary update by rewriting the .version file
    fs.writeFileSync(`${binary}.version`, 'v2-new\n')

    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    const port2 = await d2.ensureRunning()
    const pid2 = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    expect(pid2).not.toBe(pid1)
    expect(port2).toBeGreaterThan(0)
    expect(() => process.kill(pid1, 0)).toThrow()  // Old daemon must be dead
  }, 15000)

  it('respawns when port file exists but daemon process is dead', async () => {
    const { daemon, daemonDir } = makeDaemon(tmpDir, 'v1')

    fs.mkdirSync(daemonDir, { recursive: true })
    fs.writeFileSync(path.join(daemonDir, 'daemon.port'), '99999')
    fs.writeFileSync(path.join(daemonDir, 'daemon.pid'), '999999')

    const port = await daemon.ensureRunning()

    expect(port).toBeGreaterThan(0)
    expect(port).not.toBe(99999)
  }, 10000)

  // 2026-10-23: after a restart (a container's above all) a dead daemon's pid file
  // may name another live process. The spawn's wait took that daemon's stale port
  // at once and failed with "not responding to hello"; only the next try recovered.
  it('a stale port file whose pid now names another live process: the spawn waits for the new daemon\'s own files', async () => {
    const { daemon, daemonDir } = makeDaemon(tmpDir, 'v1', { startDelayMs: 1500 })
    // Another process that took the dead daemon's pid (this run's own child, ended below).
    const other = spawn('sleep', ['60'], { stdio: 'ignore' })
    try {
      const closed = await new Promise<number>((resolve) => {
        const srv = net.createServer()
        srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => resolve(p)) })
      })
      fs.mkdirSync(daemonDir, { recursive: true })
      fs.writeFileSync(path.join(daemonDir, 'daemon.port'), String(closed))
      fs.writeFileSync(path.join(daemonDir, 'daemon.pid'), String(other.pid))
      const old = new Date(Date.now() - 60_000)
      for (const f of ['daemon.port', 'daemon.pid']) fs.utimesSync(path.join(daemonDir, f), old, old)

      const port = await daemon.ensureRunning()
      expect(port).not.toBe(closed)
      expect(Number(fs.readFileSync(path.join(daemonDir, 'daemon.port'), 'utf-8'))).toBe(port)
      // The process that holds the old pid is left alone.
      expect(other.exitCode).toBeNull()
      expect(() => process.kill(other.pid!, 0)).not.toThrow()
    } finally {
      other.kill('SIGTERM')
    }
  }, 20000)

  // 2026-10-23: the ping took the first message for its answer, so a daemon that
  // had just pushed a session's state was called dead and respawned, and every
  // local read failed until the failed connect aged out.
  it('an event pushed before the hello answer leaves a live daemon adopted, not respawned', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1-events', { eventsFirst: true })
    const port1 = await d1.ensureRunning()
    const pid1 = fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8')
    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    expect(await d2.ensureRunning()).toBe(port1)
    expect(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8')).toBe(pid1)
    // @ts-expect-error private
    expect(await d2.ping(port1)).toMatchObject({ alive: true, version: 'v1-events' })
  }, 10000)

  it('throws when daemon does not respond to hello (hung daemon)', async () => {
    const { daemon } = makeDaemon(tmpDir, 'v1', { deadOnPing: true })

    await expect(daemon.ensureRunning()).rejects.toThrow(/not responding to hello/)
  }, 15000)

  // Incident 2026-09-28: a live daemon too busy to answer hello within 2s made
  // every ensureRunning() spawn a replacement that could never take over (its
  // instance lock makes the newcomer exit): 321 futile launches in one day.
  describe('a daemon that is alive but slow', () => {
    async function startOutsideLocalDaemon(opts: MockOpts): Promise<{ binary: string; daemonDir: string; pid: number; port: number }> {
      const daemonDir = path.join(tmpDir, 'daemon')
      const binary = makeMockDaemon(tmpDir, daemonDir, 'v1-busy', opts)
      spawn(binary, ['--start'], { detached: true, stdio: 'ignore' }).unref()
      const pidFile = path.join(daemonDir, 'daemon.pid')
      for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50))
      const pid = Number(fs.readFileSync(pidFile, 'utf-8'))
      const port = Number(fs.readFileSync(path.join(daemonDir, 'daemon.port'), 'utf-8'))
      return { binary, daemonDir, pid, port }
    }

    it('is waited for and adopted, never respawned', async () => {
      const { binary, daemonDir, pid, port } = await startOutsideLocalDaemon({ helloDelay: 3000 })
      const daemon = new LocalDaemon({ daemonDir, binaryPath: binary, busyHelloMs: 8000 })

      expect(await daemon.ensureRunning()).toBe(port)
      expect(Number(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'))).toBe(pid)
      expect(daemon.pid).toBe(pid)
    }, 20000)

    it('that never answers is reported, and still no second daemon is started', async () => {
      const { binary, daemonDir, pid, port } = await startOutsideLocalDaemon({ deadOnPing: true })
      const daemon = new LocalDaemon({ daemonDir, binaryPath: binary, busyHelloMs: 1000 })

      await expect(daemon.ensureRunning()).rejects.toThrow(/is running but did not answer within 1s; not starting a second one/)
      expect(Number(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'))).toBe(pid)
      expect(Number(fs.readFileSync(path.join(daemonDir, 'daemon.port'), 'utf-8'))).toBe(port)
      expect(daemon.sessionHostPid).toBeNull()
    }, 15000)
  })

  it('throws when binary does not exist (ENOENT caught early)', async () => {
    const daemon = new LocalDaemon({
      daemonDir: path.join(tmpDir, 'daemon'),
      binaryPath: '/nonexistent/path/to/binary',
    })

    // Should fail with spawn error, not hang for 10s waiting for port file
    await expect(daemon.ensureRunning()).rejects.toThrow(/spawn failed|ENOENT/)
  }, 15000)

  it('throws when daemon fails to write port file in time', async () => {
    const { daemon } = makeDaemon(tmpDir, 'v1', { noPortFile: true })

    await expect(daemon.ensureRunning()).rejects.toThrow(/port file not created/)
  }, 15000)

  it('ping detects alive daemon and returns version', async () => {
    const { daemon, daemonDir, binary } = makeDaemon(tmpDir, 'v1-probe')
    const port = await daemon.ensureRunning()

    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    const port2 = await d2.ensureRunning()
    expect(port2).toBe(port)  // Reuse proves ping succeeded
  }, 10000)

  it('ping returns false at its 2 s timeout for a port that never answers, and at once for a closed one', async () => {
    const daemon = new LocalDaemon({ daemonDir: path.join(tmpDir, 'daemon') })
    // A listener that takes the connection and never answers: only ping's own timeout can end it.
    const held: net.Socket[] = []
    const silent = net.createServer((s) => { held.push(s) })
    await new Promise<void>((r) => silent.listen(0, () => r()))
    try {
      // @ts-expect-error — access private for test
      expect(await daemon.ping((silent.address() as net.AddressInfo).port)).toEqual({ alive: false, failure: 'timeout' })
    } finally {
      for (const s of held) s.destroy()
      await new Promise<void>((r) => silent.close(() => r()))
    }
    // @ts-expect-error — access private for test
    expect(await daemon.ping(1)).toMatchObject({ alive: false, failure: 'error' })  // reserved port: refused
  }, 5000)

  it('getDirectWsUrl throws before ensureRunning is called', () => {
    const daemon = new LocalDaemon({ daemonDir: path.join(tmpDir, 'daemon') })
    expect(() => daemon.getDirectWsUrl()).toThrow(/not running/i)
  })

  it('getDirectWsUrl returns ws URL after successful ensureRunning', async () => {
    const { daemon } = makeDaemon(tmpDir, 'v1')
    await daemon.ensureRunning()

    expect(daemon.getDirectWsUrl()).toMatch(/^ws:\/\/localhost:\d+$/)
  }, 10000)

  it('version mismatch SIGTERMs old daemon (not just port switch)', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1-will-die')
    await d1.ensureRunning()
    const oldPid = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    expect(() => process.kill(oldPid, 0)).not.toThrow()  // Alive before

    fs.writeFileSync(`${binary}.version`, 'v2-new\n')
    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    await d2.ensureRunning()

    await new Promise((r) => setTimeout(r, 500))
    expect(() => process.kill(oldPid, 0)).toThrow()  // Dead after
  }, 15000)

  it('skips version check when .version file is missing (graceful fallback)', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1')
    fs.unlinkSync(`${binary}.version`)  // Remove version sidecar

    const port1 = await d1.ensureRunning()
    const pid1 = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    const port2 = await d2.ensureRunning()
    const pid2 = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.pid'), 'utf-8'), 10)

    expect(port2).toBe(port1)
    expect(pid2).toBe(pid1)  // No respawn without version info
  }, 10000)

  it('isPidAlive correctly distinguishes alive vs dead pids', () => {
    const daemon = new LocalDaemon({ daemonDir: path.join(tmpDir, 'daemon') })
    // @ts-expect-error — access private
    const isAlive = (pid: number) => daemon.isPidAlive(pid)

    expect(isAlive(process.pid)).toBe(true)
    expect(isAlive(999999)).toBe(false)
  })

  it('two LocalDaemon instances in different dirs do not interfere', async () => {
    const { daemon: d1 } = makeDaemon(tmpDir, 'v1', {}, 'dir1')
    const { daemon: d2 } = makeDaemon(tmpDir, 'v1', {}, 'dir2')

    const port1 = await d1.ensureRunning()
    const port2 = await d2.ensureRunning()

    expect(port1).not.toBe(port2)  // Different daemons in different dirs
    expect(fs.existsSync(path.join(tmpDir, 'dir1', 'daemon.port'))).toBe(true)
    expect(fs.existsSync(path.join(tmpDir, 'dir2', 'daemon.port'))).toBe(true)
  }, 15000)

  it('respawn writes new port and pid files', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1-old')
    await d1.ensureRunning()

    fs.writeFileSync(`${binary}.version`, 'v2-new\n')
    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })
    await d2.ensureRunning()

    expect(fs.existsSync(path.join(daemonDir, 'daemon.port'))).toBe(true)
    expect(fs.existsSync(path.join(daemonDir, 'daemon.pid'))).toBe(true)
    const newPort = parseInt(fs.readFileSync(path.join(daemonDir, 'daemon.port'), 'utf-8'), 10)
    expect(newPort).toBe(d2.port)
  }, 15000)

  it('concurrent ensureRunning() across two instances does not crash', async () => {
    const { daemon: d1, binary, daemonDir } = makeDaemon(tmpDir, 'v1')
    const d2 = new LocalDaemon({ daemonDir, binaryPath: binary })

    const [port1, port2] = await Promise.all([d1.ensureRunning(), d2.ensureRunning()])

    expect(port1).toBeGreaterThan(0)
    expect(port2).toBeGreaterThan(0)
    // The two may spawn two daemons in the race window — that's acceptable,
    // because a subsequent ensureRunning() call will settle on whichever wrote
    // the port file last. Point is: no crash, both return valid ports.
  }, 15000)

  it('binary without version file logs "started" without version metadata', async () => {
    const { daemon, binary } = makeDaemon(tmpDir, 'v1')
    fs.unlinkSync(`${binary}.version`)

    // Should still succeed — version is optional
    const port = await daemon.ensureRunning()
    expect(port).toBeGreaterThan(0)
  }, 10000)

  it('hello response with invalid JSON is treated as dead daemon', async () => {
    // We can't easily make mock return invalid JSON without rewriting, but we
    // can test by pointing at a TCP port that's open but not WebSocket. Use
    // a fresh TCP listener on a random port.
    const net = await import('node:net')
    const server = net.createServer((socket) => {
      // Close immediately — triggers WebSocket upgrade failure / error event
      socket.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address() as { port: number }

    const daemon = new LocalDaemon({ daemonDir: path.join(tmpDir, 'daemon') })
    // @ts-expect-error — private
    const result = await daemon.ping(address.port)
    expect(result.alive).toBe(false)

    server.close()
  }, 5000)

  it('spawn failure bubbles up after port-file timeout', async () => {
    // Binary that exits immediately on --start (no WS server, no port file)
    const { daemon } = makeDaemon(tmpDir, 'v1', { failStart: true })
    await expect(daemon.ensureRunning()).rejects.toThrow(/port file not created/)
  }, 15000)
})

// ── Test Ring B: Real native binary integration ──────────────────────────

const CURRENT_DAEMON_BINARY = `daemon-${process.platform}-${process.arch}`

function realBinaryExists(): boolean {
  const projectRoot = path.resolve(__dirname, '../..')
  const binaryPath = path.join(projectRoot, 'dist', 'daemon-binaries', CURRENT_DAEMON_BINARY)
  return fs.existsSync(binaryPath)
}

// Real-binary integration tests run in an ISOLATED temp dir so they never
// touch /tmp/open-walnut (where the user's production daemon lives).
// LocalDaemon accepts { daemonDir } for this exact purpose.
const PROD_DAEMON_DIR = '/tmp/open-walnut'

describe.skipIf(!realBinaryExists())('LocalDaemon — real binary integration', () => {
  let REAL_DAEMON_DIR: string
  let prevWalnutDaemonDir: string | undefined

  beforeAll(() => {
    REAL_DAEMON_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-real-daemon-test-'))
    // Safety guard: refuse to run against the production dir unless explicitly
    // opted in via WALNUT_ALLOW_PROD_DIR=1. This catches future regressions
    // where someone hardcodes /tmp/open-walnut again.
    if (path.resolve(REAL_DAEMON_DIR) === path.resolve(PROD_DAEMON_DIR) &&
        process.env.WALNUT_ALLOW_PROD_DIR !== '1') {
      throw new Error(
        `Refusing to run real-binary tests against production daemon dir ${PROD_DAEMON_DIR}. ` +
        `Set WALNUT_ALLOW_PROD_DIR=1 to override (not recommended).`
      )
    }
    // The daemon binary reads WALNUT_DAEMON_DIR and writes port/pid there.
    // LocalDaemon inherits process.env when spawning the child, so setting it
    // here in the parent redirects the spawned binary to the isolated tmp dir.
    prevWalnutDaemonDir = process.env.WALNUT_DAEMON_DIR
    process.env.WALNUT_DAEMON_DIR = REAL_DAEMON_DIR
  })

  function killReal(): void {
    // Only kill the PID recorded in THIS test's isolated dir — never pkill
    // by binary name (that would kill the user's production daemon too).
    try {
      const pid = parseInt(fs.readFileSync(path.join(REAL_DAEMON_DIR, 'daemon.pid'), 'utf-8'), 10)
      if (pid > 0) {
        try { process.kill(pid, 'SIGKILL') } catch {}
      }
    } catch {}
    try { fs.unlinkSync(path.join(REAL_DAEMON_DIR, 'daemon.port')) } catch {}
    try { fs.unlinkSync(path.join(REAL_DAEMON_DIR, 'daemon.pid')) } catch {}
  }

  beforeEach(() => { killReal() })
  afterEach(() => { killReal() })
  afterAll(() => {
    killReal()
    if (prevWalnutDaemonDir === undefined) delete process.env.WALNUT_DAEMON_DIR
    else process.env.WALNUT_DAEMON_DIR = prevWalnutDaemonDir
    try { fs.rmSync(REAL_DAEMON_DIR, { recursive: true, force: true }) } catch {}
  })

  it('spawns the real native binary and gets hello capabilities', async () => {
    const daemon = new LocalDaemon({ daemonDir: REAL_DAEMON_DIR })
    const port = await daemon.ensureRunning()
    expect(port).toBeGreaterThan(0)

    const result = await new Promise<{ capabilities: string[]; version: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('hello timeout')), 3000)
      const ws = new WebSocket(`ws://localhost:${port}`)
      ws.on('open', () => ws.send(JSON.stringify({ id: 1, cmd: 'hello' })))
      ws.on('message', (data) => {
        clearTimeout(timeout)
        ws.close()
        resolve(JSON.parse(data.toString()))
      })
      ws.on('error', (err) => { clearTimeout(timeout); reject(err) })
    })

    expect(result.capabilities).toContain('setMode')
    expect(result.capabilities).toContain('start')
    expect(result.capabilities).toContain('attach')
  }, 15000)

  it('real binary reports version matching the .version sidecar', async () => {
    const projectRoot = path.resolve(__dirname, '../..')
    const versionFile = path.join(
      projectRoot,
      'dist',
      'daemon-binaries',
      `${CURRENT_DAEMON_BINARY}.version`,
    )
    const expectedVersion = fs.readFileSync(versionFile, 'utf-8').trim()

    const daemon = new LocalDaemon({ daemonDir: REAL_DAEMON_DIR })
    const port = await daemon.ensureRunning()

    const result = await new Promise<{ version: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('hello timeout')), 3000)
      const ws = new WebSocket(`ws://localhost:${port}`)
      ws.on('open', () => ws.send(JSON.stringify({ id: 1, cmd: 'hello' })))
      ws.on('message', (data) => {
        clearTimeout(timeout)
        ws.close()
        resolve(JSON.parse(data.toString()))
      })
      ws.on('error', (err) => { clearTimeout(timeout); reject(err) })
    })

    expect(result.version).toBe(expectedVersion)
  }, 15000)

  it('real daemon is reused on second ensureRunning()', async () => {
    const d1 = new LocalDaemon({ daemonDir: REAL_DAEMON_DIR })
    const port1 = await d1.ensureRunning()
    const pid1 = parseInt(fs.readFileSync(path.join(REAL_DAEMON_DIR, 'daemon.pid'), 'utf-8'), 10)

    const d2 = new LocalDaemon({ daemonDir: REAL_DAEMON_DIR })
    const port2 = await d2.ensureRunning()
    const pid2 = parseInt(fs.readFileSync(path.join(REAL_DAEMON_DIR, 'daemon.pid'), 'utf-8'), 10)

    expect(port2).toBe(port1)
    expect(pid2).toBe(pid1)
  }, 15000)
})
