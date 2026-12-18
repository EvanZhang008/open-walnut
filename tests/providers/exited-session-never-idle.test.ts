/**
 * A Claude Code session whose CLI process has ended never reads as 'idle'.
 *
 * 'idle' names a live CLI waiting between turns: task_start refuses a task holding an idle or
 * running record (409 session_exists, src/core/sessions/task-start.ts). 2026-12-18: a CLI that
 * exited quietly right after a result that still saw it up left its record 'idle' for 12 s, until
 * the health monitor's liveness check wrote 'stopped', and a task_start in that window was refused.
 *
 * Behaviour: each way a turn's end meets the process's end leaves 'stopped' (in memory and on the
 * record), a failed turn stays 'error'. Ratchet: every 'idle' the session class sets goes through
 * idleUnlessEnded(), which knows whether the process ended, and the runner's turn-end write checks
 * the same before it says 'idle' or 'running'.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/phase.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/core/phase.js')>(),
  applySessionPhase: vi.fn(async () => {}),
}))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import * as sessionManager from '../../src/providers/session-manager.js'
import * as turnRecorder from '../../src/core/observability/recorder.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FILE = 'src/providers/claude-code-session.ts'

interface Internals {
  claudeSessionId: string | null
  pid: number | null
  _transport: Record<string, unknown>
  _processStatus: string
  _statusCommit: Promise<unknown>
  _settledCommandFailure: boolean
  handleQuietProcessExit(): void
  handleStreamLine(line: string): void
}

let n = 0

async function session(opts: { remote?: boolean; pipe?: boolean } = {}): Promise<{ s: ClaudeCodeSession; inner: Internals; sid: string }> {
  const sid = `exited-never-idle-${++n}`
  await createSessionRecord(sid, `task-${sid}`, 'proj')
  await updateSessionRecord(sid, { process_status: 'running', pid: 4242 })
  const s = new ClaudeCodeSession(`task-${sid}`, 'proj', 'unused-cli')
  const inner = s as unknown as Internals
  inner.claudeSessionId = sid
  inner.pid = 4242
  inner._processStatus = 'running'
  inner._transport = {
    isRemote: opts.remote ?? false, hasPipe: opts.pipe ?? true, imageCache: new Map(), fileSize: 0,
    writeRaw: vi.fn(() => { throw new Error('Unexpected CLI control query') }),
    processInbound: vi.fn((text: string) => text),
    renameForSession: vi.fn(), deletePipe: vi.fn(), stopTail: vi.fn(),
  }
  return { s, inner, sid }
}

function result(sid: string, isError = false): string {
  return JSON.stringify({
    type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError, session_id: sid,
    result: isError ? 'API Error: 529 Overloaded' : 'done', num_turns: 1, duration_ms: 1500, duration_api_ms: 0,
    total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 },
  })
}

/** The daemon's exit event, as the transport reports it: the pipe is gone, then the quiet exit runs. */
function exitQuietly(inner: Internals): void {
  inner._transport.hasPipe = false
  inner.handleQuietProcessExit()
}

/** The record once this session's status writes are in. */
async function settledRecord(inner: Internals, sid: string) {
  await inner._statusCommit
  await endKeptWork()
  return getSessionByClaudeId(sid)
}

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  vi.spyOn(turnRecorder, 'recordTurn').mockImplementation(() => {})
  vi.spyOn(sessionManager, 'createSessionManager').mockImplementation(() => { throw new Error('Unexpected session transport creation') })
  const prototype = ClaudeCodeSession.prototype as unknown as Record<string, unknown>
  for (const name of ['persistSessionRecord', 'refreshAppliedSettings', 'getContextUsage', 'getModelCatalog']) {
    vi.spyOn(prototype as never, name as never).mockResolvedValue(null as never)
  }
  for (const name of ['seedCliContextWindow', 'startStallDiagTimer']) {
    vi.spyOn(prototype as never, name as never).mockImplementation((() => {}) as never)
  }
  // The pid probe of the result handler: the CLI is up when the result is read.
  vi.spyOn(process, 'kill').mockImplementation(() => true)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
})

afterEach(async () => {
  await endKeptWork()
  bus.clear()
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

describe('a session whose CLI ended never reads as idle', () => {
  it('a quiet exit after a result that saw the CLI up: stopped, on the record too (the 2026-12-18 case)', async () => {
    const { s, inner, sid } = await session()
    inner.handleStreamLine(result(sid))
    expect(s.processStatus).toBe('idle')
    await updateSessionRecord(sid, { pendingPermission: { requestId: 'req-1', toolName: 'Bash', input: {} } as never })
    exitQuietly(inner)
    expect(s.processStatus).toBe('stopped')
    expect(s.processEnded).toBe(true)
    const record = await settledRecord(inner, sid)
    expect(record).toMatchObject({ process_status: 'stopped', status_reason: 'normal_completion' })
    // A prompt the ended CLI asked cannot be answered any more.
    expect(record?.pendingPermission).toBeUndefined()
  })

  it('a pipe found alive again without a spawn is a live CLI, not an ended one', async () => {
    const { s, inner } = await session()
    exitQuietly(inner)
    expect(s.processEnded).toBe(true)
    inner._transport.hasPipe = true
    expect(s.processEnded).toBe(false)
  })

  it('a quiet exit in the middle of a turn completes it as stopped', async () => {
    const { s, inner, sid } = await session()
    const results: Record<string, unknown>[] = []
    bus.subscribe('main-ai', (e) => { if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>) })
    exitQuietly(inner)
    expect(results).toHaveLength(1)
    expect(s.processStatus).toBe('stopped')
    expect((await settledRecord(inner, sid))?.process_status).toBe('stopped')
  })

  it('a remote result that finds the CLI already gone: stopped', async () => {
    const { s, inner, sid } = await session({ remote: true, pipe: false })
    inner.handleStreamLine(result(sid))
    expect(s.processStatus).toBe('stopped')
  })

  it('a failed turn stays error through its quiet exit', async () => {
    const { s, inner, sid } = await session()
    inner.handleStreamLine(result(sid, true))
    expect(s.processStatus).toBe('error')
    exitQuietly(inner)
    expect(s.processStatus).toBe('error')
    expect((await settledRecord(inner, sid))?.process_status).toBe('error')
  })
})

describe('ratchet: every idle the session sets knows whether its process ended', () => {
  const src = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))

  it("no '_processStatus = ...' assignment names 'idle' itself", () => {
    const bare = code.filter((l) => /\b_processStatus\s*=(?!=)[^\n]*'idle'/.test(l)).map((l) => l.trim())
    expect(bare, "set 'idle' through this.idleUnlessEnded(): an ended CLI is 'stopped'").toEqual([])
  })

  it('idleUnlessEnded reads the process end, and the runner turn-end write checks it before a live status', () => {
    expect(src).toMatch(/private idleUnlessEnded\(\): 'idle' \| 'stopped' \{\s*return this\.processEnded \? 'stopped' : 'idle'/)
    // An ended session's own status wins over the turn's 'idle' or 'running' captured at the result.
    expect(src).toContain("const status = turnStatus !== 'error' && cliSession?.processEnded ? cliSession.processStatus : turnStatus")
  })
})
