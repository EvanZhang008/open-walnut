/**
 * A CLI's exit after a person's Stop the stop coordinator confirmed on a resend keeps the person's end
 * (src/providers/claude-code-session.ts handleRemoteProcessExit, judged on the row by exitWriteOn).
 *
 * The flow, as it runs:
 * - a person's Stop (sessions/session-lifecycle.ts terminateSession) marks the live session's
 *   teardown as asked and sends the stop; the host does not confirm it, so the stop stays pending and
 *   the mark is undone;
 * - the stop coordinator sends it again (sessions/session-stop.ts flush, as a host's reconnect does),
 *   the host answers stopped, and the confirm writes the row stopped by the person;
 * - the daemon then reports the CLI's exit with no code, which remote-session-manager.ts reads as 1:
 *   with no teardown mark the exit is a failure, and its write said error (daemon_reported_exit) over
 *   the person's stop, a status move the runner's turn-end write of the error then followed.
 * Now the exit writes only that the pid is gone: the row keeps the person's status, reason, author and
 * time, and no status move is added; its session:error says the person ended it (endedByPerson).
 *
 * Real: the tracker and its SQLite store, the task store, the singleton runner (its SESSION_ERROR
 * turn-end write), terminateSession, the stop coordinator with its own deps, a ClaudeCodeSession
 * attached to a mock daemon over a real RemoteSessionManager and DaemonConnection, the daemon's
 * exit event. Stood in: the mock daemon (its first stop answered with an error, its later stop of a
 * session it holds no process for answered stopped as a no-op), the pooled connection lookup (the
 * attached session's own connection), processNext (recorded: the runner's turn-end write hands the
 * queue on through it), the session port's MCP mount loader.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-process-exit-after-person-stop'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/session-manager.js')>()),
  ensureLocalDaemon: async () => {},
}))

import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { closeDb as closeTaskDb } from '../../src/core/task-db.js'
import { addTask, linkSessionSlot, updateTaskRaw, _resetForTesting as resetTaskStore } from '../../src/core/task-manager.js'
import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import * as daemonConnections from '../../src/providers/daemon-connection.js'
import { installSessionPort, type SessionPort } from '../../src/core/sessions/session-port.js'
import { leaderSessionPort } from '../../src/core/sessions/session-port-leader.js'
import { resetCache } from '../../src/core/session-message-queue.js'
import { terminateSession } from '../../src/core/sessions/session-lifecycle.js'
import { sessionStops } from '../../src/core/sessions/session-stop.js'
import { endedByPerson } from '../../src/core/sessions/ended-since.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const SID = '7c000000-0000-4000-8000-0000000000f1'
/** The CLI's pid: a process known to have exited (a child this file ran to its end), so no live process shares it. */
const PID = (() => {
  const child = spawnSync('true')
  if (typeof child.pid !== 'number' || child.status !== 0) throw new Error('could not run a short-lived child for its pid')
  return child.pid
})()
const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')

interface Attached {
  _expectedTeardown: boolean
  _processStatus: string
  _statusCommit: Promise<void>
  _transport: { liveConnection: daemonConnections.DaemonConnection | null }
  _clearAllPermissionReEmitTimers(): void
  detach(): void
}

let daemon: MockDaemon
let taskId: string
let attached: ClaudeCodeSession | null = null
let handedOn: ReturnType<typeof vi.fn>

beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop().catch(() => {}) })

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  closeDb()
  closeTaskDb()
  resetTaskStore()
  tracker._resetSessionTrackerForTesting()
  resetCache()
  installSessionPort({
    ...leaderSessionPort,
    launch: {
      ...leaderSessionPort.launch,
      loadWalnutMcpMount: async () => ({ liveWalnutMcpServers: () => ({ walnut: { type: 'http', url: 'http://127.0.0.1:1/mcp' } }) }) as never,
    },
  } as SessionPort)
  handedOn = vi.fn(async () => {})
  vi.spyOn(sessionRunner as unknown as { processNext(sid: string): Promise<void> }, 'processNext').mockImplementation(handedOn as never)
  sessionRunner.init([])
  await sessionRunner.startupRecoveryDone
  taskId = (await addTask({ title: 'Mend the orchard fence', project: 'proj' })).task.id
})

afterEach(async () => {
  if (attached) {
    const a = attached as unknown as Attached
    a.detach()
    a._clearAllPermissionReEmitTimers()
    attached = null
  }
  ;(sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.clear()
  sessionRunner.destroyAndKill()
  await endKeptWork()
  bus.clear()
  installSessionPort(null)
  resetCache()
  closeDb()
  closeTaskDb()
  resetTaskStore()
  tracker._resetSessionTrackerForTesting()
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** The row running with the CLI's pid, the task's session, and a session attached to it over the mock daemon, held by the runner. */
async function cliRuns(): Promise<Attached> {
  await tracker.createSessionRecord(SID, taskId, 'proj', '/repo/walnut', { initialProcessStatus: 'running', pid: PID })
  await updateTaskRaw(taskId, { session_id: SID }, { source: 'test' })
  await linkSessionSlot(taskId, SID, 'exec')
  daemon.seedSession(SID, { alive: true, pid: PID })
  const record = (await tracker.getSessionByClaudeId(SID))!
  attached = await ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
  ;(sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.set(taskId, attached)
  expect(sessionRunner.findSessionByClaudeId(SID)).toBe(attached)
  const a = attached as unknown as Attached
  // The stop goes over the attached session's own link (the pool's '__local__' connection).
  const conn = a._transport.liveConnection
  expect(conn?.connected).toBe(true)
  vi.spyOn(daemonConnections, 'getConnectedDaemonConnection').mockImplementation((host) => (host === '__local__' ? conn : null))
  await settled(a)
  return a
}

/** Every write the session set off, settled. */
async function settled(a: Attached): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await a._statusCommit
    await endKeptWork()
  }
}

describe('the CLI exits with no code after a person\'s Stop the coordinator confirmed on a resend', () => {
  it('the row keeps the person\'s stop: its status, reason, author and time, and no status move is added', async () => {
    const a = await cliRuns()
    // The host does not confirm the first stop: it stays pending, and the teardown mark is undone.
    daemon.refuseNextCommand('stop', 'stop: process did not exit after SIGTERM')
    expect(await terminateSession(SID, { by: 'human', why: 'asked' })).toMatchObject({ status: 'pending', stopRequest: { state: 'pending' } })
    expect(a._expectedTeardown).toBe(false)
    expect((await tracker.getSessionByClaudeId(SID))?.process_status).toBe('running')

    // The coordinator sends it again: the host answers stopped, and the confirm writes the person's stop.
    await sessionStops.flush('__local__')
    const stopped = await tracker.getSessionByClaudeId(SID)
    expect(stopped).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user', stopRequest: { state: 'confirmed' } })
    expect(endedByPerson(stopped!)).toBe(true)
    expect(daemon.getCommandHistoryFor('stop')).toHaveLength(2)
    // The CLI's pid written again off its stream after the Stop (a write with no status): the exit clears it.
    await tracker.updateSessionRecord(SID, { pid: PID })
    expect((await tracker.getSessionByClaudeId(SID))?.pid).toBe(PID)

    // What the exit says to the rest of the server.
    const said: Array<{ name: string; error?: unknown; endedByPerson?: unknown }> = []
    bus.subscribe('main-ai', (e) => {
      const d = e.data as { error?: unknown; endedByPerson?: unknown }
      said.push({ name: e.name, error: d.error, ...('endedByPerson' in d ? { endedByPerson: d.endedByPerson } : {}) })
    })

    // The daemon's exit message carries no code: read as 1, a failure with no teardown mark.
    daemon.emitEvent('exit', { sid: SID })
    // The runner's turn-end write of the error hands the queue on last.
    await vi.waitFor(() => expect(handedOn).toHaveBeenCalledWith(SID), { timeout: loadScaled(5_000), interval: 10 })
    await settled(a)

    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorMessage).toBeUndefined()
    expect(row?.pid).toBeUndefined()
    expect(endedByPerson(row!)).toBe(true)
    expect(row?.last_status_change).toBe(stopped?.last_status_change)
    expect(row?.status_history).toEqual(stopped?.status_history)
    // The runner still ends the turn with the exit's session:error, which says the person ended it:
    // no card, phase move or error row follows (tests/e2e/person-stop-exit-notice-e2e.test.ts).
    expect(said.filter((e) => e.name === EventNames.SESSION_ERROR)).toEqual([{ name: EventNames.SESSION_ERROR, error: 'Session process exited with code 1', endedByPerson: true }])
  })
})
