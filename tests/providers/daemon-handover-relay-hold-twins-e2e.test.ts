/**
 * Which gateway relays hold a plain handover, against the real session daemon (daemon-standalone.ts
 * under bun), its own CLI and a socket that plays the server and never answers.
 *
 * 2026-12-11: a session on a dev box polled a read (host_exec_read) back to back through the
 * daemon, about 10 s each at the server, so one read was open at nearly every handover ask. The
 * daemon refused every plain handover for over half an hour ("open: 1 relay request"), and its
 * update stayed hours behind. A read still at the server is answered `stopping` when the daemon
 * stops and its CLI sends it again to the next daemon, so it no longer holds a handover; a call
 * that may change something still does, and the refusal names it (daemon-relay-hold.ts).
 * A call waiting for a server holds none either, because nothing of it goes once the daemon pauses:
 * one woken in the pause (a silent server heard again) or a busy host_exec asked again then is
 * answered `stopping` and never reaches the server, where the stop could only call it "may have run".
 * The daemon's own work still relays in the pause: a session start's history fetch goes, and the
 * pause's drain waits for that start.
 *
 * MACHINE SAFETY: HOME, the daemon dir and the streams dir are temp paths; the daemon and the CLI
 * this file started are SIGKILLed after each test, and nothing else is signalled.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { daemonInstallRoot } from '../../src/providers/daemon-service-config.js'
import { requestDaemonServiceHandover } from '../../src/providers/daemon-service-cli.js'
import { ADOPTED_WORK_CAPABILITIES } from '../../src/providers/detached-registry.js'
import { guardedPath } from '../setup/exec-guard.js'
import { testBun } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3.js'

const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.platform() === 'win32' ? os.tmpdir() : '/tmp', 'whrh-')))
afterAll(() => { if (root.includes('whrh-')) fs.rmSync(root, { recursive: true, force: true }) })

const procs: ChildProcess[] = []
const sockets: WebSocket[] = []
let rpcId = 1

afterEach(async () => {
  for (const s of sockets.splice(0)) { try { s.close() } catch { /* closed */ } }
  for (const p of procs.splice(0)) {
    if (p.exitCode !== null || p.signalCode !== null) continue
    const exited = new Promise<void>((resolve) => { const t = setTimeout(resolve, 5_000); p.once('exit', () => { clearTimeout(t); resolve() }) })
    p.kill('SIGKILL')
    await exited
  }
})

interface Dirs { home: string; daemon: string; sock: string; stateDir: string; dir: string; instance?: string }

function env(d: Dirs, extra: Record<string, string> = {}): Record<string, string | undefined> {
  const e: Record<string, string | undefined> = {
    ...process.env, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), HOME: d.home, WALNUT_HOME_OVERRIDE: d.home,
    WALNUT_DAEMON_DIR: d.daemon, WALNUT_STREAMS_DIR: path.join(d.dir, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(d.dir, 'no-legacy'), WALNUT_SPAWN_JOURNAL: path.join(d.dir, 'spawn-journal.jsonl'),
    WALNUT_TASK_DIR_ROOT: path.join(d.dir, 'state', 'tasks'), CLAUDE_CONFIG_DIR: path.join(d.home, '.claude'),
    // A successor adopts its sessions (the restart mark is left), and the pause after a handover's ok
    // lasts until this test closes the socket that asked for it (waitForHandoverReceipt).
    WALNUT_DAEMON_KEEP_SESSIONS: '1', WALNUT_HANDOVER_RECEIPT_MS: '30000',
    ...extra,
  }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete e[k]
  return e
}

async function waitFor(check: () => boolean, ms = 20_000): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return check()
}

async function boot(name: string, extra: Record<string, string> = {}): Promise<{ d: Dirs; proc: ChildProcess; port: number }> {
  const dir = path.join(root, name)
  const d: Dirs = { dir, home: path.join(dir, 'home'), daemon: path.join(dir, 'daemon'), sock: path.join(dir, 'daemon', 'agent-gateway.sock'), stateDir: '' }
  fs.mkdirSync(d.home, { recursive: true })
  d.stateDir = daemonInstallRoot(process.platform === 'darwin' ? 'darwin' : 'linux', d.home)
  fs.mkdirSync(d.stateDir, { recursive: true, mode: 0o700 })
  fs.chmodSync(d.stateDir, 0o700)
  const proc = spawn(BUN!, [STANDALONE, '--start'], { env: env(d, extra), stdio: ['ignore', 'pipe', 'pipe'] })
  procs.push(proc)
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    onDaemonEarlyExit(proc, { daemonDir: d.daemon }, (err) => { clearTimeout(timer); reject(err) })
  })
  // The handover request reads the instance file, written last at startup; calls need the gateway socket.
  expect(await waitFor(() => fs.existsSync(path.join(d.daemon, 'daemon.instance')) && fs.existsSync(d.sock), 30_000)).toBe(true)
  // Read now: the daemon removes the file when it exits, and its log keeps the name.
  d.instance = fs.readFileSync(path.join(d.daemon, 'daemon.instance'), 'utf8').trim()
  return { d, proc, port }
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

/** A socket that says hello as a server (its read-only ops named) and keeps every relay it gets unanswered. */
async function server(port: number, readOps: string[], o: { autoPong?: boolean } = {}): Promise<{ ws: WebSocket; requests: Array<Record<string, unknown>> }> {
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: o.autoPong ?? true })
    w.on('open', () => resolve(w))
    w.on('error', reject)
  })
  sockets.push(ws)
  const requests: Array<Record<string, unknown>> = []
  ws.on('message', (data: Buffer) => {
    try { const m = JSON.parse(data.toString()) as Record<string, unknown>; if (m.ev === 'gateway-request') requests.push(m) } catch { /* not a frame */ }
  })
  expect((await rpc(ws, { cmd: 'hello', run: 'run-a', readOps })).ok).toBe(true)
  return { ws, requests }
}

/** The daemon's own CLI, as a session on this host runs it. */
function cli(d: Dirs, op: string, json = '{}', waitMs = 60_000): { done: Promise<{ out: string; err: string; code: number | null }>; err: () => string } {
  const child = spawn(BUN!, [STANDALONE, 'walnut', 'tools', 'call', op, json], {
    env: env(d, { WALNUT_AGENT_SOCKET: d.sock, WALNUT_SESSION_ID: 'external', WALNUT_CLI_WAIT_MS: String(waitMs) }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  procs.push(child)
  let out = ''
  let err = ''
  child.stdout?.on('data', (c) => { out += c })
  child.stderr?.on('data', (c) => { err += c })
  return { done: new Promise((resolve) => child.on('close', (code) => resolve({ out, err, code }))), err: () => err }
}

const RELAY_REFUSAL = 'relay requests must finish first'

/** The daemon's own log (its instance's file in its dir). */
function daemonLog(d: Dirs): string {
  try { return fs.readFileSync(path.join(d.daemon, `daemon-${d.instance}.log`), 'utf8') } catch { return '' }
}

/**
 * The handover asked on `ws` (a new socket when none), which this test keeps open: the daemon stays
 * paused after its ok until the socket closes (waitForHandoverReceipt, WALNUT_HANDOVER_RECEIPT_MS).
 */
async function handoverHeld(d: Dirs, port: number, on?: WebSocket): Promise<{ ws: WebSocket; answer: Promise<Record<string, unknown>> }> {
  const ws = on ?? await new Promise<WebSocket>((resolve, reject) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}`)
    w.on('open', () => resolve(w))
    w.on('error', reject)
  })
  if (!on) sockets.push(ws)
  const answer = rpc(ws, { cmd: 'service.handover', instanceId: d.instance, stateDir: d.stateDir, adopts: [...ADOPTED_WORK_CAPABILITIES] }, 60_000)
  return { ws, answer }
}

/** The line a waiting call's go() writes when the daemon's handover pause answers it (not the stop's). */
const PAUSE_ANSWER = /"msg":"gateway: a waiting call is answered stopping; nothing of it was sent"[^\n]*"pausedForHandover":true/

/**
 * The CLI's own answer, once the daemon is gone: its restart mark is taken away (no successor
 * comes here), so a CLI that rides it stops waiting at its next look.
 */
async function cliAnswer(d: Dirs, call: ReturnType<typeof cli>): Promise<{ out: string; err: string; code: number | null }> {
  fs.rmSync(path.join(d.daemon, 'restarting'), { force: true })
  return call.done
}

async function exits(proc: ChildProcess, ms = 15_000): Promise<boolean> {
  return proc.exitCode !== null || proc.signalCode !== null
    || await new Promise<boolean>((r) => { const t = setTimeout(() => r(false), ms); proc.once('exit', () => { clearTimeout(t); r(true) }) })
}

describe.skipIf(!BUN)('a plain handover and the relays open at the server (bun)', () => {
  it('a read still at the server does not hold it: the handover goes, and the read is not told it may have run', async () => {
    const { d, proc, port } = await boot('read')
    const srv = await server(port, ['host_list'])
    const call = cli(d, 'host_list', '{}', 12_000)
    expect(await waitFor(() => srv.requests.length === 1)).toBe(true)
    // The server holds the read and never answers it, as a long poll does at every ask.
    const notes: string[] = []
    expect(await requestDaemonServiceHandover(d.daemon, d.stateDir, { busyMs: 20_000, pauseMs: 200, note: (t) => notes.push(t) })).toBe(true)
    expect(notes.filter((n) => n.includes(RELAY_REFUSAL))).toEqual([])
    expect(fs.existsSync(path.join(d.stateDir, 'handover.json'))).toBe(true)
    expect(await exits(proc)).toBe(true)
    // The stop answered the read `stopping` (sent again to the next daemon), never "it may have run" (hub_timeout, exit 5).
    const r = await cliAnswer(d, call)
    expect(r.code).not.toBe(5)
    expect(r.err).not.toContain('may have run')
  }, 120_000)

  it('a call that may change something still holds it, the refusal names it, and the handover goes once it is answered', async () => {
    const { d, port } = await boot('write')
    const srv = await server(port, ['host_list'])
    const call = cli(d, 'task_send')
    expect(await waitFor(() => srv.requests.length === 1)).toBe(true)
    const notes: string[] = []
    const handover = requestDaemonServiceHandover(d.daemon, d.stateDir, { busyMs: 60_000, pauseMs: 200, note: (t) => notes.push(t) })
    expect(await waitFor(() => notes.length === 1)).toBe(true)
    expect(notes[0]).toContain(RELAY_REFUSAL)
    // The refusal names the relay that holds it, its op and its age.
    expect(notes[0]).toMatch(/open: 1 relay request \[task_send \d+ s\]/)
    expect((await rpc(srv.ws, { cmd: 'gateway-result', relayId: srv.requests[0].relayId, result: { sent: true } })).ok).toBe(true)
    expect(await call.done).toMatchObject({ code: 0 })
    expect(await handover).toBe(true)
  }, 120_000)

  it('a write waiting for a server, woken in the pause by a silent server heard again, is answered `stopping` and never sent', async () => {
    // A 1.5 s beat: the server is passed over after 3 silent beats and closed after 8.
    const { d, proc, port } = await boot('woken', { WALNUT_TRUSTED_CLIENT_BEAT_MS: '1500' })
    // It answers no ping: the daemon says when it takes it for silent, and then a call waits for a server.
    const srv = await server(port, ['host_list'], { autoPong: false })
    expect(await waitFor(() => daemonLog(d).includes('client silent: no call goes to it until it is heard again'), 30_000)).toBe(true)
    const call = cli(d, 'task_send', '{}', 20_000)
    expect(await waitFor(() => daemonLog(d).includes('gateway: no server connected, waiting for one'))).toBe(true)
    expect(srv.requests).toEqual([])
    // The handover goes over the waiting call (it holds none) and pauses the daemon until its socket closes.
    const held = await handoverHeld(d, port)
    expect(await held.answer).toMatchObject({ ok: true, prepared: true })
    // In the pause the silent server speaks: every call waiting for a server wakes (heardFrom).
    srv.ws.send(JSON.stringify({ id: rpcId++, cmd: 'hello', run: 'run-a', readOps: ['host_list'] }))
    // Answered by the pause itself (its go()), not by the stop's release later.
    expect(await waitFor(() => PAUSE_ANSWER.test(daemonLog(d)))).toBe(true)
    held.ws.close()
    expect(await exits(proc)).toBe(true)
    // Nothing of the write reached the server, and its caller was never told it may have run.
    expect(srv.requests).toEqual([])
    const r = await cliAnswer(d, call)
    expect(r.code).not.toBe(5)
    expect(r.err).not.toContain('may have run')
  }, 120_000)

  it('a host_exec refused as busy and asked again in the pause is answered `stopping`, never asked again at the server', async () => {
    const { d, proc, port } = await boot('busy')
    const srv = await server(port, ['host_list'])
    // Its call has the time a busy ask again needs (a whole hub timeout left after the second).
    const call = cli(d, 'host_exec', JSON.stringify({ host: 'gpu-box', command: 'make' }), 30_000)
    expect(await waitFor(() => srv.requests.length === 1)).toBe(true)
    // No slot free, nothing ran: the daemon parks the call and asks again a second later (busyAskAgain).
    expect((await rpc(srv.ws, { cmd: 'gateway-result', relayId: srv.requests[0].relayId, error: 'Walnut API error (busy): every host_exec slot is taken', errorCode: 'internal' })).ok).toBe(true)
    // The handover goes over the parked call; the daemon stays paused until that second has passed.
    const held = await handoverHeld(d, port)
    expect(await held.answer).toMatchObject({ ok: true, prepared: true })
    expect(await waitFor(() => PAUSE_ANSWER.test(daemonLog(d)))).toBe(true)
    held.ws.close()
    expect(await exits(proc)).toBe(true)
    // Asked again in the pause it would have started the run at the server: it never went.
    expect(srv.requests).toHaveLength(1)
    expect(daemonLog(d)).not.toContain('host_exec waits for a slot; asking again')
    const r = await cliAnswer(d, call)
    expect(r.code).not.toBe(5)
    expect(r.err).not.toMatch(/may have (run|started)/)
  }, 120_000)

  it('a call whose host is away for its own update is asked again while its caller waits; one with no time left gets the answer', async () => {
    const { d, proc, port } = await boot('updating')
    const srv = await server(port, ['host_list'])
    const away = (i: number) => rpc(srv.ws, {
      cmd: 'gateway-result', relayId: srv.requests[i].relayId, error: 'Walnut API error (host_offline): Walnut cannot reach gpu-box right now', errorCode: 'internal',
      api: { status: 503, code: 'host_offline', hostUpdating: true },
    })
    const call = cli(d, 'host_exec', JSON.stringify({ host: 'gpu-box', command: 'make' }), 30_000)
    expect(await waitFor(() => srv.requests.length === 1)).toBe(true)
    expect((await away(0)).ok).toBe(true)
    // The same call, once more, as a new relay: its host is back and it runs there.
    expect(await waitFor(() => srv.requests.length === 2)).toBe(true)
    expect(srv.requests[1].relayId).not.toBe(srv.requests[0].relayId)
    expect(srv.requests[1].payload).toEqual(srv.requests[0].payload)
    expect((await rpc(srv.ws, { cmd: 'gateway-result', relayId: srv.requests[1].relayId, result: { exitCode: 0, stdout: 'made' } })).ok).toBe(true)
    expect(await call.done).toMatchObject({ code: 0 })
    // A caller about to give up hears it now: a second ask would answer nobody.
    const short = cli(d, 'host_exec', JSON.stringify({ host: 'gpu-box', command: 'make' }), 15_000)
    expect(await waitFor(() => srv.requests.length === 3)).toBe(true)
    expect((await away(2)).ok).toBe(true)
    expect((await short.done).code).not.toBe(0)
    expect(srv.requests).toHaveLength(3)
    srv.ws.close()
    proc.kill('SIGTERM')
    expect(await exits(proc)).toBe(true)
  }, 120_000)

  it('a session start whose history is in remote storage fetches it inside the pause, and its start and the handover both go', async () => {
    const { d, proc, port } = await boot('history')
    const proj = path.join(d.home, '.claude', 'projects', '-work-marina')
    const sid = 's-paused'
    fs.mkdirSync(proj, { recursive: true })
    const mainBody = Array.from({ length: 200 }, (_, i) => JSON.stringify({ type: 'assistant', uuid: `u${i}`, message: { content: `line ${i} ${'x'.repeat(80)}` } }) + '\n').join('')
    fs.writeFileSync(path.join(proj, `${sid}.jsonl`), mainBody)
    const { archiveTranscripts } = await import('../../src/providers/transcript-archive.js')
    const { offloadArchived, fetchRemoteArchive, OFFLOAD_KEEP_MS } = await import('../../src/providers/transcript-offload.js')
    const { remoteStore, resolveRemote } = await import('../../src/core/history-remote/store.js')
    const projects = [path.join(d.home, '.claude', 'projects')]
    const later = Date.now() + 400 * 86_400_000
    await archiveTranscripts(projects, { olderThanMs: 86_400_000, now: later })
    await archiveTranscripts(projects, { olderThanMs: 86_400_000, now: later })
    const keys = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY }
    process.env.AWS_ACCESS_KEY_ID = 'AKIAFAKEFAKEFAKE'
    process.env.AWS_SECRET_ACCESS_KEY = 'fake-secret'
    const s3: FakeS3 = await startFakeS3('relay-hold-history')
    try {
      const store = await remoteStore(resolveRemote({ enabled: true, bucket: s3.bucket, endpoint: s3.url, region: 'us-east-1' }))
      const tier = { olderThanMs: 180 * 86_400_000, keyPrefix: 'walnut-history/relay-hold' }
      expect((await offloadArchived(projects, { ...tier, now: later, store })).uploaded).toBe(1)
      expect((await offloadArchived(projects, { ...tier, now: later + OFFLOAD_KEEP_MS, store })).offloaded).toBe(1)
      expect(fs.existsSync(path.join(proj, `${sid}.jsonl`))).toBe(false)
      // This socket is the daemon's server (it answers history.fetch as the server does) and its asker.
      const srv = await server(port, ['host_list'])
      const fetched: unknown[] = []
      srv.ws.on('message', (data: Buffer) => {
        let msg: { ev?: string; relayId?: number; capability?: string; payload?: { dir?: string; sessionId?: string } }
        try { msg = JSON.parse(data.toString()) } catch { return }
        if (msg.ev !== 'gateway-request' || msg.capability !== 'history.fetch') return
        fetched.push(msg.payload)
        void fetchRemoteArchive(msg.payload!.dir!, msg.payload!.sessionId!, store).then(
          (files) => srv.ws.send(JSON.stringify({ id: rpcId++, cmd: 'gateway-result', relayId: msg.relayId, result: { files } })),
          (e: Error) => srv.ws.send(JSON.stringify({ id: rpcId++, cmd: 'gateway-result', relayId: msg.relayId, error: e.message, errorCode: 'internal' })),
        )
      })
      // An archive pass holds the session's lock (a live pid: this test's): the start waits for it.
      const lock = path.join(proj, `.${sid}.walnut-archive.lock`)
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now(), token: 'held-by-test' }))
      const ran = path.join(d.dir, 'ran')
      const start = rpc(srv.ws, { cmd: 'start', sid, cwd: d.dir, message: '', resume: false, args: ['/bin/sh', '-c', `touch ${JSON.stringify(ran)}`, 'sh', '--session-id', sid] }, 60_000)
      // On the same socket, after the start: the pause begins while the start waits, and its drain waits for it.
      const held = await handoverHeld(d, port, srv.ws)
      expect(await waitFor(() => fs.existsSync(path.join(d.daemon, 'restarting')))).toBe(true)
      expect(fetched).toEqual([])
      // Paused now: the lock goes, the start takes it and fetches the history through its server.
      fs.rmSync(lock)
      expect(await start).toMatchObject({ ok: true })
      expect(fetched).toEqual([{ dir: proj, sessionId: sid }])
      expect(fs.readFileSync(path.join(proj, `${sid}.jsonl`), 'utf8')).toBe(mainBody)
      expect(await waitFor(() => fs.existsSync(ran))).toBe(true)
      expect(await held.answer).toMatchObject({ ok: true, prepared: true })
      srv.ws.close()
      expect(await exits(proc)).toBe(true)
    } finally {
      await s3.close()
      if (keys.id === undefined) delete process.env.AWS_ACCESS_KEY_ID; else process.env.AWS_ACCESS_KEY_ID = keys.id
      if (keys.secret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = keys.secret
    }
  }, 120_000)
})
