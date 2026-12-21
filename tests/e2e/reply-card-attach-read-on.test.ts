/**
 * A reply written while the leader restarted is still read for its card, on a real server with only
 * the CLI and its daemon faked (experiment sessions_attach_read_on; providers/claude-code-session.ts
 * attachToExisting and its catch-up window, providers/attach-evidence.ts judgedReplayFloor).
 *
 * 2026-12-04, production: the leader restarted for a deploy while a session it runs itself was in a
 * turn. The runner after the restart attached to its stream for future lines only, so what the CLI
 * wrote while no runner read it was never read: a reply with its card line (and its result, written
 * while a helper still ran) in one case, and in the other the card line of a turn still running at
 * the restart, whose words the hooks held only in the memory the restart cleared. Neither card was
 * written. With the experiment on, the runner reads on from its last judged turn end; each case here
 * fails with it off (today's attach, the control). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-attach-read-on'))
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
const streams = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-read-on-'))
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

const VENT = 'The vent opener works again: the wax cylinder was replaced and it opens at 22 degrees.'
const LAST = 'Both helpers are done with the greenhouse.'

beforeAll(async () => {
  process.env.WALNUT_STREAMS_DIR = streams
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000000f0200', title: 'Greenhouse helper', project: 'Garden' })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  daemon = await createMockDaemon({ streamsDir: streams })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Greenhouse work.'
}, 40_000)

afterAll(async () => {
  for (const cli of clis) cli.kill('SIGKILL')
  await daemon.stop().catch(() => {})
  await stopFlow()
  if (savedStreamsDir === undefined) delete process.env.WALNUT_STREAMS_DIR
  else process.env.WALNUT_STREAMS_DIR = savedStreamsDir
  await fsp.rm(streams, { recursive: true, force: true })
})

/** The experiment as the test wants it, set the way Settings sets it. */
async function readOn(on: boolean): Promise<void> {
  const put = await fetch(`${flow.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { sessions_attach_read_on: on } }) })
  expect(put.status).toBe(200)
}

/** A new task he turned Threads on for, and its session, which the flow's helpers now act on. */
async function freshTask(): Promise<{ sid: string; pid: number }> {
  sidSeq += 1
  const sid = `5e55104a-0000-4000-8000-0000000f02${String(sidSeq).padStart(2, '0')}`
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
  result: (text: string, more: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: sid, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, ...more }),
  idle: () => JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' }),
  started: (id: string) => JSON.stringify({ type: 'system', subtype: 'task_started', session_id: sid, task_id: id, task_type: 'local_agent' }),
  finished: (id: string) => JSON.stringify({ type: 'system', subtype: 'task_notification', session_id: sid, task_id: id, status: 'completed' }),
})

/** Lines of ordinary messages, at least `bytes` in all: a long turn. */
const padding = (sid: string, bytes: number): string[] => {
  const pad = line(sid).said('y'.repeat(16 * 1024), 'msg-pad')
  return Array.from({ length: Math.ceil(bytes / pad.length) + 4 }, () => pad)
}

/**
 * The stream as the CLI wrote it: `judged` the lines the runner before the restart read and judged
 * (its watermark, the record's consumedOffset, is their end), then `rest`. Answers that watermark.
 */
async function writeStream(sid: string, pid: number, judged: string[], rest: string[]): Promise<number> {
  const head = judged.map((l) => l + '\n').join('')
  fs.writeFileSync(path.join(streams, `${sid}.jsonl`), head + rest.map((l) => l + '\n').join(''))
  daemon.seedSession(sid, { pid, alive: true })
  const watermark = Buffer.byteLength(head)
  await updateSessionRecord(sid, { consumedOffset: watermark })
  return watermark
}
const append = (sid: string, lines: string[]) => fs.appendFileSync(path.join(streams, `${sid}.jsonl`), lines.map((l) => l + '\n').join(''))

/** The server restarted: the hooks' memory of the session is gone, and a new runner attaches to its stream. */
async function restartAttach(sid: string): Promise<ClaudeCodeSession> {
  ;(getSessionHookDispatcher() as unknown as { sessionState: Map<string, unknown> }).sessionState.delete(sid)
  return ClaudeCodeSession.attachToExisting((await getSessionByClaudeId(sid))!, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
}

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const lastAttach = (sid: string) => daemon.getAttachHistory().filter((a) => a.sid === sid).at(-1)?.fromOffset
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** What the bus carried for this session: each result, each withheld end, and each drawn reply with its marks. */
function watch(sid: string) {
  const seen = { results: [] as string[], withheld: [] as string[], earlier: [] as string[], followups: [] as string[], deltas: [] as Array<{ delta: string; caughtUp?: true }> }
  bus.subscribe(`attach-read-on-${sid}`, (e) => {
    const d = e.data as { sessionId?: string; result?: string; source?: string; delta?: string }
    if (d.sessionId !== sid) return
    if (e.name === EventNames.SESSION_RESULT) seen.results.push(String(d.result))
    if (e.name === EventNames.SESSION_TURN_SETTLED && d.source === 'withheld-result') seen.withheld.push(String(d.result))
    if (e.name === EventNames.SESSION_TURN_SETTLED && d.source === 'earlier-result') seen.earlier.push(String(d.result))
    if (e.name === EventNames.SESSION_TURN_SETTLED && d.source === 'followup-result') seen.followups.push(String(d.result))
    if (e.name === EventNames.SESSION_TEXT_DELTA && d.delta?.includes('wax cylinder')) seen.deltas.push({ delta: d.delta, ...(e.caughtUp ? { caughtUp: true as const } : {}) })
  }, { global: true })
  return seen
}

/** He asks, the CLI takes his line and answers it: the thread his message went to. */
async function heAsks(): Promise<string> {
  await say('Is the greenhouse vent fixed?')
  const rows = await cliTakes()
  const vent = filedUnder(rows[0])
  await cliAnswers(rows)
  return vent
}

describe('a reply written while the leader restarted', () => {
  for (const on of [true, false]) {
    it(`a reply and its result written in the restart, a helper still running: ${on ? 'its card is read once (the experiment on)' : 'not read (the experiment off: today\'s attach, the control)'}`, async () => {
      await readOn(on)
      const { sid, pid } = await freshTask()
      const vent = await heAsks()
      const L = line(sid)
      const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
      // The turn before his was judged; his turn's lines were written while the leader restarted.
      const watermark = await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
        L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), L.started('agent-a'), L.said(card, 'msg-vent'), L.result(card),
      ])
      const seen = watch(sid)
      const session = await restartAttach(sid)
      expect(lastAttach(sid)).toBe(on ? watermark : Number.MAX_SAFE_INTEGER)
      if (on) {
        await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 10_000, interval: 200 })
        expect(seen.withheld, 'the withheld reply said its end once, with its words').toEqual([card])
        expect(seen.deltas.length, 'the reply read again').toBeGreaterThan(0)
        expect(seen.deltas.every((d) => d.caughtUp), 'and never drawn again').toBe(true)
      }
      // After the attach: the helper ends and a follow-up drains the turn with other words.
      append(sid, [L.finished('agent-a'), L.said(LAST, 'msg-last'), L.result(LAST, { origin: { kind: 'task-notification' } }), L.idle()])
      await vi.waitFor(() => { expect(seen.results.length).toBe(1) }, { timeout: 10_000, interval: 100 })
      await settle(500)
      expect(seen.results, 'the turn ends once').toHaveLength(1)
      const t = await thread(vent)
      if (on) {
        expect(t.messages[0].answer?.text).toContain('wax cylinder')
        expect(seen.withheld, 'said once').toEqual([card])
      } else {
        expect(t.messages[0].answer?.text ?? '').not.toContain('wax cylinder')
      }
      session.detach()
      await settleStatusQuestion(sid, 10_000)
    }, 90_000)

    it(`a turn running across the restart, its card line written before it and its end after: ${on ? 'its card is read (the experiment on)' : 'not read (the experiment off, the control)'}`, async () => {
      await readOn(on)
      const { sid, pid } = await freshTask()
      const vent = await heAsks()
      const L = line(sid)
      const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
      // The old runner streamed his turn's reply before the restart; the restart cleared what the hooks held of it.
      const watermark = await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
        L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), L.said(card, 'msg-vent'),
      ])
      const seen = watch(sid)
      const session = await restartAttach(sid)
      expect(lastAttach(sid)).toBe(on ? watermark : Number.MAX_SAFE_INTEGER)
      if (on) await vi.waitFor(() => { expect(seen.deltas.length).toBeGreaterThan(0) }, { timeout: 10_000, interval: 100 })
      // The turn ends after the attach, on a last message with no card line.
      const DOOR = 'I also oiled the door hinge.'
      append(sid, [L.said(DOOR, 'msg-door'), L.result(DOOR), L.idle()])
      await vi.waitFor(() => { expect(seen.results).toEqual([DOOR]) }, { timeout: 10_000, interval: 100 })
      if (on) {
        await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 10_000, interval: 200 })
        expect(seen.deltas.every((d) => d.caughtUp)).toBe(true)
      } else {
        await settle(1500)
        expect((await thread(vent)).messages[0].answer?.text ?? '').not.toContain('wax cylinder')
      }
      await settle(300)
      expect(seen.results, 'the turn ends once').toEqual([DOOR])
      session.detach()
      await settleStatusQuestion(sid, 10_000)
    }, 90_000)
  }

  it('five read-ons at once: four read on now, the fifth waits for one to end and reads on too', async () => {
    await readOn(true)
    const info = vi.spyOn(log.session, 'info')
    try {
      const five: Array<{ sid: string; watermark: number }> = []
      for (let i = 0; i < 5; i++) {
        const { sid, pid } = await freshTask()
        const L = line(sid)
        const watermark = await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
          L.idle(), L.user(`Is bed ${i + 1} weeded?`), L.init(), L.said(`Bed ${i + 1} is weeded.`, `msg-bed-${i + 1}`), ...padding(sid, 64 * 1024),
        ])
        five.push({ sid, watermark })
      }
      const sessions = await Promise.all(five.map(({ sid }) => restartAttach(sid)))
      for (const { sid, watermark } of five) expect(lastAttach(sid), 'each reads on from its judged turn end').toBe(watermark)
      expect(info.mock.calls.filter((c) => String(c[0]).includes('a read-on waits for one of the open ones to end')).length, 'the fifth waited its turn').toBeGreaterThanOrEqual(1)
      for (const s of sessions) s.detach()
    } finally { info.mockRestore() }
  }, 90_000)

  it('a stretch to read again over the cap: today\'s attach, its card not read, and one log row names the span', async () => {
    await readOn(true)
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    // A long turn nobody read sits before his: the stretch past the judged turn end is over the cap.
    const watermark = await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
      L.idle(), L.user('Measure every bed.'), ...padding(sid, LEADER_READ_ON_MAX_BYTES), L.result('Measured.'), L.idle(),
      L.user('Is the greenhouse vent fixed?'), L.init(), L.said(card, 'msg-vent'), L.result(card), L.idle(),
    ])
    const seen = watch(sid)
    const warn = vi.spyOn(log.session, 'warn')
    try {
      const session = await restartAttach(sid)
      expect(lastAttach(sid)).toBe(Number.MAX_SAFE_INTEGER)
      const rows = warn.mock.calls.filter((c) => String(c[0]).includes('over the cap'))
      expect(rows).toHaveLength(1)
      expect(rows[0]![1]).toMatchObject({ sessionId: sid, floor: watermark, cap: LEADER_READ_ON_MAX_BYTES })
      expect((rows[0]![1] as { span: number }).span).toBeGreaterThan(LEADER_READ_ON_MAX_BYTES)
      await settle(1000)
      expect(seen.deltas).toEqual([])
      expect((await thread(vent)).messages[0].answer?.text ?? '').not.toContain('wax cylinder')
      session.detach()
    } finally { warn.mockRestore() }
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)
})

/** The calls the runner made to hand this session its next queued line (startFlow spies processNext). */
const handOns = (sid: string) => ((sessionRunner as unknown as { processNext: { mock: { calls: unknown[][] } } }).processNext.mock.calls).filter((c) => c[0] === sid).length

/**
 * Review round 1 of the read-on (2026-12-04): a withheld reply said before a restart is never read
 * again by the drain after one (M1), and a read-on says no old turn end live (M2).
 */
describe('a read-on reads each turn end once, at its own time', () => {
  /** He asks, a helper runs, and the runner says the withheld reply (the read-on of a first restart). */
  async function withheldSaid(): Promise<{ sid: string; vent: string; card: string; seen: ReturnType<typeof watch>; s1: ClaudeCodeSession; L: ReturnType<typeof line> }> {
    await readOn(true)
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    const watermark = await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
      L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), L.started('agent-a'), L.said(card, 'msg-vent'), L.result(card),
    ])
    const seen = watch(sid)
    const s1 = await restartAttach(sid)
    await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 10_000, interval: 200 })
    await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.followupSaidV ?? -1).toBeGreaterThan(watermark) }, { timeout: 5_000, interval: 100 })
    return { sid, vent, card, seen, s1, L }
  }

  for (const on of [true, false]) {
    it(`M1: said before a restart, drained after a second one with his new message between: the drain says nothing again (${on ? 'the experiment on' : 'off at the second restart, the control'})`, async () => {
      const { sid, vent, seen, s1, L } = await withheldSaid()
      s1.detach()
      await say('And is the door hinge oiled?', vent)
      await cliAnswers(await cliTakes())
      if (!on) await readOn(false)
      const s2 = await restartAttach(sid)
      await settle(1500)
      append(sid, [L.finished('agent-a'), L.idle()])
      await vi.waitFor(() => { expect(seen.results.length).toBe(1) }, { timeout: 10_000, interval: 100 })
      await settle(2000)
      const t = await thread(vent)
      expect(seen.withheld, 'the withheld end said once in all').toHaveLength(1)
      expect(t.messages[0].answer?.text, 'the reply stays under his first message').toContain('wax cylinder')
      expect(t.messages[1]?.answer?.text ?? '', 'his second message does not get the first reply').not.toContain('wax cylinder')
      s2.detach()
      await settleStatusQuestion(sid, 10_000)
    }, 90_000)
  }

  it('M1, no restart between: withheld, his second message, the drain: the drain reads as before', async () => {
    const { sid, vent, seen, s1, L } = await withheldSaid()
    await say('And is the door hinge oiled?', vent)
    await cliAnswers(await cliTakes())
    append(sid, [L.finished('agent-a'), L.idle()])
    await vi.waitFor(() => { expect(seen.results.length).toBe(1) }, { timeout: 10_000, interval: 100 })
    await settle(2000)
    const t = await thread(vent)
    expect(seen.withheld).toHaveLength(1)
    expect(t.messages[0].answer?.text).toContain('wax cylinder')
    expect(t.messages[1]?.answer?.text ?? '', 'heard by the hooks: not filed again').not.toContain('wax cylinder')
    s1.detach()
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)

  // Round 2's review, S-b: a follow-up end said inside the withheld turn is heard at the drain after a restart too.
  for (const restart of [true, false]) {
    it(`S-b: a follow-up said while another helper runs, his new message, ${restart ? 'a restart' : 'no restart (the control)'}, then a drain with no follow-up: the follow-up is read once`, async () => {
      const { sid, vent, seen, s1, L } = await withheldSaid()
      const HINGE = `The door hinge is oiled and swings without a squeak.\n\n<walnut-card thread="${vent}" state="answered"/>`
      await say('And is the door hinge oiled?', vent)
      await cliAnswers(await cliTakes())
      // Helper b starts, helper a ends: its follow-up answers him while b still runs (said, held open).
      append(sid, [L.started('agent-b'), L.finished('agent-a'), L.said(HINGE, 'msg-hinge'), L.result(HINGE, { origin: { kind: 'task-notification' } })])
      await vi.waitFor(() => { expect(seen.followups).toEqual([HINGE]) }, { timeout: 10_000, interval: 100 })
      await vi.waitFor(async () => { expect((await getSessionByClaudeId(sid))?.followupSaidV ?? -1).toBeGreaterThan(0) }, { timeout: 5_000, interval: 100 })
      await settle(1500)
      const first = (await thread(vent)).messages.map((m) => m.answer?.text ?? '')
      expect(first[1], 'the follow-up was read under his second message').toContain('door hinge is oiled')
      // His newest message, which the CLI reads while helper b runs.
      await say('And are the seed trays watered?', vent)
      await cliAnswers(await cliTakes())
      let s = s1
      if (restart) { s1.detach(); s = await restartAttach(sid); await settle(1500) }
      // Helper b ends with no follow-up of its own: the idle drains the turn with the follow-up's words.
      append(sid, [L.finished('agent-b'), L.idle()])
      await vi.waitFor(() => { expect(seen.results).toEqual([HINGE]) }, { timeout: 10_000, interval: 100 })
      await settle(2000)
      const t = await thread(vent)
      expect(t.messages.slice(0, first.length).map((m) => m.answer?.text ?? ''), 'what the follow-up filed stays where it was first read').toEqual(first)
      expect(t.messages.at(-1)?.text).toContain('seed trays')
      expect(t.messages.at(-1)?.answer?.text ?? '', 'his newest message does not get the follow-up\'s words').not.toContain('door hinge')
      expect(seen.followups, 'the follow-up said once in all').toEqual([HINGE])
      s.detach()
      await settleStatusQuestion(sid, 10_000)
    }, 90_000)
  }

  it('M2: a withheld turn drained inside the window before a later turn ends: its words once, card lines only; the last end is live', async () => {
    await readOn(true)
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    const DOOR = 'I also oiled the door hinge.'
    await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
      L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), L.started('agent-a'), L.said(card, 'msg-vent'), L.result(card), L.finished('agent-a'), L.idle(),
      L.init(), L.said(DOOR, 'msg-door'), L.result(DOOR), L.idle(),
    ])
    const seen = watch(sid)
    const before = handOns(sid)
    const s = await restartAttach(sid)
    await vi.waitFor(() => { expect(seen.results).toEqual([DOOR]) }, { timeout: 10_000, interval: 100 })
    await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 10_000, interval: 200 })
    await settle(1500)
    expect(seen.results, 'the drained turn is no result event; the last end is, once').toEqual([DOOR])
    expect([...seen.withheld, ...seen.earlier], 'the withheld reply read once, with its card line').toEqual([card])
    expect(handOns(sid) - before, 'the queue handed on once, for the last end').toBe(1)
    s.detach()
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)

  it('M2: a record whose watermark is 0 (the heal writes it), three old turns: today\'s attach, nothing said', async () => {
    await readOn(true)
    const { sid, pid } = await freshTask()
    const L = line(sid)
    await writeStream(sid, pid, [], [1, 2, 3].flatMap((i) => [L.init(), L.user(`Old question ${i}`), L.said(`Old answer ${i}`, `msg-old-${i}`), L.result(`Old answer ${i}`), L.idle()]))
    const seen = watch(sid)
    const before = handOns(sid)
    const s = await restartAttach(sid)
    expect(lastAttach(sid), 'a watermark of 0 is no judged turn end').toBe(Number.MAX_SAFE_INTEGER)
    await settle(3000)
    expect(seen.results).toEqual([])
    expect(seen.earlier).toEqual([])
    expect(handOns(sid) - before).toBe(0)
    s.detach()
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)

  it('M2: a window with two turn ends: the first has its card line read and nothing else live, the last is live, once', async () => {
    await readOn(true)
    const { sid, pid } = await freshTask()
    const vent = await heAsks()
    const L = line(sid)
    const card = `${VENT}\n\n<walnut-card thread="${vent}" state="answered"/>`
    const DOOR = 'I also oiled the door hinge.'
    await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.')], [
      L.idle(), L.user('Is the greenhouse vent fixed?'), L.init(), L.said(card, 'msg-vent'), L.result(card), L.idle(),
      L.init(), L.said(DOOR, 'msg-door'), L.result(DOOR), L.idle(),
    ])
    const seen = watch(sid)
    const before = handOns(sid)
    const s = await restartAttach(sid)
    await vi.waitFor(() => { expect(seen.results).toEqual([DOOR]) }, { timeout: 10_000, interval: 100 })
    await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 10_000, interval: 200 })
    await settle(1500)
    expect(seen.results, 'only the last end is a result event: one push, one triage').toEqual([DOOR])
    expect(seen.earlier, 'the first end: its card lines, once').toEqual([card])
    expect(handOns(sid) - before, 'the queue is handed on once, for the last end').toBe(1)
    expect((await thread(vent)).messages).toHaveLength(1)
    s.detach()
    await settleStatusQuestion(sid, 10_000)
  }, 90_000)
})

/**
 * Review round 2 (2026-12-04): the user turn's real answer carries no card line and its result comes
 * while a helper runs; nothing follows it, and the helper's end drains the turn. The withheld result
 * is not said (it would read nothing, and its words, heard, would leave the drain wordless), so the
 * drain reads the answer with its words, as on main: it reads his message (the record's
 * threadsReadAt) and its thread stays as such a reply leaves it (no card line: no answer filed).
 * With no restart (the hooks' memory) and with a restart between (the read-on, which reads the
 * result again: no said line, no wordsSaid).
 */
describe('a withheld answer with no card line, then the drain', () => {
  const FROST = 'The frost cloth is on the beans and pegged at both ends.'
  for (const restart of [false, true]) {
    it(`the drain reads the answer with its words (${restart ? 'a restart between, the read-on on' : 'no restart'})`, async () => {
      await readOn(true)
      const { sid, pid } = await freshTask()
      await say('Is the frost cloth on the beans?')
      const rows = await cliTakes()
      const beans = filedUnder(rows[0])
      await cliAnswers(rows)
      const L = line(sid)
      await writeStream(sid, pid, [L.init(), L.user('Good morning.'), L.said('Morning.', 'msg-0'), L.result('Morning.'), L.idle()], [])
      const seen = watch(sid)
      let s = await restartAttach(sid)
      // His turn, live: the answer without a card line, its result while a helper still runs.
      append(sid, [L.user('Is the frost cloth on the beans?'), L.init(), L.started('agent-f'), L.said(FROST, 'msg-frost'), L.result(FROST)])
      await settle(1500)
      expect(seen.results, 'withheld while the helper runs').toEqual([])
      if (restart) {
        s.detach()
        s = await restartAttach(sid)
        await settle(1500)
      }
      const asked = (await thread(beans)).messages[0].at
      const drained: Array<{ wordsSaid?: unknown }> = []
      bus.subscribe(`withheld-drain-${sid}`, (e) => { if (e.name === EventNames.SESSION_RESULT && (e.data as { sessionId?: string }).sessionId === sid) drained.push(e.data as { wordsSaid?: unknown }) }, { global: true })
      append(sid, [L.finished('agent-f'), L.idle()])
      await vi.waitFor(() => { expect(seen.results).toEqual([FROST]) }, { timeout: 10_000, interval: 100 })
      // The drain read the turn with its words: his message is read (on main the same).
      await vi.waitFor(async () => { expect(Date.parse((await getSessionByClaudeId(sid))?.threadsReadAt ?? '') >= Date.parse(asked)).toBe(true) }, { timeout: 10_000, interval: 200 })
      expect(seen.withheld, 'a withheld result with no card line is not said').toEqual([])
      expect(drained.map((d) => d.wordsSaid), 'nor are its words marked said').toEqual([undefined])
      expect((await getSessionByClaudeId(sid))?.followupSaidV).toBeUndefined()
      expect((await thread(beans)).messages, 'one message, nothing filed twice').toHaveLength(1)
      s.detach()
      await settleStatusQuestion(sid, 10_000)
    }, 90_000)
  }
})
