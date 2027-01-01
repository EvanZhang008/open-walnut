/**
 * A person's controls of sessions on the cloud companion's own machine while the Mac is away, on real
 * processes: this process is the Mac's server, the companion is a child with its own process manager, and
 * the sessions are mock CLIs there. The link of the Mac is cut and comes back.
 *
 *   Stop, Interrupt, Interrupt and send   the machine itself does them once the companion leads it
 *   a queued message, removed / reworded  the Mac queues both: when it is back the first is never sent, the
 *                                         second goes once, in its new words
 *   before the companion leads            nothing is done, and the phone is told so
 *
 * And with `companion_own_machine` on: what a session there writes on its task the phone reads at once, and
 * what each of them is told while the Mac is away is so. With it off and on, an older change the machine
 * kept never undoes the person's newer one.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-machine-controls'))
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { hostSliceNamesSession } from '../../src/providers/daemon-connection.js'
import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { personStopNow } from '../../src/core/sessions/person-stop.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'

let base = ''; let isolation: SshIsolation | null = null; let replica: CloudBoxReplica; let primaryPort = 0
const sockets = new Set<net.Socket>(); let proxy: net.Server | null = null; let macAway = false
const macLeaves = () => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }
const macReturns = () => { macAway = false }
const phone = async (method: string, p: string, body?: unknown) => {
  const t = Date.now()
  const r = await fetch(`http://127.0.0.1:${replica.port}${p}`, { method, headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await r.text(); let j: any = text; try { j = JSON.parse(text) } catch { /* text */ }
  return { status: r.status, body: j, ms: Date.now() - t }
}
const post = (p: string, body: unknown) => fetch(`http://127.0.0.1:${primaryPort}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const stream = (sid: string) => { try { return fs.readFileSync(replica.streamFile(sid), 'utf-8') } catch { return '' } }
async function waitFor<T>(fn: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms; let last: unknown
  while (Date.now() < end) { try { const v = await fn(); if (v) return v as NonNullable<T> } catch (e) { last = e } await new Promise((r) => setTimeout(r, 200)) }
  throw new Error(`timed out: ${what} ${String(last ?? '')}\n${replica?.diagnostics() ?? ''}`)
}
async function start(message: string, taskId?: string): Promise<string> {
  const b = await waitFor(async () => { const r = await post('/api/sessions/quick-start', { ...(taskId ? { taskId } : {}), cwd: path.join(replica.box.projects, 'alpha'), host: CLOUD_BOX_HOST_ALIAS, message, overrideReadiness: true }); return r.status === 200 ? await r.json() as { sessionId?: string } : null }, 120_000, 'start')
  return b.sessionId!
}
beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-own-ctl-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { MOCK_CLAUDE_QUEUE_MIDTURN: '1', WALNUT_LEADER_TAKEOVER_MS: '15000', WALNUT_LEADER_TICK_MS: '300' } })
  proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (ofMac && macAway) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening); client.pipe(up); up.pipe(client)
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
}, 420_000)
afterAll(async () => { try { await stopServer() } catch { /* down */ } macLeaves(); proxy?.close(); await replica?.stop(); isolation?.restore() }, 60_000)

/**
 * The companion's own copy of the sessions names `sid`. While the Mac answers, the phone's reads are the Mac's,
 * so a 200 there does not say so; a session whose copy never got here before the Mac left is one the companion
 * cannot place on a host, and its controls go the Mac's way.
 */
const boxHolds = (sid: string): boolean => {
  const has = (...p: string[]) => { try { return fs.readFileSync(path.join(replica.box.data, 'cache', ...p), 'latin1').includes(sid) } catch { return false } }
  const copied = has('replica', 'home', 'sessions.sqlite') || has('replica', 'home', 'sessions.sqlite-wal')
  return fs.existsSync(path.join(replica.box.data, 'cache', 'replica', 'config.json')) ? copied : has('projections', 'sessions.json')
}
/** The companion's own store has task `id` (the phone's reads are the Mac's while it answers). */
const boxHasTask = (id: string): boolean => {
  const dir = path.join(replica.box.data, 'tasks')
  return fs.readdirSync(dir).some((f) => { try { return fs.readFileSync(path.join(dir, f), 'latin1').includes(id) } catch { return false } })
}
/** One call of session `sid` on the machine's own gateway, as its `walnut` sends it. */
function call(sid: string, name: string, args: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = net.connect(path.join(replica.daemonDirOf(), 'agent-gateway.sock')); let buf = ''
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid, args: { name, args, callId: `oc-${crypto.randomUUID()}` }, waitMs: 90_000 }) + '\n'))
    s.on('data', (c) => { buf += c.toString('utf8'); if (buf.includes('\n')) { s.destroy(); resolve(JSON.parse(buf.slice(0, buf.indexOf('\n')))) } })
    s.on('error', reject)
  })
}
const count = (text: string, part: string) => text.split(part).length - 1
const leads = async () => JSON.stringify((await phone('GET', '/api/leader')).body.leading ?? []).includes(CLOUD_BOX_HOST_ALIAS)

describe('a person\'s controls of sessions on the companion\'s own machine, the Mac away', () => {
  // A test that ends early never leaves the Mac away for the next one.
  afterEach(macReturns)
  it('act there, on the session named, and the Mac takes each once when it is back', async () => {
    await refreshCloudBoxHost()
    const [a, b, c] = [await start('snapshot-long-turn:900000'), await start('snapshot-long-turn:900000'), await start('snapshot-long-turn:900000')]
    for (const s of [a, b, c]) {
      await waitFor(() => stream(s).includes('"state":"running"'), 60_000, 'running')
      await waitFor(async () => (await phone('GET', `/api/v1/sessions/${s}`)).status === 200, 120_000, 'phone sees it')
      await waitFor(() => boxHolds(s), 120_000, 'the companion\'s own copy of the session')
    }
    await waitFor(async () => JSON.stringify((await phone('GET', '/api/v1/status')).body).includes(CLOUD_BOX_HOST_ALIAS), 60_000, 'box link')

    macLeaves()
    // Two of his messages in the Mac's queue, which it had not sent when its link went.
    await enqueueMessage(c, 'removed words', { id: 'qm-mobile-own-1', sentBy: 'person', source: 'phone', relayTaken: true })
    await enqueueMessage(c, 'first words', { id: 'qm-mobile-own-2', sentBy: 'person', source: 'phone', relayTaken: true })

    // Nobody leads yet: told so, and nothing happened to any of them.
    expect((await phone('POST', `/api/v1/sessions/${a}/interrupt`, {})).status).toBe(503)
    expect(count(stream(a), '"type":"result"')).toBe(0)

    await waitFor(leads, 60_000, 'the companion to lead its machine')
    const ended = await phone('POST', `/api/v1/sessions/${a}/interrupt`, {})
    expect(ended, JSON.stringify(ended)).toMatchObject({ status: 200, body: { status: 'interrupted', sessionId: a, wasRunning: true, viaCompanion: true } })
    await waitFor(() => count(stream(a), '"type":"result"') === 1, 10_000, 'its turn to end')
    expect(count(stream(b), '"type":"result"') + count(stream(c), '"type":"result"')).toBe(0)

    const sent = await phone('POST', `/api/v1/sessions/${b}/messages`, { messageId: 'qm-mobile-own-3', text: 'snapshot-clean-turn:after-it', interrupt: true })
    expect(sent.status, JSON.stringify(sent)).toBeLessThan(300)
    await waitFor(() => stream(b).includes('after-it'), 30_000, 'the words that came with it')

    const gone = await phone('DELETE', `/api/v1/sessions/${c}/queue/qm-mobile-own-1`)
    expect(gone, JSON.stringify(gone)).toMatchObject({ status: 200, body: { ok: true } })
    // With the switch off this list is answered as before.
    expect(JSON.stringify((await phone('GET', `/api/v1/sessions/${c}/queue`)).body)).not.toContain('cannot be read now')
    const reworded = await phone('PATCH', `/api/v1/sessions/${c}/queue/qm-mobile-own-2`, { text: 'second words' })
    expect(reworded, JSON.stringify(reworded)).toMatchObject({ status: 200, body: { ok: true } })

    macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    // His interrupt keeps that session waiting for him; the one he spoke to goes on.
    await waitFor(async () => (await personStopNow(a))?.by === 'person', 60_000, 'the Mac to know of the interrupt')
    expect(await personStopNow(b)).toBeNull()
    await waitFor(async () => !(await getQueue(c)).some((m) => m.id === 'qm-mobile-own-1'), 60_000, 'the removed message to leave the queue')
    // His next message to it sends what waits.
    await waitFor(async () => (await phone('POST', `/api/v1/sessions/${c}/messages`, { messageId: 'qm-mobile-own-4', text: 'and go on' })).status < 300, 60_000, 'a send with the Mac back')
    await waitFor(() => stream(c).includes('qm-mobile-own-2'), 60_000, 'the reworded message to go')
    await waitFor(() => stream(c).includes('qm-mobile-own-4'), 60_000, 'the next one to go')
    const said = stream(c)
    expect(said).toContain('second words')
    expect(said).not.toContain('first words')
    expect(said).not.toContain('removed words')
    expect(count(said, '"walnutMessageId":"qm-mobile-own-2"')).toBe(1)

    // Stop ends the process of the session named and no other's (the Mac away again).
    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead again')
    expect(await phone('POST', `/api/v1/sessions/${b}/terminate`, {})).toMatchObject({ status: 200, body: { status: 'terminated', sessionId: b } })
    expect(await phone('POST', `/api/v1/sessions/${c}/interrupt`, {})).toMatchObject({ status: 200, body: { wasRunning: true } })
    macReturns()
  }, 600_000)

  it('a session stopped and then given new work works on when the Mac is back; one left stopped stays so', async () => {
    const pidOf = (sid: string): number => { try { return Number(fs.readFileSync(replica.streamFile(sid).replace(/\.jsonl$/, '.pgid'), 'utf8')) } catch { return 0 } }
    const works = (pid: number): boolean => { try { process.kill(pid, 0); return pid > 1 } catch { return false } }
    const [again, left] = [await start('snapshot-long-turn:900000'), await start('snapshot-long-turn:900000')]
    for (const s of [again, left]) {
      await waitFor(() => stream(s).includes('"state":"running"'), 60_000, 'running')
      await waitFor(() => boxHolds(s), 120_000, 'the companion\'s own copy of the session')
      await waitFor(() => hostSliceNamesSession(s), 120_000, 'the machine\'s copy')
      await waitFor(async () => (await phone('GET', `/api/v1/sessions/${s}`)).status === 200, 120_000, 'phone sees it')
    }
    const before = pidOf(again)
    expect(works(before)).toBe(true)

    macLeaves()
    await waitFor(leads, 90_000, 'the companion to lead its machine')
    for (const s of [again, left]) expect(await phone('POST', `/api/v1/sessions/${s}/terminate`, {})).toMatchObject({ status: 200, body: { status: 'terminated', sessionId: s } })
    expect([works(before), works(pidOf(left))]).toEqual([false, false])
    const sent = await phone('POST', `/api/v1/sessions/${again}/messages`, { messageId: 'qm-mobile-own-6', text: 'snapshot-long-turn:900001' })
    expect(sent.status, JSON.stringify(sent)).toBeLessThan(300)
    await waitFor(() => stream(again).includes('snapshot-long-turn:900001'), 30_000, 'the new work to start')
    const now = pidOf(again)
    expect(works(now) && now !== before).toBe(true)

    macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    // The Mac took both stops: each is done, and what runs is the process that was given the new work.
    for (const s of [again, left]) await waitFor(async () => (await getSessionByClaudeId(s))?.stopRequest?.state === 'confirmed', 90_000, 'the Mac to take the stop')
    await waitFor(async () => (await getSessionByClaudeId(again))?.process_status === 'running', 30_000, 'the Mac to say that it runs')
    expect({ pid: pidOf(again), works: works(now) }).toEqual({ pid: now, works: true })
    expect((await getSessionByClaudeId(again))?.pid).toBe(now)
    expect((await getSessionByClaudeId(left))?.process_status).toBe('stopped')
    expect(works(pidOf(left))).toBe(false)
    // It goes on taking words, each once.
    expect((await phone('POST', `/api/v1/sessions/${again}/messages`, { messageId: 'qm-mobile-own-7', text: 'and the last row' })).status).toBeLessThan(300)
    await waitFor(() => stream(again).includes('and the last row'), 60_000, 'words from after the return')
    expect({ pid: pidOf(again), works: works(now) }).toEqual({ pid: now, works: true })
    for (const id of ['qm-mobile-own-6', 'qm-mobile-own-7']) expect(count(stream(again), `"walnutMessageId":"${id}"`)).toBe(1)
  }, 420_000)

  it('reads at once what a session there wrote on its task, what it wrote before the companion led too, and the Mac gets the last of it', async () => {
    const on = await fetch(`http://127.0.0.1:${primaryPort}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { companion_own_machine: true } }) })
    expect(on.status).toBe(200)
    const { task } = await addTask({ title: 'Prune the apple trees', project: 'Orchard', pinned: false })
    const { task: other } = await addTask({ title: 'Order compost', project: 'Orchard', parent_task_id: task.id })
    const sid = await start('snapshot-long-turn:900000', task.id)
    const { task: crates } = await addTask({ title: 'Stack the crates', project: 'Orchard', parent_task_id: task.id })
    const worker = await start('snapshot-long-turn:900000', crates.id)
    for (const s of [sid, worker]) {
      await waitFor(() => stream(s).includes('"state":"running"'), 60_000, 'running')
      await waitFor(() => boxHolds(s), 120_000, 'the companion\'s own copy of the session')
    }
    await waitFor(() => { try { return fs.readFileSync(path.join(replica.box.data, 'cache', 'replica', 'config.json'), 'utf8').includes('companion_own_machine') } catch { return false } }, 120_000, 'the switch at the companion')
    // The machine's own copy names the session, and its task and that task's child with it.
    await waitFor(() => hostSliceNamesSession(sid), 120_000, 'the machine\'s copy')
    const phase = async (id: string) => (await phone('GET', `/api/v1/tasks/${id}`)).body.task?.phase

    const row = async () => ((await phone('GET', '/api/v1/tasks')).body.tasks as any[]).find((t) => t.id === task.id)
    const works = async () => (await row())?.user_status?.state === 'working'
    await waitFor(works, 60_000, 'the running turn in the task\'s status')

    macLeaves()
    // Nobody leads: kept on the machine. The companion that comes to lead is given it.
    const early = await waitFor(async () => { const r = await call(sid, 'task_update', { id: task.id, phase: 'NEED_ACTION' }); return r.ok ? r : null }, 20_000, 'a write with nobody leading')
    expect(early).toMatchObject({ result: { queued: true, offline: true } })
    await call(sid, 'task_update', { id: other.id, priority: 'backlog' })
    await waitFor(leads, 60_000, 'the companion to lead its machine')
    await waitFor(async () => (await phase(task.id)) === 'NEED_ACTION', 5_000, 'the phone to read what was kept')

    // From now on it writes there first, and the phone reads it with the answer. Back to what it was before: the last one stands.
    for (const p of ['IN_PROGRESS', 'NEED_ACTION', 'IN_PROGRESS'] as const) {
      const r = await call(sid, 'task_update', { id: task.id, phase: p })
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true, result: { viaLeader: true } })
      expect(await phase(task.id)).toBe(p)
    }
    expect((await call(sid, 'task_update', { id: other.id, priority: 'immediate' })).result?.viaLeader).toBe(true)
    // Another task closed there is not open in this machine's own list of what is open.
    expect((await call(sid, 'task_complete', { id: other.id })).result?.viaLeader).toBe(true)
    expect(JSON.stringify((await call(sid, 'open_items', {})).result?.subtasks)).not.toContain(other.id)
    const read = (await call(sid, 'task_get', { id: task.id })).result?.task
    expect(read?.queued_offline).toBeUndefined()

    // What it is told of itself is so: who answers, that its own turn runs, and where its subtask stands.
    expect(read?.execution).toMatchObject({ state: 'running' })
    const status = (await call(sid, 'walnut_status', {})).result
    expect(status, JSON.stringify(status)).toMatchObject({ mode: 'COMPANION_LEADS', answersHere: expect.arrayContaining(['task_update', 'search', 'session_list', 'trigger_create', 'note_read']), needsLeader: expect.arrayContaining(['task_start']) })
    expect(status.outcome).toMatch(/the cloud companion leads/)
    expect((await call(sid, 'session_list', {})).result).toMatchObject({ viaLeader: true, sessions: expect.arrayContaining([expect.objectContaining({ id: sid, process_status: 'running' })]) })
    const sub = (await call(sid, 'task_create', { title: 'Weigh the apples', description: 'By the crate', record_only: true })).result
    expect(sub?.id, JSON.stringify(sub)).toBeTruthy()

    // It stops a session there as the person does; never itself.
    expect(status.answersHere).toContain('task_stop')
    const stopped = await call(sid, 'task_stop', { id: crates.id })
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { status: 'terminated', sessionId: worker } })
    expect(await call(sid, 'task_stop', { id: task.id })).toMatchObject({ ok: false, error: { message: expect.stringContaining('cannot stop itself') } })

    // The phone: what waits in the session is read from its machine, and the list says that the Mac may have more; a turn he stopped is not running any more.
    const queue = await phone('GET', `/api/v1/sessions/${sid}/queue`)
    expect(queue, JSON.stringify(queue)).toMatchObject({ status: 200, body: { messages: [], partial: true, note: expect.stringContaining('it has not sent to this session yet') } })
    expect(await works()).toBe(true)
    expect((await phone('POST', `/api/v1/sessions/${sid}/interrupt`, {})).body).toMatchObject({ wasRunning: true })
    expect((await row()).user_status).toMatchObject({ state: 'waiting', kind: 'you', waitingOn: 'Your next message: its turn was stopped' })
    const listed = async () => ((await phone('GET', '/api/v1/sessions')).body.sessions as any[]).find((s) => s.id === sid)?.process_status
    expect(await listed()).toBe('idle')
    expect((await phone('POST', `/api/v1/sessions/${sid}/messages`, { messageId: 'qm-mobile-own-5', text: 'snapshot-long-turn:900000' })).status).toBeLessThan(300)
    expect(await works()).toBe(true)
    expect(await listed()).toBe('running')
    // Its task goes on the board on the Mac meanwhile: the subtask was made off it, and stays off.
    await updateTaskRaw(task.id, { pinned: true })

    macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    await waitFor(async () => (await getTask(other.id)).phase === 'COMPLETE', 60_000, 'the Mac to take the close')
    expect(await getTask(other.id)).toMatchObject({ priority: 'immediate' })
    expect(await getTask(task.id)).toMatchObject({ phase: 'IN_PROGRESS' })
    await waitFor(async () => (await getSessionByClaudeId(worker))?.stopRequest?.state === 'confirmed', 60_000, 'the Mac to take the stop')
    const landed = await waitFor(() => getTask(sub.id).catch(() => null), 60_000, 'the Mac to take the subtask')
    expect({ parent: landed.parent_task_id, pinned: !!landed.pinned }).toEqual({ parent: task.id, pinned: false })
  }, 420_000)

  it.each([['off', false], ['on', true]] as const)('an older change the machine kept never undoes a newer one of the person, on the phone or on the Mac: the switch %s', async (_name, own) => {
    const put = await fetch(`http://127.0.0.1:${primaryPort}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { companion_own_machine: own } }) })
    expect(put.status).toBe(200)
    const { task: root } = await addTask({ title: 'Mend the garden shed', project: 'Orchard', pinned: false })
    const child = async (title: string) => (await addTask({ title, project: 'Orchard', parent_task_id: root.id })).task.id
    const onPhone = await child('Choose the paint'); const closed = await child('Sand the door'); const onMac = await child('Fix the hinge'); const last = await child('Sweep the floor'); const lastOnPhone = await child('Lock the shed')
    const { task: second } = await addTask({ title: 'Second worker', project: 'Orchard', parent_task_id: root.id })
    const [a, b] = [await start('snapshot-long-turn:900000', root.id), await start('snapshot-long-turn:900000', second.id)]
    for (const s of [a, b]) {
      await waitFor(() => stream(s).includes('"state":"running"'), 60_000, 'running')
      await waitFor(() => boxHolds(s), 120_000, 'the companion\'s own copy of the session')
      await waitFor(() => hostSliceNamesSession(s), 120_000, 'the machine\'s copy')
    }
    await waitFor(() => { try { return new RegExp(`companion_own_machine"?:\\s*${own}`).test(fs.readFileSync(path.join(replica.box.data, 'cache', 'replica', 'config.json'), 'utf8')) } catch { return false } }, 120_000, 'the switch at the companion')
    for (const id of [onPhone, closed, onMac, last, lastOnPhone]) await waitFor(() => boxHasTask(id), 60_000, 'the companion\'s own copy of the task')
    const read = async (id: string) => (await phone('GET', `/api/v1/tasks/${id}`)).body.task

    macLeaves()
    // Nobody leads: the machine keeps what its sessions write, two of them on one task.
    const kept = async (sid: string, id: string, fields: Record<string, unknown>) => expect(await waitFor(async () => { const r = await call(sid, 'task_update', { id, ...fields }); return r.ok ? r : null }, 20_000, 'a write with nobody leading')).toMatchObject({ result: { queued: true } })
    await kept(a, onPhone, { priority: 'backlog' })
    await kept(a, closed, { phase: 'NEED_ACTION' })
    await kept(a, onMac, { title: 'Fix the hinge, two screws left' })
    await kept(b, onMac, { priority: 'backlog' })
    // Then the person changes the same fields, on the phone and on the Mac.
    expect((await phone('PATCH', `/api/v1/tasks/${onPhone}`, { priority: 'immediate' })).status).toBeLessThan(300)
    expect((await phone('PATCH', `/api/v1/tasks/${closed}`, { phase: 'COMPLETE' })).status).toBeLessThan(300)
    await updateTask(onMac, { priority: 'immediate' })
    // Its last change: with the switch off the phone's changes and the sessions' are in two journals, taken one after the other.
    expect((await phone('PATCH', `/api/v1/tasks/${lastOnPhone}`, { priority: 'backlog' })).status).toBeLessThan(300)
    await waitFor(leads, 60_000, 'the companion to lead its machine')
    // Written last of all by a session: once it is seen, all that was kept before it was handed on.
    const swept = await call(a, 'task_update', { id: last, title: 'Sweep it twice' })
    expect(swept.ok, JSON.stringify(swept)).toBe(true)
    if (own) await waitFor(async () => (await read(last))?.title === 'Sweep it twice', 30_000, 'the phone to read the last write')
    expect(await read(onPhone)).toMatchObject({ priority: 'immediate' })
    expect(await read(closed)).toMatchObject({ phase: 'COMPLETE' })

    macReturns()
    await waitFor(async () => !(await leads()), 120_000, 'the Mac to lead again')
    await waitFor(async () => (await getTask(last)).title === 'Sweep it twice', 60_000, 'the Mac to take the last write')
    await waitFor(async () => (await getTask(lastOnPhone)).priority === 'backlog', 60_000, 'the Mac to take the last change of the phone')
    expect(await getTask(onPhone)).toMatchObject({ priority: 'immediate' })
    expect(await getTask(closed)).toMatchObject({ phase: 'COMPLETE' })
    expect(await getTask(onMac)).toMatchObject({ priority: 'immediate', title: 'Fix the hinge, two screws left' })
  }, 420_000)
})
