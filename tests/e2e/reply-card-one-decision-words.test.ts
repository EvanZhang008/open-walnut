/**
 * The base case of tests/e2e/reply-card-one-decision.test.ts cases 1 and 2: a card line puts a
 * decision up, and the status answer after the turn asks it again with NO FOR_USER_ASK_ID. Two
 * places are one decision only by an id or the same words exactly, because words that are merely
 * alike can be two different decisions (src/core/org/ask-alike.ts):
 *  - word for word (case and spaces aside), with the same choices: one card, nothing told;
 *  - reworded: stored as said, so both show; once it names the card's id (FOR_USER_ASK_SAME, as the
 *    question lists it) one card.
 * Real turn ends and status questions (tests/helpers/reply-card-flow.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-one-decision-words', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getTask } from '../../src/core/task-manager.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { cardOf, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-0000000dec2e'
let taskId = ''
/** A subject thread the later messages go to: a message written on a needs card answers that card (threads-model.ts fileMessage: it reads working). */
let shed = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  taskId = flow.taskId
}, 40_000)

afterAll(stopFlow)

const asking = (ask: string, options: string, more = ''): string => [
  'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: spending: the dearer choice costs twice as much as the other one',
  'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${options}`, 'FOR_USER_NOW: The choice is laid out for him.', 'FOR_USER_NEXT: He picks, then I order.',
].join('\n') + more
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the garden.'
async function waitingOnHim(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => !t.closed && t.state === 'needs')
}
const ownAsk = (t: Task | null | undefined) => (t?.user_status?.actions ?? []).filter((i) => i.kind === 'ask')
const task = async (): Promise<Task> => (await getTask(taskId))!
const line = (thread: string, ask: string, options: string) => `<walnut-card thread="${thread}" state="needs" title="${ask.slice(0, 30)}" ask="${ask}" summary="${withAfterPick('Both were priced this week.')}" options="${options}" kind="spending" why="the dearer one costs twice as much as the other one"/>`

describe('a decision a card asks, asked again in the status answer with no id', () => {
  it('word for word, case and spaces aside: one card, the task asks nothing of its own, nothing told', async () => {
    await setTag(true, { threads_one_card: true })
    await say('Raised bed or straight in the ground for the tomatoes? Put it to me as a decision.')
    const rows = await cliTakes()
    const tomatoes = await cardOf(rows[0])
    flow.statusAnswer = asking('raised bed or planting straight in the  ground for the tomatoes?', 'Raised bed (recommended) | In the ground')
    await questionAfter(await turnEnds(rows, `Both work.\n\n${line(tomatoes, 'Raised bed or planting straight in the ground for the tomatoes?', 'Raised bed (recommended); In the ground')}`))
    expect((await waitingOnHim()).map((t) => t.id)).toEqual([tomatoes])
    expect((await task()).status_report?.ask).toBeUndefined()
    expect(ridingLine(SID, `alike-answer:${tomatoes}`)).toBeUndefined()
    await vi.waitFor(async () => { expect(ownAsk(await task())).toEqual([]) }, { timeout: 10_000, interval: 200 })
  }, 60_000)

  it('reworded: asked once and kept as said, both show; naming the card at the next turn makes one card', async () => {
    // A subject of its own first: the user's next messages go there, never onto the card they are about.
    await say('When should the shed be painted?')
    let rows = await cliTakes()
    shed = await cardOf(rows[0])
    flow.statusAnswer = WORKING
    await questionAfter(await turnEnds(rows, `Late spring, once it is dry.\n\n<walnut-card thread="${shed}" state="answered" title="Painting the shed"/>`))

    await say('Larch or oak for the orchard fence posts? Put it to me as a decision.')
    rows = await cliTakes()
    const fence = await cardOf(rows[0])
    const CARD = 'Larch or oak for the orchard fence posts?'
    const prompts: string[] = []
    flow.statusAnswer = (prompt: string) => { prompts.push(prompt); return asking('Which wood should the orchard fence posts be: larch or oak?', 'Larch (recommended) | Oak') }
    await questionAfter(await turnEnds(rows, `Both last.\n\n${line(fence, CARD, 'Larch (recommended); Oak')}`))
    // One status question for the turn, which names the card: its answer is not asked about again.
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain(`${fence} "${CARD}"`)
    // Stored as said: the card and the task's own ask both wait on the user (alike words join nothing).
    expect((await task()).status_report?.ask).toBe('Which wood should the orchard fence posts be: larch or oak?')
    expect((await waitingOnHim()).some((t) => t.id === fence)).toBe(true)
    await vi.waitFor(async () => { expect(ownAsk(await task())).toHaveLength(1) }, { timeout: 10_000, interval: 200 })
    // The next turn: the question lists the card, and the session names it.
    await say('Thanks, I will think.', shed)
    rows = await cliTakes()
    let listed = ''
    flow.statusAnswer = (prompt: string) => {
      listed = /(th-[0-9a-f]+) "Larch or oak for the orchard fence posts\?"/.exec(prompt)?.[1] ?? ''
      return asking('Which wood should the orchard fence posts be: larch or oak?', 'Larch (recommended) | Oak', `\nFOR_USER_ASK_SAME: ${listed}`)
    }
    await questionAfter(await turnEnds(rows, 'Take your time.'))
    expect(listed).toBe(fence)
    expect((await task()).status_report?.ask).toBeUndefined()
    await vi.waitFor(async () => {
      expect(ownAsk(await task())).toEqual([])
      expect((await waitingOnHim()).filter((t) => t.id === fence)).toHaveLength(1)
    }, { timeout: 10_000, interval: 200 })
  }, 90_000)
})
