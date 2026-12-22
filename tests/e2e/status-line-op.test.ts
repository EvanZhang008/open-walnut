/**
 * A status answer's line never replaces the summary the session's own op wrote in the turn the
 * answer is about (src/core/org/reply-card-op.ts answerBound, src/core/sessions/status-thread-line.ts
 * planThreadWrites, src/core/sessions/status-thread-question.ts). The production case of 2026-12-02
 * (a working card's whole summary, written by the op shortly before a restart and the turn's end,
 * replaced by the status answer's short line), replayed with invented data on a real server through
 * the real turn end and status question (tests/helpers/reply-card-flow.ts):
 *
 *   - the op writes the card in the turn, the server restarts before the turn ends, the turn ends:
 *     the status question does not ask that thread, and the card still holds the op's summary;
 *   - restart + task_report_set: the op, then a report the session set mid-turn, a restart, the
 *     turn's end: the bound is the session record's turn ends (only a turn's end writes them), so
 *     the question still leaves the thread out and the card holds the op's summary;
 *   - a row of that thread is told something (here a card line of the reply that could not be
 *     read), so the question lists it, and the answer names it another state (a status answer moves
 *     the state alone, its words written nowhere): the line yields, the card holds the op's summary
 *     and state, and the session is told;
 *   - the turn's end is heard twice (its result, then a settle a snapshot saw: both run the
 *     turn-end hook), as 14 of 25 turn ends were recorded twice in production: still one turn, so
 *     the question leaves the thread out and the card holds the op's summary.
 *
 * What's real: server, routes, stores, the op through the executor, the turn end, the card lines,
 * the status question and its answer. Mocked: constants, the daemon file reader, the CLI. A restart
 * is the server's in-memory turn state emptied, as a new process starts with.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-status-line-op', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { getTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import { cliTakes, filedUnder, flow, of, questionAfter, say, setTag, snapshotSettles, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000d0a75'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Fitting the kitchen shelves.'
const TITLE = 'Kitchen shelves'
const PICTURE = 'Kitchen shelves: the wall is plasterboard, so the brackets go into the two studs at 40 cm and 80 cm. Left: the third shelf, waiting on longer screws. Drawing at /tmp/kitchen/shelves.png'
const PICTURE2 = 'Kitchen shelves, revised: the third shelf moves to the left stud pair, because the pipe runs behind the right one. Screws: 6 x 80 mm, ordered for Friday. Drawing at /tmp/kitchen/shelves-2.png'
const SHORT = 'Shelves: brackets ordered.'
const PICTURE3 = 'Kitchen shelves: the 6 x 80 mm screws came; all three shelves are up and level, the third on the left stud pair. Left: the paint touch-up around the brackets. Photo at /tmp/kitchen/shelves-3.png'

const PICTURE4 = 'Kitchen shelves: the paint around the brackets is touched up and dry; nothing is left on the shelves. Before and after photos at /tmp/kitchen/shelves-4.png'

const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const op = async (args: Record<string, unknown>) => {
  const r = await executeOp('thread_update', args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
const refOf = (prompt: string): string | undefined => new RegExp(`\\b(t\\d+) "${TITLE}" \\(`).exec(prompt)?.[1]
/** The session's answer: its state, and a line in another state for the shelves thread when the question lists it. */
const answer = (prompt: string): string => { const ref = refOf(prompt); return ref ? `${WORKING}\nFOR_USER_THREAD: ${ref} | waiting | ${SHORT}` : WORKING }
/** The session sets its task's report mid-turn (task_report_set), as the reviewer's case did. */
const reportSet = async () => {
  const r = await executeOp('task_report_set', { id: flow.taskId, report: { state: 'working', next: 'Fitting the shelves.' } }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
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
  await startFlow({ sid: SID, title: 'Kitchen helper', project: 'Home' })
  await setTag(true)
  flow.statusAnswer = answer
}, 40_000)
afterAll(stopFlow)

describe('a status answer\'s line never replaces the op\'s summary of its turn', () => {
  let id = ''

  it('a first turn: the thread is answered, and the status answer stores this session\'s report', async () => {
    await say('Can you plan the kitchen shelves?')
    const rows = await cliTakes()
    id = filedUnder(rows[0])
    await questionAfter(await turnEnds(rows, `On it.\n\n<walnut-card thread="${id}" state="working" title="${TITLE}" summary="Measuring the wall."/>`))
    expect((await getTask(flow.taskId)).status_report).toMatchObject({ session_id: SID, turn_ended_at: expect.any(String) })
  }, 40_000)

  it('the op writes the card, the server restarts, the turn ends: the question leaves the thread out, the card holds', async () => {
    await say('What about the third shelf?', id)
    const rows = await cliTakes()
    await op({ id, state: 'working', reply: PICTURE })
    restart()
    const q = await questionAfter(await turnEnds(rows, 'I have drawn it up.'))
    expect(refOf(q.prompt)).toBeUndefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE })
  }, 40_000)

  it('restart + task_report_set: the op, a report the session set mid-turn, a restart, the turn end: the question leaves the thread out, the card holds', async () => {
    expect((await getSessionByClaudeId(SID))?.turnEnds?.last).toEqual(expect.any(String))
    await say('Did the screws come?', id)
    const rows = await cliTakes()
    await op({ id, state: 'working', reply: PICTURE3 })
    await reportSet()
    // The report now says a turn ended after the op: a bound read from it would count the op as an earlier turn's.
    expect(Date.parse((await getTask(flow.taskId)).status_report!.turn_ended_at!)).toBeGreaterThan(Date.parse((await card(id)).replyAt!))
    restart()
    const q = await questionAfter(await turnEnds(rows, 'They came; all up.'))
    expect(refOf(q.prompt)).toBeUndefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE3 })
  }, 40_000)

  it('a row told something is listed, and its line in another state yields: the card holds, the session is told', async () => {
    await say('Does the pipe change anything?', id)
    const rows = await cliTakes()
    await op({ id, state: 'working', reply: PICTURE2 })
    // A card line the reply gave that could not be read: told on the thread's row of the question.
    const q = await questionAfter(await turnEnds(rows, `Yes, it moves.\n\n<walnut-card thread="${id}" state="working" summary="Moved." colour="red"/>`))
    expect(refOf(q.prompt)).toBeDefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE2 })
    expect(ridingKeys(SID)).toContain(`card-line:${id}:yielded`)
  }, 40_000)

  it('the turn\'s end heard twice (its result, then a snapshot that saw it settle): one turn, the question leaves the thread out, the card holds', async () => {
    await say('Is the paint done?', id)
    const rows = await cliTakes()
    await op({ id, state: 'working', reply: PICTURE4 })
    const ended = await turnEnds(rows, 'Touched up and dry.')
    // The second hearing of that end, a moment later (session-snapshot-apply.ts tells the hooks again).
    await new Promise((r) => setTimeout(r, 40))
    // The snapshot's own write first (the record's running, then its idle), as a real one; it names no runner turn.
    await snapshotSettles({ gen: null })
    const q = await questionAfter(ended)
    expect(refOf(q.prompt)).toBeUndefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE4 })
  }, 40_000)
})
