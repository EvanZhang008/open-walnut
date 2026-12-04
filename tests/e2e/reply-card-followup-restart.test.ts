/**
 * A follow-up end said inside a withheld turn is not said again after a restart, on a real server
 * with only the CLI faked (review round 2 of 2026-12-04, S1; providers/claude-code-session.ts
 * announceFollowupEnd and seedWatermarks, SessionRecord.followupSaidV). The runner reads its stream
 * from the old watermark after a restart (the withheld turn never moved it): before the mark was
 * kept, it said follow-up 1's end again, and its card lines were read again with a turn window
 * ending now. A message he wrote after follow-up 1 is also kept from those words by the rule that a
 * line written after his message is not written (he_wrote_since); the second saying is what this
 * file pins. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-followup-restart'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cliAnswers, cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0141'
const QUIET = 'FOR_USER_STATE: working\nFOR_USER_NOW: Greenhouse work.'

const init = () => JSON.stringify({ type: 'system', subtype: 'init', session_id: SID, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' })
const said = (text: string) => JSON.stringify({ type: 'assistant', message: { id: `msg_${text.length}`, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, session_id: SID })
const result = (text: string, more: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, num_turns: 1, result: text, session_id: SID, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, ...more })
const followup = (text: string) => result(text, { origin: { kind: 'task-notification' } })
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
  await startFlow({ sid: SID, title: 'Greenhouse helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

describe('a follow-up end said inside a withheld turn, and a restart', () => {
  it('the runner after the restart reads the turn again from the old watermark: nothing is said, and his message written since gets none of follow-up 1\'s words', async () => {
    flow.statusAnswer = QUIET
    const saidEnds: string[] = []
    bus.subscribe('followup-ends-probe', (e) => {
      const d = e.data as { sessionId?: string; source?: string; result?: string }
      if (e.name === EventNames.SESSION_TURN_SETTLED && d.sessionId === SID && d.source === 'followup-result') saidEnds.push(d.result ?? '')
    }, { global: true })
    await say('Is the greenhouse vent fixed?')
    const rows = await cliTakes()
    const vent = filedUnder(rows[0])
    await cliAnswers(rows)
    const VENT = `The vent opener works again: the wax cylinder was replaced and it opens at 22 degrees.\n\n<walnut-card thread="${vent}" state="answered"/>`
    // The user turn is withheld while two helpers run; helper a's follow-up ends with the vent's answer.
    const lines: Array<[number, string]> = [
      [10, init()], [12, started('agent-a')], [14, started('agent-b')], [20, said('Two helpers are checking the greenhouse.')], [30, result('Two helpers are checking the greenhouse.')],
      [40, finished('agent-a')], [50, said(VENT)], [60, followup(VENT)],
    ]
    feedAt(runner(), lines)
    await vi.waitFor(async () => { expect((await thread(vent)).messages[0].answer?.text).toContain('wax cylinder') }, { timeout: 10_000, interval: 200 })
    await vi.waitFor(async () => { expect((await getSessionByClaudeId(SID))?.followupSaidV).toBe(60) }, { timeout: 5000 })
    // He asks more in the same thread, then the server restarts.
    await say('And the door hinge?', vent)
    await vi.waitFor(async () => { expect((await thread(vent)).messages).toHaveLength(2) }, { timeout: 5000 })
    // The restart: the hooks' memory of this session's turn is gone, and a new runner is seeded from the record.
    ;(getSessionHookDispatcher() as unknown as { sessionState: Map<string, unknown> }).sessionState.delete(SID)
    const again = runner()
    ClaudeCodeSession.seedWatermarks(again, (await getSessionByClaudeId(SID))!)
    feedAt(again, lines)
    // Helper b ends the withheld turn; its words name no thread, and the turn end is one we can wait for.
    const LAST = 'Both helpers are done with the greenhouse.'
    const endedAt = Date.now()
    feedAt(again, [[70, finished('agent-b')], [80, said(LAST)], [90, followup(LAST)]])
    await questionAfter(endedAt)
    // Follow-up 1's end was said once, before the restart; the read after it said none.
    expect(saidEnds).toEqual([VENT])
    const t = await thread(vent)
    expect(t.messages[0].answer?.text).toContain('wax cylinder')
    expect(t.messages[1].answer).toBeUndefined()
  }, 90_000)
})
