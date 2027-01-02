/**
 * A task the cloud companion made for a host while the Mac is away is never a phantom on that host
 * (2026-12-02: a session's task_create was refused by its host's own Walnut server, made by the
 * companion, and then answered "no such task" by that same host server to task_get and task_start).
 *
 *   test as the Mac ==trusted WS (no auto pong)==> daemon (REAL standalone process) <==bridge== companion
 *                                                    ^ follower WS                   (this process: the REAL
 *   this host's Walnut server: the REAL local calls  |                                backup leader and gateway,
 *   (replica/local-calls.ts), the REAL op registry,  |                                its replica a small store)
 *   the REAL away routes on this host's task copy    |
 *   (away-reads.ts, away-writes.ts, away-starts.ts) -+
 *   a mock session on the daemon, its calls on the agent-gateway socket
 *
 * The Mac falls silent and the companion leads. The session's create carries a field this host cannot
 * keep (an idempotency key, as on 2026-12-02), so the host refuses it and the companion makes it. Then the session, on that host:
 *   - task_get by id, and task_get_bulk naming it: the companion's row (old code: "not found" here)
 *   - task_update of it, then task_get: the edit (old code: "not found")
 *   - task_start of it: a definite refusal naming the task and when it can start (old code: "not found")
 *   - task_start of a task this host holds and refuses for a reason of its own: that reason, end to
 *     end (the companion takes nothing it did not make itself)
 *   - task_start of an id nobody holds: this host's words, which never claim the task exists
 *   - a bulk read naming a task this host holds and the companion's: the held row as it is, the other
 *     row saying where it may be
 *   - task_list: this host's copy, with the note that what the companion made is not listed yet
 * And with the Mac away and no companion leading, the host says the same of a task it lacks: never that it does not exist.
 *
 * Hygiene: every dir is a temp dir (short: socket paths); each daemon is stopped by the pid it wrote
 * into its own dir, the fake host server and the mock session by the pids they logged.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-made-task'))

import express from 'express'
import { createBackupLeader } from '../../src/core/leader/backup-leader.js'
import { createBackupGateway } from '../../src/core/leader/backup-gateway.js'
import { BUN, cleanupFollowerTwins, cmd, connectWs, gatewayCall, linkFollower, spawnFollowerTwin, startMockSession, waitFor } from '../helpers/follower-twin-rig.js'

const HOME = '/fixture/marina-home'
const WALNUT = 'wmarinamade01'
const SID = 'eeeeeeee-5555-4555-8555-555555555555'
const ALIAS = 'madebox'
/** The takeover window, and the daemon's keepalive beat. */
const T = 4_000
const BEAT = 1_000

let base = ''
const started: number[] = []

// ── The companion: a /bridge server with the real backup leader and gateway over its replica ──
let wss: WebSocketServer | null = null
let tickTimer: ReturnType<typeof setInterval> | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
const conns = new Map<string, WebSocket>()
const pendingReplies = new Map<number, (m: Record<string, unknown>) => void>()
let nextId = 20_000
let macAwake = true
/** The companion's replica: the tasks it holds, its own creates and edits included (task-replica-store.ts holds them). */
const companionTasks = new Map<string, Record<string, unknown>>()
/** The creates the companion made while it leads, not taken by the Mac yet (its journal). */
const madeByCompanion = new Set<string>()
const companionAsked: string[] = []

function request(host: string, c: string, params: Record<string, unknown>, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const ws = conns.get(host)
  if (!ws) return Promise.reject(new Error(`no bridge to ${host}`))
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingReplies.delete(id); reject(new Error(`bridge request timed out: ${c} -> ${host}`)) }, timeoutMs)
    pendingReplies.set(id, (m) => { clearTimeout(timer); resolve(m) })
    ws.send(JSON.stringify({ id, cmd: c, ...params }))
  })
}

const leader = createBackupLeader({ now: () => Date.now(), takeoverMs: T, hosts: () => [...conns.keys()], request, stateFile: null })
const notFound = (id: unknown) => ({ ok: false, message: `Walnut API error (not_found): Task ${String(id)} not found`, status: 404, code: 'not_found' })
const gateway = createBackupGateway({
  leader,
  request,
  sessions: async () => [],
  madeWhileAway: async (id) => madeByCompanion.has(id),
  findTask: async (ref) => {
    const hits = [...companionTasks.values()].filter((t) => String(t.id).startsWith(ref))
    if (hits.length > 1) return { ambiguous: hits.length }
    return hits[0] ? { id: String(hits[0].id), title: String(hits[0].title) } : null
  },
  // The companion's op registry on its replica, for the ops this suite calls.
  executeOp: async (name, args) => {
    if (name === 'task_create') {
      const id = `mcomp${String(companionTasks.size + 1).padStart(3, '0')}-0001aa22bb33cc44`
      companionTasks.set(id, { id, title: args.title, phase: 'TODO', project: 'Acme', tags: [] })
      madeByCompanion.add(id)
      return { ok: true, result: { id, title: args.title, task: companionTasks.get(id), outcome: `Task ${id} was created, but it did not start.` } }
    }
    if (name === 'task_get') {
      const t = companionTasks.get(String(args.id))
      return t ? { ok: true, result: { id: t.id, title: t.title, phase: t.phase, task: { ...t } } } : notFound(args.id)
    }
    if (name === 'task_get_bulk') {
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : []
      return { ok: true, result: { tasks: ids.map((id) => companionTasks.get(id) ?? { id, error: 'not found' }) } }
    }
    if (name === 'task_update') {
      const t = companionTasks.get(String(args.id))
      if (!t) return notFound(args.id)
      if (Array.isArray(args.tags)) t.tags = args.tags
      return { ok: true, result: { id: t.id, task: { ...t } } }
    }
    return { ok: false, message: `${name} is not part of this suite` }
  },
})

async function startCompanion(): Promise<number> {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((r) => wss!.on('listening', () => r()))
  wss.on('connection', (ws) => {
    let alias = ''
    ws.on('message', (d) => {
      let f: Record<string, unknown>
      try { f = JSON.parse(String(d)) } catch { return }
      if (f.ev === 'hello') { alias = String(f.hostAlias); conns.set(alias, ws); return }
      if (f.ev === 'bridge-ping') { try { ws.send(JSON.stringify({ id: nextId++, cmd: 'ping', ackSeq: f.seq })) } catch { /* closed */ } return }
      if (f.ev === 'gateway-request') {
        companionAsked.push(String((f.payload as { name?: unknown } | undefined)?.name ?? ''))
        void gateway.handle(alias, f)
        return
      }
      if (typeof f.id === 'number' && pendingReplies.has(f.id)) { const r = pendingReplies.get(f.id)!; pendingReplies.delete(f.id); r(f) }
    })
    ws.on('close', () => { if (conns.get(alias) === ws) conns.delete(alias) })
  })
  tickTimer = setInterval(() => { void leader.tick() }, 250)
  return (wss.address() as net.AddressInfo).port
}

// ── This host's Walnut server: the real away routes over its task copy, answering its local calls ──
let hostServer: http.Server | null = null
let callerTask = ''
const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

async function startHostServer(): Promise<void> {
  const tm = await import('../../src/core/task-manager.js')
  // The Mac's copy as this host holds it: the caller's own task, nothing the companion makes later.
  callerTask = (await tm.addTask({ title: 'Ship the venue import', project: 'Acme' })).task.id
  Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
  ;(await import('../../src/core/server-role.js'))._resetServerRoleForTesting()
  const [{ awayReads }, { awayWrites }, { wireAwayStarts }, { companionMakesTasks, copyHoldsTask, copyMayLackTasks, copyMissing }, { createWritePort }, { errorHandler, notFoundHandler }] = await Promise.all([
    import('../../src/replica/away-reads.js'), import('../../src/replica/away-writes.js'), import('../../src/replica/away-starts.js'),
    import('../../src/replica/row-source.js'), import('../../src/replica/write-port.js'), import('../../src/web/middleware/error-handler.js'),
  ])
  const shown = async (id: string) => { try { const t = await tm.getTask(id); return t.id === id ? t as never : null } catch { return null } }
  // Nothing is in this host's journal: no write of this suite is one the host keeps.
  const overlay = {
    refresh: async () => {}, task: (_id: string, row: unknown) => row, taskForReaders: (_id: string, row: unknown) => row,
    createdTaskIds: () => [], entries: () => [], boardRecords: () => [], markOf: () => null, createPending: () => false,
  }
  const port = createWritePort({ task: shown, missing: copyMissing, board: async () => null, noteWritten: () => {} })
  const actor = { kind: 'session' as const, sid: SID }
  const app = express()
  // What the dispatcher does for this host's own call (dispatch.ts answerAway 'local-call').
  app.use((req, res, next) => {
    res.setHeader('x-walnut-answered-via', 'replica')
    if (req.method !== 'GET') {
      (req as unknown as { replicaWrite: unknown }).replicaWrite = {
        opId: `op-${Date.now()}`, away: 'host-write', raw: Buffer.from(''),
        submit: async () => ({ kind: 'refused', code: 'unexpected', message: 'this suite journals nothing on the host' }),
        call: async () => ({ kind: 'refused', code: 'unexpected', message: 'this suite starts nothing on the host' }),
      }
    }
    next()
  })
  app.use(express.json())
  app.use('/api', awayReads({ overlay: overlay as never, answeredAway: () => true, refreshWaitMs: 100, mayLackTasks: copyMayLackTasks, companionLeads: companionMakesTasks, holdsTask: copyHoldsTask }))
  // The production wiring of the starts (server.ts), over the away pieces as away-wiring.ts hands them on.
  app.use('/api', wireAwayStarts({
    away: { port, actorOf: () => actor, task: shown, missing: copyMissing, overlay },
    hostKey: ALIAS, started: () => {}, capabilities: () => ['follower-gateway-v1'],
    request: async () => ({ ok: true, sessions: [] }),
  }))
  app.use('/api', awayWrites({
    port, actorOf: () => actor, task: shown, missing: copyMissing, sessionHere: async () => false,
    tiers: async () => ({ pinned_tasks: [], focus_tasks: [], satellite_tasks: [], backlog_tasks: [], wait_tasks: [], custom_tier_tasks: {} }),
    revokeLocally: () => {}, log: () => {},
  }))
  app.use('/api/tasks', (await import('../../src/web/routes/tasks.js')).tasksRouter)
  app.use('/api/v1', (await import('../../src/web/routes/task-v1.js')).taskV1Router)
  app.use('/api', notFoundHandler)
  app.use(errorHandler)
  hostServer = http.createServer(app)
  await new Promise<void>((r) => hostServer!.listen(0, '127.0.0.1', () => r()))
  const { setSelfApiRoot } = await import('../../src/lib/self-api-root.js')
  setSelfApiRoot(`http://127.0.0.1:${(hostServer.address() as net.AddressInfo).port}`, { credential: true })
}

/** The follower link answers its daemon's gateway-request events with the real local calls. */
async function answerLocalCalls(follower: WebSocket): Promise<void> {
  const { createLocalCalls } = await import('../../src/replica/local-calls.js')
  const handle = createLocalCalls({
    request: (c, params) => cmd(follower, { cmd: c, ...params }),
    hostKey: ALIAS,
    capabilities: () => ['caller-proof-v1'],
    leaderAnswers: () => false,
  })
  follower.on('message', (data) => {
    let m: Record<string, unknown>
    try { m = JSON.parse(String(data)) } catch { return }
    if (m.ev === 'gateway-request') handle(m)
  })
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cmt-'))
})

afterAll(async () => {
  if (tickTimer) clearInterval(tickTimer)
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  for (const c of wss?.clients ?? []) c.terminate()
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()))
  await new Promise<void>((r) => (hostServer ? hostServer.close(() => r()) : r()))
  ;(await import('../../src/lib/self-api-root.js')).setSelfApiRoot(null)
  ;(await import('../../src/core/server-role.js'))._resetLeaderPresenceForTesting()
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k] }
  ;(await import('../../src/core/server-role.js'))._resetServerRoleForTesting()
  try { (await import('../../src/core/task-db.js')).closeDb() } catch { /* never opened */ }
  await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN)('standalone daemon: a task the cloud companion made while the Mac is away, called from its host', () => {
  it('is read, edited and refused a start with a clear answer through the companion; never "no such task" on the host', async () => {
    await startHostServer()
    const cport = await startCompanion()
    const d = await spawnFollowerTwin({ base, name: ALIAS, takeoverMs: T, beatMs: BEAT, started })
    const mac = await connectWs(d.port, false)
    let beat: ReturnType<typeof setInterval> | null = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, BEAT / 2)
    heartbeatTimer = setInterval(() => { if (macAwake) leader.noteHeartbeat({ walnutId: WALNUT, backup: true }) }, 300)
    const { setLeaderPresence } = await import('../../src/core/server-role.js')
    try {
      const s = await startMockSession({ base, name: ALIAS, d, mac, sid: SID, home: HOME, task: callerTask })
      expect(s.ok, JSON.stringify(s)).toBe(true)
      expect((await cmd(mac, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${cport}/bridge`, token: 't', hostAlias: ALIAS })).ok).toBe(true)
      await waitFor(() => conns.has(ALIAS), 20_000, 'the bridge')
      await cmd(mac, { cmd: 'host.slice', slice: { v: 1, home: HOME, hash: `h-${ALIAS}`, asOf: Date.now(), host: ALIAS, sessions: [{ sid: SID, taskId: callerTask, title: 'Ship it' }], tasks: [{ id: callerTask, title: 'Ship the venue import', phase: 'IN_PROGRESS', project: 'Acme' }], requests: [], boards: [], boardOf: {} } })
      expect((await cmd(mac, { cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true })).ok).toBe(true)
      const { follower, hello } = await linkFollower({ base, name: ALIAS, d, mac, home: HOME, walnutId: WALNUT, serverPort: 41_311 })
      expect(hello.ok, JSON.stringify(hello)).toBe(true)
      await answerLocalCalls(follower)

      // The Mac sleeps; the companion takes the lead, and this host's server sees it (front.ts presence).
      clearInterval(beat); beat = null
      macAwake = false
      await waitFor(() => leader.status().leading.some((l) => l.host === ALIAS), 6 * T, 'the companion to lead the host')
      setLeaderPresence(false, 'companion-leads')

      // The create carries a field this host does not keep (an idempotency key): refused here, made by the companion.
      const made = await gatewayCall(d, SID, 'task_create', { title: 'Review the double turn end', idempotency_key: 'review-turn-ends-1', message: 'Review it.' })
      expect(made.reply, JSON.stringify(made.reply)).toMatchObject({ ok: true, result: { viaLeader: true } })
      const id = String((made.reply as { result: { id: string } }).result.id)
      expect(companionTasks.has(id)).toBe(true)
      expect(companionAsked).toContain('task_create')

      // Read by id, and in a bulk read: the companion's row, never "not found" here.
      const read = await gatewayCall(d, SID, 'task_get', { id })
      expect(read.reply, JSON.stringify(read.reply)).toMatchObject({ ok: true, result: { id, viaLeader: true, task: { id, title: 'Review the double turn end' } } })
      const bulk = await gatewayCall(d, SID, 'task_get_bulk', { ids: [id] })
      expect(bulk.reply, JSON.stringify(bulk.reply)).toMatchObject({ ok: true, result: { viaLeader: true, tasks: [{ id, title: 'Review the double turn end' }] } })
      // A bulk read naming one this host holds too: answered here, row by row; the held row as it is.
      const mixed = await gatewayCall(d, SID, 'task_get_bulk', { ids: [callerTask, id] })
      expect(mixed.reply.ok, JSON.stringify(mixed.reply)).toBe(true)
      const rows = (mixed.reply as { result: { tasks: Array<Record<string, unknown>>; viaLeader?: unknown } }).result
      expect(rows.viaLeader).toBeUndefined()
      expect(rows.tasks.find((t) => t.id === callerTask)).toMatchObject({ id: callerTask, title: 'Ship the venue import' })
      expect(rows.tasks.find((t) => t.id === id)).toMatchObject({ id, error: 'not in this host\'s copy', code: 'needs_leader' })
      expect(String(rows.tasks.find((t) => t.id === id)?.note)).toContain('It may exist')

      // Edited while away, then read: the edit (the second member of the class).
      const edited = await gatewayCall(d, SID, 'task_update', { id, tags: ['review'] })
      expect(edited.reply, JSON.stringify(edited.reply)).toMatchObject({ ok: true, result: { viaLeader: true } })
      const again = await gatewayCall(d, SID, 'task_get', { id })
      expect(again.reply, JSON.stringify(again.reply)).toMatchObject({ ok: true, result: { task: { id, tags: ['review'] } } })

      // A start: refused with the task named and when it can start; nothing says it does not exist.
      const start = await gatewayCall(d, SID, 'task_start', { id })
      expect(start.reply.ok, JSON.stringify(start.reply)).toBe(false)
      const words = String((start.reply as { error?: { message?: string } }).error?.message ?? '')
      expect(words).toContain(`Task "Review the double turn end" (${id}) exists but did not start`)
      expect(words).toContain(`task_start '{"id":"${id}"}'`)
      expect(words).toContain('Do not create another task')
      expect(words).not.toMatch(/not found|no such task/i)

      // A task this host holds whose start it refuses for a reason of its own: that reason, end to end.
      const held = await gatewayCall(d, SID, 'task_start', { id: callerTask })
      expect(held.reply.ok, JSON.stringify(held.reply)).toBe(false)
      expect(held.reply, JSON.stringify(held.reply)).toMatchObject({ error: { code: 'needs_leader' } })
      expect(String((held.reply as { error?: { message?: string } }).error?.message)).toContain('was made on your Mac')
      expect(String((held.reply as { error?: { message?: string } }).error?.message)).not.toContain('exists but did not start')

      // An id nobody holds: this host's words, which never say the task exists.
      const nobody = await gatewayCall(d, SID, 'task_start', { id: 'mnobody0-0000aa22bb33cc44' })
      expect(nobody.reply.ok).toBe(false)
      const nobodyWords = String((nobody.reply as { error?: { message?: string } }).error?.message)
      expect(nobodyWords).toContain('not in this host\'s copy')
      expect(nobodyWords).not.toMatch(/exists/)

      // The host's own list: its copy, saying that what the companion made is not listed yet.
      const list = await gatewayCall(d, SID, 'task_list', { scope: 'all' })
      expect(list.reply, JSON.stringify(list.reply).slice(0, 600)).toMatchObject({ ok: true })
      expect(JSON.stringify(list.reply)).toContain('the cloud companion leads meanwhile')

      // Mac away, no companion leading: the same answer. Only with the Mac there does a task the copy lacks not exist.
      setLeaderPresence(false, 'mac-away')
      const { copyMissing } = await import('../../src/replica/row-source.js')
      expect(copyMissing(id)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'made_while_away' } } })
      setLeaderPresence(true, 'leader')
      expect(copyMissing(id)).toMatchObject({ status: 404 })
      follower.close()
    } finally {
      if (beat) clearInterval(beat)
      mac.close()
    }
  }, 240_000)
})
