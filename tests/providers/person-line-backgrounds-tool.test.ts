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
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
import { trackSession, endStallTimers } from '../helpers/runner-quiet.js'
import { mutateStore } from '../../src/core/session-queue-store.js'
import { _settleRecentTouchesForTesting } from '../../src/core/recent-task-touch.js'
import { PERSON_LINE_GRACE_MS } from '../../src/providers/person-line-wait.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

let seq = 0
const ROOT = resolve(import.meta.dirname, '..', '..')

/** A process running a turn, a CLI that reports its queue, and the clock of its line wait driven by the test. */
function runningProcess(sid: string, o: { sawLifecycle?: boolean } = {}) {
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
  const session = trackSession(new ClaudeCodeSession(`bg-task-${sid}`, 'test', '/bin/true'))
  Object.assign(session, {
    claudeSessionId: sid, _transport: transport, _processStatus: 'running', _active: true, pid: 6161,
    _sawCommandLifecycle: o.sawLifecycle ?? true, _initSeenThisProcess: true, _turnResultEmitted: false,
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
  const line = (o: Record<string, unknown>, v?: number) => (session as unknown as { handleStreamLine(l: string, v?: number): void })
    .handleStreamLine(JSON.stringify(o), v)
  let msgSeq = 0
  const wait = (session as unknown as { _personLineWait: { checkEnded(): Promise<void>; calls: Map<string, unknown> } })._personLineWait
  return {
    internals, session, writes, raw, advance,
    // Every check the timers started has ended: a request the clock made due is on the wire by now, or none is.
    checkEnded: () => wait.checkEnded(),
    // The wait knows the open call (the attach's read-on handed it over).
    adopted: (id: string) => vi.waitFor(() => expect(wait.calls.has(id)).toBe(true)),
    toolResult: (id: string) => line({
      type: 'user', session_id: sid, parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    }),
    toolUse: (id: string, name: string, input: Record<string, unknown>, parent?: string, v?: number) => line({
      type: 'assistant', session_id: sid, parent_tool_use_id: parent ?? null,
      message: { id: `msg-${++msgSeq}`, role: 'assistant', model: 'test', content: [{ type: 'tool_use', id, name, input }] },
    }, v),
    lifecycle: (uuid: string, state: string) => line({ type: 'command_lifecycle', command_uuid: uuid, state }),
    state: (state: string) => line({ type: 'system', subtype: 'session_state_changed', session_id: sid, state }),
    init: () => line({ type: 'system', subtype: 'init', session_id: sid, model: 'test', tools: [], capabilities: ['msg_lifecycle_v1'] }),
    answer: (requestId: string, response: Record<string, unknown>) => line({
      type: 'control_response', response: { subtype: 'success', request_id: requestId, response },
    }),
  }
}

const bgRequests = (raw: Array<Record<string, unknown>>) => raw
  .filter((r) => r.type === 'control_request' && (r.request as { subtype?: string })?.subtype === 'background_tasks')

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
  await endKeptWork()
  endStallTimers()
  // A person's queued line saves its Recent touch in the background (it reads the session store);
  // that, the queue's writes and the bus handlers end before the store and its home go.
  try {
    await _settleRecentTouchesForTesting()
    await mutateStore(() => undefined)
    await bus.handlersSettled()
  } finally {
    bus.clear()
    resetCache()
    resetLineConsumption()
    closeDb()
    _resetSessionTrackerForTesting()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
  }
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
    await p.checkEnded()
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
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })

  it('with the experiment off, nothing is moved', async () => {
    await updateConfig({ experimental: { person_line_backgrounds_tool: false } } as never)
    const p = runningProcess(SID)
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(PERSON_LINE_GRACE_MS)
    await p.checkEnded()
    p.advance(10 * 60_000)
    await p.checkEnded()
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
    await p.checkEnded()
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
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })
})

/**
 * After a server restart (it attaches again to the CLI the daemon kept alive), the call already
 * running and the first lines written are known to the wait as in steady state. Before: the attach
 * read only what the CLI wrote next, so the running call's tool_use was never read; a read-on's
 * caught-up tool_use was skipped as history; and a line written before the session saw the process
 * name its lines was never counted, even once the CLI named it `queued`.
 */
describe('a person line behind a foreground call, right after a restart', () => {
  type Adopt = { adoptOpenCallsAfterAttach(record: unknown, tail: unknown, cursor: number, turn: number): void; _personLineWait: { turn: number } }

  it('the call the attach found open in the stream is moved for a line written after the attach', async () => {
    const p = runningProcess(SID)
    const s = p.session as unknown as Adopt
    s.adoptOpenCallsAfterAttach({ claudeSessionId: SID, host: null },
      { fold: { openCalls: [{ id: 'toolu-before', tool: 'Bash', msgId: 'msg-before' }], openCallsAt: 4096 }, fileSize: 4096 }, 4096, s._personLineWait.turn)
    await p.adopted('toolu-before')
    await enqueueMessage(SID, 'did the restart lose my build?', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    p.advance(PERSON_LINE_GRACE_MS)
    await vi.waitFor(() => expect(bgRequests(p.raw)).toHaveLength(1))
    expect((bgRequests(p.raw)[0].request as { tool_use_id: string }).tool_use_id).toBe('toolu-before')
  })

  it('the first running state read after an attach mid-turn keeps the adopted call: it is the same turn', async () => {
    const p = runningProcess(SID)
    const s = p.session as unknown as Adopt
    s.adoptOpenCallsAfterAttach({ claudeSessionId: SID, host: null },
      { fold: { openCalls: [{ id: 'toolu-before', tool: 'Bash', msgId: 'msg-before' }], openCallsAt: 4096 }, fileSize: 4096 }, 4096, s._personLineWait.turn)
    await p.adopted('toolu-before')
    // An attached object has seen no turn edge: the CLI's next {running} (an answered prompt, a
    // background agent's result) used to read as a new turn and drop the call.
    p.state('running')
    await enqueueMessage(SID, 'is the build still going?', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    p.advance(PERSON_LINE_GRACE_MS)
    await vi.waitFor(() => expect(bgRequests(p.raw)).toHaveLength(1))
    expect((bgRequests(p.raw)[0].request as { tool_use_id: string }).tool_use_id).toBe('toolu-before')
  })

  it('a real new turn after the attach (its init) clears the adopted call', async () => {
    const p = runningProcess(SID)
    const s = p.session as unknown as Adopt
    s.adoptOpenCallsAfterAttach({ claudeSessionId: SID, host: null },
      { fold: { openCalls: [{ id: 'toolu-before', tool: 'Bash' }], openCallsAt: 4096 }, fileSize: 4096 }, 4096, s._personLineWait.turn)
    await p.adopted('toolu-before')
    p.init()
    p.state('running')
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(10 * 60_000)
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })

  it('an adopted call that returns, or one that returned before the adoption, is never asked about', async () => {
    const p = runningProcess(SID)
    const s = p.session as unknown as Adopt
    const turn = s._personLineWait.turn
    p.toolResult('toolu-gone')
    s.adoptOpenCallsAfterAttach({ claudeSessionId: SID, host: null },
      { fold: { openCalls: [{ id: 'toolu-gone', tool: 'Bash' }, { id: 'toolu-ends', tool: 'Bash' }], openCallsAt: 10 }, fileSize: 10 }, 10, turn)
    await p.adopted('toolu-ends')
    p.toolResult('toolu-ends')
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(10 * 60_000)
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })

  it('a call a read-on catches up is known; one replayed below the watermark is not', async () => {
    const p = runningProcess(SID)
    Object.assign(p.session, { _consumedOffset: 1_000 })
    p.session.openCatchUp(1_000, 9_000, 9_001)
    try {
      p.toolUse('toolu-old', 'Bash', { command: 'an earlier turn' }, undefined, 900)
      p.toolUse('toolu-caught-up', 'Bash', { command: 'bun run build' }, undefined, 5_000)
    } finally { p.session.closeCatchUp() }
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.advance(PERSON_LINE_GRACE_MS)
    await vi.waitFor(() => expect(bgRequests(p.raw)).toHaveLength(1))
    expect((bgRequests(p.raw)[0].request as { tool_use_id: string }).tool_use_id).toBe('toolu-caught-up')
    // The CLI answers the request, so the check has ended when the clock moves on.
    p.answer(bgRequests(p.raw)[0].request_id as string, { backgrounded: true })
    p.advance(10 * 60_000)
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(1)
  })

  it('a line written before the session saw the CLI name its lines counts once the CLI names it queued', async () => {
    const p = runningProcess(SID, { sawLifecycle: false })
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, 'quick question after the restart', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    expect(p.writes).toHaveLength(1)
    p.advance(PERSON_LINE_GRACE_MS)
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(0)
    // The CLI's first frame since the restart: it holds the line, which has waited since its write.
    p.lifecycle(p.writes[0].uuid!, 'queued')
    p.advance(0)
    await vi.waitFor(() => expect(bgRequests(p.raw)).toHaveLength(1))
    expect((bgRequests(p.raw)[0].request as { tool_use_id: string }).tool_use_id).toBe('toolu-build')
  })

  it('such a line is never counted while the CLI does not name it, and an agent line never is', async () => {
    const p = runningProcess(SID, { sawLifecycle: false })
    p.toolUse('toolu-build', 'Bash', { command: 'bun run build' })
    await enqueueMessage(SID, '<walnut-message kind="peer-note">a note</walnut-message>', { sentBy: 'agent' })
    await p.internals.injectMidTurn(SID)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    p.advance(10 * 60_000)
    await p.checkEnded()
    expect(bgRequests(p.raw)).toHaveLength(0)
  })
})

describe('the session feeds the wait through the one rule, the attach hands it the open calls (ratchet)', () => {
  const src = readFileSync(join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')
  const reconcile = readFileSync(join(ROOT, 'src/core/session-reconcile.ts'), 'utf8')

  it('every stream line not replayed below the watermark reaches observe, and no call is fed by hand', () => {
    expect(src.match(/this\._personLineWait\.observe\(/g)).toHaveLength(1)
    expect(src).toContain('if (this._isReplayedByOffset() !== true) this._personLineWait.observe(event)')
    expect(src).not.toMatch(/_personLineWait\.tool(?:Opened|Closed)\(/)
  })

  it('the attach\'s fold counts calls with the same rule, before its anchor too', () => {
    const body = reconcile.slice(reconcile.indexOf('function foldTailLine('), reconcile.indexOf('function finishTailFold('))
    expect(body.match(/s\.calls\.observe\(/g)).toHaveLength(2)
    expect(reconcile).toContain('fold.openCalls = openCalls')
    expect(reconcile).toContain('fold.openCallsAt = s.lineEndOffset')
  })

  it('attachToExisting hands the open calls over on both its evidence paths, with the turn taken before it attached', () => {
    const start = src.indexOf('static async attachToExisting(')
    const body = src.slice(start, src.indexOf('session._startSettledAtMs = Date.now()', start))
    expect(body.match(/session\.adoptOpenCallsAfterAttach\(record, /g)).toHaveLength(2)
    expect(body.indexOf('callsTurn = session._personLineWait.turn')).toBeLessThan(body.indexOf('await session._transport.attach({'))
    // Only a placed turn edge resets the wait: an attached object's first {running} is the turn it attached in.
    expect(src).toContain("if (source !== 'state-running' || this._turnResultEmitted) this._personLineWait.turnReset()")
  })

  it('a person line the session could not count at its write is kept, and the CLI\'s queued word counts it', () => {
    expect(src).toContain('else if (personRows) this._personLineWait.lineBehindTurn(uuid!)')
    expect(src).toContain('else this._personLineWait.lineQueued(lc.command_uuid)')
    expect(src).toContain("if (personRows && known?.fate === 'waiting' && known.state === 'queued') this._personLineWait.lineQueued(uuid!, known.writtenAt)")
  })
})
