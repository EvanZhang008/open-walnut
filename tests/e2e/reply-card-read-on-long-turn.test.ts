/**
 * A turn longer than the stream evidence's tail window that ended while the leader restarted is still
 * read once, on a real server with only the CLI and its daemon faked (experiment
 * sessions_attach_read_on; providers/attach-evidence.ts readOnPastTailWindow).
 *
 * 2026-12-04, production: the first restart with the read-on on attached 9 sessions and logged "no
 * stream evidence to read on from" for 2 of them, reason tail-window-exhausted: the evidence's fold
 * (core/session-reconcile.ts fetchStreamTailFold) finds no real user line in the last 2 MB and reads
 * at most 2 MB after the watermark, so a turn that streamed more than that since its last judged end
 * and ended in the restart gap was read by nobody. Now the read-on folds the stretch after the
 * watermark itself, up to its own cap, when the file proves the watermark is one of its positions.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-read-on-long-turn'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { LEADER_READ_ON_MAX_BYTES } from '../../src/providers/attach-evidence.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, livenessOfAll, updateSessionRecord } from '../../src/core/session-tracker.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { log } from '../../src/logging/index.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { cliAnswers, cliTakes, filedUnder, flow, of, say, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const streams = fs.mkdtempSync(path.join(os.tmpdir(), 'read-on-long-turn-'))
const savedStreamsDir = process.env.WALNUT_STREAMS_DIR
let daemon: MockDaemon
/** The sessions' CLIs, stood in by processes that live on this machine (freshTask). */
const clis: ChildProcess[] = []
function liveCli(): number {
  const cli = spawn('sleep', ['600'], { stdio: 'ignore' })
  clis.push(cli)
  return cli.pid!
}
let sidSeq = 0
const MB = 1024 * 1024
const VENT = 'The vent opener works again: the wax cylinder was replaced and it opens at 22 degrees.'

beforeAll(async () => {
  process.env.WALNUT_STREAMS_DIR = streams
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000000f0700', title: 'Greenhouse helper', project: 'Garden' })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  daemon = await createMockDaemon({ streamsDir: streams })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Greenhouse work.'
  const put = await fetch(`${flow.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { sessions_attach_read_on: true } }) })
  expect(put.status).toBe(200)
}, 40_000)

afterAll(async () => {
  for (const cli of clis) cli.kill('SIGKILL')
  await daemon.stop().catch(() => {})
  await stopFlow()
  if (savedStreamsDir === undefined) delete process.env.WALNUT_STREAMS_DIR
  else process.env.WALNUT_STREAMS_DIR = savedStreamsDir
  await fsp.rm(streams, { recursive: true, force: true })
})

/** A new task he turned Threads on for, and its session, which the flow's helpers now act on. */
async function freshTask(): Promise<{ sid: string; pid: number }> {
  sidSeq += 1
  const sid = `5e55104a-0000-4000-8000-0000000f07${String(sidSeq).padStart(2, '0')}`
  const pid = liveCli()
  const old = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions
  const fake = old.get(flow.sid)
  old.delete(flow.sid)
  flow.sid = sid
  flow.taskId = (await addTask({ title: `Greenhouse helper ${sidSeq}`, project: 'Garden' })).task.id
  // The daemon holds the CLI before its row says it runs, as a real start's row is written after the
  // daemon spawned it (writeStream writes its stream later). A local row's process is judged on this
  // machine (src/utils/session-liveness.ts isSessionProcessAlive: kill(pid, 0)), not by the daemon,
  // so its pid is a process that lives here: a liveness read at any time (the fleet reads a host when
  // its link connects) finds it, as it finds a real CLI, and repairs nothing.
  daemon.seedSession(sid, { pid, alive: true })
  await createSessionRecord(sid, flow.taskId, 'Garden', WALNUT_HOME, { pid, outputFile: `remote://__local__/${sid}` })
  await updateSessionRecord(sid, { process_status: 'running' })
  expect(await livenessOfAll([(await getSessionByClaudeId(sid))!]), 'a liveness read finds the CLI').toEqual([true])
  await updateTaskRaw(flow.taskId, { phase: 'IN_PROGRESS', session_id: sid }, { source: 'test' })
  const on = await fetch(`${flow.base}/api/tasks/${flow.taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
  old.set(sid, { ...(fake as object), sessionId: sid })
  return { sid, pid }
}

const line = (sid: string) => ({
  init: () => JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' }),
  user: (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, session_id: sid }),
  said: (text: string, id: string) => JSON.stringify({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, session_id: sid }),
  result: (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: sid, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } }),
  idle: () => JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' }),
})

/** Lines of ordinary messages, at least `bytes` in all: a long turn. */
const padding = (sid: string, bytes: number): string[] => {
  const pad = line(sid).said('y'.repeat(16 * 1024), 'msg-pad')
  return Array.from({ length: Math.ceil(bytes / pad.length) + 4 }, () => pad)
}

/**
 * The stream as the CLI wrote it: `judged` the lines the runner before the restart judged (the
 * record's watermark is their end), then `rest`. The record carries the file's epoch, as one the
 * runner wrote does, unless `epoch` names another. Answers the watermark.
 */
async function writeStream(sid: string, pid: number, judged: string[], rest: string[], epoch?: string): Promise<number> {
  const file = path.join(streams, `${sid}.jsonl`)
  const head = judged.map((l) => l + '\n').join('')
  fs.writeFileSync(file, head + rest.map((l) => l + '\n').join(''))
  daemon.seedSession(sid, { pid, alive: true })
  const st = fs.statSync(file)
  const watermark = Buffer.byteLength(head)
  await updateSessionRecord(sid, { consumedOffset: watermark, streamEpoch: epoch ?? `${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}` })
  return watermark
}

async function restartAttach(sid: string): Promise<ClaudeCodeSession> {
  ;(getSessionHookDispatcher() as unknown as { sessionState: Map<string, unknown> }).sessionState.delete(sid)
  return ClaudeCodeSession.attachToExisting((await getSessionByClaudeId(sid))!, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
}

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const lastAttach = (sid: string) => daemon.getAttachHistory().filter((a) => a.sid === sid).at(-1)?.fromOffset
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))

function results(sid: string): string[] {
  const seen: string[] = []
  bus.subscribe(`read-on-long-turn-${sid}`, (e) => {
    const d = e.data as { sessionId?: string; result?: string }
    if (e.name === EventNames.SESSION_RESULT && d.sessionId === sid) seen.push(String(d.result))
  }, { global: true })
  return seen
}

async function heAsks(): Promise<string> {
  await say('Is the greenhouse vent fixed?')
  const rows = await cliTakes()
  const vent = filedUnder(rows[0])
  await cliAnswers(rows)
  return vent
}

/** Log rows of the read-on's refusals and of nothing to read, by message. */
function rows(spy: ReturnType<typeof vi.spyOn>, text: string): Array<Record<string, unknown>> {
  return spy.mock.calls.filter((c) => String(c[0]).includes(text)).map((c) => c[1] as Record<string, unknown>)
}

const JUDGED = (sid: string) => { const L = line(sid); return [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')] }

describe('a turn longer than the evidence\'s tail window, ended in the restart gap', () => {
  it('a 3 MB turn: read on from the watermark, its card line applied and its end live once', async () => {
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    // His line is more than 2 MB before the end, and more than 2 MB sit after the watermark.
    const watermark = await writeStream(sid, pid, JUDGED(sid), [
      L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), ...padding(sid, 3 * MB), L.said(card, 'msg-vent'), L.result(card), L.idle(),
    ])
    const seen = results(sid)
    const warn = vi.spyOn(log.session, 'warn')
    const info = vi.spyOn(log.session, 'info')
    try {
      const session = await restartAttach(sid)
      expect(lastAttach(sid), 'read on from the watermark').toBe(watermark)
      expect(rows(info, 'read-on fold after the watermark'), 'its fold row names the read-on').toEqual([expect.objectContaining({ sessionId: sid, watermark })])
      expect(rows(info, 'whale-turn watermark fold').filter((r) => r.sessionId === sid)).toEqual([])
      await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 15_000, interval: 200 })
      await vi.waitFor(() => { expect(seen).toHaveLength(1) }, { timeout: 10_000, interval: 100 })
      await settle(800)
      expect(seen, 'one live end, with its words').toEqual([card])
      expect(rows(warn, 'no stream evidence to read on from'), 'nothing skipped').toEqual([])
      session.detach()
    } finally { warn.mockRestore(); info.mockRestore() }
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)

  it('the watermark at the file\'s end: nothing to read, no read-on and no warn', async () => {
    const { sid, pid } = await freshTask()
    const L = line(sid)
    const watermark = await writeStream(sid, pid, [...JUDGED(sid).slice(0, 2), ...padding(sid, 3 * MB), L.result('Measured.'), L.idle()], [])
    const info = vi.spyOn(log.session, 'info')
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await restartAttach(sid)
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      expect(rows(info, 'nothing after the watermark')).toEqual([expect.objectContaining({ sessionId: sid, floor: watermark, fileSize: watermark })])
      expect(rows(warn, 'no stream evidence to read on from')).toEqual([])
      expect(rows(warn, 'over the cap')).toEqual([])
      session.detach()
    } finally { info.mockRestore(); warn.mockRestore() }
  }, 90_000)

  it('a record whose epoch is another file\'s: today\'s attach, its card not read, and the warn says why', async () => {
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    await writeStream(sid, pid, JUDGED(sid), [
      L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), ...padding(sid, 3 * MB), L.said(card, 'msg-vent'), L.result(card), L.idle(),
    ], '1:2:3')
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await restartAttach(sid)
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      expect(rows(warn, 'no stream evidence to read on from')).toEqual([expect.objectContaining({ sessionId: sid, reason: 'tail-window-exhausted', why: 'epoch', recordEpoch: '1:2:3' })])
      await settle(1000)
      expect((await thread(vent)).messages[0].answer?.text ?? '').not.toContain('wax cylinder')
      session.detach()
    } finally { warn.mockRestore() }
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)

  it('a stretch over the read-on cap: today\'s attach, and the warn names the span', async () => {
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    const watermark = await writeStream(sid, pid, JUDGED(sid), [
      L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), ...padding(sid, LEADER_READ_ON_MAX_BYTES), L.said(card, 'msg-vent'), L.result(card), L.idle(),
    ])
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await restartAttach(sid)
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      const over = rows(warn, 'over the cap')
      expect(over).toEqual([expect.objectContaining({ sessionId: sid, floor: watermark, cap: LEADER_READ_ON_MAX_BYTES, reason: 'tail-window-exhausted' })])
      expect(over[0]!.span as number).toBeGreaterThan(LEADER_READ_ON_MAX_BYTES)
      expect(rows(warn, 'no stream evidence to read on from')).toEqual([])
      await settle(1000)
      expect((await thread(vent)).messages[0].answer?.text ?? '').not.toContain('wax cylinder')
      session.detach()
    } finally { warn.mockRestore() }
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)
})
