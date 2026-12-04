/**
 * A follow-up that only calls tools completes the withheld turn, on a real server with only the CLI
 * faked (review round 3 of 2026-12-04, M1; session-hooks/derive/session.ts heardBefore). The
 * runner's completion carries the earlier follow-up's text (a follow-up with an empty result leaves
 * it), in a later turn of the runner. Those words were read again as a new end, and with his newer
 * message already read by the CLI (so no line was refused as written after it), their part went under
 * that message. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-followup-tools-only'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cliAnswers, cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0151'
const QUIET = 'FOR_USER_STATE: working\nFOR_USER_NOW: Cold frame work.'

const init = () => JSON.stringify({ type: 'system', subtype: 'init', session_id: SID, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' })
const said = (text: string) => JSON.stringify({ type: 'assistant', message: { id: `msg_${text.length}`, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, session_id: SID })
const result = (text: string, more: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: SID, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, ...more })
const followup = (text: string) => result(text, { origin: { kind: 'task-notification' } })
const toolCall = (id: string) => JSON.stringify({ type: 'assistant', message: { id: `msg-${id}`, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }, session_id: SID })
const running = () => JSON.stringify({ type: 'system', subtype: 'session_state_changed', session_id: SID, state: 'running' })
const started = (id: string) => JSON.stringify({ type: 'system', subtype: 'task_started', session_id: SID, task_id: id, task_type: 'local_agent' })
const finished = (id: string) => JSON.stringify({ type: 'system', subtype: 'task_notification', session_id: SID, task_id: id, status: 'completed' })

/** A runner that reads this session's stream, as one does after an attach (its transport faked). */
function runner(): ClaudeCodeSession {
  const s = new ClaudeCodeSession(flow.taskId, 'Garden')
  ;(s as unknown as { _transport: unknown })._transport = { isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0 }
  ;(s as unknown as { _active: boolean })._active = true
  ;(s as unknown as { _processStatus: string })._processStatus = 'running'
  ;(s as unknown as { claudeSessionId: string }).claudeSessionId = SID
  return s
}
const feedAt = (s: ClaudeCodeSession, lines: Array<[number, string]>) => { for (const [v, l] of lines) (s as unknown as { handleStreamLine(line: string, v?: number): void }).handleStreamLine(l, v) }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Cold frame helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

describe('a follow-up that only calls tools completes the withheld turn (review round 3, M1)', () => {
  it('its completion carries the earlier follow-up\'s words: read none, so his message the CLI read since stays unanswered and the first keeps its part', async () => {
    flow.statusAnswer = QUIET
    await say('Are the cold frames shut for the night?')
    const rows = await cliTakes()
    const frames = filedUnder(rows[0])
    await cliAnswers(rows)
    const SHUT = `Both cold frames are shut and the lids are weighted against the wind.\n\n<walnut-card thread="${frames}" state="answered"/>`
    const r = runner()
    feedAt(r, [
      [10, init()], [12, started('agent-c')], [14, started('agent-d')], [20, said('Two helpers are checking the cold frames.')], [30, result('Two helpers are checking the cold frames.')],
      [40, finished('agent-c')], [50, running()], [60, said(SHUT)], [70, followup(SHUT)],
    ])
    const his = async (words: string) => (await thread(frames)).messages.find((m) => m.text?.includes(words))
    await vi.waitFor(async () => { expect((await his('cold frames'))?.answer?.text).toContain('lids are weighted') }, { timeout: 10_000, interval: 200 })
    // He asks more in the thread, and the CLI reads it (delivered, not left in the queue).
    await say('And the propagator lid?', frames)
    const second = await cliTakes()
    await cliAnswers(second)
    await vi.waitFor(async () => { expect(await his('propagator')).toBeDefined() }, { timeout: 5000 })
    // Helper d's follow-up only runs a tool and says nothing; nothing is left, so it completes the turn.
    const endedAt = Date.now()
    feedAt(r, [[80, finished('agent-d')], [90, running()], [100, toolCall('toolu_frames')], [110, followup('')]])
    await questionAfter(endedAt)
    expect((await his('cold frames'))?.answer?.text).toContain('lids are weighted')
    expect((await his('propagator'))?.answer).toBeUndefined()
  }, 90_000)
})
