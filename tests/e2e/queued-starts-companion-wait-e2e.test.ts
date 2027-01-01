/**
 * A start whose turn comes after this Mac woke and before it read the journal of the cloud companion's machine
 * (src/core/offline-merge/companion-start-wait.ts) is not lost: whatever it waited for before, it keeps its place in
 * the start queue, counts as no failure, and runs once when the journal was read. A plain start that waited for a
 * place, a routine's run that did, and a routine fired straight at a task, which goes into the queue then (nothing
 * would bring a scheduled one again). Start now runs one at once. With the experiment off each starts at its turn.
 *
 * The real server, start queue, routine launch, wait and runner over the mock CLI; the journal's read is told, not drained.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-queued-companion-wait'))
const w = vi.hoisted(() => ({ on: true }))
vi.mock('../../src/core/replica-takeover.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/replica-takeover.js')>()),
  leaderExperimentOn: async (id: string) => id === 'companion_starts_sessions' && w.on,
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import type { Task } from '../../src/core/types.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { drainStartQueue } from '../../src/core/sessions/start-queue.js'
import { defaultRunStartDeps } from '../../src/core/routines/run-start-deps.js'
import { _setCompanionForTesting } from '../../src/core/offline-merge/companion-read.js'
import { _setCompanionUnreadSinceForTesting } from '../../src/core/offline-merge/companion-start-wait.js'
import { _resetJournalsReadForTesting, noteDrainEnded } from '../../src/core/offline-merge/journals-read.js'
import { CLOUD_BOX_HOST_ALIAS, setCloudBoxState } from '../../src/core/hosts/cloud-box-host.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const before = process.env.WALNUT_EPHEMERAL_BACKUP_LEADER
let server: HttpServer
let daemon: MockDaemon
let cwd = '', base = ''
let n = 0

const startsOf = (words: string) => daemon.getCommandHistoryFor('start').filter((c) => String(c.payload.message).includes(words)).length
/** A task this Mac made long before it was away, with no session. */
async function oldTask(title: string, more: Partial<Task> = {}): Promise<string> {
  const { task } = await addTask({ title, project: 'Slipway', source: 'local' } as never)
  await updateTaskRaw(task.id, { created_at: new Date(Date.now() - 86_400_000).toISOString(), ...more } as never, { source: 'test' })
  return task.id
}
/** One start in the queue for a place on this machine, as it stands there. */
const queuedFor = async (id: string, words: string, more: object = {}, fields: object = {}): Promise<void> => {
  await updateTaskRaw(id, { ...fields, start_queue: { at: new Date().toISOString(), parent_id: id, caller_sid: '', source: 'web', host: '__local__', reason: 'full', wait_for_slot: true, params: { message: words, cwd }, ...more } } as never, { source: 'test' })
}
/** A routine whose own time does not come during the test, and what its History says went wrong. */
let job = ''
const jobSays = async (): Promise<string> => JSON.stringify((await (await fetch(`${base}/api/routines/${job}`)).json() as { job: { state: unknown } }).job.state)
const routineRecord = () => { const at = new Date().toISOString(); return { job_id: job, job_name: 'Quay round', run_at: at, attempt_at: at, attempt: 1, state: 'starting' } }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-queued-wait-'))
  process.env.WALNUT_EPHEMERAL_BACKUP_LEADER = '1'
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://localhost:${typeof addr === 'object' && addr ? addr.port : 0}`
  _setCompanionForTesting({ configured: async () => true, read: async () => undefined })
  setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'ready', checkedAt: null })
  const made = await fetch(`${base}/api/routines`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    name: 'Quay round', enabled: true, schedule: { kind: 'every', everyMs: 86_400_000 }, executor: { type: 'claude-code', config: { instructions: 'Walk the quay.', cwd } },
  }) })
  job = (await made.json() as { job: { id: string } }).job.id
}, 60_000)
beforeEach(() => { w.on = true; n++; _resetJournalsReadForTesting(); _setCompanionUnreadSinceForTesting(null) })
afterAll(async () => {
  _setCompanionForTesting(null)
  setCloudBoxState(null)
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  for (const dir of [WALNUT_HOME, cwd]) await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  if (before === undefined) delete process.env.WALNUT_EPHEMERAL_BACKUP_LEADER
  else process.env.WALNUT_EPHEMERAL_BACKUP_LEADER = before
})

/** Its turn comes twice before the journal was read: it is as it was, and nothing of it failed. Then it runs, once. */
async function keepsItsPlace(id: string, words: string): Promise<void> {
  const stood = (await getTask(id)).start_queue
  expect(stood).toBeTruthy()
  for (let i = 0; i < 2; i++) {
    const r = await drainStartQueue()
    expect(r.held).toContain(id)
    expect(r.failed).toEqual([])
  }
  const waiting = await getTask(id)
  expect(waiting.start_queue).toEqual(stood)
  expect(waiting.last_start?.state).not.toBe('failed')
  expect(waiting.routine_start?.state ?? 'starting').toBe('starting')
  expect(waiting.phase).not.toBe('NEED_ACTION')
  expect(await jobSays()).not.toContain('"status":"error"')
  expect(startsOf(words)).toBe(0)
  noteDrainEnded([CLOUD_BOX_HOST_ALIAS], false)
  expect((await drainStartQueue()).started).toContain(id)
  await vi.waitFor(() => expect(startsOf(words)).toBe(1), { timeout: 15_000 })
  expect((await getTask(id)).start_queue).toBeFalsy()
  await drainStartQueue()
  expect(startsOf(words)).toBe(1)
}

describe('a start whose turn comes before the companion\'s journal was read', () => {
  it('a plain one that waited for a place', async () => {
    const words = `coil the ropes ${n}`
    const id = await oldTask('Coil the ropes')
    await queuedFor(id, words)
    await keepsItsPlace(id, words)
  }, 60_000)

  it('one from before starts said what they wait for', async () => {
    const words = `tar the seams ${n}`
    const id = await oldTask('Tar the seams')
    await queuedFor(id, words, { wait_for_slot: undefined })
    await keepsItsPlace(id, words)
  }, 60_000)

  it('a routine\'s run that waited for a place', async () => {
    const words = `walk the quay ${n}`
    const id = await oldTask('Walk the quay')
    await queuedFor(id, words, { routine: { message: words, cwd, source: 'routine', jobId: job } }, { routine_start: routineRecord() })
    await keepsItsPlace(id, words)
  }, 60_000)

  it('holds back none that does not wait for it: a start behind it runs in the same pass, and it keeps its place', async () => {
    const first = `net the pond ${n}`, second = `sweep the jetty ${n}`
    const held = await oldTask('Net the pond')
    await queuedFor(held, first, { routine: { message: first, cwd, source: 'routine', jobId: job }, at: new Date(Date.now() - 60_000).toISOString() }, { routine_start: routineRecord() })
    const { task: fresh } = await addTask({ title: 'Sweep the jetty', project: 'Slipway', source: 'local' } as never)
    await queuedFor(fresh.id, second, { source: undefined }) // an automatic start: a person's waits behind nobody
    const pass = await drainStartQueue()
    expect(pass.held).toContain(held)
    expect({ started: pass.started.includes(fresh.id), held: pass.held.includes(fresh.id), failed: pass.failed }).toEqual({ started: true, held: false, failed: [] })
    await vi.waitFor(() => expect(startsOf(second)).toBe(1), { timeout: 15_000 })
    await keepsItsPlace(held, first)
  }, 60_000)

  it('a routine fired at the task itself: it goes into the queue, and the same fire again is that one', async () => {
    const words = `sound the horn ${n}`
    const id = await oldTask('Sound the horn')
    const fire = (message = words) => defaultRunStartDeps().launch({ message, cwd, source: 'routine-trigger', jobId: job }, { existingTaskId: id })
    // The clock's line and a trigger's delivery are not held for it: the wait itself ends only further down.
    expect(await fire()).toMatchObject({ queued: true, task: { id } })
    expect((await getTask(id)).start_queue).toMatchObject({ wait_for_companion: true, routine: { message: words, jobId: job } })
    expect(await fire()).toMatchObject({ queued: true })
    // Another message is not taken in its name: its sender keeps it, and hears so.
    await expect(fire('sound it twice')).rejects.toThrow('has not been accepted yet')
    await keepsItsPlace(id, words)
  }, 60_000)

  it('Start now runs a routine\'s waiting run at once', async () => {
    const words = `raise the flag ${n}`
    const id = await oldTask('Raise the flag')
    await queuedFor(id, words, { routine: { message: words, cwd, source: 'routine', jobId: job } }, { routine_start: routineRecord() })
    const res = await fetch(`${base}/api/v1/tasks/${id}/start-queue/start`, { method: 'POST' })
    expect(res.status, await res.text()).toBeLessThan(300)
    await vi.waitFor(() => expect(startsOf(words)).toBe(1), { timeout: 15_000 })
    expect((await getTask(id)).routine_start?.state).not.toBe('failed')
  }, 60_000)

  it('with the experiment off each starts at its turn, and a fired one at once', async () => {
    w.on = false
    const [plain, run, fired] = [`plain off ${n}`, `routine off ${n}`, `fired off ${n}`]
    const a = await oldTask('Plain, off'), b = await oldTask('Routine, off'), c = await oldTask('Fired, off')
    await queuedFor(a, plain)
    await queuedFor(b, run, { routine: { message: run, cwd, source: 'routine', jobId: job } }, { routine_start: routineRecord() })
    expect((await drainStartQueue()).started.sort()).toEqual([a, b].sort())
    expect((await defaultRunStartDeps().launch({ message: fired, cwd, source: 'routine-trigger' }, { existingTaskId: c })).queued).toBeUndefined()
    await vi.waitFor(() => expect([plain, run, fired].map(startsOf)).toEqual([1, 1, 1]), { timeout: 15_000 })
  }, 60_000)
})
