/**
 * His question on a card that waits on his decision sets the decision aside until he asks for the
 * choices, through a real server and turn end with only the CLI faked (experiment
 * threads_answer_before_ask; src/core/org/thread-held-ask.ts, thread-held-ask-release.ts).
 *
 * 2026-12-22: he wrote a question on a decision card; the session put the same decision back with
 * thread_update 22 seconds later, before it had answered anything. Here: that write, a decision line at
 * the turn's end, and the turn's status answer asking it again all leave the card answered with no
 * buttons; it is back when he asks for the choices, and gone when he decides in his own words.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-held-ask', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { answerBeforeAskNow } from '../../src/core/org/answer-before-ask-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { withAfterPick } from '../helpers/choice-card.js'
import { cliStarts, cliTakes, flow, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000d1d1'
const KIND = 'kind="spending" why="the dearer choice costs twice the budget he set"'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the basil.'
const POT = 'One big pot or three small ones for the basil?'
const SUMMARY = withAfterPick('Both were priced this week: the first costs less, the second lasts twice as long.')

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Balcony basil helper', project: 'Garden' })
}, 40_000)

afterAll(stopFlow)

const threads = async (): Promise<OrgThread[]> => (await readThreads(flow.taskId)).threads
const hisLast = (t: OrgThread) => [...t.messages].filter((m) => !m.delivery?.by).pop()!

describe('a decision he asked about instead of deciding', () => {
  let basil = ''
  const POT_LINE = (more = '') => `<walnut-card thread="${basil}" state="needs" ask="${POT}" summary="${SUMMARY}" options="One big pot (recommended); Three small pots" ${KIND} latest="One big pot or three small ones"${more}/>`

  /** The session's own thread_update, before it answered anything: the same decision again. */
  const AGAIN = { state: 'needs', decision: 'same', reply: SUMMARY, options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }], user_kind: 'spending', user_kind_why: 'the dearer choice costs twice the budget he set' }
  const patch = async (body: Record<string, unknown>) => {
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${basil}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify(body) })
    expect(res.status, await res.clone().text()).toBe(200)
    return await res.json() as { thread: OrgThread }
  }
  /** Asked again: accepted, set aside, and nothing before him. */
  async function askedAgainStaysAside(): Promise<void> {
    await patch(AGAIN)
    isAside(of(await threads(), basil)!)
  }
  function isAside(t: OrgThread): void {
    expect(t.state).not.toBe('needs')
    expect(t.options).toBeUndefined()
    expect(t.askAfterAnswer).toBeDefined()
  }
  function isBack(t: OrgThread, answer: string): void {
    expect(t.state).toBe('needs')
    expect(t.options?.map((o) => o.label)).toEqual(['One big pot', 'Three small pots'])
    expect(t.askAfterAnswer).toBeUndefined()
    expect(hisLast(t).answer?.text).toContain(answer)
    expect(t.reply ?? '').not.toMatch(/Since your message/)
  }

  it('the first decision goes up on its thread', async () => {
    // As his install runs: the reply's words above a card line are the answer under his message.
    await setTag(true, { threads_one_card: true, threads_one_matter: true, threads_reply_is_card: true, threads_answer_before_ask: true })
    await vi.waitFor(() => { expect(answerBeforeAskNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
    await say('One big pot or three small ones for the basil? Put it to me as a decision.')
    const rows = await cliTakes()
    // His message is chat until the session takes it: it opens it as the card the decision goes up on.
    cliStarts(rows)
    basil = await opensHisChat('Basil pots')
    flow.statusAnswer = WORKING
    await questionAfter(await turnEnds(rows, `The big pot dries out more slowly.\n\n${POT_LINE()}`))
    expect(of(await threads(), basil)).toMatchObject({ state: 'needs', ask: POT })
  }, 60_000)

  it('his question takes the choices away; asked again mid-turn and answered, it stays away', async () => {
    await say('Wait, does the big pot fit on the sill, and how heavy is it with soil?', basil)
    isAside(of(await threads(), basil)!)
    const rows = await cliTakes()
    await askedAgainStaysAside()
    await questionAfter(await turnEnds(rows, `It fits: the sill is 24 cm deep and the pot 22 cm. With wet soil it weighs about 9 kg. This still waits on you.\n\n<walnut-card thread="${basil}" state="answered" latest="The big pot fits the sill"/>`))
    const t = of(await threads(), basil)!
    isAside(t)
    expect(t.state).toBe('answered')
    expect(hisLast(t).answer?.text).toContain('the sill is 24 cm deep')
    await askedAgainStaysAside()
  }, 90_000)

  it('a decision line under the answer shows the answer alone, and the turn\'s status ask adds no Needs you', async () => {
    await say('Damn so confusing, I dont get why the small ones cost more', basil)
    const rows = await cliTakes()
    flow.statusAnswer = `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${POT}\nFOR_USER_ASK_OWN: spending: the dearer choice costs twice the budget he set\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: One big pot (recommended) | Three small pots\nFOR_USER_NOW: Waiting for the pot choice.`
    const tail = `Three small pots need three saucers, which is where the extra cost comes from.\n\n${POT_LINE(' decision="same"')}`
    expect((await stopHook(tail)).decision).toBeUndefined()
    await questionAfter(await turnEnds(rows, tail))
    flow.statusAnswer = WORKING
    const t = of(await threads(), basil)!
    isAside(t)
    expect(t.state).toBe('answered')
    expect(hisLast(t).answer?.text).toContain('three saucers')
    const { getTask } = await import('../../src/core/task-manager.js')
    expect((await getTask(flow.taskId)).status_report?.ask).toBeFalsy()
  }, 90_000)

  it('he asks for the choices: they are back with their buttons at the end of that turn', async () => {
    await say('show me the options again', basil)
    const rows = await cliTakes()
    await questionAfter(await turnEnds(rows, `Here are the two again.\n\n<walnut-card thread="${basil}" state="answered" latest="The two choices again"/>`))
    await vi.waitFor(async () => { await resolveThreadAnswers(flow.taskId); isBack(of(await threads(), basil)!, 'Here are the two again') }, { timeout: 15_000, interval: 250 })
  }, 90_000)

  it('he asks once more, then decides in his own words: nothing is asked any more', async () => {
    await say('And if I go away for a week?', basil)
    await questionAfter(await turnEnds(await cliTakes(), `A week away is fine with the big pot: it holds water for about ten days.\n\n<walnut-card thread="${basil}" state="answered" latest="A week away is fine"/>`))
    isAside(of(await threads(), basil)!)
    // Escaped: "approved, I will click it in the review page".
    await say('\u6279\u51c6\uff0c\u6211\u53bb\u8bc4\u5ba1\u9875\u9762\u70b9', basil)
    const t = of(await threads(), basil)!
    expect(t.state).toBe('working')
    expect(t.askAfterAnswer).toBeUndefined()
  }, 90_000)
})
