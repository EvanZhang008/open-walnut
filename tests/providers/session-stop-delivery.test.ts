import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-stop-delivery'))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import * as daemonConnections from '../../src/providers/daemon-connection.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { sessionStops, SessionStopSupersededError } from '../../src/core/sessions/session-stop.js'
import { enqueueMessage, getQueue, markProcessing, resetCache, loadQueue, unparkMessage } from '../../src/core/session-message-queue.js'
import { bus } from '../../src/core/event-bus.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

function gate<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const SID = '10000000-0000-4000-8000-000000000101'
const HOST = 'stop-test-host'

function manager() {
  const send = vi.fn(async (command: string) => command === 'stop'
    ? { ok: true, stopped: true } : { ok: true })
  const connection = { connected: true, send, hasCapability: () => false }
  vi.spyOn(daemonConnections, 'getConnectedDaemonConnection').mockReturnValue(connection as never)
  const transport = new RemoteSessionManager(SID, HOST, { hostname: '127.0.0.1' })
  Object.assign(transport, { conn: connection, _sid: SID, _hasPipe: true })
  return { transport, send, connection }
}

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await createSessionRecord(SID, 'stop-task', 'test', WALNUT_HOME, { host: HOST, initialProcessStatus: 'idle' })
})

afterEach(async () => {
  await endKeptWork()
  vi.restoreAllMocks()
  bus.clear()
  resetCache()
  closeDb()
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('stop supersedes delayed delivery', () => {
  it('does not turn a fenced send into a broken FIFO or start a new turn', async () => {
    const { transport, send } = manager()
    const entered = gate<void>()
    const upload = gate<string>()
    vi.spyOn(transport as never, 'prepareOutbound').mockImplementation((async () => {
      entered.resolve()
      return upload.promise
    }) as never)
    const onDispatch = vi.fn()
    const writing = transport.writeMessage('old message', { stopFence: null, onDispatch })
    const rejected = expect(writing).rejects.toBeInstanceOf(SessionStopSupersededError)
    try {
      await entered.promise
      expect((await sessionStops.request(SID, { by: 'human', why: 'asked' })).state).toBe('confirmed')
    } finally { upload.resolve('old message') }
    await rejected
    expect(onDispatch).not.toHaveBeenCalled()
    expect(send.mock.calls.map(([command]) => command)).toEqual(['stop'])
  })

  it('keeps a cancelled mid-turn batch parked through re-entry and a server queue reload', async () => {
    const { transport, send } = manager()
    const entered = gate<void>()
    const upload = gate<string>()
    vi.spyOn(transport as never, 'prepareOutbound').mockImplementation((async () => {
      entered.resolve()
      return upload.promise
    }) as never)
    const queued = await enqueueMessage(SID, 'old batch')
    const session = new ClaudeCodeSession('stop-task', 'test', '/bin/true')
    Object.assign(session, { claudeSessionId: SID, _transport: transport, _processStatus: 'idle', _active: true })
    const runner = new SessionRunner('/bin/true')
    const internals = runner as unknown as {
      sessions: Map<string, ClaudeCodeSession>
      injectMidTurn(sid: string): Promise<void>
      processNext(sid: string): Promise<void>
    }
    internals.sessions.set('stop-task', session)
    const injecting = internals.injectMidTurn(SID)
    try {
      await entered.promise
      expect((await sessionStops.request(SID, { by: 'human', why: 'asked' })).state).toBe('confirmed')
    } finally { upload.resolve('old batch') }
    await injecting
    await vi.waitFor(async () => expect((await getQueue(SID))[0].status).toBe('parked'))
    await loadQueue()
    await internals.processNext(SID)
    expect(await getQueue(SID)).toEqual([expect.objectContaining({ id: queued.id, message: 'old batch', status: 'parked' })])
    expect(send.mock.calls.map(([command]) => command)).toEqual(['stop'])
    expect(session.processStatus).toBe('idle')
    expect((await getSessionByClaudeId(SID))?.process_status).toBe('stopped')
  })

  it('parks an old enqueue that lands after stop; new input and explicit Retry use the new fence', async () => {
    manager()
    const oldFence = await sessionStops.fence(SID)
    const stop = await sessionStops.request(SID, { by: 'human', why: 'asked' })
    expect(stop.state).toBe('confirmed')
    vi.spyOn(sessionStops, 'fence').mockResolvedValueOnce(oldFence)
    const old = await enqueueMessage(SID, 'late old message')
    const fresh = await enqueueMessage(SID, 'new user message')
    expect(old.stopFence).toBeUndefined()
    expect(fresh.stopFence).toBe(stop.id)
    resetCache()
    expect((await markProcessing(SID, stop.id)).map((row) => row.id)).toEqual([fresh.id])
    expect((await getQueue(SID)).find((row) => row.id === old.id)?.status).toBe('parked')
    expect(await unparkMessage(SID, old.id)).toBe(true)
    resetCache()
    expect((await markProcessing(SID, stop.id)).map((row) => row.id)).toEqual([old.id])
    expect((await getQueue(SID)).find((row) => row.id === old.id)?.stopFence).toBe(stop.id)
  })

  it('refuses new input while the host has not acknowledged the saved stop', async () => {
    const { connection, send } = manager()
    connection.connected = false
    expect((await sessionStops.request(SID, { by: 'human', why: 'asked' })).state).toBe('pending')
    await expect(enqueueMessage(SID, 'not yet')).rejects.toBeInstanceOf(SessionStopSupersededError)
    expect(await getQueue(SID)).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it('runs the new-turn callback inside the checked dispatch, before the reply can arrive', async () => {
    const { transport, send } = manager()
    vi.spyOn(transport as never, 'prepareOutbound').mockResolvedValue('next message' as never)
    const events: string[] = []
    send.mockImplementation(async () => { events.push('daemon reply'); return { ok: true } })
    expect(await transport.writeMessage('next message', {
      stopFence: null, onDispatch: () => { events.push('new turn') },
    })).toBe(true)
    expect(events).toEqual(['new turn', 'daemon reply'])
  })

  it('interrupting a turn preserves supervision and retains the pipe when stop is unconfirmed', async () => {
    const { transport, send } = manager()
    await transport.interrupt()
    expect(send).toHaveBeenCalledWith('stop', { sid: SID, reason: 'maintenance' }, 10_000)
    expect(transport.hasPipe).toBe(false)
    Object.assign(transport, { _hasPipe: true })
    send.mockResolvedValueOnce({ ok: true, stopped: false })
    await expect(transport.interrupt()).rejects.toThrow('The host did not confirm the stop')
    expect(transport.hasPipe).toBe(true)
  })
})

// 2026-12-16 (task 4202e9c9): the host refused three stops of ours (the session's last starter
// was another home), each left a failed stop of a new id on the record, and the host still held
// the stop it had confirmed the day before: every send was refused as superseded, for hours.
describe('a host holding an older settled stop than the record', () => {
  const HOST_STOP = '20000000-0000-4000-8000-0000000000aa'
  const FAILED_STOP = '20000000-0000-4000-8000-0000000000bb'
  const DAY_BEFORE = Date.now() - 24 * 3600_000
  const OLDER = { id: HOST_STOP, atMs: DAY_BEFORE }
  const OURS_AT = new Date(Date.now() - 3600_000).toISOString()

  async function failedStop(at = new Date().toISOString()) {
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    await updateSessionRecord(SID, { stopRequest: { id: FAILED_STOP, requestedAt: at, state: 'failed', error: 'The host did not confirm the stop after 5 tries' } } as never)
  }

  function refusingOnce(hostAtMs = DAY_BEFORE) {
    const sent: Array<Record<string, unknown>> = []
    let refused = false
    const send = vi.fn(async (command: string, payload: Record<string, unknown>) => {
      if (command !== 'send') return { ok: true }
      sent.push(payload)
      if (!refused) { refused = true; return { ok: false, reason: 'session_stopped', stoppedAt: HOST_STOP, stoppedAtMs: hostAtMs, hostNowMs: Date.now() } }
      return { ok: true }
    })
    const connection = { connected: true, send, hasCapability: (c: string) => c === 'cron-supervision-v1' }
    vi.spyOn(daemonConnections, 'getConnectedDaemonConnection').mockReturnValue(connection as never)
    const transport = new RemoteSessionManager(SID, HOST, { hostname: '127.0.0.1' })
    Object.assign(transport, { conn: connection, _sid: SID, _hasPipe: true })
    return { transport, send, sent }
  }

  it('INCIDENT SHAPE: a failed stop of ours gives way to the host\'s older one; the line goes, and the queued rows follow the fence', async () => {
    await failedStop(OURS_AT)
    const row = await enqueueMessage(SID, 'queued under the failed stop')
    expect(row.stopFence).toBe(FAILED_STOP)
    const { transport, sent } = refusingOnce()
    await expect(transport.writeMessage('hello', { stopFence: FAILED_STOP })).resolves.toBe(true)
    expect(sent.map((p) => p.stopFence)).toEqual([FAILED_STOP, HOST_STOP])
    // Its time stays this server's own (stops are ordered by it: cloud-stop-fence.ts newerStop).
    expect((await getSessionByClaudeId(SID))?.stopRequest).toMatchObject({ id: HOST_STOP, state: 'confirmed', requestedAt: OURS_AT })
    expect(await sessionStops.fence(SID)).toBe(HOST_STOP)
    resetCache()
    expect((await getQueue(SID)).find((r) => r.id === row.id)?.stopFence).toBe(HOST_STOP)
  })

  it('a stop the host recorded after ours was asked for (a person\'s Stop it took while we never heard) stands', async () => {
    await failedStop(new Date(Date.now() - 3600_000).toISOString())
    const { transport, sent } = refusingOnce(Date.now() - 60_000)
    await expect(transport.writeMessage('hello', { stopFence: FAILED_STOP })).rejects.toBeInstanceOf(SessionStopSupersededError)
    expect(sent).toHaveLength(1)
    expect((await getSessionByClaudeId(SID))?.stopRequest?.id).toBe(FAILED_STOP)
  })

  it('no stop of ours: the host\'s stop is never adopted (rows from before it must not run)', async () => {
    const { transport, sent } = refusingOnce()
    await expect(transport.writeMessage('hello', { stopFence: null })).rejects.toBeInstanceOf(SessionStopSupersededError)
    expect(sent).toHaveLength(1)
    expect((await getSessionByClaudeId(SID))?.stopRequest).toBeUndefined()
  })

  // Reported 2026-12-16 by task mxphyf5y-e893: the host answers a stop as done with nothing
  // recorded (daemon-session-stop.ts, the not_this_server noop), the record marks it confirmed,
  // and the host still holds its older stop: the same refusal, for good.
  it('a stop the host answered as done without recording it gives way to the host\'s older one', async () => {
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    await updateSessionRecord(SID, { stopRequest: { id: FAILED_STOP, requestedAt: OURS_AT, state: 'confirmed' } } as never)
    const { transport, sent } = refusingOnce()
    await expect(transport.writeMessage('hello', { stopFence: FAILED_STOP })).resolves.toBe(true)
    expect(sent.map((p) => p.stopFence)).toEqual([FAILED_STOP, HOST_STOP])
    expect((await getSessionByClaudeId(SID))?.stopRequest).toMatchObject({ id: HOST_STOP, state: 'confirmed', requestedAt: OURS_AT })
  })

  it('rows a person\'s Stop came after stay behind it when the host\'s older stop is adopted', async () => {
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    const { parkMessages } = await import('../../src/core/session-queue-park.js')
    await updateSessionRecord(SID, { stopRequest: { id: HOST_STOP, requestedAt: new Date(DAY_BEFORE).toISOString(), state: 'confirmed' } } as never)
    const waiting = await enqueueMessage(SID, 'an agent wait parked under the host stop')
    await parkMessages([waiting], { reason: 'Waits for the agent on its host', waitsFor: 'agent' })
    await updateSessionRecord(SID, { stopRequest: { id: FAILED_STOP, requestedAt: OURS_AT, state: 'confirmed' } } as never)
    expect(await sessionStops.adoptHostFence(SID, FAILED_STOP, OLDER)).toBe(true)
    resetCache()
    const row = (await getQueue(SID)).find((r) => r.id === waiting.id)
    expect(row).toMatchObject({ status: 'parked', stopFence: FAILED_STOP })
    expect(await sessionStops.fence(SID)).toBe(HOST_STOP)
  })

  it('a confirmed stop of ours stands over a newer one the host holds', async () => {
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    await updateSessionRecord(SID, { stopRequest: { id: FAILED_STOP, requestedAt: new Date(Date.now() - 3600_000).toISOString(), state: 'confirmed' } } as never)
    const { transport, sent } = refusingOnce(Date.now() - 60_000)
    await expect(transport.writeMessage('hello', { stopFence: FAILED_STOP })).rejects.toBeInstanceOf(SessionStopSupersededError)
    expect(sent).toHaveLength(1)
    expect((await getSessionByClaudeId(SID))?.stopRequest).toMatchObject({ id: FAILED_STOP, state: 'confirmed' })
  })

  it('a stop of ours still pending is never adopted over', async () => {
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    await updateSessionRecord(SID, { stopRequest: { id: FAILED_STOP, requestedAt: OURS_AT, state: 'pending' } } as never)
    expect(await sessionStops.adoptHostFence(SID, FAILED_STOP, OLDER)).toBe(false)
    expect((await getSessionByClaudeId(SID))?.stopRequest).toMatchObject({ id: FAILED_STOP, state: 'pending' })
  })

  it('an older daemon that names no stop, or no clock to compare by: refused as before', async () => {
    await failedStop()
    expect(await sessionStops.adoptFromRefusal(SID, FAILED_STOP, { ok: false, reason: 'session_stopped' })).toBeNull()
    expect(await sessionStops.adoptFromRefusal(SID, FAILED_STOP, { ok: false, reason: 'session_stopped', stoppedAt: HOST_STOP })).toBeNull()
    expect(await sessionStops.adoptFromRefusal(SID, FAILED_STOP, { ok: false, reason: 'session_stopped', stoppedAt: HOST_STOP, stoppedAtMs: DAY_BEFORE })).toBeNull()
    expect((await getSessionByClaudeId(SID))?.stopRequest?.id).toBe(FAILED_STOP)
  })

  it('a row that disagreement refused before goes back in line under the adopted stop; one a Stop set aside stays', async () => {
    const { parkMessages } = await import('../../src/core/session-queue-park.js')
    const older = await enqueueMessage(SID, 'set aside by an older stop')
    await failedStop()
    const refused = await enqueueMessage(SID, 'refused under the failed stop')
    await parkMessages([older], { reason: 'Stopped', code: 'session_stopped' })
    await parkMessages([refused], { reason: 'Session delivery was superseded by a stop request', code: 'session_stopped' })
    expect(await sessionStops.adoptHostFence(SID, FAILED_STOP, OLDER)).toBe(true)
    resetCache()
    const rows = await getQueue(SID)
    expect(rows.find((r) => r.id === refused.id)).toMatchObject({ status: 'pending', stopFence: HOST_STOP })
    expect(rows.find((r) => r.id === older.id)?.status).toBe('parked')
    expect(rows.find((r) => r.id === older.id)?.stopFence).not.toBe(HOST_STOP)
  })

  it('a start refused for the same reason goes once more under the adopted stop, never a loop', async () => {
    await failedStop()
    const fences: unknown[] = []
    const send = vi.fn(async (command: string, payload: Record<string, unknown>) => {
      if (command !== 'start') return { ok: true }
      fences.push(payload.stopFence)
      return { ok: false, reason: 'session_stopped', stoppedAt: HOST_STOP, stoppedAtMs: DAY_BEFORE, hostNowMs: Date.now() }
    })
    const connection = { connected: true, send, hasCapability: (c: string) => c === 'cron-supervision-v1', onEvent: () => () => {} }
    vi.spyOn(daemonConnections, 'getConnectedDaemonConnection').mockReturnValue(connection as never)
    const transport = new RemoteSessionManager(SID, HOST, { hostname: '127.0.0.1' })
    Object.assign(transport, { conn: connection })
    vi.spyOn(transport as never, 'ensureConnected').mockResolvedValue(undefined as never)
    await expect(transport.start({ args: [], cwd: '/tmp', message: 'hi', stopFence: FAILED_STOP } as never)).rejects.toBeInstanceOf(SessionStopSupersededError)
    expect(fences).toEqual([FAILED_STOP, HOST_STOP])
    expect((await getSessionByClaudeId(SID))?.stopRequest).toMatchObject({ id: HOST_STOP, state: 'confirmed' })
  })

  it('a host clock running behind is corrected for: a stop made after ours is not read as older', async () => {
    await failedStop(new Date(Date.now() - 60_000).toISOString())
    // The host made its stop 30 s ago by its clock, which runs 2 min behind this server's.
    const hostNow = Date.now() - 120_000
    const reply = { ok: false, reason: 'session_stopped', stoppedAt: HOST_STOP, stoppedAtMs: hostNow - 30_000, hostNowMs: hostNow }
    expect(await sessionStops.adoptFromRefusal(SID, FAILED_STOP, reply)).toBeNull()
    expect((await getSessionByClaudeId(SID))?.stopRequest?.id).toBe(FAILED_STOP)
  })

  it('a row refused long ago stays parked for a person\'s Retry (its sender was told to send again), under the adopted stop', async () => {
    const { refenceRows } = await import('../../src/core/session-queue-park.js')
    const { parkMessages } = await import('../../src/core/session-queue-park.js')
    await failedStop()
    const old = await enqueueMessage(SID, 'refused an hour ago')
    await parkMessages([old], { reason: 'Session delivery was superseded by a stop request', code: 'session_stopped' })
    expect(await refenceRows(SID, FAILED_STOP, HOST_STOP, Date.now() + 3600_000)).toEqual({ moved: 1, requeued: 0 })
    resetCache()
    expect((await getQueue(SID)).find((r) => r.id === old.id)).toMatchObject({ status: 'parked', stopFence: HOST_STOP })
  })

  it('a fence that moved since the send is not adopted over', async () => {
    await failedStop()
    expect(await sessionStops.adoptHostFence(SID, 'some-older-fence', OLDER)).toBe(false)
    expect((await getSessionByClaudeId(SID))?.stopRequest?.id).toBe(FAILED_STOP)
    expect(await sessionStops.adoptHostFence(SID, FAILED_STOP, OLDER)).toBe(true)
  })
})

// 2026-12-26 (the walk of the first moments of a session its host runs, 2 of 5 runs): a Stop came
// while the host's start was still in its steps before the spawn (4 s on the first session of a
// run). The host had no link to ask yet, so the stop stayed unconfirmed; the start met it at its
// dispatch and was refused; the link's coming up then confirmed the stop. The session read
// stopped, and its next message was written to the refused start's transport: the daemon had
// never heard of the session, the write could not be confirmed ("could not confirm the process
// identity"), and the message waited for good with no CLI started.
describe('a Stop that comes while a fresh start is still in its steps before the spawn', () => {
  it('ends stopped, and the next message starts the session instead of being written to a CLI that never ran', async () => {
    const send = vi.fn(async (command: string) => {
      if (command === 'stop') return { ok: true, stopped: true, noop: true }
      // What a daemon that never heard of the session answers a write and an attach.
      if (command === 'send') return { ok: false, reason: 'not_found' }
      if (command === 'attach') return { ok: false, error: `attach: session not found: ${SID}` }
      return { ok: true }
    })
    const connection = { connected: false, send, hasCapability: () => false, onEvent: () => () => {} }
    vi.spyOn(daemonConnections, 'getConnectedDaemonConnection').mockReturnValue(connection as never)
    const transport = new RemoteSessionManager(SID, HOST, { hostname: '127.0.0.1' })
    Object.assign(transport, { conn: connection })
    vi.spyOn(transport as never, 'ensureConnected').mockResolvedValue(undefined as never)

    // The start read its fence, then went into its steps before the spawn. The Stop comes now:
    // no link to ask yet, so it stays unconfirmed.
    const fenceAtStart = await sessionStops.fence(SID)
    expect((await sessionStops.request(SID, { by: 'human', why: 'asked' })).state).toBe('pending')
    expect(send).not.toHaveBeenCalled()

    // The start reaches its dispatch: refused, and nothing leaves.
    await expect(transport.start({ args: [], cwd: '/tmp', message: 'first', resume: false, stopFence: fenceAtStart, onOutput: () => {}, onExit: () => {} } as never))
      .rejects.toBeInstanceOf(SessionStopSupersededError)
    expect(send).not.toHaveBeenCalled()

    // The link comes up, and the stop that waited is sent again: confirmed.
    connection.connected = true
    await sessionStops.flush(HOST, connection as never)
    expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', stopRequest: { state: 'confirmed' } })

    // The next message, through the object the runner still holds of the refused start.
    const session = new ClaudeCodeSession('stop-task', 'test', '/bin/true')
    Object.assign(session, { claudeSessionId: SID, _transport: transport, _processStatus: 'stopped', _active: false, resultEmitted: true })
    const started = vi.spyOn(session, 'send').mockImplementation((() => {}) as never)
    const runner = new SessionRunner('/bin/true')
    const internals = runner as unknown as { sessions: Map<string, ClaudeCodeSession>; processNext(sid: string): Promise<void> }
    internals.sessions.set('stop-task', session)
    await enqueueMessage(SID, 'again')
    await internals.processNext(SID)
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1))
    // Started as the session it is, and never written to the daemon as a line of a running CLI.
    expect(started.mock.calls[0]![2]).toBe(SID)
    const commands = send.mock.calls.map(([command]) => command)
    expect(commands).not.toContain('send')
    expect(commands).not.toContain('attach')
    expect(commands.filter((command) => command === 'stop')).toHaveLength(1)
  })
})
