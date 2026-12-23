/**
 * A new decision on a card's matter shows as one card (experiment threads_decision_one_card,
 * src/core/org/thread-decision-fold.ts; 2026-12-01: in real use a node answered his message on a
 * card that had asked him, and asked another decision about that matter in the same reply; the old
 * card, answered, and the new one, waiting, stood side by side with one title for four hours).
 * On a real server, the real card-line path (tests/helpers/reply-card-flow.ts):
 *
 *   - a card of the node's asks him a decision; he writes in it;
 *   - the reply answers him and asks another decision about that matter (decision="new"): exactly
 *     ONE card in his view, waiting on him, holding the earlier answer under the new question, and
 *     the turn's end keeps it so;
 *   - his answer from that card: one thread holds every message, and the old card's id answers as
 *     the kept thread.
 *
 * What's real: server, routes, task and threads stores, the send path, the Stop check, the turn end,
 * the card lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-decision-one-card', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { threadIdNow, type OrgThread } from '../../src/core/org/threads-model.js'
import { shownToHim } from '../../src/core/org/thread-view.js'
import { decisionOneCardNow, joinLaterNow } from '../../src/core/org/thread-one-matter.js'
import { cardOf, cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-00000000f01d'
const KIND = 'kind="spending" why="the dearer choice costs twice the budget he set"'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the basil.'
const FIRST = 'Terracotta trough or self-watering planter for the basil? Put it to me as a decision.'
const HIS = 'Forget the planter. Ask me where the basil should stand instead.'
const PLANTER = 'Terracotta trough or self-watering planter for the basil?'
const SPOT = 'Windowsill or balcony rail for the basil?'
const SINCE = 'Set the planter question aside, as you asked: where it stands decides the planter.'
const SUMMARY = withAfterPick('Both spots were measured this week: the rail gets six hours of sun, the sill three.')

const threads = async (): Promise<OrgThread[]> => (await readThreads(flow.taskId)).threads
const openIds = async () => (await threads()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)
/** His Threads as his clients read them, kept to what his view shows (thread-view.ts shownToHim). */
async function inHisView(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => shownToHim(t))
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Balcony basil helper', project: 'Garden' })
  await setTag(true, { threads_one_card: true, threads_join_later: true, threads_decision_one_card: true })
  await vi.waitFor(() => { expect(decisionOneCardNow()).toBe(true); expect(joinLaterNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)
afterAll(stopFlow)

describe('a new decision on a card\'s matter', () => {
  it('shows as one card holding the earlier answer, and his answer joins the two under the old id', async () => {
    // A card of the node's asks him a decision.
    await say(FIRST)
    let rows = await cliTakes()
    const basil = await cardOf(rows[0])
    flow.statusAnswer = WORKING
    const first = `<walnut-card thread="${basil}" state="needs" title="Basil planter" ask="${PLANTER}" summary="${withAfterPick('Both were priced this week: the first costs less, the second lasts twice as long.')}" options="Self-watering planter (recommended); Terracotta trough" ${KIND}/>`
    expect((await stopHook(`x\n\n${first}`)).decision).toBeUndefined()
    await questionAfter(await turnEnds(rows, `The self-watering one needs less care.\n\n${first}`))
    expect(of(await threads(), basil)).toMatchObject({ state: 'needs', ask: PLANTER })

    // He writes in it; the reply answers him and asks another decision about that matter.
    await say(HIS, basil)
    rows = await cliTakes()
    expect(filedUnder(rows[0])).toBe(basil)
    const line = `<walnut-card thread="${basil}" state="needs" title="Basil spot" ask="${SPOT}" summary="${SUMMARY}" options="Balcony rail (recommended); Windowsill" ${KIND} since="${SINCE}" decision="new"/>`
    const reply = `The rail gets more sun.\n\n${line}`
    expect((await stopHook(reply)).decision).toBeUndefined()

    // Exactly one card in his view: the new decision, the earlier answer under its question.
    const check = async () => {
      const view = await inHisView()
      expect(view.map((t) => t.title)).toEqual(['Basil spot'])
      expect(view[0]).toMatchObject({ state: 'needs', ask: SPOT })
      expect(view[0].reply).toBe(`${SUMMARY}\n\n**Earlier on this card:** ${SINCE}`)
      return view[0].id
    }
    const opened = await check()
    expect(opened).not.toBe(basil)
    expect(of(await threads(), basil)).toMatchObject({ state: 'pending', reply: SINCE, foldedUnder: { into: opened }, joinAfter: { into: opened } })

    // The turn's end, with the same reply, keeps it so.
    await questionAfter(await turnEnds(rows, reply))
    expect(await check()).toBe(opened)

    // His answer from the card: one thread holds every message, the old id answers as the kept thread.
    await say(`Answer to "${SPOT}": Balcony rail`, opened)
    await vi.waitFor(async () => expect(await openIds()).toEqual([opened]), { timeout: 20_000, interval: 200 })
    const kept = of(await threads(), opened)!
    expect(kept.messages.map((m) => m.text)).toEqual([FIRST, HIS, `Answer to "${SPOT}": Balcony rail`])
    expect(kept.state).not.toBe('needs')
    expect(threadIdNow(await readThreads(flow.taskId), basil)).toBe(opened)
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${basil}`)
    expect(res.status).toBe(200)
    const body = await res.json() as { thread: OrgThread; merged_from?: { id: string; into: { id: string } } }
    expect(body.thread.id).toBe(opened)
    expect(body.merged_from).toMatchObject({ id: basil, into: { id: opened } })
  }, 120_000)
})
