/**
 * The exit of a CLI a person's Stop ended tells no one it failed: no "Session Error" card, and the
 * task stays where it was (not moved to Needs you); the runner still ends the turn with it and hands
 * the queue on (src/providers/claude-code-session.ts sayExitTurnEnd, judged by personEndOutlives, the
 * same judgment the exit's writes keep the person's end by).
 *
 * The case: a Stop the host did not confirm at once (pending, so the teardown mark is undone), then
 * the CLI's exit reported as a death the daemon did not count as that stop, before or after the
 * Stop is confirmed on a resend. With the current daemon that is a CLI that died with its host while
 * the Stop waited for its next try, a daemon that refused before it signalled, an older daemon, or an
 * exit with no code. The exit of a CLI the daemon's own stop ended comes as code 0 (daemon-core.ts
 * reapSession) and takes the quiet exit path, never this one. The mock daemon's exit here carries
 * no code (read as 1), and stands for a death the daemon did not count as the stop. Before: that
 * exit was a plain session:error, so the server raised a card (web/server.ts) and moved the task to
 * NEED_ACTION.
 *
 * Pushes are not checked here: no producer on a running server sends session:error to the push
 * sender (core/push-notification.ts header, tests/core/push-producer-ratchet.test.ts), so a count of
 * none is the same before and after the change and tells nothing. The push sender's own skip of a
 * person's end is pinned where it is fed directly (tests/core/push-notification-lane.test.ts). The
 * fake APNs channel only keeps a real push from going out.
 *
 * Real: the server and its session:error handlers, the push sender, the tracker and task store, the
 * singleton runner, terminateSession and the stop coordinator, a ClaudeCodeSession attached over a
 * real RemoteSessionManager and DaemonConnection to a mock daemon, the daemon's exit event.
 * Stood in: the mock daemon (a first stop answered with an error, a later stop of a session it holds
 * no process for answered stopped, an exit with no code), APNs (a fake channel), the
 * pooled connection lookup (the attached session's own link), processNext (recorded).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('person-stop-exit-notice-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/session-manager.js')>()),
  ensureLocalDaemon: async () => {},
}))
/** A fake APNs channel: nothing is sent. */
const sendApns = vi.hoisted(() => vi.fn(async (targets: unknown[]) => ({ attempted: true, sent: targets.length, failed: 0, deadTokens: [] as string[] })))
vi.mock('../../src/core/push/apns.js', () => ({
  sendApns,
  apnsStatus: vi.fn(async () => ({ configured: true, environment: 'production', topic: 'test' })),
}))

import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import * as tracker from '../../src/core/session-tracker.js'
import { addTask, getTask, linkSessionSlot, updateTaskRaw } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { listNotifications } from '../../src/core/notifications/store.js'
import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import * as daemonConnections from '../../src/providers/daemon-connection.js'
import { terminateSession } from '../../src/core/sessions/session-lifecycle.js'
import { sessionStops } from '../../src/core/sessions/session-stop.js'
import { endedByPerson } from '../../src/core/sessions/ended-since.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

/** A process known to have exited (a child this file ran to its end): no live process shares its pid. */
function exitedPid(): number {
  const child = spawnSync('true')
  if (typeof child.pid !== 'number' || child.status !== 0) throw new Error('could not run a short-lived child for its pid')
  return child.pid
}
const PID = exitedPid()
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

interface Attached {
  _active: boolean
  _expectedTeardown: boolean
  _processStatus: string
  _statusCommit: Promise<void>
  _spawnedAtMs: number
  _initSeenThisProcess: boolean
  _transportGeneration: number
  resultEmitted: boolean
  pid: number | null
  _transport: { liveConnection: daemonConnections.DaemonConnection | null }
  _clearAllPermissionReEmitTimers(): void
  detach(): void
}

let server: HttpServer
let daemon: MockDaemon
let attached: ClaudeCodeSession | null = null
let handedOn: ReturnType<typeof vi.fn>
let said: BusEvent[] = []
/** The session ids of each session:ended the server's session:error handler said. */
let ended: string[] = []
let caseNo = 0

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  daemon = await createMockDaemon()
  server = await startServer({ port: 0, dev: true })
  await sessionRunner.startupRecoveryDone
  // One phone, registered with no device name (no pairing to judge: push/paired-rows.ts).
  await updateConfig({ push_tokens: [{ token: 'a'.repeat(64), platform: 'ios' }] } as never)
})

afterAll(async () => {
  await stopServer()
  await daemon.stop().catch(() => {})
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

beforeEach(() => {
  said = []
  ended = []
  bus.subscribe('person-stop-exit-said', (e) => {
    if (e.name === EventNames.SESSION_ERROR) said.push(e)
    if (e.name === EventNames.SESSION_ENDED && e.source === 'session-error') ended.push(String((e.data as { sessionId?: string }).sessionId))
  }, { global: true, interest: [EventNames.SESSION_ERROR, EventNames.SESSION_ENDED] })
  handedOn = vi.fn(async () => {})
  vi.spyOn(sessionRunner as unknown as { processNext(sid: string): Promise<void> }, 'processNext').mockImplementation(handedOn as never)
})

afterEach(async () => {
  bus.unsubscribe('person-stop-exit-said')
  if (attached) {
    const a = attached as unknown as Attached
    a.detach()
    a._clearAllPermissionReEmitTimers()
    ;(sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.delete(attached.taskId)
    attached = null
  }
  await endKeptWork()
  vi.restoreAllMocks()
})

interface Case {
  sid: string
  taskId: string
  a: Attached
  conn: daemonConnections.DaemonConnection
  /** On the next stop of this session the CLI's exit comes before the answer, a death the host did not count as that stop. */
  exitFirst: boolean
}

/** A task working (IN_PROGRESS) on a session whose CLI runs, attached over the mock daemon and held by the runner. */
async function cliRuns(): Promise<Case> {
  caseNo++
  const sid = `7c000000-0000-4000-8000-${String(caseNo).padStart(12, '0')}`
  const taskId = (await addTask({ title: `Mend the orchard fence (${caseNo})`, project: 'proj' })).task.id
  await tracker.createSessionRecord(sid, taskId, 'proj', '/repo/walnut', { initialProcessStatus: 'running', pid: PID })
  await updateTaskRaw(taskId, { session_id: sid, phase: 'IN_PROGRESS' }, { source: 'test' })
  await linkSessionSlot(taskId, sid, 'exec')
  daemon.seedSession(sid, { alive: true, pid: PID })
  const record = (await tracker.getSessionByClaudeId(sid))!
  attached = await ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
  ;(sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.set(taskId, attached)
  expect(sessionRunner.findSessionByClaudeId(sid)).toBe(attached)
  const a = attached as unknown as Attached
  const conn = a._transport.liveConnection!
  expect(conn.connected).toBe(true)
  const c: Case = { sid, taskId, a, conn, exitFirst: false }
  // The stop goes over the attached session's own link (the pool's '__local__' connection).
  vi.spyOn(daemonConnections, 'getConnectedDaemonConnection').mockImplementation((host) => (host === '__local__' ? conn : null))
  const send = conn.send.bind(conn)
  vi.spyOn(conn, 'send').mockImplementation((async (cmd: string, payload: Record<string, unknown>, timeoutMs?: number) => {
    if (cmd === 'stop' && payload.sid === sid && c.exitFirst) {
      c.exitFirst = false
      daemon.emitEvent('exit', { sid })
      await vi.waitFor(() => expect(a.resultEmitted).toBe(true), { timeout: loadScaled(5_000), interval: 5 })
    }
    return send(cmd, payload, timeoutMs)
  }) as never)
  await settled(a)
  expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  return c
}

/** Every write the session set off, settled. */
async function settled(a: Attached): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await a._statusCommit
    await endKeptWork()
  }
}

/** A person's Stop the host does not confirm at once: it stays pending, and the teardown mark is undone. */
async function stopLeftPending(c: Case): Promise<void> {
  daemon.refuseNextCommand('stop', 'stop: process did not exit after SIGTERM')
  expect(await terminateSession(c.sid, { by: 'human', why: 'asked' })).toMatchObject({ status: 'pending', stopRequest: { state: 'pending' } })
  expect(c.a._expectedTeardown).toBe(false)
}

/** The resend's stop: the CLI's exit comes first (a death the host did not count as this stop), then the stop is answered stopped. */
function exitBeforeStopAnswer(c: Case): void { c.exitFirst = true }

/**
 * What the user is told of `c` once its `turnEnds` turn ends are said and handled: the error cards
 * and whether the task moved to Needs you. Each session:error is handed on by the runner
 * (processNext) and handled by the server, whose handler ends every path it takes here with
 * session:ended (web/server.ts) once its card and phase move are written.
 */
async function told(c: Case, turnEnds: number): Promise<{ cards: number; needsYou: boolean }> {
  await vi.waitFor(() => {
    expect(saidFor(c)).toHaveLength(turnEnds)
    expect(handedOn.mock.calls.filter(([sid]) => sid === c.sid)).toHaveLength(turnEnds)
    expect(ended.filter((sid) => sid === c.sid)).toHaveLength(turnEnds)
  }, { timeout: loadScaled(5_000), interval: 10 })
  await settled(c.a)
  // The session's error card (server.ts publishSessionErrorNotification: an operation error naming
  // the session; its title is the humanized one), counted with its folded repeats.
  const cards = (await listNotifications()).feed
    .filter((n) => n.kind === 'operation-error' && n.sessionId === c.sid)
    .reduce((sum, n) => sum + ((n as { count?: number }).count ?? 1), 0)
  return { cards, needsYou: (await getTask(c.taskId)).phase === 'NEED_ACTION' }
}

/** The stop coordinator's armed tries, by session. */
const retriesOf = () => (sessionStops as unknown as { retries: Map<string, unknown> }).retries

const saidFor = (c: Case) => said.filter((e) => (e.data as { sessionId?: string }).sessionId === c.sid).map((e) => e.data as Record<string, unknown>)

describe('the exit of a CLI a person\'s Stop ended', () => {
  it('Stop pending, then the exit, then the confirm: no card, no Needs you; the turn still ends and the queue goes on', async () => {
    const c = await cliRuns()
    await stopLeftPending(c)
    exitBeforeStopAnswer(c)
    await sessionStops.flush('__local__')

    expect(await told(c, 1)).toEqual({ cards: 0, needsYou: false })
    expect(saidFor(c)).toEqual([expect.objectContaining({ endedByPerson: true })])
    const row = await tracker.getSessionByClaudeId(c.sid)
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user', stopRequest: { state: 'confirmed' } })
    expect(endedByPerson(row!)).toBe(true)
  })

  it('Stop pending, then the confirm, then the exit: no card, no Needs you; the row keeps the person\'s stop', async () => {
    const c = await cliRuns()
    await stopLeftPending(c)
    await sessionStops.flush('__local__')
    const stopped = await tracker.getSessionByClaudeId(c.sid)
    expect(stopped).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user', stopRequest: { state: 'confirmed' } })
    // The CLI's pid written again off its stream after the Stop (a write with no status): the exit clears it.
    await tracker.updateSessionRecord(c.sid, { pid: PID })

    // The daemon's exit message carries no code: read as 1, a failure with no teardown mark.
    daemon.emitEvent('exit', { sid: c.sid })

    expect(await told(c, 1)).toEqual({ cards: 0, needsYou: false })
    expect(saidFor(c)).toEqual([expect.objectContaining({ error: 'Session process exited with code 1', endedByPerson: true })])
    const row = await tracker.getSessionByClaudeId(c.sid)
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(row?.errorMessage).toBeUndefined()
    expect(row?.pid).toBeUndefined()
    expect(row?.last_status_change).toBe(stopped?.last_status_change)
    expect(row?.status_history).toEqual(stopped?.status_history)
  })

  it('the exit, then a Stop, then its confirm: the CLI died before the Stop, so one card and Needs you', async () => {
    const c = await cliRuns()
    daemon.emitEvent('exit', { sid: c.sid })
    expect(await told(c, 1)).toEqual({ cards: 1, needsYou: true })
    expect(saidFor(c)).toEqual([expect.not.objectContaining({ endedByPerson: expect.anything() })])

    // The Stop after it: the host holds no process and answers stopped; nothing more is told.
    expect(await terminateSession(c.sid, { by: 'human', why: 'asked' })).toMatchObject({ stopRequest: { state: 'confirmed' } })
    await settled(c.a)
    expect(await told(c, 1)).toEqual({ cards: 1, needsYou: true })
    expect(saidFor(c)).toHaveLength(1)
  })

  it('a Stop, then a resume whose new process fails to start: that failure is told (card, Needs you)', async () => {
    const c = await cliRuns()
    await stopLeftPending(c)
    await sessionStops.flush('__local__')
    expect(endedByPerson((await tracker.getSessionByClaudeId(c.sid))!)).toBe(true)
    // Past the person's move: a process spawned now is new work they started.
    const move = Date.parse((await tracker.getSessionByClaudeId(c.sid))!.status_history![0]!.timestamp)
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(move), { timeout: 1_000, interval: 1 })
    // The resume: a new process of this object. It dies before its init line could move the row,
    // which still reads the person's end: only when it was spawned tells it apart.
    c.a._spawnedAtMs = Date.now()
    c.a._transportGeneration++
    c.a._initSeenThisProcess = false
    c.a._expectedTeardown = false
    c.a.resultEmitted = false
    c.a._processStatus = 'running'
    c.a.pid = exitedPid()
    expect(endedByPerson((await tracker.getSessionByClaudeId(c.sid))!)).toBe(true)

    // It exits before its init line, saying why: a startup failure.
    daemon.emitEvent('exit', { sid: c.sid, code: 1, stderr: 'Error: the settings file could not be read' })
    expect(await told(c, 1)).toEqual({ cards: 1, needsYou: true })
    expect(saidFor(c)).toEqual([expect.not.objectContaining({ endedByPerson: expect.anything() })])
    expect(String(saidFor(c)[0]!.error)).toContain('could not start')
  })

  it('an ordinary crash with no Stop: one card and Needs you, as before', async () => {
    const c = await cliRuns()
    daemon.emitEvent('exit', { sid: c.sid, code: 1 })
    expect(await told(c, 1)).toEqual({ cards: 1, needsYou: true })
    expect(saidFor(c)).toEqual([expect.not.objectContaining({ endedByPerson: expect.anything() })])
    expect((await tracker.getSessionByClaudeId(c.sid))?.process_status).toBe('error')
  })
})

/**
 * Random orders of a person's Stop (answered at once, after which terminate lets go of the session
 * object, or left pending and answered on a resend), the CLI's exit (on its own, or with the resend's stop before its
 * answer; never one the daemon counted as the stop) and a resume (a new process). Each case draws from a seed: a fixed set, and one more from
 * WALNUT_TEST_SEED when it is set (its name does not change with it; the seed is in every message, to
 * replay it). Observed after every event, against the model: the error cards, whether the
 * task moved to Needs you, and the turn ends said (each one handed on), with whether each said a
 * person's end. The model: an exit is told unless the person's end is of that process (their Stop
 * answered before it, or by the try that ended it); the exit of a process whose Stop was answered at
 * once reaches no object (it says nothing). A told exit raises the session's one card (a repeat within the absorber's
 * minute folds into nothing: server.ts publishErrorNotification) and moves the task to Needs you.
 * A Stop still pending when the order ends is withdrawn by the case itself, so no retry of it is left.
 */
describe('a process found dead with no exit code (its host restarted under it)', () => {
  /** The exit found by a write to the dead process, `lossAt` = when restart recovery noted a death of this session. */
  async function foundDead(lossAt: (spawnedAt: number) => number | null): Promise<{ cards: number }> {
    const c = await cliRuns()
    const spawnedAt = Date.now() - 60_000
    c.a._spawnedAtMs = spawnedAt
    const at = lossAt(spawnedAt)
    if (at !== null) await tracker.updateSessionRecord(c.sid, { restartLoss: { at: new Date(at).toISOString(), cause: 'host_restart', lost: ['turn'], state: 'skipped', verdict: 'handed_back' } })
    daemon.emitEvent('exit', { sid: c.sid, code: -1 })
    return told(c, 1)
  }

  // 2026-12-23: three restarts of one host gave three cards for deaths already handed back, and a health alarm.
  it('restart recovery took that death already: no second card', async () => {
    expect(await foundDead((spawnedAt) => spawnedAt + 30_000)).toMatchObject({ cards: 0 })
  })

  it('nothing took it: one card', async () => {
    expect(await foundDead(() => null)).toMatchObject({ cards: 1 })
  })

  it('what it took was an older process\'s death: one card', async () => {
    expect(await foundDead((spawnedAt) => spawnedAt - 1)).toMatchObject({ cards: 1 })
  })
})

describe('random orders of a person\'s Stop, its answer, the CLI\'s exit and a resume', () => {
  type Ev = 'stop' | 'confirm' | 'exit' | 'resume'
  const EVENTS: Ev[] = ['stop', 'confirm', 'exit', 'resume']
  /**
   * Fixed seeds drawn so every order of interest comes up: an exit that comes with the resend's stop,
   * before its answer (6, 24, 53), the answer and then the exit (8, 40), an exit while the Stop waits
   * for its next try (5, 9), a Stop answered at once (1), and exits and resumes with no Stop (1, 6, 24).
   */
  const FIXED_SEEDS = [1, 5, 6, 8, 9, 24, 40, 53]
  const STEPS = 6
  /** mulberry32: the same seed draws the same order. */
  const draw = (seed: number) => {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const named: Array<[string, number]> = FIXED_SEEDS.map((seed, k) => [`fixed order ${k + 1}`, seed])
  if (process.env.WALNUT_TEST_SEED) named.push(['the order of WALNUT_TEST_SEED', Number(process.env.WALNUT_TEST_SEED)])

  for (const [name, seed] of named) {
    it(name, async () => {
      const rnd = draw(seed)
      const done: string[] = []
      const why = (what: string) => `seed ${seed} (WALNUT_TEST_SEED=${seed}), events ${done.join(' ')}: ${what}`
      const c = await cliRuns()
      // A Stop the order left pending: withdrawn here, so neither it nor its next try (a real timer,
      // STOP_RETRY_DELAYS_MS) outlives the case.
      onTestFinished(async () => {
        const left = (await tracker.getSessionByClaudeId(c.sid))?.stopRequest
        if (left?.state === 'pending') expect(await sessionStops.withdraw(c.sid, left.id, 'the test case ended'), why('the left Stop is withdrawn')).toBe(true)
        expect(retriesOf().has(c.sid), why('no try of a Stop is left armed')).toBe(false)
      })
      let alive = true
      /** The person's end is of the running process (their Stop was answered while it ran). */
      let personEndOfThis = false
      let marked = false
      let pending = false
      /** The model: turn ends said (each with whether it said a person's end), exits told. */
      const turnEnds: boolean[] = []
      let toldExits = 0
      const exitSays = (byPerson: boolean) => {
        if (marked) return
        turnEnds.push(byPerson)
        if (!byPerson) toldExits++
      }
      /** A Stop answered at once: terminate let go of the session object (detached), so this object hears nothing more. */
      let letGo = false
      for (let step = 0; step < STEPS; step++) {
        if (letGo && !alive) break
        const ev = EVENTS[Math.floor(rnd() * EVENTS.length)]!
        // An event that cannot happen now draws again: a Stop of no process or while one is pending, an
        // answer with none pending, an exit of no process, a resume of a live one or under a pending Stop;
        // once the object is let go, only its CLI's exit (which it no longer hears).
        if ((letGo && ev !== 'exit') || (ev === 'stop' && (pending || !alive)) || (ev === 'confirm' && !pending) || (ev === 'exit' && !alive) || (ev === 'resume' && (alive || pending))) { step--; continue }
        const atOnce = ev === 'stop' && rnd() < 0.5
        const exitFirst = ev === 'confirm' && alive && rnd() < 0.5
        done.push(ev === 'stop' ? (atOnce ? 'stop-answered' : 'stop-pending') : ev === 'confirm' ? (exitFirst ? 'confirm-after-exit' : 'confirm') : ev)
        if (ev === 'stop') {
          if (atOnce) {
            // Answered at once: the person's end, and the teardown mark stays.
            expect(await terminateSession(c.sid, { by: 'human', why: 'asked' }), why('a Stop answered at once')).toMatchObject({ stopRequest: { state: 'confirmed' } })
            expect(c.a._expectedTeardown, why('a Stop answered at once leaves the teardown mark')).toBe(true)
            expect(c.a._active, why('a Stop answered at once lets go of the session object (detached)')).toBe(false)
            personEndOfThis = true
            marked = true
            letGo = true
          } else {
            daemon.refuseNextCommand('stop', 'stop: process did not exit after SIGTERM')
            expect(await terminateSession(c.sid, { by: 'human', why: 'asked' }), why('a Stop left pending')).toMatchObject({ stopRequest: { state: 'pending' } })
            pending = true
            marked = false
          }
        } else if (ev === 'confirm') {
          if (exitFirst) exitBeforeStopAnswer(c)
          await sessionStops.flush('__local__')
          pending = false
          expect(endedByPerson((await tracker.getSessionByClaudeId(c.sid))!), why('the answer is a person\'s end')).toBe(true)
          if (exitFirst) {
            alive = false
            exitSays(true)
          } else if (alive) personEndOfThis = true
        } else if (ev === 'exit') {
          daemon.emitEvent('exit', { sid: c.sid })
          alive = false
          exitSays(personEndOfThis)
          marked = false
        } else {
          const move = Date.parse((await tracker.getSessionByClaudeId(c.sid))?.status_history?.[0]?.timestamp ?? '')
          if (Number.isFinite(move)) await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(move), { timeout: 1_000, interval: 1 })
          const pid = exitedPid()
          c.a._spawnedAtMs = Date.now()
          c.a._transportGeneration++
          c.a._initSeenThisProcess = true
          c.a._expectedTeardown = false
          c.a.resultEmitted = false
          c.a._processStatus = 'running'
          c.a.pid = pid
          await tracker.updateSessionRecord(c.sid, { process_status: 'running', pid })
          alive = true
          personEndOfThis = false
          marked = false
        }
        const seen = await told(c, turnEnds.length)
        expect(seen, why('cards and Needs you')).toEqual({ cards: toldExits > 0 ? 1 : 0, needsYou: toldExits > 0 })
        expect(saidFor(c).map((d) => d.endedByPerson === true), why('each turn end says whether a person ended it')).toEqual(turnEnds)
      }
    })
  }
})
