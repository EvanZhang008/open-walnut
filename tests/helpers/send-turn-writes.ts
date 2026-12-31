/**
 * The server, socket and row-write recorders of the send and turn write tests
 * (tests/e2e/send-turn-session-writes.test.ts, tests/e2e/send-turn-write-races.test.ts).
 *
 * What's real: server, WebSocket RPC (session:start, session:send), hints, event bus, session
 * runner, session store. What's mocked: the daemon (MockDaemon) and the CLI (mock-claude.mjs:
 * snapshot-clean-turn, snapshot-long-turn, snapshot-error-turn and compaction-test, a CLI that
 * stays alive between turns, as the real one does). The test file mocks src/constants.js itself
 * (createMockConstants), before this module's imports run.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'
import { WALNUT_HOME } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { setSnapshotModeForTests } from '../../src/core/session-snapshot-gate.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from './mock-daemon.js'
import { waitForWsEvent } from './ws-event-wait.js'
import { settleBackgroundWork } from './background-work.js'

let port = 0
const sockets: WebSocket[] = []
const watchers: string[] = []

export const GATES = (): string => path.join(WALNUT_HOME, 'turn-gates')

/** One server and mock daemon for the file, with a task per id in `tasks`. */
export function useSendTurnServer(tasks: readonly string[]): void {
  let server: HttpServer
  let daemon: MockDaemon | undefined
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    daemon = await createMockDaemon()
    sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
    const tasksDir = path.join(WALNUT_HOME, 'tasks')
    await fs.mkdir(tasksDir, { recursive: true })
    await fs.mkdir(GATES(), { recursive: true })
    const now = new Date().toISOString()
    await fs.writeFile(path.join(tasksDir, 'tasks.json'), JSON.stringify({
      version: 1,
      tasks: tasks.map((id) => ({
        id, title: `Session writes of one send (${id})`, status: 'todo', priority: 'none',
        category: 'Work', project: 'Walnut', session_ids: [], active_session_ids: [],
        created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [],
      })),
    }))
    server = await startServer({ port: 0, dev: true })
    const addr = server.address()
    port = typeof addr === 'object' && addr ? addr.port : 0
  })

  afterAll(async () => {
    setSnapshotModeForTests(null)
    sessionRunner.setTestDaemonUrl(undefined)
    await stopServer()
    await daemon?.stop()
    daemon = undefined
    await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    for (const ws of sockets.splice(0)) ws.close()
    for (const name of watchers.splice(0)) bus.unsubscribe(name)
  })
}

interface WsFrame { type: string; id?: string; name?: string; data?: Record<string, unknown> }

export async function connectWs(): Promise<WebSocket> {
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://localhost:${port}/ws`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
  sockets.push(ws)
  return ws
}

export function sendWsRpc(ws: WebSocket, method: string, payload: unknown): Promise<WsFrame> {
  return new Promise((resolve, reject) => {
    const id = `rpc-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 10_000)
    const handler = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(raw.toString()) as WsFrame
      if (frame.type === 'res' && frame.id === id) {
        clearTimeout(timer)
        ws.off('message', handler)
        resolve(frame)
      }
    }
    ws.on('message', handler)
    ws.send(JSON.stringify({ type: 'req', id, method, payload }))
  })
}

/** Subscribe a test watcher on the bus, removed after the test. */
export function watchBus(name: string, interest: string, handler: (data: Record<string, unknown>, source: string) => void): void {
  watchers.push(name)
  bus.subscribe(name, (event) => {
    if (event.name === interest) handler(event.data as Record<string, unknown>, event.source)
  }, { global: true, interest: [interest] })
}

/** One write of the session's row: the tracker function and the fields its patch names. `ofRow`:
 *  a conditional write whose patch is a function of the row (recorded once the store called it). */
export interface RowWrite { fn: string; fields: string; patch: Record<string, unknown>; done: Promise<unknown>; ofRow?: true }

const WRITERS = ['updateSessionRecord', 'updateSessionRecordConditionally', 'createSessionRecord', 'batchUpdateSessionRecords', 'renameSessionId'] as const

/**
 * Record every write section of `sid`'s row from now on: each call of a tracker function that
 * takes the store's write lock for it (an update, a conditional update, a create that finds the
 * row, a batch, a rename), calling through to the real store. `sections` keeps the label of every
 * write section the store ran for those calls (session-db.ts transactionWhenFree): another row's
 * background write meanwhile (a later promptCache, a liveness check of an earlier test's session)
 * is not this session's. A conditional update whose patch is a function of the row (the init's
 * status commit, which leaves a row another writer ended since: core/sessions/ended-since.ts) is
 * recorded with the patch that function returns, once the store called it under the lock.
 */
export function recordRowWrites(sid: string): { writes: RowWrite[]; sections: string[] } {
  const writes: RowWrite[] = []
  const ofThisRow = new AsyncLocalStorage<true>()
  for (const fn of WRITERS) {
    const real = tracker[fn] as (...args: unknown[]) => Promise<unknown>
    vi.spyOn(tracker, fn).mockImplementation(((...args: unknown[]) => {
      const ids = fn === 'batchUpdateSessionRecords' ? args[0] as string[] : [args[0]]
      const mine = ids.includes(sid)
      const ofRow = mine && fn === 'updateSessionRecordConditionally' && typeof args[1] === 'function' ? args[1] as (row: unknown) => Record<string, unknown> : null
      let entry: RowWrite | undefined
      const callArgs = ofRow
        ? [args[0], (row: unknown) => {
          const patch = ofRow(row)
          if (entry) Object.assign(entry, { fields: Object.keys(patch).sort().join(','), patch: { ...patch } })
          return patch
        }, ...args.slice(2)]
        : args
      const done = mine ? ofThisRow.run(true, () => real(...callArgs)) : real(...callArgs)
      if (mine) {
        // A copy: a conditional write's predicate may still take fields out of the patch it got.
        const patch = { ...(fn === 'createSessionRecord' || fn === 'renameSessionId' || ofRow ? {} : args[1] ?? {}) } as Record<string, unknown>
        entry = { fn, fields: Object.keys(patch).sort().join(','), patch, done: done.catch(() => {}), ...(ofRow ? { ofRow: true as const } : {}) }
        writes.push(entry)
      }
      return done
    }) as never)
  }
  const sections: string[] = []
  const section = sessionDb.transactionWhenFree
  vi.spyOn(sessionDb, 'transactionWhenFree').mockImplementation(((label: string, ...rest: unknown[]) => {
    if (ofThisRow.getStore()) sections.push(label)
    return (section as (...a: unknown[]) => unknown)(label, ...rest)
  }) as never)
  return { writes, sections }
}

export const listOf = (writes: RowWrite[]): string[] => writes.map((w) => `${w.fn}(${w.fields})`)

/** The session's status events from now on, with their phase. */
export function recordStatusEvents(sid: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  watchBus(`test-status-${sid}-${Math.random().toString(36).slice(2)}`, EventNames.SESSION_STATUS_CHANGED, (d, source) => {
    if (d.sessionId === sid) {
      events.push({ phase: d.phase, source, process_status: d.process_status, activity: d.activity ?? null, errorMessage: d.errorMessage ?? null })
    }
  })
  return events
}

/** The session's turn-end status events (phase NEED_ACTION) from now on. */
export function recordNeedActionEvents(sid: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  watchBus(`test-need-action-${sid}`, EventNames.SESSION_STATUS_CHANGED, (d, source) => {
    if (d.sessionId === sid && d.phase === 'NEED_ACTION') {
      events.push({ source, process_status: d.process_status, activity: d.activity ?? null, errorMessage: d.errorMessage ?? null })
    }
  })
  return events
}

/** Start a session on `taskId` and wait until its first turn ended and its writes settled. */
export async function startedSession(ws: WebSocket, taskId: string): Promise<string> {
  const first = waitForWsEvent(ws, 'session:result', { taskId, resultIncludes: 'first answer' })
  await sendWsRpc(ws, 'session:start', { taskId, message: 'snapshot-clean-turn:first answer', project: 'Walnut' })
  const sessionId = ((await first).data as { sessionId: string }).sessionId
  expect(sessionId).toBeTruthy()
  await idle(sessionId)
  return sessionId
}

export async function idle(sessionId: string, status: 'idle' | 'error' = 'idle'): Promise<void> {
  await vi.waitFor(() => {
    expect(sessionRunner.findSessionByClaudeId(sessionId)?.processStatus).toBe(status)
  }, { timeout: 10_000, interval: 20 })
  await settleBackgroundWork()
}

/** Send `message`; with `beforeEnd`, the turn (a gated one) ends once it returned. */
export async function sendAndTurn(ws: WebSocket, sessionId: string, message: string, opts: { gate?: string; beforeEnd?: () => Promise<void>; status?: 'idle' | 'error' } = {}): Promise<void> {
  const answered = waitForWsEvent(ws, 'session:result', { sessionId })
  const res = await sendWsRpc(ws, 'session:send', { sessionId, message })
  expect((res as unknown as { ok?: boolean }).ok).toBe(true)
  if (opts.gate) {
    // The turn runs until its gate opens: everything the send started has landed first.
    await vi.waitFor(() => expect(sessionRunner.findSessionByClaudeId(sessionId)?.processStatus).toBe('running'), { timeout: 10_000, interval: 20 })
    await settleBackgroundWork()
    await opts.beforeEnd?.()
    await fs.writeFile(opts.gate, '')
  }
  await answered
  await idle(sessionId, opts.status)
}

export const gated = (name: string): { gate: string; message: string } => {
  const gate = path.join(GATES(), name)
  return { gate, message: `snapshot-long-turn:30000 until:${gate}` }
}

/** The fields of the turn-end status commit's write (emitStatusChanged, un-stamped). */
export const STATUS_COMMIT_FIELDS = 'activity,errorMessage,mode,modeFromLaunch,planCompleted,process_status'
/** The send's own status commit: running, un-stamped, with the send's output file. */
export const isSendCommit = (w: { patch: Record<string, unknown> }): boolean => 'mode' in w.patch && 'outputFile' in w.patch && w.patch.process_status === 'running' && !('status_reason' in w.patch)
/** The turn's init status commit: each turn opens with its own init (Claude Code prints one per
 *  line it runs), whose handler saves the record and model, then commits IN_PROGRESS with the status
 *  the session has by then. In a gated turn that is 'running'; the send's commit names its output file.
 *  It is a conditional write judged on the row (it leaves a row another writer ended since the init
 *  line: core/sessions/ended-since.ts), or a plain one when the init had no row to judge by. */
export const isInitCommit = (w: { fn?: string; patch: Record<string, unknown>; ofRow?: true }): boolean => ((w.fn ?? 'updateSessionRecord') === 'updateSessionRecord' || (w.fn === 'updateSessionRecordConditionally' && w.ofRow === true))
  && Object.keys(w.patch).sort().join(',') === STATUS_COMMIT_FIELDS && w.patch.process_status === 'running'
export const isStatusCommit = (w: RowWrite, status: string): boolean => w.fields.startsWith('activity,errorMessage,mode,') && !w.fields.includes('status_reason') && w.patch.process_status === status
