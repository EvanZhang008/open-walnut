/**
 * Work that needs a Mac's tools, started on a leader that is no Mac (a leader switch moved it to a
 * Linux box; src/core/hosts/mac-tools-place.ts): the start goes to the old leader, a Mac host now,
 * over its daemon link, and never runs on the Linux box. With that Mac out of reach a person's start
 * is refused, naming the Mac and why, and nothing starts anywhere; an agent's start waits for it in
 * the start queue (wait_for_capable_host) and starts there once it is back. A brief whose words alone
 * name the phone runs here when no Mac takes it, its first message saying so; a `host:local` tag keeps
 * it here, saying so. A resume Walnut makes by itself of such a session here is held for the Mac
 * (sessions/mac-resume-hold.ts): its status says why, an agent's send waits, a person's goes on here,
 * and the queue's pass offers it to the Mac once it is back.
 *
 * Real: the server, the start route, placement, admission, the session runner and the host link.
 * Fake: the daemon on the other end of the link (MockDaemon: one for every host, as the test's
 * daemon URL is; the Mac's link is a connection of its own to it, where an SSH tunnel would be), the Mac's facts (recorded as its daemon reports them), its Claude Code check and
 * its load (a prober, so "out of reach" is under the test's control). The leader's platform is
 * pinned to linux (own-machine.ts WALNUT_LEADER_PLATFORM).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'linux' })
vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-mac-tools-start'))
// The Mac's daemon link: its own connection to the mock daemon, as an SSH tunnel would give it.
const MAC = vi.hoisted(() => ({ url: '', conn: null as null | { connected: boolean; disconnect: () => void } }))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/providers/daemon-connection.js')>()
  return {
    ...real,
    getDaemonConnection: async (hostKey: string, target: Parameters<typeof real.getDaemonConnection>[1]) => {
      if (hostKey !== 'studio' || !MAC.url) return real.getDaemonConnection(hostKey, target)
      if (!MAC.conn?.connected) {
        const c = new real.DaemonConnection('studio', null)
        await c.connectDirect(MAC.url)
        MAC.conn = c
      }
      return MAC.conn as unknown as InstanceType<typeof real.DaemonConnection>
    },
  }
})
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({ content: [{ type: 'text', text: 'Simulator tests' }], stopReason: 'end_turn' })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { drainStartQueue } from '../../src/core/sessions/start-queue.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { recordProbedFacts } from '../../src/core/hosts/host-profile.js'
import { setHostReadinessForTest } from '../../src/core/hosts/host-readiness.js'
import { __setHostLoadProberForTesting } from '../../src/core/hosts/host-loads.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { executeOp } from '../../src/ops/index.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const MOCK_CLI = path.join(REPO, 'tests/providers/mock-claude.mjs')

const MAC_FACTS = {
  os: { platform: 'darwin', release: '25.1', prettyName: 'macOS 26.1' }, arch: 'arm64', cpus: 12, memBytes: 32 * 1024 ** 3,
  home: '/Users/marina', proxyEnv: {}, cloud: { imds: false }, internet: null, tools: { git: 'git version 2.50' }, uptimeSec: 100,
  probedAt: new Date().toISOString(), ios: { xcode: 'Xcode 26.1', runtimes: ['iOS 26.1'] },
}

let server: HttpServer
let port = 0
let daemon: MockDaemon
let macTasks = ''
const savedSwitch = process.env.WALNUT_HOST_RUNS_SESSIONS

/** Every host with room; the hosts in `down` do not answer (out of reach). */
function loads(down: string[] = []): void {
  const GB = 1024 ** 3
  __setHostLoadProberForTesting(async (host) => {
    if (down.includes(host)) throw new Error('the daemon is not connected')
    return { cpus: 16, load: [1, 1, 1], cpuBusy: 0.05, memTotalBytes: 64 * GB, memAvailBytes: 50 * GB, diskPath: '/', diskFreeBytes: 500 * GB, diskTotalBytes: 1000 * GB, at: new Date().toISOString() }
  })
}

async function start(taskId: string, message: string, callerSid?: string): Promise<{ status: number; body: any; platform: string | null }> {
  const r = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}/start`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    body: JSON.stringify({ message, ...(callerSid ? { expect_reply: false } : {}) }),
  })
  const text = await r.text()
  return { status: r.status, body: text ? JSON.parse(text) : null, platform: r.headers.get('x-walnut-platform') }
}

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** The task's status once the sync wrote its wait for a machine (an earlier one may still read "Not started yet"). */
async function machineWait(taskId: string): Promise<string> {
  return waitFor(async () => {
    const words = (await getTask(taskId)).user_status?.waitingOn
    return words?.startsWith('Waiting for a machine') ? words : null
  }, 'its status: waiting for a machine')
}

beforeAll(async () => {
  process.env.WALNUT_HOST_RUNS_SESSIONS = '0'
  // Each pass of the start queue is the test's own (drainStartQueue).
  process.env.WALNUT_START_QUEUE = '0'
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  macTasks = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mac-tools-tasks-')))
  daemon = await createMockDaemon()
  // The Mac's daemon makes the task's directory there (task-dir-v1).
  daemon.setTaskDirRoot(macTasks)
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  MAC.url = `ws://127.0.0.1:${daemon.port}`
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  // The old leader, a Mac, is a host of the new one; its daemon reported its system.
  await updateConfig({ hosts: { studio: { hostname: 'studio.invalid', enabled: true, label: 'Studio' } } } as never)
  await recordProbedFacts('studio', MAC_FACTS as never)
  setHostReadinessForTest('studio', {
    ok: true, claude: { found: true, path: '/usr/local/bin/claude', kind: 'native', needsNode: false, version: '2.1.300', auth: 'ok' },
    compiler: { found: true, name: 'clang' }, dtach: { found: true },
  } as never, { hostLabel: 'Studio' })
}, 60_000)

afterEach(() => __setHostLoadProberForTesting(null))

afterAll(async () => {
  MAC.conn?.disconnect()
  MAC.url = ''
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fsp.rm(macTasks, { recursive: true, force: true }).catch(() => {})
  delete process.env.WALNUT_START_QUEUE
  if (savedSwitch === undefined) delete process.env.WALNUT_HOST_RUNS_SESSIONS
  else process.env.WALNUT_HOST_RUNS_SESSIONS = savedSwitch
}, 30_000)

describe('work that needs a Mac\'s tools on a leader that is no Mac', () => {
  it('a start goes to the Mac host over its daemon link, in a task directory there, and says so', async () => {
    loads()
    const before = daemon.getCommandHistoryFor('start').length
    const { task } = await addTask({ title: 'Run the xcodebuild UI tests', project: 'marina' })
    const r = await start(task.id, 'Run them on the simulator.')
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
    const cmd = await waitFor(() => daemon.getCommandHistoryFor('start')[before], 'the start on the Mac')
    const payload = cmd.payload as { cwd?: string; message?: string; prompt?: string }
    const dir = path.join(macTasks, task.id)
    expect(payload.cwd).toBe(dir)
    expect(fs.existsSync(dir)).toBe(true)
    const words = JSON.stringify(payload)
    expect(words).toContain('Walnut placed this task on Studio: it needs a Mac\'s tools (it mentions \\"xcodebuild\\"), and this computer is not a Mac; Studio is a Mac.')
    // The session is the Mac's, never this computer's.
    const sid = await waitFor(async () => (await getTask(task.id)).session_ids?.[0] ?? (await getTask(task.id)).session_id, 'the task\'s session')
    const record = await waitFor(async () => getSessionByClaudeId(String(sid)), 'the session record')
    expect(record?.host).toBe('studio')
    expect((await getTask(task.id)).last_start).toMatchObject({ host: 'studio' })
  }, 90_000)

  it('the Mac out of reach: the start is refused, naming it and why, and nothing starts anywhere', async () => {
    loads(['studio'])
    const before = daemon.getCommandHistoryFor('start').length
    const { task } = await addTask({ title: 'Run the xcodebuild UI tests again', project: 'marina' })
    const r = await start(task.id, 'Run them on the simulator.')
    expect(r.status).toBe(409)
    const answer = JSON.stringify(r.body)
    expect(answer).toContain('no_capable_host')
    expect(answer).toContain(`Task ${task.id} did not start: it needs a Mac's tools (it mentions \\"xcodebuild\\"), and this computer, where Walnut runs now, is not a Mac. No Mac can take it now: Studio (studio): not connected now`)
    expect(answer).not.toMatch(/\bthis Mac\b/i)
    // The server says which platform it named itself by.
    expect(r.platform).toBe('linux')
    await new Promise((res) => setTimeout(res, 500))
    expect(daemon.getCommandHistoryFor('start').length).toBe(before)
    expect(fs.existsSync(path.join(macTasks, task.id))).toBe(false)
    expect((await getTask(task.id)).last_start?.state ?? 'none').not.toBe('starting')
  }, 60_000)

  it('an agent\'s start with the Mac out of reach waits for it (one rule, one clock), and starts there once it is back', async () => {
    loads(['studio'])
    await updateConfig({ experimental: { wait_for_capable_host: true } } as never)
    try {
      const before = daemon.getCommandHistoryFor('start').length
      const { task: lead } = await addTask({ title: 'Lead of the share sheet work', project: 'marina' })
      const sid = '44444444-5555-6666-7777-000000000001'
      // The lead's session names no folder, so its child starts in a task directory of its own.
      await createSessionRecord(sid, lead.id, 'marina', '', { title: 'Lead session', initialProcessStatus: 'idle' })
      const { task } = await addTask({ title: 'Run the xcodebuild tests for the share sheet', project: 'marina', parent_task_id: lead.id } as never)
      const r = await start(task.id, 'Run them on the simulator.', sid)
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
      const waiting = await getTask(task.id)
      expect(waiting.start_queue).toMatchObject({ wait_for_host: true, host: '@macos', reason: 'studio is out of reach', mac_why: 'it mentions "xcodebuild"' })
      // Its status says what it waits for and why it needs a Mac.
      expect(await machineWait(task.id))
        .toBe('Waiting for a machine with macos because it mentions "xcodebuild" (studio is out of reach): Walnut starts it automatically when one is back')
      // It keeps no host or folder: its replay is placed again.
      expect(waiting.start_queue?.params).not.toHaveProperty('host')
      expect(waiting.start_queue?.params).not.toHaveProperty('cwd')
      // Still away: held, nothing started anywhere.
      expect((await drainStartQueue()).held).toContain(task.id)
      expect(daemon.getCommandHistoryFor('start').length).toBe(before)
      // Back: the replay goes to the Mac.
      loads()
      expect((await drainStartQueue()).started).toContain(task.id)
      const cmd = await waitFor(() => daemon.getCommandHistoryFor('start')[before], 'the start on the Mac')
      expect((cmd.payload as { cwd?: string }).cwd).toBe(path.join(macTasks, task.id))
    } finally {
      await updateConfig({ experimental: { wait_for_capable_host: false } } as never)
    }
  }, 90_000)

  it('a brief whose words alone name the phone runs here when no Mac takes it, its first message saying so', async () => {
    loads(['studio'])
    const before = daemon.getCommandHistoryFor('start').length
    const { task } = await addTask({ title: 'Share card layout', description: 'Fix the share card in the web console. Check it on the iOS app after it lands.', project: 'marina' })
    const r = await start(task.id, 'Make the card match the list rows.')
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
    const cmd = await waitFor(() => daemon.getCommandHistoryFor('start')[before], 'the start here')
    expect(String((cmd.payload as { cwd?: string }).cwd)).not.toContain(macTasks)
    const words = JSON.stringify(cmd.payload)
    expect(words).toContain('Walnut runs this on this computer, which is not a Mac, though it mentions \\"iOS\\" (no Mac can take it now (Studio (studio): not connected now')
    expect(words).toContain('a Mac\'s tools (Xcode, simulators, the Keychain) are not there.')
    expect(words).not.toMatch(/\bthis Mac\b/i)
  }, 60_000)

  it('a host:local tag keeps it on this computer, though a Mac could take it, its first message saying so', async () => {
    loads()
    const before = daemon.getCommandHistoryFor('start').length
    const { task } = await addTask({ title: 'Tidy the release notes', project: 'marina', tags: ['host:local'] } as never)
    const r = await start(task.id, 'Sort them by date.')
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
    const cmd = await waitFor(() => daemon.getCommandHistoryFor('start')[before], 'the start here')
    expect(String((cmd.payload as { cwd?: string }).cwd)).not.toContain(macTasks)
    expect(JSON.stringify(cmd.payload)).toContain('Walnut runs this on this computer, which is not a Mac, though it is tagged host:local (that tag keeps it on the machine Walnut runs on)')
    const record = await getSessionByClaudeId(String((await getTask(task.id)).session_id))
    expect(record?.host ?? '__local__').toBe('__local__')
  }, 60_000)

  it('a resume Walnut makes by itself waits for the Mac: its status says why, an agent\'s send waits, a person\'s goes on here, a Mac that is back is offered it', async () => {
    loads(['studio'])
    const held = async (title: string, sid: string) => {
      const { task } = await addTask({ title, project: 'marina' })
      await createSessionRecord(sid, task.id, 'marina', '', { title, initialProcessStatus: 'stopped' })
      // A restart's recovery resumes it (auto-recover-env.ts), by Walnut's own choice.
      bus.emit(EventNames.SESSION_SEND, { sessionId: sid, taskId: task.id, message: '' }, ['session-runner'], { source: 'auto-recover' })
      await waitFor(async () => (await getTask(task.id)).start_queue?.held_session === sid, 'the hold')
      return task.id
    }
    // What starts or feeds a CLI of the session (a host's session list names it too, and delivers nothing).
    const reached = (sid: string) => daemon.getCommandHistory().filter((c) => ['start', 'send', 'sendRaw'].includes(c.cmd) && JSON.stringify(c.payload).includes(sid)).length
    const sid = '44444444-5555-6666-7777-000000000002'
    const taskId = await held('Run the xcodebuild tests for the widget', sid)
    expect((await getTask(taskId)).start_queue).toMatchObject({ host: '@macos', reason: 'studio is out of reach', mac_why: 'it mentions "xcodebuild"', wait_for_host: true })
    expect(await machineWait(taskId))
      .toBe('Waiting for a machine with macos because it mentions "xcodebuild" (studio is out of reach): Walnut starts it automatically when one is back')
    // task_get: queued, waiting for the Mac to come back and why, never for "room".
    const got = await executeOp('task_get', { id: taskId }, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__' })
    expect(got.ok, got.ok ? '' : got.message).toBe(true)
    const answer = got.result as { task: { execution: Record<string, unknown> }; next: string }
    expect(answer.task.execution).toMatchObject({ state: 'queued', waits_for_host: '@macos', waiting_for: 'a machine with macos to come back (studio is out of reach), because it mentions "xcodebuild"' })
    expect(answer.next).toBe('This task waits for a machine that is away (execution.waiting_for says which and why). Walnut takes it there automatically when one is back. Do not retry, duplicate it or do its work yourself.')
    // A subtask's reply, sent while it is held: it waits, nothing reaches any machine.
    await sendMessageToSession(sid, 'The subtask finished the fixture.', { source: 'task-send', taskId })
    await new Promise((res) => setTimeout(res, 500))
    expect(reached(sid)).toBe(0)
    expect((await getTask(taskId)).start_queue?.held_session).toBe(sid)
    // Still away: the queue's pass holds it.
    expect((await drainStartQueue()).held).toContain(taskId)
    // The Mac is back: the pass offers it the task (a move to studio).
    loads()
    expect((await drainStartQueue()).started).toContain(taskId)
    expect(await waitFor(async () => (await getTask(taskId)).engine_switch?.to?.host, 'the move to the Mac')).toBe('studio')
    // The move ends with the task's session on the Mac, the reply that waited carried with it, and the hold gone.
    const moved = await waitFor(async () => {
      const t = await getTask(taskId)
      const r = t.session_id && t.session_id !== sid ? await getSessionByClaudeId(t.session_id) : null
      return r?.host === 'studio' && !t.start_queue ? r : null
    }, 'the task on the Mac')
    await waitFor(() => daemon.getCommandHistory().some((c) => JSON.stringify(c.payload).includes(moved.claudeSessionId) && JSON.stringify(c.payload).includes('The subtask finished the fixture.')), 'the waiting reply on the Mac')

    // A person's own message ends a hold and goes on here.
    loads(['studio'])
    const sid2 = '44444444-5555-6666-7777-000000000003'
    const taskId2 = await held('Run the xcodebuild tests for the watch app', sid2)
    await sendMessageToSession(sid2, 'Run what you can here.', { source: 'ui', taskId: taskId2 })
    await waitFor(() => reached(sid2) > 0, 'its resume here')
    expect((await getTask(taskId2)).start_queue ?? null).toBeNull()
  }, 90_000)

  it('work that needs no Mac stays on this computer, as before', async () => {
    loads()
    const before = daemon.getCommandHistoryFor('start').length
    const { task } = await addTask({ title: 'Make the parser faster', project: 'marina' })
    const r = await start(task.id, 'Profile it first.')
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
    const cmd = await waitFor(() => daemon.getCommandHistoryFor('start')[before], 'the start here')
    expect(String((cmd.payload as { cwd?: string }).cwd)).not.toContain(macTasks)
    expect(JSON.stringify(cmd.payload)).not.toContain('Walnut placed this task on')
  }, 60_000)
})
