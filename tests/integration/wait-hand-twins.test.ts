/**
 * A wait in flight to a Mac that went away goes to the cloud companion the moment it leads, on a
 * REAL process manager (src/providers/wait-hand-core.ts; daemon-standalone.ts handWaitsToBackup).
 *
 *   fake primary (child process) ══trusted WS══► devbox process manager (standalone, bun) ── session A
 *                                                     │ bridge (the process manager dials it)
 *   companion (this process): a /bridge server; the test sends its claims and its answers by hand
 *
 * What's real: the process manager as a process, its leader book, its relay book, the gateway's
 * unix socket as the `walnut` CLI speaks it, and the bridge protocol. The primary is a small child
 * process that holds the calls it is sent without answering them (a person has not answered yet),
 * and whose sleep is a real SIGSTOP: its sockets stay open and go silent, as a closed lid does.
 * SIGUSR2 makes it answer everything it holds, late. The companion's own side (which claim says
 * `takesWaits`, a frame read before the grant) is tests/core/backup-leader.test.ts; the whole
 * feature on real servers is tests/e2e/led-asks-mac-away-live-e2e.test.ts.
 *
 * Every order here is read off an event (a frame the bridge got, an answer on the caller's socket,
 * a line in the process manager's log), never off elapsed time.
 *
 * Hygiene: every dir is a temp dir; the process manager is stopped by the pid it wrote into its own
 * dir; the fake primary is ours and is killed at the end.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'
import { saysAskAgain } from '../../src/providers/follower-gateway-core.js'
import { MOVES_WITH_THE_LEAD, WAIT_HANDED_LINE } from '../../src/providers/wait-hand-core.js'
import { askAgainRefusal } from '../../src/core/leader/led-asks-gateway.js'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HOME = '/fixture/walnut-home'
const WALNUT = 'wprimarywait01'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const TASK_A = 'mwaitaaa-0001'
/** The takeover window, and the process manager's keepalive beat. */
const T = 1_500
const BEAT = 1_000
/** One attempt of a relay, and how long a call that names no wait of its own (an older CLI) has. */
const HUB_MS = 8_000
const X_ID = 'apr-AAAAAAAAAAAA'

const BUN: string | undefined = testBun()
const WS_PATH = createRequire(import.meta.url).resolve('ws')

const MOCK_CLI = `
const sid = process.argv[2]
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid })
out({ type: 'result', subtype: 'success', is_error: false, result: 'ready', session_id: sid })
out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
process.stdin.on('data', () => {})
setInterval(() => {}, 1 << 30)
`

/**
 * A Walnut server as a process manager sees it: a trusted socket, a copy, drain then claim. It
 * answers no approvals call until SIGUSR2 (the person has not answered), then answers each one it
 * holds on the socket it has now, and writes down what the process manager said to that answer.
 */
const FAKE_PRIMARY = `
const WebSocket = require(${JSON.stringify(WS_PATH)})
const fs = require('fs')
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const out = (o) => fs.appendFileSync(cfg.out, JSON.stringify(o) + '\\n')
let ws = null
let id = 0
const pending = new Map()
const held = []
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
    // The kinds it drains, as the file names them now (none: an older Mac).
    const drains = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).drains
    for (;;) {
      const r = await call('offline.drain', Object.assign({ home: cfg.home }, drains ? { kinds: drains } : {}))
      const records = r.records || []
      if (!records.length) break
      await call('offline.ack', { home: cfg.home, seqs: records.map((x) => x.seq), upTo: Math.max(...records.map((x) => x.seq)) })
    }
    const c = await call('leader.configure', Object.assign({ home: cfg.home, walnutId: cfg.walnutId, backup: true }, drains ? { drains } : {}))
    let holder = c.holder, epoch = c.epoch
    if (c.holder === 'backup') { const k = await call('leader.claim', { home: cfg.home }); holder = k.holder; epoch = k.epoch }
    out({ ev: 'leads', epoch, holder, why })
  } catch (err) { out({ ev: 'error', error: String(err) }) }
  busy = false
}
process.on('SIGUSR2', async () => {
  for (const h of held.splice(0)) {
    try {
      const reply = await call('gateway-result', { relayId: h.relayId, result: { answeredBy: 'primary', op: h.op } })
      out({ ev: 'late-answer', relayId: h.relayId, op: h.op, reply })
    } catch (err) { out({ ev: 'error', error: String(err) }) }
  }
  out({ ev: 'answered-all' })
})
function connect() {
  const sock = new WebSocket('ws://127.0.0.1:' + cfg.port)
  sock.on('open', async () => {
    ws = sock
    // It names its server run, as a Walnut server does: a relay to it keeps the whole time its caller gave it.
    try { await call('hello', { run: cfg.run }); await call('host.slice', { slice: cfg.slice }); await call('replica.drop', { home: cfg.home, kind: 'notes' }) } catch (err) { out({ ev: 'error', error: String(err) }) }
    await handover('connect')
  })
  sock.on('message', (d) => {
    let m; try { m = JSON.parse(String(d)) } catch { return }
    if (typeof m.id === 'number' && pending.has(m.id)) { const f = pending.get(m.id); pending.delete(m.id); f(m); return }
    if (m.ev === 'leader-lost') { void handover('leader-lost'); return }
    if (m.ev === 'gateway-request') {
      const op = m.payload && m.payload.name
      // Another attempt of a relay it holds already (the process manager sends one again to the same run) is the same call.
      if (held.some((h) => h.relayId === m.relayId)) return
      held.push({ relayId: m.relayId, op })
      out({ ev: 'gateway-request', relayId: m.relayId, op })
    }
  })
  sock.on('close', () => { out({ ev: 'closed' }); setTimeout(connect, 200) })
  sock.on('error', () => {})
}
connect()
setInterval(() => {}, 1 << 30)
`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor<V>(cond: () => V | Promise<V>, ms: number, label: string): Promise<NonNullable<V>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await cond()
    if (v) return v as NonNullable<V>
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await sleep(50)
  }
}

let base = ''
let dir = ''
let daemonPid = 0
let daemonProc: ChildProcess | null = null
let primary: ChildProcess | null = null
let primaryOut = ''
let wss: WebSocketServer | null = null
let bridge: WebSocket | null = null
/** Every call the process manager handed the companion, in order. */
const handed: Array<Record<string, any>> = []
const replies = new Map<number, (m: Record<string, unknown>) => void>()
let nextId = 10_000

/** One command of the companion's to the process manager, over its bridge. */
function request(cmd: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { replies.delete(id); reject(new Error(`bridge request timed out: ${cmd}`)) }, 10_000)
    replies.set(id, (m) => { clearTimeout(timer); resolve(m) })
    bridge!.send(JSON.stringify({ id, cmd, ...params }))
  })
}

async function startCompanion(): Promise<number> {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((r) => wss!.on('listening', () => r()))
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      let f: Record<string, unknown>
      try { f = JSON.parse(String(d)) } catch { return }
      if (f.ev === 'hello') { bridge = ws; return }
      if (f.ev === 'bridge-ping') { try { ws.send(JSON.stringify({ id: nextId++, cmd: 'ping', ackSeq: f.seq })) } catch { /* closed */ } return }
      if (f.ev === 'gateway-request') { handed.push(f); return }
      if (typeof f.id === 'number' && replies.has(f.id)) { const r = replies.get(f.id)!; replies.delete(f.id); r(f) }
    })
    ws.on('close', () => { if (bridge === ws) bridge = null })
  })
  return (wss.address() as net.AddressInfo).port
}

let cmdId = 1
function cmd(ws: WebSocket, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = cmdId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.off('message', on); reject(new Error(`cmd ${String(body.cmd)} timed out`)) }, 15_000)
    const on = (data: WebSocket.Data) => {
      try { const m = JSON.parse(data.toString()); if (m.id === id) { clearTimeout(t); ws.off('message', on); resolve(m) } } catch { /* not json */ }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ id, ...body }))
  })
}

interface OpenCall { name: string; answer: Promise<GatewayResponse>; answered: () => boolean; lines: () => number; close: () => void }

/**
 * Session A's `walnut` call, one line on the gateway socket. The socket stays open after the first
 * answer until `close`, and `lines` counts every answer line the process manager wrote on it.
 */
function gatewayCall(name: string, args: Record<string, unknown>, waitMs?: number, callId?: string): OpenCall {
  const s = net.connect(path.join(dir, 'agent-gateway.sock'))
  let buf = ''
  let done = false
  const answer = new Promise<GatewayResponse>((resolve, reject) => {
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: A, args: { name, args, ...(callId ? { callId } : {}) }, ...(waitMs ? { waitMs } : {}) }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1 && !done) { done = true; resolve(JSON.parse(buf.slice(0, nl)) as GatewayResponse) }
    })
    s.on('error', (e) => { if (!done) reject(e) })
  })
  return { name, answer, answered: () => done, lines: () => buf.split('\n').filter(Boolean).length, close: () => s.destroy() }
}

function primaryEvents(): Array<Record<string, any>> {
  try { return fs.readFileSync(primaryOut, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}
/** The relays the primary was sent for `op` (it holds each without answering). */
const atPrimary = (op: string) => primaryEvents().filter((e) => e.ev === 'gateway-request' && e.op === op)

/** The process manager's log records whose message is `msg` (it writes its log in batches: wait for a line, never read its absence at once). */
function logged(msg: string): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = []
  for (const f of fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n))) {
    for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!l) continue
      try { const r = JSON.parse(l) as Record<string, any>; if (r.msg === msg) out.push(r) } catch { /* not a record */ }
    }
  }
  return out
}
const timedOut = (op: string) => logged('gateway: primary timed out').filter((r) => r.op === op)

let epoch = 1
/** The Mac sleeps, and the companion claims the lead until the process manager grants it (it refuses while it hears the Mac). */
async function macSleepsAndCompanionLeads(claim: Record<string, unknown>): Promise<void> {
  primary!.kill('SIGSTOP')
  const want = epoch + 1
  const granted = await waitFor(async () => {
    const r = await request('leader.claim', { walnutId: WALNUT, epoch: want, ...claim })
    return r.ok === true ? r : null
  }, 30_000, 'the process manager to grant the companion the lead')
  expect(granted).toMatchObject({ epoch: want, holder: 'backup' })
  epoch = want
}

/** The Mac wakes and takes the lead back (the process manager's leader-lost, or its socket's redial). */
async function macWakes(): Promise<void> {
  const before = primaryEvents().filter((e) => e.ev === 'leads' && e.holder === 'primary').length
  primary!.kill('SIGCONT')
  const led = await waitFor(() => primaryEvents().filter((e) => e.ev === 'leads' && e.holder === 'primary').at(before), 30_000, 'the Mac to take the lead back')
  epoch = led.epoch
}

/** The Mac answers everything it holds; what the process manager said to each answer. */
async function macAnswersWhatItHolds(): Promise<Array<Record<string, any>>> {
  const before = primaryEvents().filter((e) => e.ev === 'answered-all').length
  const from = primaryEvents().length
  primary!.kill('SIGUSR2')
  await waitFor(() => primaryEvents().filter((e) => e.ev === 'answered-all').length > before, 20_000, 'the Mac to answer what it holds')
  return primaryEvents().slice(from).filter((e) => e.ev === 'late-answer')
}

const waitArgs = { id: X_ID, token: 'tok-x', wait_ms: 12_000, reader: 'reader-0123456789abcdef' }
const companionSaysAskAgain = (relayId: unknown) => {
  const r = askAgainRefusal()
  return request('gateway-result', { relayId, error: r.message, errorCode: r.code, detail: r.detail })
}

describe.skipIf(!BUN)('a wait in flight to a Mac that went away goes to the cloud companion as soon as it leads (real process manager)', () => {
  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wwh-'))
    const cport = await startCompanion()
    dir = path.join(base, 'de')
    fs.mkdirSync(dir)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WALNUT_DAEMON_DIR: dir,
      WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
      WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
      WALNUT_GATEWAY_TIMEOUT_MS: String(HUB_MS),
      WALNUT_LEADER_TAKEOVER_MS: String(T),
      WALNUT_TRUSTED_CLIENT_BEAT_MS: String(BEAT),
    }
    delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
    daemonProc = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
    if (process.env.DEBUG_DAEMON) daemonProc.stderr?.on('data', (b) => process.stderr.write('[devbox] ' + b.toString()))
    const portFile = path.join(dir, 'daemon.port')
    await waitFor(() => fs.existsSync(portFile) && fs.existsSync(path.join(dir, 'agent-gateway.sock')) && fs.existsSync(path.join(dir, 'daemon.pid')), 60_000, 'the process manager')
    const port = parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10)
    daemonPid = parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10)

    const mock = path.join(base, 'mock-cli.cjs')
    fs.writeFileSync(mock, MOCK_CLI)
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const w = new WebSocket(`ws://127.0.0.1:${port}`)
      w.once('open', () => resolve(w))
      w.once('error', reject)
    })
    const started = await cmd(ws, { cmd: 'start', sid: A, cwd: dir, message: 'init', args: [process.execPath, mock, A], origin: { home: HOME, task: TASK_A } })
    expect(started.ok, JSON.stringify(started)).toBe(true)
    const bridged = await cmd(ws, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${cport}/bridge`, token: 't', hostAlias: 'devbox' })
    expect(bridged.ok, JSON.stringify(bridged)).toBe(true)
    ws.close()
    await waitFor(() => { try { return fs.readFileSync(path.join(dir, 'streams', `${A}.jsonl`), 'utf8').includes('"state":"idle"') } catch { return false } }, 30_000, 'session A idle')
    await waitFor(() => bridge !== null, 20_000, 'the bridge')

    primaryOut = path.join(base, 'primary.jsonl')
    const cfgFile = path.join(base, 'primary.json')
    fs.writeFileSync(cfgFile, JSON.stringify({
      home: HOME, walnutId: WALNUT, out: primaryOut, port, run: 'run-marina-0001',
      slice: {
        v: 1, home: HOME, hash: 'h-devbox', asOf: Date.now(), host: 'devbox', sessions: [{ sid: A, taskId: TASK_A, title: 'Ship the marina site' }],
        tasks: [{ id: TASK_A, title: 'Ship the marina site', phase: 'IN_PROGRESS', project: 'Acme' }], requests: [], boards: [], boardOf: {},
      },
    }))
    const script = path.join(base, 'fake-primary.cjs')
    fs.writeFileSync(script, FAKE_PRIMARY)
    primary = spawn(process.execPath, [script, cfgFile], { stdio: ['ignore', 'ignore', 'pipe'] })
    primary.stderr?.on('data', (b) => process.stderr.write('[primary] ' + b.toString()))
    await waitFor(() => primaryEvents().some((e) => e.ev === 'leads' && e.holder === 'primary'), 20_000, 'the primary to lead the host')
  }, 180_000)

  afterAll(async () => {
    if (primary && primary.exitCode === null) { try { primary.kill('SIGCONT') } catch { /* gone */ } try { primary.kill('SIGKILL') } catch { /* gone */ } }
    if (daemonPid > 1) { try { process.kill(daemonPid, 'SIGTERM') } catch { /* gone */ } }
    try { daemonProc?.kill('SIGTERM') } catch { /* gone */ }
    for (const c of wss?.clients ?? []) c.terminate()
    await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()))
    if (process.env.WAIT_HAND_EVIDENCE_DIR && dir) {
      fs.mkdirSync(process.env.WAIT_HAND_EVIDENCE_DIR, { recursive: true })
      for (const f of fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n))) fs.copyFileSync(path.join(dir, f), path.join(process.env.WAIT_HAND_EVIDENCE_DIR, `devbox-${f}`))
      try { fs.copyFileSync(primaryOut, path.join(process.env.WAIT_HAND_EVIDENCE_DIR, 'primary.jsonl')) } catch { /* none */ }
    }
    if (base) fs.rmSync(base, { recursive: true, force: true })
  }, 60_000)

  it('the companion leads and says it takes waits: the wait reaches it at once, no other call moves, and the Mac\'s late answers are dropped', async () => {
    // Session A waits on an ask the Mac keeps (its CLI gives the call 60 s), and three calls that may run only once are at the Mac too.
    const wait = gatewayCall('approval_wait', waitArgs, 60_000)
    const others = [
      gatewayCall('approval_consume', { id: X_ID, token: 'tok-x', digest: 'd' }),
      gatewayCall('approval_request', { what: 'Publish the marina site to production' }),
      gatewayCall('approval_cancel', { id: X_ID, token: 'tok-x' }),
    ]
    for (const c of [wait, ...others]) await waitFor(() => atPrimary(c.name).length === 1, 20_000, `${c.name} at the Mac`)
    expect(handed).toEqual([])

    await macSleepsAndCompanionLeads({ takesWaits: true })

    // The wait is the companion's now: one frame, the same call, at the lead's own epoch.
    await waitFor(() => handed.length > 0, 20_000, 'the wait at the companion')
    expect(handed).toHaveLength(1)
    expect(handed[0]).toMatchObject({ ev: 'gateway-request', capability: 'tools.call', callerSid: A, walnutId: WALNUT, epoch, payload: { name: 'approval_wait', args: waitArgs } })
    await waitFor(() => logged(WAIT_HANDED_LINE).length > 0, 20_000, 'the hand in the process manager\'s log')
    expect(logged(WAIT_HANDED_LINE).map((r) => r.op)).toEqual(['approval_wait'])
    // Before the old relay could have ended: the Mac's relay would have answered its caller at its end, and nobody has.
    expect(wait.answered()).toBe(false)
    for (const c of others) expect(c.answered(), c.name).toBe(false)

    // The companion's answer is the caller's, as it is.
    expect(await companionSaysAskAgain(handed[0]!.relayId)).toMatchObject({ ok: true })
    const said = await wait.answer
    expect(saysAskAgain(said)).toBe(true)
    expect(said).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'ask_on_mac', ask_again: true } } })

    // The calls that may have run at the Mac stayed its relays to their own end, and none was sent anywhere else.
    for (const c of others) {
      expect(await c.answer, c.name).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } })
      await waitFor(() => timedOut(c.name).length === 1, 20_000, `the end of the relay of ${c.name} in the log`)
    }
    expect(handed).toHaveLength(1)
    expect(logged(WAIT_HANDED_LINE)).toHaveLength(1)
    // The log is written in order: with the later ends in it, the wait's relay never ended as "timed out".
    expect(timedOut('approval_wait')).toEqual([])

    // The Mac was slow, not gone: its answers come now. Each is dropped as stale, and no caller hears a second answer.
    await macWakes()
    const late = await macAnswersWhatItHolds()
    expect(late.map((e) => e.op).sort()).toEqual(['approval_cancel', 'approval_consume', 'approval_request', 'approval_wait'])
    for (const e of late) expect(e.reply, e.op).toMatchObject({ ok: true, stale: true })
    for (const c of [wait, ...others]) {
      expect(c.lines(), c.name).toBe(1)
      c.close()
    }
  }, 120_000)

  it('a claim that does not say it (an older companion, one that keeps no asks, the experiment off): nothing moves, and the wait ends as before', async () => {
    const before = { handed: handed.length, lines: logged(WAIT_HANDED_LINE).length, ended: timedOut('approval_wait').length, at: atPrimary('approval_wait').length }
    // Time enough left at the claim for a hand: only the claim's silence keeps this wait at the Mac.
    const wait = gatewayCall('approval_wait', waitArgs, 20_000)
    await waitFor(() => atPrimary('approval_wait').length === before.at + 1, 20_000, 'the wait at the Mac')

    await macSleepsAndCompanionLeads({})
    // The companion leads, and the wait is still the Mac's relay.
    expect(wait.answered()).toBe(false)

    expect(await wait.answer).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } })
    await waitFor(() => timedOut('approval_wait').length === before.ended + 1, 20_000, 'the end of the wait\'s relay in the log')
    expect(handed).toHaveLength(before.handed)
    expect(logged(WAIT_HANDED_LINE)).toHaveLength(before.lines)
    wait.close()
    await macWakes()
    await macAnswersWhatItHolds()
  }, 120_000)

  it('a companion that does not lead (the Mac is heard) moves nothing, whatever its claim says: the Mac\'s answer is the caller\'s', async () => {
    const before = { handed: handed.length, lines: logged(WAIT_HANDED_LINE).length, at: atPrimary('approval_wait').length }
    const wait = gatewayCall('approval_wait', waitArgs, 60_000)
    await waitFor(() => atPrimary('approval_wait').length === before.at + 1, 20_000, 'the wait at the Mac')

    const refused = await request('leader.claim', { walnutId: WALNUT, epoch: epoch + 1, takesWaits: true })
    expect(refused).toMatchObject({ ok: false, errorKind: 'primary_alive' })
    expect(handed).toHaveLength(before.handed)
    expect(logged(WAIT_HANDED_LINE)).toHaveLength(before.lines)
    expect(wait.answered()).toBe(false)

    const answers = await macAnswersWhatItHolds()
    expect(answers.map((e) => e.op)).toEqual(['approval_wait'])
    expect(answers[0]!.reply).toMatchObject({ ok: true })
    expect(answers[0]!.reply.stale).toBeUndefined()
    expect(await wait.answer).toMatchObject({ ok: true, result: { answeredBy: 'primary', op: 'approval_wait' } })
    expect(wait.lines()).toBe(1)
    wait.close()
  }, 120_000)

  it('a wait whose caller hung up stays the Mac\'s relay: only the wait someone still reads is handed', async () => {
    const before = { handed: handed.length, lines: logged(WAIT_HANDED_LINE).length, at: atPrimary('approval_wait').length }
    const goneArgs = { ...waitArgs, reader: 'reader-gone-0123456789ab' }
    const gone = gatewayCall('approval_wait', goneArgs, 60_000)
    await waitFor(() => atPrimary('approval_wait').length === before.at + 1, 20_000, 'the first wait at the Mac')
    gone.close()
    // A second wait, opened after the first one's caller left and still read: its hand is the proof the claim's hand ran.
    const read = gatewayCall('approval_wait', waitArgs, 60_000)
    await waitFor(() => atPrimary('approval_wait').length === before.at + 2, 20_000, 'the second wait at the Mac')

    await macSleepsAndCompanionLeads({ takesWaits: true })
    await waitFor(() => handed.length > before.handed, 20_000, 'the wait still read at the companion')
    await waitFor(() => logged(WAIT_HANDED_LINE).length > before.lines, 20_000, 'the hand in the process manager\'s log')
    // One pass over the relay book handed the read wait; the older relay, whose caller left, was passed over in it.
    const mine = handed.slice(before.handed)
    expect(mine.map((f) => f.payload?.args?.reader)).toEqual([waitArgs.reader])
    expect(logged(WAIT_HANDED_LINE)).toHaveLength(before.lines + 1)

    expect(await companionSaysAskAgain(mine[0]!.relayId)).toMatchObject({ ok: true })
    expect(saysAskAgain(await read.answer)).toBe(true)
    expect(handed).toHaveLength(before.handed + 1)
    read.close()
    await macWakes()
    await macAnswersWhatItHolds()
  }, 120_000)

  it('a host that keeps no notes: a note call made while nobody leads waits, and goes to the companion the moment it leads', async () => {
    const before = handed.length
    primary!.kill('SIGSTOP')
    // Until the Mac counts as away a call is still its relay; then one with no time to wait hears that this host keeps no notes.
    const refused = await waitFor(async () => {
      const c = gatewayCall('note_read', { path: 'Projects/Marina' })
      const r = await c.answer
      c.close()
      return !r.ok && r.error.code === 'needs_leader' ? r : null
    }, 60_000, 'the Mac to count as away')
    expect(refused).toMatchObject({ error: { detail: { why: 'not_kept_here' } } })
    // The same calls with time to wait: they are held, and nothing of them went anywhere.
    const read = gatewayCall('note_read', { path: 'Projects/Marina' }, 90_000)
    const write = gatewayCall('note_write', { path: 'Projects/New idea', content: '# New idea' }, 90_000)
    const later = gatewayCall('note_read', { path: 'Projects/Marina' })
    expect(await later.answer).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    later.close()
    expect([read.answered(), write.answered(), handed.length]).toEqual([false, false, before])

    // An older companion's claim, which says nothing of waits: the held calls go all the same, long before their time is up.
    await macSleepsAndCompanionLeads({})
    await waitFor(() => handed.length === before + 2, 20_000, 'both note calls at the companion')
    const mine = handed.slice(before)
    expect(mine.map((f) => f.payload.name).sort()).toEqual(['note_read', 'note_write'])
    for (const f of mine) expect(await request('gateway-result', { relayId: f.relayId, result: { from: 'companion', op: f.payload.name } })).toMatchObject({ ok: true })
    expect(await read.answer).toMatchObject({ ok: true, result: { from: 'companion', op: 'note_read' } })
    expect(await write.answer).toMatchObject({ ok: true, result: { from: 'companion', op: 'note_write' } })
    read.close()
    write.close()
    await macWakes()
    await macAnswersWhatItHolds()
  }, 150_000)

  it('a companion that says it is this machine\'s own Walnut server is asked for its tasks first; one that does not is not', async () => {
    const before = handed.length
    await macSleepsAndCompanionLeads({ ownServer: true })
    const whole = gatewayCall('task_list', {}, 30_000)
    await waitFor(() => handed.length === before + 1, 20_000, 'the task list at the companion')
    expect(handed[before]!.payload.name).toBe('task_list')
    await request('gateway-result', { relayId: handed[before]!.relayId, result: { count: 1, tasks: [{ id: 'mfarfarr-0009', title: 'A task of another host' }] } })
    expect(await whole.answer).toMatchObject({ ok: true, result: { tasks: [{ title: 'A task of another host' }] } })
    whole.close()

    // What it takes nothing of is answered from the slice here, as before.
    const part = gatewayCall('task_list', {}, 30_000)
    await waitFor(() => handed.length === before + 2, 20_000, 'the second task list at the companion')
    await request('gateway-result', { relayId: handed[before + 1]!.relayId, error: 'not here', errorCode: 'hub_unreachable' })
    expect(await part.answer).toMatchObject({ ok: true, result: { offline: true, scope: 'this-host' } })
    part.close()

    // One task too: what a session here wrote there (a pin) is in the companion's copy, never in the slice.
    const relayed = async (name: string, args: Record<string, unknown>, answer: Record<string, unknown>) => {
      const n = handed.length
      const c = gatewayCall(name, args, 30_000)
      await waitFor(() => handed.length === n + 1, 20_000, `${name} at the companion`)
      expect(handed[n]!.payload.name).toBe(name)
      await request('gateway-result', { relayId: handed[n]!.relayId, ...answer })
      const said = await c.answer
      c.close()
      return said
    }
    expect(await relayed('task_get', { id: TASK_A }, { result: { task: { id: TASK_A, title: 'Ship the marina site', pinned: true } } })).toMatchObject({ ok: true, result: { task: { pinned: true } } })
    expect(await relayed('task_get_bulk', { ids: [TASK_A] }, { result: { count: 1, tasks: [{ id: TASK_A, pinned: true }] } })).toMatchObject({ ok: true, result: { tasks: [{ pinned: true }] } })
    // A write held here is in none of its answers: laid over a task's, said beside another's.
    const wrote = gatewayCall('task_update', { id: TASK_A, title: 'Ship the marina site, soon' }, 30_000)
    expect(await wrote.answer).toMatchObject({ ok: true })
    wrote.close()
    expect(await relayed('task_get', { id: TASK_A }, { result: { task: { id: TASK_A, title: 'Ship the marina site', pinned: true } } })).toMatchObject({ ok: true, result: { task: { title: 'Ship the marina site, soon', pinned: true, queued_offline: true } } })
    expect(await relayed('org_get', {}, { result: { nodes: [] } })).toMatchObject({ ok: true, result: { not_in_this_answer: expect.stringContaining(TASK_A) } })
    // The companion refuses one the slice has: answered here. One the slice lacks: the companion's own words.
    expect(await relayed('task_get', { id: TASK_A }, { error: 'not now', errorCode: 'internal' })).toMatchObject({ ok: true, result: { offline: true } })
    expect(await relayed('task_get', { id: 'mnowhere-0009' }, { error: 'No such task', errorCode: 'internal', api: { status: 404, code: 'not_found' } })).toMatchObject({ ok: false, error: { message: 'No such task' } })
    const asked = handed.length
    await macWakes()

    // An older companion, or the switch off: the slice alone, and the companion is not asked.
    await macSleepsAndCompanionLeads({})
    const old = gatewayCall('task_list', {}, 30_000)
    expect(await old.answer).toMatchObject({ ok: true, result: { offline: true, scope: 'this-host' } })
    old.close()
    const oldOne = gatewayCall('task_get', { id: TASK_A }, 30_000)
    expect(await oldOne.answer).toMatchObject({ ok: true, result: { offline: true } })
    oldOne.close()
    expect(handed).toHaveLength(asked)
    await macWakes()
    await macAnswersWhatItHolds()
  }, 150_000)

  it('a task write of this machine is the companion\'s when it is this machine\'s own Walnut server; what was held before goes there too', async () => {
    const cfgFile = path.join(base, 'primary.json')
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, drains: ['task-fields', 'held-op', 'held-close', 'held-own-task'] }))
    // The Mac says what it drains as it takes the lead back.
    await macSleepsAndCompanionLeads({})
    await macWakes()

    const at = (n: number, name: string) => waitFor(() => handed[n]?.payload?.name === name || handed[n]?.capability === name ? handed[n] : null, 20_000, `${name} at the companion`)
    const say = (f: Record<string, any>, answer: Record<string, unknown>) => request('gateway-result', { relayId: f.relayId, ...answer })
    /** What this process still holds of the task, as its own answer shows it. */
    const heldHere = async (): Promise<Record<string, unknown> | undefined> => {
      const n = handed.length
      const c = gatewayCall('task_get', { id: TASK_A }, 30_000)
      await say(await at(n, 'task_get'), { result: { task: { id: TASK_A, title: 'the companion\'s' } } })
      const r = await c.answer as any
      c.close()
      return r.result.task.queued_offline ? r.result.task : undefined
    }

    // Nobody leads yet: kept here. Once the companion leads, it is handed over with its time, and only then is it gone here.
    primary!.kill('SIGSTOP')
    await waitFor(async () => ((await request('leader.witness', {})) as any).walnuts?.[0]?.primaryHeardAgoMs > BEAT * 5, 20_000, 'the Mac to be quiet')
    const first = gatewayCall('task_update', { id: TASK_A, phase: 'NEED_ACTION' }, 30_000)
    expect(await first.answer).toMatchObject({ ok: true, result: { queued: true } })
    first.close()
    let n = handed.length
    const claimed = macSleepsAndCompanionLeads({ ownServer: true })
    const over = await at(n, 'own.taskWrites')
    await claimed
    expect(over.payload.writes).toMatchObject([{ op: 'task_update', taskId: TASK_A, sid: A, fields: { phase: { value: 'NEED_ACTION', at: expect.any(Number) } } }])
    // A later write waits behind it.
    n = handed.length
    const back = gatewayCall('task_update', { id: TASK_A, phase: 'IN_PROGRESS' }, 30_000)
    // A later call answered here says the earlier one was read; it still waits.
    const open = gatewayCall('open_items', {}, 30_000)
    await open.answer
    open.close()
    expect(handed).toHaveLength(n)
    await say(over, { result: { taken: [over.payload.writes[0].seq] } })
    await say(await at(n, 'task_update'), { result: { task: { id: TASK_A, phase: 'IN_PROGRESS' }, viaLeader: true } })
    expect(await back.answer).toMatchObject({ ok: true, result: { viaLeader: true } })
    back.close()
    expect(await heldHere()).toBeUndefined()

    // What works here is what that companion says it answers, with what this machine answers itself; an older one says nothing.
    for (const [said, want] of [
      [{ result: { answers: ['task_watch'], held: ['usage_watch'], needsPrimary: ['task_start'] } }, { answersHere: expect.arrayContaining(['task_watch', 'task_send']), heldForLeader: ['usage_watch'], needsLeader: ['task_start'] }],
      [{ error: 'not here', errorCode: 'hub_unreachable' }, { answersHere: expect.arrayContaining(['task_send']), outcome: expect.stringContaining('it takes more') }],
    ] as const) {
      n = handed.length
      const status = gatewayCall('walnut_status', {}, 30_000)
      await say(await at(n, 'own.answers'), said)
      expect(await status.answer).toMatchObject({ ok: true, result: { mode: 'COMPANION_LEADS', ...want } })
      status.close()
    }

    // Its refusal of the change is the answer: nothing is kept here beside it.
    n = handed.length
    const refused = gatewayCall('task_update', { id: TASK_A, title: '' }, 30_000)
    await say(await at(n, 'task_update'), { error: 'title is empty', errorCode: 'internal', api: { status: 400, code: 'bad_request' } })
    expect(await refused.answer).toMatchObject({ ok: false, error: { message: 'title is empty' } })
    refused.close()
    expect(await heldHere()).toBeUndefined()

    // No answer: it may have been made, so it is not kept here (nor when the same call comes again, below).
    n = handed.length
    const callId = 'oc-lost-write-0001'
    const lost = gatewayCall('task_update', { id: TASK_A, priority: 'important' }, 30_000, callId)
    await at(n, 'task_update')
    expect(await lost.answer).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    lost.close()
    expect(await heldHere()).toBeUndefined()

    // It took nothing: kept here, as while nobody leads.
    n = handed.length
    const left = gatewayCall('task_update', { id: TASK_A, summary: 'Two pages left' }, 30_000)
    await say(await at(n, 'task_update'), { error: 'not here', errorCode: 'hub_unreachable' })
    expect(await left.answer).toMatchObject({ ok: true, result: { queued: true } })
    left.close()
    expect(await heldHere()).toMatchObject({ summary: 'Two pages left' })

    // Its own close goes nowhere but the server.
    n = handed.length
    const close = gatewayCall('task_complete', { id: TASK_A }, 30_000)
    expect(await close.answer).toMatchObject({ ok: true, result: { held: true, completed: false } })
    close.close()
    expect(handed.slice(n).filter((f) => f.payload?.name === 'task_complete')).toEqual([])
    await macWakes()

    // The lost call again while nobody leads: told that it may have been made, and not written here either.
    primary!.kill('SIGSTOP')
    await waitFor(async () => ((await request('leader.witness', {})) as any).walnuts?.[0]?.primaryHeardAgoMs > BEAT * 5, 20_000, 'the Mac to be quiet')
    const again = gatewayCall('task_update', { id: TASK_A, priority: 'important' }, 30_000, callId)
    expect(await again.answer).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringContaining('may have been made') } })
    again.close()
    const now = gatewayCall('task_get', { id: TASK_A }, 30_000)
    expect((await now.answer as any).result.task.priority).toBeUndefined()
    now.close()
    // Nobody took the lead meanwhile, so the Mac has none to take back.
    primary!.kill('SIGCONT')
  }, 150_000)

  it('what the companion that leads says it takes nothing of is held or refused at once, whatever its claim says; one that does not lead yet is waited for', async () => {
    for (const claim of [{}, { ownServer: true }]) {
      await macSleepsAndCompanionLeads(claim)
      const none = async (name: string, args: Record<string, unknown>, why: string) => {
        const n = handed.length
        const c = gatewayCall(name, args, 90_000)
        const f = await waitFor(() => handed.slice(n).find((x) => x.payload?.name === name), 20_000, `${name} at the companion`)
        await request('gateway-result', { relayId: f.relayId, error: 'it needs the Walnut server', errorCode: 'hub_unreachable', detail: { why } })
        // The caller's own 90 s are not waited out: the answer comes while the companion still leads and the Mac still sleeps.
        const r = await Promise.race([c.answer, sleep(10_000).then(() => 'still waiting' as const)])
        c.close()
        return r
      }
      expect(await none('thread_update', { id: 'th-0123456789ab', reply: 'The line holds.' }, 'op')).toMatchObject({ ok: true, result: { held: true } })
      expect(await none('task_note_write', { id: TASK_A, content: 'Stakes are cut.', mode: 'append' }, 'own_machine')).toMatchObject({ ok: true, result: { held: true } })
      expect(await none('task_send', { to: 'mfaraway-0001', text: 'Check the joint', expect_reply: false }, 'target_on_primary')).toMatchObject({ ok: true, result: { held: true } })
      expect(await none('task_get', { id: 'mkeptonm-0001' }, 'own_machine')).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
      await macWakes()
    }
    await macSleepsAndCompanionLeads({})
    const n = handed.length
    const early = gatewayCall('thread_list', {}, 30_000)
    await waitFor(() => handed.length === n + 1, 20_000, 'the first ask')
    await request('gateway-result', { relayId: handed[n]!.relayId, error: 'retry in a minute', errorCode: 'hub_unreachable', detail: { why: 'not_leading' } })
    // Not answered with that: it waits, and goes to the Mac once it is back.
    const before = atPrimary('thread_list').length
    await macWakes()
    await waitFor(() => atPrimary('thread_list').length > before, 20_000, 'the call at the Mac')
    expect(early.answered()).toBe(false)
    early.close()
    await macAnswersWhatItHolds()
  }, 150_000)

  it('a message whose target is out of reach for a moment is asked again and delivered; one still out of reach at the end is held', async () => {
    for (const claim of [{}, { ownServer: true }]) {
      await macSleepsAndCompanionLeads(claim)
      const asks = (text: string) => handed.filter((x) => x.payload?.name === 'task_send' && x.payload.args?.text === text)
      const refuse = (f: Record<string, any>, why: string) => request('gateway-result', { relayId: f.relayId, error: 'not right now', errorCode: 'hub_unreachable', detail: { why } })
      const send = (text: string, waitMs: number) => gatewayCall('task_send', { to: 'mfaraway-0001', text, expect_reply: false }, waitMs)
      const text = `Check the joint ${Object.keys(claim).length}`
      const c = send(text, 90_000)
      const whys = ['target_lead_lost', 'target_host_judged', 'target_host_unreachable']
      for (const [i, why] of whys.entries()) {
        await refuse(await waitFor(() => asks(text)[i], 20_000, `ask ${i + 1} at the companion`), why)
        expect(c.answered(), why).toBe(false)
      }
      const last = await waitFor(() => asks(text)[whys.length], 20_000, 'the ask that is taken')
      // Every ask is the same call, so a message that did land is written once.
      expect(last.payload.callId).toBe(asks(text)[0]!.payload.callId)
      await request('gateway-result', { relayId: last.relayId, result: { delivered: true, viaLeader: true } })
      expect(await c.answer).toMatchObject({ ok: true, result: { delivered: true, viaLeader: true } })
      c.close()

      const never = `Look at the hinge ${Object.keys(claim).length}`
      const n = send(never, 12_000)
      let refused = 0
      while (!n.answered()) {
        const f = await waitFor(() => asks(never)[refused] ?? (n.answered() ? { relayId: 0 } : undefined), 20_000, 'the next ask or the answer')
        if (!f.relayId) break
        refused++
        await refuse(f, 'target_host_unreachable')
      }
      expect(refused).toBeGreaterThan(1)
      expect(await n.answer).toMatchObject({ ok: true, result: { held: true } })
      n.close()
      await macWakes()
    }
  }, 150_000)

  it('the table names what this test moved, and nothing else', () => {
    expect(Object.keys(MOVES_WITH_THE_LEAD)).toEqual(['approval_wait'])
  })
})
