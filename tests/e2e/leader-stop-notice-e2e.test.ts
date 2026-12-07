/**
 * A planned restart's notice end to end, through the stop a deploy runs: a real server, a host's
 * daemon on a real WebSocket link in the server's pool, a planned-restart marker, then stopServer as
 * the SIGTERM handler calls it. The daemon is told while its link is still up, the stop waits for its
 * answer before anything of it may close the link, and the server's log names the hosts that hold.
 *
 * 2026-12-06: the notice was sent unawaited at the stop's entry. The stop of the daemon run in the
 * server's process, started in the same tick, ended the host network program whose loopback ports
 * carry the `transport: net` host links, so every such link closed within 10 ms of the signal and
 * a host heard the notice only by luck (one host: none for 21 hours of deploys). Here the in-process
 * daemon's stop cuts the hosts' links the same way, the moment it is called, and the fake daemons
 * answer late on purpose: a stop that does not wait, or that starts that daemon's stop first, cuts
 * the link before the answer.
 *
 * MACHINE SAFETY: a loopback WebSocket server stands in for each host's daemon; no process, no SSH.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('leader-stop-notice-e2e'))

/** What happened, in order, across the hosts and the stop; `cut` ends every fake host's sockets at once. */
const rig = vi.hoisted(() => ({ timeline: [] as string[], cut: [] as Array<() => void> }))
// As on a machine whose hosts are on the host network: the in-process daemon's stop takes their links with it.
vi.mock('../../src/providers/in-process-daemon.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/providers/in-process-daemon.js')>()
  return {
    ...real,
    stopInProcessDaemon: (...args: Parameters<typeof real.stopInProcessDaemon>) => {
      rig.timeline.push('the in-process daemon stops: the links are cut')
      for (const cut of rig.cut) cut()
      return real.stopInProcessDaemon(...args)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'
import { LEADER_STOPPING_COMMAND } from '../../src/providers/leader-restart-hold.js'
import { writePlannedRestart } from '../../src/core/planned-restart.js'
import { log } from '../../src/logging/index.js'

/** How long a fake daemon sits on the notice before it answers: a stop that does not wait has cut its link by then. */
const ANSWER_AFTER_MS = 100

interface FakeHost { url: string; events: string[]; close: () => Promise<void> }

/** A host's daemon: every command answered ok, the notice answered `held` after ANSWER_AFTER_MS; `events` is what it saw, in order. */
async function fakeHost(): Promise<FakeHost> {
  const events: string[] = []
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  rig.cut.push(() => { for (const c of wss.clients) c.terminate() })
  wss.on('connection', (ws: WebSocket) => {
    // A link is more than one socket (its bulk channel dials its own): the first to close is the link going away.
    ws.on('close', () => { if (!events.includes('link closed')) events.push('link closed') })
    ws.on('message', (raw) => {
      let cmd: { id?: number; cmd?: string }
      try { cmd = JSON.parse(raw.toString()) } catch { return }
      if (typeof cmd.id !== 'number') return
      if (cmd.cmd === 'hello') { ws.send(JSON.stringify({ id: cmd.id, ok: true, capabilities: [...ADVERTISED_DAEMON_CAPABILITIES], version: 'test', instanceId: 'daemon-test', dir: '/nonexistent/daemon' })); return }
      if (cmd.cmd !== LEADER_STOPPING_COMMAND) { ws.send(JSON.stringify({ id: cmd.id, ok: true })); return }
      events.push('notice')
      setTimeout(() => {
        const open = ws.readyState === ws.OPEN
        events.push(open ? 'answered on an open link' : 'the link was gone before the answer')
        if (!open) return
        rig.timeline.push('a host answered')
        ws.send(JSON.stringify({ id: cmd.id, ok: true, held: true, windowMs: 90_000 }))
      }, ANSWER_AFTER_MS)
    })
  })
  const addr = wss.address()
  return {
    url: `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`,
    events,
    close: () => new Promise<void>((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(() => resolve()) }),
  }
}

const hosts: FakeHost[] = []
let running = false

async function boot(): Promise<void> {
  await startServer({ port: 0, dev: true })
  running = true
  rig.timeline.length = 0
}

/** Link `host` as the server's pooled connection to a remote host. */
async function link(name: string, host: FakeHost): Promise<void> {
  const conn = new DaemonConnection(name, { hostname: '127.0.0.1', user: undefined, port: undefined })
  await conn.connectDirect(host.url)
  setPooledConnectionForTest(name, conn)
}

const noticeLines = (said: { mock: { calls: unknown[][] } }) => said.mock.calls.filter((c) => c[0] === 'leader stop notice').map((c) => c[1])

beforeAll(boot, 60_000)
afterAll(async () => {
  if (running) await stopServer()
  for (const h of hosts) await h.close()
})

describe('a planned restart tells each host before its link closes, and waits for the answer', () => {
  it('a deploy\'s stop: both hosts hear it on an open link and answer, and only then are the links cut; the log names them', async () => {
    const a = await fakeHost(); const b = await fakeHost()
    hosts.push(a, b)
    await link('notice-host-a', a)
    await link('notice-host-b', b)
    const said = vi.spyOn(log.web, 'info')
    await writePlannedRestart(WALNUT_HOME, { reason: 'deploy', build: 'a1b2c3d4e' })
    running = false
    await stopServer({ reason: 'SIGTERM', bailMs: 7_000 })
    for (const h of [a, b]) {
      await vi.waitFor(() => expect(h.events).toContain('link closed'))
      expect(h.events).toEqual(['notice', 'answered on an open link', 'link closed'])
    }
    // The daemon's stop, which takes the links, began only once both had answered.
    expect(rig.timeline).toEqual(['a host answered', 'a host answered', 'the in-process daemon stops: the links are cut'])
    expect(noticeLines(said)).toEqual([{ outcome: 'sent', held: ['notice-host-a', 'notice-host-b'], unanswered: [], ms: expect.any(Number), reason: 'SIGTERM' }])
    said.mockRestore()
  }, 30_000)

  it('a stop that is no planned restart (a bare signal, no marker) tells no host, and its log line says so', async () => {
    await boot()
    const c = await fakeHost()
    hosts.push(c)
    await link('notice-host-c', c)
    const said = vi.spyOn(log.web, 'info')
    running = false
    await stopServer({ reason: 'SIGTERM', bailMs: 7_000 })
    await vi.waitFor(() => expect(c.events).toContain('link closed'))
    expect(c.events).toEqual(['link closed'])
    expect(rig.timeline).toEqual(['the in-process daemon stops: the links are cut'])
    expect(noticeLines(said)).toEqual([{ outcome: 'not_a_restart', held: [], unanswered: [], ms: expect.any(Number), reason: 'SIGTERM' }])
    said.mockRestore()
  }, 60_000)

  it('a host that never answers costs the stop the wait and no more, with or without a bail; the log names it', async () => {
    await boot()
    const d = await fakeHost()
    hosts.push(d)
    // Here the links outlive the daemon's stop (hosts reached over SSH): what is measured is the wait alone.
    rig.cut.length = 0
    await link('notice-host-d', d)
    // A second host whose link is up and whose daemon takes every command but never answers the notice.
    const silent = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => silent.once('listening', () => resolve()))
    silent.on('connection', (ws: WebSocket) => ws.on('message', (raw) => {
      const cmd = JSON.parse(raw.toString()) as { id?: number; cmd?: string }
      if (cmd.cmd === 'hello') ws.send(JSON.stringify({ id: cmd.id, ok: true, capabilities: [...ADVERTISED_DAEMON_CAPABILITIES], version: 'test', instanceId: 'daemon-silent', dir: '/nonexistent/daemon' }))
      else if (cmd.cmd !== LEADER_STOPPING_COMMAND) ws.send(JSON.stringify({ id: cmd.id, ok: true }))
    }))
    hosts.push({ url: '', events: [], close: () => new Promise<void>((resolve) => { for (const c of silent.clients) c.terminate(); silent.close(() => resolve()) }) })
    const addr = silent.address()
    const conn = new DaemonConnection('notice-host-silent', { hostname: '127.0.0.1', user: undefined, port: undefined })
    await conn.connectDirect(`ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`)
    setPooledConnectionForTest('notice-host-silent', conn)
    const said = vi.spyOn(log.web, 'info')
    await writePlannedRestart(WALNUT_HOME, { reason: 'deploy', build: 'a1b2c3d4e' })
    running = false
    // No bail: only the notice's own wait bounds it.
    await stopServer({ reason: 'SIGTERM' })
    expect(noticeLines(said)).toEqual([{ outcome: 'sent', held: ['notice-host-d'], unanswered: ['notice-host-silent'], ms: expect.any(Number), reason: 'SIGTERM' }])
    said.mockRestore()
  }, 60_000)
})
