/**
 * The status a turn's end writes, judged by the row: who ended it, and whether this runner holds the
 * session (src/providers/claude-code-session.ts, SessionRunner's SESSION_RESULT handler and the
 * session's own turn-end commit).
 *
 * Two root causes this pins:
 * - A person's Stop the stop coordinator confirmed, then the stopped turn's result line while the
 *   CLI still lives (it has the signal and has not exited): the runner wrote 'idle' over the stop,
 *   and the session's turn-end commit wrote it again. The row read idle for a CLI about to exit,
 *   until the orphan drain ended it minutes later.
 * - A turn end of a session this runner does not hold: the runner wrote 'stopped' (it has no
 *   process to read, so `?? 'stopped'`) over a session whose CLI lives, and released its task's slot.
 *
 * Each case ends with the row as every write left it, read at once: no timer is advanced and no
 * orphan drain or reconcile is run, so no later healer can make a wrong row right.
 *
 * What's real: a SessionRunner subscribed to the bus (its init), a ClaudeCodeSession fed production
 * init and result lines through handleStreamLine, the tracker and its SQLite store, the stop
 * coordinator's confirm. Stood in: the transport (no process; `hasPipe` is the daemon's word on the
 * CLI's pipe), processNext (counted only).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-turn-end-status-write'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/session-manager.js')>()),
  ensureLocalDaemon: async () => {},
}))

import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { installSessionPort, type SessionPort } from '../../src/core/sessions/session-port.js'
import { leaderSessionPort } from '../../src/core/sessions/session-port-leader.js'
import { resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { bus } from '../../src/core/event-bus.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import type { SessionRecord } from '../../src/core/types.js'

const SID = '7b000000-0000-4000-8000-0000000000e1'
const TASK = 'task-turn-end-write'
const PID = 4242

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

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  closeDb()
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
  vi.spyOn(runner as unknown as { processNext(sid: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  runner.init([])
  // Init's own startup recovery writes the queue: settled before the case runs.
  await runner.startupRecoveryDone
  session = new ClaudeCodeSession(TASK, 'proj', 'unused-cli')
  live = session as unknown as Live
  live.claudeSessionId = SID
  live._active = true
})

afterEach(async () => {
  runner.destroyAndKill()
  await endKeptWork()
  bus.clear()
  installSessionPort(null)
  resetLineConsumption()
  resetCache()
  closeDb()
  tracker._resetSessionTrackerForTesting()
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** The runner holds `session` under its task, as a start or an attach leaves it. */
function hold(): void {
  ;(runner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.set(TASK, session)
  expect(runner.findSessionByClaudeId(SID)).toBe(session)
}

const feed = (obj: Record<string, unknown>) => live.handleStreamLine(JSON.stringify(obj))

/** The session's row, running with the CLI's pid, and the turn's init line read. */
async function turnRuns(): Promise<void> {
  await tracker.createSessionRecord(SID, TASK, 'proj', '/repo/walnut', { initialProcessStatus: 'running', pid: PID })
  live._processStatus = 'running'
  live._initEffortRead = true
  live._modelCatalog = { models: [], fetchedAt: Date.now() }
  live.pid = PID
  feed({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-4-1' })
  await session.sessionReady
  await live._statusCommit
  await endKeptWork()
}

/** What the daemon says of the CLI when the result line is read: `hasPipe` true is a CLI still alive. */
function transport(hasPipe: boolean, extra: Record<string, unknown> = {}): void {
  live._transport = {
    isRemote: true, hasPipe, processName: 'claude', pid: null, outputFile: null, host: null,
    fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0, detach() {}, stopTail() {}, kill() {},
    processInbound: (text: string) => text, ...extra,
  }
}

/** The turn's result line, then every write it set off settled; the row as they left it. */
async function turnEnds(): Promise<SessionRecord | null> {
  feed({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: SID, num_turns: 1, duration_ms: 5 })
  await live._statusCommit
  await endKeptWork()
  await live._statusCommit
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

const stoppedNoPid = (row: SessionRecord | null) => {
  expect(row?.process_status).toBe('stopped')
  expect(row?.pid).toBeUndefined()
}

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
    await live._statusCommit
    await endKeptWork()
    stoppedNoPid(await tracker.getSessionByClaudeId(SID))
    const row = await turnEnds()
    stoppedNoPid(row)
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', changed_by: 'user' })
  })
})

describe('a turn end of a session this runner does not hold', () => {
  it('writes no status of the runner\'s: a CLI that lives ends its turn idle with its pid, never stopped on the way', async () => {
    // The under-gate shape: a session object the runner's map does not hold reads its result line.
    expect(runner.findSessionByClaudeId(SID)).toBeUndefined()
    await turnRuns()
    transport(true)
    const row = await turnEnds()
    expect(row).toMatchObject({ process_status: 'idle', pid: PID })
    // No 'stopped' was written for it at any point of the turn end.
    expect((row?.status_history ?? []).map((m) => m.process_status)).not.toContain('stopped')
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
