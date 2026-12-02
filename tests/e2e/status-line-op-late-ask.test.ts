/**
 * A status answer asked after the turn it is about, at a time that is not that turn's noted end
 * (review round 3, 2026-12-02: the bound read the turn's OWN end, so the op of that turn fell
 * before it and the answer's line replaced the op's summary again):
 *
 *   - the catch-up question (status-reconcile.ts runStatusReconcile): the turn's own question was
 *     missed, and the loop asks about that turn with the session's last status change, a moment
 *     after the hook noted the turn's end;
 *   - the idle watch (task-watch.ts runWatchPass), after a restart: it asks about the missed turn at
 *     "now", minutes later, the turn ends read back from the session record;
 *   - a restart's ask for the report it lost (report-phase.ts askMissedReports): a settle for a turn
 *     whose end is already on the record, heard seconds or minutes after it, is dated when the
 *     session went idle and adds no end.
 * Either way the question leaves the op's thread out and the card holds the op's summary.
 *
 * What's real: server, routes, stores, the op through the executor, the turn end, the reconcile and
 * watch passes, the status question and its answer. Mocked: constants, the daemon file reader, the
 * CLI (its side question). A missed question is one the session failed to answer. A restart is the
 * server's in-memory turn state emptied, the hooks' cached task and session record too.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-status-line-op-late-ask', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { bus, EventNames } from '../../src/core/event-bus.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { resetTurnEnds, SAME_END_MS } from '../../src/core/sessions/turn-ends.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import { runStatusReconcile } from '../../src/core/sessions/status-reconcile.js'
import { runWatchPass } from '../../src/core/sessions/task-watch.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000e0a75'
const WATCHER_SID = '5e55104a-0000-4000-8000-0000000e0a76'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Fitting the garage shelves.'
const TITLE = 'Garage shelves'
const PICTURE = 'Garage shelves: the wall is concrete, so the rails take 8 mm anchors at 60 cm. Left: the top shelf, waiting on the second rail. Drawing at /tmp/garage/shelves.png'
const PICTURE2 = 'Garage shelves, revised: the top shelf moves down one slot to clear the door spring. Anchors: 8 x 60 mm, two boxes left. Drawing at /tmp/garage/shelves-2.png'
const PICTURE3 = 'Garage shelves: the second rail is up and level with the first; the top shelf sits one slot down, clear of the door spring. Left: the end caps. Photo at /tmp/garage/shelves-3.png'
const SHORT = 'Shelves: rails up.'

const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const op = async (args: Record<string, unknown>) => {
  const r = await executeOp('thread_update', args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
const refOf = (prompt: string): string | undefined => new RegExp(`\\b(t\\d+) "${TITLE}" \\(`).exec(prompt)?.[1]
/** The session's answer: its state, and a line with other words for the shelves thread when the question lists it. */
const answer = (prompt: string): string => { const ref = refOf(prompt); return ref ? `${WORKING}\nFOR_USER_THREAD: ${ref} | working | ${SHORT}` : WORKING }
/** The turn's own question is missed: the session does not answer it. */
const missed = (): string => { throw new Error('the side question timed out') }
const restart = () => {
  resetTurnEnds(); resetHeldCards()
  ;(getSessionHookDispatcher() as unknown as { payloadBuilder: { clearAll(): void } } | null)?.payloadBuilder.clearAll()
}
const MIN = 60_000

/**
 * A turn with the op, whose own status question is missed; then the stored report reads older than
 * that turn (missed by minutes), and the session's last status change comes `lateMs` after the end.
 */
async function missedTurn(id: string, text: string, picture: string, lateMs: number): Promise<number> {
  await say(text, id)
  const rows = await cliTakes()
  await op({ id, state: 'working', reply: picture })
  flow.statusAnswer = missed
  const ended = await turnEnds(rows, 'I have drawn it up.')
  await questionAfter(ended)
  flow.statusAnswer = answer
  const r = (await getTask(flow.taskId)).status_report!
  const old = new Date(Date.now() - 10 * MIN).toISOString()
  await updateTaskRaw(flow.taskId, { status_report: { ...r, at: old, turn_ended_at: old } }, { source: 'test' })
  await updateSessionRecord(SID, { process_status: 'idle', last_status_change: new Date(ended + lateMs).toISOString() })
  await vi.waitFor(async () => { expect(Date.parse((await getSessionByClaudeId(SID))?.turnEnds?.last ?? '')).toBeGreaterThanOrEqual(ended - 1000) }, { timeout: 5000 })
  return ended
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garage helper', project: 'Home' })
  await setTag(true)
  flow.statusAnswer = answer
}, 40_000)
afterAll(stopFlow)

describe('a status answer asked late about the op\'s turn never replaces the op\'s summary', () => {
  let id = ''

  it('a first turn, answered as usual', async () => {
    await say('Can you plan the garage shelves?')
    const rows = await cliTakes()
    id = filedUnder(rows[0])
    await questionAfter(await turnEnds(rows, `On it.\n\n<walnut-card thread="${id}" state="working" title="${TITLE}" summary="Measuring the wall."/>`))
    expect((await card(id)).state).toBe('working')
  }, 40_000)

  it('the catch-up question, its time the status change 300 ms after the turn\'s end: the thread is left out, the card holds', async () => {
    await missedTurn(id, 'What about the top shelf?', PICTURE, 300)
    const before = flow.asked.length
    expect(await runStatusReconcile(Date.now() + 3 * MIN)).toEqual([flow.taskId])
    await settleStatusQuestion(SID, 10_000)
    expect(flow.asked.length).toBe(before + 1)
    expect(refOf(flow.asked[before].prompt)).toBeUndefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE })
  }, 40_000)

  it('the idle watch after a restart, asking at "now" minutes later: the bound comes from the record, the card holds', async () => {
    const watcher = (await addTask({ title: 'Garage lead', project: 'Home' })).task.id
    await updateTaskRaw(watcher, { phase: 'IN_PROGRESS' }, { source: 'test' })
    await createSessionRecord(WATCHER_SID, watcher, 'Home')
    await updateSessionRecord(WATCHER_SID, { process_status: 'idle' })
    await missedTurn(id, 'Does the door spring get in the way?', PICTURE2, 300)
    await updateTaskRaw(flow.taskId, { watch: { by: watcher, every_ms: 10 * MIN, set_at: new Date(Date.now() - 2 * 3_600_000).toISOString() } }, { source: 'test' })
    restart()
    const before = flow.asked.length
    expect(await runWatchPass(Date.now() + 3 * MIN)).toEqual([flow.taskId])
    await settleStatusQuestion(SID, 10_000)
    expect(flow.asked.length).toBe(before + 1)
    expect(refOf(flow.asked[before].prompt)).toBeUndefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE2 })
  }, 40_000)

  it('a restart\'s ask for the lost report, seconds after the turn: its settle adds no end, the thread is left out, the card holds', async () => {
    const ended = await missedTurn(id, 'Is the second rail up?', PICTURE3, 300)
    // Past the time two hearings of one end fall together by themselves.
    await new Promise((r) => setTimeout(r, Math.max(0, ended + SAME_END_MS + 400 - Date.now())))
    restart()
    const before = flow.asked.length
    // What report-phase.ts askMissedReports sends for a task whose report a restart lost.
    bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: SID, taskId: flow.taskId, source: 'restart' }, ['*'], { source: 'report-phase' })
    await vi.waitFor(() => { expect(flow.asked.length).toBe(before + 1) }, { timeout: 15_000, interval: 100 })
    await settleStatusQuestion(SID, 10_000)
    expect(refOf(flow.asked[before].prompt)).toBeUndefined()
    expect(await card(id)).toMatchObject({ state: 'working', reply: PICTURE3 })
  }, 40_000)
})
