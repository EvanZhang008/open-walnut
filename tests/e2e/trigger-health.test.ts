/**
 * Who hears about a trigger whose check is in trouble, through the real server
 * (2026-10-09: a check failed five times in a row over one over-long item id, the
 * trigger was stopped, and nobody noticed for 20 hours).
 *
 * The daemon's reports are handed to the real sink (what the socket handler does);
 * the session notices are asserted where they land, the mock daemon's writes and
 * spawns for the target task's session (or its lead's). The user hears none of it
 * (2026-11-02, the user: a completed task's stopped trigger wrote him a letter):
 * no bell and no letter is asserted in their stores.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-trigger-health-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { setTriggerDaemonLookupForTest, type TriggerDaemon } from '../../src/core/routines/trigger-daemon.js'
import { handleTriggerChecked, handleTriggerFired, _fireStrainRechecksForTest, _resetStrainRechecksForTest, _strainRechecksPendingForTest } from '../../src/core/routines/trigger-events.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../src/lib/sleep-ledger.js'
import { listNotifications } from '../../src/core/notifications/store.js'
import { listLetters } from '../../src/core/human-inbox/store.js'
import { HOST_SHELL_BROKEN_METRIC } from '../../src/core/hosts/shell-broken-count.js'
import { snapshot } from '../../src/core/observability/metrics.js'
import { MAX_CONSECUTIVE_CHECK_ERRORS, type TriggerCheckedEvent } from '../../src/providers/trigger-check-core.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const MIN = 60_000

let server: HttpServer
let port: number
let daemon: MockDaemon

const fakeDaemon: TriggerDaemon = {
  host: '__local__',
  hasCapability: (cap) => cap === 'triggers-v1',
  triggersPushed: true,
  async send() { return { ok: true } },
}

async function req(method: string, p: string, body?: unknown) {
  const res = await fetch(`http://localhost:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, json: await res.json().catch(() => null) as any }
}

async function jobState(id: string) {
  return (await req('GET', `/api/routines/${id}`)).json.job
}

/** Every text that reached a session's CLI, by a stdin write or on a spawn. */
function textsToSessions(): Array<{ sid: string; text: string }> {
  const written = daemon.getFifoWrites().map((w) => ({ sid: w.sid, text: w.message }))
  const spawned = daemon.getCommandHistoryFor('start')
    .filter((c) => c.payload.deferMessage !== true)
    .map((c) => ({ sid: String(c.payload.sid ?? ''), text: String(c.payload.message ?? '') }))
  return [...written, ...spawned]
}

/** The trigger notices one trigger sent, by outcome. One delivery can show as a write AND a spawn: count texts once. */
function notices(triggerId: string, outcome: string): string[] {
  const texts = textsToSessions()
    .map((c) => c.text)
    .filter((t) => t.includes('<walnut-message kind="notification"') && t.includes(`outcome="${outcome}"`) && t.includes(`(${triggerId})`))
  return [...new Set(texts)]
}

async function waitFor<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let v = await read()
  while (!ok(v) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
    v = await read()
  }
  return v
}

const settle = (ms = 600) => new Promise((r) => setTimeout(r, ms))

async function lettersAbout(name: string) {
  return (await listLetters()).letters.filter((l) => l.subject.includes(`"${name}"`) || (l.textPreview ?? '').includes(`"${name}"`))
}

/** Nothing about this trigger reached the user: no bell, no letter. */
async function userHeardNothing(id: string, name: string) {
  expect((await listNotifications()).feed.filter((n) => n.dedupKey.includes(id) || n.title.includes(`"${name}"`))).toEqual([])
  expect(await lettersAbout(name)).toEqual([])
}

function checked(id: string, atMs: number, outcome: TriggerCheckedEvent['outcome'], extra: Partial<TriggerCheckedEvent> = {}) {
  return handleTriggerChecked('__local__', {
    type: 'trigger.checked', id, atMs, outcome, durationMs: 7, nextRunAtMs: atMs + 5 * MIN, consecutiveErrors: 0,
    ...(outcome === 'error' ? { error: 'exit 1: items[3].id is too long' } : {}),
    ...extra,
  })
}

async function newTask(title: string): Promise<string> {
  const r = await req('POST', '/api/tasks', { title, project: 'Trigger health e2e' })
  expect(r.status).toBe(201)
  return r.json.id ?? r.json.task?.id
}

/** A task led by `leadId` (its subtask). */
async function newSubtask(title: string, leadId: string): Promise<string> {
  const id = await newTask(title)
  const { updateTaskRaw } = await import('../../src/core/task-manager.js')
  await updateTaskRaw(id, { parent_task_id: leadId }, { source: 'test' })
  return id
}

async function newSession(taskId: string, sid: string, status: 'stopped' | 'idle'): Promise<void> {
  const { createSessionRecord } = await import('../../src/core/session-tracker.js')
  await createSessionRecord(sid, taskId, 'Trigger health e2e', '/tmp', {
    host: '__local__', title: 'Watch the pipeline', initialProcessStatus: status, initialStatusReason: 'expected_teardown',
  })
}

async function newTrigger(name: string, taskId: string): Promise<string> {
  const r = await req('POST', '/api/routines', {
    name,
    schedule: { kind: 'every', everyMs: 5 * MIN },
    check: { run: `bash ~/.open-walnut/triggers/${name.replace(/\W+/g, '-')}/check.sh` },
    executor: { type: 'session', config: { target: taskId, prompt: 'Check the pipeline.' } },
  })
  expect(r.status).toBe(201)
  return r.json.job.id
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  setTriggerDaemonLookupForTest(() => fakeDaemon)
}, 60_000)

afterAll(async () => {
  setTriggerDaemonLookupForTest(null)
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a check that keeps failing', () => {
  let taskId = ''
  let id = ''
  const t0 = Date.now()

  beforeAll(async () => {
    taskId = await newTask('pipeline watch target')
    await newSession(taskId, 'th-session-main', 'stopped')
    id = await newTrigger('pipeline watch', taskId)
  })

  it('the first failure tells the session: the error, the trigger id, the run time, and how to try a fix', async () => {
    await checked(id, t0, 'error')
    const [notice] = await waitFor(() => notices(id, 'check_failed'), (n) => n.length > 0)
    expect(notice).toBeTruthy()
    expect(notice).toContain('from="Trigger: pipeline watch"')
    expect(notice).toContain(`Your trigger "pipeline watch" (${id}) check failed on this machine at ${new Date(t0).toISOString()} after 7 ms.`)
    expect(notice).toContain('items[3].id is too long')
    expect(notice).toContain(`After ${MAX_CONSECUTIVE_CHECK_ERRORS} failures in a row Walnut stops the trigger.`)
    expect(notice).toContain(`walnut tools call trigger_test '{"run":"bash ~/.open-walnut/triggers/pipeline-watch/check.sh","id":"${id}"}'`)
    // It went to THAT task's session (resumed cold: it was stopped).
    expect(textsToSessions().find((c) => c.text === notice)?.sid).toBe('th-session-main')
    await userHeardNothing(id, 'pipeline watch')
  })

  it('the second failure tells no one; the third tells the task again, once per run', async () => {
    await checked(id, t0 + 5 * MIN, 'error')
    await settle()
    expect(notices(id, 'check_failed')).toHaveLength(1)
    expect(notices(id, 'check_failing')).toHaveLength(0)

    await checked(id, t0 + 10 * MIN, 'error')
    const [failing] = await waitFor(() => notices(id, 'check_failing'), (n) => n.length > 0)
    expect(failing).toContain(`Your trigger "pipeline watch" (${id}) keeps failing: 3 checks in a row failed on this machine since ${new Date(t0).toISOString()}.`)
    expect(failing).toContain('items[3].id is too long')
    expect(textsToSessions().find((c) => c.text === failing)?.sid).toBe('th-session-main')

    // The fourth tells nothing more: one notice per run of failures.
    await checked(id, t0 + 15 * MIN, 'error')
    await settle()
    expect(notices(id, 'check_failing')).toHaveLength(1)
    expect(notices(id, 'check_failed')).toHaveLength(1)
    await userHeardNothing(id, 'pipeline watch')
  })

  it('the fifth stops it: the task is told, the user hears nothing', async () => {
    await checked(id, t0 + 20 * MIN, 'error')
    const job = await jobState(id)
    expect(job.enabled).toBe(false)

    const [stop] = await waitFor(() => notices(id, 'trigger_disabled'), (n) => n.length > 0)
    expect(stop).toContain(`Walnut stopped your trigger "pipeline watch" (${id})`)
    expect(stop).toContain(`failed ${MAX_CONSECUTIVE_CHECK_ERRORS} times in a row, from ${new Date(t0).toISOString()} to ${new Date(t0 + 20 * MIN).toISOString()}`)
    expect(stop).toContain(`walnut tools call trigger_resume '{"id":"${id}"}'`)
    expect(stop).not.toContain('letter')
    expect(textsToSessions().find((c) => c.text === stop)?.sid).toBe('th-session-main')
    await userHeardNothing(id, 'pipeline watch')
  })

  it('a second stop after a resume is news again: the task is told again', async () => {
    const r = await req('PATCH', `/api/routines/${id}`, { enabled: true })
    expect(r.status).toBe(200)
    const t1 = t0 + 2 * 60 * MIN
    // A resume starts the count over: one failure does not stop it, and it is
    // reported again (inside the 6h limit: the resume starts that over too).
    await checked(id, t1, 'error')
    expect((await jobState(id)).enabled).toBe(true)
    expect((await jobState(id)).state.consecutiveErrors).toBe(1)
    await waitFor(() => notices(id, 'check_failed'), (n) => n.length >= 2)
    expect(notices(id, 'check_failed')).toHaveLength(2)
    for (let i = 1; i < MAX_CONSECUTIVE_CHECK_ERRORS; i++) await checked(id, t1 + i * 5 * MIN, 'error')
    expect((await jobState(id)).enabled).toBe(false)
    await waitFor(() => notices(id, 'trigger_disabled'), (n) => n.length >= 2)
    expect(notices(id, 'trigger_disabled')).toHaveLength(2)
    await userHeardNothing(id, 'pipeline watch')
  })
})

// 2026-11-08, a trigger sweep: checks killed at their limit read "check timed out after 434s",
// which named neither the limit nor what to change.
describe('a check killed at its time limit', () => {
  it('the session hears it was killed at the limit, with the limit, and what to change', async () => {
    const taskId = await newTask('build watch target')
    await newSession(taskId, 'th-session-limit', 'stopped')
    const r = await req('POST', '/api/routines', {
      name: 'build watch',
      schedule: { kind: 'every', everyMs: 5 * MIN },
      check: { run: 'bash ~/.open-walnut/triggers/build/check.sh', timeoutSeconds: 120 },
      executor: { type: 'session', config: { target: taskId, prompt: 'Check the build.' } },
    })
    const id = r.json.job.id
    const t0 = Date.now()
    await checked(id, t0, 'error', { error: 'check timed out after 120s', durationMs: 120_400 })
    const [notice] = await waitFor(() => notices(id, 'check_failed'), (n) => n.length > 0)
    expect(notice).toContain(`Your trigger "build watch" (${id}) check failed on this machine at ${new Date(t0).toISOString()}: the host killed it at its 120 s time limit.`)
    expect(notice).toContain('Error:\ncheck killed at the 120 s limit (timeoutSeconds): it was still running')
    expect(notice).toContain("its timeouts times its retries fit inside 120 s, or give it a larger timeoutSeconds (at most 300; trigger_update changes an armed trigger's in place)")
    expect(notice).toContain(`walnut tools call trigger_update '{"id":"${id}","timeoutSeconds":240}'`)
    expect(notice).not.toContain('timed out after')
    await userHeardNothing(id, 'build watch')
  })
})

describe('a check that failed just after this machine woke (2026-12-21)', () => {
  // The server's machine slept 835 s and woke a second ago: its clocks say so (lib/sleep-ledger.ts).
  const SLEPT = 835_000
  let wokeAt = 0
  beforeAll(() => {
    // The last look before the lid closed: the wall clock read 835 s ago, the monotonic one now.
    let behind = SLEPT
    __resetSleepLedgerForTest({ now: () => Date.now() - behind, monoNow: () => Date.now() })
    behind = 0
    noteSleepSinceLastLook()
    wokeAt = Date.now()
  })
  afterAll(() => { _resetStrainRechecksForTest(); __resetSleepLedgerForTest(null) })

  it('wakes no session, counts no strike, says nothing to the user, and runs the check again; a re-run still owed reaches the host', async () => {
    const taskId = await newTask('wake watch target')
    await newSession(taskId, 'th-session-wake', 'stopped')
    const id = await newTrigger('wake watch', taskId)
    const sends = vi.spyOn(fakeDaemon, 'send')
    const at = wokeAt + 1_000
    await checked(id, at, 'error', { error: 'check timed out after 30s', durationMs: 30_400, nextRunAtMs: at + 60 * MIN })
    await settle()
    expect(notices(id, 'check_failed')).toEqual([])
    expect(notices(id, 'check_machine_fault')).toEqual([])
    expect(textsToSessions().filter((c) => c.text.includes(`(${id})`))).toEqual([])
    expect((await jobState(id)).state.consecutiveErrors ?? 0).toBe(0)
    await userHeardNothing(id, 'wake watch')
    expect(_strainRechecksPendingForTest()).toContain(id)

    sends.mockClear()
    await _fireStrainRechecksForTest()
    expect(_strainRechecksPendingForTest()).not.toContain(id)
    expect(sends.mock.calls.map((c) => JSON.stringify(c))).toEqual(expect.arrayContaining([expect.stringContaining(id)]))
    sends.mockRestore()
  })

  it('a re-run for a trigger paused since is not sent', async () => {
    const taskId = await newTask('paused wake watch target')
    const id = await newTrigger('paused wake watch', taskId)
    const at = wokeAt + 2_000
    await checked(id, at, 'error', { error: 'check timed out after 30s', durationMs: 30_400, nextRunAtMs: at + 60 * MIN })
    expect(_strainRechecksPendingForTest()).toContain(id)
    expect((await req('POST', `/api/routines/${id}/toggle`)).json.job?.enabled ?? false).toBe(false)
    const sends = vi.spyOn(fakeDaemon, 'send')
    sends.mockClear()
    await _fireStrainRechecksForTest()
    expect(sends.mock.calls.filter((c) => JSON.stringify(c).includes(`"${id}"`) && JSON.stringify(c).includes('triggers.run'))).toEqual([])
    sends.mockRestore()
  })
})

describe('who hears when the owner cannot', () => {
  it('two failures 30 minutes apart are enough; a task with no session is told through its lead', async () => {
    const leadId = await newTask('slow watch lead')
    await newSession(leadId, 'th-session-slow-lead', 'idle')
    const taskId = await newSubtask('slow watch target', leadId)
    const id = await newTrigger('slow watch', taskId)
    const t0 = Date.now()
    await checked(id, t0, 'error')
    await checked(id, t0 + 29 * MIN, 'error')
    await settle()
    expect(notices(id, 'check_failing')).toHaveLength(0)
    await checked(id, t0 + 31 * MIN, 'error')
    const [failing] = await waitFor(() => notices(id, 'check_failing'), (n) => n.length > 0)
    expect(failing).toContain(`The trigger "slow watch" (${id}) of your team's task "slow watch target" (${taskId}), which has no session that could be told, keeps failing: 3 checks in a row failed`)
    expect(failing).toContain(`walnut tools call trigger_pause '{"id":"${id}"}'`)
    expect(textsToSessions().find((c) => c.text === failing)?.sid).toBe('th-session-slow-lead')

    await checked(id, t0 + 36 * MIN, 'quiet', { reason: 'all-seen' })
    expect((await jobState(id)).state.consecutiveErrors).toBe(0)
    await userHeardNothing(id, 'slow watch')
  })

  it('a fire after failures starts the count over: it was a check that worked', async () => {
    const taskId = await newTask('busy watch target')
    await newSession(taskId, 'th-session-busy', 'stopped')
    const id = await newTrigger('busy watch', taskId)
    const t0 = Date.now()
    for (let i = 0; i < 3; i++) await checked(id, t0 + i * 5 * MIN, 'error')
    await waitFor(() => notices(id, 'check_failing'), (n) => n.length > 0)
    await handleTriggerFired('__local__', {
      type: 'trigger.fired', id, epoch: 'busy-epoch', seq: 1, atMs: Date.now(),
      items: [{ id: 'msg-1' }], durationMs: 3, nextRunAtMs: Date.now() + 5 * MIN,
    })
    expect((await jobState(id)).state.consecutiveErrors).toBe(0)
    await userHeardNothing(id, 'busy watch')
  })

  it('a source that fails now and then wakes its session at most once in 6 hours', async () => {
    const taskId = await newTask('flaky watch target')
    await newSession(taskId, 'th-session-flaky', 'stopped')
    const id = await newTrigger('flaky watch', taskId)
    const t0 = Date.now()
    await checked(id, t0, 'error')
    await waitFor(() => notices(id, 'check_failed'), (n) => n.length > 0)
    await checked(id, t0 + 5 * MIN, 'quiet', { reason: 'fire-false' })
    await checked(id, t0 + 60 * MIN, 'error', { error: 'exit 7: network down' })
    await settle()
    expect(notices(id, 'check_failed')).toHaveLength(1)
    await checked(id, t0 + 65 * MIN, 'quiet', { reason: 'fire-false' })
    await checked(id, t0 + 7 * 60 * MIN, 'error', { error: 'exit 7: network down again' })
    const after = await waitFor(() => notices(id, 'check_failed'), (n) => n.length >= 2)
    expect(after).toHaveLength(2)
    expect(after.some((t) => t.includes('network down again'))).toBe(true)
  })

  it('a completed task\'s trigger is paused; resumed by hand, its stop goes to the lead, never to the user (the 2026-11-02 report)', async () => {
    const leadId = await newTask('closed watch lead')
    await newSession(leadId, 'th-session-closed-lead', 'idle')
    const taskId = await newSubtask('closed watch target', leadId)
    await newSession(taskId, 'th-session-closed', 'stopped')
    const id = await newTrigger('closed watch', taskId)
    const done = await req('POST', `/api/tasks/${taskId}/complete`, {})
    expect(done.status).toBeLessThan(300)
    // The completion paused it (trigger-completion-pause.ts).
    expect((await waitFor(() => jobState(id), (j) => j.enabled === false)).enabled).toBe(false)
    // The person resumes it on the done task anyway; its check script is then deleted.
    expect((await req('PATCH', `/api/routines/${id}`, { enabled: true })).status).toBe(200)
    await settle()
    expect((await jobState(id)).enabled).toBe(true)
    const t0 = Date.now()
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS; i++) {
      await checked(id, t0 + i * 5 * MIN, 'error', { error: 'exit 127: bash: check.sh: No such file or directory' })
    }
    expect((await jobState(id)).enabled).toBe(false)
    const [stop] = await waitFor(() => notices(id, 'trigger_disabled'), (n) => n.length > 0)
    expect(stop).toContain(`Walnut stopped the trigger "closed watch" (${id}) of your team's task "closed watch target" (${taskId}), which is complete:`)
    expect(stop).toContain(`walnut tools call trigger_delete '{"id":"${id}"}'`)
    expect(textsToSessions().find((c) => c.text === stop)?.sid).toBe('th-session-closed-lead')
    // The completed task's own session hears nothing, and the user nothing at all.
    expect(textsToSessions().filter((c) => c.sid === 'th-session-closed' && c.text.includes(`(${id})`))).toEqual([])
    await userHeardNothing(id, 'closed watch')
  })

  it('nobody to tell is only logged: no bell, no letter', async () => {
    const taskId = await newTask('lonely watch target')
    const id = await newTrigger('lonely watch', taskId)
    const t0 = Date.now()
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS; i++) await checked(id, t0 + i * 5 * MIN, 'error')
    expect((await jobState(id)).enabled).toBe(false)
    await settle()
    expect(notices(id, 'trigger_disabled')).toHaveLength(0)
    await userHeardNothing(id, 'lonely watch')
  })
})

describe('a check that failed on a host that can run no command (2026-12-22)', () => {
  it('wakes no session, counts no strike, says nothing to the user, and is counted for the host\'s own alarm', async () => {
    const taskId = await newTask('shell watch target')
    await newSession(taskId, 'th-session-shell', 'stopped')
    const id = await newTrigger('shell watch', taskId)
    const counted = () => snapshot().series.find((s) => s.name === HOST_SHELL_BROKEN_METRIC && s.labels?.host === '__local__')?.count ?? 0
    const before = counted()
    const t0 = Date.now()
    for (let i = 0; i < 7; i++) {
      await checked(id, t0 + i * MIN, 'error', { error: 'exit 126: /usr/bin/env: bash: File name too long', fault: 'host_shell' })
    }
    await settle()
    expect(textsToSessions().filter((c) => c.text.includes(`(${id})`))).toEqual([])
    const job = await jobState(id)
    expect(job.state.consecutiveErrors ?? 0).toBe(0)
    expect(job.enabled).toBe(true)
    await userHeardNothing(id, 'shell watch')
    expect(counted() - before).toBe(7)
  })
})

describe('output the daemon repaired', () => {
  const slip = 'items[0].id was 490 chars (over 200); the daemon shortened it to a stable id and kept the original in "fullId"'

  it('a quiet check that needed repairs is not an error, lands on the History row, and tells a live session once a day', async () => {
    const taskId = await newTask('repaired watch target')
    await newSession(taskId, 'th-session-live', 'idle')
    const id = await newTrigger('repaired watch', taskId)
    const t0 = Date.now()
    const warnings = [slip]
    await checked(id, t0, 'quiet', { reason: 'all-seen', warnings })
    const job = await jobState(id)
    expect(job.state.consecutiveErrors ?? 0).toBe(0)
    expect(job.state.checkLog[0]).toMatchObject({ outcome: 'quiet', warnings })
    const [notice] = await waitFor(() => notices(id, 'check_repaired'), (n) => n.length > 0)
    expect(notice).toContain('broke the output contract, and Walnut repaired it')
    expect(notice).toContain('items[0].id was 490 chars')

    await checked(id, t0 + 5 * MIN, 'quiet', { reason: 'all-seen', warnings })
    await settle()
    expect(notices(id, 'check_repaired')).toHaveLength(1)
    // The mock CLI ends after its turn; a day later the session is live again.
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    await untilSessionSettled('th-session-live', { timeout: 10_000 })
    await updateSessionRecord('th-session-live', { process_status: 'idle' })
    await checked(id, t0 + 25 * 60 * MIN, 'quiet', { reason: 'all-seen', warnings })
    await waitFor(() => notices(id, 'check_repaired'), (n) => n.length >= 2)
    expect(notices(id, 'check_repaired')).toHaveLength(2)
  })

  it('a stopped session is never woken for repairs', async () => {
    const taskId = await newTask('repaired stopped target')
    await newSession(taskId, 'th-session-stopped-repair', 'stopped')
    const id = await newTrigger('repaired stopped', taskId)
    await checked(id, Date.now(), 'quiet', { reason: 'all-seen', warnings: ['1 item dropped, the first because items[2] must be an object with a string "id"'] })
    await settle()
    expect(notices(id, 'check_repaired')).toHaveLength(0)
  })

  it('a fire carries its repairs in the envelope and on the History row', async () => {
    const taskId = await newTask('repaired fire target')
    await newSession(taskId, 'th-session-fire', 'stopped')
    const id = await newTrigger('repaired fire', taskId)
    const warnings = ['items[0].id was 490 chars (over 200); the daemon shortened it to a stable id and kept the original in "fullId"']
    await handleTriggerFired('__local__', {
      type: 'trigger.fired', id, epoch: 'th-epoch', seq: 1, atMs: Date.now(),
      items: [{ id: 'acme/approval~0123456789abcdef', fullId: 'acme/approval/'.repeat(35) }],
      durationMs: 3, nextRunAtMs: Date.now() + 5 * MIN, warnings,
    })
    const envelope = await waitFor(
      () => textsToSessions().map((c) => c.text).find((t) => t.includes('<walnut-message kind="trigger"') && t.includes('Trigger: repaired fire')),
      (t) => !!t,
    )
    expect(envelope).toContain('The check script broke the output contract, and Walnut repaired it (fix the script):')
    expect(envelope).toContain('acme/approval~0123456789abcdef')
    const job = await jobState(id)
    expect(job.state.fireLog[0]).toMatchObject({ outcome: 'fired', warnings })
    expect(job.state.warningNoticeAtMs).toBeGreaterThan(0)
  })
})

describe('a check that could not read its source, told on the task\'s next message (2026-12-28)', () => {
  const REASON = 'could not read: HTTP 401 Unauthenticated'
  const blind = (id: string, atMs: number) => checked(id, atMs, 'error', { error: REASON, unreadable: true })
  /** The next message into the session, as its CLI reads it. */
  async function nextMessage(sid: string, words: string): Promise<string> {
    const { sendMessageToSession } = await import('../../src/core/session-message-queue.js')
    await sendMessageToSession(sid, words, { source: 'ui' })
    const seen = await waitFor(() => textsToSessions().filter((c) => c.sid === sid && c.text.includes(words)), (v) => v.length > 0)
    expect(seen.length).toBeGreaterThan(0)
    await untilSessionSettled(sid).catch(() => {})
    return seen[0].text
  }

  it('is not told once the check reads again; the next time it is, though a telling was limited to once in hours', async () => {
    const taskId = await newTask('sign-in watch target')
    await newSession(taskId, 'th-session-blind', 'stopped')
    const id = await newTrigger('sign-in watch', taskId)
    const t0 = Date.now() - 10 * 60 * MIN
    await blind(id, t0)
    await blind(id, t0 + 40 * MIN)
    const { heldNoticeKeys } = await import('../../src/core/sessions/held-notices.js')
    await waitFor(() => heldNoticeKeys('th-session-blind'), (k) => k.length > 0)
    expect(heldNoticeKeys('th-session-blind')).toEqual(['riding-notices'])
    expect(textsToSessions().filter((c) => c.text.includes(`(${id})`))).toEqual([])

    await checked(id, t0 + 60 * MIN, 'quiet')
    expect(await nextMessage('th-session-blind', 'BLIND WALK ONE')).not.toContain('Trigger cannot read')
    await waitFor(async () => (await jobState(id)).state.unreadableToldAtMs, (v) => v === undefined)

    await blind(id, t0 + 80 * MIN)
    await blind(id, t0 + 120 * MIN)
    await waitFor(() => heldNoticeKeys('th-session-blind'), (k) => k.length > 0)
    const text = await nextMessage('th-session-blind', 'BLIND WALK TWO')
    expect(text.split('title="Trigger cannot read"')).toHaveLength(2)
    expect(text).toContain(`(${id})`)
    expect(text).toContain(`since ${new Date(t0 + 80 * MIN).toISOString()}`)
    await userHeardNothing(id, 'sign-in watch')
  })
})

// Last in the file: it makes a Main, which every task with no lead of its own then follows.
describe('who above the task hears it (2026-11-02 review)', () => {
  it('a stopped lead is not woken, and Main is never told as a task\'s lead', async () => {
    const { updateTaskRaw } = await import('../../src/core/task-manager.js')
    const mainId = await newTask('org main')
    await updateTaskRaw(mainId, { org_role: 'main' }, { source: 'test' })
    await newSession(mainId, 'th-session-org-main', 'idle')
    const leadId = await newTask('stopped lead')
    await newSession(leadId, 'th-session-stopped-lead', 'stopped')
    const taskId = await newSubtask('under a stopped lead', leadId)
    const id = await newTrigger('stopped lead watch', taskId)
    const t0 = Date.now()
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS; i++) await checked(id, t0 + i * 5 * MIN, 'error')
    expect((await jobState(id)).enabled).toBe(false)
    await settle()
    expect(notices(id, 'trigger_disabled')).toHaveLength(0)
    expect(textsToSessions().filter((c) => c.text.includes(`(${id})`)).map((c) => c.sid)).toEqual([])
    await userHeardNothing(id, 'stopped lead watch')
  })
})
