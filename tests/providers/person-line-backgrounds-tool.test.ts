/**
 * A person's line written behind a running turn, in the real session wrapper: when the turn's
 * main-lane Bash or Agent call holds it, the session sends the CLI's `background_tasks` control
 * request for that call (src/providers/person-line-wait.ts, experiment person_line_backgrounds_tool).
 * Claude Code 2.1.322 answers it by returning the call at once with a "running in the background"
 * result, and attaches the waiting line at that boundary (probed by hand 2026-12-05: the line was
 * started 0.7 s after the request, the command still ran to its end and reported).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-person-line-bg'))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { enqueueMessage, resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { bus } from '../../src/core/event-bus.js'
import { PERSON_LINE_GRACE_MS } from '../../src/providers/person-line-wait.js'

let seq = 0

/** A process running a turn, a CLI that reports its queue, and the clock of its line wait driven by the test. */
function runningProcess(sid: string) {
  const writes: Array<{ message: string; uuid?: string }> = []
  const raw: Array<Record<string, unknown>> = []
  const transport = {
    writeMessage: async (message: string, o?: { uuid?: string; onDispatch?: () => void }) => {
      o?.onDispatch?.()
      writes.push({ message, uuid: o?.uuid })
      return true
    },
    writeRaw: (line: string) => { raw.push(JSON.parse(line.trim())); return true },
    renameForSession: () => {},
    writeSyntheticUserEvent: () => {},
    deletePipe: () => {},
    stopTail: () => {},
    flushTail: () => {},
    kill: () => {},
    stop: async () => {},
    hasPipe: true,
    fileSize: 0,
    pid: 6161,
  }
  const session = new ClaudeCodeSession(`bg-task-${sid}`, 'test', '/bin/true')
  Object.assign(session, {
    claudeSessionId: sid, _transport: transport, _processStatus: 'running', _active: true, pid: 6161,
    _sawCommandLifecycle: true, _initSeenThisProcess: true, _turnResultEmitted: false,
  })
  // The wait's clock and timers, driven here; everything else (the switch, the request) is the session's own.
  let now = Date.now()
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  const deps = (session as unknown as { _personLineWait: { deps: Record<string, unknown> } })._personLineWait.deps
  Object.assign(deps, {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t },
    clearTimer: (t: { live: boolean }) => { t.live = false },
  })
  const advance = (ms: number) => {
    now += ms
    for (const t of timers.filter((x) => x.live && x.at <= now)) { t.live = false; t.fn() }
  }
  const runner = new SessionRunner('/bin/true')
  const internals = runner as unknown as { sessions: Map<string, ClaudeCodeSession>; injectMidTurn(sid: string): Promise<void> }
  internals.sessions.set(`bg-task-${sid}`, session)
  const line = (o: Record<string, unknown>) => (session as unknown as { handleStreamLine(l: string): void })
    .handleStreamLine(JSON.stringify(o))
  let msgSeq = 0
  return {
    internals, session, writes, raw, advance,
    toolResult: (id: string) => line({
      type: 'user', session_id: sid, parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    }),
    toolUse: (id: string, name: string, input: Record<string, unknown>, parent?: string) => line({
      type: 'assistant', session_id: sid, parent_tool_use_id: parent ?? null,
      message: { id: `msg-${++msgSeq}`, role: 'assistant', model: 'test', content: [{ type: 'tool_use', id, name, input }] },
    }),
    lifecycle: (uuid: string, state: string) => line({ type: 'command_lifecycle', command_uuid: uuid, state }),
    answer: (requestId: string, response: Record<string, unknown>) => line({
      type: 'control_response', response: { subtype: 'success', request_id: requestId, response },
    }),
  }
}

const bgRequests = (raw: Array<Record<string, unknown>>) => raw
  .filter((r) => r.type === 'control_request' && (r.request as { subtype?: string })?.subtype === 'background_tasks')
const flush = () => new Promise((r) => setTimeout(r, 50))

let SID = ''
beforeEach(async () => {
  SID = `30000000-0000-4000-8000-0000000b1${String(++seq).padStart(3, '0')}`
  closeDb()
  _resetSessionTrackerForTesting()
  resetLineConsumption()
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await createSessionRecord(SID, `bg-task-${SID}`, 'test', WALNUT_HOME, { initialProcessStatus: 'running' })
  await updateConfig({ experimental: { person_line_backgrounds_tool: true } } as never)
})

afterEach(async () => {
  bus.clear()
  resetCache()
  resetLineConsumption()
  closeDb()
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
})

describe('a person line behind a foreground call', () => {
  it('moves the main-lane Bash call that holds it, once, and the line is then read', async () => {
    const p = runningProcess(SID)
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, 'quick question while that builds', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    expect(p.writes).toHaveLength(1)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    p.advance(PERSON_LINE_GRACE_MS)
    await vi.waitFor(() => expect(bgRequests(p.raw)).toHaveLength(1))
    const req = bgRequests(p.raw)[0]
    expect(req.request).toEqual({ subtype: 'background_tasks', tool_use_id: 'toolu-build' })
    p.answer(req.request_id as string, { backgrounded: true })
    p.lifecycle(p.writes[0].uuid!, 'started')
    p.advance(60_000)
    await flush()
    expect(bgRequests(p.raw)).toHaveLength(1)
  })

  it('moves a foreground subagent, never a call of the subagent itself', async () => {
    const p = runningProcess(SID)
    p.toolUse('toolu-agent', 'Agent', { prompt: 'research', subagent_type: 'general-purpose', run_in_background: false })
    p.toolUse('toolu-inner', 'Bash', { command: 'curl example.org' }, 'toolu-agent')
    await enqueueMessage(SID, 'and one more thing', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(PERSON_LINE_GRACE_MS)
    await vi.waitFor(() => expect(bgRequests(p.raw)).toHaveLength(1))
    expect((bgRequests(p.raw)[0].request as { tool_use_id: string }).tool_use_id).toBe('toolu-agent')
  })

  it('an agent line waits as before: nothing is moved for it', async () => {
    const p = runningProcess(SID)
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, '<walnut-message kind="peer-note">a note</walnut-message>', { sentBy: 'agent' })
    await p.internals.injectMidTurn(SID)
    expect(p.writes).toHaveLength(1)
    p.advance(10 * 60_000)
    await flush()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })

  it('with the experiment off, nothing is moved', async () => {
    await updateConfig({ experimental: { person_line_backgrounds_tool: false } } as never)
    const p = runningProcess(SID)
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(PERSON_LINE_GRACE_MS)
    await flush()
    p.advance(10 * 60_000)
    await flush()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })

  it('a line the CLI starts within the grace moves nothing', async () => {
    const p = runningProcess(SID)
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(PERSON_LINE_GRACE_MS / 2)
    p.lifecycle(p.writes[0].uuid!, 'started')
    p.advance(10 * 60_000)
    await flush()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })

  it('a call whose result came before the grace moves nothing', async () => {
    const p = runningProcess(SID)
    p.toolUse('toolu-ls', 'Bash', { command: 'ls' })
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(PERSON_LINE_GRACE_MS / 2)
    p.toolResult('toolu-ls')
    p.advance(10 * 60_000)
    await flush()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })
})
