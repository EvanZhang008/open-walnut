/**
 * An attach of a session this host judges itself reads what its CLI wrote while no runner read it
 * from the last turn end it judged (attach-evidence.ts judgedReplayFloor), through attachToExisting
 * against a mock daemon: the turn that ended in the gap is judged once, the turn judged before it is
 * a replay. A session the leader judges keeps today's future-only attach.
 *
 * 2026-11-23: after a restart of a host's service, a same-host send's turn ended before the host's
 * runner attached again; the future-only attach skipped it and nobody judged it.
 *
 * Every case runs once per phase of the host's copy of the task: what the replay says must not hang
 * on it (review of 3279a329e4: at IN_PROGRESS a replay from a result's end made up an empty turn end
 * on that result's companion idle, and the real one was not said).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

const own = vi.hoisted(() => ({ hostKey: '' }))

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/daemon-file-reader.js', async () => (await import('../helpers/mock-local-daemon-reader.js')).mockLocalDaemonReader())
vi.mock('../../src/core/sessions/session-row-owner.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/sessions/session-row-owner.js')>()),
  thisHostKey: () => own.hostKey,
}))

import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { lineBeingRead, setSaidLines, setToldLines } from '../../src/core/session-channel/host-judged-lines.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import type { SessionRecord } from '../../src/core/types.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { LEADER_READ_ON_MAX_BYTES } from '../../src/providers/attach-evidence.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { log } from '../../src/logging/index.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const streams = fs.mkdtempSync(path.join(os.tmpdir(), 'judged-replay-'))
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
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
})
afterEach(async () => {
  await endKeptWork()
  bus.clear()
  own.hostKey = ''
  setToldLines(null)
  setSaidLines(null)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

const toolUse = (id: string) => JSON.stringify({ type: 'assistant', message: { id: `msg-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } })
const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
const result = (sid: string, text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 10, num_turns: 1, result: text, session_id: sid })
const idle = () => JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' })

/** A stream with two turns: the first judged (the watermark is its result's end), the second written while no runner read it. */
function seed(sid: string, pid: number, secondTurn: boolean): { watermark: number } {
  const first = [user('ROUND one'), result(sid, 'echo: ROUND one')].map((l) => l + '\n').join('')
  const watermark = Buffer.byteLength(first)
  const rest = [idle(), ...(secondTurn ? [user('ROUND two'), result(sid, 'echo: ROUND two'), idle()] : [])].map((l) => l + '\n').join('')
  fs.writeFileSync(path.join(streams, `${sid}.jsonl`), first + rest)
  daemon.seedSession(sid, { pid, alive: true })
  return { watermark }
}

const PHASES = ['TODO', 'IN_PROGRESS', 'NEED_ACTION', 'COMPLETE'] as const
type Phase = typeof PHASES[number]

async function attach(sid: string, pid: number, watermark: number, phase: Phase, judge: 'host' | 'leader' = 'host'): Promise<ClaudeCodeSession> {
  const { task } = await addTask({ title: `Judged replay ${sid}` })
  // The host's copy of the task, whatever it says (a copy behind the leader's, a task that stays in progress).
  await updateTaskRaw(task.id, { phase })
  await createSessionRecord(sid, task.id, 'proj', '/tmp', { pid, outputFile: `remote://__local__/${sid}`, messageCount: 1 })
  const row = (await getSessionByClaudeId(sid))!
  const record = (judge === 'host' ? { ...row, judge: 'host', host: '__local__', consumedOffset: watermark } : { ...row, consumedOffset: watermark }) as SessionRecord
  return ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
}

function resultsOf(sid: string): string[] {
  const out: string[] = []
  bus.subscribe(`judged-replay-${sid}`, (e) => {
    const d = e.data as { sessionId?: string; result?: unknown }
    if (e.name === EventNames.SESSION_RESULT && d.sessionId === sid) out.push(String(d.result))
  }, { global: true })
  return out
}

function eventsOf(sid: string, name: string): number[] {
  const out: number[] = []
  bus.subscribe(`judged-replay-${name}-${sid}`, (e) => {
    if (e.name === name && (e.data as { sessionId?: string }).sessionId === sid) out.push(1)
  }, { global: true })
  return out
}

/** A stream whose second turn was running at the restart: its tool call was told, its end came while no runner read. */
function seedMidTurn(sid: string, pid: number): { watermark: number; told: number; end: number } {
  const lines = [user('ROUND one'), result(sid, 'echo: ROUND one'), idle(), user('ROUND two'), toolUse('toolu_told'), result(sid, 'echo: ROUND two'), idle()]
  const ends: number[] = []
  let at = 0
  for (const l of lines) { at += Buffer.byteLength(l) + 1; ends.push(at) }
  fs.writeFileSync(path.join(streams, `${sid}.jsonl`), lines.map((l) => l + '\n').join(''))
  daemon.seedSession(sid, { pid, alive: true })
  return { watermark: ends[1]!, told: ends[4]!, end: ends[5]! }
}

/** A turn whose own result (an error) was withheld while its agent ran: the told line stayed below that result (claude-code-session.ts readOffset). */
function seedHeld(sid: string, pid: number): { watermark: number; told: number } {
  const started = JSON.stringify({ type: 'system', subtype: 'task_started', session_id: sid, task_id: 'agent-a', task_type: 'local_agent', description: 'agent-a' })
  const failed = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 10, num_turns: 1, result: 'held: rate limit', session_id: sid, total_cost_usd: 0.02 })
  const done = JSON.stringify({ type: 'system', subtype: 'task_notification', session_id: sid, task_id: 'agent-a', status: 'completed' })
  const lines = [user('ROUND one'), result(sid, 'echo: ROUND one'), idle(), user('ROUND held'), started, failed, done, idle()]
  const ends: number[] = []
  let at = 0
  for (const l of lines) { at += Buffer.byteLength(l) + 1; ends.push(at) }
  fs.writeFileSync(path.join(streams, `${sid}.jsonl`), lines.map((l) => l + '\n').join(''))
  daemon.seedSession(sid, { pid, alive: true })
  return { watermark: ends[1]!, told: ends[4]! }
}

/** Assistant messages of 16 KB each, at least `bytes` in all: a long turn's ordinary lines. */
function padding(bytes: number): string[] {
  const pad = JSON.stringify({ type: 'assistant', message: { id: 'msg-pad', role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(16 * 1024) }] } })
  return Array.from({ length: Math.ceil(bytes / pad.length) + 4 }, () => pad)
}

const lastAttach = (sid: string) => daemon.getAttachHistory().filter((a) => a.sid === sid).at(-1)?.fromOffset
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.each(PHASES)('attaching a session this host judges (its task copy at %s)', (phase) => {
  const id = (s: string) => `${s}-${phase.toLowerCase()}`
  it('a turn running at the restart is read on from the line the leader was told: its end is said once, its told part not again', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-mid-turn')
    const { watermark, told } = seedMidTurn(sid, 6111)
    setToldLines((s) => (s === sid ? { v: told } : undefined))
    const results = resultsOf(sid)
    const tools = eventsOf(sid, EventNames.SESSION_TOOL_USE)
    const session = await attach(sid, 6111, watermark, phase)
    expect(lastAttach(sid)).toBe(told)
    await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
    await settle(300)
    expect(results).toEqual(['echo: ROUND two'])
    expect(tools, 'the tool call the leader already heard').toEqual([])
    session.detach()

    // The control: with no told line (a log from before it) the same stream is read from the judged turn end, tool call included.
    const sid2 = id('jr-mid-turn-untold')
    const m2 = seedMidTurn(sid2, 6115)
    const tools2 = eventsOf(sid2, EventNames.SESSION_TOOL_USE)
    const again = await attach(sid2, 6115, m2.watermark, phase)
    expect(lastAttach(sid2)).toBe(m2.watermark)
    await vi.waitFor(() => expect(tools2.length).toBe(1), { timeout: 5_000 })
    again.detach()
  })

  it('a result withheld for an agent at the restart is read again from below it: the turn ends once, with its own outcome', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-held')
    const { watermark, told } = seedHeld(sid, 6116)
    setToldLines((s) => (s === sid ? { v: told } : undefined))
    const outcomes: Array<{ result: string; isError: unknown }> = []
    bus.subscribe(`judged-replay-held-${sid}`, (e) => {
      const d = e.data as { sessionId?: string; result?: unknown; isError?: unknown }
      if (e.name === EventNames.SESSION_RESULT && d.sessionId === sid) outcomes.push({ result: String(d.result), isError: d.isError })
    }, { global: true })
    const session = await attach(sid, 6116, watermark, phase)
    expect(lastAttach(sid)).toBe(told)
    await vi.waitFor(() => expect(outcomes.length).toBeGreaterThan(0), { timeout: 5_000 })
    await settle(300)
    expect(outcomes).toEqual([{ result: 'held: rate limit', isError: true }])
    session.detach()
  })

  it('the result\'s fact was told but the record\'s watermark was not written (a crash between): the turn is not said twice', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-crash-window')
    const { watermark, end } = seedMidTurn(sid, 6112)
    setToldLines((s) => (s === sid ? { v: end, end: true } : undefined))
    const results = resultsOf(sid)
    const session = await attach(sid, 6112, watermark, phase)
    expect(lastAttach(sid)).toBe(end)
    await settle(500)
    expect(results).toEqual([])
    session.detach()
  })

  it('the record\'s watermark was written but the result\'s fact was not: the turn is read again and said once', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-reverse-window')
    const { watermark, end } = seedMidTurn(sid, 6113)
    setToldLines((s) => (s === sid ? { v: watermark, end: true } : undefined))
    const results = resultsOf(sid)
    const session = await attach(sid, 6113, end, phase)
    expect(lastAttach(sid)).toBe(watermark)
    await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
    session.detach()
  })

  it('a CLI the daemon resumed itself while the service was down (its row stopped, a stale pid) is attached with the runtime\'s pid, and its turn judged', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-resumed')
    const { watermark } = seedMidTurn(sid, 6114)
    const { task } = await addTask({ title: 'Resumed by the daemon' })
    await updateTaskRaw(task.id, { phase })
    await createSessionRecord(sid, task.id, 'proj', '/tmp', { pid: 1, outputFile: `remote://__local__/${sid}`, messageCount: 1 })
    await updateSessionRecord(sid, { judge: 'host', host: '__local__', process_status: 'stopped', consumedOffset: watermark } as Partial<SessionRecord>)
    expect(await getSessionByClaudeId(sid)).toMatchObject({ judge: 'host', host: '__local__', process_status: 'stopped' })
    const results = resultsOf(sid)
    const runner = new SessionRunner(MOCK_CLI)
    runner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
    const session = await runner.attachOwnLive(sid, 6114)
    expect(session, 'attached').toBeTruthy()
    expect(lastAttach(sid)).toBe(watermark)
    await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
    session!.detach()
  })

  it('a turn that ended while no runner read it is replayed from the last judged turn end and judged once', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-own-gap')
    const { watermark } = seed(sid, 6101, true)
    const results = resultsOf(sid)
    const session = await attach(sid, 6101, watermark, phase)
    expect(lastAttach(sid), 'the attach reads from the judged position').toBe(watermark)
    await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
    await vi.waitFor(() => expect((session as unknown as { _consumedOffset: number })._consumedOffset).toBeGreaterThan(watermark))
    await settle(300)
    expect(results, 'the turn judged before the restart is a replay').toEqual(['echo: ROUND two'])
    expect((session as unknown as { _consumedOffset: number })._consumedOffset).toBeGreaterThan(watermark)
    session.detach()
  })

  it('no unjudged result past the watermark: the attach takes what comes next, as before', async () => {
    own.hostKey = '__local__'
    const sid = id('jr-own-quiet')
    const { watermark } = seed(sid, 6102, false)
    const results = resultsOf(sid)
    const session = await attach(sid, 6102, watermark, phase)
    expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
    await settle(300)
    expect(results).toEqual([])
    session.detach()
  })

  it('a session this server does not judge as its host keeps the future-only attach (the switch off: today\'s behaviour)', async () => {
    own.hostKey = ''
    const sid = id('jr-leader')
    const { watermark } = seed(sid, 6103, true)
    const results = resultsOf(sid)
    const session = await attach(sid, 6103, watermark, phase)
    expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
    await settle(300)
    expect(results).toEqual([])
    session.detach()
  })

  // Its twin with the experiment on (sessions_attach_read_on): the leader reads on from the judged turn end.
  it('a session this server does not judge as its host reads on from its last judged turn end (the switch on)', async () => {
    own.hostKey = ''
    await updateConfig({ experimental: { sessions_attach_read_on: true } } as never)
    const sid = id('jr-leader-on')
    const { watermark } = seed(sid, 6104, true)
    const results = resultsOf(sid)
    const session = await attach(sid, 6104, watermark, phase, 'leader')
    expect(lastAttach(sid)).toBe(watermark)
    await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
    await settle(300)
    expect(results, 'said once').toEqual(['echo: ROUND two'])
    session.detach()
  })
})

/**
 * 2026-12-04: a leader restart (a deploy) left a reply and its result written while no runner read
 * them; the future-only attach skipped both and the reply's card line was never read. With the
 * experiment on, the leader reads on from its last judged turn end, inside bounds: a position in this
 * file, a stretch of at most LEADER_READ_ON_MAX_BYTES, and what it reads again is never drawn again
 * (caughtUp) nor acted on as now (late), save the turn's end itself.
 */
describe('a session the leader runs itself, attached after its restart (experiment sessions_attach_read_on)', () => {
  beforeEach(async () => {
    own.hostKey = ''
    await updateConfig({ experimental: { sessions_attach_read_on: true } } as never)
  })

  it('reads the turn written in the gap once: its lines marked caught up, its end not late, a line after the catch-up live', async () => {
    const sid = 'jr-lead-catchup'
    const { watermark } = seedMidTurn(sid, 6130)
    const marks: Array<[string, boolean | undefined, boolean | undefined]> = []
    bus.subscribe(`judged-replay-marks-${sid}`, (e) => {
      if ((e.data as { sessionId?: string }).sessionId !== sid) return
      if (e.name === EventNames.SESSION_TOOL_USE || e.name === EventNames.SESSION_RESULT) marks.push([e.name, e.caughtUp, e.late])
    }, { global: true })
    const session = await attach(sid, 6130, watermark, 'IN_PROGRESS', 'leader')
    expect(lastAttach(sid)).toBe(watermark)
    await vi.waitFor(() => expect(marks.filter((m) => m[0] === EventNames.SESSION_RESULT).length).toBe(1), { timeout: 5_000 })
    expect(marks.filter((m) => m[0] === EventNames.SESSION_TOOL_USE), 'the tool call read again: not drawn, not now').toEqual([[EventNames.SESSION_TOOL_USE, true, true]])
    expect(marks.filter((m) => m[0] === EventNames.SESSION_RESULT), 'the turn end: its first reading, not late').toEqual([[EventNames.SESSION_RESULT, true, undefined]])
    // A line the CLI writes after the attach read its file is the session's now.
    fs.appendFileSync(path.join(streams, `${sid}.jsonl`), toolUse('toolu_live') + '\n')
    await vi.waitFor(() => expect(marks.length).toBe(3), { timeout: 5_000 })
    expect(marks[2]).toEqual([EventNames.SESSION_TOOL_USE, undefined, undefined])
    session.detach()
  })

  // Every running session goes through this at every server restart, so a warn here is one per session
  // per restart (2026-12-23: 218 a day, and the log-spike alarm rang). Any warn fails it, not one wording.
  it('a healthy attach warns about nothing: its next turn opens and ends once', async () => {
    const sid = 'jr-lead-quiet-attach'
    const ends = writeLines(sid, 6131, [init(sid), user('ROUND one'), result(sid, 'echo: ROUND one'), idle(), init(sid), user('ROUND two'), result(sid, 'echo: ROUND two'), idle()])
    const results = resultsOf(sid)
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await attach(sid, 6131, ends[2]!, 'IN_PROGRESS', 'leader')
      expect(lastAttach(sid)).toBe(ends[2])
      await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
      expect(warn.mock.calls.filter((c) => (c[1] as { sessionId?: string } | undefined)?.sessionId === sid)).toEqual([])
      session.detach()
    } finally { warn.mockRestore() }
  })

  it('a turn opened by a process taken for ended still warns, and its result still goes out', async () => {
    const sid = 'jr-lead-wrong-exit'
    const ends = writeLines(sid, 6132, [init(sid), user('ROUND one'), result(sid, 'echo: ROUND one'), idle()])
    const results = resultsOf(sid)
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await attach(sid, 6132, ends[2]!, 'IN_PROGRESS', 'leader')
      const inside = session as unknown as { _active: boolean; resultEmitted: boolean }
      inside._active = false
      inside.resultEmitted = true
      fs.appendFileSync(path.join(streams, `${sid}.jsonl`), [init(sid), user('ROUND two'), result(sid, 'echo: ROUND two')].map((l) => l + '\n').join(''))
      await vi.waitFor(() => expect(results).toEqual(['echo: ROUND two']), { timeout: 5_000 })
      expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('new init while resultEmitted=true')).length).toBe(1)
      session.detach()
    } finally { warn.mockRestore() }
  })

  it('a stretch over the cap is not read: future lines only, as before, and one log row names its span', async () => {
    const sid = 'jr-lead-over-cap'
    const first = [user('ROUND one'), result(sid, 'echo: ROUND one')].map((l) => l + '\n').join('')
    const watermark = Buffer.byteLength(first)
    // A long turn of ordinary lines (messages of 16 KB each) past the cap, then a short one.
    const turn = [idle(), user('ROUND big'), ...padding(LEADER_READ_ON_MAX_BYTES), result(sid, 'echo: ROUND big'), idle(), user('ROUND last'), result(sid, 'echo: ROUND last'), idle()]
    fs.writeFileSync(path.join(streams, `${sid}.jsonl`), first + turn.map((l) => l + '\n').join(''))
    daemon.seedSession(sid, { pid: 6131, alive: true })
    const results = resultsOf(sid)
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await attach(sid, 6131, watermark, 'IN_PROGRESS', 'leader')
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      const rows = warn.mock.calls.filter((c) => String(c[0]).includes('over the cap'))
      expect(rows).toHaveLength(1)
      expect(rows[0]![1]).toMatchObject({ sessionId: sid, cap: LEADER_READ_ON_MAX_BYTES, floor: watermark })
      expect((rows[0]![1] as { span: number }).span).toBeGreaterThan(LEADER_READ_ON_MAX_BYTES)
      await settle(300)
      expect(results).toEqual([])
      session.detach()
    } finally { warn.mockRestore() }
  })

  it('a turn longer than the stream evidence reads (no fold of it): future lines only, as before, and one log row says why', async () => {
    const sid = 'jr-lead-whale'
    const first = [user('ROUND one'), result(sid, 'echo: ROUND one')].map((l) => l + '\n').join('')
    const watermark = Buffer.byteLength(first)
    const turn = [idle(), user('ROUND whale'), ...padding(3 * 1024 * 1024), result(sid, 'echo: ROUND whale'), idle()]
    fs.writeFileSync(path.join(streams, `${sid}.jsonl`), first + turn.map((l) => l + '\n').join(''))
    daemon.seedSession(sid, { pid: 6134, alive: true })
    const results = resultsOf(sid)
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await attach(sid, 6134, watermark, 'IN_PROGRESS', 'leader')
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      const rows = warn.mock.calls.filter((c) => String(c[0]).includes('no stream evidence to read on from'))
      expect(rows).toHaveLength(1)
      expect(rows[0]![1]).toMatchObject({ sessionId: sid, reason: 'tail-window-exhausted', floor: watermark })
      await settle(300)
      expect(results).toEqual([])
      session.detach()
    } finally { warn.mockRestore() }
  })

  it('nothing past the judged turn end, or a watermark of another file: future lines only', async () => {
    const quiet = 'jr-lead-quiet'
    const q = seed(quiet, 6132, false)
    const s1 = await attach(quiet, 6132, q.watermark, 'IN_PROGRESS', 'leader')
    expect(lastAttach(quiet)).toBe(Number.MAX_SAFE_INTEGER)
    s1.detach()

    const other = 'jr-lead-other-file'
    const o = seed(other, 6133, true)
    const { task } = await addTask({ title: 'Another file' })
    await createSessionRecord(other, task.id, 'proj', '/tmp', { pid: 6133, outputFile: `remote://__local__/${other}`, messageCount: 1 })
    const record = { ...(await getSessionByClaudeId(other))!, consumedOffset: o.watermark, streamEpoch: '1:2:3' } as SessionRecord
    const results = resultsOf(other)
    const s2 = await ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
    expect(lastAttach(other)).toBe(Number.MAX_SAFE_INTEGER)
    await settle(300)
    expect(results).toEqual([])
    s2.detach()
  })
})

/** Lines and their ends, written as a session's stream. */
function writeLines(sid: string, pid: number, lines: string[]): number[] {
  const ends: number[] = []
  let at = 0
  for (const l of lines) { at += Buffer.byteLength(l) + 1; ends.push(at) }
  fs.writeFileSync(path.join(streams, `${sid}.jsonl`), lines.map((l) => l + '\n').join(''))
  daemon.seedSession(sid, { pid, alive: true })
  return ends
}
const askUser = (id: string) => JSON.stringify({ type: 'assistant', message: { id: `msg-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: 'Which bed first?', header: 'Bed', multiSelect: false, options: [{ label: 'North', description: 'n' }, { label: 'South', description: 's' }] }] } }] } })
const running = () => JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'running' })
/** The CLI's init line, which it writes at the start of every turn. */
const init = (sid: string) => JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' })

/**
 * Review round 1 of the read-on (2026-12-04): what a window may say live, and what a line read
 * again may write or start.
 */
describe('a leader\'s read-on, bounded (review round 1)', () => {
  beforeEach(async () => {
    own.hostKey = ''
    await updateConfig({ experimental: { sessions_attach_read_on: true } } as never)
  })

  it('M2: a watermark of 0 (the stale-watermark heal writes it) is no judged turn end: today\'s attach, one log row, no old end said', async () => {
    const sid = 'jr-lead-zero'
    writeLines(sid, 6140, [1, 2, 3].flatMap((i) => [running(), user(`Old question ${i}`), result(sid, `Old answer ${i}`), idle()]))
    const results = resultsOf(sid)
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await attach(sid, 6140, 0, 'IN_PROGRESS', 'leader')
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('a watermark of 0'))).toHaveLength(1)
      await settle(500)
      expect(results).toEqual([])
      session.detach()
    } finally { warn.mockRestore() }
  })

  it('M2: a window with two turn ends: the first says its card lines only (no result event), the last is live, each once', async () => {
    const sid = 'jr-lead-two-ends'
    const ends = writeLines(sid, 6141, [
      running(), init(sid), user('ROUND one'), result(sid, 'echo: ROUND one'), idle(),
      running(), init(sid), user('ROUND two'), result(sid, 'echo: ROUND two'), idle(),
      running(), init(sid), user('ROUND three'), result(sid, 'echo: ROUND three'), idle(),
    ])
    const results = resultsOf(sid)
    const earlier: Array<{ result: unknown; withheld: unknown; late: unknown }> = []
    bus.subscribe(`judged-replay-earlier-${sid}`, (e) => {
      const d = e.data as { sessionId?: string; source?: string; result?: unknown; withheld?: unknown }
      if (e.name === EventNames.SESSION_TURN_SETTLED && d.sessionId === sid) earlier.push({ result: d.source === 'earlier-result' ? d.result : `other:${d.source}`, withheld: d.withheld, late: e.late })
    }, { global: true })
    const session = await attach(sid, 6141, ends[4]!, 'IN_PROGRESS', 'leader')
    expect(lastAttach(sid)).toBe(ends[4])
    await vi.waitFor(() => expect(results).toEqual(['echo: ROUND three']), { timeout: 5_000 })
    await settle(300)
    expect(results, 'only the window\'s last end is a result event').toEqual(['echo: ROUND three'])
    expect(earlier, 'the earlier end: its card lines only, once, as a turn end (not late)').toEqual([{ result: 'echo: ROUND two', withheld: true, late: undefined }])
    session.detach()
  })

  it('M3: a caught-up AskUserQuestion call writes nothing into the live CLI; the same call live still does', async () => {
    await updateConfig({ session: { permission_prompt: false } } as never)
    const sid = 'jr-lead-ask'
    const ends = writeLines(sid, 6142, [running(), user('ROUND one'), result(sid, 'echo: ROUND one'), idle(), running(), user('ROUND ask'), askUser('toolu_ask_old')])
    const sends = () => daemon.getCommandHistoryFor('send').filter((c) => c.payload.sid === sid)
    // The pipe as the real daemon has it while the read-on's lines arrive (the mock can stream them before its attach answer).
    const pipe = vi.spyOn(RemoteSessionManager.prototype, 'hasPipe', 'get').mockReturnValue(true)
    // The correction is written once per turn, after a config read and a module load: count what reaches the transport.
    await import('../../src/core/hooks/registry.js')
    const writes = vi.spyOn(RemoteSessionManager.prototype, 'writeMessage')
    const corrections = () => writes.mock.calls.filter((c) => String(c[0]).includes('non-interactive (-p) mode')).length
    const session = await attach(sid, 6142, ends[3]!, 'IN_PROGRESS', 'leader')
    expect(lastAttach(sid)).toBe(ends[3])
    const tools = eventsOf(sid, EventNames.SESSION_TOOL_USE)
    fs.appendFileSync(path.join(streams, `${sid}.jsonl`), toolUse('toolu_live_probe') + '\n')
    await vi.waitFor(() => expect(tools.length).toBeGreaterThan(0), { timeout: 5_000 })
    await settle(1000)
    expect(corrections(), 'a line read again writes nothing into the CLI').toBe(0)
    expect(sends()).toEqual([])
    // The control: the same call as a live line is answered with the correction.
    fs.appendFileSync(path.join(streams, `${sid}.jsonl`), askUser('toolu_ask_live') + '\n')
    await vi.waitFor(() => expect(corrections()).toBe(1), { timeout: 5_000 })
    await vi.waitFor(() => expect(sends().length).toBe(1), { timeout: 5_000 })
    session.detach()
    writes.mockRestore()
    pipe.mockRestore()
    await updateConfig({ session: { permission_prompt: true } } as never)
  })

  it('S1: what a subscriber starts after a caught-up result (now, or after an await) is live and unmarked', async () => {
    const sid = 'jr-lead-follow-on'
    const ends = writeLines(sid, 6143, [running(), user('ROUND one'), result(sid, 'echo: ROUND one'), idle(), running(), user('ROUND two'), result(sid, 'echo: ROUND two'), idle()])
    const marks: Array<[string, boolean | undefined, boolean | undefined]> = []
    bus.subscribe(`judged-replay-follow-on-${sid}`, (e) => {
      const d = e.data as { sessionId?: string }
      if (d.sessionId !== sid) return
      if (e.name === EventNames.SESSION_RESULT && e.caughtUp) {
        // As the runner's subscriber does after a result: processNext delivers a queued line.
        bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: sid, count: 1, messageIds: ['qm-follow-on'] }, ['main-ai'], { source: 'test' })
        void Promise.resolve().then(() => bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: sid, process_status: 'running' } as never, ['main-ai'], { source: 'test' }))
      }
      if (e.name === EventNames.SESSION_MESSAGES_DELIVERED || e.name === EventNames.SESSION_STATUS_CHANGED) marks.push([e.name, e.caughtUp, e.late])
    }, { global: true })
    const session = await attach(sid, 6143, ends[3]!, 'IN_PROGRESS', 'leader')
    await vi.waitFor(() => expect(marks.filter((m) => m[0] === EventNames.SESSION_MESSAGES_DELIVERED)).toHaveLength(1), { timeout: 5_000 })
    await vi.waitFor(() => expect(marks.some((m) => m[0] === EventNames.SESSION_STATUS_CHANGED && m[1] === undefined && m[2] === undefined)).toBe(true), { timeout: 5_000 })
    expect(marks.filter((m) => m[0] === EventNames.SESSION_MESSAGES_DELIVERED)).toEqual([[EventNames.SESSION_MESSAGES_DELIVERED, undefined, undefined]])
    session.detach()
  })
})

/**
 * 2026-11-25: a result withheld for background work held the told line at its start while the turn's
 * tool calls went on; after a daemon update the attach read them all again from there and the leader
 * heard 119 tool calls twice. The attach takes the furthest line a fact was read from (saidLine): each
 * line below it is handled as said (host-judged-lines.ts readingLine), so the host emitter keeps none
 * of their detail, while the withheld result is still judged once, and a line past it is new.
 */
describe('an attach that reads again tool calls the leader already heard', () => {
  it('handles them as said, still ends the held turn once, and a line past the said line as new', async () => {
    own.hostKey = '__local__'
    const sid = 'jr-held-said'
    const started = JSON.stringify({ type: 'system', subtype: 'task_started', session_id: sid, task_id: 'agent-a', task_type: 'local_agent', description: 'agent-a' })
    const failed = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 10, num_turns: 1, result: 'held: rate limit', session_id: sid, total_cost_usd: 0.02 })
    const done = JSON.stringify({ type: 'system', subtype: 'task_notification', session_id: sid, task_id: 'agent-a', status: 'completed' })
    const lines = [user('ROUND one'), result(sid, 'echo: ROUND one'), idle(), user('ROUND held'), started, failed, toolUse('toolu_a'), toolUse('toolu_b'), toolUse('toolu_new'), done, idle()]
    const ends: number[] = []
    let at = 0
    for (const l of lines) { at += Buffer.byteLength(l) + 1; ends.push(at) }
    const file = path.join(streams, `${sid}.jsonl`)
    fs.writeFileSync(file, lines.map((l) => l + '\n').join(''))
    daemon.seedSession(sid, { pid: 6120, alive: true })
    const st = fs.statSync(file)
    const epoch = `${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}`
    // Told: held at the agent's start. Said: the line of toolu_b, the last fact the leader heard.
    setToldLines((s) => (s === sid ? { epoch, v: ends[4]! } : undefined))
    setSaidLines((s) => (s === sid ? { epoch, v: ends[7]! } : undefined))
    const seen: Array<[string, boolean | undefined]> = []
    const outcomes: string[] = []
    bus.subscribe(`judged-replay-said-${sid}`, (e) => {
      const d = e.data as { sessionId?: string; toolUseId?: string; result?: unknown }
      if (d.sessionId !== sid) return
      if (e.name === EventNames.SESSION_TOOL_USE) seen.push([String(d.toolUseId), lineBeingRead(sid)?.said])
      if (e.name === EventNames.SESSION_RESULT) outcomes.push(String(d.result))
    }, { global: true })
    const session = await attach(sid, 6120, ends[1]!, 'IN_PROGRESS')
    expect(lastAttach(sid)).toBe(ends[4])
    await vi.waitFor(() => expect(outcomes.length).toBeGreaterThan(0), { timeout: 5_000 })
    await settle(300)
    // toolu_a's line is below the said line: said. toolu_b's is the said line itself (its facts go
    // again: never one lost). toolu_new's is past it: new.
    expect(seen).toEqual([['toolu_a', true], ['toolu_b', false], ['toolu_new', false]])
    expect(outcomes).toEqual(['held: rate limit'])
    session.detach()
  })
})
