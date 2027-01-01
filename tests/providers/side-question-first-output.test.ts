/**
 * A side question asked while a new process's first request has not begun to answer waits for it:
 * sent beside it, it cannot read the prompt cache and writes the same prompt a second time
 * (src/providers/first-output.ts). The wait is in askSideQuestion itself, which always runs where the
 * session runs, so the title, and any question added later, has it on every host.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-first-output'))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { FirstOutput, FIRST_OUTPUT_WAIT_MS, firstOutputWait } from '../../src/providers/first-output.js'

interface Inside {
  _transport: { writeRaw: (line: string) => Promise<boolean> } | null
  _firstOutput: FirstOutput
  handleStreamLine: (line: string) => void
}

function sessionWith(newProcess: boolean) {
  const session = new ClaudeCodeSession('task-first-output', '')
  const writeRaw = vi.fn(async (_line: string) => true)
  const inside = session as unknown as Inside
  inside._transport = { writeRaw }
  if (newProcess) inside._firstOutput.expect()
  /** How many side questions were written; other control lines (a held compaction) are not them. */
  const asked = () => writeRaw.mock.calls.filter(([l]) => l.includes('"side_question"')).length
  return { session, inside, asked }
}
const started = (parent: string | null) => JSON.stringify({ type: 'stream_event', parent_tool_use_id: parent, event: { type: 'message_start', message: { id: 'msg_1' } } })
/** On the fake clock: every timer due by then ran, and what it set off. */
const tick = (ms = 30) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a side question beside the first request of a process', () => {
  it('goes once the main loop began to answer, not on a subagent line', async () => {
    const { session, inside, asked } = sessionWith(true)
    void session.askSideQuestion('A title?', 60_000).catch(() => {})
    await tick()
    inside.handleStreamLine(started('toolu_1'))
    await tick()
    expect(asked()).toBe(0)
    inside.handleStreamLine(started(null))
    await tick()
    expect(asked()).toBe(1)
    void session.askSideQuestion('And now?', 60_000).catch(() => {})
    await tick(0)
    expect(asked()).toBe(2)
  })

  it('goes at once in a session attached again, and when its asker stands waiting', async () => {
    const attached = sessionWith(false)
    void attached.session.askSideQuestion('A title?', 60_000).catch(() => {})
    await tick(0)
    expect(attached.asked()).toBe(1)
    const fresh = sessionWith(true)
    void fresh.session.askSideQuestion('What is running?', 60_000, true).catch(() => {})
    await tick()
    expect(fresh.asked()).toBe(1)
  })

  it('goes anyway when no output comes, and never after it was taken back', async () => {
    const late = sessionWith(true)
    void late.session.askSideQuestion('A title?', 300).catch(() => {})
    await tick(firstOutputWait(300) - 1)
    expect(late.asked()).toBe(0)
    await tick(1)
    expect(late.asked()).toBe(1)
    const dropped = sessionWith(true)
    const answer = dropped.session.askSideQuestion('A title?', 60_000, false, 'q1').catch((e: Error) => e.message)
    dropped.session.cancelSideQuestion('q1')
    expect(await answer).toBe('side question taken back')
    dropped.inside.handleStreamLine(started(null))
    await tick()
    expect(dropped.asked()).toBe(0)
  })

  it('keeps most of the budget for the answer', () => {
    expect(firstOutputWait(60_000)).toBe(FIRST_OUTPUT_WAIT_MS)
    expect(firstOutputWait(9_000)).toBe(3_000)
  })
})
