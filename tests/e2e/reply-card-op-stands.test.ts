/**
 * A card line never replaces the fuller summary the session's own op wrote (src/core/org/reply-card-op.ts,
 * src/core/sessions/status-thread-line.ts answeredSummary). The two production cases of 2026-12-02,
 * replayed with invented data on a real server, through the real card-line path
 * (tests/helpers/reply-card-flow.ts):
 *
 *   - a later turn: the op wrote the card's whole summary in one turn, and a later turn's answered
 *     line gave other, shorter words; with threads_line_words_current on, those words go above the
 *     op's summary, kept whole;
 *   - one turn, after a restart: the op and a line in the same turn, with the server's memory of the
 *     turn before gone; the stored report bounds the turn, and with no report the op stands too. The
 *     session is told its line was not written either way.
 *   - the bound after a restart is the report's: a line in the turn after the op's, with the memory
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
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { lineWordsCurrentNow } from '../../src/core/sessions/status-thread-line.js'
import { resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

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
const line = (id: string, summary?: string) => `<walnut-card thread="${id}" state="answered"${summary ? ` summary="${summary}"` : ''}/>`
/** The server starts again: what it kept of turns in memory is gone. */
const restart = () => { resetTurnEnds(); resetHeldCards() }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bike corner helper', project: 'Garage' })
  await setTag(true)
  flow.statusAnswer = WORKING
}, 40_000)
afterAll(stopFlow)

describe('a card line never replaces the op\'s fuller summary', () => {
  let id = ''

  it('the op writes the whole summary in its turn; the line that says only its state stands beside it', async () => {
    await say('Can you put up the bike rack and tell me how to use it?')
    const rows = await cliTakes()
    id = filedUnder(rows[0])
    await op({ id, title: 'Bike rack', state: 'answered', reply: LONG })
    await questionAfter(await turnEnds(rows, `It is up.\n\n${line(id)}`))
    expect(await rack(id)).toMatchObject({ state: 'answered', reply: LONG })
  }, 40_000)

  it('a later turn\'s answered line with other words goes above the op\'s summary, which stays whole (switch on)', async () => {
    await setTag(true, { threads_reminder: true, threads_line_words_current: true })
    await vi.waitFor(() => { expect(lineWordsCurrentNow()).toBe(true) }, { timeout: 5000 })
    await questionAfter(await noticeTurnEnds(NOTICE, `The hook came.\n\n${line(id, SHORT)}`))
    const t = await rack(id)
    expect(t.state).toBe('answered')
    expect(t.reply!.startsWith(SHORT)).toBe(true)
    expect(t.reply).toContain(LONG)
  }, 40_000)

  it('the op and a line in one turn, the turn before forgotten by a restart: the report bounds the turn, the op stands, the session is told', async () => {
    const report = (await getTask(flow.taskId)).status_report
    expect(report).toMatchObject({ session_id: SID, turn_ended_at: expect.any(String) })
    restart()
    await say('Where is the manual for the rack?', id)
    const rows = await cliTakes()
    await op({ id, state: 'answered', reply: LONG2 })
    await questionAfter(await turnEnds(rows, `In the garage.\n\n${line(id, 'Manual in the garage drawer.')}`))
    expect((await rack(id)).reply).toBe(LONG2)
    expect(ridingKeys(SID)).toContain(`card-line:${id}:yielded`)
  }, 40_000)

  it('with no turn end known at all (no report of its own either), the op stands', async () => {
    restart()
    const task = await getTask(flow.taskId)
    await updateTaskRaw(flow.taskId, { status_report: { ...task.status_report!, turn_ended_at: undefined } }, { source: 'test' })
    expect((await getTask(flow.taskId)).status_report?.turn_ended_at).toBeUndefined()
    await say('And the pump?', id)
    const rows = await cliTakes()
    await op({ id, state: 'answered', reply: LONG3 })
    await questionAfter(await turnEnds(rows, `On the hook.\n\n${line(id, 'Pump on the hook.')}`))
    expect((await rack(id)).reply).toBe(LONG3)
  }, 40_000)

  it('after a restart, a line in the turn after the op\'s writes as usual: the bound came from the report', async () => {
    await setTag(true, { threads_reminder: true, threads_line_words_current: false })
    await vi.waitFor(() => { expect(lineWordsCurrentNow()).toBe(false) }, { timeout: 5000 })
    expect((await getTask(flow.taskId)).status_report?.turn_ended_at).toEqual(expect.any(String))
    restart()
    await questionAfter(await noticeTurnEnds(NOTICE, `Both hooks are up.\n\n${line(id, 'Both hooks are up.')}`))
    expect((await rack(id)).reply).toBe('Both hooks are up.')
  }, 40_000)
})
