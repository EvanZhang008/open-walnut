/**
 * INCIDENT ed347bde (2026-08-05) — "Idle + completed while the CLI is streaming".
 *
 * Shape (5th of the status-mismatch family, production timeline, UTC):
 *   18:27:21  user sends            → phase IN_PROGRESS, process_status running
 *   18:27:48  user sends AGAIN      → mid-turn stdin injection into the live turn
 *   18:27:50.492 previous turn's `result` → runner sets _processStatus='idle'
 *   18:27:50.620 CLI IMMEDIATELY starts the queued turn — visible ONLY as a system
 *                `init` line. It never went idle, so NO
 *                session_state_changed{running} was emitted and the existing
 *                turn-start pullback (wired to the state-running branch) never fired.
 *   18:27:51.297 the server's SESSION_RESULT handler (≈800ms enrichment latency)
 *                flips the phase → NEED_ACTION.
 *   ⇒ badge Idle + task row completed/attention for ~44s while the CLI streamed.
 *      185 same-shape divergences were logged that day; the snapshot shadow layer
 *      logged {projected:'running', actual:'idle'} — the projection knew the truth.
 *
 * Two coordinated fixes on the legacy event path, both exercised here through the
 * REAL handleStreamLine:
 *   Part 1 — EVERY observed turn-start edge bumps _turnGen, writes
 *            process_status='running', and fires the session:turn-start phase
 *            pullback. Three edges feed it (all covered below):
 *              (a) writeMessage on an idle→running delivery — the QUEUED-SEND shape,
 *              (b) session_state_changed{running} — the CLI's explicit signal,
 *              (c) an `init` after this turn's result — the only signal when the CLI
 *                  picks up a queued send without ever going idle.
 *            (b) and (c) are replay-guarded.
 *   Part 2 — the late NEED_ACTION flip is staleness-aware: applySessionPhase
 *            compares the event's turnGen against the LIVE instance's turnGen and
 *            skips a superseded result.
 *
 * ⚠️ The QUEUED-SEND shape is why (a) exists and why (c) alone was not enough. When
 * WALNUT queues the message (processNext → writeMessage) and delivers it the instant
 * turn A's result lands, writeMessage resets _turnResultEmitted BEFORE the CLI's init
 * for turn B arrives — so branch (c), which is gated on that flag, never fires. With
 * no bump anywhere, turn A's late flip carries eventGen == liveGen, passes the strict
 * `liveGen > eventGen` gate, and repaints turn B as completed while it streams.
 *
 * What's real: ClaudeCodeSession.handleStreamLine + writeMessage + the real
 * applySessionPhase over a real task store (isolated tmp WALNUT_HOME). What's mocked:
 * the transport (no process) and the session-runner registry lookup used by the gate.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-init-turnstart'))

// The stale-result gate resolves the LIVE session via the runner registry. Point it
// at whichever ClaudeCodeSession the test registered, so the gate reads the real
// (post-init) turnGen straight off the instance under test.
//
// The stub is a `vi.spyOn` on the REAL singleton, deliberately NOT a
// `vi.mock('claude-code-session.js')` factory. A module factory only replaces the
// binding for importers that resolve the mocked id — and `core/phase.ts` reaches
// the runner through a *dynamic* `import('../providers/claude-code-session.js')`
// that vitest resolves to the real module whenever the real module is already in
// the graph. It IS in the graph here: claude-code-session → acp-session →
// core/self-knowledge-contract → core/phase, an edge added 2026-08-16. So the
// factory's `findSessionByClaudeId` was silently never consulted, the gate found
// no live session, failed OPEN, and the "late flip is skipped" assertions broke
// without any product regression. Patching the singleton's method is immune to
// which module instance the gate resolves.
let liveSession: { turnGen: number } | undefined
let liveSid: string | null = null

import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import * as sessionManagers from '../../src/providers/session-manager.js'
import type { TransportStartOptions } from '../../src/providers/session-manager.js'
import { applySessionPhase } from '../../src/core/phase.js'
import { addTask, updateTaskRaw, getTask } from '../../src/core/task-manager.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { BusEvent } from '../../src/core/event-bus.js'
import { closeDb } from '../../src/core/session-db.js'
import { _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR, TASKS_FILE } from '../../src/constants.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

// ── JSONL builders (exact production line shapes) ──
function initLine(sessionId: string): string {
  return JSON.stringify({
    type: 'system', subtype: 'init', session_id: sessionId,
    cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [],
    permissionMode: 'default',
  })
}
function resultLine(sessionId: string, text = 'previous turn answer', cost = 0.003): string {
  return JSON.stringify({
    type: 'result', subtype: 'success', is_error: false,
    duration_ms: 1500, num_turns: 1, result: text,
    session_id: sessionId, total_cost_usd: cost,
    usage: { input_tokens: 100, output_tokens: 50 },
  })
}
function stateLine(sessionId: string, state: 'running' | 'idle'): string {
  return JSON.stringify({
    type: 'system', subtype: 'session_state_changed', session_id: sessionId, state,
  })
}

function mockTransport() {
  return {
    isRemote: true, hasPipe: true, processName: 'claude', pid: null,
    outputFile: null, host: null, fileSize: 0,
    imageCache: new Map<string, string>(), lastEventAt: 0, tailOffset: 0,
    writeMessage: (_message: string, opts?: { onDispatch?: () => void }) => { opts?.onDispatch?.(); return true }, writeRaw: () => true,
    writeSyntheticUserEvent: () => {}, deletePipe: () => {},
    renameForSession: () => {}, kill: () => {}, stop: async () => {},
  }
}

interface Internals {
  _transport: unknown
  _active: boolean
  _processStatus: string
  _consumedOffset: number
  _turnGen: number
  _turnResultEmitted: boolean
  resultEmitted: boolean
  claudeSessionId: string | null
  turnGen: number
  processStatus: string
  handleStreamLine(line: string, v?: number): void
  writeMessage(message: string): Promise<boolean>
}

function makeRunningSession(taskId: string, sid: string): Internals {
  const session = new ClaudeCodeSession(taskId, 'proj', '/bin/true') as unknown as Internals
  session._transport = mockTransport()
  session._active = true
  session._processStatus = 'running' // a turn is live
  session.claudeSessionId = sid
  return session
}

async function taskInPhase(phase: string): Promise<string> {
  const { task } = await addTask({ title: 'incident-shape', project: 'p' })
  await updateTaskRaw(task.id, { phase: phase as never })
  return task.id
}

/** Wait for the fire-and-forget phase pullback (dynamic import + task write). */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 20))
}

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  liveSession = undefined
  liveSid = null
  vi.spyOn(sessionRunner, 'findSessionByClaudeId').mockImplementation(
    (sid: string) => (sid === liveSid ? liveSession : undefined) as never,
  )
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
})

afterEach(async () => {
  await endKeptWork()
  vi.restoreAllMocks()
  bus.clear()
  closeDb()
  _resetSessionTrackerForTesting()
  await new Promise(r => setTimeout(r, 100))
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

describe('init-after-result is a turn-start edge (incident ed347bde)', () => {
  it('INCIDENT SHAPE: result → init (no state-running) leaves the session RUNNING + task IN_PROGRESS, and the late result flip is skipped', async () => {
    const sid = 'sess-ed347bde'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (e: BusEvent) => {
      if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>)
    })

    const genBefore = session.turnGen

    // 18:27:50.492 — the PREVIOUS turn's result. Emits SESSION_RESULT (stamped
    // with the CURRENT gen) and sets _processStatus='idle' (FIFO-alive branch).
    session.handleStreamLine(resultLine(sid), 1000)
    expect(results.length).toBe(1)
    expect(session.processStatus).toBe('idle')
    const eventGen = results[0].turnGen as number
    expect(eventGen).toBe(genBefore)

    // 18:27:50.620 — the CLI starts the queued message's turn. ONLY an init line;
    // no session_state_changed{running} ever arrives for this shape.
    session.handleStreamLine(initLine(sid), 1100)

    // Part 1: the badge must read Running again and the generation must advance.
    expect(session.processStatus).toBe('running')
    expect(session.turnGen).toBe(genBefore + 1)

    // …and the phase pullback must have kept/put the task at IN_PROGRESS.
    await settle()
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')

    // 18:27:51.297 — the server's late SESSION_RESULT handler runs with the gen the
    // event was STAMPED with. Part 2: it is stale and must not flip NEED_ACTION.
    const late = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: eventGen,
    })
    expect(late.changed).toBe(false)
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('the NEW turn\'s own result (current gen) still flips NEED_ACTION normally', async () => {
    const sid = 'sess-ed347bde-2'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (e: BusEvent) => {
      if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>)
    })

    session.handleStreamLine(resultLine(sid), 1000)          // previous turn ends
    session.handleStreamLine(initLine(sid), 1100)            // queued turn starts (gen++)
    await settle()
    session.handleStreamLine(resultLine(sid, 'new answer'), 1200) // THIS turn ends

    expect(results.length).toBe(2)
    expect(results[1].turnGen).toBe(session.turnGen) // stamped with the live gen

    const flip = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: results[1].turnGen as number,
    })
    expect(flip.changed).toBe(true)
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('NORMAL FLOW: send → result with no intervening init → NEED_ACTION (no regression)', async () => {
    const sid = 'sess-normal-flow'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (e: BusEvent) => {
      if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>)
    })

    session.handleStreamLine(resultLine(sid), 1000)
    expect(session.turnGen).toBe(0) // no init-after-result → no bump

    const flip = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: results[0].turnGen as number,
    })
    expect(flip.changed).toBe(true)
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('the FIRST init of a fresh spawn is not a turn-start edge (no gen bump)', async () => {
    const sid = 'sess-fresh-spawn'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    session.claudeSessionId = null // pre-init, as on a real spawn

    session.handleStreamLine(initLine(sid))

    // _turnResultEmitted was false → the reset branch (and the whole edge) is skipped.
    expect(session.turnGen).toBe(0)
  })
})

describe('QUEUED-SEND shape: the writeMessage delivery is itself a turn-start edge', () => {
  it('result → queued delivery (writeMessage) → init: gen bumps at the DELIVERY, turn A\'s late flip is skipped, turn B\'s own result flips', async () => {
    const sid = 'sess-queued-send'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (e: BusEvent) => {
      if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>)
    })

    const genBefore = session.turnGen

    // Turn A's result. Emits SESSION_RESULT stamped with the CURRENT gen and
    // parks the session at 'idle' (FIFO-alive branch).
    session.handleStreamLine(resultLine(sid, 'turn A answer', 0.003), 1000)
    expect(results.length).toBe(1)
    expect(session.processStatus).toBe('idle')
    const turnAGen = results[0].turnGen as number
    expect(turnAGen).toBe(genBefore)

    // Walnut delivers the message it had QUEUED while turn A ran (processNext →
    // writeMessage). This is the real path — a genuine idle→running delivery —
    // and it is the FIRST evidence of turn B, arriving before ANY CLI event for
    // it. Note it also resets _turnResultEmitted, which is exactly why the
    // init-after-result edge cannot fire for this shape.
    expect(await session.writeMessage('the queued follow-up')).toBe(true)
    expect(session.processStatus).toBe('running')
    expect(session.turnGen).toBe(turnAGen + 1)
    expect(session._turnResultEmitted).toBe(false)

    // The CLI's init for turn B now lands. _turnResultEmitted is already false,
    // so the init-after-result branch is a no-op — proving the delivery bump is
    // the ONLY thing standing between turn A's late flip and a repainted turn B.
    session.handleStreamLine(initLine(sid), 1100)
    expect(session.turnGen).toBe(turnAGen + 1)
    expect(session.processStatus).toBe('running')

    await settle()
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')

    // Turn A's ~800ms-late NEED_ACTION flip runs with the gen it was STAMPED
    // with. liveGen (G+1) > eventGen (G) → stale → skipped.
    const late = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: turnAGen,
    })
    expect(late.changed).toBe(false)
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')

    // Turn B's OWN result is stamped with the live gen → flips normally.
    session.handleStreamLine(resultLine(sid, 'turn B answer', 0.007), 1200)
    expect(results.length).toBe(2)
    expect(results[1].turnGen).toBe(session.turnGen)
    const flip = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: results[1].turnGen as number,
    })
    expect(flip.changed).toBe(true)
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  // 'carry': the wakeup arrives as the carry line a rotated stream file opens with (stream-fold-core.ts rotate).
  it.each(['detached', 'wakeup', 'carry'] as const)('a send after a settled %s turn emits a fresh result without init', async (work) => {
    const sid = `sess-followup-${work}`
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session
    liveSid = sid
    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_RESULT) results.push(event.data as Record<string, unknown>)
    })
    if (work === 'detached') {
      session.handleStreamLine(JSON.stringify({
        type: 'system', subtype: 'task_started', task_id: 'bg', is_backgrounded: true,
      }), 900)
    } else if (work === 'carry') {
      session.handleStreamLine(JSON.stringify({
        type: 'system', subtype: 'walnut_fold_carry', cron_ids: [], wakeup_at: Date.now() + 60_000,
      }), 900)
    } else {
      session.handleStreamLine(JSON.stringify({
        type: 'user', message: { role: 'user', content: [] },
        tool_use_result: { scheduledFor: Date.now() + 60_000 },
      }), 900)
    }
    session.handleStreamLine(resultLine(sid, 'first answer'), 1000)
    session.handleStreamLine(stateLine(sid, 'idle'), 1100)
    expect(session.processStatus).toBe('running')
    expect(results).toHaveLength(1)
    const firstGen = session.turnGen
    expect(await session.writeMessage('followup')).toBe(true)
    expect(session.turnGen).toBe(firstGen + 1)
    expect(session._turnResultEmitted).toBe(false)
    session.handleStreamLine(resultLine(sid, 'second answer'), 1300)
    expect(results).toHaveLength(2)
    expect(results[1].turnGen).toBe(firstGen + 1)
  })

  it.each(['__local__', 'test-host'])('a reply before the real transport acknowledgement is not lost or reopened: %s', async (host) => {
    const sid = `sess-reply-before-ack-${host}`
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    Object.assign(session, { pid: 424242 })
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(424242)
      expect(signal).toBe(0)
      return true
    })
    vi.spyOn(session as unknown as ClaudeCodeSession, 'refreshAppliedSettings').mockResolvedValue(null)
    liveSession = session
    liveSid = sid
    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_RESULT) results.push(event.data as Record<string, unknown>)
    })
    session.handleStreamLine(resultLine(sid, 'first answer'), 1000)
    session.handleStreamLine(stateLine(sid, 'idle'), 1100)
    const previousGen = session.turnGen
    let release!: () => void
    const acknowledgement = new Promise<void>((resolve) => { release = resolve })
    let received!: () => void
    const replyReceived = new Promise<void>((resolve) => { received = resolve })
    const send = vi.fn(async () => {
      session.handleStreamLine(resultLine(sid, 'instant second answer', 0.007), 1300)
      session.handleStreamLine(stateLine(sid, 'idle'), 1400)
      received()
      await acknowledgement
      return { ok: true }
    })
    const transport = new RemoteSessionManager(sid, host, null)
    Object.assign(transport, {
      conn: { connected: true, hasCapability: () => true, send },
      _sid: sid, _hasPipe: true, _fileSize: 1100,
    })
    session._transport = transport
    const writing = session.writeMessage('followup')
    try {
      await replyReceived
      expect(results).toHaveLength(2)
      expect(results[1].turnGen).toBe(previousGen + 1)
      expect(session.processStatus).toBe('idle')
      expect(session._turnResultEmitted).toBe(true)
    } finally {
      release()
      await writing
    }
    expect(await writing).toBe(true)
    expect(send).toHaveBeenCalledExactlyOnceWith('send', { sid, message: 'followup', stopFence: null })
    expect(results).toHaveLength(2)
    expect(session.processStatus).toBe('idle')
    expect(session._turnResultEmitted).toBe(true)
  })

  it.each(['ordered', 'legacy', 'replayed'] as const)('only an unconsumed ordered marker opens the next turn: %s', async (delivery) => {
    const sid = `sess-marker-${delivery}`
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session
    liveSid = sid
    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (event: BusEvent) => {
      if (event.name === EventNames.SESSION_RESULT) results.push(event.data as Record<string, unknown>)
    })
    session.handleStreamLine(resultLine(sid), 1000)
    session.handleStreamLine(stateLine(sid, 'idle'), 1100)
    const gen = session.turnGen
    session.handleStreamLine(JSON.stringify({
      type: 'user', subtype: 'walnut-injected',
      message: { role: 'user', content: 'followup' }, walnutMessageId: 'qm-marker',
      ...(delivery === 'legacy' ? {} : { walnutDelivery: 'ordered' }),
    }), delivery === 'replayed' ? 900 : 1200)
    expect(session.turnGen).toBe(gen + (delivery === 'ordered' ? 1 : 0))
    expect(session.processStatus).toBe(delivery === 'ordered' ? 'running' : 'idle')
    if (delivery === 'ordered') {
      session.handleStreamLine(resultLine(sid, 'followup answer'), 1400)
      expect(results).toHaveLength(2)
    }
  })

  it('an ordered marker arriving after stop cannot reopen the stopped session', async () => {
    const sid = 'sess-marker-after-stop'
    const taskId = await taskInPhase('NEED_ACTION')
    const session = makeRunningSession(taskId, sid)
    session._turnResultEmitted = true
    session.resultEmitted = true
    session._processStatus = 'stopped'
    session.handleStreamLine(JSON.stringify({
      type: 'user', subtype: 'walnut-injected', walnutDelivery: 'ordered',
      message: { role: 'user', content: 'followup' }, walnutMessageId: 'qm-stopped',
    }), 1200)
    expect(session.processStatus).toBe('stopped')
    expect(session.turnGen).toBe(0)
    expect(session.resultEmitted).toBe(true)
  })

  it.each([false, true])('a late resume acknowledgement preserves a completed reply and its watermark: %s', async (replyBeforeAck) => {
    const sid = `sess-resume-ack-${replyBeforeAck}`
    const taskId = await taskInPhase('IN_PROGRESS')
    const { createSessionRecord, getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    await createSessionRecord(sid, taskId, 'proj', WALNUT_HOME)
    const session = new ClaudeCodeSession(taskId, 'proj', '/bin/true')
    const internal = session as unknown as Internals & {
      _statusCommit: Promise<void>
      startLivenessMonitor(): void
      startStallDiagTimer(): void
    }
    internal._consumedOffset = replyBeforeAck ? 0 : 5000
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.spyOn(internal, 'startLivenessMonitor').mockImplementation(() => {})
    vi.spyOn(internal, 'startStallDiagTimer').mockImplementation(() => {})
    const transport = {
      ...mockTransport(),
      start: async (opts: TransportStartOptions) => {
        if (replyBeforeAck) {
          opts.onOutput({ line: resultLine(sid, 'immediate resume reply'), v: 1000 })
          opts.onOutput({ line: stateLine(sid, 'idle'), v: 1100 })
        }
        return { pid: 424242, outputFile: `${WALNUT_HOME}/resumed.jsonl`, fileSize: 0 }
      },
    }
    vi.spyOn(sessionManagers, 'createSessionManager').mockReturnValue(transport as never)
    try {
      session.send('followup', WALNUT_HOME, sid)
      await session.awaitSpawn()
      await internal._statusCommit
      await vi.waitFor(async () => {
        expect((await getSessionByClaudeId(sid))?.pid).toBe(424242)
      })
      expect(internal._consumedOffset).toBe(replyBeforeAck ? 1000 : -1)
      expect((await getSessionByClaudeId(sid))?.process_status).toBe(replyBeforeAck ? 'idle' : 'running')
    } finally {
      sessionManagers.unregisterSessionManager(sid)
    }
  })

  it('a MID-TURN injection (writeMessage while already running) does NOT bump — it joins the SAME turn', async () => {
    const sid = 'sess-midturn-inject'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid) // _processStatus='running'
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (e: BusEvent) => {
      if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>)
    })

    expect(await session.writeMessage('btw, one more thing')).toBe(true)
    expect(session.turnGen).toBe(0) // same turn — no edge

    // The turn's own result must therefore still flip (its gen == liveGen).
    session.handleStreamLine(resultLine(sid), 1000)
    const flip = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: results[0].turnGen as number,
    })
    expect(flip.changed).toBe(true)
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('state-running is also a turn-start edge: result → {running} → late flip skipped', async () => {
    const sid = 'sess-state-running-edge'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (e: BusEvent) => {
      if (e.name === EventNames.SESSION_RESULT) results.push(e.data as Record<string, unknown>)
    })

    session.handleStreamLine(resultLine(sid), 1000)
    const turnAGen = results[0].turnGen as number
    expect(session.processStatus).toBe('idle')

    // A message injected straight into the daemon's FIFO (phone → bridge → daemon)
    // never touches writeMessage; the CLI's {running} is the only turn-start signal.
    session.handleStreamLine(stateLine(sid, 'running'), 1100)
    expect(session.processStatus).toBe('running')
    expect(session.turnGen).toBe(turnAGen + 1)

    await settle()
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')

    const late = await applySessionPhase(taskId, 'session:result', 'server.ts:session-result', {
      sessionId: sid, turnGen: turnAGen,
    })
    expect(late.changed).toBe(false)
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('a REPLAYED state-running (at/below the watermark) bumps no gen and writes no status', async () => {
    const sid = 'sess-replayed-running'
    const taskId = await taskInPhase('NEED_ACTION')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    session._consumedOffset = 5000
    session._processStatus = 'idle'

    session.handleStreamLine(stateLine(sid, 'running'), 4500) // v < watermark → replay

    expect(session.turnGen).toBe(0)
    expect(session.processStatus).toBe('idle')
    await settle()
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })
})

describe('followup phase ordering', () => {
  it('a running edge followed immediately by its summary result cannot repaint the settled task', async () => {
    const sid = 'sess-followup-same-batch'
    const taskId = await taskInPhase('IN_PROGRESS')
    const session = makeRunningSession(taskId, sid)
    liveSession = session
    liveSid = sid

    session.handleStreamLine(resultLine(sid), 1000)
    await applySessionPhase(taskId, 'session:result', 'test', { sessionId: sid, turnGen: session.turnGen })
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')

    session.handleStreamLine(stateLine(sid, 'running'), 1100)
    session.handleStreamLine(JSON.stringify({
      ...JSON.parse(resultLine(sid, 'background summary')),
      origin: { kind: 'task-notification' },
    }), 1200)
    expect(session.processStatus).toBe('idle')
    await settle()
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })
})

describe('replay guard on the init-after-result edge', () => {
  it('a REPLAYED init (at/below the consumed watermark) writes no status, bumps no gen, fires no phase call', async () => {
    const sid = 'sess-replayed-init'
    const taskId = await taskInPhase('NEED_ACTION')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    // A prior incarnation already processed this stretch of the stream.
    session._consumedOffset = 5000
    session._turnResultEmitted = true // a result for the previous turn was emitted
    session._processStatus = 'idle'   // …and the session settled

    session.handleStreamLine(initLine(sid), 4500) // v < watermark → replay

    expect(session.turnGen).toBe(0)             // no generation bump
    expect(session.processStatus).toBe('idle')  // status untouched — replay is the past
    await settle()
    // No session:turn-start pullback: the phase stays where the settled turn left it.
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('a LIVE init above the watermark still takes the edge', async () => {
    const sid = 'sess-live-init'
    const taskId = await taskInPhase('NEED_ACTION')
    const session = makeRunningSession(taskId, sid)
    liveSession = session as unknown as { turnGen: number }
    liveSid = sid

    session._consumedOffset = 1000
    session._turnResultEmitted = true
    session._processStatus = 'idle'

    session.handleStreamLine(initLine(sid), 2000) // v > watermark → live

    expect(session.turnGen).toBe(1)
    expect(session.processStatus).toBe('running')
    await settle()
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })
})
