/**
 * Stop pressed while a session's engine still wakes, for every engine that runs through an ACP worker. Some take
 * seconds to start, and until the prompt is with the worker no turn runs: a Stop in that time found nothing to end,
 * answered as done, and the message went in when the engine was up. Real: the runner's Stop and drain, the queue,
 * AcpSession's send and abort. Stubbed: the worker's start and its socket.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('acp-stop-while-waking'))
vi.mock('../../src/providers/daemon-connection.js', async (real) => ({ ...await real<object>(), disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { bus, EventNames } from '../../src/core/event-bus.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { PERSON_STOP_REASON, STOP_PARKED_REASON } from '../../src/core/relay-fates.js'
import { ENGINE_REGISTRY, isAcpEngine } from '../../src/core/agents/engine-registry.js'
import { AcpSession } from '../../src/providers/acp-session.js'
import { harness, probeSetup, probeTeardown, named, type Harness } from '../helpers/runner-probe-harness.js'

const SID = '30000000-0000-4000-8000-0000000000b7'
const ENGINES = [...ENGINE_REGISTRY.keys()].filter((id) => isAcpEngine(id))

type Answer = { ok: boolean; result?: unknown; error?: string; errorKind?: string }
type Internals = {
  acpSessions: Map<string, unknown>
  drainAcpQueue(session: unknown, sid: string): Promise<void>
  handleInterrupt(sessionId: string, stoppedBy?: string): Promise<void>
}

let h: Harness
let internals: Internals
let asked: string[]
let started: () => void
let onSend: () => Promise<Answer>
let onCancel: () => Promise<Answer>

/** A real AcpSession of `engine` whose worker is up once `started` is called. */
function waking(engine: string): AcpSession {
  const acp = new AcpSession({ engine, cwd: '/work/repo', runtimeId: `rt-${SID}`, providerSessionId: SID } as never)
  const up = new Promise<void>((r) => { started = r })
  const stub = acp as unknown as Record<string, unknown>
  stub.establish = async () => { await up; stub._active = true; return SID }
  stub.ensureConn = async () => ({ connected: true })
  stub.ask = async (_c: unknown, cmd: string) => { asked.push(cmd); return cmd === 'acpCancel' ? onCancel() : onSend() }
  stub.commitPromptAcceptance = async () => { stub._turnActive = true }
  internals.acpSessions.set(SID, acp)
  return acp
}
const record = (process_status: string) => createSessionRecord(SID, '', '', '/work/repo', { engine: 'opencode', process_status } as never)
const rows = async () => (await getQueue(SID)).map((m) => `${m.message}:${m.status}:${m.parkedReason ?? ''}`)
const taken = () => vi.waitFor(async () => expect((await getQueue(SID))[0]?.status).toBe('processing'), { timeout: 15_000 })
const stop = (by = 'person') => internals.handleInterrupt(SID, by)

beforeEach(async () => {
  await probeSetup()
  h = harness({ running: false, sid: SID, task: 'stop-waking' })
  internals = h.runner as unknown as Internals
  asked = []
  started = () => {}
  onSend = async () => ({ ok: true, result: {} })
  onCancel = async () => ({ ok: true, result: {} })
})
afterEach(async () => {
  started()
  internals.acpSessions.clear()
  vi.spyOn(h.session, 'detach').mockImplementation(() => {})
  h.runner.destroy()
  vi.restoreAllMocks()
  await probeTeardown()
})

describe.each(ENGINES)('%s: Stop while the engine wakes', (engine) => {
  it('the message never starts a turn, and the person has their words back at once', async () => {
    const acp = waking(engine)
    const { id } = await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    const drain = internals.drainAcpQueue(acp, SID).catch(() => {})
    await taken()
    await stop()
    expect(await rows()).toEqual([])
    await vi.waitFor(() => expect(named(h, EventNames.SESSION_QUEUED_CANCELLED, id)).toHaveLength(1))
    started()
    await drain
    expect(asked).not.toContain('acpSend')
  })

  it('pressed before the message was even taken from the queue, it goes back the same way', async () => {
    const acp = waking(engine)
    const { id } = await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    await stop()
    await vi.waitFor(() => expect(named(h, EventNames.SESSION_QUEUED_CANCELLED, id)).toHaveLength(1))
    expect(await rows()).toEqual([])
    started()
    await internals.drainAcpQueue(acp, SID)
    expect(asked).not.toContain('acpSend')
  })

  it('a prompt that went out as the Stop ended its worker is not sent again in a new one', async () => {
    const acp = waking(engine)
    await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    let cut!: () => void
    onSend = () => new Promise((r) => { cut = () => r({ ok: false, error: 'no live ACP worker', errorKind: 'no_worker' }) })
    onCancel = async () => { cut(); return { ok: true, result: {} } }
    started()
    const drain = internals.drainAcpQueue(acp, SID).catch(() => {})
    await vi.waitFor(() => expect(asked).toContain('acpSend'), { timeout: 15_000 })
    await stop()
    await drain
    expect(asked.filter((c) => c === 'acpSend')).toHaveLength(1)
    expect(await rows()).toEqual([])
  })

  it('a prompt its worker takes only after the Stop is ended too', async () => {
    const acp = waking(engine)
    await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    let accept!: () => void
    onSend = () => new Promise((r) => { accept = () => r({ ok: true, result: {} }) })
    onCancel = async () => { setTimeout(accept, 20); return { ok: true, result: { workerKept: true } } }
    started()
    const drain = internals.drainAcpQueue(acp, SID).catch(() => {})
    await vi.waitFor(() => expect(asked).toContain('acpSend'), { timeout: 15_000 })
    await stop()
    await drain
    expect(asked.filter((c) => c === 'acpCancel')).toHaveLength(2)
    expect(acp.activity).toBe('idle')
  })
})

describe('Stop while the engine wakes: what each message becomes', () => {
  it.each(['person', 'agent'])('a message that is not the person\'s stays in the queue, parked with its Retry, after a Stop by %s', async (by) => {
    const acp = waking('opencode')
    await enqueueMessage(SID, 'A note.', { sentBy: 'agent' } as never)
    const drain = internals.drainAcpQueue(acp, SID).catch(() => {})
    await taken()
    await stop(by)
    expect(await rows()).toEqual([`A note.:parked:${STOP_PARKED_REASON}`])
    started()
    await drain
    expect(asked).not.toContain('acpSend')
  })

  it.each(['person', 'agent'])('what waits behind the message a Stop (%s) kept does not stay in line for a turn\'s end that never comes', async (by) => {
    await record('idle')
    const acp = waking('opencode')
    await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    const drain = internals.drainAcpQueue(acp, SID).catch(() => {})
    await taken()
    await enqueueMessage(SID, 'A note.', { sentBy: 'agent' } as never)
    await stop(by)
    started()
    await drain
    // Held for the person's word after their own Stop, sent after anyone else's.
    if (by === 'agent') return await vi.waitFor(() => expect(asked).toContain('acpSend'), { timeout: 15_000 })
    await vi.waitFor(async () => expect(await rows()).toEqual([`A note.:parked:${PERSON_STOP_REASON}`]), { timeout: 15_000 })
    expect(asked).not.toContain('acpSend')
  })

  it('a message that sets out while the Stop is written down is put aside too, not left half taken', async () => {
    const acp = waking('opencode')
    await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    const personStop = await import('../../src/core/sessions/person-stop.js')
    const real = acp.stopSends.bind(acp)
    let calls = 0, late: Promise<unknown> | undefined
    // The first look finds nothing; the message sets out right after it.
    vi.spyOn(acp, 'stopSends').mockImplementation(() => {
      const unsent = real()
      if (++calls === 1) late = acp.send('Name one tree.', 'qm-late').catch((e: unknown) => e)
      return unsent
    })
    await stop()
    expect(calls).toBe(2)
    started()
    expect(await late).toMatchObject({ name: 'DeliveryWithdrawnError', cut: false })
    expect(asked).not.toContain('acpSend')
    await personStop.endPersonStop(SID, 'test')
  })

  it('an engine switch that takes a message back after its worker was gone is not read as a Stop', async () => {
    const acp = waking('opencode')
    started()
    let again!: () => void
    onSend = async () => {
      // The worker is gone: the message waits for a new one, and the switch comes meanwhile.
      ;(acp as unknown as Record<string, unknown>).establish = () => new Promise<void>((r) => { again = r })
      return { ok: false, error: 'no live ACP worker', errorKind: 'no_worker' }
    }
    const sent = acp.send('Name one bird.', 'qm-moved').catch((e: unknown) => e)
    await vi.waitFor(() => expect(again).toBeTypeOf('function'), { timeout: 15_000 })
    expect(acp.withdrawUnsent()).toEqual(['qm-moved'])
    again()
    expect(await sent).toMatchObject({ name: 'DeliveryWithdrawnError', cut: false })
  })

  it('after a restart, while the session is attached again, the message waiting for it is not sent', async () => {
    await record('idle')
    await enqueueMessage(SID, 'Name one bird.', { sentBy: 'person' } as never)
    await enqueueMessage(SID, 'A note.', { sentBy: 'agent' } as never)
    await stop()
    expect(await rows()).toEqual(['A note.:pending:'])
    // What was behind it waits for the person's word, as behind any Stop of theirs.
    const acp = waking('opencode')
    started()
    await internals.drainAcpQueue(acp, SID)
    expect(asked).toEqual([])
    expect((await getQueue(SID)).map((m) => m.status)).toEqual(['parked'])
  })

  it('a Stop that failed is said, never answered as done', async () => {
    await record('running')
    const acp = waking('opencode')
    Object.assign(acp, { _active: true, _turnActive: true })
    onCancel = async () => ({ ok: false, error: 'ACP process group 1 remained alive after SIGKILL', errorKind: 'internal' })
    const { sessionRunner } = await import('../../src/providers/claude-code-session.js')
    const live = vi.spyOn(sessionRunner, 'interruptOutcome').mockImplementation((id) => h.runner.interruptOutcome(id))
    bus.subscribe('session-runner', (e) => { if (e.name === EventNames.SESSION_INTERRUPT) void internals.handleInterrupt(SID, 'person').catch(() => {}) })
    try {
      const { interruptSession } = await import('../../src/core/sessions/session-lifecycle.js')
      await expect(interruptSession(SID, 'test', 'person')).rejects.toThrow(/OpenCode has not confirmed the Stop/)
    } finally { bus.unsubscribe('session-runner'); live.mockRestore() }
  })
})
