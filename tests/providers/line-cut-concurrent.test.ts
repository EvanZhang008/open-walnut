/**
 * r6 gate M1: a line handed to the transport while the line before it is still
 * being confirmed (the daemon died inside its write, and
 * RemoteSessionManager.confirmSend asks again). The confirm comes back cut, so the
 * process holds a cut copy at the head of its pipe and exits on it without reading
 * the next line. The next line's fate is decided only once its own write has its
 * answer, and so after the line before it has its own: it is kept for that
 * process, reaches the next one, and the user is told "delivered" once, when it
 * does. The gate's probe PG2 lost it: it was removed on its write and reported
 * delivered.
 *
 * The second part pins the rest of that rule for a line that waited behind an
 * unanswered one (r7 gate N2): its rows wait for the CLI's word only when the CLI
 * showed it reports its queue meanwhile, also when the daemon answers that the line
 * waits in the CLI, and the user is told "delivered" once.
 *
 * What's real: SessionRunner (processNext, injectMidTurn), ClaudeCodeSession, the
 * RemoteSessionManager write chain and confirmSend, the disk queue. Scripted: the
 * daemon connection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-line-cut-concurrent'))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { closeDb as closeTaskDb } from '../../src/core/task-db.js'
import { addTasksBulk, _resetForTesting as resetTaskStore } from '../../src/core/task-manager.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { enqueueMessage, getQueue, resetCache } from '../../src/core/session-message-queue.js'
import { mutateStore } from '../../src/core/session-queue-store.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const SID = '10000000-0000-4000-8000-000000000c03'

type Reply = Record<string, unknown> | Error
type Internals = {
  sessions: Map<string, ClaudeCodeSession>
  activeProcessing: Set<string>
  processNext(sid: string): Promise<void>
  injectMidTurn(sid: string): Promise<void>
}

let delivered: string[][] = []
let held: string[][] = []
/**
 * Let every queue write already started land. The runner removes or reverts rows on its own
 * (removeWrittenRows and the like are fire-and-forget), and the queue's writes run one at a
 * time in call order, so a no-op write queued now resolves after all of them. A fixed 80 ms
 * wait was not enough on a loaded host (2026-11-06/07 land checks: rows still "processing").
 */
const settle = () => mutateStore(() => undefined)
const rowStates = async () => (await rows()).map((r) => `${r.text}:${r.status}`)
const deliveredIds = () => delivered.flat()
const rows = async () => (await getQueue(SID)).map((m) => ({ text: m.message, status: m.status }))

beforeEach(async () => {
  closeDb()
  closeTaskDb()
  resetTaskStore()
  _resetSessionTrackerForTesting()
  resetLineConsumption()
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  // The launch gate reads the record's task, so the task must exist.
  const now = new Date().toISOString()
  await addTasksBulk([
    {
      id: 'concurrent-task', title: 'Line test task', status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none',
      project: 'testproject', source: 'local', session_ids: [], created_at: now, updated_at: now,
      description: '', summary: '', note: '',
    },
  ])
  await createSessionRecord(SID, 'concurrent-task', 'test', WALNUT_HOME, { initialProcessStatus: 'idle' })
  delivered = []
  held = []
  bus.subscribe('main-ai', (event) => {
    const ids = [...((event.data as { messageIds?: string[] }).messageIds ?? [])]
    if (event.name === EventNames.SESSION_MESSAGES_DELIVERED) delivered.push(ids)
    if (event.name === EventNames.SESSION_DELIVERY_HELD) held.push(ids)
  })
})

afterEach(async () => {
  await endKeptWork()
  bus.clear()
  resetLineConsumption()
  resetCache()
  closeDb()
  closeTaskDb()
  resetTaskStore()
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
})

/** A live session on a real RemoteSessionManager whose daemon answers each send from `plan` (ok when it runs out). */
function liveSession(opts: { tracked: boolean }) {
  const sends: Array<{ pid: number | null; message: string; uuid?: string }> = []
  const plan: Array<() => Promise<Reply>> = []
  const session = new ClaudeCodeSession('concurrent-task', 'test', '/bin/true')
  const conn = {
    connected: true,
    hasCapability: (c: string) => ['send-markers-v1', 'send-dedupe-v1'].includes(c),
    onEvent: () => () => {},
    send: vi.fn(async (cmd: string, payload: Record<string, unknown>) => {
      if (cmd !== 'send') return { ok: true }
      sends.push({ pid: (session as unknown as { pid: number | null }).pid, message: String(payload.message), uuid: payload.uuid as string | undefined })
      const step = plan.shift()
      const reply = step ? await step() : { ok: true }
      if (reply instanceof Error) throw reply
      return reply
    }),
  }
  const mgr = new RemoteSessionManager(SID, '__local__', null)
  Object.assign(mgr as unknown as Record<string, unknown>, { conn, ensureConnected: async () => conn, _sid: SID, _hasPipe: true, _pid: 12345 })
  Object.assign(session, {
    claudeSessionId: SID, _transport: mgr, _processStatus: 'idle', _active: true, pid: 12345,
    resultEmitted: true, _turnResultEmitted: true, _sawCommandLifecycle: opts.tracked,
  })
  const runner = new SessionRunner('/bin/true')
  const internals = runner as unknown as Internals
  internals.sessions.set('concurrent-task', session)
  /** Claude Code exits 1 on the cut copy it cannot parse. */
  const cliExits = () => (session as unknown as { handleRemoteProcessExit(code: number, stderr?: string): void })
    .handleRemoteProcessExit(1, 'Error parsing streaming input line')
  /** The next process, resumed: alive, idle, its own pid. */
  const respawn = (pid: number) => {
    Object.assign(session, { _processStatus: 'idle', _active: true, pid, resultEmitted: true, _turnResultEmitted: true })
    Object.assign(mgr as unknown as Record<string, unknown>, { _hasPipe: true, _pid: pid })
  }
  /** The CLI's own word on a line (command_lifecycle). */
  const lifecycle = (uuid: string, state: string) => (session as unknown as { handleStreamLine(l: string): void })
    .handleStreamLine(JSON.stringify({ type: 'command_lifecycle', command_uuid: uuid, state }))
  return { runner, internals, sends, plan, cliExits, respawn, lifecycle }
}

/**
 * The first line's write dies with the daemon, and its confirm is answered cut.
 * The second line is handed over either while that confirm is still out
 * (`during`) or after its answer.
 */
async function secondLineAroundACut(opts: { tracked: boolean; during: boolean }) {
  const l = liveSession(opts)
  let answerConfirm!: (r: Reply) => void
  l.plan.push(async () => new Error('connection closed'))
  l.plan.push(() => new Promise<Reply>((resolve) => { answerConfirm = resolve }))
  await enqueueMessage(SID, 'first message')
  const first = l.internals.processNext(SID)
  await vi.waitFor(() => expect(l.sends).toHaveLength(2), { timeout: 10_000 })
  let second: Promise<void>
  if (opts.during) {
    // The runner is mid-delivery, so a new message goes the mid-turn way.
    expect(l.internals.activeProcessing.has(SID)).toBe(true)
    await enqueueMessage(SID, 'second message')
    second = l.internals.injectMidTurn(SID)
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0), { timeout: 10_000 })
    answerConfirm({ ok: true, cut: true })
  } else {
    answerConfirm({ ok: true, cut: true })
    await first
    await settle()
    await enqueueMessage(SID, 'second message')
    second = l.internals.injectMidTurn(SID)
  }
  await first
  await second
  await settle()
  const [rowA, rowB] = await getQueue(SID)
  const beforeExit = { rows: await rows(), delivered: [...delivered] }
  l.cliExits()
  await vi.waitFor(async () => expect((await rows()).map((r) => r.status)).toEqual(['pending', 'pending']), { timeout: 10_000 })
  l.respawn(12346)
  await l.internals.processNext(SID)
  await vi.waitFor(() => expect(l.sends.filter((s) => s.pid === 12346)).toHaveLength(2), { timeout: 10_000 })
  // Told once each, when the next process got the line (the report may follow the write's answer).
  await vi.waitFor(() => expect(deliveredIds()).toEqual(expect.arrayContaining([rowA.id, rowB.id])), { timeout: 10_000 })
  await settle()
  return { l, rowA, rowB, beforeExit }
}

describe('a line handed over while the line before it is confirmed, then answered cut (r6 gate M1)', () => {
  it('untracked (probe PG2): kept through the exit, delivered once to the next process, after the first', async () => {
    const { l, rowA, rowB, beforeExit } = await secondLineAroundACut({ tracked: false, during: true })
    // Both went into the process that holds the cut copy, and neither left on its write.
    expect(l.sends.filter((s) => s.pid === 12345).map((s) => s.message)).toEqual(['first message', 'first message', 'second message'])
    expect(beforeExit.rows.map((r) => r.status)).toEqual(['processing', 'processing'])
    expect(beforeExit.delivered).toEqual([])
    expect(l.sends.filter((s) => s.pid === 12346).map((s) => s.message)).toEqual(['first message', 'second message'])
    expect(delivered).toEqual([[rowA.id], [rowB.id]])
    l.runner.destroyAndKill()
  }, 30_000)

  it('tracked: not reported at its write; delivered once, when the next process gets it', async () => {
    const { l, rowA, rowB, beforeExit } = await secondLineAroundACut({ tracked: true, during: true })
    expect(beforeExit.rows.map((r) => r.status)).toEqual(['processing', 'processing'])
    expect(beforeExit.delivered).toEqual([])
    expect(l.sends.filter((s) => s.pid === 12346).map((s) => s.message)).toEqual(['first message', 'second message'])
    expect(delivered).toEqual([[rowA.id], [rowB.id]])
    l.runner.destroyAndKill()
  }, 30_000)

  it('control (probe PG2c): the second line handed over after the cut answer ends the same way', async () => {
    const { l, rowA, rowB, beforeExit } = await secondLineAroundACut({ tracked: false, during: false })
    expect(beforeExit.rows.map((r) => r.status)).toEqual(['processing', 'processing'])
    expect(beforeExit.delivered).toEqual([])
    expect(l.sends.filter((s) => s.pid === 12346).map((s) => s.message)).toEqual(['first message', 'second message'])
    expect(delivered).toEqual([[rowA.id], [rowB.id]])
    l.runner.destroyAndKill()
  }, 30_000)
})

/**
 * The first line's write dies with the daemon; while its confirm is out the second
 * line is handed over, untracked, and waits behind it. `frame`: the CLI names the
 * first line `started` meanwhile (so it reports its queue). `bReply`: the daemon's
 * answer to the second line's write.
 */
async function waitedLine(o: { frame: boolean; bReply?: Reply }) {
  const l = liveSession({ tracked: false })
  let answerConfirm!: (r: Reply) => void
  l.plan.push(async () => new Error('connection closed'))
  l.plan.push(() => new Promise<Reply>((resolve) => { answerConfirm = resolve }))
  if (o.bReply) { const b = o.bReply; l.plan.push(async () => b) }
  await enqueueMessage(SID, 'first message')
  const first = l.internals.processNext(SID)
  await vi.waitFor(() => expect(l.sends).toHaveLength(2), { timeout: 10_000 })
  await enqueueMessage(SID, 'second message')
  // Read while both rows are queued (a row that leaves on its write is gone later).
  const ids = new Map((await getQueue(SID)).map((m) => [m.message, m.id]))
  const second = l.internals.injectMidTurn(SID)
  await vi.waitFor(() => expect(held.length).toBeGreaterThan(0), { timeout: 10_000 })
  if (o.frame) l.lifecycle(l.sends[0].uuid!, 'started')
  answerConfirm({ ok: true })
  await first
  await second
  await settle()
  return { l, idA: ids.get('first message')!, idB: ids.get('second message')! }
}

/** The process exits on nothing it took; the next one (12346) gets what is pending. */
async function exitAndRespawn(l: ReturnType<typeof liveSession>, pending: number) {
  l.cliExits()
  await vi.waitFor(async () => expect((await rows()).map((r) => r.status)).toEqual(Array(pending).fill('pending')), { timeout: 10_000 })
  l.respawn(12346)
  await l.internals.processNext(SID)
  await vi.waitFor(() => expect(l.sends.filter((s) => s.pid === 12346)).toHaveLength(pending), { timeout: 10_000 })
  await settle()
}

describe('a line that waited behind an unanswered one while the CLI showed it reports its queue (r6 gate M1, the rule)', () => {
  it('its rows wait for the CLI\'s word, so a crash before the CLI takes it hands it to the next process; told delivered once', async () => {
    const { l, idA, idB } = await waitedLine({ frame: true })
    expect(l.sends.filter((s) => s.pid === 12345).map((s) => s.message)).toEqual(['first message', 'first message', 'second message'])
    // The first line ran; the second waits for the CLI's word on it.
    await vi.waitFor(async () => expect(await rowStates()).toEqual(['second message:processing']), { timeout: 10_000 })
    await exitAndRespawn(l, 1)
    expect(l.sends.filter((s) => s.pid === 12346).map((s) => s.message)).toEqual(['second message'])
    // Told at its write, and not again when the next process gets it (r7 gate N2, g760).
    expect(delivered).toEqual([[idA], [idB]])
    l.runner.destroyAndKill()
  }, 30_000)

  it('the daemon answers that it waits in the CLI: kept for the word all the same, and the next process gets it (r7 gate N2, g752)', async () => {
    const { l, idB } = await waitedLine({ frame: true, bReply: { ok: true, duplicate: true, fate: 'waiting' } })
    await vi.waitFor(async () => expect(await rowStates()).toEqual(['second message:processing']), { timeout: 10_000 })
    await exitAndRespawn(l, 1)
    expect(l.sends.filter((s) => s.pid === 12346).map((s) => s.message)).toEqual(['second message'])
    await vi.waitFor(() => expect(deliveredIds()).toContain(idB), { timeout: 10_000 })
    await settle()
    expect(deliveredIds().filter((id) => id === idB)).toHaveLength(1)
    l.runner.destroyAndKill()
  }, 30_000)

  it('control: a CLI that showed no lifecycle meanwhile keeps the old rule, the line leaves on its write, told once (r7 gate N2, g753)', async () => {
    const { l, idA, idB } = await waitedLine({ frame: false })
    await vi.waitFor(async () => expect(await rows()).toEqual([]), { timeout: 10_000 })
    expect(delivered).toEqual([[idA], [idB]])
    l.runner.destroyAndKill()
  }, 30_000)
})
