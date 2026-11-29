/**
 * A start that asks for what a machine has (`host: "@ios"`) while every machine with it is out of
 * reach waits for one to come back (core/sessions/capable-host-wait.ts, behind the experimental
 * flag wait_for_capable_host): the Mac asleep while Walnut leads from a cloud box, and an agent
 * wanting the Mac's iOS tools. Off, or for a person's own start, or for something no machine has,
 * it is refused at once as before. The queue's replay picks again when the machine is back, and a
 * wait past its time fails loudly to its asker.
 *
 * Real startServer({ port: 0, dev: true }) with an isolated home, real task and session records,
 * the real start path, the real fleet and host selector over a recorded Mac profile; this machine's
 * daemon connection is faked (a test has no daemon), so "connected" is the test's to set. Only the
 * Claude CLI spawn is replaced (sessionRunner.startSession). The queue's loop is off: each pass is
 * the test's own drainStartQueue.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-capable-host-wait'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { addTask, getTask, listTasks, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { clearStartQueue, drainStartQueue } from '../../../src/core/sessions/start-queue.js'
import { __resetHostAdmissionForTesting } from '../../../src/core/sessions/host-admission.js'
import { __setHostLoadProberForTesting } from '../../../src/core/hosts/host-loads.js'
import { __setFleetConnectionsForTesting } from '../../../src/core/hosts/fleet.js'
import { recordProbedFacts } from '../../../src/core/hosts/host-profile.js'
import { CAPABLE_HOST_WAIT_MS, SHAKY_PASSES, endWords, stillWaitingForHost } from '../../../src/core/sessions/capable-host-wait.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { executeOp } from '../../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import { taskExecution } from '../../../src/ops/task-execution.js'
import * as sendCore from '../../../src/core/sessions/session-send-core.js'

let server: HttpServer
let port: number
const spawned: string[] = []

const MAC_FACTS = {
  os: { platform: 'darwin', release: '25.1', prettyName: 'macOS 26.1' }, arch: 'arm64', cpus: 12, memBytes: 32 * 1024 ** 3,
  home: '/Users/me', proxyEnv: {}, cloud: { imds: false }, internet: null, tools: { git: 'git version 2.50' }, uptimeSec: 100,
  probedAt: new Date().toISOString(), ios: { xcode: 'Xcode 26.1', runtimes: ['iOS 26.1'] },
}
function macOnline(connected: boolean): void {
  const conn = {
    connected, roundTripMs: 1, daemonVersion: 'test', daemonStartedAt: Date.now(), daemonStartup: 'service', daemonInstanceId: 'i-test',
    hasCapability: (c: string) => ['host-facts-v1', 'host-caps-v1'].includes(c),
    send: async (cmd: string) => (cmd === 'host.facts' ? { ok: true, ...MAC_FACTS } : { ok: false, error: 'unknown command' }),
  }
  __setFleetConnectionsForTesting(() => new Map([['__local__', [conn]]]) as never)
}
const setFlag = (on: boolean) => fetch(`http://127.0.0.1:${port}/api/config`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ experimental: { wait_for_capable_host: on } }),
})

let seq = 0
/** A worker task with an idle session of its own (an automatic starter) and one TODO child. */
async function workerAndChild(title: string) {
  const { task: parent } = await addTask({ title, project: 'caps' })
  const { task: child } = await addTask({ title: `Child of ${title}`, project: 'caps', parent_task_id: parent.id } as never)
  seq += 1
  const sid = `44444444-5555-6666-7777-${String(seq).padStart(12, '0')}`
  await createSessionRecord(sid, parent.id, 'caps', '/repo/caps', { title: `Session ${seq}`, initialProcessStatus: 'idle' })
  return { parent, child: child.id, sid }
}
async function startAs(sid: string | undefined, taskId: string, body: Record<string, unknown>) {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
    body: JSON.stringify({ cwd: os.tmpdir(), expect_reply: false, ...body }),
  })
  return { status: res.status, json: await res.json() as Record<string, any> }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  process.env.WALNUT_START_QUEUE = '0'
  __setHostLoadProberForTesting(async () => ({
    cpus: 14, load: [1, 1, 1], cpuBusy: 0.1, memTotalBytes: 36 * 1024 ** 3, memAvailBytes: 20 * 1024 ** 3,
    diskPath: '/', diskFreeBytes: 500 * 1024 ** 3, diskTotalBytes: 1000 * 1024 ** 3, at: new Date().toISOString(),
  }))
  vi.spyOn(sessionRunner, 'startSession').mockImplementation(async (data: any) => {
    spawned.push(data.taskId)
    await updateTaskRaw(data.taskId, { phase: 'IN_PROGRESS' as never })
    return { claudeSessionId: data.preassignedSessionId as string, title: 'x' } as never
  })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  await recordProbedFacts('__local__', MAC_FACTS as never)
}, 60_000)

afterEach(async () => {
  __resetHostAdmissionForTesting()
  for (const t of await listTasks()) if (t.start_queue) await clearStartQueue(t.id, 'test cleanup')
  await setFlag(false)
})

afterAll(async () => {
  delete process.env.WALNUT_START_QUEUE
  __setFleetConnectionsForTesting(null)
  __setHostLoadProberForTesting(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const delivered = vi.spyOn(sendCore, 'deliverToSession')
const toldTo = (sid: string) => delivered.mock.calls.filter(([rec]) => rec.claudeSessionId === sid).map(([, o]) => o.busText).join('\n')

describe('flag off: a start for a machine that is away is refused as before', () => {
  it('409 no_capable_host, nothing queued, and the answer carries nothing new', async () => {
    macOnline(false)
    const { child, sid } = await workerAndChild('Off lead')
    const res = await startAs(sid, child, { host: '@ios', message: 'run the iOS tests' })
    expect(res.status).toBe(409)
    expect(res.json.error).toMatchObject({ code: 'no_capable_host', message: expect.stringContaining('Every host with ios is out of reach now') })
    expect(JSON.stringify(res.json)).not.toContain('outOfReach')
    expect((await getTask(child)).start_queue ?? undefined).toBeUndefined()
    expect(spawned).not.toContain(child)
  }, 30_000)
})

describe('flag on: an agent\'s start waits for a machine that has what it asks for', () => {
  it('queues while the Mac is away, says which machine it waits for, and starts on it once it is back', async () => {
    await setFlag(true)
    macOnline(false)
    const { child, sid } = await workerAndChild('Waiting lead')
    const res = await startAs(sid, child, { host: '@ios', message: 'run the iOS tests' })
    expect(res.status).toBe(202)
    expect(res.json).toMatchObject({ taskId: child, started: false, queued: { host: '@ios', reason: 'this machine is out of reach' } })
    const queued = await getTask(child)
    expect(queued.start_queue).toMatchObject({ host: '@ios', wait_for_host: true, params: { host: '@ios', cwd: os.tmpdir(), message: 'run the iOS tests' } })
    expect(queued.start_queue?.wait_for_slot).toBeUndefined()
    expect(taskExecution(queued as never)).toMatchObject({ state: 'queued' })
    const { syncUserStatuses } = await import('../../../src/core/user-status-sync.js')
    await syncUserStatuses(new Set([child]))
    expect((await getTask(child)).user_status?.waitingOn)
      .toBe('Waiting for a machine with ios (this machine is out of reach): Walnut starts it automatically when one is back')

    // The asker retries: the same wait, never a second entry or a new message.
    const again = await startAs(sid, child, { host: '@ios', message: 'another message' })
    expect(again).toMatchObject({ status: 202, json: { queued: { host: '@ios' } } })
    expect((await getTask(child)).start_queue).toMatchObject({ at: queued.start_queue!.at, params: { message: 'run the iOS tests' } })

    // Still away: the pass holds it.
    expect((await drainStartQueue()).held).toContain(child)
    expect(spawned).not.toContain(child)

    // Back: the next pass picks again and starts it there.
    macOnline(true)
    const pass = await drainStartQueue()
    expect(pass.started).toContain(child)
    expect(spawned).toContain(child)
    expect((await getTask(child)).start_queue ?? undefined).toBeUndefined()
  }, 60_000)

  it('a wait past its time fails loudly to its asker, saying how long it waited and for what', async () => {
    await setFlag(true)
    macOnline(false)
    const { child, sid } = await workerAndChild('Long wait lead')
    expect((await startAs(sid, child, { host: '@ios', message: 'x' })).status).toBe(202)
    const at = new Date(Date.now() - CAPABLE_HOST_WAIT_MS - 60_000).toISOString()
    await updateTaskRaw(child, (cur) => ({ start_queue: { ...cur.start_queue!, at } }))
    const pass = await drainStartQueue()
    expect(pass.failed).toContain(child)
    const after = await getTask(child)
    expect(after.start_queue ?? undefined).toBeUndefined()
    expect(after.last_start).toMatchObject({ state: 'failed', error: expect.stringMatching(/^It waited 12 hours for a machine with ios: Every host with ios is out of reach now/) })
    expect(toldTo(sid)).toContain('did not start: It waited 12 hours for a machine with ios')
  }, 60_000)

  it('turning the flag off ends a wait at the next pass, told to its asker', async () => {
    await setFlag(true)
    macOnline(false)
    const { child, sid } = await workerAndChild('Flag off mid-wait lead')
    expect((await startAs(sid, child, { host: '@ios', message: 'x' })).status).toBe(202)
    await setFlag(false)
    expect((await drainStartQueue()).failed).toContain(child)
    expect(toldTo(sid)).toContain('for a machine with ios')
  }, 60_000)

  it('task_create by an agent makes the task and its start waits (the op\'s own pick defers)', async () => {
    await setFlag(true)
    macOnline(false)
    const { sid } = await workerAndChild('Creating lead')
    const made = await executeOp('task_create', { title: 'iOS tests while the Mac sleeps', host: '@ios', message: 'run the iOS tests', cwd: os.tmpdir(), project: 'caps' },
      { apiBase: `http://127.0.0.1:${port}`, origin: LOCAL_ORIGIN, callerSid: sid }) as Record<string, any>
    const answer = (made.result ?? made) as Record<string, any>
    expect(JSON.stringify(answer), JSON.stringify(made).slice(0, 600)).toContain('waiting for a machine with ios')
    const id = String(answer.id ?? answer.taskId ?? answer.task?.id)
    expect((await getTask(id)).start_queue).toMatchObject({ host: '@ios', wait_for_host: true })
    // A person's create, or an agent's that quotes the user's words (they start now or not at all),
    // is refused before any task is made, as before.
    const before = (await listTasks()).length
    const quoted = await executeOp('task_create', { title: 'Asked now', host: '@ios', message: 'x', project: 'caps', user_request: 'run the ios tests now please' },
      { apiBase: `http://127.0.0.1:${port}`, origin: LOCAL_ORIGIN, callerSid: sid }) as Record<string, any>
    expect(quoted.ok).toBe(false)
    expect((await listTasks()).length).toBe(before)
    const person = await executeOp('task_create', { title: 'Person asks for iOS', host: '@ios', message: 'x' }, { apiBase: `http://127.0.0.1:${port}`, origin: LOCAL_ORIGIN }) as Record<string, any>
    expect(person.ok).toBe(false)
    expect((await listTasks()).length).toBe(before)
  }, 60_000)

  it('runs the start\'s own checks first: a completed task is refused now, never queued; a chosen folder is kept for the replay', async () => {
    await setFlag(true)
    macOnline(false)
    const { child, sid } = await workerAndChild('Checks lead')
    await updateTaskRaw(child, { phase: 'COMPLETE' as never })
    const done = await startAs(sid, child, { host: '@ios', message: 'x' })
    expect(done.status).toBe(409)
    expect(done.json.error).toMatchObject({ code: 'no_capable_host' })
    expect((await getTask(child)).start_queue ?? undefined).toBeUndefined()

    const other = await workerAndChild('Folder lead')
    const folder = `${os.tmpdir()}/capable-wait-${Date.now()}`
    expect((await startAs(other.sid, other.child, { host: '@ios', message: 'x', cwd: folder, create_cwd: true })).status).toBe(202)
    expect((await getTask(other.child)).start_queue?.params).toMatchObject({ host: '@ios', cwd: folder, createCwd: true })
  }, 60_000)

  it('a machine just back whose start fails for no answer stays waited for a few passes; an answer ends it, and says so plainly', async () => {
    await setFlag(true)
    const entry = { at: new Date().toISOString(), parent_id: 'p', caller_sid: 's', host: '@ios', wait_for_host: true as const, params: {} }
    const link = new Error('daemon command timeout')
    for (let i = 0; i < SHAKY_PASSES; i++) expect(await stillWaitingForHost(entry, link, 'shaky-task')).toBe(true)
    expect(await stillWaitingForHost(entry, link, 'shaky-task')).toBe(false)
    const answer = Object.assign(new Error('Unknown model "opsu"'), { statusCode: 400 })
    expect(await stillWaitingForHost(entry, answer, 'answered-task')).toBe(false)
    // Its asker reads the start's own failure, not a wait for a machine that came back.
    expect(endWords(entry, answer, 'Unknown model "opsu"')).toBe('Unknown model "opsu"')
  })

  it('never waits for a person\'s own start, or for something no machine has', async () => {
    await setFlag(true)
    macOnline(false)
    const { child, sid } = await workerAndChild('Refused lead')
    const person = await startAs(undefined, child, { host: '@ios', message: 'x' })
    expect(person.status).toBe(409)
    expect(person.json.error).toMatchObject({ code: 'no_capable_host' })
    const nobody = await startAs(sid, child, { host: '@gpu', message: 'x' })
    expect(nobody.status).toBe(409)
    expect(nobody.json.error.message).toContain('No host Walnut knows has gpu')
    expect((await getTask(child)).start_queue ?? undefined).toBeUndefined()
  }, 30_000)
})
