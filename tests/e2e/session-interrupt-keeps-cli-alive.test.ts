import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-interrupt-alive'))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { getSessionByClaudeId, getSessionsForTask, updateSessionRecord } from '../../src/core/session-tracker.js'
import { waitForWsEvent } from '../helpers/ws-event-wait.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { STOP_PARKED_REASON } from '../../src/core/relay-fates.js'
import { sweepDeliveryRetries } from '../../src/core/sessions/delivery-retry.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

let server: HttpServer
let port: number
let daemon: MockDaemon

interface WsFrame {
  type: string
  name?: string
  data?: Record<string, unknown>
  id?: string
  ok?: boolean
  payload?: unknown
  error?: unknown
}

function connectWs(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
}

/** Collect every frame of `eventName` for `sessionId` until stopped. */
function collectWsEvents(ws: WebSocket, eventName: string, sessionId: string): { frames: WsFrame[]; stop: () => void } {
  const frames: WsFrame[] = []
  const handler = (raw: WebSocket.RawData) => {
    const frame = JSON.parse(raw.toString()) as WsFrame
    if (frame.type === 'event' && frame.name === eventName && frame.data?.sessionId === sessionId) frames.push(frame)
  }
  ws.on('message', handler)
  return { frames, stop: () => ws.off('message', handler) }
}

function sendWsRpc(ws: WebSocket, method: string, payload: unknown): Promise<WsFrame> {
  return new Promise((resolve, reject) => {
    const id = `rpc-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 15000)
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

function delay(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)) }

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await pred()) return
    await delay(25)
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms waiting for ${label}`)
}

/** Daemon commands recorded for one session, by name. */
function daemonCmds(sid: string, cmd: string): number {
  return daemon.getCommandHistoryFor(cmd).filter((c) => c.payload.sid === sid).length
}

/** Start a session on `taskId` whose FIRST turn is a long-running one. Returns
 *  the session id once the CLI reports the turn running. */
async function startLongTurn(ws: WebSocket, taskId: string, message: string): Promise<string> {
  const res = await sendWsRpc(ws, 'session:start', { taskId, message, project: 'Walnut', mode: 'bypass', model: 'opus' })
  expect(res.ok).toBe(true)
  // The CLI start path announces no id on session:started; the task's record does.
  let sid = ''
  await waitUntil(async () => {
    const running = (await getSessionsForTask(taskId)).find((r) => r.process_status === 'running')
    if (running) sid = running.claudeSessionId
    return !!running
  }, 15000, 'turn running')
  await waitUntil(() => daemonCmds(sid, 'start') === 1, 5000, 'daemon start recorded')
  // The record turns 'running' at spawn; wait for the CLI's OWN turn start (its
  // session_state_changed{running} line) so the stop lands on a turn in flight.
  await waitUntil(() => cliTurnRunning(sid), 15000, 'CLI turn running')
  return sid
}

/** The CLI announced a running turn in its stream (mock emits it first thing). */
function cliTurnRunning(sid: string): boolean {
  try { return fsSync.readFileSync(daemon.streamFilePath(sid), 'utf8').includes('"state":"running"') }
  catch { return false }
}

/** Number of streamed text deltas in the CLI's stream file so far. */
function streamedDeltas(sid: string): number {
  try { return fsSync.readFileSync(daemon.streamFilePath(sid), 'utf8').split('"type":"text_delta"').length - 1 }
  catch { return 0 }
}

/** The partial answer is on its way to the UI: a WS listener registered now would
 *  miss a delta that already went out, so the CLI's stream is the evidence. */
async function waitForStreamedText(sid: string, atLeast: number): Promise<void> {
  await waitUntil(() => streamedDeltas(sid) >= atLeast, 15000, `${atLeast} streamed text delta(s)`)
}

/** After a process-level stop the next message still gets answered (cold --resume). */
async function expectFollowUpAnswered(ws: WebSocket, sid: string, text: string): Promise<void> {
  await untilSessionSettled(sid, { timeout: 10000, what: 'record left running' })
  const answer = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && String(d.result ?? '').includes(text), 20000)
  expect((await sendWsRpc(ws, 'session:send', { sessionId: sid, message: `snapshot-clean-turn:${text}` })).ok).toBe(true)
  expect((await answer).data!.isError).toBe(false)
  expect(daemonCmds(sid, 'start')).toBe(2)
}

const savedDisableSearch = process.env.WALNUT_DISABLE_SEARCH
const TASKS = ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014']

beforeAll(async () => {
  // Search indexing is unrelated here, and stopServer waits for any embedding in
  // flight: on a loaded machine that alone overran the 20s afterAll.
  process.env.WALNUT_DISABLE_SEARCH = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)

  const tasksDir = path.join(WALNUT_HOME, 'tasks')
  await fs.mkdir(tasksDir, { recursive: true })
  await fs.writeFile(path.join(tasksDir, 'tasks.json'), JSON.stringify({
    version: 1,
    tasks: TASKS.map((n) => ({
      id: `int-alive-${n}`,
      title: `Interrupt keeps CLI alive ${n}`,
      status: 'todo', priority: 'none', category: 'Test', project: 'Walnut',
      session_ids: [],
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      description: '', summary: '', note: '', subtasks: [], phase: 'TODO', source: 'ms-todo',
    })),
  }))

  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await delay(1000)
}, 30000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (savedDisableSearch === undefined) delete process.env.WALNUT_DISABLE_SEARCH
  else process.env.WALNUT_DISABLE_SEARCH = savedDisableSearch
}, 20000)

describe('turn stop keeps the CLI process alive', () => {
  it('Stop mid-stream: interrupt control_request, no daemon stop, status idle (not error), next send rides the FIFO', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-001', 'snapshot-long-turn:60000:text')
      // The partial answer was streaming when the user hit Stop.
      await waitForStreamedText(sid, 1)

      const result = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid, 10000)
      const stopRes = await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })
      expect(stopRes.ok).toBe(true)

      // The turn's natural end is 60 s away, past the 10 s wait for this result:
      // only the stop can produce it, and `interrupted` names that path.
      const aborted = (await result).data!
      // Reclassified as a user stop, whatever the CLI's is_error said.
      expect(aborted.interrupted).toBe(true)
      expect(aborted.isError).toBe(false)

      // The abort went over the FIFO as a control_request; the daemon never got a stop.
      const raws = daemon.getCommandHistoryFor('sendRaw').filter((c) => c.payload.sid === sid)
      expect(raws.some((c) => String(c.payload.raw).includes('"subtype":"interrupt"'))).toBe(true)
      expect(daemonCmds(sid, 'stop')).toBe(0)

      // Record: idle with the interrupted reason, never error, pid kept.
      await waitUntil(async () => (await getSessionByClaudeId(sid))?.status_reason === 'turn_interrupted', 5000, 'turn_interrupted record')
      const rec = (await getSessionByClaudeId(sid))!
      expect(rec.process_status).toBe('idle')
      expect(rec.errorMessage).toBeUndefined()
      const pidBefore = rec.pid
      expect(pidBefore).toBeTruthy()

      // Next send: same process, FIFO write — no second `start` (no cold --resume).
      const next = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && d.interrupted !== true, 15000)
      const sendRes = await sendWsRpc(ws, 'session:send', { sessionId: sid, message: 'snapshot-clean-turn:after the stop' })
      expect(sendRes.ok).toBe(true)
      const nextData = (await next).data!
      expect(String(nextData.result)).toContain('after the stop')
      expect(nextData.isError).toBe(false)
      expect(daemonCmds(sid, 'start')).toBe(1)
      expect(daemonCmds(sid, 'send')).toBeGreaterThanOrEqual(1)
      expect((await getSessionByClaudeId(sid))!.pid).toBe(pidBefore)
    } finally {
      ws.close()
    }
  }, 40000)

  // A stopped session must stay stopped until a person writes again, for Claude Code and Codex alike:
  // Walnut's own reminders must not wake it (src/core/sessions/person-stop.ts).
  it('after a person\'s Stop another task\'s message and a trigger wait, and go in with the person\'s next words', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-013', 'snapshot-long-turn:60000:text')
      await waitForStreamedText(sid, 1)
      const stoppedTurn = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid, 10000)
      expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
      expect((await stoppedTurn).data!.interrupted).toBe(true)
      await untilSessionSettled(sid, { timeout: 5000, statuses: ['idle'], what: 'idle record' })
      expect((await getSessionByClaudeId(sid))!.personStop).toMatchObject({ by: 'person' })

      const { sendMessageToSession, getQueue } = await import('../../src/core/session-message-queue.js')
      const { PERSON_STOP_REASON } = await import('../../src/core/relay-fates.js')
      const written = daemonCmds(sid, 'send')
      const taskId = 'int-alive-013'
      await sendMessageToSession(sid, 'snapshot-clean-turn:from another task', { source: 'peer', taskId })
      await sendMessageToSession(sid, 'snapshot-clean-turn:from a trigger', { source: 'cron', taskId })
      await expect(sendMessageToSession(sid, 'keep going', { source: 'nothing-wakes', taskId })).rejects.toThrow()
      await delay(1500)
      expect((await getQueue(sid)).map((m) => [m.status, m.parkedReason])).toEqual([['parked', PERSON_STOP_REASON], ['parked', PERSON_STOP_REASON]])
      expect(daemonCmds(sid, 'send')).toBe(written)
      expect(daemonCmds(sid, 'start')).toBe(1)
      expect((await getSessionByClaudeId(sid))!.process_status).toBe('idle')

      const answer = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && d.interrupted !== true, 15000)
      expect((await sendWsRpc(ws, 'session:send', { sessionId: sid, message: 'snapshot-clean-turn:go on now' })).ok).toBe(true)
      expect((await answer).data!.isError).toBe(false)
      expect((await getSessionByClaudeId(sid))!.personStop).toBeUndefined()
      await waitUntil(async () => (await getQueue(sid)).length === 0, 5000, 'nothing left in the queue')
      const lines = daemon.getCommandHistoryFor('send').filter((c) => c.payload.sid === sid).slice(written).map((c) => JSON.stringify(c.payload)).join('\n')
      for (const words of ['from another task', 'from a trigger', 'go on now']) expect(lines).toContain(words)
      expect(lines).not.toContain('keep going')
    } finally {
      ws.close()
    }
  }, 40000)

  it('a host hears from its leader that the person spoke, and gives out what the stop held', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-014', 'snapshot-long-turn:60000:text')
      const stoppedTurn = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid, 10000)
      expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
      await stoppedTurn
      await untilSessionSettled(sid, { timeout: 5000, statuses: ['idle'], what: 'idle record' })
      const stop = (await getSessionByClaudeId(sid))!.personStop!
      const { sendMessageToSession } = await import('../../src/core/session-message-queue.js')
      const { bus, EventNames } = await import('../../src/core/event-bus.js')
      await sendMessageToSession(sid, 'snapshot-clean-turn:held words', { source: 'peer', taskId: 'int-alive-014' })
      // A Retry on the leader reaches this server as a kick of its own source, naming the stop it ended
      // (providers/host-judged-send.ts). One that names no stop, or another, changes nothing.
      const kick = (personSpoke?: string) => bus.emit(EventNames.SESSION_SEND, { sessionId: sid, message: '', ...(personSpoke ? { personSpoke } : {}) }, ['session-runner'], { source: 'retry' })
      kick(); kick('another-stop')
      await delay(1000)
      expect((await getSessionByClaudeId(sid))!.personStop?.id).toBe(stop.id)
      const answer = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && String(d.result ?? '').includes('held words'), 15000)
      kick(stop.id)
      expect((await answer).data!.isError).toBe(false)
      expect((await getSessionByClaudeId(sid))!.personStop).toBeUndefined()
    } finally {
      ws.close()
    }
  }, 40000)

  it('Stop before the first token: the is_error [ede_diagnostic] result is a user stop, not an error', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-002', 'snapshot-long-turn:60000')
      const statuses = collectWsEvents(ws, 'session:status-changed', sid)
      const result = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid, 10000)
      const stopRes = await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })
      expect(stopRes.ok).toBe(true)
      const aborted = (await result).data!
      expect(aborted.interrupted).toBe(true)
      expect(aborted.isError).toBe(false)
      await untilSessionSettled(sid, { timeout: 5000, statuses: ['idle'], what: 'idle record' })
      await delay(300)
      statuses.stop()
      // No error status ever reached the UI, and the process was never stopped.
      expect(statuses.frames.map((f) => f.data!.process_status)).not.toContain('error')
      expect((await getSessionByClaudeId(sid))!.process_status).toBe('idle')
      expect(daemonCmds(sid, 'stop')).toBe(0)
    } finally {
      ws.close()
    }
  }, 30000)

  it('Interrupt & send: the aborted turn settles first, then the new message runs on the same process', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-003', 'snapshot-long-turn:60000:text')
      await waitForStreamedText(sid, 1)
      const results = collectWsEvents(ws, 'session:result', sid)

      const newTurn = waitForWsEvent(ws, 'session:result',
        (d) => d.sessionId === sid && String(d.result ?? '').includes('replacement question'), 15000)
      const sendRes = await sendWsRpc(ws, 'session:send', {
        sessionId: sid, message: 'snapshot-clean-turn:replacement question', interrupt: true,
      })
      expect(sendRes.ok).toBe(true)
      const answered = (await newTurn).data!
      expect(answered.isError).toBe(false)
      expect(answered.interrupted).toBeUndefined()
      await delay(200)
      results.stop()

      // Exactly one interrupted result, and it came BEFORE the new turn's result.
      const kinds = results.frames.map((f) => (f.data!.interrupted ? 'interrupted' : 'answer'))
      expect(kinds).toEqual(['interrupted', 'answer'])
      // One process for both turns: no stop, no second start, the FIFO carried the message.
      expect(daemonCmds(sid, 'stop')).toBe(0)
      expect(daemonCmds(sid, 'start')).toBe(1)
      expect(daemonCmds(sid, 'send')).toBeGreaterThanOrEqual(1)
    } finally {
      ws.close()
    }
  }, 40000)

  it('Stop with no turn in flight is a no-op: process untouched, no result, still idle', async () => {
    const ws = await connectWs()
    try {
      const first = waitForWsEvent(ws, 'session:result', { taskId: 'int-alive-004' }, 15000)
      const res = await sendWsRpc(ws, 'session:start', {
        taskId: 'int-alive-004', message: 'snapshot-clean-turn:idle baseline', project: 'Walnut', mode: 'bypass', model: 'opus',
      })
      expect(res.ok).toBe(true)
      const sid = (await first).data!.sessionId as string
      await untilSessionSettled(sid, { timeout: 5000, statuses: ['idle'], what: 'idle after first turn' })

      const results = collectWsEvents(ws, 'session:result', sid)
      const stopRes = await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })
      expect(stopRes.ok).toBe(true)
      await delay(1500)
      results.stop()
      expect(results.frames).toHaveLength(0)
      expect(daemonCmds(sid, 'stop')).toBe(0)
      const rec = (await getSessionByClaudeId(sid))!
      expect(rec.process_status).toBe('idle')

      // And the session is still fully usable on the same process.
      const next = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && String(d.result ?? '').includes('still here'), 15000)
      await sendWsRpc(ws, 'session:send', { sessionId: sid, message: 'snapshot-clean-turn:still here' })
      await next
      expect(daemonCmds(sid, 'start')).toBe(1)
    } finally {
      ws.close()
    }
  }, 30000)

  it('three stop→send rounds on one process', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-005', 'snapshot-long-turn:60000:text')
      await waitForStreamedText(sid, 1)
      for (let round = 1; round <= 3; round++) {
        const aborted = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && d.interrupted === true, 10000)
        expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
        await aborted
        await untilSessionSettled(sid, { timeout: 5000, statuses: ['idle'], what: `idle after stop ${round}` })
        // Start the next long turn on the same process (last round: a clean one).
        const message = round < 3 ? 'snapshot-long-turn:60000:text' : 'snapshot-clean-turn:round three done'
        const finalAnswer = round === 3
          ? waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && String(d.result ?? '').includes('round three done'), 15000)
          : null
        expect((await sendWsRpc(ws, 'session:send', { sessionId: sid, message })).ok).toBe(true)
        if (finalAnswer) await finalAnswer
        else await waitForStreamedText(sid, round + 1)
      }
      expect(daemonCmds(sid, 'stop')).toBe(0)
      expect(daemonCmds(sid, 'start')).toBe(1)
      expect((await getSessionByClaudeId(sid))!.process_status).toBe('idle')
    } finally {
      ws.close()
    }
  }, 60000)

  it('fallback: when the FIFO cannot carry the control_request, the stop still kills the process', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-006', 'snapshot-long-turn:60000:text')
      await waitForStreamedText(sid, 1)
      await updateSessionRecord(sid, { pendingResumeSessionAt: 'rewind-anchor-uuid' })
      // The pipe is gone (reader died): sendRaw answers ENXIO, exactly like the real daemon.
      daemon.injectSendFault(sid, 'ENXIO')
      const stopRes = await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })
      expect(stopRes.ok).toBe(true)
      // The user must still be able to stop: the hard path asks the daemon to stop the process.
      await waitUntil(() => daemonCmds(sid, 'stop') >= 1, 10000, 'daemon stop on fallback')
      // The stopped turn wrote its lines, so the cold resume must not rewind past them.
      await waitUntil(async () => (await getSessionByClaudeId(sid))?.pendingResumeSessionAt === undefined, 5000, 'rewind anchor cleared')
      const raws = daemon.getCommandHistoryFor('sendRaw').filter((c) => c.payload.sid === sid)
      expect(raws.some((c) => String(c.payload.raw).includes('"subtype":"interrupt"'))).toBe(true)
      await expectFollowUpAnswered(ws, sid, 'after the fallback stop')
    } finally {
      ws.close()
    }
  }, 30000)

  it('two concurrent Stops share one interrupt and keep a delayed result classified as interrupted', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-008', 'snapshot-long-turn:60000:text:800')
      const results = collectWsEvents(ws, 'session:result', sid)
      await Promise.all([
        sendWsRpc(ws, 'session:interrupt', { sessionId: sid }),
        sendWsRpc(ws, 'session:interrupt', { sessionId: sid }),
      ])
      await waitUntil(() => results.frames.length === 1, 10000, 'single interrupted result')
      expect(results.frames[0].data?.interrupted).toBe(true)
      expect(daemon.getCommandHistoryFor('sendRaw').filter((c) =>
        c.payload.sid === sid && String(c.payload.raw).includes('"subtype":"interrupt"'))).toHaveLength(1)
      expect(daemonCmds(sid, 'stop')).toBe(0)
      results.stop()
    } finally { ws.close() }
  }, 30000)

  it('a send arriving during Stop waits for the delayed result and is delivered exactly once', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-009', 'snapshot-long-turn:60000:text:800')
      const results = collectWsEvents(ws, 'session:result', sid)
      await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })
      await waitUntil(() => daemon.getCommandHistoryFor('sendRaw').some((c) =>
        c.payload.sid === sid && String(c.payload.raw).includes('"subtype":"interrupt"')), 5000, 'interrupt delivered')
      await sendWsRpc(ws, 'session:send', { sessionId: sid, message: 'snapshot-clean-turn:concurrent follow-up' })
      await waitUntil(() => results.frames.length === 2, 10000, 'interrupted result and replacement answer')
      expect(results.frames.map((f) => f.data?.interrupted === true)).toEqual([true, false])
      expect(String(results.frames[1].data?.result)).toContain('concurrent follow-up')
      expect(daemonCmds(sid, 'send')).toBe(1)
      expect(daemonCmds(sid, 'stop')).toBe(0)
      expect(daemonCmds(sid, 'start')).toBe(1)
      results.stop()
    } finally { ws.close() }
  }, 30000)

  it('an ACK without a result falls back to a process stop before any replacement turn', async () => {
    const ws = await connectWs()
    try {
      // `:sticky` — the CLI ACKs but the turn never ends (a tool ignoring its abort).
      const sid = await startLongTurn(ws, 'int-alive-007', 'snapshot-long-turn:60000:text:sticky')
      await waitForStreamedText(sid, 1)

      const firstAt = Date.now()
      expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
      await waitUntil(() => daemonCmds(sid, 'stop') >= 1, 10000, 'daemon stop after missing result')
      expect(Date.now() - firstAt).toBeGreaterThanOrEqual(3000)
      const interrupts = daemon.getCommandHistoryFor('sendRaw')
        .filter((c) => c.payload.sid === sid && String(c.payload.raw).includes('"subtype":"interrupt"'))
      // Exactly one control_request: the escalation did not ask the CLI again.
      expect(interrupts).toHaveLength(1)
      await expectFollowUpAnswered(ws, sid, 'after the escalated stop')
    } finally {
      ws.close()
    }
  }, 40000)

  it('a message queued behind the running turn is cancelled with it and handed back, not run after the Stop', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-010', 'snapshot-long-turn:60000:text')
      await waitForStreamedText(sid, 1)
      const results = collectWsEvents(ws, 'session:result', sid)
      const handedBack = collectWsEvents(ws, 'session:queued-cancelled', sid)
      // Sent mid-turn (a plain composer send, no client uuid): it reaches the CLI's
      // own queue and waits behind the turn.
      const sent = await sendWsRpc(ws, 'session:send', { sessionId: sid, message: 'snapshot-clean-turn:queued behind the turn' })
      expect(sent.ok).toBe(true)
      const queuedId = (sent.payload as { messageId: string }).messageId
      await waitUntil(() => daemonCmds(sid, 'send') >= 1, 10000, 'queued message written to the CLI')
      // Walnut names the line itself, so the CLI can list it when the Stop cancels it.
      const queuedUuid = daemon.getCommandHistoryFor('send').find((c) => c.payload.sid === sid)?.payload.uuid
      expect(typeof queuedUuid).toBe('string')

      expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
      await waitUntil(() => results.frames.length >= 1, 10000, 'interrupted result')
      const request = daemon.getCommandHistoryFor('sendRaw')
        .map((c) => JSON.parse(String(c.payload.raw)) as { request?: Record<string, unknown> })
        .find((raw) => raw.request?.subtype === 'interrupt')
      expect(request?.request).toEqual({ subtype: 'interrupt', cancel_queued: true })
      expect(fsSync.readFileSync(daemon.streamFilePath(sid), 'utf8')).toContain(`"cancelled":["${queuedUuid}"]`)
      // Handed back to the composer exactly once (lifecycle frame and receipt both name it).
      await waitUntil(() => handedBack.frames.length >= 1, 5000, 'queued message handed back')
      await delay(1500)
      handedBack.stop()
      expect(handedBack.frames.map((f) => f.data)).toEqual([{
        sessionId: sid, messageIds: [queuedId], messages: [expect.stringContaining('snapshot-clean-turn:queued behind the turn')],
        // The words as they were sent, for the composer to take back whole (sessions/as-sent.ts).
        asSent: ['snapshot-clean-turn:queued behind the turn'],
      }])
      expect(results.frames.map((f) => String(f.data?.result ?? ''))).not.toContain('queued behind the turn')

      const next = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && String(d.result ?? '').includes('after the cancelled queue'), 15000)
      expect((await sendWsRpc(ws, 'session:send', { sessionId: sid, message: 'snapshot-clean-turn:after the cancelled queue' })).ok).toBe(true)
      await next
      results.stop()
      expect(results.frames.map((f) => (f.data?.interrupted ? 'interrupted' : String(f.data?.result ?? ''))))
        .toEqual(['interrupted', 'after the cancelled queue'])
      expect(daemonCmds(sid, 'stop')).toBe(0)
      expect(daemonCmds(sid, 'start')).toBe(1)
    } finally {
      ws.close()
    }
  }, 40000)

  it('words the phone sent behind the turn it stops stay in the queue as not sent, no resend clock sends them, and Send now runs them once', async () => {
    const ws = await connectWs()
    const v1 = async (method: string, route: string, body?: unknown) => {
      const r = await fetch(`http://localhost:${port}/api/v1${route}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
      return { status: r.status, json: await r.json() as Record<string, unknown> }
    }
    try {
      const sid = await startLongTurn(ws, 'int-alive-010b', 'snapshot-long-turn:60000:text')
      await waitForStreamedText(sid, 1)
      const results = collectWsEvents(ws, 'session:result', sid)
      const ran = () => results.frames.filter((f) => String(f.data?.result ?? '').includes('said on a walk')).length
      const messageId = 'qm-mobile-0a1b2c3d4e5f'
      const sent = await v1('POST', `/sessions/${sid}/messages`, { text: 'snapshot-clean-turn:said on a walk', messageId })
      expect(sent.status, JSON.stringify(sent.json)).toBe(202)
      await waitUntil(() => daemonCmds(sid, 'send') >= 1, 10000, 'the phone message written to the CLI')
      const stop = await v1('POST', `/sessions/${sid}/interrupt`, {})
      expect(stop.status, JSON.stringify(stop.json)).toBe(200)
      const row = async () => (await getQueue(sid)).find((r) => r.id === messageId)
      await waitUntil(async () => (await row())?.status === 'parked', 10000, 'the phone message set aside')
      expect((await row())?.parkedReason).toBe(STOP_PARKED_REASON)
      await sweepDeliveryRetries(Date.now() + 10 * 60_000)
      expect((await row())?.status).toBe('parked')
      expect(ran()).toBe(0)
      const now = await v1('POST', `/messages/${messageId}/send-now`, {})
      expect(now.status, JSON.stringify(now.json)).toBe(200)
      await waitUntil(() => ran() >= 1, 20000, 'the phone message answered')
      await waitUntil(async () => !(await row()), 5000, 'its row gone')
      expect(ran()).toBe(1)
      results.stop()
    } finally {
      ws.close()
    }
  }, 60000)

  it('Stop on a settled turn whose background command still runs stops the process', async () => {
    const ws = await connectWs()
    try {
      const first = waitForWsEvent(ws, 'session:result', (d) => d.taskId === 'int-alive-011', 15000)
      const res = await sendWsRpc(ws, 'session:start', {
        taskId: 'int-alive-011', message: 'backgrounded-test', project: 'Walnut', mode: 'bypass', model: 'opus',
      })
      expect(res.ok).toBe(true)
      const sid = (await first).data!.sessionId as string
      // The turn is over but the detached command keeps the session running.
      await waitUntil(async () => (await getSessionByClaudeId(sid))?.activity === 'Background command running', 5000, 'background command running')
      expect((await getSessionByClaudeId(sid))!.process_status).toBe('running')

      expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
      await waitUntil(() => daemonCmds(sid, 'stop') >= 1, 5000, 'process stop')
      // No turn to abort, so no interrupt request: the command only ends with the process.
      expect(daemon.getCommandHistoryFor('sendRaw').filter((c) =>
        c.payload.sid === sid && String(c.payload.raw).includes('"subtype":"interrupt"'))).toHaveLength(0)
      await expectFollowUpAnswered(ws, sid, 'after stopping the background command')
    } finally {
      ws.close()
    }
  }, 40000)

  it('Stop closes a pending rewind window: the stopped turn already wrote its lines', async () => {
    const ws = await connectWs()
    try {
      const sid = await startLongTurn(ws, 'int-alive-012', 'snapshot-long-turn:60000:text')
      await updateSessionRecord(sid, { pendingResumeSessionAt: 'rewind-anchor-uuid' })
      const aborted = waitForWsEvent(ws, 'session:result', (d) => d.sessionId === sid && d.interrupted === true, 10000)
      expect((await sendWsRpc(ws, 'session:interrupt', { sessionId: sid })).ok).toBe(true)
      await aborted
      await waitUntil(async () => (await getSessionByClaudeId(sid))?.pendingResumeSessionAt === undefined, 5000, 'rewind anchor cleared')
      expect(daemonCmds(sid, 'stop')).toBe(0)
    } finally {
      ws.close()
    }
  }, 30000)
})
