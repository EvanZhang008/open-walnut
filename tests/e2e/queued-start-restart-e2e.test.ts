/**
 * An accepted automatic start is never lost on its way out of the queue.
 *
 * 2026-12-30: five starts waited for a slot on one host. A deploy stopped the server while a pass was
 * running: the pass took four of them one after another, each met "this Walnut server is shutting
 * down", and each was dropped as failed. Then one free slot let five starts go at once to have their
 * workspaces made; by the time a workspace was ready the host was full again, and that start was
 * recorded as failed with nobody told.
 *
 * What's real: server, routes, bus, task and session stores, the queue, admission, the runner, restart
 * recovery. Mocked: constants, the host's load, the daemon (MockDaemon), the CLI (mock-claude.mjs).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-queued-start-restart'))
process.env.WALNUT_START_QUEUE = '0'
process.env.WALNUT_AUTO_RECOVER_DELAY_MS = '100'
process.env.WALNUT_AUTO_RECOVER_STAGGER_MS = '0'
process.env.WALNUT_AUTO_RECOVER_MAX_LOAD = '1000'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { linkSession } from '../../src/core/task-manager.js'
import { __resetHostAdmissionForTesting, __setHostViewForTesting, admitHostStart, HostsFullError, startsAdmittedOn } from '../../src/core/sessions/host-admission.js'
import { drainStartQueue } from '../../src/core/sessions/start-queue.js'
import { launchPending } from '../../src/core/workspaces/manager.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let asker: { taskId: string; sid: string }
let full = true
/** Run once, when a start asks for room: what happens between a queued start's admission and its launch. */
let onRoomAsked: (() => void) | null = null

async function boot(): Promise<void> {
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
}

async function start(taskId: string, message: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/tasks/${taskId}/start`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': asker.sid }, body: JSON.stringify({ message, ...extra }),
  })
  const body = await res.json() as Record<string, unknown>
  expect(res.ok, JSON.stringify(body)).toBe(true)
  return body
}

const child = async (title: string): Promise<string> => (await addTask({ title, project: 'Orchard', parent_task_id: asker.taskId, cwd: WALNUT_HOME })).task.id
/** The starts that reached the host with these words. */
const ran = (words: string) => [...daemon.getCommandHistoryFor('start'), ...daemon.getCommandHistoryFor('send')]
  .filter((c) => String(c.payload.message ?? '').includes(words))

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  await boot()
  const taskId = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  const sid = randomUUID()
  await createSessionRecord(sid, taskId, 'Orchard', WALNUT_HOME, { initialProcessStatus: 'idle', mode: 'bypass' })
  asker = { taskId, sid }
}, 120_000)

beforeEach(() => {
  full = true
  onRoomAsked = null
  __resetHostAdmissionForTesting()
  __setHostViewForTesting(async (host) => {
    const isFull = full
    const then = onRoomAsked
    if (!isFull && then) { onRoomAsked = null; then() }
    return { host, label: 'This host', known: true, running: isFull ? 7 : 0, runningLimit: 7, full: isFull,
      fullReasons: isFull ? ['all 7 slots taken'] : [], busy: isFull, reasons: [], score: isFull ? 0 : 1 } as never
  })
})

afterAll(async () => {
  __setHostViewForTesting(null)
  __resetHostAdmissionForTesting()
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  delete process.env.WALNUT_START_QUEUE
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a start that waits for a slot', () => {
  it('survives a restart that comes while the queue is being served', async () => {
    // The host's own setting is bypass; while the server stops it cannot be read.
    const { isServerStopping } = await import('../../src/core/server-stopping.js')
    const launchMode = await import('../../src/providers/claude-launch-mode.js')
    const setting = vi.spyOn(launchMode, 'resolveClaudeLaunchMode').mockImplementation(async () => isServerStopping()
      ? { mode: 'default', source: 'engine', degraded: true } : { mode: 'bypass', source: 'settings' })
    // The CLI reads the same setting when it is given no flag, as Claude Code does.
    const settings = path.join(process.env.HOME!, '.claude', 'settings.json')
    await fs.mkdir(path.dirname(settings), { recursive: true })
    await fs.writeFile(settings, JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }))
    vi.stubEnv('MOCK_CLAUDE_HONOR_SETTINGS', '1')
    const ids: string[] = []
    for (const n of [1, 2, 3, 4]) {
      const id = await child(`Dock survey ${n}`)
      ids.push(id)
      expect(await start(id, `Survey dock ${n}`, n === 1 ? {} : { mode: 'bypass' })).toMatchObject({ queued: expect.anything() })
    }
    const queuedAt = await Promise.all(ids.map(async (id) => (await getTask(id)).start_queue!.at))

    // A slot frees, a pass takes the first start, and the server begins to stop right then.
    full = false
    let stopped: Promise<void> | undefined
    onRoomAsked = () => { stopped = stopServer() }
    const pass = await drainStartQueue()
    await stopped
    expect(pass.failed).toEqual([])
    // Only the one already claimed left the queue; the others keep their place in line.
    expect(pass.held).toEqual(ids.slice(1))
    for (const [i, id] of ids.entries()) {
      const t = await getTask(id)
      expect(t.last_start?.state, `${t.title}: ${t.last_start?.error ?? ''}`).not.toBe('failed')
      if (i > 0) expect(t.start_queue?.at).toBe(queuedAt[i])
    }

    await boot()
    await drainStartQueue()
    // Every one runs on its own words, once, with nobody asking again.
    await vi.waitFor(() => { for (const n of [1, 2, 3, 4]) expect(ran(`Survey dock ${n}`), `dock ${n}`).toHaveLength(1) }, { timeout: 30_000, interval: 100 })
    for (const [i, id] of ids.entries()) {
      const t = await getTask(id)
      expect(t.start_queue ?? null).toBeNull()
      // As it was asked: the one the stop cut short too, which named no mode and reads the host's again.
      const sid = t.session_ids.at(-1)!
      // On its own session: the words named in another one's message are no start of it.
      expect(ran(`Survey dock ${i + 1}`).map((c) => c.payload.sid), t.title).toEqual([sid])
      expect((await getSessionByClaudeId(sid))?.mode, t.title).toBe('bypass')
      const args = daemon.getCommandHistoryFor('start').filter((c) => c.payload.sid === sid).map((c) => JSON.stringify(c.payload))
      for (const a of args) expect(a, t.title).not.toContain('"--permission-mode","default"')
    }
    setting.mockRestore()
    vi.unstubAllEnvs()
    await fs.rm(settings, { force: true })
  }, 90_000)

  it('a new automatic start asked while the server stops goes into the queue, never fails', async () => {
    const { markServerStopping, resetServerStopping } = await import('../../src/core/server-stopping.js')
    const id = await child('Buoy count')
    full = false
    markServerStopping()
    try {
      expect(await start(id, 'Count the buoys')).toMatchObject({ queued: expect.anything() })
      expect((await drainStartQueue()).held).toContain(id)
    } finally { resetServerStopping() }
    expect(ran('Count the buoys')).toHaveLength(0)
    expect((await drainStartQueue()).started).toContain(id)
    await vi.waitFor(() => expect(ran('Count the buoys')).toHaveLength(1), { timeout: 15_000 })
  }, 40_000)

  it('waits again when its host filled up while its workspace was made, and then runs in that workspace', async () => {
    const id = await child('Pier drawing')
    const cwd = path.join(WALNUT_HOME, 'workspaces', 'pier')
    await fs.mkdir(cwd, { recursive: true })
    // Made by this Walnut: a launch leaves another's alone.
    const home = await fs.realpath(WALNUT_HOME)
    const now = new Date().toISOString()
    await updateTaskRaw(id, () => ({ workspace: {
      provider: 'git-worktree', home, host: '__local__', anchor: WALNUT_HOME, root: cwd, cwd, state: 'ready', repos: [], created_at: now, updated_at: now,
      pending_start: { via: 'task-start', message: 'Draw the pier', caller_sid: asker.sid, at: now },
    } as never }))
    await launchPending(id)
    const waiting = await getTask(id)
    expect(waiting.start_queue).toMatchObject({ wait_for_slot: true, caller_sid: asker.sid, params: { message: 'Draw the pier' } })
    expect(waiting.last_start?.state).not.toBe('failed')
    expect(waiting.workspace?.launch_error).toBeUndefined()

    // A launch an older server failed left its own words there: they hold this wait for nothing.
    await updateTaskRaw(id, (cur) => ({ workspace: { ...cur.workspace!, launch_error: 'no room', pending_start: { via: 'task-start', message: 'Draw the pier', caller_sid: asker.sid, at: now } } as never }))

    // Its asker's own retry joins the same wait instead of a refusal.
    expect(await start(id, 'Draw the pier')).toMatchObject({ queued: expect.anything() })

    full = false
    expect((await drainStartQueue()).started).toEqual([id])
    await vi.waitFor(() => expect(ran('Draw the pier')).toHaveLength(1), { timeout: 15_000 })
    expect(ran('Draw the pier')[0]!.payload.cwd).toBe(cwd)
  }, 40_000)

  it('a retry after a start that never reached its host is a new start: its own mode, not the dead session\'s', async () => {
    const id = await child('Tide table')
    const dead = randomUUID()
    await createSessionRecord(dead, id, 'Orchard', '/tmp/not-the-place', { initialProcessStatus: 'stopped', mode: 'default' })
    await linkSession(id, dead)
    // As the 2026-12-30 rows stood: never sent, then relabelled by a reconcile.
    await updateSessionRecord(dead, { process_status: 'stopped', status_reason: 'process_exited_no_result', startRefused: { at: new Date().toISOString(), kind: 'start_not_sent' } })
    full = false
    const isolation = await import('../../src/core/workspaces/default-isolation.js')
    const asked = vi.spyOn(isolation, 'defaultWorkspaceFor').mockResolvedValue(null)
    await start(id, 'Write the tide table', { mode: 'bypass' })
    // A new task's first start: its own workspace is considered, as for any other.
    expect(asked).toHaveBeenCalledTimes(1)
    expect(isolation.notACodeTaskStart(asked.mock.calls[0]![0], {})).toBeNull()
    asked.mockRestore()
    await vi.waitFor(() => expect(ran('Write the tide table')).toHaveLength(1), { timeout: 15_000 })
    const sid = String(ran('Write the tide table')[0]!.payload.sid)
    expect(sid).not.toBe(dead)
    expect(ran('Write the tide table')[0]!.payload.cwd).toBe(WALNUT_HOME)
    expect((await getSessionByClaudeId(sid))?.mode).toBe('bypass')
    expect((await getTask(id)).session_ids).toEqual([sid])
  }, 40_000)

  it('a start whose workspace found no room never runs in the shared folder a moment later', async () => {
    const isolation = await import('../../src/core/workspaces/default-isolation.js')
    const pick = vi.spyOn(isolation, 'defaultWorkspaceFor').mockResolvedValue({ provider: 'git-worktree', inputs: {}, displayName: 'Git worktree', host: '__local__' } as never)
    const id = await child('Buoy painting')
    // Full when the workspace asks, free when the start itself does.
    let looks = 0
    __setHostViewForTesting(async (host) => {
      const isFull = ++looks === 1
      return { host, label: 'This host', known: true, running: isFull ? 7 : 0, runningLimit: 7, full: isFull,
        fullReasons: isFull ? ['all 7 slots taken'] : [], busy: false, reasons: [], score: 1 } as never
    })
    try {
      expect(await start(id, 'Paint the buoy', { mode: 'bypass' })).toMatchObject({ queued: expect.anything() })
      expect(looks).toBeGreaterThan(1)
    } finally { pick.mockRestore() }
    expect(ran('Paint the buoy')).toHaveLength(0)
    expect((await getTask(id)).start_queue).toMatchObject({ wait_for_slot: true, params: { message: 'Paint the buoy', mode: 'bypass' } })
    await updateTaskRaw(id, () => ({ start_queue: null as never }))
  }, 30_000)

  it('a session that never ran is kept while the user\'s own words wait on it', async () => {
    const { enqueueMessage } = await import('../../src/core/session-message-queue.js')
    const { taskConversation } = await import('../../src/core/sessions/task-session-claim.js')
    const id = await child('Lighthouse visit')
    const sid = randomUUID()
    await createSessionRecord(sid, id, 'Orchard', WALNUT_HOME, { initialProcessStatus: 'stopped' })
    await linkSession(id, sid)
    await updateSessionRecord(sid, { process_status: 'stopped', status_reason: 'server_restart', startRefused: { at: new Date().toISOString(), kind: 'start_not_sent' } })
    expect(await taskConversation(id)).toBeUndefined()
    await enqueueMessage(sid, 'Bring the blue key', { heldReason: 'the session was stopped' })
    expect((await taskConversation(id, { retire: true }))?.claudeSessionId).toBe(sid)
    expect((await getTask(id)).session_ids).toEqual([sid])
  })

  it('keeps the slot it was given while its workspace is made, so one free slot lets one start go', async () => {
    __setHostViewForTesting(async (host) => {
      const taken = startsAdmittedOn(host)
      return { host, label: 'This host', known: true, running: taken, runningLimit: 1, full: taken >= 1,
        fullReasons: taken >= 1 ? ['all 1 slots taken'] : [], busy: false, reasons: [], score: 1 } as never
    })
    const opts = { automatic: true, routine: true }
    ;(await admitHostStart('making-a-workspace', undefined, opts))(60_000, true)
    await expect(admitHostStart('next-in-line', undefined, opts)).rejects.toBeInstanceOf(HostsFullError)
    // The kept slot is its own: its real start takes it.
    ;(await admitHostStart('making-a-workspace', undefined, opts))(0)
    ;(await admitHostStart('next-in-line', undefined, opts))(0)
  })
})
