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
 *    turn-end write had just written (now skipped when the row already holds its values; its
 *    event still goes out).
 * In the snapshot gate's enforce mode the runner's stamped write is dropped whole for a covered
 * session (session-snapshot-gate.ts), so there the status commit must still write.
 *
 * What's real: server, WebSocket RPC (session:start, session:send), hints, event bus, session
 * runner, session store. What's mocked: the daemon (MockDaemon) and the CLI (mock-claude.mjs,
 * snapshot-clean-turn: a CLI that stays alive between turns, as the real one does).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { markSnapshotCovered, setSnapshotModeForTests } from '../../src/core/session-snapshot-gate.js'
import { log } from '../../src/logging/index.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { waitForWsEvent } from '../helpers/ws-event-wait.js'
import { settleBackgroundWork } from '../helpers/background-work.js'
import type { SessionRecord } from '../../src/core/types.js'

let server: HttpServer
let port: number
let daemon: MockDaemon | undefined

const TASKS = ['send-writes-shadow', 'send-writes-enforce'] as const

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  const tasksDir = path.join(WALNUT_HOME, 'tasks')
  await fs.mkdir(tasksDir, { recursive: true })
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
})

interface WsFrame { type: string; id?: string; name?: string; data?: Record<string, unknown> }

function connectWs(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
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

/** One write of the session's row: the tracker function and the fields its patch names. */
interface RowWrite { fn: string; fields: string; patch: Record<string, unknown>; done: Promise<unknown> }

/**
 * Record every write of `sid`'s row from now on (each is one write section: the tracker's lock,
 * transaction and SELECT), calling through to the real store.
 */
function recordRowWrites(sid: string): RowWrite[] {
  const writes: RowWrite[] = []
  const watch = <K extends 'updateSessionRecord' | 'updateSessionRecordConditionally'>(fn: K) => {
    const real = tracker[fn] as (...args: unknown[]) => Promise<unknown>
    vi.spyOn(tracker, fn).mockImplementation(((...args: unknown[]) => {
      const done = real(...args)
      if (args[0] === sid) {
        const patch = (args[1] ?? {}) as Record<string, unknown>
        writes.push({ fn, fields: Object.keys(patch).sort().join(','), patch, done: done.catch(() => {}) })
      }
      return done
    }) as never)
  }
  watch('updateSessionRecord')
  watch('updateSessionRecordConditionally')
  return writes
}

/** The session's turn-end status events (phase NEED_ACTION) from now on. */
function recordNeedActionEvents(sid: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  bus.subscribe(`test-need-action-${sid}`, (event) => {
    const d = event.data as Record<string, unknown>
    if (event.name === EventNames.SESSION_STATUS_CHANGED && d.sessionId === sid && d.phase === 'NEED_ACTION') {
      events.push({ source: event.source, process_status: d.process_status, activity: d.activity ?? null, errorMessage: d.errorMessage ?? null })
    }
  }, { global: true, interest: [EventNames.SESSION_STATUS_CHANGED] })
  return events
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
/** Numbers that differ from run to run (process ids, clock readings, byte offsets). */
const VOLATILE_NUMBER = /(^pid$|Pid$|At$|Ms$|^startedAt$|^consumedOffset$|^followupSaidV$|^ms$|^at$)/

/** The row with what differs from run to run (ids, paths, times, pids, offsets) replaced by a placeholder. */
function normalizedRow(row: SessionRecord, sid: string): unknown {
  // The test process's runtime dir (named for its pid), which holds the task's folder.
  const runtime = row.cwd?.includes('/task-dirs/') ? row.cwd.slice(0, row.cwd.indexOf('/task-dirs/')) : null
  const walk = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') {
      let s = value.split(sid).join('<sid>').split(WALNUT_HOME).join('<home>')
      if (runtime) s = s.split(runtime).join('<runtime>')
      return ISO_TIME.test(s) ? '<time>' : s
    }
    if (typeof value === 'number') return VOLATILE_NUMBER.test(key) ? '<n>' : value
    if (Array.isArray(value)) return value.map((v) => walk(v, key))
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((k) => [k, walk((value as Record<string, unknown>)[k], k)]))
    }
    return value
  }
  return walk(row, '')
}

/** Each field of the normalized row as a short digest of its value: a field-for-field comparison
 *  that keeps the session's spawn prompt (thousands of characters) out of this file. */
function fieldDigests(normalized: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(normalized as Record<string, unknown>)
    .map(([k, v]) => [k, createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12)]))
}

/** Start a session on `taskId` and wait until its first turn ended and its writes settled. */
async function startedSession(ws: WebSocket, taskId: string): Promise<string> {
  const first = waitForWsEvent(ws, 'session:result', { taskId, resultIncludes: 'first answer' })
  await sendWsRpc(ws, 'session:start', { taskId, message: 'snapshot-clean-turn:first answer', project: 'Walnut' })
  const sessionId = ((await first).data as { sessionId: string }).sessionId
  expect(sessionId).toBeTruthy()
  await vi.waitFor(() => {
    expect(sessionRunner.findSessionByClaudeId(sessionId)?.processStatus).toBe('idle')
  }, { timeout: 10_000, interval: 20 })
  await settleBackgroundWork()
  return sessionId
}

/** Send a follow-up, wait for its turn's end and for every write it started. */
async function sendAndTurn(ws: WebSocket, sessionId: string, onSent?: () => Promise<void>): Promise<void> {
  const answered = waitForWsEvent(ws, 'session:result', { sessionId, resultIncludes: 'follow-up answer' })
  const res = await sendWsRpc(ws, 'session:send', { sessionId, message: 'snapshot-clean-turn:follow-up answer' })
  expect((res as unknown as { ok?: boolean }).ok).toBe(true)
  await onSent?.()
  await answered
  await vi.waitFor(() => {
    expect(sessionRunner.findSessionByClaudeId(sessionId)?.processStatus).toBe('idle')
  }, { timeout: 10_000, interval: 20 })
  await settleBackgroundWork()
}

/** The fields of the turn-end status commit's write (emitStatusChanged, un-stamped). */
const STATUS_COMMIT_FIELDS = 'activity,errorMessage,mode,planCompleted,process_status'

describe('one send and its turn', () => {
  it('write the session row once per needed write, and store what they stored before', async () => {
    // The runner's stamped turn-end write lands (the gate in enforce mode is the next test).
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-shadow')

    const writes = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    await sendAndTurn(ws, sessionId)
    await Promise.all(writes.map((w) => w.done))
    ws.close()

    const row = (await tracker.getSessionByClaudeId(sessionId))!
    const live = sessionRunner.findSessionByClaudeId(sessionId)!
    const normalized = normalizedRow(row, sessionId)
    const digests = fieldDigests(normalized)
    console.info('row writes of one send and its turn', JSON.stringify(writes.map((w) => `${w.fn}(${w.fields})`)))
    console.info('stored row after the turn', JSON.stringify(normalized))
    console.info('stored row field digests', JSON.stringify(digests))

    // The writes, by what each writes:
    //   hint state (hint-send.ts, the send's answer waits for it),
    //   the person's input time (syncPhaseAfterSend),
    //   the send's running status with its pid, host and output file (one write),
    //   the process the line was queued in (lineQueuedPid),
    //   the result's watermark, cost watermark and speed (one write),
    //   the runner's stamped turn end (idle, turn_completed),
    //   the prompt cache (idle-compaction.ts) and the turn's end time (turn-ends.ts).
    // 12 before, 8 now. Gone: the pid, host and output file alone, two of the three
    // result writes, and the turn-end status commit's write of the values the
    // runner's write had just stored.
    expect.soft(writes.map((w) => `${w.fn}(${w.fields})`).sort()).toEqual(EXPECTED_WRITES)
    expect.soft(writes.length).toBe(EXPECTED_WRITES.length)
    // Field for field what the same send and turn stored before (captured on trunk).
    expect.soft(digests).toEqual(TRUNK_ROW)
    // The offset placeholder above hides its value: it is the one the session consumed.
    expect.soft(row.consumedOffset).toBe(live.consumedOffset)
    expect.soft(row.pid).toBe(live.processPid)
    // The turn-end status event still goes out, once, from the runner, on the stored row.
    expect.soft(needAction).toEqual([{ source: 'session-runner', process_status: 'idle', activity: null, errorMessage: null }])
  }, 60_000)

  it('in the snapshot gate\'s enforce mode, the turn-end status commit still writes what the gate dropped', async () => {
    setSnapshotModeForTests('enforce')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-enforce')
    // Covered: a snapshot of it was applied (the mock daemon sends them; marked here so the
    // test does not wait on the first one).
    markSnapshotCovered(sessionId)

    const writes = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    const suppressed: Array<Record<string, unknown>> = []
    const info = log.session.info.bind(log.session)
    vi.spyOn(log.session, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => {
      if (msg === 'legacy status write suppressed' && data?.sessionId === sessionId) suppressed.push(data)
      return info(msg, data)
    }) as never)
    vi.spyOn(log.session, 'debug').mockImplementation(((msg: string, data?: Record<string, unknown>) => {
      if (msg === 'legacy status write suppressed' && data?.sessionId === sessionId) suppressed.push(data)
    }) as never)

    // A turn that shows what it does: its activity is on the row when the turn ends (as a
    // mid-turn status commit leaves it, e.g. 'plan complete'), set once the send's own status
    // commit (which writes the activity the send starts with) is in.
    const sendCommit = () => writes.find((w) => 'mode' in w.patch && w.patch.process_status === 'running')
    await sendAndTurn(ws, sessionId, async () => {
      await vi.waitFor(() => expect(sendCommit()).toBeDefined(), { timeout: 5_000, interval: 5 })
      await sendCommit()!.done
      await tracker.updateSessionRecord(sessionId, { activity: 'Using Bash' })
    })
    await Promise.all(writes.map((w) => w.done))
    ws.close()

    // The runner's stamped write was dropped whole by the gate ...
    expect(suppressed.some((s) => s.statusReason === 'turn_completed' && s.shape === 'category-1-pair')).toBe(true)
    // ... so the turn-end status commit wrote (its status stripped by the gate, its activity kept) ...
    const commits = writes.filter((w) => w.fn === 'updateSessionRecord' && w.fields === STATUS_COMMIT_FIELDS && w.patch.process_status === 'idle')
    expect(commits).toHaveLength(1)
    expect(commits[0].patch.activity).toBeUndefined()
    // ... and the row no longer shows the turn's activity.
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect(row.activity ?? null).toBeNull()
    // Its event went out as before.
    expect(needAction).toHaveLength(1)
    expect(needAction[0].activity).toBeNull()
  }, 60_000)
})

/** The row writes of one send and its turn, sorted. */
const EXPECTED_WRITES: string[] = [
  'updateSessionRecord(activity,errorMessage,last_status_change,process_status,status_changed_by,status_reason)',
  'updateSessionRecord(activity,errorMessage,mode,outputFile,pid,planCompleted,process_status)',
  'updateSessionRecord(chatInputAt,humanInputAt)',
  'updateSessionRecord(consumedOffset,costWatermark,costWatermarkPid,lastTurnSpeed)',
  'updateSessionRecord(lineQueuedPid)',
  'updateSessionRecord(turnEnds)',
  'updateSessionRecordConditionally(hintState)',
  'updateSessionRecordConditionally(promptCache)',
]

/** The stored row after the turn as trunk stored it: each field's digest (fieldDigests of normalizedRow). */
const TRUNK_ROW: Record<string, string> = {
  appliedAppendSystemPrompt: '565a76434fce',
  appliedHooksVersion: 'f0cfff367e40',
  chatInputAt: '16fb0be8e87d',
  claudeSessionId: '48c30338226b',
  consumedOffset: '9d331c0328a0',
  costWatermark: '8d938122d390',
  costWatermarkPid: '9d331c0328a0',
  cwd: '9f185fc1a458',
  description: '0a337852a5a6',
  firstTurnAt: '16fb0be8e87d',
  hintState: '77c5a7494b42',
  humanInputAt: '16fb0be8e87d',
  lastActiveAt: '16fb0be8e87d',
  lastTurnSpeed: '342694178082',
  last_status_change: '16fb0be8e87d',
  lineLifecyclePid: '9d331c0328a0',
  lineQueuedPid: '9d331c0328a0',
  mcpMountStatus: '949bc141c077',
  messageCount: '6b86b273ff34',
  mode: '1080a60800d9',
  model: 'd536ebcad9f7',
  outputFile: '0eacc7f3d179',
  output_mode_injected: '8e6ce0942610',
  pid: '9d331c0328a0',
  planCompleted: 'fcbcf165908d',
  process_status: '7d124c1a7f40',
  project: '370ba6d61714',
  promptCache: '380d34474030',
  startedAt: '16fb0be8e87d',
  statusRevision: 'ef2d127de37b',
  statusUpdatedAt: '16fb0be8e87d',
  status_changed_by: 'fce3c96e23c7',
  status_history: '5ce2641fb7d1',
  status_reason: 'a988571146c2',
  taskId: 'a9464a874bbb',
  title: '0a337852a5a6',
  turnEnds: '6e1147850c71',
  type: '529520900133',
}
