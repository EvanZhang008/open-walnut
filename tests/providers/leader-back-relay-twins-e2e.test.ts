/**
 * The leader takes the lead back from the cloud companion over its link from before its sleep, which
 * then says nothing more, and a new link of the same server run comes up: every write waiting for the
 * leader goes to it at once and is answered once, on the REAL process manager
 * (daemon-standalone.ts under bun).
 *
 * 2026-12-17 03:09Z, on a host while the Mac slept: a task_send waited for the Mac, which took the
 * lead back 16 s before the call's end; the call went only 8 s before its end (the waiting call's
 * own timer, GATEWAY_MIN_RELAY_MS), on the Mac's link from before its sleep, which had stalled. A new
 * link of the same Mac run came up 3 s later and was not used (a relay went again only when its link
 * closed). The caller heard hub_timeout; the Mac delivered the message 8.6 s later and its answer was
 * lost on the dead link. A thread_update the same night had the same shape. Now:
 *   - the claim that takes the lead back wakes the calls waiting for the leader (leader-core.ts
 *     onPrimaryLeads), so each goes at once;
 *   - a relay in flight on a link that said nothing since it went goes again on a link of the same
 *     run that was heard since (relay-link-core.ts relayMovesOffSilentLink), and the leader runs it
 *     once by its relay id whatever link it comes on (core/peers/gateway-answer.ts, proven on the
 *     server's side by daemon-connection-gateway-resend.test.ts "a resend on another connection").
 *
 *   leader (this process): link A ══╗
 *                          link B ══╬══► process manager (standalone, bun) ◄── `walnut` calls (gateway socket)
 *   companion (this process) ═══════╝ bridge (the process manager dials it)
 *
 * Every write op of the registry goes through it (a core op not tagged readonly: what a relay may
 * send again only to the same server run, gateway-core.ts relayMayResendTo), so a new write joins by
 * itself. The calls come from outside any session (the `external` caller, which needs no session
 * here) and the companion's link is down once it leads: such a call waits for the leader in the same
 * waitForPrimary as a session's call the companion could not take, which is what the field call did.
 * Every order is read off an event (a frame a link got, a line of the process manager's log, an
 * answer on a caller's socket), never off elapsed time.
 *
 * Hygiene: every dir is a temp dir (HOME too); the process manager is stopped by the pid it wrote
 * into its own dir.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import '../../src/ops/index.js'
import { getOpOwner, opNames } from '../../src/ops/registry.js'
import { GATEWAY_MIN_RELAY_MS, GATEWAY_WAIT_MAX_MS, relayMayResendTo, type GatewayResponse } from '../../src/providers/gateway-core.js'
import { testBun } from '../helpers/bun-runtime.js'
import { guardedPath } from '../setup/exec-guard.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HOME = '/fixture/walnut-home'
const WALNUT = 'wleadback0001'
const RUN = 'run-marina-0001'
/** The takeover window: the companion may lead once the leader was not heard this long. */
const T = 1_500
/**
 * Each call's wait, the longest a CLI may give (GATEWAY_WAIT_MAX_MS), and so each relay attempt's: the
 * wrong paths outlast the test. Before the fix a waiting call went only 8 s before its end (172 s in),
 * and a relay left on the silent link went again only at its attempt's end, the call's end here.
 */
const CALL_WAIT_MS = GATEWAY_WAIT_MAX_MS
/** Well inside the test's time and far inside CALL_WAIT_MS - GATEWAY_MIN_RELAY_MS: only the right path ends a wait this soon. */
const RIGHT_PATH_MS = 30_000

const BUN: string | undefined = testBun()

/** Every core op that may change something: the relay's write class (a read may go to any run). */
const WRITE_OPS = opNames({ readonly: false }).filter((name) => getOpOwner(name) === 'core')
const READ_OPS = opNames({ readonly: true }).filter((name) => getOpOwner(name) === 'core')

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
let port = 0
let daemonPid = 0
let daemonProc: ChildProcess | null = null
let wss: WebSocketServer | null = null
let bridge: WebSocket | null = null
const replies = new Map<number, (m: Record<string, unknown>) => void>()
let nextId = 10_000
const opened: WebSocket[] = []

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
      if (typeof f.id === 'number' && replies.has(f.id)) { const r = replies.get(f.id)!; replies.delete(f.id); r(f) }
    })
    ws.on('close', () => { if (bridge === ws) bridge = null })
  })
  return (wss.address() as net.AddressInfo).port
}

/** The process manager's log records whose message is `msg` (written in batches: wait for a line). */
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

/** What the leader's server run did with the relays it was sent, on any of its links. */
interface Seen { relayId: number; instanceId: string; op: string; at: number; link: string }
const seen: Seen[] = []
/** The leader's own dedupe, as gateway-answer.ts keeps it: one run of a relay per (daemon instance, relay id). */
const ran = new Map<string, Record<string, unknown>>()
const runs: Array<{ op: string; relayId: number }> = []

/**
 * A link of the leader's server run, as a Walnut server opens it: hello naming the run (and its
 * read-only ops, that it binds, that it keeps run ids), then leader.configure. `answers` false: the
 * link says nothing at all from then on (no frame, no pong), as a link left from before a sleep does.
 */
interface LeaderLink {
  held: Seen[]
  /** What the process manager said to each answer this link sent. */
  acks: Array<Promise<Record<string, unknown>>>
  answers: (on: boolean) => void
  cmd: (body: Record<string, unknown>) => Promise<Record<string, unknown>>
}
async function leaderLink(name: string): Promise<LeaderLink> {
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    // No automatic pong: a silent link answers no keepalive either.
    const w = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: false })
    w.once('open', () => resolve(w))
    w.once('error', reject)
  })
  opened.push(ws)
  let speaking = true
  let cmdId = 1
  const pending = new Map<number, (m: Record<string, unknown>) => void>()
  const held: Seen[] = []
  const acks: Array<Promise<Record<string, unknown>>> = []
  const cmd = (body: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = cmdId++
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`${name}: ${String(body.cmd)} timed out`)) }, 15_000)
    pending.set(id, (m) => { clearTimeout(t); resolve(m) })
    ws.send(JSON.stringify({ id, ...body }))
  })
  const answer = (s: Seen) => {
    const key = `${s.instanceId}:${s.relayId}`
    let result = ran.get(key)
    if (!result) { result = { op: s.op, ranOn: s.link }; ran.set(key, result); runs.push({ op: s.op, relayId: s.relayId }) }
    acks.push(cmd({ cmd: 'gateway-result', relayId: s.relayId, result }))
  }
  ws.on('message', (d: Buffer) => {
    let m: Record<string, any>
    try { m = JSON.parse(d.toString()) } catch { return }
    if (typeof m.id === 'number' && pending.has(m.id)) { const f = pending.get(m.id)!; pending.delete(m.id); f(m); return }
    if (m.ev !== 'gateway-request') return
    const s: Seen = { relayId: m.relayId, instanceId: m.instanceId, op: m.payload?.name, at: Date.now(), link: name }
    seen.push(s)
    if (speaking) answer(s)
    else held.push(s)
  })
  expect(await cmd({ cmd: 'hello', run: RUN, readOps: READ_OPS, binds: true, resendIds: true })).toMatchObject({ ok: true })
  expect(await cmd({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true })).toMatchObject({ ok: true })
  return {
    held, acks, cmd,
    answers: (on) => {
      speaking = on
      if (on) for (const s of held.splice(0)) answer(s)
    },
  }
}

interface OpenCall { op: string; answer: Promise<GatewayResponse>; answered: () => boolean; lines: () => number; close: () => void }

/** A `walnut` call from outside any session, one line on the gateway socket, kept open after its answer. */
function gatewayCall(op: string): OpenCall {
  const s = net.connect(path.join(dir, 'agent-gateway.sock'))
  let buf = ''
  let done = false
  const answer = new Promise<GatewayResponse>((resolve, reject) => {
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: 'external', args: { name: op, args: {} }, waitMs: CALL_WAIT_MS }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1 && !done) { done = true; resolve(JSON.parse(buf.slice(0, nl)) as GatewayResponse) }
    })
    s.on('error', (e) => { if (!done) reject(e) })
  })
  return { op, answer, answered: () => done, lines: () => buf.split('\n').filter(Boolean).length, close: () => s.destroy() }
}

describe.skipIf(!BUN)('the leader takes the lead back over a link that then goes silent, and a new link comes up (real process manager)', () => {
  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wlb-'))
    const cport = await startCompanion()
    dir = path.join(base, 'de')
    fs.mkdirSync(dir)
    const home = path.join(base, 'home')
    fs.mkdirSync(home)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      PATH: guardedPath([], process.env.PATH ?? '/usr/bin:/bin'),
      WALNUT_DAEMON_DIR: dir,
      WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
      WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
      WALNUT_GATEWAY_TIMEOUT_MS: String(CALL_WAIT_MS),
      WALNUT_LEADER_TAKEOVER_MS: String(T),
      // A beat longer than the test: no keepalive marks link A silent (which would wake the calls by itself).
      WALNUT_TRUSTED_CLIENT_BEAT_MS: '120000',
    }
    delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
    daemonProc = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
    if (process.env.DEBUG_DAEMON) daemonProc.stderr?.on('data', (b) => process.stderr.write('[pm] ' + b.toString()))
    const portFile = path.join(dir, 'daemon.port')
    await waitFor(() => fs.existsSync(portFile) && fs.existsSync(path.join(dir, 'agent-gateway.sock')) && fs.existsSync(path.join(dir, 'daemon.pid')), 60_000, 'the process manager')
    port = parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10)
    daemonPid = parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10)
    // The process manager dials the companion's bridge (set up on a socket of its own, closed after).
    const setup = new WebSocket(`ws://127.0.0.1:${port}`)
    await new Promise<void>((resolve, reject) => { setup.once('open', () => resolve()); setup.once('error', reject) })
    const bridged = await new Promise<Record<string, unknown>>((resolve) => {
      setup.on('message', (d: Buffer) => { const m = JSON.parse(d.toString()); if (m.id === 1) resolve(m) })
      setup.send(JSON.stringify({ id: 1, cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${cport}/bridge`, token: 't', hostAlias: 'devbox' }))
    })
    expect(bridged.ok, JSON.stringify(bridged)).toBe(true)
    setup.close()
    await waitFor(() => bridge !== null, 20_000, 'the bridge')
  }, 120_000)

  afterAll(async () => {
    for (const ws of opened) { try { ws.terminate() } catch { /* closed */ } }
    if (daemonPid > 1) { try { process.kill(daemonPid, 'SIGTERM') } catch { /* gone */ } }
    try { daemonProc?.kill('SIGTERM') } catch { /* gone */ }
    for (const c of wss?.clients ?? []) c.terminate()
    await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()))
    if (base) fs.rmSync(base, { recursive: true, force: true })
  }, 60_000)

  it('the write list is the registry\'s, the field ops among them, each one a relay only its own server run may take again', () => {
    for (const op of ['task_send', 'task_update', 'task_create', 'thread_update']) expect(WRITE_OPS).toContain(op)
    expect(relayMayResendTo({ run: RUN, readable: false }, RUN)).toBe(true)
    expect(relayMayResendTo({ run: RUN, readable: false }, 'run-next')).toBe(false)
  })

  it('every write waiting for the leader goes the moment it takes the lead back, moves off its silent link to the new one, and is answered once', async () => {
    // The leader's link A, bound; then it says nothing while the companion takes the lead.
    const a = await leaderLink('A')
    const granted = await waitFor(async () => {
      const r = await request('leader.claim', { walnutId: WALNUT, epoch: 2 })
      return r.ok === true ? r : null
    }, 30_000, 'the companion to lead')
    expect(granted).toMatchObject({ epoch: 2, holder: 'backup' })
    // The companion's link goes down (and stays down): nothing takes the calls but the leader, so they wait for it.
    const companionGone = new Promise<void>((r) => wss!.close(() => r()))
    for (const c of wss!.clients) c.terminate()
    await companionGone
    wss = null
    await waitFor(() => logged('bridge: disconnected — redialing').length > 0, 20_000, 'the bridge to drop')

    const before = logged('gateway: external caller (no session env)').length
    const calls = WRITE_OPS.map((op) => gatewayCall(op))
    await waitFor(() => logged('gateway: external caller (no session env)').length >= before + calls.length, 30_000, 'every call to reach the process manager')
    expect(seen).toEqual([])

    // The leader takes the lead back over link A, which says nothing more after that answer. Every
    // waiting call goes on that claim (the wake names them all), not at its own wait's end.
    expect(RIGHT_PATH_MS).toBeLessThan(CALL_WAIT_MS - GATEWAY_MIN_RELAY_MS)
    a.answers(false)
    expect(await a.cmd({ cmd: 'leader.claim', home: HOME })).toMatchObject({ ok: true, holder: 'primary' })
    await waitFor(() => WRITE_OPS.every((op) => a.held.some((s) => s.op === op)), RIGHT_PATH_MS, 'every call on link A, sent on the claim')
    const woke = await waitFor(() => logged('gateway: the primary leads again; the calls waiting for it go now')[0], 10_000, 'the wake in the log')
    expect(woke.waiting).toBeGreaterThanOrEqual(calls.length)

    // A new link B of the same server run comes up while A stays open and silent.
    await leaderLink('B')
    // Moved at once: the attempt on A would end only with the call (CALL_WAIT_MS).
    await waitFor(() => calls.every((c) => c.answered()), RIGHT_PATH_MS, 'every call answered')
    const answers = await Promise.all(calls.map((c) => c.answer))
    answers.forEach((r, i) => expect(r, WRITE_OPS[i]).toEqual({ ok: true, result: { op: WRITE_OPS[i], ranOn: 'B' } }))
    await waitFor(() => logged('gateway: a relay leaves a link silent since it went for one that answers').length >= calls.length, 20_000, 'the moves in the log')

    // Link A speaks again: its late answers are the same runs (the leader's dedupe), and each finds its call answered.
    const early = a.acks.length
    a.answers(true)
    const late = await Promise.all(a.acks.slice(early))
    expect(late).toHaveLength(calls.length)
    for (const r of late) expect(r).toMatchObject({ ok: true, stale: true })
    for (const op of WRITE_OPS) {
      // One relay per call, run once on the leader.
      expect(new Set(seen.filter((s) => s.op === op).map((s) => s.relayId)).size, op).toBe(1)
      expect(runs.filter((r) => r.op === op), op).toHaveLength(1)
    }
    expect(logged('gateway: primary timed out')).toEqual([])
    for (const c of calls) {
      expect(c.lines(), c.op).toBe(1)
      c.close()
    }
  }, 120_000)
})
