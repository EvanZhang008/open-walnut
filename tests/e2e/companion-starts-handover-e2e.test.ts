/**
 * New work starts on the cloud companion's own machine while the Mac is away, and the Mac takes each start
 * over once when it is back, on real processes: this process is the Mac's server, the companion is a child
 * with the Mac's session runtime in it, the sessions are mock CLIs there. The link of the Mac is cut and
 * comes back, once with the machine's journal read first and once with the companion's.
 *
 * While it is away: a start from the phone's route and one from a session's own `task_create`, both in the
 * phone's list, one written to, one stopped, and the companion restarted between. When it is back: one task
 * and one session each, what the sessions wrote there is written once, and neither journal holds anything.
 *
 * And a task whose project runs on another machine, started for the companion's: while the restarted companion
 * does not lead its own machine yet, a session of that other machine (a stand-in link, devbox) asks for its
 * start too. It hears of the session there, and keeps no start, and the Mac, back and reading the companion's journal first, starts none.
 *
 * And tasks the Mac made itself, started there from the phone, one of them after the companion restarted: the Mac, back and not yet able to read that
 * machine's journal, starts none by itself; one the person starts here all the same keeps both sessions.
 *
 * And a start that never reached that machine before the companion went down (its link carries nothing for a moment):
 * it is made once, with its words, by the companion that restarted, or by the Mac when that is back first. And one the
 * companion pays is still on its way there when the Mac is back: the Mac waits for that machine's word, and starts none.
 *
 * And words for a task that runs, sent with `task_start` and cut off by a restart: no start, so nothing says "started".
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-starts-handover'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, listTasks, setProjectMetadata } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, listSessions } from '../../src/core/session-tracker.js'
import { drainStartQueue } from '../../src/core/sessions/start-queue.js'
import { startSessionId } from '../../src/replica/start-core.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'
import { getInstanceId } from '../../src/core/device-auth.js'
import { sendLeaderHeartbeat } from '../../src/core/leader/primary-leader.js'
import { tasksBehind } from '../../src/core/replication/copy-behind.js'
import { fakeLedHost, type FakeLedHost } from '../helpers/led-asks-host.js'
import type { WebSocket } from 'ws'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
let proxy: net.Server | null = null; let macAway = false
/** A door of the companion that stays shut for the Mac after its link is back: the other journal is read first. */
let shut = ''
/** `/bridge` is both the companion's journal and the link its task queue goes over. */
const COMPANION_DOOR = '/bridge', MACHINE_DOOR = '/daemon-tunnel'
/** The link of this machine's own process manager to the restarted companion comes later: until it does, the companion does not lead that machine again. */
let ownLinkLate = false
/** From a start (or a message) the companion sends that process manager on, what it says gets lost on the way; the link looks open. */
let ownLinkMute: '' | 'from a start on' | 'from a message on' | 'muted' = ''
/** While this file is there, a start on that machine waits before its process. */
const holdStart = () => path.join(base, 'hold-start')
const sockets = new Set<net.Socket>()
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
const macReturns = (without = '') => { shut = without; macAway = false }

const phone = async (method: string, p: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
  return { status: r.status, body: j }
}
/** One op as the session `sid` calls it, through its machine's own socket. */
const as = (sid: string, name: string, args: Record<string, unknown>, callId?: string): Promise<any> => new Promise((resolve, reject) => {
  const s = net.connect(path.join(replica.daemonDirOf(), 'agent-gateway.sock')); let buf = ''
  const t = setTimeout(() => { s.destroy(); reject(new Error(`no answer to ${name}`)) }, 90_000)
  s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid, args: { name, args, ...(callId ? { callId } : {}) } }) + '\n'))
  s.on('data', (c) => { buf += c.toString('utf8'); const nl = buf.indexOf('\n'); if (nl !== -1) { clearTimeout(t); s.destroy(); resolve(JSON.parse(buf.slice(0, nl))) } })
  s.on('error', (e) => { clearTimeout(t); reject(e) })
})
const stream = (sid: string) => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
const count = (text: string, part: string) => text.split(part).length - 1
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}
/** The copies the companion keeps for itself hold `part`: while the Mac answers, its reads are the Mac's. */
const boxHolds = (part: string): boolean => {
  const walk = (dir: string): boolean => {
    let names: fs.Dirent[] = []
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    return names.some((d) => {
      const f = path.join(dir, d.name)
      if (d.isDirectory()) return walk(f)
      try { return fs.readFileSync(f, 'latin1').includes(part) } catch { return false }
    })
  }
  return walk(path.join(replica.box.data, 'cache', 'replica')) || walk(path.join(replica.box.data, 'tasks'))
}
/** Another machine's link to the companion as it runs now, and one task_start its session makes. */
const FAR_SID = '11111111-2222-4333-8444-555555555903'
const farSockets = new Set<WebSocket>()
const linkFar = async (): Promise<FakeLedHost> => fakeLedHost({
  port: replica.port, walnutId: await getInstanceId(), sockets: farSockets, tokens: new Map([['devbox', replica.tokens.otherMachine]]), apart: true,
  callerOf: () => ({ sid: FAR_SID, taskId: 'mtaskfar-0001', title: 'Sail lead' }),
}, 'devbox', ['leader-v1'])
/** The kinds of the records about `taskId` that a journal still holds: written, and neither acked nor replaced. */
const holds = (dir: string, taskId: string): string[] => {
  const lines: Array<Record<string, any>> = []
  try {
    for (const f of fs.readdirSync(dir).filter((n) => /^journal-.*\.ndjson$/.test(n))) {
      for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) { try { lines.push(JSON.parse(l)) } catch { /* a torn tail */ } }
    }
  } catch { return [] }
  const gone = new Set(lines.flatMap((l) => [...(Array.isArray(l.ack) ? l.ack : []), ...(typeof l.supersedes === 'number' ? [l.supersedes] : [])]))
  return lines.filter((l) => typeof l.seq === 'number' && l.taskId === taskId && !gone.has(l.seq)).map((l) => String(l.kind))
}
/** What the companion still has to hand over about a task: its journal's records and its task queue's writes. */
const companionHolds = (taskId: string): string[] => {
  const dir = path.join(replica.box.data, 'cache', 'task-queue')
  const queued = (() => { try { return fs.readdirSync(dir).filter((n) => n.endsWith('.json')) } catch { return [] } })()
    .flatMap((n) => { try { return [JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))] } catch { return [] } })
  return [...holds(path.join(replica.box.data, 'cache', 'journal'), taskId), ...queued.filter((op) => op.task?.id === taskId || op.taskId === taskId).map((op) => `task-${op.type}`)]
}
const leads = async () => JSON.stringify((await phone('GET', '/api/leader')).body.leading ?? []).includes(CLOUD_BOX_HOST_ALIAS)
const listed = async (sid: string) => ((await phone('GET', '/api/v1/sessions')).body.sessions as any[]).find((s) => s.id === sid)

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-start-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { WALNUT_IN_PROCESS_DAEMON: '1', MOCK_CLAUDE_QUEUE_MIDTURN: '1', MOCK_CLAUDE_READ_NOTES: '1', WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300', WALNUT_TEST_HOLD_HOST_START: holdStart() } })
  proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (!ofMac && ownLinkLate && opening.includes(`GET ${COMPANION_DOOR}`)) { client.destroy(); return }
      if (ofMac && (macAway || (shut && opening.includes(shut)))) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening)
      // A connection kept open brings its next call through the same door check.
      client.on('data', (more) => { if (ofMac && shut && more.includes(shut)) { client.destroy(); up.destroy() } else up.write(more) })
      client.resume()
      up.on('data', (b: Buffer) => {
        if (!ofMac && (ownLinkMute === 'from a start on' && b.includes('"leader.start"') || ownLinkMute === 'from a message on' && b.includes('"leader.deliver"'))) ownLinkMute = 'muted'
        if (ofMac || ownLinkMute !== 'muted' || !opening.includes(`GET ${COMPANION_DOOR}`)) client.write(b)
      })
      up.on('end', () => client.end())
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\nhosts:\n  devbox:\n    hostname: devbox.invalid\nexperimental:\n  companion_own_machine: true\n  companion_starts_sessions: true\nsession_limits:\n  __cloudbox__: 4\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { for (const ws of farSockets) ws.terminate(); try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

describe('new work on the companion\'s own machine, the Mac away', () => {
  let lead = ''
  it('a session the Mac started there, and the companion has its own copies', async () => {
    await refreshCloudBoxHost()
    const { task } = await addTask({ title: 'Dock lead', project: 'Dock' })
    await addTask({ title: 'Sail lead', project: 'Sails' })
    await setProjectMetadata('Sails', { default_host: 'devbox', default_cwd: '/home/user/sails' })
    await setProjectMetadata('Dock', { default_host: CLOUD_BOX_HOST_ALIAS, default_cwd: path.join(replica.box.projects, 'alpha') })
    const r = await waitFor(async () => {
      const a = await fetch(`http://127.0.0.1:${primaryPort}/api/v1/tasks/${task.id}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'snapshot-clean-turn:ready' }) })
      return a.ok ? a : null
    }, 120_000, 'the lead to start')
    expect(r.ok).toBe(true)
    lead = await waitFor(async () => (await getTask(task.id)).session_id, 60_000, 'the lead\'s session')
    await waitFor(() => stream(lead).includes('ready'), 60_000, 'the lead\'s turn')
    for (const part of [lead, 'companion_starts_sessions', `"default_host":"${CLOUD_BOX_HOST_ALIAS}"`]) await waitFor(() => boxHolds(part), 120_000, `the companion's own copy of ${part}`)
    const round = (kind: string): boolean => Number(JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'replica', `${kind}.json`), 'utf8')).asOf) > 0
    await waitFor(() => round('sessions') && round('config'), 120_000, 'a whole round of the copies its list is built from')
    await waitFor(() => fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'drains.json'), 'utf8').includes('task-create'), 120_000, 'the Mac\'s first read of the companion\'s journal')
  }, 400_000)

  it.each([
    ['the machine\'s journal read first', COMPANION_DOOR],
    ['the companion\'s journal read first', MACHINE_DOOR],
  ])('starts there, is seen, written to and stopped there, and is taken over once: %s', async (_name, later) => {
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')

    // From the phone: a task recorded now, and started by its own route.
    const recorded = await phone('POST', '/api/v1/tasks', { title: `Count the ropes ${later}`, project: 'Dock' })
    const ropes = String(recorded.body.task?.id)
    const started = await phone('POST', `/api/v1/tasks/${ropes}/start`, { message: 'snapshot-long-turn:900000' })
    expect(started, JSON.stringify([recorded, started])).toMatchObject({ status: 200 })
    // From a session there: made and started in one call.
    const made = await as(lead, 'task_create', { title: `Sort the sails ${later}`, project: 'Dock', description: 'Sort them', message: 'snapshot-clean-turn:sorted' })
    const sails = String(made.result?.id)
    expect(made.result?.execution, JSON.stringify(made)).toMatchObject({ state: 'running' })

    const sidOf = (taskId: string) => waitFor(async () => ((await phone('GET', '/api/v1/sessions')).body.sessions as any[]).find((s) => s.task_id === taskId)?.id as string, 30_000, `the session of ${taskId} in the phone's list`)
    const a = await sidOf(ropes), b = await sidOf(sails)
    await waitFor(() => stream(a).includes('"state":"running"') && stream(b).includes('"result":"sorted"'), 60_000, 'both to run')

    if (later === MACHINE_DOOR) {
      // Four live now (the round before left one), which is this machine's limit: kept for the Mac, said why.
      const more = await as(lead, 'task_create', { title: 'Wash the deck', project: 'Dock', description: 'Wash it' })
      expect(more.result, JSON.stringify(more)).toMatchObject({ started: false, kept_for_mac: true, kept_why: 'this machine runs its live session limit (4); it starts once your Mac is back' })
    }

    // The companion restarts: both are still there, and each start asked again is no second one.
    await replica.restart()
    await waitFor(leads, 120_000, 'the companion to lead again')
    await waitFor(async () => await listed(a) && await listed(b), 60_000, 'both in the list after the restart')
    const again = await phone('POST', `/api/v1/tasks/${ropes}/start`, { message: 'snapshot-long-turn:900000' })
    expect(again, JSON.stringify(again)).toMatchObject({ status: 409, body: { error: { code: 'session_exists' }, existing_session_id: a } })

    // It writes its own task, takes the phone's words, and the other one is stopped.
    const wrote = await as(b, 'task_update', { id: sails, description: `All sorted ${later}` })
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true)
    const said = await waitFor(async () => { const r = await phone('POST', `/api/v1/sessions/${b}/messages`, { messageId: `qm-mobile-start-${later.length}`, text: 'snapshot-clean-turn:and-folded' }); return r.status < 300 ? r : null }, 60_000, 'a message to it')
    expect(said.status).toBeLessThan(300)
    await waitFor(() => stream(b).includes('"result":"and-folded"'), 60_000, 'its answer')
    expect(await phone('POST', `/api/v1/sessions/${a}/terminate`, {})).toMatchObject({ status: 200, body: { status: 'terminated', sessionId: a } })

    // The Mac is back, and reads one journal before it can reach the other.
    const machineJournal = path.join(replica.daemonDirOf(), 'offline-host')
    expect(holds(machineJournal, sails)).toContain('session')
    expect(companionHolds(sails)).toContain('task-create')
    macReturns(later)
    if (later === COMPANION_DOOR) {
      await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
      expect(await getTask(sails).catch(() => null)).toBeNull()
      expect(holds(machineJournal, sails)).toContain('session')
    } else {
      await waitFor(() => getTask(sails).catch(() => null), 120_000, 'the tasks to come')
      expect(await getSessionByClaudeId(b)).toBeNull()
    }
    macReturns()

    await waitFor(async () => (await getSessionByClaudeId(a))?.taskId === ropes && (await getSessionByClaudeId(b))?.taskId === sails, 180_000, 'the Mac to take both over')
    await waitFor(() => [ropes, sails].every((id) => !holds(machineJournal, id).length && !companionHolds(id).length), 120_000, 'both to have nothing of them left')
    await waitFor(async () => (await getTask(sails)).description === `All sorted ${later}`, 60_000, 'what it wrote there')
    for (const [taskId, sid] of [[ropes, a], [sails, b]] as const) {
      expect((await listTasks({})).filter((t) => t.id === taskId)).toHaveLength(1)
      expect((await listSessions()).filter((s) => s.taskId === taskId).map((s) => s.claudeSessionId)).toEqual([sid])
      expect((await getTask(taskId)).session_id).toBe(sid)
      expect(await getSessionByClaudeId(sid)).toMatchObject({ host: CLOUD_BOX_HOST_ALIAS })
    }
    // One process each, all along: the one written to still runs, the Mac's own words reach it.
    expect(count(stream(b), '"subtype":"init"')).toBe(count(stream(b), '"type":"result"'))
    expect(count(stream(b), 'and-folded"')).toBeGreaterThan(0)
    const on = await fetch(`http://127.0.0.1:${primaryPort}/api/v1/sessions/${b}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId: `qm-mobile-after-${later.length}`, text: 'snapshot-clean-turn:and-stowed' }) })
    expect(on.status).toBeLessThan(300)
    await waitFor(() => stream(b).includes('"result":"and-stowed"'), 60_000, 'the Mac\'s message to it')
  }, 900_000)

  it('a start named for this machine, the companion restarted, another machine\'s session asks too, the companion\'s journal read first: one session, never ended', async () => {
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    const recorded = await phone('POST', '/api/v1/tasks', { title: 'Mend the far sail', project: 'Sails' })
    const id = String(recorded.body.task?.id)
    const started = await phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-long-turn:900000', host: CLOUD_BOX_HOST_ALIAS, cwd: path.join(replica.box.projects, 'alpha') })
    expect(started, JSON.stringify(started)).toMatchObject({ status: 200, body: { started: true } })
    const sid = String(started.body.sessionId)
    await waitFor(() => stream(sid).includes('"state":"running"'), 60_000, 'it to run')

    ownLinkLate = true
    await replica.restart()
    const devbox = await linkFar()
    // Until the companion leads that machine it takes nothing of its calls (`hub_unreachable`).
    const asks = () => waitFor(async () => { const r = await devbox.call('task_start', { id }); return r.code === 'hub_unreachable' ? null : r }, 60_000, 'an answer to the other machine')
    const early = await asks()
    expect(await leads()).toBe(false)
    // It keeps on its own disk what it started there, so it knows it before that machine answers it again.
    expect(early, JSON.stringify(early)).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' }, detail: { sessionId: sid } })
    expect(companionHolds(id)).toEqual(['task-create'])
    ownLinkLate = false
    await waitFor(leads, 120_000, 'the companion to lead its machine again')
    const late = await asks()
    expect(late, JSON.stringify(late)).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' }, detail: { sessionId: sid } })
    expect(companionHolds(id)).toEqual(['task-create'])

    // The Mac is back, and cannot read this machine's journal yet.
    macReturns(MACHINE_DOOR)
    await waitFor(() => getTask(id).catch(() => null), 120_000, 'the task to come')
    await new Promise((r) => setTimeout(r, 5_000))
    expect((await listSessions()).filter((s) => s.taskId === id)).toEqual([])
    macReturns()
    await waitFor(async () => (await getSessionByClaudeId(sid))?.taskId === id, 180_000, 'the Mac to take it over')
    await waitFor(() => !holds(path.join(replica.daemonDirOf(), 'offline-host'), id).length && !companionHolds(id).length, 120_000, 'both to have nothing of it left')
    expect((await listSessions()).filter((s) => s.taskId === id).map((s) => s.claudeSessionId)).toEqual([sid])
    expect(await getTask(id)).toMatchObject({ session_id: sid })
    // The very process that was started: one start, no end, still in its turn.
    expect(count(stream(sid), '"subtype":"init"')).toBe(1)
    expect(count(stream(sid), '"type":"result"')).toBe(0)
    await waitFor(async () => (await getSessionByClaudeId(sid))!.process_status === 'running', 30_000, 'the Mac to find it running')
    expect(count(stream(sid), '"type":"result"')).toBe(0)
  }, 900_000)

  it('a task the Mac made itself: started there while it is away, waited for by the Mac\'s own Start, and taken over once; in a real clash both sessions stay', async () => {
    const mac = (p: string, body: unknown = {}) => fetch(`http://127.0.0.1:${primaryPort}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const own = (await addTask({ title: 'Tar the hull', project: 'Dock', description: 'Two coats' })).task.id
    const twice = (await addTask({ title: 'Oil the winch', project: 'Dock', description: 'All of it' })).task.id
    const late = (await addTask({ title: 'Wind the clock', project: 'Dock', description: 'Once' })).task.id
    for (const id of [own, twice, late]) await waitFor(() => boxHolds(id), 120_000, 'the companion\'s copy of it')
    // Its last word: nothing changed since the copy.
    const whole = async () => { const word = await tasksBehind(); return Array.isArray(word) && ![own, twice, late].some((id) => word.includes(id)) }
    // Heard there, not only sent: what is on its way when the Mac leaves is lost with it.
    const heardAt = async () => Number((await phone('GET', '/api/leader')).body.primaryLastSeenAt ?? 0)
    await waitFor(async () => {
      if (!(await whole())) return false
      const since = Date.now()
      if (!(await sendLeaderHeartbeat())) return false
      for (let i = 0; i < 50 && await heardAt() < since; i++) await new Promise((r) => setTimeout(r, 100))
      return await heardAt() >= since && await whole()
    }, 120_000, 'the companion to hear that its copy is whole')
    macLeaves()
    const awaySince = Date.now()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    const start = async (id: string) => {
      const r = await phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-long-turn:900000' })
      expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { taskId: id, started: true } })
      return String(r.body.sessionId)
    }
    const a = await start(own), b = await start(twice)
    await waitFor(() => [a, b].every((sid) => stream(sid).includes('"state":"running"')), 60_000, 'both to run')
    // The Mac was away before the companion went down: what it said last still counts, and the third starts too.
    await replica.restart()
    await waitFor(leads, 120_000, 'the companion to lead again')
    const c = await start(late)
    await waitFor(() => stream(c).includes('"state":"running"'), 60_000, 'the third to run')

    // The Mac is back, and cannot read that machine's journal yet: its own Start waits, and says why.
    await waitFor(() => Date.now() - awaySince > 50_000, 60_000, 'the Mac to have been away long enough')
    macReturns(MACHINE_DOOR)
    const waits = await mac(`/api/v1/tasks/${own}/start`, { message: 'snapshot-clean-turn:from-the-mac' }).then((r) => r.json()) as Record<string, any>
    expect(waits, JSON.stringify(waits)).toMatchObject({ started: false })
    expect((await getTask(own)).start_queue).toMatchObject({ wait_for_companion: true })
    await drainStartQueue()
    expect((await getTask(own)).start_queue).toMatchObject({ wait_for_companion: true })
    expect((await listSessions()).filter((s) => s.taskId === own)).toEqual([])
    // The person will not wait for the other one, and starts it on this Mac.
    await mac(`/api/v1/tasks/${twice}/start`, { message: 'snapshot-clean-turn:here-too', host: '__local__', cwd: base })
    const now = await mac(`/api/v1/tasks/${twice}/start-queue/start`)
    expect(now.status, await now.clone().text()).toBe(202)
    const here = await waitFor(async () => (await getTask(twice)).session_id, 60_000, 'its session on this Mac')

    macReturns()
    await waitFor(async () => (await getSessionByClaudeId(a))?.taskId === own && (await getSessionByClaudeId(c))?.taskId === late && !!(await getSessionByClaudeId(b)), 180_000, 'the Mac to take them over')
    expect((await listSessions()).filter((s) => s.taskId === own).map((s) => s.claudeSessionId)).toEqual([a])
    // The words of the Start that waited went into the session that was there.
    // Tests run no queue of their own (tests/setup/runtime-dir-isolation.ts): one pass.
    await drainStartQueue()
    expect((await getTask(own)).start_queue ?? null).toBeNull()
    expect((await listSessions()).filter((s) => s.taskId === own).map((s) => s.claudeSessionId)).toEqual([a])
    // The clash: this Mac's stays the task's, the other one has a task of its own, and neither was ended.
    expect((await listSessions()).filter((s) => s.taskId === twice).map((s) => s.claudeSessionId)).toEqual([here])
    const second = await getTask((await getSessionByClaudeId(b))!.taskId!)
    expect(second.title).toBe('Oil the winch (second session)')
    expect(stream(b)).not.toContain('"type":"result"')
    await waitFor(async () => !holds(path.join(replica.daemonDirOf(), 'offline-host'), twice).length, 60_000, 'nothing left there')
    expect((await listSessions()).filter((s) => s.taskId === late).map((s) => s.claudeSessionId)).toEqual([c])
    for (const sid of [a, b, c]) await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it.each(['the companion that restarted', 'the Mac, back before the companion leads'] as const)('a start cut off by a restart is made once, with its words, by %s', async (by) => {
    const words = by.startsWith('the Mac') ? 'weeded' : 'raked'
    ownLinkMute = ''; ownLinkLate = false; macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    const recorded = String((await phone('POST', '/api/v1/tasks', { title: `Row to be ${words}`, project: 'Dock' })).body.task?.id)
    ownLinkMute = 'from a start on'
    const op = `press-${words}`
    const press = (p: string, body: unknown) => fetch(`http://127.0.0.1:${replica.port}${p}`, { method: 'POST', headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json', 'x-walnut-op-id': op }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() as Record<string, any> }), () => ({ status: 0, body: {} as Record<string, any> }))
    const cut = press(`/api/v1/tasks/${recorded}/start`, { message: `snapshot-clean-turn:${words}-row` })
    const owes = (): string[] => { try { return (JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'starts-owed.json'), 'utf8')).starts as any[]).map((s) => s.taskId) } catch { return [] } }
    await waitFor(() => owes().includes(recorded), 20_000, 'the start to be on the companion\'s disk')
    ownLinkLate = by.startsWith('the Mac')
    await replica.restart()
    ownLinkMute = ''
    expect((await cut).status, 'nobody was told it started').not.toBe(200)
    if (by.startsWith('the Mac')) macReturns()
    else {
      await waitFor(leads, 120_000, 'the companion to lead again')
      const sid = await waitFor(async () => ((await phone('GET', '/api/v1/sessions')).body.sessions as any[]).find((s) => s.task_id === recorded)?.id as string, 60_000, 'its session')
      await waitFor(() => stream(sid).includes(`"result":"${words}-row"`), 60_000, 'its answer')
      expect((await phone('POST', `/api/v1/tasks/${recorded}/start`, {})).body).toMatchObject({ existing_session_id: sid })
      macReturns()
    }
    const sid = await waitFor(async () => (await getTask(recorded)).session_id, 180_000, 'the Mac to have the task with its session')
    await waitFor(() => stream(sid).includes(`"result":"${words}-row"`), 90_000, 'its answer')
    ownLinkLate = false
    await waitFor(() => owes().length === 0 && !companionHolds(recorded).length, 120_000, 'nothing of it to be owed or held')
    // The press asked again under its id: its session, whoever made it, and no second one.
    const again = await waitFor(async () => { const r = await press(`/api/v1/tasks/${recorded}/start`, { message: `snapshot-clean-turn:${words}-row` }); return r.body.sessionId || r.body.existing_session_id ? r : null }, 60_000, 'the press to be answered with its session')
    // Whoever made it, it is the session the press names, so the companion knows it as that very start. Once the Mac
    // answers the press, it says that the task has that session.
    expect(sid).toBe(startSessionId(op, recorded))
    const known = { status: 200, body: { sessionId: sid, started: true } }, has = { status: 409, body: { existing_session_id: sid, error: { code: 'session_exists' } } }
    expect(again).toMatchObject(by.startsWith('the Mac') && again.status === 409 ? has : known)
    // A moment for a second one, which must never come.
    await drainStartQueue()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    expect((await listSessions()).filter((s) => s.taskId === recorded).map((s) => [s.claudeSessionId, s.host])).toEqual([[sid, CLOUD_BOX_HOST_ALIAS]])
    expect(count(stream(sid), '"subtype":"init"')).toBe(1)
    expect(fs.readdirSync(path.dirname(replica.streamFile(sid))).filter((f) => f.endsWith('.jsonl') && fs.readFileSync(path.join(path.dirname(replica.streamFile(sid)), f), 'utf8').includes(`"result":"${words}-row"`))).toEqual([`${sid}.jsonl`])
    await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('a start the companion pays is still on its way there when the Mac is back: one session, its words once', async () => {
    ownLinkMute = ''; ownLinkLate = false; macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    const id = String((await phone('POST', '/api/v1/tasks', { title: 'Row to be mulched', project: 'Dock' })).body.task?.id)
    ownLinkMute = 'from a start on'
    const cut = phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:mulched-row' }).catch(() => null)
    const owes = (): any[] => { try { return JSON.parse(fs.readFileSync(path.join(replica.box.data, 'cache', 'journal', 'starts-owed.json'), 'utf8')).starts } catch { return [] } }
    await waitFor(() => owes().some((s) => s.taskId === id && s.sentAt), 20_000, 'the start to be on the companion\'s disk as sent')
    const pending = path.join(replica.daemonDirOf(), 'pending-starts')
    const underWay = () => { const find = (dir: string): string[] => { try { return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? find(path.join(dir, d.name)) : [d.name])) } catch { return [] } }; return [...find(pending), ...fs.readdirSync(replica.daemonDirOf(), { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => find(path.join(replica.daemonDirOf(), d.name, 'pending-starts')))] }
    fs.writeFileSync(holdStart(), '1')
    try {
      await replica.restart()
      ownLinkMute = ''
      await cut
      await waitFor(() => underWay().length > 0, 120_000, 'the payment to be under way there')
      macReturns()
      await waitFor(() => getTask(id).catch(() => null), 120_000, 'the task to come')
      await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
      // The time in which the Mac made a second one: it took a few seconds.
      const noSecond = async () => { for (const until = Date.now() + 15_000; Date.now() < until; await new Promise((r) => setTimeout(r, 500))) expect((await getTask(id)).session_id, 'no second start').toBeFalsy() }
      await noSecond()
      // And once the call that pays has waited its 45 s: the Mac gets it as sent, and that machine alone can say what became of it.
      // Given to the Mac, it stays owed until a session is known to have the words.
      await waitFor(() => owes().some((s) => s.taskId === id && s.handed), 150_000, 'the Mac to have it')
      await noSecond()
      expect(underWay().length, 'still under way').toBeGreaterThan(0)
    } finally { fs.rmSync(holdStart(), { force: true }) }
    const sid = await waitFor(async () => (await getTask(id)).session_id, 120_000, 'the Mac to take its session over')
    await waitFor(() => stream(sid).includes('"result":"mulched-row"'), 90_000, 'its answer')
    await waitFor(() => owes().length === 0 && !companionHolds(id).length, 120_000, 'nothing of it to be owed or held')
    const dir = path.dirname(replica.streamFile(sid))
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl') && fs.readFileSync(path.join(dir, f), 'utf8').includes('mulched-row'))).toEqual([`${sid}.jsonl`])
    expect(count(stream(sid), '"result":"mulched-row"')).toBe(1)
    expect((await listSessions()).filter((s) => s.taskId === id).map((s) => s.claudeSessionId)).toEqual([sid])
    await phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('words for a task that runs, cut off by a restart before they went out, are not said to be started when asked again', async () => {
    ownLinkMute = ''; ownLinkLate = false; macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead')
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    const running = async (title: string, word: string): Promise<[string, string]> => {
      const taskId = String((await phone('POST', '/api/v1/tasks', { title, project: 'Dock' })).body.task?.id)
      const begun = await phone('POST', `/api/v1/tasks/${taskId}/start`, { message: `snapshot-clean-turn:${word}` })
      expect(begun, JSON.stringify(begun)).toMatchObject({ status: 200 })
      const at = String(begun.body.sessionId)
      await waitFor(() => stream(at).includes(`"result":"${word}"`), 60_000, 'its first turn')
      return [taskId, at]
    }
    const [id, sid] = await running('Bed to be edged', 'edged')
    // Its own asker: the session the Mac started there may have ended by now.
    const [, asker] = await running('Beds to look after', 'looked-after')
    ownLinkMute = 'from a message on'
    const callId = `oc-${crypto.randomUUID()}`
    const ask = () => as(asker, 'task_start', { id, message: 'snapshot-clean-turn:edged-twice' }, callId)
    const cut = ask().catch((e: unknown) => String(e))
    let early: unknown
    void cut.then((r) => { early = r })
    await waitFor(() => String(ownLinkMute) === 'muted' || early, 30_000, 'the words to be on their way')
    expect(ownLinkMute, `the words went out, before any answer: ${JSON.stringify(early)}`).toBe('muted')
    // A stop in its time answers the call first. One past its time leaves it cut, and its row is all the next one knows.
    await replica.restartAtOnce()
    ownLinkMute = ''
    await cut
    await waitFor(leads, 120_000, 'the companion to lead again')
    const again = await ask()
    // They went nowhere, and the asker hears to look first: never "started" with nothing sent.
    expect(again, JSON.stringify(again)).toMatchObject({ ok: false, error: { api: { status: 409, code: 'op_cut_by_restart' } } })
    expect(stream(sid)).not.toContain('edged-twice')
    for (const at of [sid, asker]) await phone('POST', `/api/v1/sessions/${at}/terminate`, {})
  }, 900_000)
})
