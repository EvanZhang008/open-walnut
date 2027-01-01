/**
 * The runner probe harness (runner-gate-probes.test.ts, runner-gate-r3-probes.test.ts).
 *
 * Real: SessionRunner, ClaudeCodeSession, the disk queue, line-consumption.
 * Faked: the transport (a script decides each write). No process is spawned: a
 * resume is recorded (session.send is replaced), never run. The importing test
 * file mocks src/constants.js before anything here loads.
 */
import { vi } from 'vitest'
import fs from 'node:fs/promises'
import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { closeDb as closeTaskDb } from '../../src/core/task-db.js'
import { addTasksBulk, _resetForTesting as resetTaskStore } from '../../src/core/task-manager.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { getQueue, resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { _settleRecentTouchesForTesting } from '../../src/core/recent-task-touch.js'
import { endStallTimers, trackSession } from './runner-quiet.js'
import { settleBackgroundWork } from './background-work.js'
import { _resetOwedRowsForTesting } from '../../src/core/session-channel/answered-rows.js'

export const SID = '30000000-0000-4000-8000-0000000000a1'

export interface Write { message: string; uuid?: string; dedupe?: boolean; at: number }
export type Script = (message: string, o: { uuid?: string; dedupe?: boolean; onFate?: (f: { fate: string; state?: string }) => void }) => Promise<boolean>

export const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms))

/**
 * Every runner a harness made, destroyed by probeTeardown: a runner's timers (a turn's 60 s
 * activeProcessing safety timeout, a held send's retry) are its own, so one made by an earlier test
 * fired inside a later one and ran processNext on that test's store: a read of the hand-over marks
 * on the loop, the stores opened again after their folder went, rows of the earlier test written
 * into the next (2026-12-15, host-resume.test.ts S-B N1 in a batch of 62 files, load 163).
 */
const runners: SessionRunner[] = []

export function harness(opts: { transport?: unknown; script?: Script; running?: boolean; sid?: string; task?: string; lifecycle?: boolean } = {}) {
  const sid = opts.sid ?? SID
  const task = opts.task ?? 'gate-task'
  const writes: Write[] = []
  const t0 = Date.now()
  const stop = vi.fn(async () => {})
  const fake = {
    writeMessage: async (message: string, o: { uuid?: string; dedupe?: boolean; onDispatch?: () => void; onFate?: (f: { fate: string; state?: string }) => void }) => {
      o?.onDispatch?.()
      writes.push({ message, uuid: o?.uuid, dedupe: o?.dedupe, at: Date.now() - t0 })
      return opts.script ? opts.script(message, o) : true
    },
    writeRaw: () => true,
    writeSyntheticUserEvent: () => {},
    deletePipe: () => {},
    stopTail: () => {},
    flushTail: () => {},
    kill: () => {},
    interrupt: async () => {},
    stop,
    hasPipe: true,
    fileSize: 0,
    pid: 12345,
  }
  const session = trackSession(new ClaudeCodeSession(task, 'test', '/bin/true'))
  const running = opts.running !== false
  Object.assign(session, {
    claudeSessionId: sid, _transport: opts.transport ?? fake, _active: true, pid: 12345,
    _processStatus: running ? 'running' : 'idle', resultEmitted: !running, _turnResultEmitted: !running,
    _sawCommandLifecycle: opts.lifecycle !== false,
  })
  // A resume would spawn a process: record it (and its settle callback) instead.
  const resumes: string[] = []
  const resumeSettles: Array<(ok: boolean, err?: Error) => void> = []
  ;(session as unknown as { send: (...a: unknown[]) => void }).send = (...args: unknown[]) => {
    resumes.push(String(args[0]))
    if (typeof args[13] === 'function') resumeSettles.push(args[13] as (ok: boolean, err?: Error) => void)
  }
  const runner = new SessionRunner('/bin/true')
  runners.push(runner)
  const internals = runner as unknown as {
    sessions: Map<string, ClaudeCodeSession>
    injectMidTurn(sid: string): Promise<void>
    processNext(sid: string): Promise<void>
    redeliverPendingForHost(host: string): Promise<void>
  }
  internals.sessions.set(task, session)
  const line = (obj: unknown) => (session as unknown as { handleStreamLine(l: string): void }).handleStreamLine(JSON.stringify(obj))
  const lifecycle = (uuid: string, state: string) => line({ type: 'command_lifecycle', command_uuid: uuid, state })
  const events: Array<{ name: string; data: Record<string, unknown>; at: number }> = []
  bus.subscribe(`gate-probe-${task}`, (e) => { events.push({ name: e.name, data: e.data as Record<string, unknown>, at: Date.now() - t0 }) }, { global: true })
  return { runner, internals, session, writes, stop, lifecycle, line, events, resumes, resumeSettles, t0 }
}
export type Harness = ReturnType<typeof harness>

/** The CLI ends the running turn: the real SESSION_RESULT path of the runner runs. */
export function turnEnds(h: Harness) {
  Object.assign(h.session, { _turnResultEmitted: true, resultEmitted: true, _processStatus: 'idle' })
  bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: 'gate-task', result: 'ok', isError: false } as never, ['session-runner'], { source: 'gate-probe' })
}
export function turnStarts(h: Harness) {
  Object.assign(h.session, { _turnResultEmitted: false, resultEmitted: false, _processStatus: 'running' })
}
export function crash(h: Harness) {
  ;(h.session as unknown as { handleRemoteProcessExit(code: number, stderr?: string): void })
    .handleRemoteProcessExit(1, 'mock CLI crashed on purpose')
}

export const rows = async (sid = SID) => (await getQueue(sid)).map((m) => `${m.message}:${m.status}`)
export const named = (h: Harness, name: string, id?: string) =>
  h.events.filter((e) => e.name === name && (!id || (Array.isArray(e.data.messageIds) && (e.data.messageIds as string[]).includes(id))))

/** beforeEach: a fresh session record and empty registries. */
export async function probeSetup(): Promise<void> {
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
      id: 'gate-task', title: 'Line test task', status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none',
      project: 'testproject', source: 'local', session_ids: [], created_at: now, updated_at: now,
      description: '', summary: '', note: '',
    },
    {
      id: 'gate-task-b', title: 'Line test task', status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none',
      project: 'testproject', source: 'local', session_ids: [], created_at: now, updated_at: now,
      description: '', summary: '', note: '',
    },
  ])
  await createSessionRecord(SID, 'gate-task', 'test', WALNUT_HOME, { initialProcessStatus: 'running' })
}

/** The clock as it was before any test faked it. */
const realTimeout = globalThis.setTimeout
/** How long a send's pass of a test may still run as the test ends. One that waits for an answer no fake gives is left: it opens nothing. */
const PASS_END_MS = 2_000

/**
 * A retry's or a send's pass the test did not wait for (`processNext`, started by a timer) reads the
 * session store at each step: it ends before the store goes.
 */
async function passesEnd(): Promise<void> {
  const running = runners.flatMap((r) => [...(r as unknown as { nextRuns: Map<string, Promise<void>> }).nextRuns.values()])
  if (!running.length) return
  await Promise.race([Promise.allSettled(running), new Promise<void>((done) => { realTimeout(done, PASS_END_MS) })])
}

/** afterEach: drop everything the test left. */
export async function probeTeardown(): Promise<void> {
  // A person's queued line saves its Recent touch in the background (recent-task-touch.ts): it
  // reads the session store and writes ui-prefs.json, so it ends before the store goes.
  // A save that never ends still fails the test, after the store went (try/finally).
  // The 30 s stall diagnostic of a fake-transport session never outlives its test.
  // A host-run session's send or start does its task side after the call that started it: it
  // ends before the store goes too (background-work.ts; 2026-12-15, a send's task side opened
  // sessions.sqlite while this removed it, and the next test's setup read "disk I/O error").
  try {
    // First: no timer of a runner of this test runs on after it (see `runners`).
    // The sessions are the test's (their own stall timers end in endStallTimers): the runner lets
    // go of them first, so its destroy ends only its own timers and listeners, never a fake's link.
    try {
      await passesEnd()
      for (const r of runners.splice(0)) {
        const held = r as unknown as { sessions: Map<string, unknown>; acpSessions: Map<string, unknown>; acpAttachingSessions: Set<unknown> }
        held.sessions.clear()
        held.acpSessions.clear()
        held.acpAttachingSessions.clear()
        r.destroy()
      }
    } finally {
      endStallTimers()
      // The watch for a host-answered start's row (answered-rows.ts) checks the store on its own
      // timer, 1 s to minutes later: one left armed opened sessions.sqlite while a later test's
      // teardown removed it ("disk I/O error", host-judged-runner.test.ts in a batch of 20 files).
      _resetOwedRowsForTesting()
      await _settleRecentTouchesForTesting()
      await settleBackgroundWork()
    }
  } finally {
    bus.clear()
    resetLineConsumption()
    resetCache()
    closeDb()
    closeTaskDb()
    resetTaskStore()
    _resetSessionTrackerForTesting()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
  }
}
