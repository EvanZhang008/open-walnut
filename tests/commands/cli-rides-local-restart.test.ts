/**
 * A session's `walnut tools call` on the host that runs the Walnut server waits out a restart of
 * that server instead of failing at once (tools-daemon-fallback.ts hostDaemonToAsk).
 *
 * On the Mac the session daemon runs inside the server's process: a deploy takes the HTTP port and
 * the daemon's gateway socket away together for about 6 s, while the stopping daemon leaves its
 * restart mark (daemon-restart-mark.ts). 2026-11-30: the CLI asked HTTP (refused), found no socket,
 * and failed in 90 ms with hub_unreachable, so a session's wait loop over `host_exec_read` ran 40
 * calls in 4 s, twice (81 of the day's 93 such failures). Now a fresh mark with no socket hands the
 * call to the gateway client, which waits for the next daemon; with no mark it fails as before.
 *
 * MACHINE SAFETY: the socket, the mark and the closed port are this test's own (a temp dir, port 0).
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { hostDaemonToAsk } from '../../src/commands/tools-daemon-fallback.js'
import { RESTART_MARK_FRESH_SECS, RESTART_MARK_NAME, restartMarkText } from '../../src/providers/daemon-restart-mark.js'
import { testBun } from '../helpers/bun-runtime.js'

const dirs: string[] = []
const closers: Array<() => void> = []

afterEach(() => {
  for (const c of closers.splice(0)) c()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** A short temp dir (a unix socket path is capped near 104 bytes on macOS). */
function tempDir(): string {
  const d = fs.mkdtempSync('/tmp/wrr-')
  dirs.push(d)
  return d
}

function mark(dir: string, ageSecs = 0): void {
  fs.writeFileSync(path.join(dir, RESTART_MARK_NAME), restartMarkText(Date.now() - ageSecs * 1000))
}

/** A daemon's gateway socket at `socket` that records every line and answers each with `result`. */
async function fakeDaemon(socket: string, result: unknown): Promise<Array<Record<string, any>>> {
  const lines: Array<Record<string, any>> = []
  const server = net.createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += d
      if (!buf.includes('\n')) return
      lines.push(JSON.parse(buf.split('\n')[0]!))
      c.end(JSON.stringify({ ok: true, result }) + '\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  closers.push(() => server.close())
  return lines
}

/**
 * An address whose server is going away: each connection is dropped as it comes (ECONNRESET, as a
 * stopping server's), and `first` resolves at the CLI's first try, so the next daemon is started
 * only after the CLI found no server, whatever its start-up time.
 */
async function droppingServer(): Promise<{ url: string; first: Promise<void> }> {
  let seen: () => void = () => {}
  const first = new Promise<void>((resolve) => { seen = resolve })
  const s = net.createServer((c) => { seen(); c.destroy() })
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  closers.push(() => s.close())
  return { url: `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`, first }
}

/** A port nothing listens on: taken, then let go. */
async function closedPort(): Promise<number> {
  const s = net.createServer()
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  const port = (s.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => s.close(() => resolve()))
  return port
}

const session = (socket: string): NodeJS.ProcessEnv => ({ WALNUT_SESSION_ID: 'a-session', WALNUT_AGENT_SOCKET: socket })

describe('hostDaemonToAsk: a session\'s host daemon is listening, or on its way back', () => {
  it('a listening socket, or none with a fresh restart mark beside it; never a gone daemon with no mark', async () => {
    const dir = tempDir()
    const socket = path.join(dir, 'agent-gateway.sock')
    // No socket, no mark: no daemon there.
    expect(await hostDaemonToAsk(session(socket))).toBe(false)
    // No socket, a fresh mark: the next daemon is due.
    mark(dir)
    expect(await hostDaemonToAsk(session(socket))).toBe(true)
    // A mark no successor came for says nothing.
    mark(dir, RESTART_MARK_FRESH_SECS + 5)
    expect(await hostDaemonToAsk(session(socket))).toBe(false)
    // Outside a session there is no daemon of its own to ask, mark or not.
    mark(dir)
    expect(await hostDaemonToAsk({ WALNUT_AGENT_SOCKET: socket })).toBe(false)
    expect(await hostDaemonToAsk({ WALNUT_SESSION_ID: 'a-session' })).toBe(false)
    // Listening: asked, as before.
    fs.rmSync(path.join(dir, RESTART_MARK_NAME))
    await fakeDaemon(socket, {})
    expect(await hostDaemonToAsk(session(socket))).toBe(true)
  })
})

describe('the real `walnut tools call` while its server and daemon restart together', () => {
  async function run(env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string; ms: number }> {
    const started = Date.now()
    return new Promise((resolve) => {
      const p = spawn(testBun()!, [path.resolve(__dirname, '../../src/cli.ts'), 'tools', 'call', 'task_get', '{"id":"t-1"}'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => { out += d })
      p.stderr.on('data', (d) => { err += d })
      p.on('close', (code) => resolve({ code, out, err, ms: Date.now() - started }))
    })
  }

  async function sessionEnv(dir: string, url?: string): Promise<NodeJS.ProcessEnv> {
    const home = path.join(dir, 'home')
    return {
      PATH: process.env.PATH, HOME: home, OPEN_WALNUT_HOME: path.join(home, '.open-walnut'),
      OPEN_WALNUT_API_URL: url ?? `http://127.0.0.1:${await closedPort()}`,
      ...session(path.join(dir, 'agent-gateway.sock')),
    }
  }

  it('waits for the next daemon and sends the call once, holding for the server (waitMs)', async () => {
    if (!testBun()) return
    const dir = tempDir()
    const socket = path.join(dir, 'agent-gateway.sock')
    mark(dir)
    const server = await droppingServer()
    const env = await sessionEnv(dir, server.url)
    // The next daemon listens 1.5 s after the CLI's HTTP try found no server, and takes the mark away.
    let lines: Array<Record<string, any>> = []
    let back: ReturnType<typeof setTimeout> | undefined
    void server.first.then(() => {
      back = setTimeout(() => {
        void fakeDaemon(socket, { id: 't-1', title: 'held across the restart' }).then((l) => {
          lines = l
          fs.rmSync(path.join(dir, RESTART_MARK_NAME), { force: true })
        })
      }, 1_500)
    })
    closers.push(() => clearTimeout(back))
    const r = await run(env)
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain('held across the restart')
    const calls = lines.filter((l) => l.op === 'tools.call' && l.args?.name === 'task_get')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.waitMs).toBeGreaterThan(0)
  }, 90_000)

  it('with no mark, no socket and no server, fails at once as before: nothing to wait for', async () => {
    if (!testBun()) return
    const dir = tempDir()
    const r = await run(await sessionEnv(dir))
    expect(r.code).not.toBe(0)
    expect(`${r.out}\n${r.err}`).toMatch(/not running/i)
  }, 90_000)
})

describe('every relay gate of the CLI asks hostDaemonToAsk', () => {
  it('hasHostDaemon is read only where a restarting daemon must not count', () => {
    // A new caller of the socket-only check would fail a call during a restart again: it uses
    // hostDaemonToAsk, or is named here with why the socket alone decides.
    const text = fs.readFileSync(path.resolve(__dirname, '../../src/commands/tools-daemon-fallback.ts'), 'utf-8')
    const callers = [...text.matchAll(/^(?:export )?(?:async )?function (\w+)[\s\S]*?^}/gm)]
      .filter((m) => /\bhasHostDaemon\(/.test(m[0]) && m[1] !== 'hasHostDaemon')
      .map((m) => m[1])
    expect(callers.sort()).toEqual([
      // The one that adds the restart mark.
      'hostDaemonToAsk',
      // Asked before any HTTP try, to pick the daemon over the default port: during a restart the
      // HTTP try fails and the fallback after it (callThroughHostDaemon) rides the restart.
      'sessionWithoutAddress',
    ])
    // Every use counted, arrow helpers too: the definition and the two callers above.
    expect(text.match(/\bhasHostDaemon\(/g)).toHaveLength(3)
    // Nothing else in the CLI reads the socket's existence to decide there is no daemon.
    for (const file of fs.readdirSync(path.resolve(__dirname, '../../src/commands'))) {
      if (!file.endsWith('.ts') || file === 'tools-daemon-fallback.ts') continue
      const src = fs.readFileSync(path.resolve(__dirname, '../../src/commands', file), 'utf-8')
      expect(src.includes('WALNUT_AGENT_SOCKET') && /isSocket\(\)/.test(src), file).toBe(false)
    }
  })
})
