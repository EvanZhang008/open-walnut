/**
 * One send and its turn write the session row as few times as the values need.
 *
 * Every session record write takes the store's write lock, a transaction and a SELECT, even
 * when it changes nothing (session-tracker.ts updateSessionRecord: its no-op guard runs inside).
 * A send and its turn wrote the row once per writer, and three of them were redundant:
 *  - the send's pid, host and output file, written on their own beside the send's 'running'
 *    status commit (now one write);
 *  - the turn's consumed watermark, cost watermark and speed, saved one after another in one
 *    synchronous stretch at its result (now one write);
 *  - the turn's NEED_ACTION status commit, which wrote the same status the runner's stamped
 *    turn-end write had just written (now skipped when the row that write left already holds
 *    its values; its event still goes out).
 * In the snapshot gate's enforce mode the runner's stamped write is dropped whole for a covered
 * session (session-snapshot-gate.ts), so there the status commit must still write. When it
 * writes, it lands after any writer that came in while the runner's write waited for the lock,
 * and must not put its older values over theirs.
 *
 * What's real: server, WebSocket RPC (session:start, session:send), hints, event bus, session
 * runner, session store. What's mocked: the daemon (MockDaemon) and the CLI (mock-claude.mjs:
 * snapshot-clean-turn, snapshot-long-turn and snapshot-error-turn, a CLI that stays alive
 * between turns, as the real one does).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { isSnapshotCovered, markSnapshotCovered, setSnapshotModeForTests } from '../../src/core/session-snapshot-gate.js'
import { log } from '../../src/logging/index.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { waitForWsEvent } from '../helpers/ws-event-wait.js'
import { settleBackgroundWork } from '../helpers/background-work.js'
import { holdWriteLock } from '../helpers/session-write-lock-holder.js'
import type { SessionRecord } from '../../src/core/types.js'

let server: HttpServer
let port: number
let daemon: MockDaemon | undefined
const sockets: WebSocket[] = []
const watchers: string[] = []

const TASKS = [
  'send-writes-shadow', 'send-writes-default', 'send-writes-enforce', 'send-writes-race', 'send-writes-race-mode',
  'send-writes-interrupt', 'send-writes-error', 'send-writes-lost', 'send-writes-next-turn', 'send-writes-race-error',
] as const
const GATES = () => path.join(WALNUT_HOME, 'turn-gates')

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
    tasks: TASKS.map((id) => ({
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

interface WsFrame { type: string; id?: string; name?: string; data?: Record<string, unknown> }

async function connectWs(): Promise<WebSocket> {
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://localhost:${port}/ws`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
  sockets.push(ws)
  return ws
}

function sendWsRpc(ws: WebSocket, method: string, payload: unknown): Promise<WsFrame> {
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
function watchBus(name: string, interest: string, handler: (data: Record<string, unknown>, source: string) => void): void {
  watchers.push(name)
  bus.subscribe(name, (event) => {
    if (event.name === interest) handler(event.data as Record<string, unknown>, event.source)
  }, { global: true, interest: [interest] })
}

/** One write of the session's row: the tracker function and the fields its patch names. */
interface RowWrite { fn: string; fields: string; patch: Record<string, unknown>; done: Promise<unknown> }

const WRITERS = ['updateSessionRecord', 'updateSessionRecordConditionally', 'createSessionRecord', 'batchUpdateSessionRecords', 'renameSessionId'] as const

/**
 * Record every write section of `sid`'s row from now on: each call of a tracker function that
 * takes the store's write lock for it (an update, a conditional update, a create that finds the
 * row, a batch, a rename), calling through to the real store. `sections` keeps the label of every
 * write section the store ran meanwhile, of any row (session-db.ts transactionWhenFree), for the log.
 */
function recordRowWrites(sid: string): { writes: RowWrite[]; sections: string[] } {
  const writes: RowWrite[] = []
  for (const fn of WRITERS) {
    const real = tracker[fn] as (...args: unknown[]) => Promise<unknown>
    vi.spyOn(tracker, fn).mockImplementation(((...args: unknown[]) => {
      const done = real(...args)
      const ids = fn === 'batchUpdateSessionRecords' ? args[0] as string[] : [args[0]]
      if (ids.includes(sid)) {
        // A copy: a conditional write's predicate may still take fields out of the patch it got.
        const patch = { ...(fn === 'createSessionRecord' || fn === 'renameSessionId' ? {} : args[1] ?? {}) } as Record<string, unknown>
        writes.push({ fn, fields: Object.keys(patch).sort().join(','), patch, done: done.catch(() => {}) })
      }
      return done
    }) as never)
  }
  const sections: string[] = []
  const section = sessionDb.transactionWhenFree
  vi.spyOn(sessionDb, 'transactionWhenFree').mockImplementation(((label: string, ...rest: unknown[]) => {
    sections.push(label)
    return (section as (...a: unknown[]) => unknown)(label, ...rest)
  }) as never)
  return { writes, sections }
}

const listOf = (writes: RowWrite[]) => writes.map((w) => `${w.fn}(${w.fields})`)

/** The session's turn-end status events (phase NEED_ACTION) from now on. */
function recordNeedActionEvents(sid: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  watchBus(`test-need-action-${sid}`, EventNames.SESSION_STATUS_CHANGED, (d, source) => {
    if (d.sessionId === sid && d.phase === 'NEED_ACTION') {
      events.push({ source, process_status: d.process_status, activity: d.activity ?? null, errorMessage: d.errorMessage ?? null })
    }
  })
  return events
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
/** Numbers that differ from run to run (process ids, clock readings, byte offsets). */
const VOLATILE_NUMBER = /(^pid$|Pid$|At$|Ms$|^startedAt$|^consumedOffset$|^ms$|^at$)/

/** A value with what differs from run to run (the session id, times, pids, offsets) replaced. */
function normalized(value: unknown, sid: string, key = ''): unknown {
  if (typeof value === 'string') {
    const s = value.split(sid).join('<sid>')
    return ISO_TIME.test(s) ? '<time>' : s
  }
  if (typeof value === 'number') return VOLATILE_NUMBER.test(key) ? '<n>' : value
  if (Array.isArray(value)) return value.map((v) => normalized(v, sid, key))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, normalized((value as Record<string, unknown>)[k], sid, k)]))
  }
  return value
}

/** The row's fields the send's writes and the status path write, by value (absent: '<absent>'). */
function writtenFields(row: SessionRecord): Record<string, unknown> {
  const sid = row.claudeSessionId
  return Object.fromEntries(Object.keys(TRUNK_WRITTEN).map((k) => {
    const v = (row as unknown as Record<string, unknown>)[k]
    return [k, v === undefined ? '<absent>' : normalized(v, sid, k)]
  }))
}

/** Start a session on `taskId` and wait until its first turn ended and its writes settled. */
async function startedSession(ws: WebSocket, taskId: string): Promise<string> {
  const first = waitForWsEvent(ws, 'session:result', { taskId, resultIncludes: 'first answer' })
  await sendWsRpc(ws, 'session:start', { taskId, message: 'snapshot-clean-turn:first answer', project: 'Walnut' })
  const sessionId = ((await first).data as { sessionId: string }).sessionId
  expect(sessionId).toBeTruthy()
  await idle(sessionId)
  return sessionId
}

async function idle(sessionId: string, status: 'idle' | 'error' = 'idle'): Promise<void> {
  await vi.waitFor(() => {
    expect(sessionRunner.findSessionByClaudeId(sessionId)?.processStatus).toBe(status)
  }, { timeout: 10_000, interval: 20 })
  await settleBackgroundWork()
}

/** Send `message`; with `beforeEnd`, the turn (a gated snapshot-long-turn) ends once it returned. */
async function sendAndTurn(ws: WebSocket, sessionId: string, message: string, opts: { gate?: string; beforeEnd?: () => Promise<void>; status?: 'idle' | 'error' } = {}): Promise<void> {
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

const gated = (name: string) => {
  const gate = path.join(GATES(), name)
  return { gate, message: `snapshot-long-turn:30000 until:${gate}` }
}

/** The fields of the turn-end status commit's write (emitStatusChanged, un-stamped). */
const STATUS_COMMIT_FIELDS = 'activity,errorMessage,mode,planCompleted,process_status'
/** The send's own status commit: running, un-stamped, with the send's output file. */
const isSendCommit = (w: { patch: Record<string, unknown> }) => 'mode' in w.patch && 'outputFile' in w.patch && w.patch.process_status === 'running' && !('status_reason' in w.patch)
/** The turn's init status commit: each turn opens with its own init (Claude Code prints one per
 *  line it runs), whose handler saves the record and model, then commits IN_PROGRESS with the status
 *  the session has by then. In a gated turn that is 'running'; the send's commit names its output file. */
const isInitCommit = (w: { fn?: string; patch: Record<string, unknown> }) => (w.fn ?? 'updateSessionRecord') === 'updateSessionRecord'
  && Object.keys(w.patch).sort().join(',') === STATUS_COMMIT_FIELDS && w.patch.process_status === 'running'
const isStatusCommit = (w: RowWrite, status: string) => w.fields.startsWith('activity,errorMessage,mode,') && !w.fields.includes('status_reason') && w.patch.process_status === status

describe('one send and its turn', () => {
  it('write the session row once per needed write, and store what they stored before', async () => {
    // The runner's stamped turn-end write lands (the gate in enforce mode is the next tests).
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-shadow')

    const { writes, sections } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    await sendAndTurn(ws, sessionId, 'snapshot-clean-turn:follow-up answer')
    await Promise.all(writes.map((w) => w.done))

    const row = (await tracker.getSessionByClaudeId(sessionId))!
    const live = sessionRunner.findSessionByClaudeId(sessionId)!
    console.info('row writes of one send and its turn (shadow)', JSON.stringify(listOf(writes)))
    console.info('write sections meanwhile, any row (shadow)', JSON.stringify(sections))
    console.info('written fields after the turn (shadow)', JSON.stringify(writtenFields(row)))

    // The writes, by what each writes:
    //   hint state (hint-send.ts, the send's answer waits for it),
    //   the person's input time (syncPhaseAfterSend),
    //   the send's running status with its pid, host and output file (one write),
    //   the process the line was queued in (lineQueuedPid, once per process),
    //   the turn's own init (Claude Code prints one per line it runs): its record persist (a
    //   create that finds the row), the start-refused check, the MCP mount status, the model and
    //   its IN_PROGRESS status commit (its status read once those are in: here the turn's idle),
    //   the result's watermark, cost watermark and speed (one write),
    //   the result's record persist (persistSessionRecord: a create that finds the row),
    //   the runner's stamped turn end (idle, turn_completed),
    //   the prompt cache (idle-compaction.ts) and the turn's end time (turn-ends.ts).
    // 18 before (trunk 3c0135ddb1, its mock opening each turn with an init), 14 now. Gone: the
    // pid, host and output file alone, two of the three result writes, and the turn-end status
    // commit's write of the values the runner's write had just stored.
    expect.soft(listOf(writes).sort()).toEqual(EXPECTED_WRITES_SHADOW)
    // The same, as the store's labelled write sections of the session rows (session-db.ts
    // transactionWhenFree); 'handed-sessions.in-store' is another table's.
    expect.soft(sections.filter((l) => l.startsWith('tracker.')).sort()).toEqual(EXPECTED_ROW_SECTIONS)
    // The fields these writes and the status path write, by value, as trunk stored them; the
    // rest of the row by its keys only.
    expect.soft(writtenFields(row)).toEqual(TRUNK_WRITTEN)
    expect.soft(Object.keys(row).filter((k) => (row as unknown as Record<string, unknown>)[k] !== undefined).sort()).toEqual(TRUNK_KEYS)
    // The placeholders above hide these values: they are the live session's.
    expect.soft(row.consumedOffset).toBe(live.consumedOffset)
    expect.soft(row.pid).toBe(live.processPid)
    expect.soft(row.costWatermarkPid).toBe(live.processPid)
    // The turn-end status event still goes out, once, from the runner, on the stored row.
    expect.soft(needAction).toEqual([{ source: 'session-runner', process_status: 'idle', activity: null, errorMessage: null }])
  }, 60_000)

  it('in the default mode (enforce, the session covered by its snapshots), write the row as listed', async () => {
    // The default (session-snapshot-gate.ts readModeFromEnv), named so an environment that sets another does not change it.
    setSnapshotModeForTests('enforce')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-default')
    // Covered, as a session is once a status snapshot of it was applied. The mock daemon sends
    // none for this session, so the projection writes nothing here (production adds its writes).
    expect(isSnapshotCovered(sessionId)).toBe(false)
    markSnapshotCovered(sessionId)

    const { writes, sections } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    await sendAndTurn(ws, sessionId, 'snapshot-clean-turn:follow-up answer')
    await Promise.all(writes.map((w) => w.done))
    console.info('row writes of one send and its turn (enforce)', JSON.stringify(listOf(writes)))
    console.info('write sections meanwhile, any row (enforce)', JSON.stringify(sections))

    // The gate drops the runner's stamped write and the send's status (its pid, host and output
    // file still land); the turn-end status commit writes only if the row that write left lacks
    // its values. Here it holds them (the status the gate kept is the first turn's idle, the
    // activity was never set), so the list is shadow mode's: 18 before, 14 now. A turn whose
    // activity is on the row makes the commit write (the next test).
    expect.soft(listOf(writes).sort()).toEqual(EXPECTED_WRITES_ENFORCE)
    expect.soft(sections.filter((l) => l.startsWith('tracker.')).sort()).toEqual(EXPECTED_ROW_SECTIONS)
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect.soft([row.process_status, row.activity ?? null, row.errorMessage ?? null]).toEqual(['idle', null, null])
    expect.soft(needAction).toHaveLength(1)
  }, 60_000)

  it('in enforce mode, the turn-end status commit still writes what the gate dropped', async () => {
    setSnapshotModeForTests('enforce')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-enforce')
    // Covered: a snapshot of it was applied (marked here so the test does not wait on the first one).
    markSnapshotCovered(sessionId)

    const { writes } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    const suppressed: Array<Record<string, unknown>> = []
    const note = (msg: string, data?: Record<string, unknown>) => {
      if (msg === 'legacy status write suppressed' && data?.sessionId === sessionId) suppressed.push(data)
    }
    const info = log.session.info.bind(log.session)
    vi.spyOn(log.session, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { note(msg, data); return info(msg, data) }) as never)
    vi.spyOn(log.session, 'debug').mockImplementation(((msg: string, data?: Record<string, unknown>) => { note(msg, data) }) as never)

    // A turn that shows what it does: its activity is on the row when the turn ends, as a
    // mid-turn status commit leaves it ('plan complete'). Set while the turn is held open by its
    // gate, once the send's own status commit (which writes the activity the send starts with)
    // landed ...; the turn ends only once it is in.
    const { gate, message } = gated('enforce')
    await sendAndTurn(ws, sessionId, message, {
      gate,
      beforeEnd: async () => {
        // ... and the turn's init status commit (it writes the session's activity then).
        await vi.waitFor(() => expect(writes.find(isSendCommit) && writes.find(isInitCommit)).toBeDefined(), { timeout: 10_000, interval: 5 })
        await writes.find(isSendCommit)!.done
        await writes.find(isInitCommit)!.done
        await tracker.updateSessionRecord(sessionId, { activity: 'plan complete' })
      },
    })
    await Promise.all(writes.map((w) => w.done))

    // The runner's stamped write was dropped whole by the gate ...
    expect(suppressed.some((s) => s.statusReason === 'turn_completed' && s.shape === 'category-1-pair')).toBe(true)
    // ... so the turn-end status commit wrote (its status stripped by the gate, its activity kept) ...
    const commits = writes.filter((w) => isStatusCommit(w, 'idle'))
    expect(commits).toHaveLength(1)
    expect(commits[0].fields).toBe(STATUS_COMMIT_FIELDS)
    expect(commits[0].patch.activity).toBeUndefined()
    // ... and the row no longer shows the turn's activity.
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect(row.activity ?? null).toBeNull()
    // Its event went out as before.
    expect(needAction).toHaveLength(1)
    expect(needAction[0].activity).toBeNull()
  }, 60_000)

  /**
   * The runner's stamped turn-end write waits for the store's write lock (another process holds
   * it when the turn ends); meanwhile `later` is written, and it lands right behind that write,
   * before the turn-end status commit decides (the handed-over write settles once it is in). On
   * trunk the commit's own write was queued right behind the runner's, so `later` came after it
   * and stood; the commit must not put its older values over `later`'s.
   */
  async function writeThatComesIn(taskId: string, later: Partial<SessionRecord>, opts: { enforce?: boolean; activity?: string; fails?: boolean } = {}): Promise<{ row: SessionRecord; needAction: Array<Record<string, unknown>> }> {
    setSnapshotModeForTests(opts.enforce ? 'enforce' : 'shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, taskId)
    if (opts.enforce) markSnapshotCovered(sessionId)
    // The store's whole snapshot is loaded, as on a running server (its lists read it).
    await tracker.listSessions()
    const needAction = recordNeedActionEvents(sessionId)

    let holder: { release: () => Promise<void> } | null = null
    let landed: Promise<unknown> | null = null
    watchBus(`test-later-${sessionId}`, EventNames.SESSION_RESULT, (d) => {
      if (d.sessionId !== sessionId || landed) return
      // After the result's handlers queued their writes (the runner's included).
      landed = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(async () => {
        const write = tracker.updateSessionRecord(sessionId, later)
        await holder!.release()
        return write
      })
    })
    const update = tracker.updateSessionRecord
    let sendCommit: Promise<unknown> | null = null
    let initCommit: Promise<unknown> | null = null
    vi.spyOn(tracker, 'updateSessionRecord').mockImplementation(((sid: string, patch: Record<string, unknown>) => {
      const done = update(sid, patch as never)
      if (sid === sessionId && isSendCommit({ patch })) sendCommit = done.catch(() => {})
      if (sid === sessionId && isInitCommit({ patch })) initCommit = done.catch(() => {})
      // The runner's stamped write settles once `later` is in, as a write queued right behind it does.
      return sid === sessionId && patch !== later && patch.status_changed_by === 'session-runner' && landed
        ? done.then((rec) => landed!.then(() => rec, () => rec))
        : done
    }) as never)
    const { gate, message } = gated(taskId)
    await sendAndTurn(ws, sessionId, opts.fails ? `snapshot-error-turn:1500 until:${gate}` : message, {
      gate,
      ...(opts.fails ? { status: 'error' as const } : {}),
      beforeEnd: async () => {
        // Once the send's own status commit and the turn's init status commit landed (each writes
        // the session's status and activity of then).
        await vi.waitFor(() => expect(sendCommit && initCommit).not.toBeNull(), { timeout: 10_000, interval: 5 })
        await sendCommit
        await initCommit
        if (opts.activity) await tracker.updateSessionRecord(sessionId, { activity: opts.activity })
        holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
      },
    })
    expect(landed).not.toBeNull()
    await landed
    await settleBackgroundWork()
    return { row: (await tracker.getSessionByClaudeId(sessionId))!, needAction }
  }

  it('a stop confirmed while the runner\'s turn-end write waits for the lock stands', async () => {
    const { row, needAction } = await writeThatComesIn('send-writes-race', {
      process_status: 'stopped', pid: undefined, status_reason: 'user_terminated', status_changed_by: 'user',
      last_status_change: new Date().toISOString(),
    })
    // The commit's values were already stored by the runner's write: it writes nothing, and
    // 'idle' is not put back over the stop.
    expect([row.process_status, row.status_reason, row.status_changed_by]).toEqual(['stopped', 'user_terminated', 'user'])
    expect(row.status_history?.slice(0, 2).map((t) => [t.process_status, t.reason])).toEqual([['stopped', 'user_terminated'], ['idle', 'turn_completed']])
    // Its event goes out after the stop landed, so it carries the stop, never an older idle:
    // whichever of the two events goes last, it shows the row as stored.
    expect(needAction.map((e) => [e.process_status, e.source])).toEqual([['stopped', 'session-tracker']])
  }, 60_000)

  it('the next turn\'s running that lands while the runner\'s turn-end write waits is not undone', async () => {
    const { row, needAction } = await writeThatComesIn('send-writes-next-turn', {
      process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner',
      last_status_change: new Date().toISOString(),
    })
    // On trunk the commit's no-op write went first and the next turn's running after it; the
    // commit puts no idle back over the running (no spurious running, idle, running in the history).
    expect([row.process_status, row.status_reason]).toEqual(['running', 'message_sent'])
    expect(row.status_history?.slice(0, 2).map((t) => [t.process_status, t.reason])).toEqual([['running', 'message_sent'], ['idle', 'turn_completed']])
    expect(needAction.map((e) => [e.process_status, e.source])).toEqual([['running', 'session-tracker']])
  }, 60_000)

  it('enforce mode: a status that lands while the runner\'s write of a failed turn waits keeps the text that write stored', async () => {
    // The runner's api_error write passes the gate with the first 1000 characters; the commit's
    // whole text was the gate's to strip. A stop that leaves the text lands meanwhile: the
    // commit, left without its status, must not write its 1500 characters over the 1000.
    const { row } = await writeThatComesIn('send-writes-race-error', {
      process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user',
      last_status_change: new Date().toISOString(),
    }, { enforce: true, fails: true })
    expect(row.process_status).toBe('stopped')
    expect(row.errorMessage).toMatch(/^Mock turn failed: x+$/)
    expect(row.errorMessage).toHaveLength(1000)
  }, 60_000)

  it('when the commit must write, a mode changed while the runner\'s write waited keeps its value', async () => {
    // Enforce mode, covered: the gate drops the runner's write, so the commit must clear the
    // turn's activity; the mode the stream changed meanwhile is newer than the commit's.
    const { row, needAction } = await writeThatComesIn('send-writes-race-mode', { mode: 'plan' }, { enforce: true, activity: 'plan complete' })
    // As on trunk (the commit's write, then the mode): the activity cleared, the mode kept.
    expect([row.activity ?? null, row.mode]).toEqual([null, 'plan'])
    // Its event carries the row its write left.
    expect(needAction.map((e) => [e.process_status, e.activity])).toEqual([[row.process_status, null]])
  }, 60_000)

  it('a merged write that fails says which fields it lost', async () => {
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-lost')
    const update = tracker.updateSessionRecord
    vi.spyOn(tracker, 'updateSessionRecord').mockImplementation(((sid: string, patch: Record<string, unknown>) => (
      sid === sessionId && 'consumedOffset' in patch ? Promise.reject(new Error('database is locked')) : update(sid, patch as never)
    )) as never)
    const warned: Array<Record<string, unknown>> = []
    const warn = log.session.warn.bind(log.session)
    vi.spyOn(log.session, 'warn').mockImplementation(((msg: string, data?: Record<string, unknown>) => {
      if (msg === 'session record fields not saved' && data?.sessionId === sessionId) warned.push(data)
      return warn(msg, data)
    }) as never)
    await sendAndTurn(ws, sessionId, 'snapshot-clean-turn:follow-up answer')
    expect(warned.map((w) => [w.fields, w.error])).toEqual([[['consumedOffset', 'costWatermark', 'costWatermarkPid', 'lastTurnSpeed'], 'database is locked']])
  }, 60_000)

  it('an interrupted turn: the runner\'s write says so, and the commit writes nothing more', async () => {
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-interrupt')
    const { writes } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    const { gate, message } = gated('interrupt')
    await sendAndTurn(ws, sessionId, message, {
      gate,
      beforeEnd: async () => {
        // The turn's init status commit is in first: it writes the status of then ('running').
        await vi.waitFor(() => expect(writes.find(isInitCommit)).toBeDefined(), { timeout: 10_000, interval: 5 })
        await writes.find(isInitCommit)!.done
        const ended = waitForWsEvent(ws, 'session:result', { sessionId })
        bus.emit(EventNames.SESSION_INTERRUPT, { sessionId }, ['session-runner'], { source: 'ui' })
        await ended
      },
    })
    await Promise.all(writes.map((w) => w.done))
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect([row.process_status, row.status_reason, row.activity ?? null, row.errorMessage ?? null]).toEqual(['idle', 'turn_interrupted', null, null])
    expect(writes.filter((w) => isStatusCommit(w, 'idle'))).toEqual([])
    expect(needAction).toHaveLength(1)
  }, 60_000)

  it('a turn that fails with a long error text: the commit writes the whole text the runner cut at 1000', async () => {
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-error')
    const { writes } = recordRowWrites(sessionId)
    await sendAndTurn(ws, sessionId, 'snapshot-error-turn:1500', { status: 'error' })
    await Promise.all(writes.map((w) => w.done))
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect(row.process_status).toBe('error')
    expect(row.errorMessage).toMatch(/^Mock turn failed: x+$/)
    expect(row.errorMessage).toHaveLength(1500)
    const commits = writes.filter((w) => isStatusCommit(w, 'error'))
    expect(commits).toHaveLength(1)
  }, 60_000)

})

/** The row writes of one send and its turn, sorted (shadow mode). */
const EXPECTED_WRITES_SHADOW: string[] = [
  'createSessionRecord()',
  'createSessionRecord()',
  'updateSessionRecord(activity,errorMessage,last_status_change,process_status,status_changed_by,status_reason)',
  'updateSessionRecord(activity,errorMessage,mode,outputFile,pid,planCompleted,process_status)',
  'updateSessionRecord(activity,errorMessage,mode,planCompleted,process_status)',
  'updateSessionRecord(chatInputAt,humanInputAt)',
  'updateSessionRecord(consumedOffset,costWatermark,costWatermarkPid,lastTurnSpeed)',
  'updateSessionRecord(lineQueuedPid)',
  'updateSessionRecord(mcpMountStatus)',
  'updateSessionRecord(model)',
  'updateSessionRecord(turnEnds)',
  'updateSessionRecordConditionally(hintState)',
  'updateSessionRecordConditionally(promptCache)',
  'updateSessionRecordConditionally(startRefused)',
]

/** The row writes of one send and its turn, sorted (enforce mode, the session covered). The same
 *  list as shadow mode's on purpose: the mock daemon sends no status snapshots, so the projection
 *  writes nothing, the row the gate keeps already holds the commit's values, and the commit skips.
 *  Production enforce mode adds the projection's writes (not measured here). */
const EXPECTED_WRITES_ENFORCE: string[] = EXPECTED_WRITES_SHADOW

/** The labelled write sections of the session rows of one send and its turn, sorted. */
const EXPECTED_ROW_SECTIONS: string[] = [
  'tracker.create-record', 'tracker.create-record',
  'tracker.update-conditionally', 'tracker.update-conditionally', 'tracker.update-conditionally',
  'tracker.update-record', 'tracker.update-record', 'tracker.update-record',
  'tracker.update-record', 'tracker.update-record', 'tracker.update-record',
  'tracker.update-record', 'tracker.update-record', 'tracker.update-record',
]

/** What trunk (597f0ac7fe) stored in the fields these writes and the status path write, after
 *  the same send and turn (normalized; '<absent>': no value). */
const TRUNK_WRITTEN: Record<string, unknown> = {
  process_status: 'idle',
  status_reason: 'turn_completed',
  status_changed_by: 'session-runner',
  status_history: [
    { changed_by: 'session-runner', message: null, process_status: 'idle', reason: 'turn_completed', timestamp: '<time>' },
    { changed_by: 'unknown', message: null, process_status: 'running', reason: 'unknown', timestamp: '<time>' },
    { changed_by: 'session-runner', message: null, process_status: 'idle', reason: 'turn_completed', timestamp: '<time>' },
  ],
  statusRevision: 5,
  last_status_change: '<time>',
  mode: 'default',
  planCompleted: false,
  pid: '<n>',
  host: '<absent>',
  outputFile: 'remote://__local__/<sid>',
  costWatermark: 0.002,
  costWatermarkPid: '<n>',
  consumedOffset: '<n>',
  lastTurnSpeed: {
    costUsd: 0.001, durationMs: '<n>', endedAt: '<n>', final: true, generationMs: '<n>', inFlight: false,
    inFlightChars: 0, inFlightMs: '<n>', inFlightVisibleMs: '<n>', messages: 0, outputTokens: 0,
    startedAt: '<n>', ttftMs: null, turnOutputTokens: 8,
  },
  activity: '<absent>',
  errorMessage: '<absent>',
}

/** The keys of the row trunk stored after the same send and turn. */
const TRUNK_KEYS: string[] = [
  'appliedAppendSystemPrompt', 'appliedHooksVersion', 'chatInputAt', 'claudeSessionId', 'consumedOffset', 'costWatermark',
  'costWatermarkPid', 'cwd', 'description', 'firstTurnAt', 'hintState', 'humanInputAt', 'lastActiveAt', 'lastTurnSpeed',
  'last_status_change', 'lineLifecyclePid', 'lineQueuedPid', 'mcpMountStatus', 'messageCount', 'mode', 'model', 'outputFile',
  'output_mode_injected', 'pid', 'planCompleted', 'process_status', 'project', 'promptCache', 'startedAt', 'statusRevision',
  'statusUpdatedAt', 'status_changed_by', 'status_history', 'status_reason', 'taskId', 'title', 'turnEnds', 'type',
]
