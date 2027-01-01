// An unconfirmed stop must never look stopped: only an ok && stopped ACK writes stopped; everything else stays pending for a flush retry.
import { describe, it, expect, vi, onTestFinished } from 'vitest'
import {
  STOP_RETRY_DELAYS_MS,
  STOP_OFFLINE_MAX_MS,
  STOP_HOST_SILENT,
  STOP_HOST_UNAVAILABLE,
  STOP_LOOKS_MAX,
  SessionStopCoordinator,
  onlySwitchStop,
  type SessionStopConnection,
  type SessionStopDeps,
} from '../../src/core/sessions/session-stop.js'
import type { SessionRecord } from '../../src/core/types.js'

type StopRequest = NonNullable<SessionRecord['stopRequest']>

const clone = <T>(value: T): T => structuredClone(value)

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (cause: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeRecord(sid: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: sid,
    taskId: `task-${sid}`,
    project: 'Walnut',
    process_status: 'running',
    mode: 'default',
    startedAt: '2026-09-11T00:00:00.000Z',
    lastActiveAt: '2026-09-11T00:10:00.000Z',
    messageCount: 4,
    pid: 4242,
    activity: 'Editing files',
    host: 'devbox',
    ...over,
  }
}

// Each send hangs on a deferred by sequence number, using gates instead of sleep.
function makeConnection(log: string[], options: { connected?: boolean; auto?: Record<string, unknown> } = {}) {
  const entries: Deferred<void>[] = []
  const gates: Deferred<Record<string, unknown>>[] = []
  const at = <T>(list: Deferred<T>[], index: number): Deferred<T> => {
    while (list.length <= index) list.push(deferred<T>())
    return list[index]!
  }
  const calls: Array<{ command: string; args: Record<string, unknown>; timeoutMs?: number }> = []
  let seen = 0
  const send = vi.fn(async (command: string, args: Record<string, unknown>, timeoutMs?: number) => {
    const index = seen++
    calls.push({ command, args, timeoutMs })
    log.push(`send:${String(args.sid)}`)
    at(entries, index).resolve()
    return options.auto ?? at(gates, index).promise
  })
  const conn: SessionStopConnection = { connected: options.connected ?? true, send }
  return {
    conn,
    calls,
    send,
    entered: (index = 0) => at(entries, index).promise,
    reply: (index: number, value: Record<string, unknown>) => at(gates, index).resolve(value),
    fail: (index: number, cause: unknown) => at(gates, index).reject(cause),
  }
}

// Clone on both read and write: aliasing would hide the read→write race these tests are meant to catch.
function makeHarness(records: SessionRecord[]) {
  const store = new Map<string, SessionRecord>(records.map((r) => [r.claudeSessionId, clone(r)]))
  const conns = new Map<string, SessionStopConnection | null>()
  const log: string[] = []
  let afterGet: ((sid: string) => void) | null = null

  const write = (sid: string, updates: Partial<SessionRecord>): SessionRecord => {
    const current = store.get(sid)
    if (!current) throw new Error(`fake store: no record for ${sid}`)
    const next = { ...clone(current), ...clone(updates) } as SessionRecord
    for (const key of Object.keys(updates) as Array<keyof SessionRecord>) {
      if (updates[key] === undefined) delete next[key]
    }
    store.set(sid, clone(next))
    return clone(next)
  }

  const get = vi.fn(async (sid: string): Promise<SessionRecord | null> => {
    const found = store.get(sid)
    const snapshot = found ? clone(found) : null
    const hook = afterGet
    if (hook) { afterGet = null; hook(sid) }
    return snapshot
  })

  const save = vi.fn(async (sid: string, updates: Partial<SessionRecord>): Promise<SessionRecord> => {
    log.push(`save:${sid}`)
    return write(sid, updates)
  })

  // Mirror the real contract: a conditional update by request.id that writes the stopped state only when confirmed, so "confirm was called" does not mean the ACK succeeded.
  const confirm = vi.fn(async (sid: string, request: StopRequest, since?: { pid?: number }): Promise<SessionRecord | null> => {
    log.push(`confirm:${sid}:${request.state}`)
    const current = store.get(sid)
    if (current?.stopRequest?.id !== request.id || current.stopRequest.state !== 'pending') return null
    return write(sid, {
      stopRequest: request,
      ...(since ? since : request.state === 'confirmed'
        ? {
            process_status: 'stopped' as const,
            pid: undefined,
            errorMessage: undefined,
            activity: undefined,
            status_reason: 'user_terminated' as const,
            status_changed_by: 'user' as const,
          }
        : {}),
    })
  })

  // Mirror the listPendingSessionStops filter: pending + COALESCE(host,'__local__').
  const pending = vi.fn(async (host: string): Promise<SessionRecord[]> => (
    [...store.values()]
      .filter((r) => r.stopRequest?.state === 'pending' && (r.host ?? '__local__') === host)
      .map(clone)
  ))

  const park = vi.fn(async (sid: string) => { log.push(`park:${sid}`) })

  const connection = vi.fn(async (host: string): Promise<SessionStopConnection | null> => {
    log.push(`connection:${host}`)
    return conns.get(host) ?? null
  })

  const ended = vi.fn(async (_sid: string) => {})

  const changed = vi.fn((record: SessionRecord) => {
    log.push(`changed:${record.claudeSessionId}:${record.stopRequest?.state}:${record.process_status}`)
  })

  // Retries are armed here and fired by the test (never by a real clock).
  const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const schedule = (fn: () => void, ms: number) => {
    const entry = { fn, ms, cancelled: false }
    scheduled.push(entry)
    return () => { entry.cancelled = true }
  }

  const deps: SessionStopDeps = { get, save, confirm, pending, park, connection, ended, changed, schedule }
  return {
    deps, log, store, scheduled,
    get, save, confirm, pending, park, connection, ended, changed,
    build: () => new SessionStopCoordinator(deps),
    read: (sid: string): SessionRecord => clone(store.get(sid)!),
    setConnection: (host: string, conn: SessionStopConnection | null) => { conns.set(host, conn) },
    // Simulate another process replacing the pending request.
    replaceStopRequest: (sid: string, request: StopRequest) => write(sid, { stopRequest: request }),
    // Make the replacement happen right after get returns, creating a race between re-read → write.
    afterNextGet: (fn: (sid: string) => void) => { afterGet = fn },
    confirmStates: () => confirm.mock.calls.map(([, request]) => request.state),
  }
}

const newRequest = (id: string): StopRequest => ({ id, requestedAt: '2026-09-11T00:20:00.000Z', state: 'pending' })

describe('SessionStopCoordinator.request', () => {
  it('saves pending, parks the queue, sends stop(reason=user), and only then confirms', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    const coordinator = h.build()

    const inFlight = coordinator.request('s1', { by: 'human', why: 'asked' })
    await remote.entered()

    expect(h.log).toEqual(['save:s1', 'changed:s1:pending:running', 'park:s1', 'connection:devbox', 'send:s1'])
    expect(remote.calls).toEqual([{ command: 'stop', args: { sid: 's1', reason: 'user', stopRequestId: expect.any(String) }, timeoutMs: 10_000 }])
    const midFlight = h.read('s1')
    expect(midFlight.stopRequest?.state).toBe('pending')
    expect(midFlight.process_status).toBe('running')
    expect(midFlight.pid).toBe(4242)
    expect(h.confirm).not.toHaveBeenCalled()

    remote.reply(0, { ok: true, stopped: true })
    const result = await inFlight

    expect(result.state).toBe('confirmed')
    expect(h.confirmStates()).toEqual(['confirmed'])
    const [, confirmed] = h.confirm.mock.calls[0]!
    expect(confirmed).toEqual({ id: result.id, requestedAt: result.requestedAt, by: 'human', why: 'asked', state: 'confirmed' })
    const stored = h.read('s1')
    expect(stored.stopRequest).toEqual({ id: result.id, requestedAt: result.requestedAt, by: 'human', why: 'asked', state: 'confirmed' })
    expect(stored.process_status).toBe('stopped')
    expect(stored.pid).toBeUndefined()
    expect(stored.activity).toBeUndefined()
    expect(stored.status_reason).toBe('user_terminated')
    expect(stored.status_changed_by).toBe('user')
    expect(h.log.at(-1)).toBe('changed:s1:confirmed:stopped')
  })

  it('throws for an unknown session without saving or parking anything', async () => {
    const h = makeHarness([])
    await expect(h.build().request('ghost', { by: 'human', why: 'asked' })).rejects.toThrow('Session not found')
    expect(h.save).not.toHaveBeenCalled()
    expect(h.park).not.toHaveBeenCalled()
    expect(h.connection).not.toHaveBeenCalled()
    expect(h.changed).not.toHaveBeenCalled()
  })

  it.each([
    ['no connection for the host', null],
    ['a connection that is not connected', 'disconnected' as const],
  ])('leaves the request pending when the host is offline (%s)', async (_name, kind) => {
    const h = makeHarness([makeRecord('s1')])
    const offline = kind === 'disconnected' ? makeConnection(h.log, { connected: false }) : null
    h.setConnection('devbox', offline?.conn ?? null)
    const coordinator = h.build()

    const result = await coordinator.request('s1', { by: 'human', why: 'asked' })

    expect(result.state).toBe('pending')
    expect(result.error).toBe('Host unavailable; waiting for stop confirmation')
    expect(h.confirmStates()).toEqual(['pending'])
    if (offline) expect(offline.send).not.toHaveBeenCalled()
    expect(h.log).not.toContain('send:s1')
    const stored = h.read('s1')
    expect(stored.stopRequest).toEqual({ ...result })
    expect(stored.process_status).toBe('running')
    expect(stored.pid).toBe(4242)
    expect(stored.status_reason).toBeUndefined()
    expect(h.park).toHaveBeenCalledWith('s1')
  })

  it('aborts before parking and before any RPC when the pending save fails', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', makeConnection(h.log, { auto: { ok: true, stopped: true } }).conn)
    h.save.mockRejectedValueOnce(new Error('store unavailable'))

    await expect(h.build().request('s1', { by: 'human', why: 'asked' })).rejects.toThrow('store unavailable')

    expect(h.park).not.toHaveBeenCalled()
    expect(h.connection).not.toHaveBeenCalled()
    expect(h.confirm).not.toHaveBeenCalled()
    expect(h.changed).not.toHaveBeenCalled()
    expect(h.read('s1').stopRequest).toBeUndefined()
  })

  it('aborts before any RPC when parking fails, leaving the saved request pending and clean', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log, { auto: { ok: true, stopped: true } })
    h.setConnection('devbox', remote.conn)
    h.park.mockRejectedValueOnce(new Error('queue locked'))

    await expect(h.build().request('s1', { by: 'human', why: 'asked' })).rejects.toThrow('queue locked')

    expect(h.connection).not.toHaveBeenCalled()
    expect(remote.send).not.toHaveBeenCalled()
    expect(h.confirm).not.toHaveBeenCalled()
    const stored = h.read('s1')
    expect(stored.stopRequest?.state).toBe('pending')
    expect(stored.stopRequest?.error).toBeUndefined()
    expect(stored.process_status).toBe('running')
  })

  const nonAck: Array<{ name: string; reply?: Record<string, unknown>; fail?: unknown; error: string }> = [
    { name: 'ok but not stopped', reply: { ok: true, stopped: false }, error: 'The host did not confirm the stop' },
    { name: 'empty reply', reply: {}, error: 'The host did not confirm the stop' },
    { name: 'ok with a non-boolean stopped', reply: { ok: true, stopped: 'yes' }, error: 'The host did not confirm the stop' },
    { name: 'daemon error reply', reply: { ok: false, error: 'session already gone' }, error: 'session already gone' },
    { name: 'rpc timeout', fail: new Error('stop timed out after 10000ms'), error: 'stop timed out after 10000ms' },
    { name: 'non-Error throw', fail: 'socket closed', error: 'socket closed' },
  ]

  it.each(nonAck)('keeps the request pending with an error: $name', async ({ reply, fail, error }) => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)

    const inFlight = h.build().request('s1', { by: 'human', why: 'asked' })
    await remote.entered()
    if (fail !== undefined) remote.fail(0, fail)
    else remote.reply(0, reply!)
    const result = await inFlight

    expect(result.state).toBe('pending')
    expect(result.error).toBe(error)
    expect(h.confirmStates()).toEqual(['pending'])
    const stored = h.read('s1')
    expect(stored.stopRequest).toEqual({ id: result.id, requestedAt: result.requestedAt, by: 'human', why: 'asked', state: 'pending', error })
    expect(stored.process_status).toBe('running')
    expect(stored.pid).toBe(4242)
  })

  it('keeps the request pending when an ACKed confirm write does not land', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', makeConnection(h.log, { auto: { ok: true, stopped: true } }).conn)
    h.confirm.mockResolvedValueOnce(null) // the conditional write did not match

    const result = await h.build().request('s1', { by: 'human', why: 'asked' })

    expect(result.state).toBe('pending')
    expect(result.error).toBeUndefined()
    expect(h.confirmStates()).toEqual(['confirmed'])
    const stored = h.read('s1')
    expect(stored.stopRequest?.state).toBe('pending')
    expect(stored.process_status).toBe('running')
    expect(h.changed.mock.calls).toHaveLength(1)
    expect(h.log).not.toContain('changed:s1:confirmed:stopped')
  })

  it('falls back to a pending error when the confirmed write throws', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', makeConnection(h.log, { auto: { ok: true, stopped: true } }).conn)
    h.confirm.mockImplementationOnce(async () => { throw new Error('conditional write failed') })

    const result = await h.build().request('s1', { by: 'human', why: 'asked' })

    expect(result).toMatchObject({ state: 'pending', error: 'conditional write failed' })
    expect(h.confirmStates()).toEqual(['confirmed', 'pending'])
    const stored = h.read('s1')
    expect(stored.stopRequest?.state).toBe('pending')
    expect(stored.stopRequest?.error).toBe('conditional write failed')
    expect(stored.process_status).toBe('running')
  })

  it('serializes concurrent requests and reuses the pending id', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    const coordinator = h.build()

    const first = coordinator.request('s1', { by: 'human', why: 'asked' })
    const second = coordinator.request('s1', { by: 'human', why: 'asked' })
    await remote.entered(0)

    expect(remote.send).toHaveBeenCalledTimes(1)
    expect(h.park).toHaveBeenCalledTimes(1)

    remote.reply(0, { ok: false, error: 'busy' })
    const firstResult = await first
    await remote.entered(1)
    remote.reply(1, { ok: true, stopped: true })
    const secondResult = await second

    expect(firstResult).toMatchObject({ state: 'pending', error: 'busy' })
    expect(secondResult).toMatchObject({ id: firstResult.id, state: 'confirmed' })
    expect(secondResult.requestedAt).toBe(firstResult.requestedAt)
    expect(h.log.filter((line) => line.startsWith('park:') || line.startsWith('send:'))).toEqual([
      'park:s1', 'send:s1', 'park:s1', 'send:s1',
    ])
    expect(h.read('s1').process_status).toBe('stopped')
  })
})

describe('SessionStopCoordinator with a stop its host carried out before', () => {
  const doneBefore = { ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: true, pid: 5151 }

  it('confirms it on a host that comes back, as one the session works on behind, and has it looked at', async () => {
    const h = makeHarness([makeRecord('s1', { stopRequest: newRequest('away-stop') })])
    const worksOn = vi.fn()
    h.deps.worksOn = worksOn
    h.setConnection('devbox', makeConnection(h.log, { auto: doneBefore }).conn)
    await h.build().flush('devbox')
    expect(h.park).toHaveBeenCalledTimes(1)
    expect(h.confirm.mock.calls).toEqual([['s1', { ...newRequest('away-stop'), state: 'confirmed' }, { pid: 5151 }]])
    expect(h.ended).toHaveBeenCalledWith('s1')
    expect(worksOn.mock.calls.map(([r]) => r.claudeSessionId)).toEqual(['s1'])
    expect(h.scheduled).toEqual([])
  })

  it('looks at it also when a retry gets that answer, and not when nothing was started since', async () => {
    const h = makeHarness([makeRecord('s1', { stopRequest: newRequest('away-stop') }), makeRecord('s2', { stopRequest: newRequest('other-stop') })])
    const worksOn = vi.fn()
    h.deps.worksOn = worksOn
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    remote.reply(0, { ok: false, error: 'busy' })
    remote.reply(1, { ...doneBefore, running: false, pid: undefined })
    remote.reply(2, doneBefore)
    await h.build().flush('devbox')
    expect(h.read('s2')).toMatchObject({ process_status: 'stopped', stopRequest: { state: 'confirmed' } })
    expect(worksOn).not.toHaveBeenCalled()
    h.scheduled.at(-1)!.fn()
    await vi.waitFor(() => expect(worksOn).toHaveBeenCalledTimes(1))
  })
})

describe('SessionStopCoordinator with a stop whose session was given work since, which is over too', () => {
  const ended = { ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: false, ranSince: true }
  const at = '2026-10-10T10:00:00.000Z'
  const looksAt = (h: ReturnType<typeof makeHarness>) => { const worksOn = vi.fn(); h.deps.worksOn = worksOn; return worksOn }

  it.each([
    ['the host says so', {}, ended],
    ['a journal of the time away says so', { doneAt: at, work: { at } }, { ok: true, exists: true, alive: false }],
  ] as const)('is done and says nothing of how the session ended: %s', async (_name, over, auto) => {
    const h = makeHarness([makeRecord('s1', { stopRequest: { ...newRequest('away-stop'), ...over } })])
    const worksOn = looksAt(h)
    h.setConnection('devbox', makeConnection(h.log, { auto }).conn)
    await h.build().flush('devbox')
    expect(h.confirm.mock.calls.map((c) => [c[1].state, c[2]])).toEqual([['confirmed', { ended: true }]])
    expect(h.read('s1').status_changed_by).not.toBe('user')
    // Its host says how it stands.
    expect(worksOn).toHaveBeenCalledTimes(1)
  })

  it('is the person\'s all the same when they pressed Stop again', async () => {
    const h = makeHarness([makeRecord('s1', { stopRequest: { ...newRequest('away-stop'), again: { at, by: 'human', why: 'asked' } } })])
    const worksOn = looksAt(h)
    h.setConnection('devbox', makeConnection(h.log, { auto: ended }).conn)
    await h.build().flush('devbox')
    expect(h.read('s1')).toMatchObject({ process_status: 'stopped', stopRequest: { state: 'confirmed' } })
    expect(worksOn).not.toHaveBeenCalled()
  })
})

describe('SessionStopCoordinator with a stop asked for again while it waited', () => {
  /** What works there was started an hour ago: after the stop was carried out, before it was asked again. */
  const doneBefore = { ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: true, pid: 5151, startedMsAgo: 3_600_000 }
  const person = { by: 'human', why: 'asked' } as const
  const stopped = { ok: true, stopped: true }

  /** A stop carried out on its host is still pending here, and `press` asks for it again while no answer comes. */
  async function pressedUnheard(press: (stops: SessionStopCoordinator) => Promise<unknown>, over: Partial<SessionRecord> = {}) {
    const h = makeHarness([makeRecord('s1', { stopRequest: newRequest('away-stop'), ...over })])
    const worksOn = vi.fn()
    h.deps.worksOn = worksOn
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    remote.fail(0, new Error('timed out after 10000 ms'))
    const stops = h.build()
    await press(stops)
    const ids = () => remote.calls.map((c) => c.args.stopRequestId)
    return { h, remote, stops, worksOn, ids }
  }

  it.each([
    ['its own retry', async (h: ReturnType<typeof makeHarness>) => { h.scheduled.filter((e) => !e.cancelled).at(-1)!.fn() }],
    ['the host that comes back', async (_h: ReturnType<typeof makeHarness>, stops: SessionStopCoordinator) => { await stops.flush('devbox') }],
    ['the host\'s journal', async (_h: ReturnType<typeof makeHarness>, stops: SessionStopCoordinator) => { await stops.settleDrained('s1', 'away-stop', () => {}) }],
  ])('a press nobody answered stops what works now, under a new id, when %s settles the first', async (_name, settles) => {
    const { h, remote, stops, worksOn, ids } = await pressedUnheard((s) => s.request('s1', person))
    expect(h.read('s1').stopRequest).toMatchObject({ id: 'away-stop', state: 'pending', again: { at: expect.any(String), ...person } })
    remote.reply(1, doneBefore)
    remote.reply(2, stopped)
    await settles(h, stops)
    await vi.waitFor(() => expect(h.read('s1').stopRequest?.state).toBe('confirmed'))
    const settled = h.read('s1')
    expect(settled).toMatchObject({ process_status: 'stopped', stopRequest: person })
    expect(settled.stopRequest).not.toHaveProperty('again')
    expect(ids()).toEqual(['away-stop', 'away-stop', settled.stopRequest!.id])
    expect(settled.stopRequest!.id).not.toBe('away-stop')
    // It was never said to work on.
    expect(worksOn).not.toHaveBeenCalled()
  })

  it('holds for an archive, a stop that is owed, and for a session whose host is lost', async () => {
    const archived = { by: 'walnut', why: 'archived' } as const
    const lost = { at: '2026-09-11T00:20:00.000Z', host: 'devbox', why: 'no route' }
    for (const [press, over, cause] of [
      [(s) => s.request('s1', archived), {}, archived],
      [(s) => s.owe('s1', { by: 'walnut', why: 'start_failed' }, 'its start stayed in doubt'), {}, { by: 'walnut', why: 'start_failed' }],
      [(s) => s.owe('s1', { by: 'walnut', why: 'start_failed' }, 'its start stayed in doubt'), { hostLost: lost }, { by: 'walnut', why: 'start_failed' }],
    ] as Array<[(s: SessionStopCoordinator) => Promise<unknown>, Partial<SessionRecord>, object]>) {
      const h = makeHarness([makeRecord('s1', { stopRequest: newRequest('away-stop'), ...over })])
      h.deps.lost = async (sid, request, hostLost) => h.deps.save(sid, { stopRequest: request, hostLost })
      h.setConnection('devbox', null)
      const stops = h.build()
      await press(stops)
      expect(h.read('s1').stopRequest).toMatchObject({ id: 'away-stop', state: 'pending', again: cause })
      const back = makeConnection(h.log)
      back.reply(0, doneBefore)
      back.reply(1, stopped)
      await stops.flush('devbox', back.conn)
      expect(back.calls.map((c) => c.args.stopRequestId)).toEqual(['away-stop', h.read('s1').stopRequest!.id])
      expect(h.read('s1')).toMatchObject({ process_status: 'stopped', stopRequest: { state: 'confirmed', ...cause } })
    }
  })

  it('is one stop when nothing works there, and the new one stays pending until its host confirms it', async () => {
    const one = await pressedUnheard((s) => s.request('s1', person))
    one.remote.reply(1, { ...doneBefore, running: false, pid: undefined })
    await one.stops.flush('devbox')
    expect(one.ids()).toEqual(['away-stop', 'away-stop'])
    expect(one.h.read('s1')).toMatchObject({ process_status: 'stopped', stopRequest: { id: 'away-stop', state: 'confirmed' } })

    const two = await pressedUnheard((s) => s.request('s1', person))
    two.remote.reply(1, doneBefore)
    two.remote.fail(2, new Error('tunnel closed'))
    await two.stops.flush('devbox')
    expect(two.h.read('s1')).toMatchObject({ process_status: 'running', stopRequest: { state: 'pending', error: 'tunnel closed', ...person } })
    expect(two.h.read('s1').stopRequest!.id).not.toBe('away-stop')
    expect(two.h.scheduled.filter((e) => !e.cancelled)).toHaveLength(1)
  })

  it('a switch that takes its own ask back leaves the stop a person asked for as it was', async () => {
    const { h, stops } = await pressedUnheard((s) => s.request('s1', { by: 'walnut', why: 'session_replaced' }), { stopRequest: { ...newRequest('away-stop'), ...person } })
    expect(h.read('s1').stopRequest?.again).toMatchObject({ why: 'session_replaced' })
    expect(await stops.withdraw('s1', 'away-stop', 'the switch did not go ahead', onlySwitchStop)).toBe(false)
    expect(h.read('s1').stopRequest).toMatchObject({ id: 'away-stop', state: 'pending', ...person })
    expect(h.read('s1').stopRequest?.again).toBeUndefined()
    // A person's ask on top of one stays theirs, whoever asks after them.
    const theirs = await pressedUnheard((s) => s.request('s1', person))
    theirs.remote.fail(1, new Error('timed out after 10000 ms'))
    await theirs.stops.request('s1', { by: 'walnut', why: 'archived' })
    expect(theirs.h.read('s1').stopRequest?.again).toMatchObject(person)
  })

  it('asks a silent host again, ever more slowly and not for ever, and sends it nothing', async () => {
    const at = '2026-10-10T10:00:00.000Z'
    const h = makeHarness([makeRecord('s1', { stopRequest: { ...newRequest('away-stop'), doneAt: at, work: { at } } })])
    const remote = makeConnection(h.log, { auto: { ok: false, error: 'Daemon is shutting down; retry after reconnecting' } })
    h.setConnection('devbox', remote.conn)
    await h.build().settleDrained('s1', 'away-stop', () => {})
    for (let n = 1; h.read('s1').stopRequest!.state === 'pending'; n++) {
      expect(h.scheduled).toHaveLength(n)
      h.scheduled.at(-1)!.fn()
      await vi.waitFor(() => expect(h.scheduled.length > n || h.read('s1').stopRequest!.state !== 'pending').toBe(true))
    }
    expect(h.scheduled.slice(0, 8).map((e) => e.ms / 1_000)).toEqual([5, 10, 20, 40, 80, 160, 300, 300])
    expect(h.scheduled).toHaveLength(STOP_LOOKS_MAX)
    expect(new Set(remote.calls.map((c) => c.command))).toEqual(new Set(['status']))
    expect(h.read('s1')).toMatchObject({ process_status: 'running', stopRequest: { state: 'failed', error: expect.stringContaining(STOP_HOST_SILENT) } })
  })

  it('leaves a late try unsent while a journal of the time away is unread, and a press meanwhile is sent at once', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    let read: (known: 'known' | 'unread') => void = () => {}
    h.deps.awayWork = () => new Promise((resolve) => { read = resolve })
    remote.fail(0, new Error('timed out after 10000 ms'))
    const stops = h.build()
    await stops.request('s1', person)
    h.scheduled.at(-1)!.fn()
    await vi.waitFor(() => expect(h.get.mock.calls.length).toBeGreaterThan(0))
    remote.reply(1, stopped)
    expect(await stops.request('s1', person)).toMatchObject({ state: 'confirmed' })
    read('unread')

    const unread = makeHarness([makeRecord('s1', { stopRequest: newRequest('stop-1') })])
    unread.setConnection('devbox', makeConnection(unread.log, { auto: stopped }).conn)
    unread.deps.awayWork = async () => 'unread'
    await unread.build().flush('devbox')
    expect(unread.log.filter((l) => l.startsWith('send'))).toEqual([])
    expect(unread.read('s1').stopRequest?.state).toBe('pending')
  })

  it('sets aside what waited here before it says that a stop is done', async () => {
    const at = '2026-10-10T10:00:00.000Z'
    const h = makeHarness([makeRecord('s1', { stopRequest: { ...newRequest('away-stop'), doneAt: at, work: { at } } })])
    const remote = makeConnection(h.log, { auto: { ok: true, exists: true, alive: true, pid: 5151 } })
    h.setConnection('devbox', remote.conn)
    const looked = vi.fn()
    await h.build().settleDrained('s1', 'away-stop', looked)
    expect(h.log.filter((l) => /^(park|confirm)/.test(l))).toEqual(['park:s1', 'confirm:s1:confirmed'])
    expect(remote.calls.map((c) => c.command)).toEqual(['status'])
    // Not this stop, or no longer waiting: nothing of the session is touched.
    await h.build().settleDrained('s1', 'away-stop', looked)
    await h.build().settleDrained('s1', 'another-stop', looked)
    expect(looked).toHaveBeenCalledTimes(1)
    expect(h.park).toHaveBeenCalledTimes(1)
  })
})

describe('SessionStopCoordinator late acknowledgements', () => {
  it('cannot confirm a stop after a different request replaced it', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)

    const inFlight = h.build().request('s1', { by: 'human', why: 'asked' })
    await remote.entered()
    const replacement = newRequest('replacement-id')
    h.replaceStopRequest('s1', replacement)

    remote.reply(0, { ok: true, stopped: true })
    const result = await inFlight

    expect(h.confirmStates()).toEqual(['confirmed'])
    expect(h.confirm.mock.calls[0]![1].id).not.toBe(replacement.id)
    expect(result.state).toBe('pending')
    const stored = h.read('s1')
    expect(stored.stopRequest).toEqual(replacement)
    expect(stored.process_status).toBe('running')
    expect(h.log).not.toContain('changed:s1:confirmed:stopped')
  })

  it('does not stamp a late failure onto the newer request', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)

    const inFlight = h.build().request('s1', { by: 'human', why: 'asked' })
    await remote.entered()
    const replacement = newRequest('replacement-id')
    h.replaceStopRequest('s1', replacement)

    remote.fail(0, new Error('tunnel closed'))
    const result = await inFlight

    expect(result).toEqual(replacement)
    expect(h.confirm).not.toHaveBeenCalled()
    expect(h.read('s1').stopRequest).toEqual(replacement)
  })

  it('does not clobber a newer request that lands between the re-read and the error write', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)

    const inFlight = h.build().request('s1', { by: 'human', why: 'asked' })
    await remote.entered()
    const original = h.read('s1').stopRequest!
    const replacement = newRequest('raced-in-id')
    h.afterNextGet(() => { h.replaceStopRequest('s1', replacement) })

    remote.reply(0, { ok: false, error: 'busy' })
    const result = await inFlight

    expect(h.confirmStates()).toEqual(['pending'])
    expect(h.confirm.mock.calls[0]![1]).toEqual({ ...original, error: 'busy' })
    expect(result).toEqual(replacement)
    expect(result.error).toBeUndefined()
    const stored = h.read('s1')
    expect(stored.stopRequest).toEqual(replacement)
    expect(stored.stopRequest?.error).toBeUndefined()
    expect(stored.process_status).toBe('running')
  })
})

describe('SessionStopCoordinator.flush', () => {
  it('delivers a request saved by an earlier coordinator, over the connection it is handed', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', null)
    const first = await h.build().request('s1', { by: 'human', why: 'asked' })
    expect(first.state).toBe('pending')
    const connectCalls = h.connection.mock.calls.length

    const reconnected = makeConnection(h.log, { auto: { ok: true, stopped: true } })
    await h.build().flush('devbox', reconnected.conn)

    expect(reconnected.calls).toEqual([{ command: 'stop', args: { sid: 's1', reason: 'user', stopRequestId: expect.any(String) }, timeoutMs: 10_000 }])
    expect(h.connection.mock.calls).toHaveLength(connectCalls)
    expect(h.confirmStates()).toEqual(['pending', 'confirmed'])
    const stored = h.read('s1')
    expect(stored.stopRequest).toEqual({ id: first.id, requestedAt: first.requestedAt, by: 'human', why: 'asked', state: 'confirmed' })
    expect(stored.process_status).toBe('stopped')
    expect(await h.pending('devbox')).toEqual([])
  })

  it('only touches pending requests on the asked-for host', async () => {
    const h = makeHarness([
      makeRecord('s1', { stopRequest: newRequest('req-1') }),
      makeRecord('s2', { host: 'other-host', stopRequest: newRequest('req-2') }),
      makeRecord('s3', { stopRequest: { id: 'req-3', requestedAt: '2026-09-11T00:05:00.000Z', state: 'confirmed' } }),
      makeRecord('s4', { host: undefined, stopRequest: newRequest('req-4') }),
    ])
    const remote = makeConnection(h.log, { auto: { ok: true, stopped: true } })

    await h.build().flush('devbox', remote.conn)

    expect(remote.calls.map((call) => call.args.sid)).toEqual(['s1'])
    expect(h.log.filter((line) => line.startsWith('park:'))).toEqual(['park:s1'])
    expect(h.read('s1').process_status).toBe('stopped')
    for (const sid of ['s2', 's3', 's4']) {
      const untouched = h.read(sid)
      expect(untouched.process_status).toBe('running')
      expect(untouched.stopRequest?.error).toBeUndefined()
    }
    expect(h.read('s3').stopRequest?.state).toBe('confirmed')
  })

  it('treats a hostless session as the local host, for both the flush key and the connection lookup', async () => {
    const h = makeHarness([makeRecord('s1', { host: undefined })])
    h.setConnection('__local__', null)
    await h.build().request('s1', { by: 'human', why: 'asked' })
    expect(h.connection).toHaveBeenCalledWith('__local__', 's1')

    const local = makeConnection(h.log, { auto: { ok: true, stopped: true } })
    await h.build().flush('__local__', local.conn)

    expect(local.calls.map((call) => call.args.sid)).toEqual(['s1'])
    expect(h.read('s1').process_status).toBe('stopped')
  })

  it('joins the in-flight request for the same sid instead of sending a second stop', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    const coordinator = h.build()

    const inFlight = coordinator.request('s1', { by: 'human', why: 'asked' })
    await remote.entered(0)
    const flushed = coordinator.flush('devbox', remote.conn)

    remote.reply(0, { ok: true, stopped: true })
    const result = await inFlight
    await flushed

    expect(result.state).toBe('confirmed')
    expect(remote.send).toHaveBeenCalledTimes(1)
    expect(h.park).toHaveBeenCalledTimes(1)
    expect(h.confirmStates()).toEqual(['confirmed'])
    expect(h.read('s1').process_status).toBe('stopped')
  })

  it('is a no-op when the host has no pending stops', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log, { auto: { ok: true, stopped: true } })

    await h.build().flush('devbox', remote.conn)

    expect(remote.send).not.toHaveBeenCalled()
    expect(h.park).not.toHaveBeenCalled()
    expect(h.confirm).not.toHaveBeenCalled()
    expect(h.log).toEqual([])
  })
})

// A slow send (large image upload, reconnect) must not revive a session whose stop was confirmed meanwhile: re-check the fence before sending.
describe('SessionStopCoordinator fence + dispatch', () => {
  const confirmedRequest = (id: string): StopRequest => (
    { id, requestedAt: '2026-09-11T00:20:00.000Z', state: 'confirmed' }
  )

  it('reports the current stop id, and refuses to hand out a fence while one is pending', async () => {
    const h = makeHarness([
      makeRecord('s1'),
      makeRecord('s2', { stopRequest: confirmedRequest('stop-2') }),
      makeRecord('s3', { stopRequest: newRequest('stop-3') }),
    ])
    const coordinator = h.build()

    await expect(coordinator.fence('s1')).resolves.toBeNull()
    await expect(coordinator.fence('s2')).resolves.toBe('stop-2')
    await expect(coordinator.fence('ghost')).resolves.toBeNull()
    await expect(coordinator.fence('s3')).rejects.toThrow('Session stop is awaiting host confirmation')
  })

  it('refuses a pending-stop session at the fence, before the send is reached', async () => {
    const h = makeHarness([makeRecord('s1', { stopRequest: newRequest('stop-1') })])
    const send = vi.fn(async () => 'delivered')

    await expect(h.build().dispatch('s1', null, send)).rejects.toThrow('Session stop is awaiting host confirmation')
    expect(send).not.toHaveBeenCalled()
  })

  it('drops a send whose fence was captured before the stop was confirmed', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', makeConnection(h.log, { auto: { ok: true, stopped: true } }).conn)
    const coordinator = h.build()

    const fence = await coordinator.fence('s1')
    expect(fence).toBeNull()
    const stop = await coordinator.request('s1', { by: 'human', why: 'asked' })
    expect(stop.state).toBe('confirmed')

    const send = vi.fn(async () => 'delivered')
    await expect(coordinator.dispatch('s1', fence, send))
      .rejects.toThrow('Session delivery was superseded by a stop request')
    expect(send).not.toHaveBeenCalled()

    const fresh = await coordinator.fence('s1')
    expect(fresh).toBe(stop.id)
    await expect(coordinator.dispatch('s1', fresh, send)).resolves.toBe('delivered')
    expect(send).toHaveBeenCalledTimes(1)
    await expect(coordinator.dispatch('s1', 'older-stop-id', send))
      .rejects.toThrow('Session delivery was superseded by a stop request')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('makes a stop wait for an in-flight dispatch to settle before it writes or sends', async () => {
    const h = makeHarness([makeRecord('s1')])
    const remote = makeConnection(h.log)
    h.setConnection('devbox', remote.conn)
    const coordinator = h.build()

    const upload = deferred<string>()
    const entered = deferred<void>()
    const send = vi.fn(async () => { h.log.push('dispatch:send'); entered.resolve(); return upload.promise })

    const fence = await coordinator.fence('s1')
    const dispatched = coordinator.dispatch('s1', fence, send)
    await entered.promise

    const getsBefore = h.get.mock.calls.length
    const stopping = coordinator.request('s1', { by: 'human', why: 'asked' })
    await Promise.resolve() // yield two extra microtasks so a queued stop gets a chance to cut in
    await Promise.resolve()
    expect(h.get.mock.calls).toHaveLength(getsBefore)
    expect(h.save).not.toHaveBeenCalled()
    expect(h.park).not.toHaveBeenCalled()
    expect(remote.send).not.toHaveBeenCalled()

    upload.resolve('delivered')
    await expect(dispatched).resolves.toBe('delivered')
    await remote.entered(0)
    remote.reply(0, { ok: true, stopped: true })
    const stop = await stopping

    expect(stop.state).toBe('confirmed')
    expect(h.log).toEqual([
      'dispatch:send', 'save:s1', 'changed:s1:pending:running', 'park:s1',
      'connection:devbox', 'send:s1', 'confirm:s1:confirmed', 'changed:s1:confirmed:stopped',
    ])
    expect(h.read('s1').process_status).toBe('stopped')
  })

  it('is not blocked by a dispatch that failed', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', makeConnection(h.log, { auto: { ok: true, stopped: true } }).conn)
    const coordinator = h.build()

    const fence = await coordinator.fence('s1')
    const failing = coordinator.dispatch('s1', fence, async () => { throw new Error('upload failed') })
    const stopping = coordinator.request('s1', { by: 'human', why: 'asked' })

    await expect(failing).rejects.toThrow('upload failed')
    await expect(stopping).resolves.toMatchObject({ state: 'confirmed' })
    expect(h.read('s1').process_status).toBe('stopped')
  })
})

describe('SessionStopCoordinator retries a stop the host did not confirm', () => {
  // 2026-11-03: the CLI exited under SIGINT while a child still held its process group, the daemon
  // answered "process identity changed", and with the Mac's own host never reconnecting nothing
  // asked again: sends and restarts were refused as "awaiting host confirmation" for good.
  function replying(replies: Record<string, unknown>[]): SessionStopConnection {
    let i = 0
    return { connected: true, send: vi.fn(async () => replies[Math.min(i++, replies.length - 1)]!) }
  }
  const settled = () => new Promise((r) => setTimeout(r, 0))

  it('sends the stop again after a refusal, and the next answer confirms it', async () => {
    const h = makeHarness([makeRecord('s1')])
    h.setConnection('devbox', replying([
      { ok: false, error: 'stop: process identity changed; no further signals sent' },
      { ok: true, stopped: true, noop: true, reason: 'not_in_registry' },
    ]))
    const first = await h.build().request('s1', { by: 'human', why: 'asked' })
    expect(first.state).toBe('pending')
    expect(first.error).toContain('process identity changed')
    expect(h.scheduled.map((e) => e.ms)).toEqual([STOP_RETRY_DELAYS_MS[0]])

    h.scheduled[0]!.fn()
    await vi.waitFor(() => expect(h.read('s1').stopRequest?.state).toBe('confirmed'))
    expect(h.read('s1').process_status).toBe('stopped')
    await settled()
    expect(h.scheduled).toHaveLength(1)
  })

  // 2026-11-08: a move refused because the old CLI still ran left its stop pending; the retries
  // would later fence the task's messages and end the very session the task was put back on.
  it('a withdrawn stop ends its tries, lifts its fence and puts back what its park set aside', async () => {
    const h = makeHarness([makeRecord('s1')])
    const conn = replying([{ ok: false, error: 'stop: process identity changed; no further signals sent' }])
    h.setConnection('devbox', conn)
    const unpark = vi.fn(async () => {})
    const c = new SessionStopCoordinator({ ...h.deps, unpark })
    const req = await c.request('s1', { by: 'human', why: 'asked' })
    expect(req.state).toBe('pending')
    expect(h.scheduled).toHaveLength(1)
    expect(await c.withdraw('s1', 'not-this-one', 'x')).toBe(false)
    expect(await c.withdraw('s1', req.id, 'the move did not go ahead')).toBe(true)
    expect(h.scheduled[0]!.cancelled).toBe(true)
    const stop = h.read('s1').stopRequest!
    expect(stop).toMatchObject({ id: req.id, state: 'failed', error: expect.stringContaining('Withdrawn') })
    expect(h.read('s1').process_status).toBe('running')
    await expect(c.fence('s1')).resolves.toBe(req.id)
    expect(unpark).toHaveBeenCalledWith('s1', req.requestedAt, req.id)
    // Nothing is sent again, a reconnect included.
    await c.flush('devbox')
    expect(conn.send).toHaveBeenCalledTimes(1)
  })

  it('a lost host keeps its stop: withdrawing it would let its CLI run on when the host returns', async () => {
    const h = makeHarness([makeRecord('s1', { stopRequest: newRequest('lost-1'), hostLost: { at: 'x', host: 'devbox', why: 'down' } } as Partial<SessionRecord>)])
    expect(await h.build().withdraw('s1', 'lost-1', 'x')).toBe(false)
    expect(h.read('s1').stopRequest?.state).toBe('pending')
  })

  it('a host that answers every try without confirming fails the stop once the tries are used up', async () => {
    const h = makeHarness([makeRecord('s1')])
    const conn = replying([{ ok: false, error: 'stop: process group still exists without its original leader; stop confirmation is pending' }])
    h.setConnection('devbox', conn)
    const c = h.build()
    await c.request('s1', { by: 'human', why: 'asked' })
    await expect(c.fence('s1')).rejects.toThrow('awaiting host confirmation')
    for (let i = 0; i < STOP_RETRY_DELAYS_MS.length; i++) {
      expect(h.scheduled).toHaveLength(i + 1)
      h.scheduled[i]!.fn()
      await vi.waitFor(() => expect(conn.send).toHaveBeenCalledTimes(i + 2))
      await settled()
    }
    expect(h.scheduled.map((e) => e.ms)).toEqual(STOP_RETRY_DELAYS_MS)
    // A clear result, not pending for good: failed with the reason, and the session takes messages again.
    await vi.waitFor(() => expect(h.read('s1').stopRequest?.state).toBe('failed'))
    const stop = h.read('s1').stopRequest!
    expect(stop.error).toContain(`after ${STOP_RETRY_DELAYS_MS.length + 1} tries`)
    expect(stop.error).toContain('without its original leader')
    expect(h.read('s1').process_status).toBe('running')
    await expect(c.fence('s1')).resolves.toBe(stop.id)
    // Nothing is sent again, a reconnect included.
    await c.flush('devbox')
    expect(conn.send).toHaveBeenCalledTimes(STOP_RETRY_DELAYS_MS.length + 1)
  })

  it('an offline host keeps the stop pending for its reconnect, which sends it again; one that never comes back fails at the deadline', async () => {
    // Date stands still (timers stay real): the deadline left is exactly the whole window.
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    const h = makeHarness([makeRecord('s1'), makeRecord('s2')])
    const c = h.build()
    // No connection to devbox: every try reads "host unavailable".
    await c.request('s1', { by: 'human', why: 'asked' })
    await c.request('s2', { by: 'human', why: 'asked' })
    const drain = async () => {
      for (let n = 0; n < 2 * STOP_RETRY_DELAYS_MS.length; n++) {
        const next = h.scheduled.find((e) => !(e as { ran?: boolean }).ran && e.ms !== STOP_OFFLINE_MAX_MS && e.ms <= 300_000)
        if (!next) break
        ;(next as { ran?: boolean }).ran = true
        next.fn()
        await settled(); await settled()
      }
    }
    await drain()
    expect(h.read('s1').stopRequest).toMatchObject({ state: 'pending', error: STOP_HOST_UNAVAILABLE })
    // The last wait is the deadline, counted from the ask.
    const deadlines = h.scheduled.filter((e) => e.ms > 300_000)
    expect(deadlines).toHaveLength(2)
    expect(deadlines.map((d) => d.ms)).toEqual([STOP_OFFLINE_MAX_MS, STOP_OFFLINE_MAX_MS])

    // s1's host comes back and confirms: the reconnect sends it again.
    h.setConnection('devbox', replying([{ ok: true, stopped: true }]))
    h.store.get('s2')!.host = 'other'
    await c.flush('devbox')
    expect(h.read('s1').stopRequest?.state).toBe('confirmed')
    expect(h.read('s1').process_status).toBe('stopped')
    // s2's host never came back: its deadline fails it.
    deadlines[1]!.fn()
    await vi.waitFor(() => expect(h.read('s2').stopRequest?.state).toBe('failed'))
    expect(h.read('s2').stopRequest?.error).toContain('Host unavailable')
  })

  it('after a restart, a stop still pending gets its deadline back, counted from its ask', async () => {
    // Date stands still (timers stay real): the deadline left is exactly the minute the ask has left.
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    const asked = new Date(Date.now() - STOP_OFFLINE_MAX_MS + 60_000).toISOString()
    const h = makeHarness([makeRecord('s1', { stopRequest: { id: 'stop-1', requestedAt: asked, state: 'pending', error: STOP_HOST_UNAVAILABLE } })])
    const c = new SessionStopCoordinator({ ...h.deps, pendingAll: async () => [h.read('s1')] })
    expect(await c.resumeDeadlines()).toBe(1)
    expect(h.scheduled).toHaveLength(1)
    expect(h.scheduled[0]!.ms).toBe(60_000)
    h.scheduled[0]!.fn()
    await vi.waitFor(() => expect(h.read('s1').stopRequest?.state).toBe('failed'))
  })

  it('what only the ended CLI held is kept once the stop is settled, whichever try settled it, and never before', async () => {
    const h = makeHarness([makeRecord('s1'), makeRecord('s2')])
    const conn = replying([{ ok: false, error: 'stop: process liveness is unknown; refusing to signal' }, { ok: true, stopped: true }])
    h.setConnection('devbox', conn)
    await h.build().request('s1', { by: 'human', why: 'asked' })
    expect(h.ended).not.toHaveBeenCalled()
    h.scheduled[0]!.fn()
    await vi.waitFor(() => expect(h.read('s1').stopRequest?.state).toBe('confirmed'))
    await vi.waitFor(() => expect(h.ended.mock.calls).toEqual([['s1']]))
    // A host given up on settles it here too.
    h.setConnection('devbox', null)
    const c = new SessionStopCoordinator({ ...h.deps, probe: async () => ({ reachable: false, error: 'no route' }) as never, lost: async (sid, request) => h.deps.save(sid, { stopRequest: request }) })
    await c.request('s2', { by: 'human', why: 'asked' })
    expect(h.ended.mock.calls).toEqual([['s1'], ['s2']])
  })

  it('a late stop never goes on a link its own look brought up: that connect sends it, once the time away is read', async () => {
    const h = makeHarness([makeRecord('s1')])
    await h.build().request('s1', { by: 'human', why: 'asked' })
    expect(h.read('s1').stopRequest?.state).toBe('pending')
    const conn = replying([{ ok: true, stopped: true }])
    const probe = vi.fn(async () => { h.setConnection('devbox', conn); return { reachable: true } as never })
    const c = new SessionStopCoordinator({ ...h.deps, probe, lost: async (sid, request) => h.deps.save(sid, { stopRequest: request }) })
    await c.flush('devbox')
    expect(probe).toHaveBeenCalledTimes(1)
    expect(conn.send).not.toHaveBeenCalled()
    expect(h.read('s1').stopRequest?.state).toBe('pending')
    await c.flush('devbox')
    expect(conn.send).toHaveBeenCalledTimes(1)
    expect(h.read('s1').stopRequest?.state).toBe('confirmed')
  })

  it('a stop confirmed another way ends its retries without another send', async () => {
    const h = makeHarness([makeRecord('s1')])
    const conn = replying([{ ok: false, error: 'stop: process liveness is unknown; refusing to signal' }])
    h.setConnection('devbox', conn)
    await h.build().request('s1', { by: 'human', why: 'asked' })
    const id = h.read('s1').stopRequest!.id
    h.replaceStopRequest('s1', { id, requestedAt: '2026-09-11T00:20:00.000Z', state: 'confirmed' })
    h.scheduled[0]!.fn()
    await settled(); await settled()
    expect(conn.send).toHaveBeenCalledTimes(1)
    expect(h.scheduled).toHaveLength(1)
  })
})
