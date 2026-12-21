/**
 * The status a turn's end writes, judged by the row: who ended it, and who holds the session
 * (src/providers/claude-code-session.ts, SessionRunner's SESSION_RESULT handler, the session's own
 * turn-end commit and its other stream-driven status writes).
 *
 * Root causes this pins:
 * - A person's Stop the stop coordinator confirmed, then the stopped turn's lines while the CLI still
 *   lives (it has the signal and has not exited): the runner wrote 'idle' over the stop, and so did
 *   the session's own status writes (the turn-end commit, the withheld turn's end, a mid-turn
 *   running). The row read live for a CLI about to exit, until the orphan drain ended it.
 * - A turn end of a session this runner's map does not hold: the runner wrote 'stopped' (it has no
 *   process to read, so `?? 'stopped'`) over a CLI that lives. Who holds it decides now: an SDK
 *   session keeps its mapping (stopped; error with its text), an object that reads its stream here
 *   writes its own end, and with neither the row's process is probed: alive or unknown, nothing is
 *   written; dead, stopped and the slot released.
 *
 * Each case ends with the row as every write left it, read at once: no timer is advanced and no
 * orphan drain or reconcile is run, so no later healer can make a wrong row right. The helpers'
 * endKeptWork waits for the store work these lines set off and cancels any armed (delayed) kept work
 * instead of running it: a delayed write these paths armed would not be seen (none is known on them).
 *
 * What's real: a SessionRunner subscribed to the bus (its init), ClaudeCodeSession objects fed
 * production lines through handleStreamLine, the tracker and its SQLite store, the task store, the
 * stop coordinator's confirm, the session-manager registry, refuseProcessAction, and the local
 * process probe (process.kill(pid, 0)) but in the EPERM case.
 * Stood in:
 * - the transport (no process; `hasPipe` is the daemon's word on the CLI's pipe);
 * - processNext (counted only);
 * - the daemon's answer to a status probe of a host's session (probeDaemonSession, wrapped; by
 *   default the real one) and whether this server is a host replica (isHostReplica, wrapped);
 * - process.kill in the EPERM case (a spy that throws EPERM for the CLI's pid);
 * - the session port's MCP mount loader, and in one case its tracker loader (held at a gate);
 * - some cases call a session's private methods directly, as their callers would:
 *   handleQuietProcessExit (the transport's exit), handleRemoteProcessExit (the daemon's exit
 *   report of a failed CLI), keepRefusedSession (a refused start),
 *   emitStatusChanged (a start's or a send's status commit);
 * - some cases set a session's fields by hand: _transportGeneration (a spawn), _processStatus (the
 *   status a refused start or a send set before its commit).
 * The CLI's pid (PID) is a process that has exited; a busy host may reuse it within the run, which
 * would turn the gone-pid case red (a flake, never a false pass).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

/** The daemon's answer to a status probe, when a case decides it (null: the real probe). */
const probe = vi.hoisted(() => ({ answer: null as null | ((host: string, sid: string) => Promise<{ alive: boolean } | null>), asked: 0, limits: [] as Array<number | undefined> }))
/** This server is a host replica (its session rows are copies of the Mac's), when a case says so. */
const role = vi.hoisted(() => ({ replica: false }))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-turn-end-status-write'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/session-manager.js')>()),
  ensureLocalDaemon: async () => {},
}))
vi.mock('../../src/core/server-role.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/server-role.js')>()
  return { ...real, isHostReplica: () => role.replica || real.isHostReplica() }
})
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/providers/daemon-connection.js')>()
  return {
    ...real,
    probeDaemonSession: async (host: string, sid: string, timeoutMs?: number) => {
      probe.asked += 1
      probe.limits.push(timeoutMs)
      return probe.answer ? probe.answer(host, sid) : real.probeDaemonSession(host, sid, timeoutMs)
    },
  }
})

import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import { closeDb, _setSectionRerunForTesting } from '../../src/core/session-db.js'
import { closeDb as closeTaskDb } from '../../src/core/task-db.js'
import { addTask, getTask, linkSessionSlot, updateTaskRaw, _resetForTesting as resetTaskStore } from '../../src/core/task-manager.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { registerSessionManager, unregisterSessionManager } from '../../src/providers/session-manager.js'
import { installSessionPort, type SessionPort } from '../../src/core/sessions/session-port.js'
import { leaderSessionPort } from '../../src/core/sessions/session-port-leader.js'
import { resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import type { SessionRecord } from '../../src/core/types.js'
import { endedByPerson } from '../../src/core/sessions/ended-since.js'
import { STATUS_PROBE_TIMEOUT_MS } from '../../src/providers/daemon-status-reply.js'

const SID = '7b000000-0000-4000-8000-0000000000e1'
/** The CLI's pid: a process known to have exited (a child this file ran to its end). Whether the CLI
 *  lives is the transport's word (hasPipe); a probe of this pid on this machine answers gone, so a case
 *  that reaches the probe by mistake writes stopped instead of passing by a pid that happens to live. */
const PID = (() => {
  const child = spawnSync('true')
  if (typeof child.pid !== 'number' || child.status !== 0) throw new Error('could not run a short-lived child for its pid')
  return child.pid
})()

interface Live {
  _processStatus: string
  _statusCommit: Promise<void>
  _transport: unknown
  _initEffortRead: boolean
  _modelCatalog: unknown
  _active: boolean
  claudeSessionId: string
  pid: number | null
  handleStreamLine(line: string): void
}

let runner: SessionRunner
let session: ClaudeCodeSession
let live: Live
let taskId: string
let handedOn: ReturnType<typeof vi.fn>

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  probe.answer = null
  probe.asked = 0
  probe.limits = []
  role.replica = false
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  closeDb()
  closeTaskDb()
  resetTaskStore()
  tracker._resetSessionTrackerForTesting()
  resetLineConsumption()
  resetCache()
  installSessionPort({
    ...leaderSessionPort,
    launch: {
      ...leaderSessionPort.launch,
      loadWalnutMcpMount: async () => ({ liveWalnutMcpServers: () => ({ walnut: { type: 'http', url: 'http://127.0.0.1:1/mcp' } }) }) as never,
    },
  } as SessionPort)
  runner = new SessionRunner('/bin/true')
  handedOn = vi.fn(async () => {})
  vi.spyOn(runner as unknown as { processNext(sid: string): Promise<void> }, 'processNext').mockImplementation(handedOn as never)
  runner.init([])
  // Init's own startup recovery writes the queue: settled before the case runs.
  await runner.startupRecoveryDone
  taskId = (await addTask({ title: 'Mend the orchard fence', project: 'proj' })).task.id
  session = new ClaudeCodeSession(taskId, 'proj', 'unused-cli')
  live = session as unknown as Live
  live.claudeSessionId = SID
  live._active = true
})

afterEach(async () => {
  role.replica = false
  unregisterSessionManager(SID)
  runner.destroyAndKill()
  await endKeptWork()
  bus.clear()
  installSessionPort(null)
  resetLineConsumption()
  resetCache()
  closeDb()
  closeTaskDb()
  resetTaskStore()
  tracker._resetSessionTrackerForTesting()
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** The runner holds `session` under its task, as a start or an attach leaves it. */
function hold(): void {
  ;(runner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.set(taskId, session)
  expect(runner.findSessionByClaudeId(SID)).toBe(session)
}

const feed = (obj: Record<string, unknown>) => live.handleStreamLine(JSON.stringify(obj))

/** The session's row, running (with the CLI's pid unless `pid` is null), linked to the task as its exec slot. */
async function rowRuns(opts: { pid?: number | null; host?: string } = {}): Promise<void> {
  const pid = opts.pid === undefined ? PID : opts.pid
  await tracker.createSessionRecord(SID, taskId, 'proj', '/repo/walnut', {
    initialProcessStatus: 'running', ...(pid != null ? { pid } : {}), ...(opts.host ? { host: opts.host } : {}),
  })
  await updateTaskRaw(taskId, { session_id: SID }, { source: 'test' })
  await linkSessionSlot(taskId, SID, 'exec')
  expect((await getTask(taskId)).exec_session_id).toBe(SID)
}

/** The row runs and the turn's init line is read by `session`. */
async function turnRuns(): Promise<void> {
  await rowRuns()
  live._processStatus = 'running'
  live._initEffortRead = true
  live._modelCatalog = { models: [], fetchedAt: Date.now() }
  live.pid = PID
  feed({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-4-1' })
  await session.sessionReady
  await live._statusCommit
  await endKeptWork()
}

/** What the daemon says of the CLI when the next lines are read: `hasPipe` true is a CLI still alive. */
function transport(hasPipe: boolean, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const t = {
    isRemote: true, hasPipe, processName: 'claude', pid: null, outputFile: null, host: null,
    fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0, detach() {}, stopTail() {}, kill() {}, renameForSession() {},
    processInbound: (text: string) => text, ...extra,
  }
  live._transport = t
  return t
}

/** Every write the lines set off, settled; the row as they left it. */
async function settled(): Promise<SessionRecord | null> {
  await live._statusCommit
  await endKeptWork()
  await live._statusCommit
  await endKeptWork()
  return tracker.getSessionByClaudeId(SID)
}

/** The turn's result line (`isError`: a failed turn), then every write it set off settled. */
async function turnEnds(isError = false): Promise<SessionRecord | null> {
  feed({
    type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError,
    result: isError ? 'The turn failed.' : 'done', session_id: SID, num_turns: 1, duration_ms: 5,
  })
  return settled()
}

/** A turn end no session object of this server read (replayed, or a worker's): straight to the runner. */
async function bareTurnEnd(opts: { error?: string; source?: string } = {}): Promise<SessionRecord | null> {
  if (opts.error) bus.emit(EventNames.SESSION_ERROR, { sessionId: SID, taskId, error: opts.error }, ['session-runner'], { source: opts.source ?? 'test' })
  else bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: 'done', isError: false }, ['session-runner'], { source: opts.source ?? 'test' })
  await vi.waitFor(() => expect(handedOn).toHaveBeenCalledWith(SID))
  await endKeptWork()
  return tracker.getSessionByClaudeId(SID)
}

/** A person's Stop, as the stop coordinator confirms it (sessions/session-stop.ts deps.confirm). */
async function personStopConfirmed(): Promise<void> {
  type StopRequest = NonNullable<SessionRecord['stopRequest']>
  const request: StopRequest = { id: 'stop-turn-end-write', requestedAt: new Date().toISOString(), state: 'pending' }
  await tracker.updateSessionRecord(SID, { stopRequest: request })
  const { sessionStops } = await import('../../src/core/sessions/session-stop.js')
  const deps = (sessionStops as unknown as { deps: { confirm(sid: string, r: StopRequest): Promise<SessionRecord | null> } }).deps
  const confirmed = await deps.confirm(SID, { ...request, state: 'confirmed' })
  expect(confirmed).toMatchObject({ process_status: 'stopped' })
  expect(confirmed?.pid).toBeUndefined()
}

/**
 * The session port's tracker loader, held at a gate once armed: the next store write that loads the
 * tracker (the runner's turn-end write, trackerLater) waits there until the case opens it.
 */
function heldTrackerLoads() {
  let armed = false
  let reachedNow!: () => void
  const reached = new Promise<void>((resolve) => { reachedNow = resolve })
  let openNow!: () => void
  const opened = new Promise<void>((resolve) => { openNow = resolve })
  installSessionPort({
    ...leaderSessionPort,
    records: {
      ...leaderSessionPort.records,
      loadTracker: async () => {
        if (armed) { armed = false; reachedNow(); await opened }
        return leaderSessionPort.records.loadTracker()
      },
    },
    launch: {
      ...leaderSessionPort.launch,
      loadWalnutMcpMount: async () => ({ liveWalnutMcpServers: () => ({ walnut: { type: 'http', url: 'http://127.0.0.1:1/mcp' } }) }) as never,
    },
  } as SessionPort)
  return { arm: () => { armed = true }, reached, open: () => openNow() }
}

const stoppedNoPid = (row: SessionRecord | null) => {
  expect(row?.process_status).toBe('stopped')
  expect(row?.pid).toBeUndefined()
}
const slotReleased = async () => expect((await getTask(taskId)).exec_session_id).toBeFalsy()
const statusesOf = (row: SessionRecord | null) => (row?.status_history ?? []).map((m) => m.process_status)

describe('a turn end over a row a person stopped', () => {
  it('the stop coordinator confirmed a person\'s Stop and the CLI still lives at the turn end: the row stays stopped with no pid', async () => {
    hold()
    await turnRuns()
    await personStopConfirmed()
    // The CLI has the signal and has not exited: the daemon still says its pipe is open.
    transport(true)
    const row = await turnEnds()
    stoppedNoPid(row)
    // The end stays the person's.
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', changed_by: 'user' })
  })

  it('the runner\'s own Stop, then the stopped turn\'s result line: the row stays stopped with no pid', async () => {
    hold()
    await turnRuns()
    transport(true, { interrupt: async () => {} })
    await session.stopProcess()
    stoppedNoPid(await settled())
    const row = await turnEnds()
    stoppedNoPid(row)
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', changed_by: 'user' })
  })

  it('a failed turn\'s result after the Stop, its pipe still open: stopped, no pid, no error text over the stop', async () => {
    hold()
    await turnRuns()
    await personStopConfirmed()
    transport(true)
    const row = await turnEnds(true)
    stoppedNoPid(row)
    expect(row?.errorMessage).toBeUndefined()
    expect(row?.status_reason).toBe('user_terminated')
  })

  it('the task\'s slot follows the row\'s final status: a turn end that leaves it stopped releases it, the CLI alive', async () => {
    hold()
    await turnRuns()
    await personStopConfirmed()
    transport(true)
    stoppedNoPid(await turnEnds())
    await slotReleased()
  })

  it('the same once the CLI has exited: stopped, and the slot released', async () => {
    hold()
    await turnRuns()
    await personStopConfirmed()
    transport(false)
    stoppedNoPid(await turnEnds())
    await slotReleased()
  })

  it('a withheld turn that ends on its idle line after the Stop (its helper done): the row stays stopped with no pid', async () => {
    hold()
    await turnRuns()
    transport(true)
    // A helper runs: the turn's result is withheld until it ends.
    feed({ type: 'system', subtype: 'task_started', session_id: SID, task_id: 'agent-a', task_type: 'local_agent' })
    feed({ type: 'result', subtype: 'success', is_error: false, result: 'done for now', session_id: SID, num_turns: 1, duration_ms: 5 })
    await settled()
    await personStopConfirmed()
    // The helper ends and the CLI goes idle: _completeTurnOnIdle ends the withheld turn.
    feed({ type: 'system', subtype: 'task_notification', session_id: SID, task_id: 'agent-a', status: 'completed' })
    feed({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    stoppedNoPid(await settled())
  })

  it('the stopped CLI opens a new turn (its init line for a line it already had) after the Stop: the row stays stopped with no pid', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle', pid: PID })
    await personStopConfirmed()
    // The same process starts a turn for a queued line it took before the kill landed: its init line comes.
    feed({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-4-1' })
    const row = await settled()
    stoppedNoPid(row)
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', changed_by: 'user' })
  })

  it('the stopped CLI then exits on its own (a quiet exit): the row keeps the person\'s end, not the exit\'s', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle' })
    await personStopConfirmed()
    transport(false)
    ;(session as unknown as { handleQuietProcessExit(): void }).handleQuietProcessExit()
    const row = await settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', changed_by: 'user' })
  })

  it('a start refused after the Stop (its message not delivered): the row keeps the person\'s end', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle' })
    await personStopConfirmed()
    live._processStatus = 'stopped'
    await (session as unknown as { keepRefusedSession(sid: string, cwd: string, reason: string, kind: string): Promise<void> })
      .keepRefusedSession(SID, '/repo/walnut', 'The host refused the start.', 'terminal')
    const row = await settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorMessage).toBeUndefined()
    // What the refusal must still leave: the next delivery starts this id fresh, never --resume.
    expect(row?.startRefused).toMatchObject({ kind: 'terminal' })
  })

  it('a start whose outcome is not known (its link failed) after the Stop: the row keeps the person\'s end (today\'s result)', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle' })
    await personStopConfirmed()
    // As send()'s catch writes it (claude-code-session.ts, the connection-class failure).
    live._processStatus = 'error'
    ;(session as unknown as { emitStatusChanged(p: string, e?: string, s?: unknown, o?: unknown): void }).emitStatusChanged(
      'NEED_ACTION', 'request timed out', { status_reason: 'spawn_outcome_unknown', status_changed_by: 'session-runner', errorKind: 'infra' })
    const row = await settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorKind).toBeUndefined()
    expect(row?.errorMessage).toBeUndefined()
  })

  it('a start the host refused (held elsewhere, folder gone) after the Stop: the row keeps the person\'s end (today\'s result)', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle' })
    await personStopConfirmed()
    // As send()'s catch writes it for SessionHeldElsewhereError or a gone folder.
    live._processStatus = 'stopped'
    ;(session as unknown as { emitStatusChanged(p: string, e?: string, s?: unknown, o?: unknown): void }).emitStatusChanged(
      'NEED_ACTION', 'Another process runs this session on devbox.', { status_reason: 'message_not_delivered', status_changed_by: 'session-runner' })
    const row = await settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorMessage).toBeUndefined()
  })

  it('a late mid-turn running line after the Stop (the CLI takes a line before it exits): the row stays stopped', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle', pid: PID })
    await personStopConfirmed()
    feed({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    stoppedNoPid(await settled())
  })
})

describe('after a person\'s Stop, new work still makes the row live', () => {
  it('a message delivered to the live CLI writes running with its pid', async () => {
    hold()
    await turnRuns()
    transport(true, {
      writeMessage: (_message: string, opts?: { onDispatch?: () => void }) => { opts?.onDispatch?.(); return true },
      writeRaw: () => true, writeSyntheticUserEvent: () => {}, deletePipe: () => {}, renameForSession: () => {},
    })
    expect(await turnEnds()).toMatchObject({ process_status: 'idle' })
    await personStopConfirmed()
    // The person writes again; the CLI took the line.
    expect(await session.writeMessage('One more thing.', { stopFence: null })).toBe(true)
    expect(await settled()).toMatchObject({ process_status: 'running', pid: PID })
  })

  it('a new process\'s first init after the Stop (a resume spawned it) writes its turn running', async () => {
    hold()
    await turnRuns()
    transport(true)
    expect(await turnEnds()).toMatchObject({ process_status: 'idle' })
    await personStopConfirmed()
    // A spawn starts a new transport generation (ClaudeCodeSession's spawn): the next init is a new process's.
    ;(session as unknown as { _transportGeneration: number })._transportGeneration += 1
    feed({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-4-1' })
    expect((await settled())?.process_status).toBe('running')
  })

  it('a live status decided on the stopped row (as a start decides, endedThen) writes its turn running', async () => {
    hold()
    await turnRuns()
    transport(true)
    await personStopConfirmed()
    // A resume decides on the row it reads at send() (ended then), as every start does (ended-since.ts).
    ;(session as unknown as { emitStatusChanged(p: string, e?: string, s?: unknown, o?: unknown): void }).emitStatusChanged(
      'IN_PROGRESS', undefined, undefined, { decidedOn: { endedThen: true } })
    expect((await settled())?.process_status).toBe('running')
  })
})

describe('a turn end of a session this runner\'s map does not hold', () => {
  it('an SDK session\'s result: stopped, as Walnut records an SDK session between turns, and its slot released', async () => {
    await rowRuns({ pid: null })
    ;(runner as unknown as { sdkSessionMap: Map<string, string> }).sdkSessionMap.set(SID, taskId)
    const row = await bareTurnEnd({ source: 'session-server' })
    expect(row?.process_status).toBe('stopped')
    await slotReleased()
  })

  it('an SDK session\'s error: error with its text, and its slot released', async () => {
    await rowRuns({ pid: null })
    ;(runner as unknown as { sdkSessionMap: Map<string, string> }).sdkSessionMap.set(SID, taskId)
    const row = await bareTurnEnd({ error: 'The SDK worker crashed.', source: 'session-server' })
    expect(row).toMatchObject({ process_status: 'error', errorMessage: 'The SDK worker crashed.', status_reason: 'api_error' })
    await slotReleased()
  })

  it('an object of this server that reads its stream (attached, not in the map): its own end lands, idle with its pid, never stopped', async () => {
    expect(runner.findSessionByClaudeId(SID)).toBeUndefined()
    await turnRuns()
    // As attachToExisting leaves it: its transport registered for the sid.
    registerSessionManager(SID, transport(true) as never)
    const row = await turnEnds()
    expect(row).toMatchObject({ process_status: 'idle', pid: PID })
    expect(statusesOf(row)).not.toContain('stopped')
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('the same object after a person\'s Stop: its own end keeps the stop, no pid', async () => {
    await turnRuns()
    registerSessionManager(SID, transport(true) as never)
    await personStopConfirmed()
    stoppedNoPid(await turnEnds())
  })

  it('nobody holds it and its process is gone (a local row with no pid): stopped, and its slot released', async () => {
    await rowRuns({ pid: null })
    const row = await bareTurnEnd()
    expect(row?.process_status).toBe('stopped')
    await slotReleased()
  })

  it('nobody holds it and its host says the process is gone: stopped, and its slot released', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    probe.answer = async () => ({ alive: false })
    const row = await bareTurnEnd()
    expect(probe.asked).toBeGreaterThan(0)
    expect(row?.process_status).toBe('stopped')
    await slotReleased()
  })

  it('nobody holds it and its process lives on this machine: nothing written, the row stays running', async () => {
    // A pid that lives: this test's own process.
    await rowRuns({ pid: process.pid })
    const row = await bareTurnEnd()
    expect(row).toMatchObject({ process_status: 'running', pid: process.pid })
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('nobody holds it and its host cannot be asked (the link down): never read as gone, the row stays running', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    probe.answer = async () => null
    const row = await bareTurnEnd()
    expect(probe.asked).toBeGreaterThan(0)
    expect(row?.process_status).toBe('running')
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('a slow probe holds up neither the queue\'s hand-on nor a new turn: one whose start moved the row\'s time while it waits stays running', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    let answer!: (a: { alive: boolean }) => void
    probe.answer = () => new Promise((resolve) => { answer = resolve })
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: 'done', isError: false }, ['session-runner'], { source: 'test' })
    // The queue is handed on while the probe still waits.
    await vi.waitFor(() => expect(handedOn).toHaveBeenCalledWith(SID))
    await vi.waitFor(() => expect(probe.asked).toBeGreaterThan(0))
    // A resume starts the next turn meanwhile.
    await tracker.updateSessionRecord(SID, { process_status: 'running', last_status_change: new Date(Date.now() + 1).toISOString(), status_reason: 'message_sent', status_changed_by: 'session-runner' })
    answer({ alive: false })
    await endKeptWork()
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ process_status: 'running', status_reason: 'message_sent' })
  })
})

describe('the probe of a session nobody holds, at its edges', () => {
  it('a session an object took while the probe waited (a send resumed it, the row unchanged) is left as it is: running, its slot kept', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    let answer!: (a: { alive: boolean }) => void
    probe.answer = () => new Promise((resolve) => { answer = resolve })
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: 'done', isError: false }, ['session-runner'], { source: 'test' })
    await vi.waitFor(() => expect(handedOn).toHaveBeenCalledWith(SID))
    await vi.waitFor(() => expect(probe.asked).toBeGreaterThan(0))
    // A send resumes it: the runner holds a new object, and the send's status commit (decided on the
    // running row, no pid yet, no time of its own) leaves status, pid and time as they were.
    hold()
    const before = await tracker.getSessionByClaudeId(SID)
    live._processStatus = 'running'
    ;(session as unknown as { emitStatusChanged(p: string, e?: string, s?: unknown, o?: unknown): void }).emitStatusChanged(
      'IN_PROGRESS', undefined, undefined, { decidedOn: { endedThen: false } })
    await live._statusCommit
    const after = await tracker.getSessionByClaudeId(SID)
    expect([after?.process_status, after?.pid, after?.last_status_change]).toEqual([before?.process_status, before?.pid, before?.last_status_change])
    // The daemon answered before that spawn reached it.
    answer({ alive: false })
    await endKeptWork()
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running' })
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('its host\'s probe throws (the link drops mid-probe): not known, nothing written, its slot kept', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    probe.answer = async () => { throw new Error('the link dropped') }
    const row = await bareTurnEnd()
    expect(probe.asked).toBeGreaterThan(0)
    expect(row?.process_status).toBe('running')
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('the host is asked with the scan\'s status limit (5 s)', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    probe.answer = async () => null
    await bareTurnEnd()
    expect(probe.limits).toEqual([STATUS_PROBE_TIMEOUT_MS])
    expect(STATUS_PROBE_TIMEOUT_MS).toBe(5_000)
  })

  it('a local row whose pid is known gone (an exited process): stopped, and its slot released', async () => {
    await rowRuns({ pid: PID })
    const row = await bareTurnEnd()
    expect(row?.process_status).toBe('stopped')
    await slotReleased()
  })

  it('a local pid this server may not signal (EPERM) lives: nothing written, the row stays running', async () => {
    await rowRuns({ pid: PID })
    const kill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      if (pid === PID && signal === 0) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      return kill(pid, signal)
    }) as typeof process.kill)
    const row = await bareTurnEnd()
    expect(process.kill).toHaveBeenCalledWith(PID, 0)
    expect(row).toMatchObject({ process_status: 'running', pid: PID })
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('an object takes the session after the probe answered gone, before the write runs: the write gives way, the row stays running', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    const gate = heldTrackerLoads()
    let answer!: (a: { alive: boolean }) => void
    probe.answer = () => new Promise((resolve) => { answer = resolve })
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: 'done', isError: false }, ['session-runner'], { source: 'test' })
    await vi.waitFor(() => expect(probe.asked).toBeGreaterThan(0))
    // The probe answers gone with nobody holding it; the write then waits for the tracker.
    gate.arm()
    answer({ alive: false })
    await gate.reached
    // A send resumes it meanwhile: the runner holds a new object.
    hold()
    gate.open()
    await endKeptWork()
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running' })
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('the same over a row already stopped (a health check ended it): the write gives way and the task keeps its slot', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    await tracker.updateSessionRecordConditionally(SID, {
      process_status: 'stopped', status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler',
    } as never, () => true)
    const gate = heldTrackerLoads()
    let answer!: (a: { alive: boolean }) => void
    probe.answer = () => new Promise((resolve) => { answer = resolve })
    bus.emit(EventNames.SESSION_ERROR, { sessionId: SID, taskId, error: 'The CLI died.' }, ['session-runner'], { source: 'test' })
    await vi.waitFor(() => expect(probe.asked).toBeGreaterThan(0))
    gate.arm()
    answer({ alive: false })
    await gate.reached
    hold()
    gate.open()
    await endKeptWork()
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'reconciled_authoritative' })
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })

  it('another writer ends the row while the probe waits (a health check\'s stop): the write gives way, and the slot follows the stopped row', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    let answer!: (a: { alive: boolean }) => void
    probe.answer = () => new Promise((resolve) => { answer = resolve })
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: 'done', isError: false }, ['session-runner'], { source: 'test' })
    await vi.waitFor(() => expect(probe.asked).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 2))
    await tracker.updateSessionRecordConditionally(SID, {
      process_status: 'stopped', status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler',
    } as never, () => true)
    answer({ alive: false })
    await endKeptWork()
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler' })
    await slotReleased()
  })

  it('on a host replica, a copied row (no pid, its process the Mac\'s) is not known gone: nothing written, its slot kept', async () => {
    await rowRuns({ pid: null })
    role.replica = true
    const row = await bareTurnEnd()
    expect(row?.process_status).toBe('running')
    expect((await getTask(taskId)).exec_session_id).toBe(SID)
  })
})

describe('the turn-end write of a session nobody holds, its section run once and twice (the session writer\'s conflict)', () => {
  afterEach(() => { _setSectionRerunForTesting(null) })
  const unhold = () => { (runner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.delete(taskId) }
  /** The probe answers gone while the write waits for the tracker; `meanwhile` runs before the write goes on. */
  async function probedGone(meanwhile: () => void | Promise<void>, end: 'result' | 'error' = 'result'): Promise<void> {
    const gate = heldTrackerLoads()
    let answer!: (a: { alive: boolean }) => void
    probe.answer = () => new Promise((resolve) => { answer = resolve })
    if (end === 'result') bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: 'done', isError: false }, ['session-runner'], { source: 'test' })
    else bus.emit(EventNames.SESSION_ERROR, { sessionId: SID, taskId, error: 'The CLI died.' }, ['session-runner'], { source: 'test' })
    await vi.waitFor(() => expect(probe.asked).toBeGreaterThan(0))
    gate.arm()
    answer({ alive: false })
    await gate.reached
    await meanwhile()
    gate.open()
    await endKeptWork()
  }

  for (const twice of [false, true]) {
    const passes = twice ? 'two passes' : 'one pass'
    it(`${passes}: an object took the session over a row a health check stopped: the write gives way, and the task keeps its slot`, async () => {
      await rowRuns({ pid: null, host: 'devbox' })
      await tracker.updateSessionRecordConditionally(SID, {
        process_status: 'stopped', status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler',
      } as never, () => true)
      _setSectionRerunForTesting(twice ? {} : null)
      await probedGone(() => hold(), 'error')
      expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'reconciled_authoritative' })
      expect((await getTask(taskId)).exec_session_id).toBe(SID)
    })

    it(`${passes}: another writer stopped the row while the probe waited: nothing written, and the slot follows the stopped row`, async () => {
      await rowRuns({ pid: null, host: 'devbox' })
      _setSectionRerunForTesting(twice ? {} : null)
      await probedGone(async () => {
        await new Promise((r) => setTimeout(r, 2))
        await tracker.updateSessionRecordConditionally(SID, {
          process_status: 'stopped', status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler',
        } as never, () => true)
      })
      expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler' })
      await slotReleased()
    })
  }

  it('two passes: the object that held it at the first pass let go before the second: the second writes stopped, and the slot follows it', async () => {
    await rowRuns({ pid: null, host: 'devbox' })
    let first = true
    _setSectionRerunForTesting({ between: (label) => { if (first && label === 'tracker.update-conditionally') { first = false; unhold() } } })
    await probedGone(() => hold())
    expect(first).toBe(false)
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_changed_by: 'session-runner' })
    await slotReleased()
  })
})

describe('controls: a turn end the row does not refuse', () => {
  it('a normal turn end of a held session writes idle with the CLI\'s pid', async () => {
    hold()
    await turnRuns()
    transport(true)
    const row = await turnEnds()
    expect(row).toMatchObject({ process_status: 'idle', pid: PID, status_reason: 'turn_completed' })
  })

  it('a machine\'s verdict of no process over a CLI the runner finds alive still ends the turn idle with the pid', async () => {
    hold()
    await turnRuns()
    // A reconcile that found the CLI gone, wrongly: it ends the row and clears the pid.
    await tracker.updateSessionRecordConditionally(SID, {
      process_status: 'stopped', activity: undefined, pid: undefined,
      status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler',
    } as never, () => true)
    transport(true)
    const row = await turnEnds()
    expect(row).toMatchObject({ process_status: 'idle', pid: PID })
  })
})

describe('the CLI exits after a person\'s Stop (ClaudeCodeSession.handleRemoteProcessExit)', () => {
  const exits = (code: number, stderr: string) =>
    (session as unknown as { handleRemoteProcessExit(code: number, stderr?: string): void }).handleRemoteProcessExit(code, stderr)

  it('the stop coordinator confirmed a person\'s Stop and the CLI then exits with code 1: the row keeps the person\'s stop, and no status move is added', async () => {
    hold()
    await turnRuns()
    transport(true)
    await personStopConfirmed()
    const before = await tracker.getSessionByClaudeId(SID)
    exits(1, 'The CLI was killed.')
    const row = await settled()
    // The exit's write and the runner's turn-end write of the error that follows both give way to the
    // person's end: no error, no reason or author of theirs, the pid gone.
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorMessage).toBeUndefined()
    expect(row?.pid).toBeUndefined()
    expect(endedByPerson(row!)).toBe(true)
    expect(row?.last_status_change).toBe(before?.last_status_change)
    expect(row?.status_history).toEqual(before?.status_history)
  })

  it('a person\'s Stop through terminate, which marks the teardown as asked, then the exit with code 1: the row keeps the person\'s stop', async () => {
    hold()
    await turnRuns()
    transport(true)
    session.markExpectedTeardown('user_terminated')
    await personStopConfirmed()
    const before = await tracker.getSessionByClaudeId(SID)
    exits(1, 'The CLI was killed.')
    const row = await settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorMessage).toBeUndefined()
    expect(endedByPerson(row!)).toBe(true)
    // No status move: the newest is still the person's Stop.
    expect(row?.status_history).toEqual(before?.status_history)
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', reason: 'user_terminated', changed_by: 'user' })
  })
})
