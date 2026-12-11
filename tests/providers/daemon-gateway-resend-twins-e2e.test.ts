/**
 * A `walnut` call survives a server restart and a link that breaks, on the real
 * session daemon (daemon-standalone.ts under bun, when bun is installed).
 *
 * 2026-11-03: a deploy restarted the Mac's server, then the SSH link to clouddev
 * broke six times in eight minutes. Every call in between failed: with no server
 * at once (hub_unreachable), and on a link that broke or stalled after waiting the
 * full 20 s (hub_timeout), because a reply lost with its socket was never asked
 * for again. Now a call waits for a server within the time its CLI gives it, and a
 * relay whose socket closed (or whose answer did not come in time) goes again, but
 * only to the same server run, which answers a call it sees twice once. A read the
 * server names read-only in its hello (`readOps`) may go to the next run as well:
 * later that day a `host_list` sent 0.3 s before a deploy stopped the server was
 * never sent to the next one and ended hub_timeout after 90 s. A read its stopping
 * server answered `server_restarting` (a deploy cut it short) waits for the next run too.
 *
 * MACHINE SAFETY: HOME, the daemon dir and the streams dir are temp paths and the
 * daemon is SIGKILLed after each test.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { GATEWAY_WAIT_MAX_MS, lateRelayRefusal } from '../../src/providers/gateway-core.js'
import { testBun } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { guardedPath } from '../setup/exec-guard.js'

let root = ''
const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
let proc: ChildProcess | null = null
const sockets: WebSocket[] = []
let rpcId = 1
let daemonDir = ''
/** One attempt's wait, short so a test sees a resend in a second or two. */
const ATTEMPT_MS = 1500

async function boot(): Promise<number> {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.platform() === 'win32' ? os.tmpdir() : '/tmp', 'wrs-')))
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  daemonDir = path.join(root, 'daemon')
  const env: Record<string, string | undefined> = {
    ...process.env,
    SHELL: '/bin/sh',
    PATH: guardedPath([], '/usr/bin:/bin'),
    HOME: home,
    WALNUT_DAEMON_DIR: daemonDir,
    WALNUT_STREAMS_DIR: path.join(root, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams'),
    WALNUT_SPAWN_JOURNAL: path.join(root, 'spawn-journal.jsonl'),
    WALNUT_GATEWAY_TIMEOUT_MS: String(ATTEMPT_MS),
  }
  proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc!.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc!.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc!, { daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })
  expect(await waitFor(() => fs.existsSync(path.join(daemonDir, 'agent-gateway.sock')), 30_000)).toBe(true)
  return port
}

/** A server's socket: open it and say hello, naming the server run when there is one (an older server names none) and its read-only ops. */
async function connect(port: number, run?: string, readOps?: string[], resendIds = false): Promise<{ ws: WebSocket; requests: Array<Record<string, unknown>>; hello: Record<string, unknown> }> {
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}`)
    w.on('open', () => resolve(w))
    w.on('error', reject)
  })
  sockets.push(ws)
  const requests: Array<Record<string, unknown>> = []
  ws.on('message', (data: Buffer) => {
    try { const m = JSON.parse(data.toString()) as Record<string, unknown>; if (m.ev === 'gateway-request') requests.push(m) } catch { /* not a frame */ }
  })
  const reply = await rpc(ws, { cmd: 'hello', ...(run ? { run } : {}), ...(readOps ? { readOps } : {}), ...(resendIds ? { resendIds: true } : {}) })
  expect(reply.ok).toBe(true)
  return { ws, requests, hello: reply }
}

function rpc(ws: WebSocket, cmd: Record<string, unknown>, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const id = rpcId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout: ' + String(cmd.cmd))), timeoutMs)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === id) { clearTimeout(timer); ws.off('message', onMessage); resolve(msg) }
    }
    ws.on('message', onMessage)
    ws.send(JSON.stringify({ id, ...cmd }))
  })
}

/**
 * An env-less `walnut tools call`, one NDJSON line on the gateway socket; `waitMs` as a
 * newer CLI sends it. With `lingerMs` the socket stays open that long after the first
 * answer, and `lines` counts every answer line the daemon wrote by then.
 */
function externalCall(waitMs?: number, lingerMs = 0, op = 'task_send', callArgs: Record<string, unknown> = {}): Promise<{ resp: Record<string, unknown>; ms: number; lines: number }> {
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    const sock = net.connect(path.join(daemonDir, 'agent-gateway.sock'))
    let buf = ''
    let first: { resp: Record<string, unknown>; ms: number } | null = null
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('gateway timeout')) }, 60_000)
    const done = () => { sock.destroy(); resolve({ ...first!, lines: buf.split('\n').filter(Boolean).length }) }
    sock.on('connect', () => sock.write(JSON.stringify({
      v: 1, op: 'tools.call', sid: 'external', args: { name: op, args: callArgs }, ...(waitMs ? { waitMs } : {}),
    }) + '\n'))
    sock.on('data', (c) => {
      buf += c.toString('utf-8')
      const nl = buf.indexOf('\n')
      if (nl === -1 || first) return
      clearTimeout(timer)
      first = { resp: JSON.parse(buf.slice(0, nl)) as Record<string, unknown>, ms: Date.now() - t0 }
      if (lingerMs > 0) setTimeout(done, lingerMs)
      else done()
    })
    sock.on('close', () => { if (first) return; clearTimeout(timer); reject(new Error('gateway socket closed with no answer')) })
    sock.on('error', (e) => { clearTimeout(timer); reject(e) })
  })
}

async function answer(ws: WebSocket, relayId: unknown, result: Record<string, unknown>): Promise<Record<string, unknown>> {
  return rpc(ws, { cmd: 'gateway-result', relayId, result })
}

async function waitFor(check: () => boolean, ms = 8_000): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return check()
}

/** True once a daemon log line in daemonDir carries `text`. */
function daemonLogHas(text: string): boolean {
  if (!fs.existsSync(daemonDir)) return false
  return fs.readdirSync(daemonDir)
    .filter((f) => /^daemon-.*\.log$/.test(f) && !f.startsWith('daemon-exit-'))
    .some((f) => { try { return fs.readFileSync(path.join(daemonDir, f), 'utf8').includes(text) } catch { return false } })
}

afterEach(async () => {
  for (const s of sockets.splice(0)) { try { s.close() } catch { /* closed */ } }
  if (proc && proc.exitCode === null) {
    proc.kill('SIGKILL')
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 3000)
      proc!.once('exit', () => { clearTimeout(t); resolve() })
    })
  }
  proc = null
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

describe.skipIf(!BUN)('a walnut call across a server restart and a broken link, standalone daemon (bun)', () => {
  it('with no server, the call waits for one and goes when it says hello', async () => {
    const port = await boot()
    const call = externalCall(20_000)
    await new Promise((r) => setTimeout(r, 1_200))
    const server = await connect(port, 'run-a')
    expect(await waitFor(() => server.requests.length > 0)).toBe(true)
    // The relay names its daemon process: the server runs (instance, relayId) once.
    expect(typeof server.hello.instanceId).toBe('string')
    expect(server.requests[0].instanceId).toBe(server.hello.instanceId)
    expect((await answer(server.ws, server.requests[0].relayId, { sent: true })).ok).toBe(true)
    const { resp, ms } = await call
    expect(resp).toEqual({ ok: true, result: { sent: true } })
    expect(ms).toBeGreaterThanOrEqual(1_000)
  }, 90_000)

  it('a call waiting for a server when the daemon stops is told so, not cut off', async () => {
    await boot()
    const call = externalCall(20_000)
    // The call is waiting for a server before the daemon stops.
    expect(await waitFor(() => daemonLogHas('gateway: no server connected, waiting for one'), 15_000)).toBe(true)
    proc!.kill('SIGTERM')
    // The stop's own answer names the path: not cut off by the exit (the socket closing with no
    // answer rejects), nor the 20 s running out.
    const { resp } = await call
    expect(resp).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
    expect(String((resp.error as { message?: unknown }).message)).toMatch(/restarting; nothing was sent/)
  }, 90_000)

  it('its socket closes before the answer: it goes again to the same run, and that answer counts', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a')
    const call = externalCall(20_000)
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const relayId = first.requests[0].relayId
    // The same server dials again (its second socket, or its new link) and the old one goes.
    const second = await connect(port, 'run-a')
    first.ws.terminate()
    expect(await waitFor(() => second.requests.length === 1)).toBe(true)
    expect(second.requests[0].relayId).toBe(relayId)
    expect((await answer(second.ws, relayId, { sent: true })).ok).toBe(true)
    expect((await call).resp).toEqual({ ok: true, result: { sent: true } })
  }, 90_000)

  it('no answer in time on a live socket: sent again there, never twice to the CLI', async () => {
    const port = await boot()
    const server = await connect(port, 'run-a')
    const call = externalCall(20_000, 1_500)
    expect(await waitFor(() => server.requests.length === 2, ATTEMPT_MS * 3)).toBe(true)
    expect(server.requests[1].relayId).toBe(server.requests[0].relayId)
    expect((await answer(server.ws, server.requests[0].relayId, { sent: true })).ok).toBe(true)
    // A late answer to the same relay (the resend's) is stale, and nothing more reaches the CLI.
    const late = await answer(server.ws, server.requests[0].relayId, { sent: 'again' })
    expect(late).toMatchObject({ ok: true, stale: true })
    const { resp, lines } = await call
    expect(resp).toEqual({ ok: true, result: { sent: true } })
    expect(lines).toBe(1)
  }, 90_000)

  // 2026-12-07: a server that slept on a relay does not run it once its caller stopped waiting
  // (gateway-core.ts relayCameLateMs); it judges by the send time each attempt carries.
  it('every attempt names when it went out, by this host\'s clock', async () => {
    const port = await boot()
    const server = await connect(port, 'run-a')
    const before = Date.now()
    const call = externalCall(20_000)
    expect(await waitFor(() => server.requests.length === 2, ATTEMPT_MS * 3)).toBe(true)
    const [first, second] = server.requests.map((r) => r.sentAtMs as number)
    expect(first).toBeGreaterThanOrEqual(before)
    expect(second).toBeGreaterThan(first)
    expect(second).toBeLessThanOrEqual(Date.now())
    expect((await answer(server.ws, server.requests[0].relayId, { sent: true })).ok).toBe(true)
    await call
  }, 90_000)

  it('refused as come too late while its caller still waits: it goes once more, and that answer counts', async () => {
    const port = await boot()
    const server = await connect(port, 'run-a')
    const call = externalCall(20_000, 1_000)
    expect(await waitFor(() => server.requests.length === 1)).toBe(true)
    const relayId = server.requests[0].relayId
    expect((await rpc(server.ws, { cmd: 'gateway-result', ...lateRelayRefusal(relayId as number, server.requests[0].sentAtMs as number) })).ok).toBe(true)
    expect(await waitFor(() => server.requests.length === 2)).toBe(true)
    expect(server.requests[1].relayId).toBe(relayId)
    expect(server.requests[1].sentAtMs as number).toBeGreaterThanOrEqual(server.requests[0].sentAtMs as number)
    expect((await answer(server.ws, relayId, { sent: true })).ok).toBe(true)
    const { resp, lines } = await call
    expect(resp).toEqual({ ok: true, result: { sent: true } })
    expect(lines).toBe(1)
  }, 90_000)

  it('a late refusal of an earlier attempt, after the relay went again: dropped, and the last attempt\'s answer is the call\'s', async () => {
    const port = await boot()
    const server = await connect(port, 'run-a')
    const call = externalCall(20_000, 1_000)
    // Two attempts are out (the first had no answer in time).
    expect(await waitFor(() => server.requests.length === 2, ATTEMPT_MS * 3)).toBe(true)
    const relayId = server.requests[0].relayId as number
    // The server read both after its sleep: the first is late, the second in time and running.
    const dropped = await rpc(server.ws, { cmd: 'gateway-result', ...lateRelayRefusal(relayId, server.requests[0].sentAtMs as number) })
    expect(dropped).toMatchObject({ ok: true, stale: true })
    // The daemon writes its log a moment after the answer.
    expect(await waitFor(() => daemonLogHas('gateway: the server took an earlier attempt of the relay for late; waiting for the last one'))).toBe(true)
    expect((await answer(server.ws, relayId, { sent: true })).ok).toBe(true)
    const { resp, lines } = await call
    expect(resp).toEqual({ ok: true, result: { sent: true } })
    expect(lines).toBe(1)
  }, 90_000)

  it('refused as late a second time (two clocks far apart): the caller is told nothing ran, and it is not sent a third time', async () => {
    const port = await boot()
    const server = await connect(port, 'run-a')
    const call = externalCall(20_000, 1_000)
    expect(await waitFor(() => server.requests.length === 1)).toBe(true)
    const relayId = server.requests[0].relayId as number
    await rpc(server.ws, { cmd: 'gateway-result', ...lateRelayRefusal(relayId, server.requests[0].sentAtMs as number) })
    expect(await waitFor(() => server.requests.length === 2)).toBe(true)
    await rpc(server.ws, { cmd: 'gateway-result', ...lateRelayRefusal(relayId, server.requests[1].sentAtMs as number) })
    const { resp, lines } = await call
    expect(resp).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringMatching(/nothing ran/) } })
    expect(server.requests).toHaveLength(2)
    expect(lines).toBe(1)
  }, 90_000)

  it('a server of another run never gets a call that may change something; it ends hub_timeout', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a')
    const call = externalCall(9_000)
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    first.ws.terminate()
    const restarted = await connect(port, 'run-b')
    // Ended by its own time: the relay's timer at the call's end ("primary server timed out"); a
    // call that never ended rejects on the gateway's 60 s.
    const { resp } = await call
    expect(restarted.requests).toEqual([])
    expect(resp).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } })
  }, 90_000)

  // 2026-12-05: three host_exec calls ended hub_timeout after their server run stopped under them: a
  // run the caller named by its own job_id may go to the next run, which answers a repeated id with
  // the job it holds (or reads it from the target daemon), never starting a second one.
  it('a write its caller made idempotent by its own job_id goes to the next run under the same relay id', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', undefined, true)
    const call = externalCall(20_000, 1_500, 'host_exec', { host: 'devbox', command: 'true', job_id: 'hx-test-1' })
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const relayId = first.requests[0].relayId
    first.ws.terminate()
    const restarted = await connect(port, 'run-b', undefined, true)
    expect(await waitFor(() => restarted.requests.length === 1)).toBe(true)
    expect(restarted.requests[0].relayId).toBe(relayId)
    expect((await answer(restarted.ws, relayId, { job_id: 'hx-test-1' })).ok).toBe(true)
    const { resp, lines } = await call
    expect(resp).toEqual({ ok: true, result: { job_id: 'hx-test-1' } })
    expect(lines).toBe(1)
  }, 90_000)

  it('a server that does not say it keeps run ids (an older one) never gets such a call from another run', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', undefined, true)
    const call = externalCall(6_000, 0, 'host_exec', { host: 'devbox', command: 'true', job_id: 'hx-test-2' })
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    first.ws.terminate()
    const older = await connect(port, 'run-b')
    expect((await call).resp).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(older.requests).toEqual([])
  }, 90_000)

  it('the same host_exec without a job_id, and a host_copy, never go to the next run', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a')
    const calls = [
      externalCall(6_000, 0, 'host_exec', { host: 'devbox', command: 'true' }),
      externalCall(6_000, 0, 'host_copy', { copy_id: 'hc-test-1' }),
    ]
    expect(await waitFor(() => first.requests.length === 2)).toBe(true)
    first.ws.terminate()
    const restarted = await connect(port, 'run-b')
    for (const { resp } of await Promise.all(calls)) expect(resp).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(restarted.requests).toEqual([])
  }, 90_000)

  it('a read the next run names read-only goes to it, and that answer counts', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_list', 'task_get'])
    const call = externalCall(20_000, 1_500, 'host_list')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const relayId = first.requests[0].relayId
    // The deploy stops the server with the call in flight; the next run says hello.
    first.ws.terminate()
    await new Promise((r) => setTimeout(r, 300))
    const restarted = await connect(port, 'run-b', ['host_list', 'task_get'])
    expect(await waitFor(() => restarted.requests.length === 1)).toBe(true)
    expect(restarted.requests[0].relayId).toBe(relayId)
    expect((await answer(restarted.ws, relayId, { hosts: [] })).ok).toBe(true)
    // The old run's late answer is stale, and the CLI hears one answer.
    expect(await answer(restarted.ws, relayId, { hosts: ['late'] })).toMatchObject({ ok: true, stale: true })
    const { resp, lines } = await call
    expect(resp).toEqual({ ok: true, result: { hosts: [] } })
    expect(lines).toBe(1)
  }, 90_000)

  // 2026-11-30: at each deploy the stopping server answered the reads it held "Walnut lost
  // clouddev" (now server_restarting, hostAwayError), and the daemon passed that on.
  it('a read its stopping server answers server_restarting waits for the next run, and that answer counts', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_exec_read'])
    const call = externalCall(20_000, 1_500, 'host_exec_read')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const relayId = first.requests[0].relayId
    const ack = await rpc(first.ws, { cmd: 'gateway-result', relayId, error: 'The Walnut server is restarting (a deploy).', errorCode: 'internal', api: { status: 503, code: 'server_restarting' } })
    expect(ack.ok).toBe(true)
    first.ws.terminate()
    // No wait for the daemon to see the close: whichever it sees first, the read reaches run-b (never run-a again).
    const restarted = await connect(port, 'run-b', ['host_exec_read'])
    expect(await waitFor(() => restarted.requests.length === 1)).toBe(true)
    expect(restarted.requests[0].relayId).toBe(relayId)
    expect((await answer(restarted.ws, relayId, { output: 'done' })).ok).toBe(true)
    const { resp, lines } = await call
    expect(resp).toEqual({ ok: true, result: { output: 'done' } })
    expect(lines).toBe(1)
  }, 90_000)

  it('a held read never goes back to its stopping run, whose socket stays open while another server says hello', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_exec_read'])
    const call = externalCall(25_000, 0, 'host_exec_read')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const relayId = first.requests[0].relayId
    await rpc(first.ws, { cmd: 'gateway-result', relayId, error: 'The Walnut server is restarting (a deploy).', errorCode: 'internal', api: { status: 503, code: 'server_restarting' } })
    // A probe's hello on the stopping run's socket wakes the waiting calls: none goes back to it.
    expect((await rpc(first.ws, { cmd: 'hello', run: 'run-a', readOps: ['host_exec_read'] })).ok).toBe(true)
    // Had that hello sent it back, run-a's requests would hold it twice (checked once run-b answered).
    const restarted = await connect(port, 'run-b', ['host_exec_read'])
    first.ws.terminate()
    expect(await waitFor(() => restarted.requests.length === 1)).toBe(true)
    expect((await answer(restarted.ws, relayId, { output: 'b' })).ok).toBe(true)
    expect((await call).resp).toEqual({ ok: true, result: { output: 'b' } })
    expect(first.requests.length).toBe(1)
  }, 90_000)

  it('a held read no later server takes in time ends with its stopping server\'s answer, never hub_timeout', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_exec_read'])
    const call = externalCall(17_000, 0, 'host_exec_read')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    await rpc(first.ws, { cmd: 'gateway-result', relayId: first.requests[0].relayId, error: 'The Walnut server is restarting (a deploy).', errorCode: 'internal', api: { status: 503, code: 'server_restarting' } })
    first.ws.terminate()
    // Ended by its own time with the stopping server's answer; a call that never ended rejects on
    // the gateway's 60 s.
    const { resp } = await call
    expect(resp).toMatchObject({ ok: false, error: { message: 'The Walnut server is restarting (a deploy).', api: { status: 503, code: 'server_restarting' } } })
  }, 90_000)

  it('a call that may change something, answered server_restarting, is told so at once and never sent to the next run', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_exec_read'])
    // The longest wait a call may name, past the gateway's 60 s here: a call held for the next run
    // would reject on that, so only the at-once answer passes.
    const call = externalCall(GATEWAY_WAIT_MAX_MS, 0, 'task_send')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    await rpc(first.ws, { cmd: 'gateway-result', relayId: first.requests[0].relayId, error: 'The Walnut server is restarting (a deploy).', errorCode: 'internal', api: { status: 503, code: 'server_restarting' } })
    const { resp } = await call
    expect(resp).toMatchObject({ ok: false, error: { api: { status: 503, code: 'server_restarting' } } })
    first.ws.terminate()
    // Answered already, so nothing of it is left to send on run-b's hello.
    const restarted = await connect(port, 'run-b', ['host_exec_read'])
    expect(restarted.requests).toEqual([])
  }, 90_000)

  it('a read answered with another error is passed on at once, as before', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_exec_read'])
    // The longest wait a call may name: one held for the next run would reject on the gateway's 60 s.
    const call = externalCall(GATEWAY_WAIT_MAX_MS, 0, 'host_exec_read')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    await rpc(first.ws, { cmd: 'gateway-result', relayId: first.requests[0].relayId, error: 'Walnut lost clouddev while it answered.', errorCode: 'internal', api: { status: 503, code: 'host_offline' } })
    const { resp } = await call
    expect(resp).toMatchObject({ ok: false, error: { api: { status: 503, code: 'host_offline' } } })
  }, 90_000)

  it('a lost read the server names readOnly reaches the caller with that word; nothing else becomes it', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['task_get'])
    const read = externalCall(20_000, 0, 'task_get')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    await rpc(first.ws, { cmd: 'gateway-result', relayId: first.requests[0].relayId, error: 'the Walnut server\'s own call to its API got no answer', errorCode: 'hub_timeout', readOnly: true })
    expect((await read).resp).toMatchObject({ ok: false, error: { code: 'hub_timeout', readOnly: true } })
    const forged = externalCall(20_000, 0, 'task_get')
    expect(await waitFor(() => first.requests.length === 2)).toBe(true)
    await rpc(first.ws, { cmd: 'gateway-result', relayId: first.requests[1].relayId, error: 'lost', errorCode: 'hub_timeout', readOnly: 'yes' })
    const { resp } = await forged
    expect((resp as { error?: Record<string, unknown> }).error).not.toHaveProperty('readOnly')
  }, 90_000)

  it('a hello that names no run (a diagnostic probe) on the next run\'s socket keeps its list', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a', ['host_list'])
    const call = externalCall(20_000, 0, 'host_list')
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const restarted = await connect(port, 'run-b', ['host_list'])
    expect((await rpc(restarted.ws, { cmd: 'hello' })).ok).toBe(true)
    first.ws.terminate()
    expect(await waitFor(() => restarted.requests.length === 1)).toBe(true)
    expect((await answer(restarted.ws, restarted.requests[0].relayId, { hosts: [] })).ok).toBe(true)
    expect((await call).resp).toEqual({ ok: true, result: { hosts: [] } })
  }, 90_000)

  it('only the next run\'s own list counts: a read it does not name, or a call that may change something, never goes there', async () => {
    for (const [op, nextReads] of [['host_list', undefined], ['task_send', ['host_list', 'task_send_x']]] as const) {
      const port = await boot()
      const first = await connect(port, 'run-a', ['host_list'])
      const call = externalCall(9_000, 0, op)
      expect(await waitFor(() => first.requests.length === 1), op).toBe(true)
      first.ws.terminate()
      const restarted = await connect(port, 'run-b', nextReads ? [...nextReads] : undefined)
      const { resp } = await call
      expect(restarted.requests, op).toEqual([])
      expect(resp, op).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
      for (const s of sockets.splice(0)) { try { s.close() } catch { /* closed */ } }
      proc!.kill('SIGKILL')
      await new Promise<void>((resolve) => proc!.once('exit', () => resolve()))
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)

  it('an older server (no run in its hello) never gets a call twice', async () => {
    const port = await boot()
    const server = await connect(port)
    // The CLI names the longest wait there is, past the gateway's 60 s here: only ending when it
    // always did (the hub timeout), not at the end of the CLI's time, answers it.
    const call = externalCall(GATEWAY_WAIT_MAX_MS)
    const { resp } = await call
    expect(server.requests.length).toBe(1)
    expect(resp).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } })
  }, 90_000)

  it('a caller that names no waitMs is answered as before: one relay, the hub timeout, and no server is at once', async () => {
    const port = await boot()
    const alone = await externalCall()
    expect(alone.resp).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
    // At once: it never waited for a server (the daemon's line for a call that waits is absent).
    expect(daemonLogHas('gateway: no server connected, waiting for one')).toBe(false)
    const server = await connect(port, 'run-a')
    const { resp } = await externalCall()
    expect(resp).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } })
    // One hub timeout: a call with more time goes again on this live socket of a named run (see
    // "no answer in time on a live socket"), so one relay is the hub timeout's answer.
    expect(server.requests.length).toBe(1)
  }, 90_000)

  it('a caller that names no waitMs still goes again when its socket closes inside the hub timeout', async () => {
    const port = await boot()
    const first = await connect(port, 'run-a')
    const call = externalCall()
    expect(await waitFor(() => first.requests.length === 1)).toBe(true)
    const second = await connect(port, 'run-a')
    first.ws.terminate()
    expect(await waitFor(() => second.requests.length === 1, ATTEMPT_MS)).toBe(true)
    expect((await answer(second.ws, second.requests[0].relayId, { sent: true })).ok).toBe(true)
    expect((await call).resp).toEqual({ ok: true, result: { sent: true } })
  }, 90_000)
})

describe('every relay of a walnut call has an end (read from the source)', () => {
  // 2026-11-03 review: a plugin job's relay passed no deadline, so its attempt timer was
  // NaN, fired at once and answered hub_timeout while the server ran the op.
  it('every relayToPrimary call names its deadline', () => {
    const calls = fs.readFileSync(STANDALONE, 'utf8').split('\n').filter((l) => /\brelayToPrimary\(/.test(l) && !/function relayToPrimary\(/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(4)
    // A plugin job's relay names its job after the deadline (`caller`, follower-gateway-core.ts GatewayCaller),
    // and the daemon's own work names itself after that (`from`, daemon-relay-hold.ts goesWhilePaused).
    for (const line of calls) expect(line, line.trim()).toMatch(/, (deadline|Date\.now\(\) \+ (gatewayHubTimeoutMs\(\)|GATEWAY_HUB_TIMEOUT_MS))(, (caller|undefined))?(, (from|'own'))?\);?\s*$/)
  })

  // 2026-12-07: a server that slept on a relay ran it minutes after its caller was told "timed out".
  // It can only tell with both fields, so the one place a relay goes out to a primary names them,
  // and the server judges before the call runs.
  it('every gateway-request the daemon sends names its send time, or is listed with why it need not; the server judges before the call runs', () => {
    /** Sends that carry no send time, by the variable they send on. */
    const WITHOUT: Record<string, string> = {
      adapter: 'to the cloud bridge while the companion leads: a server that does not sleep',
    }
    const src = fs.readFileSync(STANDALONE, 'utf8')
    const sends = [...src.matchAll(/sendEvent\((\w+), 'gateway-request', \{([\s\S]*?)\n {2}\}\)/g)].map((m) => ({ on: m[1], body: m[2] }))
    expect(src.split("'gateway-request', {").length - 1).toBe(sends.length)
    expect(sends.length).toBeGreaterThanOrEqual(2)
    const timed = sends.filter((x) => /\n\s+sentAtMs: call\.sentAt,/.test(x.body))
    expect(timed.length).toBeGreaterThanOrEqual(1)
    for (const x of timed) expect(x.body).toMatch(/\n\s+callerWaitsMs: /)
    for (const x of sends.filter((y) => !timed.includes(y))) expect(WITHOUT, `a gateway-request sent on \`${x.on}\` names no sentAtMs`).toHaveProperty(x.on)
    const serve = fs.readFileSync(path.resolve(__dirname, '../../src/core/peers/gateway-answer.ts'), 'utf8')
    const onArrival = serve.slice(serve.indexOf('export async function serveRelayedCall('), serve.indexOf('export async function answerRelayedCall('))
    expect(onArrival.indexOf('relayLateAt(')).toBeGreaterThan(-1)
    expect(onArrival.indexOf('relayLateAt(')).toBeLessThan(onArrival.indexOf('answerRelayedCall(call, deps)'))
    const run = serve.slice(serve.indexOf('export async function answerRelayedCall('))
    expect(run.indexOf('relayLateAt(')).toBeGreaterThan(-1)
    expect(run.indexOf('relayLateAt(')).toBeLessThan(run.indexOf('handleGatewayCapability(\n'))
  })
})
