/**
 * His reply on a card that waits on his decision ends that decision, and he is answered before he is
 * asked again, through a real server and turn end with only the CLI faked (experiment
 * threads_answer_before_ask; src/core/org/thread-return.ts).
 *
 * 2026-12-22: he wrote a question on a decision card; the session put the same decision back with
 * thread_update 22 seconds later, before it had answered anything. Here: that write is refused, the
 * answer alone leaves the card with no decision, and a new one goes up with its buttons in the reply
 * that answers him.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-answer-first', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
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

describe('a decision he wrote back on instead of picking', () => {
  let basil = ''
  const POT_LINE = (more = '') => `<walnut-card thread="${basil}" state="needs" ask="${POT}" summary="${SUMMARY}" options="One big pot (recommended); Three small pots" ${KIND} latest="One big pot or three small ones"${more}/>`

  /** The session's own thread_update before it answered anything: the same decision again. */
  const again = () => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${basil}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
    body: JSON.stringify({ state: 'needs', decision: 'same', since_you_wrote: 'I explained the sill and the weight.', reply: SUMMARY, options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }], user_kind: 'spending', user_kind_why: 'the dearer choice costs twice the budget he set' }),
  })
  async function refusedFirst(): Promise<void> {
    const res = await again()
    expect(res.status).toBe(409)
    expect(await res.text()).toMatch(/has no answer yet.*answer him in words/s)
    isOver(of(await threads(), basil)!)
  }
  function isOver(t: OrgThread): void {
    expect(t.state).not.toBe('needs')
    expect(t.options).toBeUndefined()
  }
  function isUp(t: OrgThread, answer: string): void {
    expect(t.state).toBe('needs')
    expect(t.options?.map((o) => o.label)).toEqual(['One big pot', 'Three small pots'])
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

  it('his question ends it; asked again before his answer is refused, and the answer alone asks nothing', async () => {
    await say('Wait, does the big pot fit on the sill, and how heavy is it with soil?', basil)
    isOver(of(await threads(), basil)!)
    const rows = await cliTakes()
    expect(rows.map((r) => JSON.stringify(r)).join('\n')).toContain('It ended the decision that waited there')
    await refusedFirst()
    await questionAfter(await turnEnds(rows, `It fits: the sill is 24 cm deep and the pot 22 cm. With wet soil it weighs about 9 kg.\n\n<walnut-card thread="${basil}" state="answered" latest="The big pot fits the sill"/>`))
    const t = of(await threads(), basil)!
    isOver(t)
    expect(t.state).toBe('answered')
    expect(hisLast(t).answer?.text).toContain('the sill is 24 cm deep')
  }, 90_000)

  it('no other place asks it first: a new card is refused, and the task\'s own question asks nothing', async () => {
    await say('Which of the two needs less water?', basil)
    const rows = await cliTakes()
    cliStarts(rows)
    const created = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/open`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
      body: JSON.stringify({ title: POT, from: 'node', state: 'needs', ask: POT, reply: SUMMARY, text: SUMMARY, options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }], user_kind: 'spending', user_kind_why: 'the dearer choice costs twice the budget he set' }),
    })
    expect(created.status).toBe(409)
    expect(await created.text()).toMatch(/has no answer yet.*Answer him/s)
    flow.statusAnswer = `FOR_USER_STATE: needs-you\nFOR_USER_NOW: Waiting for the pot choice.\nFOR_USER_ASK: ${POT}\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: One big pot (recommended) | Three small pots`
    await questionAfter(await turnEnds(rows, 'Let me check the watering table first.'))
    flow.statusAnswer = WORKING
    isOver(of(await threads(), basil)!)
    expect((await threads()).some((t) => t.reportAsk || t.state === 'needs')).toBe(false)
    const { getTask } = await import('../../src/core/task-manager.js')
    expect((await getTask(flow.taskId)).user_status?.actions?.some((a) => a.kind === 'ask') ?? false).toBe(false)
  }, 90_000)

  it('a decision still needed goes up with its buttons in the reply that answers him, whatever its decision attribute', async () => {
    await say('Damn so confusing, I dont get why the small ones cost more', basil)
    const rows = await cliTakes()
    // The session read his message: a reply answers only what it read.
    cliStarts(rows)
    const tail = `Three small pots need three saucers, which is where the extra cost comes from.\n\n${POT_LINE(' decision="new"')}`
    expect(await stopHook(tail)).not.toHaveProperty('decision')
    await questionAfter(await turnEnds(rows, tail))
    isUp(of(await threads(), basil)!, 'three saucers')
  }, 90_000)

  it('a decision line with no words of an answer is not written, and one note at once says to answer him first', async () => {
    await say('And if I go away for a week?', basil)
    const rows = await cliTakes()
    // The session read his message: a reply answers only what it read.
    cliStarts(rows)
    expect(await stopHook(POT_LINE())).not.toHaveProperty('decision')
    await questionAfter(await turnEnds(rows, POT_LINE()))
    isOver(of(await threads(), basil)!)
    // The note starts the session's next turn: he writes nothing.
    const note = await cliTakes()
    expect(note).toHaveLength(1)
    expect(note[0].message).toContain('outcome="card-line-late"')
    expect(note[0].message).toMatch(/Answer him/)
    const tail = `A week away is fine with the big pot: it holds water for about ten days.\n\n${POT_LINE()}`
    await questionAfter(await turnEnds(note, tail))
    isUp(of(await threads(), basil)!, 'ten days')
  }, 90_000)

  it('he says yes in his own words: it is over, and nothing asks him', async () => {
    // Escaped: "approved, I will click it in the review page".
    await say('\u6279\u51c6\uff0c\u6211\u53bb\u8bc4\u5ba1\u9875\u9762\u70b9', basil)
    const t = of(await threads(), basil)!
    expect(t.state).toBe('working')
    isOver(t)
  }, 90_000)
})
