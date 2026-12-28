/**
 * Which trusted client a daemon relay goes to (pickTrustedClient).
 *
 * The field state this pins (2026-10-01): the walnut server's SSH port forward
 * to a host died on the far side, the host's sshd kept the forwarded socket to
 * the daemon open, and nothing ever came back on it. The daemon relayed every
 * phone send to that socket (the FIRST trusted client), each relay timed out,
 * and even after the Mac reconnected its fresh socket sat behind the dead one.
 *
 * A real daemon process: daemon-standalone.ts under bun. A "dead" client is a real
 * socket whose reader is paused: it stays open and sends nothing, exactly a
 * forward with no one behind it. A fake cloud plays the bridge, which is where
 * phone sends come from. The beat is shortened to 500ms through the test-only
 * env knob, so "fresh" is 667ms and "quiet" is 1.5s.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from '#ws'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BEAT_MS = 500
const FRESH_MS = Math.round(BEAT_MS * 4 / 3)
const QUIET_MS = BEAT_MS * 3
const HOST_ALIAS = 'liveness-host'

const bunPath = (() => {
  const candidates = [process.env.WALNUT_TEST_BUN, testBun()]
  for (const p of candidates) if (p && fs.existsSync(p)) return p
  try { return execFileSync('which', ['bun'], { encoding: 'utf8' }).trim() || null } catch { return null }
})()

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(pred: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

interface Daemon { proc: ChildProcess; dir: string; port: number; pid: number }

async function spawnDaemon(extraEnv: Record<string, string> = {}): Promise<Daemon> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-liveness-'))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WALNUT_DAEMON_DIR: dir,
    WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_TRUSTED_CLIENT_BEAT_MS: String(BEAT_MS),
    ...extraEnv,
  }
  delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
  const proc = spawn(bunPath!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
  if (process.env.DEBUG_DAEMON) proc.stderr?.on('data', (b) => process.stderr.write(`[daemon] ${b.toString()}`))
  const portFile = path.join(dir, 'daemon.port')
  await waitFor(() => fs.existsSync(portFile) && fs.existsSync(path.join(dir, 'daemon.pid')), 30_000, 'daemon')
  return {
    proc, dir,
    port: parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10),
    pid: parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10),
  }
}

async function stopDaemon(d: Daemon): Promise<void> {
  const exited = new Promise((r) => d.proc.once('exit', r))
  // Only the pid the isolated daemon wrote into its own temp dir.
  if (d.pid > 1) { try { process.kill(d.pid, 'SIGTERM') } catch { /* gone */ } }
  try { d.proc.kill('SIGTERM') } catch { /* gone */ }
  await Promise.race([exited, sleep(3_000)])
  fs.rmSync(d.dir, { recursive: true, force: true })
}

function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}

let nextId = 1
function rpc(ws: WebSocket, cmd: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.off('message', on); reject(new Error(`rpc timeout: ${cmd}`)) }, 15_000)
    const on = (d: Buffer) => {
      const m = JSON.parse(d.toString()) as Record<string, unknown>
      if (m.id === id) { clearTimeout(t); ws.off('message', on); resolve(m) }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ id, cmd, ...params }))
  })
}

interface Client {
  ws: WebSocket
  /** message-requests this client was handed (it answers each one). */
  seen: () => number
  /** Stop pinging and stop reading: the forward died with the socket left open. */
  goSilent: () => void
}

describe.skipIf(!bunPath)('relay target liveness', () => {
  let daemon: Daemon
  let cloud: WebSocketServer
  let bridgeSide: WebSocket | null = null
  let clients: Client[] = []

  /** A trusted client, alive: it pings on a sub-beat cadence the way a walnut server does. */
  async function trusted(): Promise<Client> {
    const ws = await connect(daemon.port)
    let seen = 0
    ws.on('message', (d: Buffer) => {
      let m: Record<string, unknown>
      try { m = JSON.parse(d.toString()) } catch { return }
      if (m.ev !== 'message-request') return
      seen++
      ws.send(JSON.stringify({ id: 50_000 + Number(m.relayId), cmd: 'message-result', relayId: m.relayId, result: { messageId: m.messageId } }))
    })
    const pinger = setInterval(() => { try { ws.ping() } catch { /* closed */ } }, 150)
    const client: Client = {
      ws,
      seen: () => seen,
      goSilent: () => {
        clearInterval(pinger)
        ;(ws as unknown as { _socket: { pause: () => void } })._socket.pause()
      },
    }
    ws.once('close', () => clearInterval(pinger))
    clients.push(client)
    return client
  }

  const phoneSend = (messageId: string) =>
    rpc(bridgeSide!, 'session.message', { sessionId: 'sid-1', message: 'hello', messageId })

  beforeAll(async () => {
    cloud = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => cloud.on('listening', () => r()))
    cloud.on('connection', (ws) => {
      ws.on('message', (d) => {
        try { if ((JSON.parse(d.toString()) as { ev?: string }).ev === 'hello') bridgeSide = ws as unknown as WebSocket } catch { /* frame */ }
      })
    })
    daemon = await spawnDaemon()
    // The configuring socket is a trusted client too: it closes once the bridge is up.
    const setup = await connect(daemon.port)
    const port = (cloud.address() as { port: number }).port
    const conf = await rpc(setup, 'bridge.configure', { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: 't', hostAlias: HOST_ALIAS })
    expect(conf.ok).toBe(true)
    await waitFor(() => bridgeSide !== null, 15_000, 'the bridge hello')
    setup.close()
    await sleep(300)
  }, 60_000)

  afterEach(async () => {
    for (const c of clients) { c.goSilent(); try { c.ws.terminate() } catch { /* gone */ } }
    clients = []
    // Let the daemon see every close before the next case counts clients.
    await sleep(300)
  })

  afterAll(async () => {
    await stopDaemon(daemon)
    await new Promise<void>((r) => cloud.close(() => r()))
  })

  // First, while no case has connected a client yet: a client a case closed
  // leaves the list only when the daemon sees its close, which on a half-closed
  // socket is the daemon's own FIN handling, not the pick this case pins.
  it('no trusted client at all keeps the plain contract text', async () => {
    const res = await phoneSend('qm-mobile-empty-1')
    expect(res.ok).not.toBe(true)
    expect(String(res.error)).toBe('session.message: no primary server connected')
  }, 30_000)

  it('two live servers: the relay keeps going to the one that connected first', async () => {
    const first = await trusted()
    const second = await trusted()
    await sleep(FRESH_MS + 200)
    for (const id of ['qm-mobile-two-1', 'qm-mobile-two-2', 'qm-mobile-two-3']) {
      const res = await phoneSend(id)
      expect(res.ok, JSON.stringify(res)).toBe(true)
    }
    expect(first.seen()).toBe(3)
    expect(second.seen()).toBe(0)
  }, 30_000)

  it('a socket that went quiet is never a target; the live one behind it is', async () => {
    const dead = await trusted()
    dead.goSilent()
    const live = await trusted()
    await sleep(QUIET_MS + 500)
    const res = await phoneSend('qm-mobile-quiet-1')
    expect(res.ok, JSON.stringify(res)).toBe(true)
    expect(live.seen()).toBe(1)
    expect(dead.seen()).toBe(0)
  }, 30_000)

  it('a redial beats the socket it replaces as soon as that one misses a beat', async () => {
    const old = await trusted()
    await sleep(300)
    old.goSilent()
    const redial = await trusted()
    // Old: silent past one beat, not yet quiet. Redial: fresh.
    await sleep(FRESH_MS + 300)
    expect(FRESH_MS + 300 + 150).toBeLessThan(QUIET_MS)
    const res = await phoneSend('qm-mobile-redial-1')
    expect(res.ok, JSON.stringify(res)).toBe(true)
    expect(redial.seen()).toBe(1)
    expect(old.seen()).toBe(0)
  }, 30_000)

  it('with every trusted client quiet, the relay says so at once and hands nothing over', async () => {
    const only = await trusted()
    only.goSilent()
    await sleep(QUIET_MS + 500)
    // At once: the error names the refusal (no target, nothing handed over), not the relay's
    // timeout, which outlasts this rpc and the test.
    const res = await phoneSend('qm-mobile-none-1')
    expect(res.ok).not.toBe(true)
    // The prefix is the contract companions key on (provably unsent).
    expect(String(res.error)).toMatch(/^session\.message: no primary server connected \(the last one went quiet \d+s ago\)$/)
    expect(only.seen()).toBe(0)
    // Once it speaks again (here: a fresh server) relays flow again.
    const back = await trusted()
    const again = await phoneSend('qm-mobile-none-2')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect(back.seen()).toBe(1)
  }, 30_000)
})

// The companion has taken the lead of a Walnut whose Mac sleeps with its socket
// open. Its socket is past one beat but not yet quiet (three beats): before the
// fix it was still a target, so a phone send went to the sleeping Mac and waited
// there until it woke (2026-10-11: the takeover e2e on CI, whose takeover window
// is shorter than three beats). A takeover is longer than three beats by default,
// so here the beat is long and the window short: suspect from 2.7s, quiet at 6s,
// the lead claimable from 3s. The Mac holds two sockets, as a Walnut server
// does: the one its leader.configure named, and its bulk channel, which names
// no Walnut (with only the first held to it, CI still failed: cf87118c).
describe.skipIf(!bunPath)('relay target while the companion leads', () => {
  const LONG_BEAT_MS = 2_000
  const TAKEOVER_MS = 3_000
  const WALNUT_ID = 'wrelayliveness01'
  let daemon: Daemon
  let cloud: WebSocketServer
  let bridgeSide: WebSocket | null = null
  let mac: WebSocket | null = null
  let bulk: WebSocket | null = null

  beforeAll(async () => {
    cloud = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => cloud.on('listening', () => r()))
    cloud.on('connection', (ws) => {
      ws.on('message', (d) => {
        try { if ((JSON.parse(d.toString()) as { ev?: string }).ev === 'hello') bridgeSide = ws as unknown as WebSocket } catch { /* frame */ }
      })
    })
    daemon = await spawnDaemon({ WALNUT_TRUSTED_CLIENT_BEAT_MS: String(LONG_BEAT_MS), WALNUT_LEADER_TAKEOVER_MS: String(TAKEOVER_MS) })
    const setup = await connect(daemon.port)
    const port = (cloud.address() as { port: number }).port
    expect((await rpc(setup, 'bridge.configure', { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: 't', hostAlias: HOST_ALIAS })).ok).toBe(true)
    await waitFor(() => bridgeSide !== null, 15_000, 'the bridge hello')
    setup.close()
    await sleep(300)
  }, 60_000)

  afterAll(async () => {
    try { mac?.terminate() } catch { /* gone */ }
    try { bulk?.terminate() } catch { /* gone */ }
    await stopDaemon(daemon)
    await new Promise<void>((r) => cloud.close(() => r()))
  })

  it('a Mac the companion took the lead from is no target until it speaks: the relay says so at once', async () => {
    mac = await connect(daemon.port)
    let seen = 0
    mac.on('message', (d: Buffer) => { try { if ((JSON.parse(d.toString()) as { ev?: string }).ev === 'message-request') seen++ } catch { /* frame */ } })
    const conf = await rpc(mac, 'leader.configure', { home: '/fixture/relay-home', walnutId: WALNUT_ID, backup: true })
    expect(conf.ok, JSON.stringify(conf)).toBe(true)
    // The Mac's second socket, its bulk channel: it only says hello, so the
    // daemon never learns which Walnut it is (the socket the CI send went to).
    bulk = await connect(daemon.port)
    bulk.on('message', (d: Buffer) => { try { if ((JSON.parse(d.toString()) as { ev?: string }).ev === 'message-request') seen++ } catch { /* frame */ } })
    expect((await rpc(bulk, 'hello')).ok).toBe(true)
    const asleepAt = Date.now()
    ;(mac as unknown as { _socket: { pause: () => void } })._socket.pause()
    ;(bulk as unknown as { _socket: { pause: () => void } })._socket.pause()
    // The companion claims the lead once the takeover window has passed.
    let claimed: Record<string, unknown> = {}
    await waitFor(() => Date.now() - asleepAt > TAKEOVER_MS + 100, 10_000, 'the takeover window')
    claimed = await rpc(bridgeSide!, 'leader.claim', { walnutId: WALNUT_ID, epoch: 2 })
    expect(claimed, JSON.stringify(claimed)).toMatchObject({ ok: true, holder: 'backup', epoch: 2 })
    // At once: the error names the refusal, not the relay's timeout (which outlasts this rpc and
    // the test), and nothing reached the sleeping Mac.
    const res = await rpc(bridgeSide!, 'session.message', { sessionId: 'sid-1', message: 'hello', messageId: 'qm-mobile-led-1' })
    expect(res.ok).not.toBe(true)
    // Still inside the suspect band (past one beat, not yet three), as the daemon itself judged it:
    // a client skipped as quiet adds "(the last one went quiet Ns ago)", so the bare contract text
    // says both sockets were suspect and refused for the lead, not dropped for being quiet.
    expect(String(res.error), 'the daemon judged a socket quiet: the send came after three beats').toBe('session.message: no primary server connected')
    expect(seen).toBe(0)
  }, 30_000)
})

// A Mac that fell asleep seconds ago: past nothing yet (its beat is the default 15 s), so no tier says
// it is gone. Before the ping, a phone send was written to it and waited there until it woke, and
// nobody could say it had not arrived, so no other way could take it.
describe.skipIf(!bunPath)('relay to a Mac that just fell asleep', () => {
  let daemon: Daemon
  let cloud: WebSocketServer
  let bridgeSide: WebSocket | null = null

  beforeAll(async () => {
    cloud = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => cloud.on('listening', () => r()))
    cloud.on('connection', (ws) => {
      ws.on('message', (d) => {
        try { if ((JSON.parse(d.toString()) as { ev?: string }).ev === 'hello') bridgeSide = ws as unknown as WebSocket } catch { /* frame */ }
      })
    })
    daemon = await spawnDaemon({ WALNUT_TRUSTED_CLIENT_BEAT_MS: '15000' })
    const setup = await connect(daemon.port)
    const port = (cloud.address() as { port: number }).port
    expect((await rpc(setup, 'bridge.configure', { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: 't', hostAlias: HOST_ALIAS })).ok).toBe(true)
    await waitFor(() => bridgeSide !== null, 15_000, 'the bridge hello')
    setup.close()
    await sleep(300)
  }, 60_000)
  afterAll(async () => {
    await stopDaemon(daemon)
    await new Promise<void>((r) => cloud.close(() => r()))
  })

  it('is handed nothing, words or a recording: the relay says no server is connected, and it finds nothing when it wakes', async () => {
    const mac = await connect(daemon.port)
    const seen: string[] = []
    mac.on('message', (d: Buffer) => {
      const m = JSON.parse(d.toString()) as Record<string, unknown>
      if (typeof m.ev === 'string' && m.ev.endsWith('-request')) seen.push(m.ev)
      if (m.ev === 'message-request') mac.send(JSON.stringify({ id: 50_000 + Number(m.relayId), cmd: 'message-result', relayId: m.relayId, result: { messageId: m.messageId } }))
    })
    const send = (messageId: string) => rpc(bridgeSide!, 'session.message', { sessionId: 'sid-1', message: 'hello', messageId })
    // Awake and quiet for a moment: a ping's answer lets the words through.
    await sleep(600)
    expect((await send('qm-mobile-awake-1')).ok).toBe(true)
    expect(seen).toEqual(['message-request'])
    const socket = (mac as unknown as { _socket: { pause: () => void; resume: () => void } })._socket
    socket.pause()
    await sleep(600)
    const asked = Date.now()
    const [words, take] = await Promise.all([send('qm-mobile-asleep-1'), rpc(bridgeSide!, 'stt', { audio: 'aGk=', format: 'm4a' })])
    expect(words.ok).not.toBe(true)
    // The prefix is the contract companions key on (provably unsent).
    expect(String(words.error)).toBe('session.message: no primary server connected (it did not answer a ping)')
    expect(String(take.error)).toBe('stt: no transcription host connected')
    expect(Date.now() - asked, 'the companion answers its phone within 8 s').toBeLessThan(6_000)
    socket.resume()
    await sleep(500)
    expect(seen, 'nothing waited for it to wake').toEqual(['message-request'])
    // Awake again: words flow.
    expect((await send('qm-mobile-awake-2')).ok).toBe(true)
    mac.terminate()
  }, 40_000)
})
