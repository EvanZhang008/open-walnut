/**
 * The Mac is gone and the cloud companion takes over, on REAL daemon processes
 * (docs/plan/walnut-control-plane.md).
 *
 *   fake primary (child process) ══trusted WS══► devbox daemon (standalone, bun) ── session A
 *        │  heartbeat                  ╚═══════► oldbox daemon (standalone, bun) ── session B
 *        ▼                                            │ bridge (each daemon dials it)
 *   companion (this process): a /bridge server + the REAL backup leader and gateway
 *
 * What's real: two standalone daemons as processes, their leader books on disk, the
 * agent-gateway unix socket as the `walnut` CLI speaks it, the bridge protocol
 * (hello, ping markers, commands, events), the offline host, and the
 * companion's decision loop (backup-leader.ts) and gateway (backup-gateway.ts).
 * The sessions are a mock CLI reading its FIFO. The primary is a small child
 * process holding trusted sockets the way a Walnut server does (host.slice,
 * leader.configure, drain then claim), so its sleep is a real SIGSTOP: its
 * sockets stay open and go silent, exactly what a lid close does. What's not
 * here: the real Walnut servers (tests/e2e/leader-takeover-live-e2e.test.ts).
 *
 * Hygiene: every dir is a temp dir; daemons are stopped by the pid they wrote
 * into their own dir; the fake primary is ours and is killed at the end.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'
import type { HostSlice, OfflineRecord } from '../../src/providers/offline-host-core.js'
import { createBackupLeader } from '../../src/core/leader/backup-leader.js'
import { createBackupGateway } from '../../src/core/leader/backup-gateway.js'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HOME = '/fixture/walnut-home'
const WALNUT = 'wprimarytest01'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
/** A second session on oldbox, for the stop (A and B keep running for the handback). */
const C = 'cccccccc-3333-4333-8333-333333333333'
/** The sid an env-less `walnut` (a terminal, a script) sends (gateway-core.ts EXTERNAL_CALLER_SID). */
const EXTERNAL = 'external'
const TASK_A = 'mleadaaa-0001'
const TASK_B = 'mworkbbb-0002'
/** The takeover window, and the daemon's keepalive beat (a silent primary socket is closed after 8). */
const T = 5_000
const BEAT = 2_000

const BUN: string | undefined = testBun()
const WS_PATH = createRequire(import.meta.url).resolve('ws')

const MOCK_CLI = `
const fs = require('fs')
const sid = process.argv[2]
const inbox = process.argv[3]
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid })
out({ type: 'result', subtype: 'success', is_error: false, result: 'ready', session_id: sid })
out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
let buf = ''
let asked = 0
let turn = false
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8')
  let nl
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    // A settings or mode change (leader.settings, leader.control): kept for the
    // test, answered as the CLI does (set_permission_mode echoes the mode).
    if (msg.type === 'control_request') {
      fs.appendFileSync(inbox.replace('.inbox.jsonl', '.ctrl.jsonl'), JSON.stringify(msg) + '\\n')
      // An interrupt ends the turn "RUN:" began, as the CLI does; with none running it says only that it heard.
      if (msg.request && msg.request.subtype === 'interrupt' && turn) {
        turn = false
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '', session_id: sid })
        out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
      }
      const echo = msg.request && msg.request.subtype === 'set_permission_mode' ? { response: { mode: msg.request.mode } } : {}
      out({ type: 'control_response', response: Object.assign({ subtype: 'success', request_id: msg.request_id }, echo) })
      continue
    }
    // An answer to a permission prompt this CLI asked.
    if (msg.type === 'control_response') {
      fs.appendFileSync(inbox.replace('.inbox.jsonl', '.resp.jsonl'), JSON.stringify(msg) + '\\n')
      continue
    }
    if (msg.type !== 'user') continue
    fs.appendFileSync(inbox, JSON.stringify({ content: msg.message && msg.message.content }) + '\\n')
    if (JSON.stringify(msg.message && msg.message.content).includes('RUN:')) {
      turn = true
      out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    }
    // "ASK:" in a message: the CLI asks to run a tool, as Claude Code does in default mode.
    if (JSON.stringify(msg.message && msg.message.content).includes('ASK:')) {
      out({ type: 'control_request', request_id: 'perm-' + (++asked), request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls docs/' } } })
    }
  }
})
setInterval(() => {}, 1 << 30)
`

/** A Walnut server as a daemon sees it: trusted sockets, a copy, a heartbeat, drain-then-claim. */
const FAKE_PRIMARY = `
const WebSocket = require(${JSON.stringify(WS_PATH)})
const fs = require('fs')
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const out = (o) => fs.appendFileSync(cfg.out, JSON.stringify(Object.assign({ t: Date.now() }, o)) + '\\n')
let heartbeat = true
process.on('SIGUSR1', () => { heartbeat = !heartbeat; out({ ev: 'heartbeat', on: heartbeat }) })
let companion = null
function dialCompanion() {
  const ws = new WebSocket(cfg.companionUrl)
  ws.on('open', () => { companion = ws })
  ws.on('close', () => { companion = null; setTimeout(dialCompanion, 200) })
  ws.on('error', () => {})
}
dialCompanion()
setInterval(() => {
  if (heartbeat && companion && companion.readyState === 1) companion.send(JSON.stringify({ ev: 'leader-heartbeat', walnutId: cfg.walnutId, backup: true }))
}, 300)
function connect(h) {
  const ws = new WebSocket('ws://127.0.0.1:' + h.port)
  let id = 0
  const pending = new Map()
  const call = (cmd, params) => new Promise((resolve, reject) => {
    const my = ++id
    const timer = setTimeout(() => { pending.delete(my); reject(new Error(cmd + ' timed out')) }, 15000)
    pending.set(my, (m) => { clearTimeout(timer); resolve(m) })
    ws.send(JSON.stringify(Object.assign({ id: my, cmd }, params)))
  })
  let busy = false
  async function handover(why) {
    if (busy) return
    busy = true
    try {
      for (;;) {
        const r = await call('offline.drain', { home: cfg.home, kinds: ['session-act'] })
        const records = r.records || []
        if (!records.length) break
        out({ ev: 'drained', host: h.name, records })
        await call('offline.ack', { home: cfg.home, seqs: records.map((x) => x.seq) })
      }
      const c = await call('leader.configure', { home: cfg.home, walnutId: cfg.walnutId, backup: true, drains: ['session-act'] })
      out({ ev: 'configured', host: h.name, epoch: c.epoch, holder: c.holder, why })
      if (c.holder === 'backup') {
        const k = await call('leader.claim', { home: cfg.home })
        out({ ev: 'claimed', host: h.name, epoch: k.epoch, holder: k.holder, why })
      }
    } catch (err) { out({ ev: 'error', host: h.name, error: String(err) }) }
    busy = false
  }
  ws.on('open', async () => {
    out({ ev: 'connected', host: h.name })
    try { await call('host.slice', { slice: h.slice }) } catch (err) { out({ ev: 'error', host: h.name, error: String(err) }) }
    await handover('connect')
  })
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(String(d)) } catch { return }
    if (typeof m.id === 'number' && pending.has(m.id)) { const f = pending.get(m.id); pending.delete(m.id); f(m); return }
    if (m.ev === 'leader-lost') { out({ ev: 'leader-lost', host: h.name }); void handover('leader-lost'); return }
    if (m.ev === 'gateway-request') {
      out({ ev: 'gateway-request', host: h.name, op: m.payload && m.payload.name })
      ws.send(JSON.stringify({ id: ++id, cmd: 'gateway-result', relayId: m.relayId, result: { answeredBy: 'primary' } }))
    }
  })
  ws.on('close', () => { out({ ev: 'closed', host: h.name }); setTimeout(() => connect(h), 200) })
  ws.on('error', () => {})
}
for (const h of cfg.hosts) connect(h)
setInterval(() => {}, 1 << 30)
`

interface Daemon { name: string; proc: ChildProcess; dir: string; port: number; sock: string; pid: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond: () => boolean, ms: number, label: string): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await sleep(50)
  }
}

let base = ''
const daemons: Daemon[] = []
let primary: ChildProcess | null = null
let primaryOut = ''
let wss: WebSocketServer | null = null
let tickTimer: ReturnType<typeof setInterval> | null = null
const conns = new Map<string, WebSocket>()
const pendingReplies = new Map<number, (m: Record<string, unknown>) => void>()
let nextId = 10_000

function request(host: string, cmd: string, params: Record<string, unknown>, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const ws = conns.get(host)
  if (!ws) return Promise.reject(new Error(`no bridge to ${host}`))
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingReplies.delete(id); reject(new Error(`bridge request timed out: ${cmd} -> ${host}`)) }, timeoutMs)
    pendingReplies.set(id, (m) => { clearTimeout(timer); resolve(m) })
    ws.send(JSON.stringify({ id, cmd, ...params }))
  })
}

const leader = createBackupLeader({ now: () => Date.now(), takeoverMs: T, hosts: () => [...conns.keys()], request, stateFile: null })
const gateway = createBackupGateway({
  leader,
  request,
  sessions: async () => [
    { id: A, host: 'devbox', task_id: TASK_A, title: 'Leader', process_status: 'idle', last_active_at: '2026-10-05T11:00:00Z' },
    { id: B, host: 'oldbox', task_id: TASK_B, title: 'Worker', process_status: 'idle', last_active_at: '2026-10-05T11:00:00Z' },
  ],
  findTask: async (ref) => [{ id: TASK_A, title: 'Leader: ship it' }, { id: TASK_B, title: 'Worker: fix the build' }].find((t) => t.id.startsWith(ref)) ?? null,
  executeOp: async (name, args) => ({ ok: true, result: { name, args } }),
})

async function startCompanion(): Promise<number> {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((r) => wss!.on('listening', () => r()))
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/primary') {
      // The primary's heartbeat (in production it rides the primary's own bridge).
      ws.on('message', (d) => { try { const m = JSON.parse(String(d)); if (m.ev === 'leader-heartbeat') leader.noteHeartbeat(m) } catch { /* not json */ } })
      return
    }
    let alias = ''
    ws.on('message', (d) => {
      let f: Record<string, unknown>
      try { f = JSON.parse(String(d)) } catch { return }
      if (f.ev === 'hello') { alias = String(f.hostAlias); conns.set(alias, ws); return }
      if (f.ev === 'bridge-ping') { try { ws.send(JSON.stringify({ id: nextId++, cmd: 'ping', ackSeq: f.seq })) } catch { /* closed */ } return }
      if (f.ev === 'gateway-request') { void gateway.handle(alias, f); return }
      if (typeof f.id === 'number' && pendingReplies.has(f.id)) { const r = pendingReplies.get(f.id)!; pendingReplies.delete(f.id); r(f) }
    })
    ws.on('close', () => { if (conns.get(alias) === ws) conns.delete(alias) })
  })
  tickTimer = setInterval(() => { void leader.tick() }, 250)
  return (wss.address() as net.AddressInfo).port
}

async function spawnDaemon(name: string): Promise<Daemon> {
  // Short: the gateway's unix socket path must fit in 104 bytes on macOS.
  const dir = path.join(base, name.slice(0, 2))
  fs.mkdirSync(dir)
  // A copy an old test run left on the host (2026-11-12: five such copies made every call
  // from outside a session nobody's, and each waited 90 s for "no server connected").
  fs.mkdirSync(path.join(dir, 'offline-host'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'offline-host', 'slice-stale0test.json'), JSON.stringify({
    v: 1, home: path.join(base, 'old-test-home'), hash: 'h-old', asOf: Date.now() - 30 * 24 * 3600_000, host: name,
    sessions: [], tasks: [], requests: [], boards: [], boardOf: {},
  }))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WALNUT_DAEMON_DIR: dir,
    WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_GATEWAY_TIMEOUT_MS: '8000',
    WALNUT_LEADER_TAKEOVER_MS: String(T),
    WALNUT_TRUSTED_CLIENT_BEAT_MS: String(BEAT),
  }
  delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
  const proc: ChildProcess = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
  if (process.env.DEBUG_DAEMON) proc.stderr?.on('data', (b) => process.stderr.write(`[${name}] ` + b.toString()))
  const portFile = path.join(dir, 'daemon.port')
  const sock = path.join(dir, 'agent-gateway.sock')
  await waitFor(() => fs.existsSync(portFile) && fs.existsSync(sock) && fs.existsSync(path.join(dir, 'daemon.pid')), 60_000, `${name} daemon`)
  return {
    name, proc, dir, sock,
    port: parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10),
    pid: parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10),
  }
}

function connectWs(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    const t = setTimeout(() => reject(new Error('ws connect timeout')), 5000)
    ws.once('open', () => { clearTimeout(t); resolve(ws) })
    ws.once('error', (e) => { clearTimeout(t); reject(e) })
  })
}

let cmdId = 1
function cmd(ws: WebSocket, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = cmdId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.off('message', on); reject(new Error(`cmd ${body.cmd} timed out`)) }, 15_000)
    const on = (data: WebSocket.Data) => {
      try { const m = JSON.parse(data.toString()); if (m.id === id) { clearTimeout(t); ws.off('message', on); resolve(m) } } catch { /* not json */ }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ id, ...body }))
  })
}

function gatewayCall(d: Daemon, sid: string, name: string, args: Record<string, unknown> = {}): Promise<GatewayResponse> {
  return new Promise((resolve, reject) => {
    const s = net.connect(d.sock)
    let buf = ''
    const t = setTimeout(() => { s.destroy(); reject(new Error(`gateway ${name} timeout`)) }, 20_000)
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid, args: { name, args } }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1) { clearTimeout(t); s.destroy(); resolve(JSON.parse(buf.slice(0, nl))) }
    })
    s.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}

function inboxOf(d: Daemon, sid: string): string[] {
  try {
    return fs.readFileSync(path.join(d.dir, `${sid}.inbox.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map((l) => String(JSON.parse(l).content))
  } catch { return [] }
}

/** The permission answers a session's CLI got (the mock keeps them). */
function respOf(d: Daemon, sid: string): Array<{ response: { request_id: string; response: Record<string, unknown> } }> {
  try {
    return fs.readFileSync(path.join(d.dir, `${sid}.resp.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch { return [] }
}

/** The control requests a session's CLI got (the mock keeps them). */
function ctrlOf(d: Daemon, sid: string): Array<{ request_id: string; request: { subtype: string; settings: Record<string, string> } }> {
  try {
    return fs.readFileSync(path.join(d.dir, `${sid}.ctrl.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch { return [] }
}

function primaryEvents(): Array<Record<string, any>> {
  try { return fs.readFileSync(primaryOut, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}

function daemonLog(d: Daemon, re: RegExp): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const f of fs.readdirSync(d.dir).filter((n) => /^daemon-.*\.log$/.test(n))) {
    for (const l of fs.readFileSync(path.join(d.dir, f), 'utf8').split('\n')) {
      if (!l) continue
      try { const r = JSON.parse(l) as Record<string, unknown>; if (re.test(String(r.msg))) out.push(r) } catch { /* not a record */ }
    }
  }
  return out
}

function slice(host: string, sessions: HostSlice['sessions']): HostSlice {
  return {
    v: 1, home: HOME, hash: `h-${host}`, asOf: Date.now(), host, sessions,
    tasks: [
      { id: TASK_A, title: 'Leader: ship it', phase: 'IN_PROGRESS', project: 'Acme' },
      { id: TASK_B, title: 'Worker: fix the build', phase: 'IN_PROGRESS', project: 'Acme', parent_task_id: TASK_A },
    ],
    requests: [],
    boards: [{ taskId: TASK_A, html: '<h1>Release</h1><p id="build">Build: red</p>', version: 1 }],
    boardOf: { [TASK_A]: TASK_A, [TASK_B]: TASK_A },
  }
}

const leadingHosts = () => leader.status().leading.map((l) => `${l.host}@${l.epoch}`).sort()

describe.skipIf(!BUN)('the Mac is gone and the cloud companion takes over (real standalone daemons)', () => {
  let devbox: Daemon
  let oldbox: Daemon
  let requestId = ''

  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wlt-'))
    const cport = await startCompanion()
    devbox = await spawnDaemon('devbox')
    oldbox = await spawnDaemon('oldbox')
    daemons.push(devbox, oldbox)
    const mock = path.join(base, 'mock-cli.cjs')
    fs.writeFileSync(mock, MOCK_CLI)
    for (const [d, sid, task] of [[devbox, A, TASK_A], [oldbox, B, TASK_B], [oldbox, C, TASK_B]] as const) {
      const ws = await connectWs(d.port)
      const started = await cmd(ws, { cmd: 'start', sid, cwd: d.dir, message: 'init', args: [process.execPath, mock, sid, path.join(d.dir, `${sid}.inbox.jsonl`)], origin: { home: HOME, task } })
      expect(started.ok, JSON.stringify(started)).toBe(true)
      const bridged = await cmd(ws, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${cport}/bridge`, token: 't', hostAlias: d.name })
      expect(bridged.ok, JSON.stringify(bridged)).toBe(true)
      ws.close()
      await waitFor(() => { try { return fs.readFileSync(path.join(d.dir, 'streams', `${sid}.jsonl`), 'utf8').includes('"state":"idle"') } catch { return false } }, 30_000, `${sid} idle`)
    }
    await waitFor(() => conns.has('devbox') && conns.has('oldbox'), 20_000, 'both bridges')
    // The primary comes up.
    primaryOut = path.join(base, 'primary.jsonl')
    const cfgFile = path.join(base, 'primary.json')
    fs.writeFileSync(cfgFile, JSON.stringify({
      home: HOME, walnutId: WALNUT, out: primaryOut, companionUrl: `ws://127.0.0.1:${cport}/primary`,
      hosts: [
        { name: 'devbox', port: devbox.port, slice: slice('devbox', [{ sid: A, taskId: TASK_A, title: 'Leader: ship it' }]) },
        { name: 'oldbox', port: oldbox.port, slice: slice('oldbox', [{ sid: B, taskId: TASK_B, title: 'Worker: fix the build' }, { sid: C, taskId: TASK_B, title: 'Worker: second try' }]) },
      ],
    }))
    const script = path.join(base, 'fake-primary.cjs')
    fs.writeFileSync(script, FAKE_PRIMARY)
    primary = spawn(process.execPath, [script, cfgFile], { stdio: ['ignore', 'ignore', 'pipe'] })
    primary.stderr?.on('data', (b) => process.stderr.write('[primary] ' + b.toString()))
    await waitFor(() => primaryEvents().filter((e) => e.ev === 'configured').length >= 2, 20_000, 'the primary configured both hosts')
  }, 180_000)

  afterAll(async () => {
    if (tickTimer) clearInterval(tickTimer)
    if (primary && primary.exitCode === null) { try { primary.kill('SIGCONT') } catch { /* gone */ } try { primary.kill('SIGKILL') } catch { /* gone */ } }
    for (const d of daemons) {
      if (d.pid > 1) { try { process.kill(d.pid, 'SIGTERM') } catch { /* gone */ } }
      try { d.proc.kill('SIGTERM') } catch { /* gone */ }
    }
    for (const c of wss?.clients ?? []) c.terminate()
    await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()))
    await sleep(500)
    if (base && !process.env.KEEP_LEADER_TWINS) fs.rmSync(base, { recursive: true, force: true })
  }, 60_000)

  it('while the Mac is up, the companion leads nothing and a call between hosts goes to the Mac', async () => {
    await sleep(2 * T)
    expect(leader.isLeading()).toBe(false)
    const r = await gatewayCall(devbox, A, 'task_send', { to: TASK_B, text: 'status?' })
    expect(r).toMatchObject({ ok: true, result: { answeredBy: 'primary' } })
    expect(inboxOf(oldbox, B).filter((m) => m.includes('status?'))).toHaveLength(0)
    // A walnut run outside any session (sid 'external') goes to the Mac on both hosts, never answered
    // here, with an old test run's copy beside the real one.
    for (const d of [devbox, oldbox]) {
      expect(await gatewayCall(d, EXTERNAL, 'task_get', { id: TASK_A })).toMatchObject({ ok: true, result: { answeredBy: 'primary' } })
    }
  }, 60_000)

  it('a link-only cut (heartbeat lost, hosts still hear the Mac) takes nothing over', async () => {
    primary!.kill('SIGUSR1') // heartbeat off; the trusted sockets keep answering
    await sleep(3 * T)
    expect(leader.isLeading()).toBe(false)
    await vi.waitFor(() => { expect(leader.status().lastDecision).toMatch(/still hears the primary/) }, { timeout: 10_000, interval: 50 })
    primary!.kill('SIGUSR1') // heartbeat on
    await sleep(1_000)
  }, 60_000)

  it('the Mac sleeps (SIGSTOP): after the window the companion leads both hosts', async () => {
    primary!.kill('SIGSTOP')
    const t0 = Date.now()
    await waitFor(() => leadingHosts().length === 2, 4 * T, 'the companion to lead both hosts')
    expect(leadingHosts()).toEqual(['devbox@2', 'oldbox@2'])
    // Not before the window: both views had to agree.
    expect(Date.now() - t0).toBeGreaterThanOrEqual(T - 1_000)
  }, 60_000)

  it('a message from devbox reaches oldbox through the companion, with its reply request', async () => {
    const r = await gatewayCall(devbox, A, 'task_send', { to: TASK_B, text: 'Is the build green? \u4e2d' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    if (!r.ok) return
    expect(r.result).toMatchObject({ viaLeader: true, targetSessionId: B, targetHost: 'oldbox' })
    requestId = String(r.result.requestId)
    await waitFor(() => inboxOf(oldbox, B).some((m) => m.includes(requestId)), 10_000, 'B receives the envelope')
    const envelope = inboxOf(oldbox, B).find((m) => m.includes(requestId))!
    expect(envelope).toContain('Is the build green? \u4e2d')
    expect(envelope).toContain('devbox')
    expect(envelope).toContain(`"in_reply_to":"${requestId}"`)
  }, 60_000)

  it('the reply from oldbox travels back through the companion into devbox', async () => {
    const r = await gatewayCall(oldbox, B, 'task_send', { in_reply_to: requestId, text: 'Green on main.' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await waitFor(() => inboxOf(devbox, A).some((m) => m.includes('Green on main.')), 10_000, 'A receives the reply')
    const reply = inboxOf(devbox, A).find((m) => m.includes('Green on main.'))!
    expect(reply).toContain('kind="reply"')
    expect(reply).toContain(requestId)
    const status = await gatewayCall(oldbox, B, 'request_get', { id: requestId })
    expect(status.ok && (status.result.request as { status: string }).status).toBe('replied')
  }, 60_000)

  it('the Board keeps working on the host, and a call outside every copy is answered by the companion', async () => {
    const edit = await gatewayCall(oldbox, B, 'board_edit', { edits: [{ old: 'Build: red', new: 'Build: green' }], version: 1 })
    expect(edit).toMatchObject({ ok: true, result: { queued: true, version: 2 } })
    const far = await gatewayCall(devbox, A, 'note_read', { path: 'plans/release.md' })
    expect(far).toMatchObject({ ok: true, result: { name: 'note_read', viaLeader: true } })
  }, 60_000)

  // 2026-11-03: a walnut run outside any session (a terminal, a script) named no
  // session, so no home: while the companion led, every such call answered
  // hub_unreachable. A daemon holding one Walnut's copy now counts it as that Walnut's.
  it('a call from outside any session reads from the host\'s copy and goes to the companion for the rest', async () => {
    for (const d of [devbox, oldbox]) {
      const read = await gatewayCall(d, EXTERNAL, 'task_get', { id: TASK_A })
      expect(read, `${d.name}: ${JSON.stringify(read)}`).toMatchObject({ ok: true, result: { offline: true, task: { id: TASK_A } } })
      const far = await gatewayCall(d, EXTERNAL, 'note_read', { path: 'plans/release.md' })
      expect(far, `${d.name}: ${JSON.stringify(far)}`).toMatchObject({ ok: true, result: { name: 'note_read', viaLeader: true } })
    }
    // A message from the user's terminal reaches the session through the companion,
    // asking no reply (nobody could take it), as on the server.
    const sent = await gatewayCall(devbox, EXTERNAL, 'task_send', { to: TASK_B, text: 'From a terminal while the Mac sleeps' })
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { viaLeader: true, targetSessionId: B } })
    await waitFor(() => inboxOf(oldbox, B).some((m) => m.includes('From a terminal while the Mac sleeps')), 10_000, 'B receives the terminal message')
    // Nothing of it was kept on the host for the Mac to replay: a journaled write names a session.
    expect(sent.ok && sent.result.requestId).toBeFalsy()
    for (const d of [devbox, oldbox]) {
      expect(daemonLog(d, /gateway: answered offline/).filter((r) => r.callerSid === EXTERNAL && r.op !== 'task_get')).toEqual([])
    }
  }, 60_000)

  it('while it leads, the companion changes a live session\'s model or effort on its host, and the host keeps it for the Mac', async () => {
    const model = await request('oldbox', 'leader.settings', { walnutId: WALNUT, epoch: 2, sid: B, model: 'sonnet[1m]' })
    expect(model, JSON.stringify(model)).toMatchObject({ ok: true, appliedLive: true })
    expect(ctrlOf(oldbox, B).map((c) => c.request)).toEqual([{ subtype: 'apply_flag_settings', settings: { model: 'sonnet[1m]' } }])
    const effort = await request('devbox', 'leader.settings', { walnutId: WALNUT, epoch: 2, sid: A, effort: 'low' })
    expect(effort, JSON.stringify(effort)).toMatchObject({ ok: true, appliedLive: true })
    expect(ctrlOf(devbox, A).map((c) => c.request)).toEqual([{ subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } }])
    // A value the CLI would ACK and ignore never reaches it; nor does another host's session.
    const bad = await request('oldbox', 'leader.settings', { walnutId: WALNUT, epoch: 2, sid: B, effort: 'turbo' })
    expect(bad).toMatchObject({ ok: false })
    expect(String(bad.error)).toMatch(/effort must be one of/)
    const elsewhere = await request('oldbox', 'leader.settings', { walnutId: WALNUT, epoch: 2, sid: A, model: 'opus' })
    expect(elsewhere).toMatchObject({ ok: false })
    expect(String(elsewhere.error)).toMatch(/not a session of this Walnut/)
    expect(ctrlOf(oldbox, B)).toHaveLength(1)
  }, 60_000)

  it('while it leads, the companion answers a permission prompt on its host with the server\'s own line', async () => {
    const pendingOf = async (host: string, sid: string) => ((await request(host, 'status', { sid })).pendingCtrl as { reqId: string } | null)?.reqId ?? null
    const ask = await request('oldbox', 'leader.deliver', { walnutId: WALNUT, epoch: 2, delivery: { kind: 'text', toSid: B, text: 'ASK: list the docs' } })
    expect(ask, JSON.stringify(ask)).toMatchObject({ ok: true })
    let reqId: string | null = null
    await waitFor(() => { void pendingOf('oldbox', B).then((r) => { reqId = r }); return reqId !== null }, 10_000, 'the prompt to be pending')
    // Another request id answers nothing; the right one is the CLI's control_response.
    const wrong = await request('oldbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: B, action: 'permission', requestId: 'perm-x', allow: true })
    expect(wrong).toMatchObject({ ok: false, errorKind: 'not_found' })
    const r = await request('oldbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: B, action: 'permission', requestId: reqId, allow: true })
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, status: 'resolved', requestId: reqId, allow: true })
    await waitFor(() => respOf(oldbox, B).length === 1, 10_000, 'B gets the answer')
    expect(respOf(oldbox, B)[0]).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: reqId, response: { behavior: 'allow', updatedInput: { command: 'ls docs/' } } },
    })
    expect(await pendingOf('oldbox', B)).toBeNull()
    // Answered once: the same prompt asked again (a retry whose reply was lost) is told
    // the answer it already has, even when it now says otherwise, and nothing is written
    // again (WP10, live-settings-core.ts noteAnswered).
    const again = await request('oldbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: B, action: 'permission', requestId: reqId, allow: false })
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, allow: true })
    expect(respOf(oldbox, B)).toHaveLength(1)
  }, 60_000)

  it('while it leads, the companion changes a session\'s mode on its host; a prompt the new mode allows is answered there', async () => {
    const plan = await request('devbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: A, action: 'mode', mode: 'plan' })
    expect(plan, JSON.stringify(plan)).toMatchObject({ ok: true, mode: 'plan', appliedLive: true })
    expect(ctrlOf(devbox, A).map((c) => c.request).at(-1)).toEqual({ subtype: 'set_permission_mode', mode: 'plan' })
    const bad = await request('devbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: A, action: 'mode', mode: 'yolo' })
    expect(bad).toMatchObject({ ok: false, errorKind: 'refused' })
    // In plan mode the daemon itself answers every prompt but ExitPlanMode, so
    // back to default, ask, and then bypass answers the prompt that waits.
    expect(await request('devbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: A, action: 'mode', mode: 'default' })).toMatchObject({ ok: true, mode: 'default' })
    await request('devbox', 'leader.deliver', { walnutId: WALNUT, epoch: 2, delivery: { kind: 'text', toSid: A, text: 'ASK: and the docs here' } })
    let waiting = false
    await waitFor(() => { void request('devbox', 'status', { sid: A }).then((st) => { waiting = !!st.pendingCtrl }); return waiting }, 10_000, 'A to wait on a prompt')
    const bypass = await request('devbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: A, action: 'mode', mode: 'bypass' })
    expect(bypass).toMatchObject({ ok: true, mode: 'bypass', appliedLive: true })
    await waitFor(() => respOf(devbox, A).length === 1, 10_000, 'the waiting prompt to be answered')
    expect(respOf(devbox, A)[0].response.response).toMatchObject({ behavior: 'allow' })
    expect((await request('devbox', 'status', { sid: A })).pendingCtrl).toBeNull()
  }, 60_000)

  it('while it leads, the companion stops a session on its host with the stop id it made', async () => {
    const STOP_ID = 'dddddddd-4444-4444-8444-444444444444'
    const noId = await request('oldbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: C, action: 'stop' })
    expect(noId).toMatchObject({ ok: false, errorKind: 'bad_request' })
    expect((await request('oldbox', 'status', { sid: C })).alive).toBe(true)
    const r = await request('oldbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: C, action: 'stop', stopRequestId: STOP_ID, requestedAt: '2026-10-10T10:00:00.000Z', by: 'task:mk1' }, 20_000)
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, stopped: true })
    expect((await request('oldbox', 'status', { sid: C })).alive).toBe(false)
    // B on the same host keeps running.
    expect((await request('oldbox', 'status', { sid: B })).alive).toBe(true)
  }, 60_000)

  /** A press as the companion sends it, on session B. */
  const press = (n: number, more: Record<string, unknown>) => request('oldbox', 'leader.control', {
    walnutId: WALNUT, epoch: 2, sid: B, actId: `ffffffff-6666-4666-8666-00000000000${n}`, requestedAt: '2026-10-10T10:05:00.000Z', ...more,
  }, 20_000)

  it('while it leads, the companion interrupts the turn of the session it names, once per press, and its process stays', async () => {
    const interrupts = () => ctrlOf(oldbox, B).filter((c) => c.request.subtype === 'interrupt')
    const go = async (text: string) => {
      expect(await request('oldbox', 'leader.deliver', { walnutId: WALNUT, epoch: 2, delivery: { kind: 'text', toSid: B, text } })).toMatchObject({ ok: true })
      await waitFor(() => inboxOf(oldbox, B).some((l) => l.includes(text)), 10_000, text)
    }
    await go('RUN: the long build')
    const r = await press(1, { action: 'interrupt', person: true })
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, interrupted: true, wasRunning: true })
    expect(interrupts()).toHaveLength(1)
    expect((await request('oldbox', 'status', { sid: B })).alive).toBe(true)
    // The next turn runs when the same press is asked again (its answer was lost): it is not ended by it.
    await go('RUN: the next build')
    expect(await press(1, { action: 'interrupt', person: true })).toMatchObject({ ok: true, interrupted: true })
    expect(interrupts()).toHaveLength(1)
    expect(await press(2, { action: 'interrupt' })).toMatchObject({ ok: true, wasRunning: true })
    expect(interrupts()).toHaveLength(2)
    // His next words that were refused did not go in: no record says he spoke (the drain below lists every one).
    expect(await request('oldbox', 'send', { sid: B, message: 'Never written', person: true, markers: [{ message: 'Never written' }] })).toMatchObject({ ok: false })
    // Not a session of this Walnut, and none of the other host's sessions heard anything.
    expect(await press(3, { action: 'interrupt', sid: 'eeeeeeee-9999-4999-8999-999999999999' })).toMatchObject({ ok: false })
    expect(ctrlOf(devbox, A).filter((c) => c.request.subtype === 'interrupt')).toHaveLength(0)
  }, 60_000)

  it('while it leads, the companion removes and rewords what the Mac still queues, and never what the session has', async () => {
    const direct = await request('oldbox', 'send', { sid: B, message: 'Sent by the phone', markers: [{ message: 'Sent by the phone', messageId: 'qm-mobile-in' }] })
    expect(direct, JSON.stringify(direct)).toMatchObject({ ok: true })
    expect(await press(4, { action: 'queue', messageId: 'qm-mobile-in', change: 'remove' })).toMatchObject({ ok: false, errorKind: 'refused' })
    expect(await press(5, { action: 'queue', messageId: 'qm-mobile-gone', change: 'remove' })).toMatchObject({ ok: true })
    expect(await press(6, { action: 'queue', messageId: 'qm-mobile-new', change: 'edit', text: 'New words' })).toMatchObject({ ok: true })
    // A server of this Walnut that has not drained yet: its old words are told to come again, and nothing is written.
    const ws = await connectWs(oldbox.port)
    const old = await cmd(ws, { cmd: 'send', sid: B, message: 'Old words', markers: [{ message: 'Old words', messageId: 'qm-mobile-new' }] })
    expect(old).toMatchObject({ ok: false, reason: 'budget_checking', why: 'session_act' })
    // The same words by the companion's door, for a server whose own link here is down (web/routes/bridge-send.ts).
    expect(await request('oldbox', 'send', { sid: B, message: 'Old words', primary: true, markers: [{ message: 'Old words', messageId: 'qm-mobile-new' }] })).toMatchObject({ ok: false, reason: 'budget_checking', why: 'session_act' })
    expect(await cmd(ws, { cmd: 'send', sid: C, message: 'x' })).not.toMatchObject({ reason: 'budget_checking' })
    ws.close()
    await sleep(300)
    expect(inboxOf(oldbox, B).join('\n')).not.toContain('Old words')
  }, 60_000)

  it('the Mac wakes on the same sockets: the daemons tell it, it drains, takes the lead back, and the companion lets go', async () => {
    // Still inside the keepalive: the sleeping primary's sockets were never closed.
    expect(daemonLog(devbox, /client silent, closing it/)).toHaveLength(0)
    expect(daemonLog(oldbox, /client silent, closing it/)).toHaveLength(0)
    primary!.kill('SIGCONT')
    await waitFor(() => primaryEvents().filter((e) => e.ev === 'claimed').length >= 2, 15_000, 'the primary to take both hosts back')
    const claims = primaryEvents().filter((e) => e.ev === 'claimed')
    expect(claims.map((c) => [c.host, c.epoch, c.why]).sort()).toEqual([['devbox', 3, 'leader-lost'], ['oldbox', 3, 'leader-lost']])
    // It drained before it claimed: the journal of each host, in order.
    const drained = (host: string) => primaryEvents().filter((e) => e.ev === 'drained' && e.host === host).flatMap((e) => e.records as OfflineRecord[])
    expect(drained('oldbox').map((r) => (r.kind === 'op' ? `op:${r.op}` : r.kind))).toEqual(['row', 'delivery', 'row', 'op:board_edit', 'delivery', 'settings', 'delivery', 'stop',
      'delivery', 'session-act', 'delivery', 'session-act', 'session-act'])
    // His interrupt once, with nothing of the one that only made room; the two changes of the Mac's queue, in order.
    expect(drained('oldbox').filter((r) => (r.kind as string) === 'session-act').map(({ act, sid, rowId, text }: any) => ({ act, sid, rowId, text }))).toEqual([
      { act: 'interrupt', sid: B }, { act: 'queue-remove', sid: B, rowId: 'qm-mobile-gone' }, { act: 'queue-edit', sid: B, rowId: 'qm-mobile-new', text: 'New words' },
    ])
    expect(drained('oldbox')[0]).toMatchObject({ row: { id: requestId, fromSessionId: A, toSessionId: B, fromHost: 'devbox', status: 'pending' } })
    expect(drained('oldbox')[2]).toMatchObject({ row: { id: requestId, status: 'replied' } })
    // The terminal's message, delivered by the companion, from no session.
    expect(drained('oldbox')[4]).toMatchObject({ kind: 'delivery', toSessionId: B, fromSessionId: EXTERNAL })
    expect(drained('oldbox')[5]).toMatchObject({ kind: 'settings', sid: B, cliModel: 'sonnet[1m]' })
    // The prompt answer leaves nothing for the Mac; the stop is the companion's, by its id.
    expect(drained('oldbox')[6]).toMatchObject({ kind: 'delivery', toSessionId: B })
    expect(drained('oldbox')[7]).toMatchObject({ kind: 'stop', sid: C, stopRequestId: 'dddddddd-4444-4444-8444-444444444444', requestedAt: '2026-10-10T10:00:00.000Z', by: 'task:mk1' })
    expect(drained('devbox')).toEqual([
      expect.objectContaining({ kind: 'delivery', fromSessionId: B, toSessionId: A, requestId, reply: true }),
      expect.objectContaining({ kind: 'settings', sid: A, effort: 'low' }),
      expect.objectContaining({ kind: 'settings', sid: A, mode: 'plan' }),
      expect.objectContaining({ kind: 'settings', sid: A, mode: 'default' }),
      expect.objectContaining({ kind: 'delivery', toSessionId: A }),
      expect.objectContaining({ kind: 'settings', sid: A, mode: 'bypass' }),
    ])
    await waitFor(() => !leader.isLeading(), 10_000, 'the companion to let go')
    // The Mac took them, so its words go in again.
    const ws = await connectWs(oldbox.port)
    expect(await cmd(ws, { cmd: 'send', sid: B, message: 'New words', markers: [{ message: 'New words', messageId: 'qm-mobile-new' }] })).toMatchObject({ ok: true })
    ws.close()
    await waitFor(() => inboxOf(oldbox, B).filter((l) => l.includes('New words')).length === 1, 10_000, 'the new words, once')
  }, 60_000)

  it('the old lead is fenced off: a delivery at the old epoch is refused by the host', async () => {
    const before = inboxOf(devbox, A).length
    const r = await request('devbox', 'leader.deliver', { walnutId: WALNUT, epoch: 2, delivery: { kind: 'text', toSid: A, text: 'from an old leader' } })
    expect(r).toMatchObject({ ok: false })
    expect(['stale_epoch', 'not_leader']).toContain(r.errorKind)
    expect(inboxOf(devbox, A)).toHaveLength(before)
    const ctrlBefore = ctrlOf(devbox, A).length
    const settings = await request('devbox', 'leader.settings', { walnutId: WALNUT, epoch: 2, sid: A, effort: 'high' })
    expect(settings).toMatchObject({ ok: false })
    expect(['stale_epoch', 'not_leader']).toContain(settings.errorKind)
    for (const action of [{ action: 'mode', mode: 'plan' }, { action: 'stop', stopRequestId: 'eeeeeeee-5555-4555-8555-555555555555', requestedAt: '2026-10-10T11:00:00.000Z' },
      { action: 'interrupt', actId: 'eeeeeeee-5555-4555-8555-555555555556', requestedAt: '2026-10-10T11:00:00.000Z', person: true },
      { action: 'queue', actId: 'eeeeeeee-5555-4555-8555-555555555557', requestedAt: '2026-10-10T11:00:00.000Z', messageId: 'qm-mobile-new', change: 'remove' }]) {
      const control = await request('devbox', 'leader.control', { walnutId: WALNUT, epoch: 2, sid: A, ...action })
      expect(control).toMatchObject({ ok: false })
      expect(['stale_epoch', 'not_leader']).toContain(control.errorKind)
    }
    expect(ctrlOf(devbox, A)).toHaveLength(ctrlBefore)
    expect((await request('devbox', 'status', { sid: A })).alive).toBe(true)
    // And a call between hosts goes to the Mac again.
    const back = await gatewayCall(devbox, A, 'task_send', { to: TASK_B, text: 'status?' })
    expect(back).toMatchObject({ ok: true, result: { answeredBy: 'primary' } })
  }, 60_000)

  it('a long sleep: the daemons close the silent sockets, the companion leads at the next epoch, and the Mac takes it back on reconnect', async () => {
    primary!.kill('SIGSTOP')
    await waitFor(() => leadingHosts().join() === 'devbox@4,oldbox@4', 4 * T, 'the companion to lead again')
    await waitFor(() => daemonLog(devbox, /client silent, closing it/).length > 0 && daemonLog(oldbox, /client silent, closing it/).length > 0, 10 * BEAT, 'the keepalive to close the silent sockets')
    const claimedBefore = primaryEvents().filter((e) => e.ev === 'claimed').length
    primary!.kill('SIGCONT')
    await waitFor(() => primaryEvents().filter((e) => e.ev === 'claimed').length >= claimedBefore + 2, 20_000, 'the primary to take both hosts back')
    const claims = primaryEvents().filter((e) => e.ev === 'claimed').slice(claimedBefore)
    expect(claims.map((c) => [c.host, c.epoch]).sort()).toEqual([['devbox', 5], ['oldbox', 5]])
    await waitFor(() => !leader.isLeading(), 10_000, 'the companion to let go')
  }, 120_000)
})
