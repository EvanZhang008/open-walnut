/**
 * Work on an overload starts at once (core/sessions/host-relief.ts, task_start `fixes_host`), and the
 * sender of a start or a message that waits reads that it waits, since when, why and behind how many.
 *
 * Real startServer({ port: 0, dev: true }) with an isolated home, real task and session records, the real
 * start and send paths and admission; this Mac's load comes from the prober seam. `lagoon` is a second
 * host that exists only as numbers. Only the CLI spawn and the task directory on that host are replaced.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-fixes-host'))
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>()
  return { ...real, getDaemonConnection: async (host: string, target: never) => {
    if (host === 'lagoon') throw new Error('lagoon is not reachable in this test')
    return real.getDaemonConnection(host, target)
  } }
})
const lagoon = vi.hoisted(() => ({ room: false }))
vi.mock('../../../src/core/hosts/host-loads.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/hosts/host-loads.js')>()
  const row = () => ({ host: 'lagoon', label: 'lagoon', known: true, running: 0, runningLimit: 8, busy: !lagoon.room, reasons: [], full: !lagoon.room, fullReasons: lagoon.room ? [] : ['all 8 slots taken'], score: lagoon.room ? 1 : 0 })
  return { ...real, hostLoads: async (o: { hosts?: string[] } = {}) => [
    ...(o.hosts && !o.hosts.includes('__local__') ? [] : await real.hostLoads({ hosts: ['__local__'] })), ...(!o.hosts || o.hosts.includes('lagoon') ? [row()] : []),
  ] }
})
vi.mock('../../../src/core/sessions/task-dir-place.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/sessions/task-dir-place.js')>()
  const there = (id: string) => `/srv/work/${id}`
  return { ...real,
    taskDirForHost: async (id: string, host: string | null | undefined) => (host === 'lagoon' ? there(id) : real.taskDirForHost(id, host)),
    ensureTaskDirOnHost: async (id: string, host: string | undefined) => (host === 'lagoon' ? { path: there(id) } : real.ensureTaskDirOnHost(id, host)),
  }
})
vi.mock('../../../src/core/hosts/host-readiness.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/hosts/host-readiness.js')>(), claudeSessionBlocker: () => null,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { addTask, getTask, listTasks, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionsForTask, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { clearStartQueue, drainStartQueue } from '../../../src/core/sessions/start-queue.js'
import { __resetHostAdmissionForTesting, meansHost } from '../../../src/core/sessions/host-admission.js'
import { _resetHostReliefForTesting } from '../../../src/core/sessions/host-relief.js'
import { __setHostLoadProberForTesting } from '../../../src/core/hosts/host-loads.js'
import * as engineSwitch from '../../../src/core/sessions/engine-switch.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { _resetResumePaceForTesting } from '../../../src/core/sessions/resume-pace.js'
import { queuedOutcome } from '../../../src/ops/task-execution.js'
import { getOp } from '../../../src/ops/registry.js'
import '../../../src/ops/index.js'

let server: HttpServer
let port: number
const failFor = new Set<string>()
const launched = new Map<string, { host?: string; cwd: string; message: string }>()

function mac(full: boolean): void {
  __setHostLoadProberForTesting(async () => ({
    cpus: 14, load: [full ? 100 : 1, 1, 1], cpuBusy: 0.1, memTotalBytes: 36 * 1024 ** 3, memAvailBytes: 20 * 1024 ** 3,
    diskPath: '/', diskFreeBytes: 500 * 1024 ** 3, diskTotalBytes: 1000 * 1024 ** 3, at: new Date().toISOString(),
  }))
}

let seq = 0
async function sessionFor(taskId: string, status = 'idle'): Promise<string> {
  const sid = `44444444-4444-4555-8666-${String(++seq).padStart(12, '0')}`
  await createSessionRecord(sid, taskId, 'relief', '/tmp', { title: `Session ${seq}`, initialProcessStatus: status } as never)
  return sid
}
/** A task with a session of its own that starts others. */
async function starter(role?: 'main' | 'lead'): Promise<string> {
  const { task } = await addTask({ title: role ?? 'A worker', project: 'relief' })
  if (role) await updateTaskRaw(task.id, { org_role: role } as never)
  return sessionFor(task.id)
}
const work = async (title: string) => (await addTask({ title, project: 'relief' })).task.id

async function post(sid: string | undefined, path: string, body: Record<string, unknown>) {
  const res = await fetch(`http://localhost:${port}/api/v1${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
  })
  return { status: res.status, json: await res.json() as Record<string, any> }
}
const start = (sid: string | undefined, id: string, body: Record<string, unknown> = {}) => post(sid, `/tasks/${id}/start`, { expect_reply: false, message: 'Find what fills it', ...body })

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  mac(true)
  vi.spyOn(sessionRunner, 'startSession').mockImplementation(async (data: any) => {
    if (failFor.has(data.taskId)) throw new Error('spawn refused for the test')
    launched.set(data.taskId, { host: data.host, cwd: data.cwd, message: data.message })
    await createSessionRecord(data.preassignedSessionId, data.taskId, 'relief', data.cwd, { initialProcessStatus: 'running', pid: 4242, ...(data.host ? { host: data.host } : {}) } as never)
    await updateTaskRaw(data.taskId, { phase: 'IN_PROGRESS' as never })
    return { claudeSessionId: data.preassignedSessionId, title: 'x' } as never
  })
  vi.spyOn(engineSwitch, 'switchHostBlocker').mockResolvedValue(null)
  server = await startServer({ port: 0, dev: true })
  await updateConfig({ hosts: { lagoon: { hostname: 'lagoon.invalid' } } } as never)
  port = (server.address() as { port: number }).port
}, 60_000)

afterEach(async () => {
  mac(true)
  lagoon.room = false
  failFor.clear()
  __resetHostAdmissionForTesting()
  _resetHostReliefForTesting()
  _resetResumePaceForTesting()
  for (const t of await listTasks()) {
    if (t.start_queue) await clearStartQueue(t.id, 'test cleanup')
    // A finished task holds no reserve.
    if (t.relief) await updateTaskRaw(t.id, { relief: null })
  }
})

afterAll(async () => {
  __setHostLoadProberForTesting(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a start that declares fixes_host', () => {
  it('goes to another host with room, in a directory of its own, and its first message says where to work', async () => {
    lagoon.room = true
    const id = await work('Free the memory')
    const r = await start(await starter('lead'), id, { fixes_host: '__local__' })
    expect(r.status).toBe(202)
    expect(r.json).toMatchObject({ started: true, placement: { host: 'lagoon', moved: true } })
    const got = launched.get(id)!
    expect(got).toMatchObject({ host: 'lagoon', cwd: `/srv/work/${id}` })
    expect(got.message).toMatch(/This task is to relieve the machine Walnut itself runs on, which is overloaded \(load past 6 per CPU.*through host_exec \(host: "__local__"\)\.\n\nFind what fills it/)
    expect((await getTask(id)).relief).toEqual({ host: '__local__' })
  })

  it('takes the host\'s one reserved slot when nobody else can, and a second one queues and says so', async () => {
    const lead = await starter('lead')
    const [first, second] = [await work('Free the memory'), await work('Also free the memory')]
    expect((await start(lead, first, { fixes_host: '__local__' })).json).toMatchObject({ started: true })
    expect(launched.get(first)!.host ?? '').toBe('')
    expect((await getTask(first)).relief).toEqual({ host: '__local__', slot: true })
    const r = await start(lead, second, { fixes_host: '__local__' })
    expect(r.json).toMatchObject({ started: false, queued: { host: '__local__', since: expect.any(String), ahead: 0 } })
    expect(r.json.queued.reason).toContain(`its one reserved start for work on the overload is taken by task ${first}`)
    // The reserve outlives the start: it is held while that session lives, and no replay gets past it.
    _resetHostReliefForTesting()
    // The spawn is a stand-in, so the health check finds no process: it lives.
    for (const s of await getSessionsForTask(first)) await updateSessionRecord(s.claudeSessionId, { process_status: 'running' } as never)
    await drainStartQueue()
    expect(launched.has(second)).toBe(false)
    // Its session over, the reserve goes to the one that waits.
    for (const s of await getSessionsForTask(first)) await updateSessionRecord(s.claudeSessionId, { process_status: 'stopped' } as never)
    __resetHostAdmissionForTesting()
    await drainStartQueue()
    expect(launched.has(second)).toBe(true)
  })

  it('two at once: one gets the reserve, never both', async () => {
    const lead = await starter('lead')
    const ids = [await work('One'), await work('Two')]
    const got = await Promise.all(ids.map((id) => start(lead, id, { fixes_host: '__local__' })))
    expect(got.map((g) => g.json.started === true).sort()).toEqual([false, true])
  })

  it('a start that fails gives the reserve back', async () => {
    const lead = await starter('lead')
    const [bad, next] = [await work('Fails'), await work('Next')]
    failFor.add(bad)
    expect((await start(lead, bad, { fixes_host: '__local__' })).status).toBeGreaterThanOrEqual(400)
    expect((await start(lead, next, { fixes_host: '__local__' })).json).toMatchObject({ started: true })
  })

  it('a start that already waits goes at once when it is asked again with fixes_host', async () => {
    const lead = await starter('lead')
    const id = await work('Was only queued')
    expect((await start(lead, id)).json.queued).toBeDefined()
    expect((await start(lead, id, { fixes_host: '__local__' })).json).toMatchObject({ started: true })
    expect((await getTask(id)).start_queue ?? null).toBeNull()
  })

  it('refuses a worker, names the hosts for one it does not know, and leaves ordinary work queued', async () => {
    const id = await work('Mine')
    const no = await start(await starter(), id, { fixes_host: '__local__' })
    expect(no.status).toBe(403)
    expect(no.json.error.message ?? no.json.error).toMatch(/Only a person, Main, a VP or a lead may use fixes_host/)
    const unknown = await start(await starter('main'), id, { fixes_host: 'nowhere' })
    expect(unknown.status).toBe(400)
    expect(JSON.stringify(unknown.json)).toMatch(/Unknown host in fixes_host: nowhere.*lagoon/)
    expect((await start(await starter('lead'), id)).json.queued.reason).toBe('load past 6 per CPU')
    expect(launched.has(id)).toBe(false)
  })

  it('with room there it starts as any task, taking no reserve', async () => {
    mac(false)
    const id = await work('No overload')
    expect((await start(await starter('lead'), id, { fixes_host: '__local__' })).json).toMatchObject({ started: true })
    expect((await getTask(id)).relief?.slot).toBeUndefined()
  })

  it('names a host as each server knows it', () => {
    expect(meansHost('__local__', '__local__')).toBe(true)
    expect(meansHost('lagoon', '__local__')).toBe(false)
    expect(meansHost(undefined, '__local__')).toBe(false)
  })
})

describe('the sender reads that it waits', () => {
  it('a message to a task whose start waits says so, since when, why, behind how many, and what to do', async () => {
    const lead = await starter('lead')
    const [ahead, id] = [await work('Before it'), await work('Waits')]
    await start(lead, ahead); await start(lead, id)
    const r = await post(lead, '/messages', { to: id, text: 'How far are you?' })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.json)).toMatch(/has not started yet, so your message was not delivered\. Its start waits \(since 20[^)]*, 1 ahead of it\): no room on this Mac \((load past 6 per CPU|earlier automatic starts[^)]*)\).*fixes_host/)
  })

  it('a message held for room says so in the answer; off, it reads as before', async () => {
    const lead = await starter('lead')
    const id = await work('Stopped')
    await updateTaskRaw(id, { phase: 'IN_PROGRESS' as never })
    await sessionFor(id, 'stopped')
    await updateConfig({ experimental: { paced_resumes: true } } as never)
    const r = await post(lead, '/messages', { to: id, text: 'Go on with part two, please', expect_reply: false, wake: true })
    expect(r.json).toMatchObject({ delivery: 'queued', waits: { since: expect.any(String), host: '__local__', reason: 'load past 6 per CPU', ahead: 0 } })
    const said = getOp('task_send')!.mapResult!({ body: r.json, args: { to: id } } as never)
    expect(JSON.stringify(said)).toMatch(/Message kept for .*It waits.*has no room \(load past 6 per CPU\)/)
    // A worker's start of it takes the place of the line that only shows the wait: its words are kept.
    const q = await start(await starter(), id, { message: 'And part two and a half' })
    expect(q.json).toMatchObject({ queued: expect.any(Object) })
    expect((await getTask(id)).start_queue).toMatchObject({ wait_for_slot: true, params: { message: 'And part two and a half' } })
    // A person's own start of it waits for nothing.
    const again = await start(undefined, id, { message: 'And part three' })
    expect(again.json.waits ?? null).toBeNull()
    await updateConfig({ experimental: { paced_resumes: false } } as never)
  })

  it('a queued start\'s sentence carries the facts and the way out for work on the overload', () => {
    const [said, next] = queuedOutcome('t1', { position: 4, ahead: 3, since: '2026-03-01T08:00:00.000Z', host: '__local__', reason: 'all 7 slots taken, load past 6 per CPU' })
    expect(said).toContain('(since 2026-03-01T08:00:00.000Z, 3 ahead of it): this Mac has no room (all 7 slots taken, load past 6 per CPU)')
    expect(next).toContain('fixes_host')
  })
})
