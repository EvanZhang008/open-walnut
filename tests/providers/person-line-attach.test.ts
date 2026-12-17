/**
 * The foreground call a turn waited on when the server restarted, through attachToExisting against
 * a mock daemon (experiment person_line_backgrounds_tool). The attach reads only what the CLI writes
 * next, so the call's tool_use line is never read again: the tail the attach folds names it
 * (SessionTailFold.openCalls), it is read on to the attach's cursor (person-line-adopt.ts) and handed
 * to the session's wait, and a person line written behind it then moves it after the grace.
 *
 * The cases pin the wiring the source ratchet cannot: the cursor the attach takes, the turn read
 * before the attach, a call that returned while the attach ran (never adopted), and a tail whose
 * last line was still being written when the fold read it (the read on starts at the fold's last
 * whole line, so the call is still adopted).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/daemon-file-reader.js', async () => (await import('../helpers/mock-local-daemon-reader.js')).mockLocalDaemonReader())

import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { DaemonFileReader } from '../../src/core/daemon-file-reader.js'
import { fetchStreamTailFold } from '../../src/core/session-reconcile.js'
import { bus } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask } from '../../src/core/task-manager.js'
import { enqueueMessage, resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { PERSON_LINE_GRACE_MS } from '../../src/providers/person-line-wait.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import type { SessionRecord } from '../../src/core/types.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const streams = fs.mkdtempSync(path.join(os.tmpdir(), 'person-line-attach-'))
let daemon: MockDaemon
const savedStreamsDir = process.env.WALNUT_STREAMS_DIR

beforeAll(async () => {
  process.env.WALNUT_STREAMS_DIR = streams
  daemon = await createMockDaemon({ streamsDir: streams })
})
afterAll(async () => {
  await endKeptWork()
  await daemon.stop().catch(() => {})
  if (savedStreamsDir === undefined) delete process.env.WALNUT_STREAMS_DIR
  else process.env.WALNUT_STREAMS_DIR = savedStreamsDir
  await fsp.rm(streams, { recursive: true, force: true })
})
beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  resetCache()
  resetLineConsumption()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  await updateConfig({ experimental: { person_line_backgrounds_tool: true } } as never)
})
afterEach(async () => {
  await endKeptWork()
  vi.restoreAllMocks()
  bus.clear()
  resetCache()
  resetLineConsumption()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

const user = (text: string) => JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: text } })
const toolUse = (id: string, command: string, parent: string | null = null) => JSON.stringify({
  type: 'assistant', parent_tool_use_id: parent,
  message: { id: `msg-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] },
})
const toolResult = (id: string) => JSON.stringify({
  type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
})

type Wait = { snapshot(): { calls: string[] }; deps: Record<string, unknown> }
const waitOf = (s: ClaudeCodeSession) => (s as unknown as { _personLineWait: Wait })._personLineWait
const streamOf = (sid: string) => path.join(streams, `${sid}.jsonl`)

/** The stream as the restart left it: a turn whose Bash call is running. */
function seed(sid: string, pid: number, extra = ''): string {
  const content = [user('build it'), toolUse('toolu-build', 'bun run build')].map((l) => l + '\n').join('') + extra
  fs.writeFileSync(streamOf(sid), content)
  daemon.seedSession(sid, { pid, alive: true })
  return content
}

/** While the attach's evidence reads the tail, the CLI writes `more` (once, after that read). */
function writesDuringAttach(sid: string, more: string): void {
  const read = DaemonFileReader.prototype.readFileRange
  let done = false
  vi.spyOn(DaemonFileReader.prototype, 'readFileRange').mockImplementation(async function (this: DaemonFileReader, p: string, start: number) {
    const res = await read.call(this, p, start)
    if (!done && p.endsWith(`${sid}.jsonl`)) { done = true; fs.appendFileSync(streamOf(sid), more) }
    return res
  })
}

/** A leader's attach (future only, no read-on) to a live CLI mid-turn; the daemon's cursor is `cursor`. */
async function attach(sid: string, pid: number, cursor: number): Promise<ClaudeCodeSession> {
  const { task } = await addTask({ title: `Person line attach ${sid}` })
  await createSessionRecord(sid, task.id, 'proj', '/tmp', { pid, outputFile: `remote://__local__/${sid}`, messageCount: 1, initialProcessStatus: 'running' })
  // This process named its lines before the restart: a line written now waits for its word.
  await updateSessionRecord(sid, { lineLifecyclePid: pid })
  daemon.attachCursor = cursor
  try {
    return await ClaudeCodeSession.attachToExisting((await getSessionByClaudeId(sid)) as SessionRecord, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
  } finally { daemon.attachCursor = null }
}

/** A person line written into the attached session, and the control requests it sends, with the wait's clock driven here. */
async function personLineBehind(session: ClaudeCodeSession, sid: string) {
  const raw: Array<Record<string, unknown>> = []
  // The line and the request go no further than here: the mock daemon has no CLI reading a pipe.
  type Io = { writeMessage(m: string, o?: { onDispatch?: () => void }): Promise<boolean>; writeRaw(line: string): Promise<boolean> }
  const transport = (session as unknown as { _transport: Io })._transport
  vi.spyOn(transport, 'writeMessage').mockImplementation(async (_m, o) => { o?.onDispatch?.(); return true })
  vi.spyOn(transport, 'writeRaw').mockImplementation(async (line) => { raw.push(JSON.parse(line.trim())); return true })
  let now = Date.now()
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  Object.assign(waitOf(session).deps, {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t },
    clearTimer: (t: { live: boolean }) => { t.live = false },
  })
  const runner = new SessionRunner(MOCK_CLI)
  const internals = runner as unknown as { sessions: Map<string, ClaudeCodeSession>; injectMidTurn(sid: string): Promise<void> }
  internals.sessions.set(`person-line-attach-${sid}`, session)
  await enqueueMessage(sid, 'is my build still going?', { sentBy: 'person' })
  await internals.injectMidTurn(sid)
  now += PERSON_LINE_GRACE_MS
  for (const t of timers.filter((x) => x.live && x.at <= now)) { t.live = false; t.fn() }
  return () => raw.filter((r) => r.type === 'control_request' && (r.request as { subtype?: string })?.subtype === 'background_tasks')
}

describe('attachToExisting knows the foreground call its turn waits on', () => {
  it('adopts the running call and moves it for a person line that waits the grace', async () => {
    const sid = 'pla-adopt-0001'
    const content = seed(sid, 7101)
    const session = await attach(sid, 7101, Buffer.byteLength(content))
    await vi.waitFor(() => expect(waitOf(session).snapshot().calls).toEqual(['toolu-build']))
    const asked = await personLineBehind(session, sid)
    await vi.waitFor(() => expect(asked()).toHaveLength(1))
    expect(asked()[0].request).toEqual({ subtype: 'background_tasks', tool_use_id: 'toolu-build' })
  })

  it('a call whose result the CLI wrote while the attach ran is not adopted', async () => {
    const sid = 'pla-returned-0002'
    const content = seed(sid, 7102)
    const more = toolResult('toolu-build') + '\n'
    writesDuringAttach(sid, more)
    const gapReads = vi.spyOn(DaemonFileReader.prototype, 'readRangeBytes')
    const session = await attach(sid, 7102, Buffer.byteLength(content + more))
    // The read on to the cursor ran, from the fold's end, and found the call returned.
    await vi.waitFor(() => expect(gapReads.mock.calls.some(([p, start]) => String(p).endsWith(`${sid}.jsonl`) && start === Buffer.byteLength(content))).toBe(true))
    // The adoption goes on from that read's answer: wait for the answer, then the few steps after it.
    const gapRead = gapReads.mock.results.find((_, i) => String(gapReads.mock.calls[i][0]).endsWith(`${sid}.jsonl`) && gapReads.mock.calls[i][1] === Buffer.byteLength(content))!
    await gapRead.value
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(waitOf(session).snapshot().calls).toEqual([])
    // With no open call the due check picks nothing to move before its first await (person-line-wait.ts check).
    const asked = await personLineBehind(session, sid)
    expect(asked()).toHaveLength(0)
  })

  it('a tail whose last line was half written when the fold read it still hands the call over', async () => {
    const sid = 'pla-partial-0003'
    const inner = toolUse('toolu-inner', 'curl example.org', 'toolu-build')
    const half = inner.slice(0, 40)
    const content = seed(sid, 7103, half)
    // The fold reads whole lines only: its calls hold at the end of the last one, not at the file's size.
    const folded = await fetchStreamTailFold(sid, null)
    expect(typeof folded).toBe('object')
    if (typeof folded === 'object') {
      expect(folded.fileSize).toBe(Buffer.byteLength(content))
      expect(folded.fold.openCallsAt).toBe(Buffer.byteLength(content) - Buffer.byteLength(half))
    }
    const rest = inner.slice(40) + '\n'
    writesDuringAttach(sid, rest)
    const session = await attach(sid, 7103, Buffer.byteLength(content + rest))
    await vi.waitFor(() => expect(waitOf(session).snapshot().calls).toEqual(['toolu-build']))
  })
})
