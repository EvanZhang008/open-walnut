/**
 * A turn that starts without its Walnut tools is counted at its start and mended in it, and a Walnut
 * MCP server from an older build than its host runs is restarted between turns
 * (ClaudeCodeSession.checkTurnWalnutTools, restartWalnutServerBehind; usage-watch/mount-watch.ts).
 *
 * 2026-11-29 audit: two sessions began a turn right after Claude Code gave up on Walnut's tool list at
 * a wake, and ran it to its end with none of the tools (4 h 08 min and 54 min); the turn-end check saw
 * the mount connected again by then and counted nothing. Two servers started 11-26 and 11-28 still ran
 * the code before the fix. Claude Code 2.1.322 restarts a server on `mcp_reconnect`, and the restarted
 * server's tools reach the running turn (tested against a server that let its first list time out).
 *
 * ZERO real side effects: mock-claude.mjs under a MockDaemon, stores in a temp dir.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

// The host's daemon: it serves `walnut mcp-server`, and runs this build (the one a new server starts from).
/** `starts`: what the server started beside the session does (walnut-mount-probe.ts); null: the host cannot be asked. */
const host = { version: 'walnut-daemon-0123456789ab' as string | null, starts: null as boolean | null }
vi.mock('../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<typeof import('../../src/providers/daemon-connection.js')>()),
  getConnectedDaemonConnection: () => ({
    hasCapability: (cap: string) => cap === 'walnut-mcp-v1' || (cap === 'host-script-v1' && host.starts !== null), daemonVersion: host.version, daemonDir: '/daemon-dir',
    send: async () => ({ ok: true, code: 0, stdout: `walnut-start-check\n${host.starts ? '{"jsonrpc":"2.0","id":1,"result":{}}\n' : ''}` }),
  }),
}))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { log } from '../../src/logging/index.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
let daemon: MockDaemon

async function waitUntil(pred: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function start(taskId: string, message: string): ClaudeCodeSession {
  const s = new ClaudeCodeSession(taskId, 'proj', MOCK_CLI)
  s._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
  s.send(message, WALNUT_HOME, undefined, 'bypass')
  return s
}

/** Control requests of this subtype written to the CLI (each rides a sendRaw line as text). */
const sent = (subtype: string) => daemon.getCommandHistory().filter((e) => {
  if (e.cmd !== 'sendRaw') return false
  try { return (JSON.parse(String((e.payload as { raw?: unknown }).raw)) as { request?: { subtype?: unknown } }).request?.subtype === subtype } catch { return false }
}).length

beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })

let results = 0
let restoreGap = 0
beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  daemon.clearCommandHistory()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  const [db, tracker] = await Promise.all([import('../../src/core/session-db.js'), import('../../src/core/session-tracker.js')])
  db.closeDb()
  tracker._resetSessionTrackerForTesting()
  const { setUsageWatchFile } = await import('../../src/core/usage-watch/store.js')
  const { _resetUsageRecorderForTesting } = await import('../../src/core/usage-watch/record.js')
  setUsageWatchFile(path.join(WALNUT_HOME, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true, Date.now() - 60_000)
  results = 0
  bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
  // Asked at every turn end here.
  restoreGap = ClaudeCodeSession.TURN_END_MOUNT_GAP_MS
  ClaudeCodeSession.TURN_END_MOUNT_GAP_MS = 0
  host.version = 'walnut-daemon-0123456789ab'
})

afterEach(async () => {
  await endKeptWork()
  ClaudeCodeSession.TURN_END_MOUNT_GAP_MS = restoreGap
  delete process.env.MOCK_CLAUDE_MCP_INIT_TOOLS
  delete process.env.MOCK_CLAUDE_MCP_SERVER_VERSION
  const { closeUsageWatchStore, setUsageWatchFile } = await import('../../src/core/usage-watch/store.js')
  const { _resetUsageRecorderForTesting } = await import('../../src/core/usage-watch/record.js')
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

import { readToolErrors } from '../../src/core/usage-watch/store.js'
import { flushUsage } from '../../src/core/usage-watch/record.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

function gone(): { sid: string; code: string }[] {
  flushUsage()
  return readToolErrors({ since: 0, limit: 20 }).filter((r) => r.code === 'tools_gone')
}

describe('a turn that starts without its Walnut tools', () => {
  const initTools = () => path.join(WALNUT_HOME, 'init-tools.txt')
  async function turn(session: ClaudeCodeSession, n: number, walnut: number): Promise<void> {
    await fsp.writeFile(initTools(), `walnut=${walnut}`)
    expect(await session.writeMessage(`snapshot-clean-turn:t${n}`)).toBe(true)
    await waitUntil(() => results >= n, 15000, `result ${n}`)
  }
  async function begin(taskId: string, walnut: number): Promise<ClaudeCodeSession> {
    await fsp.writeFile(initTools(), `walnut=${walnut}`)
    process.env.MOCK_CLAUDE_MCP_INIT_TOOLS = initTools()
    // The server runs the host's build: nothing restarts it for its build.
    process.env.MOCK_CLAUDE_MCP_SERVER_VERSION = host.version!
    const session = start(taskId, 'snapshot-clean-turn:t1')
    await waitUntil(() => results >= 1, 15000, 'result 1')
    return session
  }

  it('after a turn that had them, is counted at its start and its server restarted; tools that stay gone are one drop', async () => {
    const info = vi.spyOn(log.session, 'info')
    const session = await begin('t-turn-tools', 3)
    // 96 to 0, as in the 2026-11-29 audit.
    await turn(session, 2, 0)
    await waitUntil(() => sent('mcp_reconnect') >= 1, 8000, 'server restarted in the turn')
    // Claude Code's success answer carries no payload: it reads as done (2026-11-29, live: read as failed).
    await waitUntil(() => info.mock.calls.some(([m]) => m === 'walnut MCP server restarted'), 8000, 'restart logged')
    expect(info.mock.calls.find(([m]) => m === 'walnut MCP server restarted')?.[1]).toEqual(expect.objectContaining({ ok: true }))
    info.mockRestore()
    expect(gone()).toEqual([expect.objectContaining({ sid: session.sessionId, code: 'tools_gone' })])
    // Still none after the turn end saw them back: a turn without them again, counted, but the first
    // turn after a restart is the new server's first, which asks for no second restart.
    await waitUntil(() => sent('mcp_status') >= 2 && !(session as unknown as { _mountAsking: boolean })._mountAsking, 8000, 'turn 2 end judged')
    await turn(session, 3, 0)
    await waitUntil(() => gone().length >= 2, 8000, 'second row')
    expect(sent('mcp_reconnect')).toBe(1)
    // Back, then gone again: a drop of its own.
    await turn(session, 4, 3)
    await turn(session, 5, 0)
    await waitUntil(() => sent('mcp_reconnect') >= 2, 8000, 'second drop mended')
    await waitUntil(() => gone().length >= 3, 8000, 'third row')
    expect(gone()).toHaveLength(3)
    expect(sent('mcp_reconnect')).toBe(2)
    await session.gracefulStop(true).catch(() => {})
  }, 60_000)

  it('a process\'s first turn that starts without them and has them back by its end is one row, and no restart', async () => {
    // 2026-11-28: a resumed process's first turn began with walnut connected and none of its tools
    // (Claude Code's first list timed out at a wake) and got them back 16 min later; nothing counted.
    const session = await begin('t-turn-first', 0)
    // The turn end's ask says connected with its tools (the mock's default): back within the turn.
    await waitUntil(() => sent('mcp_status') >= 1, 8000, 'turn end asked')
    await waitUntil(() => gone().length >= 1, 8000, 'tools_gone row')
    expect(gone()).toEqual([expect.objectContaining({ sid: session.sessionId, code: 'tools_gone' })])
    expect(sent('mcp_reconnect')).toBe(0)
    // The next turn starts with them, its end asked again: still the one row.
    await turn(session, 2, 3)
    await waitUntil(() => sent('mcp_status') >= 2, 8000, 'second turn end asked')
    expect(gone()).toHaveLength(1)
    await session.gracefulStop(true).catch(() => {})
  }, 30_000)

  it('a first turn whose mount is still starting (pending) and has its tools by the turn end counts nothing', async () => {
    process.env.MOCK_CLAUDE_MCP_INIT_PENDING = '1'
    try {
      const session = await begin('t-turn-pending', 0)
      await waitUntil(() => sent('mcp_status') >= 1, 8000, 'turn end asked')
      // The turn end's answer is judged before the check below.
      await waitUntil(() => (session as unknown as { _mountAskedPid: number | null })._mountAskedPid !== null, 8000, 'turn end judged')
      expect(gone()).toEqual([])
      expect(sent('mcp_reconnect')).toBe(0)
      await session.gracefulStop(true).catch(() => {})
    } finally { delete process.env.MOCK_CLAUDE_MCP_INIT_PENDING }
  }, 30_000)

  type Bg = Map<string, { status: string; isBackgrounded?: boolean; taskType?: string; startedAt?: number }>
  const bgOf = (session: ClaudeCodeSession) => (session as unknown as { _bgTasks: Bg })._bgTasks

  it('waits for a background agent that may be calling the server, then restarts it when it ends', async () => {
    const session = await begin('t-turn-bg', 3)
    const bg = bgOf(session)
    // A detached subagent started before the drop: it keeps its own tool list and may be calling the server.
    bg.set('bg-1', { status: 'running', isBackgrounded: true, taskType: 'local_agent', startedAt: Date.now() - 1000 })
    await turn(session, 2, 0)
    await waitUntil(() => gone().length >= 1, 8000, 'tools_gone row')
    expect(sent('mcp_reconnect')).toBe(0)
    // It ends: the restart goes out with its end, not at a later turn.
    bg.set('bg-1', { status: 'completed', isBackgrounded: true, taskType: 'local_agent' })
    ;(session as unknown as { _emitBackgroundTasksUpdate(sid: string): void })._emitBackgroundTasksUpdate(session.sessionId!)
    await waitUntil(() => sent('mcp_reconnect') >= 1, 8000, 'restarted once the agent ended')
    expect(gone()).toHaveLength(1)
    await session.gracefulStop(true).catch(() => {})
  }, 40_000)

  it('never waits for a background shell command (a build, a test run), and waits for an agent at most RECONNECT_WAIT_MS', async () => {
    const session = await begin('t-turn-bash', 3)
    const bg = bgOf(session)
    bg.set('bash-1', { status: 'running', isBackgrounded: true, taskType: 'local_bash', startedAt: Date.now() - 1000 })
    await turn(session, 2, 0)
    await waitUntil(() => sent('mcp_reconnect') >= 1, 8000, 'restarted beside a shell command')
    // An agent whose end event was lost: the restart waits no longer than the cap.
    const cap = ClaudeCodeSession.RECONNECT_WAIT_MS
    ClaudeCodeSession.RECONNECT_WAIT_MS = 0
    try {
      bg.set('agent-1', { status: 'running', isBackgrounded: true, taskType: 'local_agent', startedAt: Date.now() - 1000 })
      await turn(session, 3, 3)
      await turn(session, 4, 0)
      await waitUntil(() => sent('mcp_reconnect') >= 2, 8000, 'restarted past the cap')
    } finally { ClaudeCodeSession.RECONNECT_WAIT_MS = cap }
    await session.gracefulStop(true).catch(() => {})
  }, 40_000)

  it('a second drop soon after the first is counted too (a turn with the tools ends the drop)', async () => {
    // The turn end asks no more after the first (as within its 15 minutes): only the inits tell.
    ClaudeCodeSession.TURN_END_MOUNT_GAP_MS = 60 * 60_000
    const session = await begin('t-turn-twice', 3)
    // The first turn end's answer is in (the mount connected) before the next turn starts.
    await waitUntil(() => (session as unknown as { _mountAskedPid: number | null })._mountAskedPid !== null, 8000, 'first turn end judged')
    await turn(session, 2, 0)
    await waitUntil(() => sent('mcp_reconnect') >= 1, 8000, 'first restart')
    await turn(session, 3, 3)
    await turn(session, 4, 0)
    await waitUntil(() => sent('mcp_reconnect') >= 2, 8000, 'second restart')
    await waitUntil(() => gone().length >= 2, 8000, 'second row')
    expect(sent('mcp_status')).toBe(1)
    await session.gracefulStop(true).catch(() => {})
  }, 40_000)

  it('a turn with its tools asks for no restart and counts nothing', async () => {
    process.env.MOCK_CLAUDE_MCP_SERVER_VERSION = host.version!
    const session = start('t-turn-tools-ok', 'snapshot-clean-turn:one')
    await waitUntil(() => results >= 1 && sent('mcp_status') >= 1, 15000, 'turn end asked')
    expect(sent('mcp_reconnect')).toBe(0)
    expect(gone()).toEqual([])
    await session.gracefulStop(true).catch(() => {})
  }, 30_000)
})

describe('a Walnut MCP server from an older build than its host runs', () => {
  it('is restarted at a turn end, once for that build', async () => {
    // Started before builds were named: it says "1".
    process.env.MOCK_CLAUDE_MCP_SERVER_VERSION = '1'
    const session = start('t-old-build', 'snapshot-clean-turn:one')
    await waitUntil(() => sent('mcp_reconnect') >= 1, 15000, 'old server restarted')
    // The host still runs that build after the restart (it lags): asked again, never restarted again.
    expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
    await waitUntil(() => results >= 2 && sent('mcp_status') >= 2, 15000, 'second turn end asked')
    expect(sent('mcp_reconnect')).toBe(1)
    expect(gone()).toEqual([])
    await session.gracefulStop(true).catch(() => {})
  }, 40_000)

  it('is left alone when its build is the host\'s, or the host\'s build is not known', async () => {
    process.env.MOCK_CLAUDE_MCP_SERVER_VERSION = host.version!
    const a = start('t-same-build', 'snapshot-clean-turn:one')
    await waitUntil(() => results >= 1 && sent('mcp_status') >= 1, 15000, 'turn end asked')
    await a.gracefulStop(true).catch(() => {})
    host.version = null
    process.env.MOCK_CLAUDE_MCP_SERVER_VERSION = '1'
    const b = start('t-unknown-host', 'snapshot-clean-turn:one')
    await waitUntil(() => results >= 2 && sent('mcp_status') >= 2, 15000, 'turn end asked')
    expect(sent('mcp_reconnect')).toBe(0)
    await b.gracefulStop(true).catch(() => {})
  }, 40_000)
})

describe('a Walnut MCP server of an older build in a process that sits idle (the stale-build sweep)', () => {
  // 2026-12-14: idle sessions reached no turn end after a deploy, so their servers kept the deleted
  // build they started from (Mac: 6 servers, 5 builds, 0.76 GB).
  it('is restarted with no turn, once per host build; a process with a turn running is passed over', async () => {
    process.env.MOCK_CLAUDE_MCP_SERVER_VERSION = host.version!
    const session = start('t-idle-sweep', 'snapshot-clean-turn:one')
    const judged = () => (session as unknown as { _walnutBuildJudged: unknown; _mountAsking: boolean })
    await waitUntil(() => results >= 1 && session.processStatus === 'idle' && judged()._walnutBuildJudged !== null && !judged()._mountAsking, 15000, 'turn end judged')
    expect(sent('mcp_reconnect')).toBe(0)
    // The host is on the build the turn end judged: the sweep asks nothing.
    expect(await session.restartStaleWalnutServer()).toBe(false)
    expect(sent('mcp_status')).toBe(1)
    // A deploy: the host runs a new build; the process's server is still the old one.
    host.version = 'walnut-daemon-fedcba987654'
    // A turn runs (as a process attached after a restart reads it): left alone, nothing asked.
    const st = session as unknown as { _processStatus: string; _activity: string | undefined; _turnResultEmitted: boolean }
    st._processStatus = 'running'
    st._turnResultEmitted = false
    st._activity = 'Using Bash'
    expect(await session.restartStaleWalnutServer()).toBe(false)
    expect(sent('mcp_status')).toBe(1)
    // Running only for a background command the last turn left: between turns, restarted.
    st._activity = 'Background command running'
    // A new server does not start there now: the old one, which works, stays, and the next sweep asks again.
    host.starts = false
    expect(await session.restartStaleWalnutServer()).toBe(false)
    expect(sent('mcp_status')).toBe(2)
    expect(sent('mcp_reconnect')).toBe(0)
    host.starts = true
    expect(await session.restartStaleWalnutServer()).toBe(true)
    expect(sent('mcp_status')).toBe(3)
    expect(sent('mcp_reconnect')).toBe(1)
    // Judged against that build: the next sweeps send nothing, even while the mock still says the old build.
    expect(await session.restartStaleWalnutServer()).toBe(false)
    expect(sent('mcp_status')).toBe(3)
    // A background agent that may be calling the server: left alone.
    host.version = 'walnut-daemon-111111111111'
    const bg = (session as unknown as { _bgTasks: Map<string, Record<string, unknown>> })._bgTasks
    bg.set('agent-1', { status: 'running', isBackgrounded: true, taskType: 'local_agent', startedAt: Date.now() })
    expect(await session.restartStaleWalnutServer()).toBe(false)
    expect(sent('mcp_status')).toBe(3)
    expect(sent('mcp_reconnect')).toBe(1)
    host.starts = null
    await session.gracefulStop(true).catch(() => {})
  }, 40_000)
})
