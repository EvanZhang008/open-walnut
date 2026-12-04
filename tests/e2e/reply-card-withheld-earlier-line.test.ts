/**
 * A withheld result is said when a card line is in any message of its turn, not only in the result
 * text, on a real server with only the CLI faked (round 2 review of 2026-12-04, R-W;
 * providers/claude-code-session.ts announceOwnEnd and _turnTexts). The line sits in the turn's first
 * message and the result text is plain; a follow-up then names the same thread. Before, the end was
 * not said, the follow-up's end read every message of the turn at once, the newest line won, and the
 * first message's words went under nothing. A line only the Stop check holds is left to the drain,
 * as before. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-withheld-earlier-line'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { cliAnswers, cliTakes, filedUnder, flow, of, say, setTag, startFlow, stopFlow, stopHook } from '../helpers/reply-card-flow.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { REPLIES_MAX } from '../../src/core/session-hooks/derive/session.js'

const QUIET = 'FOR_USER_STATE: working\nFOR_USER_NOW: Seed bed work.'
let seq = 0

const lines = (sid: string) => ({
  init: () => JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' }),
  said: (text: string, id: string) => JSON.stringify({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, session_id: sid }),
  result: (text: string, more: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: sid, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, ...more }),
  followup: (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: sid, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, origin: { kind: 'task-notification' } }),
  started: (id: string) => JSON.stringify({ type: 'system', subtype: 'task_started', session_id: sid, task_id: id, task_type: 'local_agent' }),
  finished: (id: string) => JSON.stringify({ type: 'system', subtype: 'task_notification', session_id: sid, task_id: id, status: 'completed' }),
})

/** A runner that reads this session's stream, as one does after an attach (its transport faked; a reply's text passes as written). */
function runner(sid: string): ClaudeCodeSession {
  const s = new ClaudeCodeSession(flow.taskId, 'Garden')
  ;(s as unknown as { _transport: unknown })._transport = { isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0, processInbound: (text: string) => text, renameForSession: () => {} }
  ;(s as unknown as { _active: boolean })._active = true
  ;(s as unknown as { _processStatus: string })._processStatus = 'running'
  ;(s as unknown as { claudeSessionId: string }).claudeSessionId = sid
  return s
}
const feedAt = (s: ClaudeCodeSession, at: Array<[number, string]>) => { for (const [v, l] of at) (s as unknown as { handleStreamLine(line: string, v?: number): void }).handleStreamLine(l, v) }

/** A new task he turned Threads on for, and its session, which the flow's helpers now act on. */
async function freshTask(): Promise<string> {
  seq += 1
  const sid = `5e55104a-0000-4000-8000-0000000f05${String(seq).padStart(2, '0')}`
  flow.sid = sid
  flow.taskId = (await addTask({ title: `Seed bed helper ${seq}`, project: 'Garden' })).task.id
  await createSessionRecord(sid, flow.taskId, 'Garden', WALNUT_HOME, { pid: 6500 + seq, outputFile: `remote://__local__/${sid}` })
  await updateSessionRecord(sid, { process_status: 'running' })
  await updateTaskRaw(flow.taskId, { phase: 'IN_PROGRESS', session_id: sid }, { source: 'test' })
  const on = await fetch(`${flow.base}/api/tasks/${flow.taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
  return sid
}

/** The turn ends of this session: each settle by its source, and each result as 'result'. */
function ends(sid: string): Array<{ source?: string; result?: string }> {
  const out: Array<{ source?: string; result?: string }> = []
  bus.subscribe(`withheld-earlier-${sid}`, (e) => {
    const d = e.data as { sessionId?: string; source?: string; result?: string }
    if ((e.name === EventNames.SESSION_TURN_SETTLED || e.name === EventNames.SESSION_RESULT) && d.sessionId === sid) out.push({ source: e.name === EventNames.SESSION_RESULT ? 'result' : d.source, result: d.result })
  }, { global: true })
  return out
}

beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000000f0500', title: 'Seed bed helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = QUIET
}, 40_000)

afterAll(stopFlow)

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

describe('a withheld result whose card line is in an earlier message of its turn', () => {
  it('is said with the turn\'s messages: the first message\'s words under his first message, the follow-up\'s under his second, each read once', async () => {
    const sid = await freshTask()
    const L = lines(sid)
    await say('Are the seed trays watered?')
    const rows = await cliTakes()
    const trays = filedUnder(rows[0])
    await cliAnswers(rows)
    const settles = ends(sid)
    const FIRST = `The seed trays are watered from below and the lids are back on.\n\n<walnut-card thread="${trays}" state="answered"/>`
    const PLAIN = 'Two helpers are checking the cold frame and the hose.'
    const s = runner(sid)
    feedAt(s, [[10, L.init()], [12, L.started('agent-a')], [14, L.started('agent-b')], [20, L.said(FIRST, 'msg-trays')], [24, L.said(PLAIN, 'msg-plain')], [30, L.result(PLAIN)]])
    await vi.waitFor(async () => { expect((await thread(trays)).messages[0].answer?.text ?? '').toContain('watered from below') }, { timeout: 10_000, interval: 200 })
    expect(settles.map((e) => e.source), 'the withheld end is said, once').toEqual(['withheld-result'])
    // He asks more in the same thread while the helpers run; the CLI reads it.
    await say('And the hose by the cold frame?', trays)
    await cliAnswers(await cliTakes())
    await vi.waitFor(async () => { expect((await thread(trays)).messages).toHaveLength(2) }, { timeout: 5000 })
    // Helper a's follow-up answers him on the same thread while helper b still runs.
    const HOSE = `The hose by the cold frame is coiled and its tap is off.\n\n<walnut-card thread="${trays}" state="answered"/>`
    feedAt(s, [[40, L.finished('agent-a')], [50, L.said(HOSE, 'msg-hose')], [60, L.followup(HOSE)]])
    await vi.waitFor(async () => { expect((await thread(trays)).messages[1].answer?.text ?? '').toContain('tap is off') }, { timeout: 10_000, interval: 200 })
    // Helper b ends the turn with plain words: the drain.
    const LAST = 'Both helpers are done.'
    feedAt(s, [[70, L.finished('agent-b')], [80, L.said(LAST, 'msg-last')], [90, L.followup(LAST)]])
    await vi.waitFor(() => { expect(settles.filter((e) => e.source === 'result').map((e) => e.result)).toEqual([LAST]) }, { timeout: 10_000, interval: 100 })
    await settleStatusQuestion(sid, 10_000)
    const t = await thread(trays)
    expect(t.messages[0].answer?.text, 'the first message\'s words stay under his first message').toContain('watered from below')
    expect(t.messages[0].answer?.text ?? '').not.toContain('tap is off')
    expect(t.messages[1].answer?.text, 'the follow-up\'s under his second').toContain('tap is off')
    expect(t.messages[1].answer?.text ?? '').not.toContain('watered from below')
    expect(settles.map((e) => e.source), 'each end said once, then the drain').toEqual(['withheld-result', 'followup-result', 'result'])
  }, 90_000)

  it('a card line only the Stop check holds: not said at the result, read at the drain as before', async () => {
    const sid = await freshTask()
    const L = lines(sid)
    await say('Is the compost turned?')
    const rows = await cliTakes()
    const compost = filedUnder(rows[0])
    await cliAnswers(rows)
    const settles = ends(sid)
    const PLAIN = 'A helper is turning the compost now.'
    const s = runner(sid)
    feedAt(s, [[10, L.init()], [12, L.started('agent-c')], [20, L.said(PLAIN, 'msg-c1')]])
    // The Stop check of the turn read a line the stream did not carry (its own tail of the transcript).
    await stopHook(`The compost is turned and covered.\n<walnut-card thread="${compost}" state="answered"/>`)
    feedAt(s, [[30, L.result(PLAIN)]])
    await new Promise((r) => setTimeout(r, 1000))
    expect(settles.map((e) => e.source), 'nothing in the turn holds a line: not said').toEqual([])
    const DONE = 'The helper is done.'
    feedAt(s, [[40, L.finished('agent-c')], [50, L.said(DONE, 'msg-c2')], [60, L.followup(DONE)]])
    await vi.waitFor(() => { expect(settles.filter((e) => e.source === 'result').map((e) => e.result)).toEqual([DONE]) }, { timeout: 10_000, interval: 100 })
    await settleStatusQuestion(sid, 10_000)
    expect(settles.map((e) => e.source)).not.toContain('withheld-result')
    await vi.waitFor(async () => { expect((await thread(compost)).state, 'the held line is read at the drain').toBe('answered') }, { timeout: 10_000, interval: 200 })
  }, 90_000)

  it('a line more messages back than the hooks keep: not said, and the drain reads as before (the window the hooks hand on)', async () => {
    const sid = await freshTask()
    const L = lines(sid)
    await say('Are the seed trays watered?')
    const rows = await cliTakes()
    const trays = filedUnder(rows[0])
    await cliAnswers(rows)
    const settles = ends(sid)
    const FIRST = `The seed trays are watered from below and the lids are back on.\n\n<walnut-card thread="${trays}" state="answered"/>`
    const PLAIN = 'A helper is checking the cold frame now.'
    const s = runner(sid)
    const fill: Array<[number, string]> = Array.from({ length: REPLIES_MAX }, (_, i) => [30 + i, L.said(`Looking at bed ${i + 1}.`, `msg-f${i + 1}`)])
    feedAt(s, [[10, L.init()], [12, L.started('agent-a')], [20, L.said(FIRST, 'msg-trays')], ...fill, [60, L.said(PLAIN, 'msg-plain')], [70, L.result(PLAIN)]])
    await new Promise((r) => setTimeout(r, 1000))
    expect(settles.map((e) => e.source), 'the line left the window: not said').toEqual([])
    feedAt(s, [[80, L.finished('agent-a')], [90, L.said('The helper is done.', 'msg-done')], [100, L.followup('The helper is done.')]])
    await vi.waitFor(() => { expect(settles.filter((e) => e.source === 'result')).toHaveLength(1) }, { timeout: 10_000, interval: 100 })
    await settleStatusQuestion(sid, 10_000)
    expect(settles.map((e) => e.source)).toEqual(['result'])
  }, 90_000)

  it('a turn of 200 messages keeps the hooks\' window of them, and a message sent back leaves it', () => {
    const s = runner('5e55104a-0000-4000-8000-0000000f05ff')
    const L = lines('5e55104a-0000-4000-8000-0000000f05ff')
    feedAt(s, [[10, L.init()], ...Array.from({ length: 200 }, (_, i): [number, string] => [20 + i, L.said(`Row ${i + 1} is sown.`, `msg-r${i + 1}`)])])
    const texts = (s as unknown as { _turnTexts: Map<string, string> })._turnTexts
    expect(texts.size).toBe(REPLIES_MAX)
    expect([...texts.keys()].at(-1)).toBe('msg-r200')
    s.dropSentBack(['msg-r200'])
    expect(texts.has('msg-r200')).toBe(false)
  })
})
