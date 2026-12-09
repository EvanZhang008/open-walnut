/**
 * A placement given in answer to the Stop check's hold is kept, when the turn ends while a helper of
 * the session still runs (src/core/org/reply-card.ts turnEndedWith, src/core/org/thread-for-now.ts).
 *
 * 2026-12-09, production: a session with background helpers ended its turns as withheld ends (the
 * runner says the result's words while that work runs: providers/claude-code-session.ts
 * announceOwnEnd), and such an end read its card lines but never settled the threads his messages
 * opened. The session answered the hold with the apart line, which was never stored; the mark stayed,
 * and after each restart (the hold's "once" is memory) the Stop check of a later turn, started by a
 * notification, held the same thread again with the same words.
 *
 * On a real server and the real card-line path (tests/helpers/reply-card-flow.ts): his message opens
 * a thread beside an open one, the reply's line places it nowhere, the Stop check holds, the session
 * answers with the line the hold asks for, the turn ends withheld; then the server forgets what only
 * its memory held, and a turn a notification started ends: its Stop check holds nothing. For an apart
 * line, a merge line and (threads_layers) an under line.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn-end hooks, the card
 * lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-for-now-withheld', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { log } from '../../src/logging/index.js'
import { cliTakesAndAnswers, filedUnder, flow, followupTurnEnds, runnerGen, setTag, say, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0b2'
const HOLD = 'is the thread Walnut opened for his message, and your reply did not place it yet'

async function switches(layers: boolean): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: layers })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(threadsLayersNow()).toBe(layers) }, { timeout: 5000 })
}
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const placedRows = (id: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === 'one matter: placed' && (d as { provisional?: string }).provisional === id).map(([, d]) => d as Record<string, unknown>)

/** The user's turn ends while a helper still runs: the runner says its result's words, withheld (announceOwnEnd 'withheld'). */
function withheldResultEnds(reply: string): void {
  bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: flow.sid, taskId: flow.taskId, source: 'withheld-result', result: reply, turnGen: runnerGen(), withheld: true }, ['*'], { source: 'session-runner' })
}

/**
 * His message opens a thread beside the open hedge thread; the reply's line places it nowhere and
 * the Stop check holds; the session answers with `answer(id)` alone, which the check passes; the turn
 * ends withheld. Answers the new thread's id.
 */
async function heldThenAnswered(text: string, answer: (id: string) => string): Promise<string> {
  const { id } = await asks(text)
  const plain = `Let me look into that.\n\n<walnut-card thread="${id}" state="working" title="${text.slice(0, 30)}"/>`
  await streamMessage(plain)
  const held = await stopHook(plain)
  expect(held.decision).toBe('block')
  expect(held.reason).toContain(HOLD)
  await streamMessage(answer(id))
  const again = await stopHook(answer(id))
  expect(again.decision, again.reason).toBeUndefined()
  withheldResultEnds(answer(id))
  return id
}

/**
 * The server forgets what only its memory held (a deploy's restart: the hold's "once" and where the
 * last turn read up to), and a notification's turn ends while the helper still runs: no Stop check
 * holds a thread his message opened again. (Other lines it may ask for, a thread his message went to
 * with no line after a restart, are another check's.)
 */
async function laterNoticeTurnHoldsNothing(): Promise<void> {
  resetCardNudges()
  resetHeldCards()
  const words = 'The soil test came back: slightly acid, which suits both beds.'
  expect((await stopHook(words)).reason ?? '').not.toContain(HOLD)
  await followupTurnEnds('<task-notification>a helper finished</task-notification>', words, { as: 'followup', withheld: true })
  resetCardNudges()
  expect((await stopHook(words)).reason ?? '').not.toContain(HOLD)
}

let hedge = ''

beforeAll(async () => {
  vi.spyOn(log.task, 'info')
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Allotment' })
  await switches(false)
  const { rows, id } = await asks('When should the beech hedge be trimmed?')
  hedge = id
  const reply = `Late summer, once the birds have finished nesting.\n\n<walnut-card thread="${hedge}" state="answered" title="Beech hedge trim"/>`
  expect((await stopHook(reply)).decision).toBeUndefined()
  await turnEnds(rows, reply)
  await vi.waitFor(async () => expect((await thread(hedge)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
}, 60_000)
afterAll(async () => { await stopFlow() })

describe('a placement given in answer to the hold, the turn ending while a helper runs', () => {
  it('apart: stored at that end, the mark gone, one placed row; a later turn holds nothing', async () => {
    const why = 'the soil of the tomato beds, not the hedge'
    const id = await heldThenAnswered('Which compost suits the tomato beds?', (t) => `<walnut-card thread="${t}" state="working" title="Tomato compost" apart="${why}"/>`)
    await vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
    const t = await thread(id)
    expect(t.apart).toMatchObject({ reason: why, by: `task:${flow.taskId}` })
    expect(t.apart!.from).toContain(hedge)
    expect(t.mergedInto).toBeUndefined()
    expect(placedRows(id)).toEqual([expect.objectContaining({ by: 'session', how: 'apart', kept: id })])
    await laterNoticeTurnHoldsNothing()
    expect((await thread(id)).apart?.reason).toBe(why)
    expect(placedRows(id)).toHaveLength(1)
  }, 90_000)

  it('merge: joined at that end, one placed row; a later turn holds nothing', async () => {
    const id = await heldThenAnswered('Should the hedge clippings go on the compost?', (t) => `<walnut-card thread="${t}" merge="${hedge}"/>`)
    await vi.waitFor(async () => expect((await thread(id)).mergedInto?.id).toBe(hedge), { timeout: 20_000, interval: 200 })
    expect(placedRows(id)).toEqual([expect.objectContaining({ by: 'session', how: 'joined', kept: hedge })])
    await laterNoticeTurnHoldsNothing()
    expect(placedRows(id)).toHaveLength(1)
  }, 90_000)

  it('under (threads_layers): put under the open thread at that end, the mark gone, one placed row; a later turn holds nothing', async () => {
    await switches(true)
    const id = await heldThenAnswered('Which shears should I buy for the hedge?', (t) => `<walnut-card thread="${t}" state="working" title="Hedge shears" under="${hedge}"/>`)
    await vi.waitFor(async () => expect((await thread(id)).branchOf?.id).toBe(hedge), { timeout: 20_000, interval: 200 })
    await vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
    expect(placedRows(id)).toEqual([expect.objectContaining({ by: 'session', how: 'branch', parent: hedge })])
    await laterNoticeTurnHoldsNothing()
    expect(placedRows(id)).toHaveLength(1)
  }, 90_000)
})
