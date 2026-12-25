/**
 * A card line never replaces the fuller summary the session's own op wrote (src/core/org/reply-card-op.ts,
 * src/core/sessions/status-thread-line.ts lineSummary). The two production cases of 2026-12-02,
 * replayed with invented data on a real server, through the real card-line path
 * (tests/helpers/reply-card-flow.ts):
 *
 *   - a later turn: the op wrote the card's whole summary in one turn, and a later turn's answered
 *     line gave other, shorter words; with threads_line_words_current on, those words go above the
 *     op's summary, kept whole;
 *   - one turn, after a restart (restart + task_report_set): the op, then a report the session set
 *     mid-turn, a restart, the turn's end with a line; the session record's turn ends bound the turn
 *     (only a turn's end writes them, never task_report_set), so the op stands; with none on the
 *     record (an older build's) the op stands too. The reply above the line stands over it.
 *   - the bound after a restart is the record's: a line in the turn after the op's, with the memory
 *     gone, writes as usual (an unknown bound would have kept it out).
 *
 * What's real: server, routes, task and threads stores, the op through the executor as the CLI calls
 * it, the turn end, the card lines, the status question. Mocked: constants, the daemon file reader,
 * the CLI. A restart is the server's in-memory turn state emptied, as a new process starts with.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-op-stands', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { getTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { lineWordsCurrentNow } from '../../src/core/sessions/status-thread-line.js'
import { resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import { cardOf, cliTakes, flow, noticeTurnEnds, of, questionAfter, repliesOf, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000c0a75'
const NOTICE = '<walnut-message kind="notification" from="Walnut: subtask" outcome="done">The second hook was delivered.</walnut-message>'
const LONG = 'The bike rack is up. To use it: lift the front wheel into the hook, then lock the frame to the rail. Left: the second hook, due Thursday. Proof video: /tmp/bike/rack-demo.mp4'
const LONG2 = 'The rack manual is in the garage drawer; the torque for the wall bolts is 25 Nm, and the spare bolts are in the blue box. Photo of the drawer: /tmp/bike/drawer.png'
const LONG3 = 'The pump is on the left hook now: presta valves use the black head, schrader the red one. The spare tube is in the blue box with the bolts.'
const SHORT = 'Rack is up; second hook Thursday.'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Setting up the bike corner.'

const rack = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const op = async (args: Record<string, unknown>) => {
  const r = await executeOp('thread_update', args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
/** A reply and its line: the words above the line are the card's newest. */
const line = (id: string, words: string) => `${words}\n\n<walnut-card thread="${id}" state="answered"/>`
/** The session sets its task's report mid-turn (task_report_set), as the reviewer's case did. */
const reportSet = async () => {
  const r = await executeOp('task_report_set', { id: flow.taskId, report: { state: 'working', next: 'Fitting the rack.' } }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
/**
 * The server starts again: what it kept of turns in memory is gone, the hooks' cached task and
 * session record too (a stale cached task hid the stored report from the old bound).
 */
const restart = () => {
  resetTurnEnds(); resetHeldCards()
  ;(getSessionHookDispatcher() as unknown as { payloadBuilder: { clearAll(): void } } | null)?.payloadBuilder.clearAll()
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bike corner helper', project: 'Garage' })
  await setTag(true)
  flow.statusAnswer = WORKING
}, 40_000)
afterAll(stopFlow)

describe('a card line never replaces the op\'s fuller summary', () => {
  let id = ''

  it('the op writes the whole summary in its turn; the reply above the line is the card\'s, the op\'s text whole beside it', async () => {
    await say('Can you put up the bike rack and tell me how to use it?')
    const rows = await cliTakes()
    id = await cardOf(rows[0])
    await op({ id, title: 'Bike rack', state: 'answered', reply: LONG })
    await questionAfter(await turnEnds(rows, line(id, 'It is up.')))
    const t = await rack(id)
    expect(t.state).toBe('answered')
    expect(t.reply).toBe('It is up.')
    // A reply of its own, not a copy under the line's words.
    expect(repliesOf(t).filter((x) => x.includes(LONG))).toHaveLength(1)
  }, 40_000)

  it('a later turn\'s answered line with other words goes on the card, the op\'s summary a reply of its own, whole (switch on)', async () => {
    await setTag(true, { threads_line_words_current: true })
    await vi.waitFor(() => { expect(lineWordsCurrentNow()).toBe(true) }, { timeout: 5000 })
    await questionAfter(await noticeTurnEnds(NOTICE, line(id, SHORT)))
    const t = await rack(id)
    expect(t.state).toBe('answered')
    expect(t.reply).toBe(SHORT)
    expect(repliesOf(t).join('\n')).toContain(LONG)
  }, 40_000)

  it('restart + task_report_set: the op, a report the session set mid-turn, a restart, the turn end: the record bounds the turn, the op\'s text stands whole', async () => {
    expect((await getSessionByClaudeId(SID))?.turnEnds?.last).toEqual(expect.any(String))
    await say('Where is the manual for the rack?', id)
    const rows = await cliTakes()
    await op({ id, state: 'answered', reply: LONG2 })
    await reportSet()
    // The report now says a turn ended after the op: a bound read from it would count the op as an earlier turn's.
    expect(Date.parse((await getTask(flow.taskId)).status_report!.turn_ended_at!)).toBeGreaterThan(Date.parse((await rack(id)).replyAt!))
    restart()
    await questionAfter(await turnEnds(rows, line(id, 'Manual in the garage drawer.')))
    expect(repliesOf(await rack(id)).filter((x) => x.includes(LONG2))).toHaveLength(1)
  }, 40_000)

  it('with no turn end known at all (a record an older build wrote has none), the op stands', async () => {
    restart()
    await updateSessionRecord(SID, { turnEnds: undefined })
    expect((await getSessionByClaudeId(SID))?.turnEnds).toBeUndefined()
    await say('And the pump?', id)
    const rows = await cliTakes()
    await op({ id, state: 'answered', reply: LONG3 })
    await questionAfter(await turnEnds(rows, line(id, 'Pump on the hook.')))
    expect(repliesOf(await rack(id)).filter((x) => x.includes(LONG3))).toHaveLength(1)
  }, 40_000)

  it('after a restart, a line in the turn after the op\'s writes as usual: the bound came from the record', async () => {
    await setTag(true, { threads_line_words_current: false })
    await vi.waitFor(() => { expect(lineWordsCurrentNow()).toBe(false) }, { timeout: 5000 })
    await vi.waitFor(async () => { expect((await getSessionByClaudeId(SID))?.turnEnds?.last).toEqual(expect.any(String)) }, { timeout: 5000 })
    restart()
    await questionAfter(await noticeTurnEnds(NOTICE, line(id, 'Both hooks are up.')))
    expect((await rack(id)).reply).toBe('Both hooks are up.')
  }, 40_000)
})
