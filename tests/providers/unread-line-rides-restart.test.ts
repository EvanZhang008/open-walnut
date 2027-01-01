/**
 * Class guard: a call whose line this host's Walnut never read is never told as a final failure.
 *
 * The CLI's call path (wn-cli.ts; the plugin job harness takes the entry client's answer the same
 * way, plugin-job-harness.ts). A session's `walnut` sends a call to the host call entry first, then to the gateway socket
 * (wn-cli.ts requestOverSocket). When the service is stopped with the line in its socket and then
 * ends (a restart by hand, an update), Linux resets the connection: nothing of the call ran, so
 * the CLI must send the same line (same call id) to the next service within its wait
 * (requestRidingRestart), never fail it as "it may have run". 2026-12-17: a board_post held across
 * a restart of the host's one service came back daemon_unreachable ("the link to this host's
 * Walnut server broke: ECONNRESET"): the entry client took the kernel's reset as a lost answer.
 *
 * Every transport of the CLI's call path is driven here over real unix sockets against a real
 * process that stops with the line partly read (SIGSTOP, then SIGKILL: its connections reset with
 * the rest unread), and the
 * ratchet below names each place that may turn a link failure into a final one, so a new one has
 * to say why a reset with the line unread does not reach it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { requestRidingRestart } from '../../src/providers/wn-cli.js'
import { toolsCallLine } from '../../src/providers/gateway-request.js'
import { HOST_CALL_ANSWER_HEADER, createHostCallClient } from '../../src/providers/host-call-client-core.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const TOKEN = 'e'.repeat(64)
const CALL_ID = 'oc-unreadline0001'
const LINE = () => toolsCallLine('sid-1', { name: 'board_post', args: { task: 't1', thread: 'away', text: 'x'.repeat(1 << 20) }, callId: CALL_ID, client: 'cli' }, 30_000)

let dir = ''
let child: ChildProcess | null = null
/** What the stopped service printed: when it listens, and which socket it took a line on. */
let serviceSaid = ''
const closers: Array<() => Promise<void>> = []
const savedEnv = { socket: process.env.WALNUT_CALL_SOCKET, token: process.env.WALNUT_CALL_TOKEN }

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'url-')) })
afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL') } catch { /* gone */ } }
  child = null
  for (const c of closers.splice(0)) await c()
  for (const [k, v] of [['WALNUT_CALL_SOCKET', savedEnv.socket], ['WALNUT_CALL_TOKEN', savedEnv.token]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

const paths = () => ({ entry: path.join(dir, 'entry.sock'), gateway: path.join(dir, 'gw.sock') })

async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

/**
 * The service as a process of its own, listening on the given sockets. It takes the first chunk of
 * a call's line and stops (SIGSTOP), the rest of the line unread in its socket: a service stopped
 * with a call in flight. The line is longer than one read, so some of it is always left.
 */
async function stoppedService(socks: string[]): Promise<ChildProcess> {
  const script = path.join(dir, 'service.cjs')
  fs.writeFileSync(script, `const net = require('node:net'); let n = 0; const socks = JSON.parse(process.argv[2])
for (const s of socks) net.createServer((c) => { c.once('data', () => { c.pause(); require('node:fs').writeSync(1, 'got ' + s + '\\n'); process.kill(process.pid, 'SIGSTOP') }) })
  .listen(s, () => { if (++n === socks.length) process.stdout.write('up\\n') })\n`)
  const p = spawn(process.execPath, [script, JSON.stringify(socks)], { stdio: ['ignore', 'pipe', 'inherit'] })
  child = p
  serviceSaid = ''
  p.stdout!.on('data', (d: Buffer) => { serviceSaid += d.toString() })
  await until('the service to listen', () => serviceSaid.includes('up\n'))
  return p
}

/** Ends the stopped service once it took the start of the call's line on `sock`: its connections reset with the rest unread. */
async function endWithLineUnread(p: ChildProcess, sock: string): Promise<void> {
  await until(`the call to reach ${sock}`, () => serviceSaid.includes(`got ${sock}\n`))
  const gone = new Promise<void>((resolve) => p.once('exit', () => resolve()))
  p.kill('SIGKILL')
  await gone
}

interface Next { entryLines: Array<Record<string, any>>; socketLines: Array<Record<string, any>> }

/** The next service on the same paths: the entry and the socket each answer, and keep the lines they were sent. */
async function nextService(o: { entry?: boolean; gateway?: boolean } = { entry: true, gateway: true }): Promise<Next> {
  const p = paths()
  const seen: Next = { entryLines: [], socketLines: [] }
  if (o.entry) {
    try { fs.unlinkSync(p.entry) } catch { /* none */ }
    const server = http.createServer((req, res) => {
      let b = ''
      req.on('data', (c) => { b += c })
      req.on('end', () => {
        seen.entryLines.push(JSON.parse(b))
        res.writeHead(200, { [HOST_CALL_ANSWER_HEADER]: '1', 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, result: { via: 'entry', queued: true } }))
      })
    })
    await new Promise<void>((resolve) => server.listen(p.entry, () => resolve()))
    closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
  }
  if (o.gateway) {
    try { fs.unlinkSync(p.gateway) } catch { /* none */ }
    const server = net.createServer((sock) => {
      let buf = ''
      sock.on('data', (d) => {
        buf += d.toString()
        const nl = buf.indexOf('\n')
        if (nl === -1) return
        seen.socketLines.push(JSON.parse(buf.slice(0, nl)))
        sock.end(JSON.stringify({ ok: true, result: { via: 'socket', queued: true } }) + '\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(p.gateway, () => resolve()))
    closers.push(() => new Promise((r) => server.close(() => r())))
  }
  return seen
}

function useEntry(): void {
  process.env.WALNUT_CALL_SOCKET = paths().entry
  process.env.WALNUT_CALL_TOKEN = TOKEN
}
function noEntry(): void {
  delete process.env.WALNUT_CALL_SOCKET
  delete process.env.WALNUT_CALL_TOKEN
}

describe.runIf(process.platform === 'linux')('a call whose line the ending service never read goes to the next one', () => {
  it('the entry and the socket of one service, stopped with the line in the entry and then ended: the next service takes it, once', async () => {
    const p = paths()
    useEntry()
    const old = await stoppedService([p.entry, p.gateway])
    let next: Next | null = null
    const call = requestRidingRestart(p.gateway, LINE(), {
      restarting: () => true,
      // The wait for the next service: it starts in it, on the same paths.
      sleep: async () => { next ??= await nextService() },
    })
    await endWithLineUnread(old, p.entry)
    await expect(call).resolves.toEqual({ ok: true, result: { via: 'entry', queued: true } })
    expect(next!.entryLines.map((l) => l.args.callId)).toEqual([CALL_ID])
    expect(next!.socketLines).toEqual([])
  })

  it('no entry given, the socket\'s service stopped with the line in it and then ended: the next service takes it, once', async () => {
    const p = paths()
    noEntry()
    const old = await stoppedService([p.gateway])
    let next: Next | null = null
    const call = requestRidingRestart(p.gateway, LINE(), {
      restarting: () => true,
      sleep: async () => { next ??= await nextService({ gateway: true }) },
    })
    await endWithLineUnread(old, p.gateway)
    await expect(call).resolves.toEqual({ ok: true, result: { via: 'socket', queued: true } })
    expect(next!.socketLines.map((l) => l.args.callId)).toEqual([CALL_ID])
  })

  it('only the entry\'s server ended with the line unread, its daemon\'s socket answering: the very same line on the socket at once', async () => {
    const p = paths()
    useEntry()
    const old = await stoppedService([p.entry])
    const daemon = await nextService({ gateway: true })
    let slept = 0
    const call = requestRidingRestart(p.gateway, LINE(), { restarting: () => true, sleep: async () => { slept++ } })
    await endWithLineUnread(old, p.entry)
    await expect(call).resolves.toEqual({ ok: true, result: { via: 'socket', queued: true } })
    expect(daemon.socketLines.map((l) => l.args.callId)).toEqual([CALL_ID])
    expect(slept).toBe(0)
  })

  it('a line the entry read and dropped without an answer (it may have run): told lost, never sent again', async () => {
    const p = paths()
    useEntry()
    let took = 0
    const server = http.createServer((req) => { req.resume(); req.on('end', () => { took++; req.socket.destroy() }) })
    await new Promise<void>((resolve) => server.listen(p.entry, () => resolve()))
    closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
    const daemon = await nextService({ gateway: true })
    let slept = 0
    const err = await requestRidingRestart(p.gateway, LINE(), { restarting: () => true, sleep: async () => { slept++ } }).catch((e: unknown) => e)
    expect(err).toMatchObject({ answerStarted: true })
    expect(took).toBe(1)
    expect(daemon.socketLines).toEqual([])
    expect(slept).toBe(0)
  })

  it('the entry client: a reset with the line unread is not taken on Linux, and lost where sockets promise nothing of it (macOS)', async () => {
    const p = paths()
    for (const platform of ['linux', 'darwin'] as const) {
      const old = await stoppedService([p.entry])
      const client = createHostCallClient({ http, env: { WALNUT_CALL_SOCKET: p.entry, WALNUT_CALL_TOKEN: TOKEN }, platform })
      const posted = client.post(LINE().req as unknown as Record<string, unknown>, 10_000)
      await endWithLineUnread(old, p.entry)
      expect((await posted).kind, platform).toBe(platform === 'linux' ? 'not_taken' : 'lost')
      fs.rmSync(p.entry, { force: true })
    }
  })

  it('the entry client: a small line sent to a service already stopped (never accepted) and then ended: not taken', async () => {
    // R4's own shape: the connection waits in the stopped listener's queue with the whole line, unread.
    const p = paths()
    const old = await stoppedService([p.entry])
    old.kill('SIGSTOP')
    const small = toolsCallLine('sid-1', { name: 'board_post', args: { task: 't1', thread: 'away', text: 'hi' }, callId: CALL_ID, client: 'cli' }, 30_000)
    // The client's own request says when it is connected and its whole line is with the kernel. The
    // queue is not read from /proc/net/unix: not every kernel lists it (gVisor shows the listener alone).
    let connected = false
    let sent = false
    const watched = { ...http, request: (o: http.RequestOptions, cb: (res: http.IncomingMessage) => void) => http.request(o, cb)
      .on('socket', (s) => s.once('connect', () => { connected = true }))
      .on('finish', () => { sent = true }) } as unknown as typeof http
    const client = createHostCallClient({ http: watched, env: { WALNUT_CALL_SOCKET: p.entry, WALNUT_CALL_TOKEN: TOKEN }, platform: 'linux' })
    const posted = client.post(small.req as unknown as Record<string, unknown>, 10_000)
    await until('the call to connect to the stopped service and leave its line there', () => connected && sent)
    const gone = new Promise<void>((resolve) => old.once('exit', () => resolve()))
    old.kill('SIGKILL')
    await gone
    // By the reset with the line unread, not because no connection was made.
    expect(await posted).toMatchObject({ kind: 'not_taken', why: expect.stringContaining('with the line unread') })
  })
})

/**
 * Each place in the CLI's call transports that makes a link failure final: a `lost` outcome of the
 * entry client, or an error marked `answerStarted` (requestRidingRestart never sends it again).
 * A reset with the line unread must not reach any of them: a new one is listed here with why.
 */
const FINAL_LINK_FAILURES: Record<string, Array<{ has: string; why: string }>> = {
  'src/providers/host-call-client-core.ts': [
    { has: "| { kind: 'lost'; timeout: boolean", why: 'the outcome type itself' },
    { has: "res.on('error', () => finish({ kind: 'lost'", why: 'the answer had begun: the entry read the line' },
    { has: "finish({ kind: 'lost', timeout: false, message: 'this host\\'s Walnut server answered HTTP '", why: 'the entry answered: it read the line' },
    { has: "finish({ kind: 'lost', timeout: false, message: 'the link to this host\\'s Walnut server broke: '", why: 'after unreadByEntry: the entry read the line (a hang up), or this is no Linux reset' },
    { has: "? { kind: 'lost', timeout: true", why: 'no answer in time: the line may be running' },
  ],
  'src/providers/wn-cli.ts': [
    { has: "throw Object.assign(new Error(o.message), { code: ENTRY_LOST, answerStarted: true })", why: "the entry client's lost outcome, above" },
    { has: "reject(buf ? Object.assign(err, { answerStarted: true }) : err)", why: 'part of the answer came: the daemon read the line' },
  ],
}

describe('the places that make a link failure final are the named ones', () => {
  for (const [file, known] of Object.entries(FINAL_LINK_FAILURES)) {
    it(file, () => {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
      const sites = src.split('\n').map((l) => l.trim()).filter((l) => !l.startsWith('//') && !l.startsWith('*') && /kind: 'lost'|answerStarted: true/.test(l))
      const unnamed = sites.filter((l) => !known.some((k) => l.includes(k.has)))
      expect(unnamed, `${file}: a new place makes a link failure final; a reset with the line unread (Linux) must not reach it (host-call-client-core.ts unreadByEntry, wn-cli.ts unreadReset), then name it here`).toEqual([])
      for (const k of known) expect(sites.some((l) => l.includes(k.has)), `${file}: ${k.why}`).toBe(true)
    })
  }
})
