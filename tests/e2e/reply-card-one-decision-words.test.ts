/**
 * The original premise of tests/e2e/reply-card-one-decision.test.ts cases 1 and 2 (2026-11-25): a
 * card line put a decision up, and the status answer after the turn asked it again with NO
 * FOR_USER_ASK_ID. Since 2026-12-15 (the owner, review askdisp round 1, H2) two places are one
 * decision only by an id or the same words exactly (src/core/org/ask-alike.ts):
 *  - word for word (case and spaces aside), with the same choices: one card, nothing told;
 *  - reworded: stored as said, so both show, and the session is told once (its next message, or the
 *    next status question's row of that card, whichever comes first); once it names the card's id
 *    (FOR_USER_ASK_ID, as the question lists it) one card; while it declares nothing, two, told no more.
 * Real turn ends and status questions (tests/helpers/reply-card-flow.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-one-decision-words', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getTask } from '../../src/core/task-manager.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { cardOf, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-0000000dec2e'
let taskId = ''
/** A subject thread his later messages go to: one he writes on a needs card answers that card (threads-model.ts fileMessage: it reads working). */
let shed = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  taskId = flow.taskId
}, 40_000)

afterAll(stopFlow)

const asking = (ask: string, options: string, more = ''): string => [
  'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: spending: the dearer choice costs twice the budget he set',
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
const line = (thread: string, ask: string, options: string) => `<walnut-card thread="${thread}" state="needs" title="${ask.slice(0, 30)}" ask="${ask}" summary="${withAfterPick('Both were priced this week.')}" options="${options}" kind="spending" why="the dearer one costs twice the budget he set"/>`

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

  it('reworded: both show and the session is told once; naming the card\'s id then makes one card', async () => {
    // A subject of its own first: his next messages go there, never onto the card they are about.
    await say('When should the shed be painted?')
    let rows = await cliTakes()
    shed = await cardOf(rows[0])
    flow.statusAnswer = WORKING
    await questionAfter(await turnEnds(rows, `Late spring, once it is dry.\n\n<walnut-card thread="${shed}" state="answered" title="Painting the shed"/>`))

    await say('Larch or oak for the orchard fence posts? Put it to me as a decision.')
    rows = await cliTakes()
    const fence = await cardOf(rows[0])
    const CARD = 'Larch or oak for the orchard fence posts?'
    flow.statusAnswer = asking('Which wood should the orchard fence posts be: larch or oak?', 'Larch (recommended) | Oak')
    await questionAfter(await turnEnds(rows, `Both last.\n\n${line(fence, CARD, 'Larch (recommended); Oak')}`))
    // Stored as said: the card and the task's own ask both wait on him (alike words join nothing).
    expect((await task()).status_report?.ask).toBe('Which wood should the orchard fence posts be: larch or oak?')
    expect((await waitingOnHim()).some((t) => t.id === fence)).toBe(true)
    await vi.waitFor(async () => { expect(ownAsk(await task())).toHaveLength(1) }, { timeout: 10_000, interval: 200 })
    // Told once: on its next message, or the card's row of the next question.
    expect(ridingLine(SID, `alike-answer:${fence}`)).toMatch(/Your report's ask looks like the decision th-[0-9a-f]+'s card asks \("Larch or oak for the orchard fence posts\?"\): if it is that one, its card line with decision="ask-[a-z0-9]+" makes them one, or leave it out of FOR_USER_ASK, the card asks him; if another, nothing\./)

    // The next turn: his next message carries the told line (it came first, so the card's row of the
    // question says it no more); the question lists the card with its id, and the session names that id.
    await say('Thanks, I will think.', shed)
    rows = await cliTakes()
    expect(rows[0].message).toContain(`- Your report's ask looks like the decision ${fence}'s card asks`)
    expect(ridingLine(SID, `alike-answer:${fence}`)).toBeUndefined()
    let listed = ''
    flow.statusAnswer = (prompt: string) => {
      listed = /"Larch or oak for the orchard fence posts\?" \((ask-[a-z0-9]+)\)/.exec(prompt)?.[1] ?? ''
      return asking('Which wood should the orchard fence posts be: larch or oak?', 'Larch (recommended) | Oak', `\nFOR_USER_ASK_ID: ${listed}`)
    }
    const q = await questionAfter(await turnEnds(rows, 'Take your time.'))
    expect(listed).toMatch(/^ask-/)
    expect(q.prompt).not.toContain('Your report\'s ask looks like the decision')
    expect((await task()).status_report?.ask).toBeUndefined()
    await vi.waitFor(async () => {
      expect(ownAsk(await task())).toEqual([])
      expect((await waitingOnHim()).filter((t) => t.id === fence)).toHaveLength(1)
    }, { timeout: 10_000, interval: 200 })
  }, 90_000)

  it('reworded and never declared: two stay, and it is told no second time', async () => {
    await say('Rubber or clay liner for the pond? Put it to me as a decision.')
    let rows = await cliTakes()
    const pond = await cardOf(rows[0])
    const OWN = 'Which liner should the pond get: rubber or clay?'
    flow.statusAnswer = asking(OWN, 'Rubber (recommended) | Clay')
    await questionAfter(await turnEnds(rows, `Rubber is cheaper.\n\n${line(pond, 'Rubber or clay liner for the pond?', 'Rubber (recommended); Clay')}`))
    expect(ridingLine(SID, `alike-answer:${pond}`)).toBeTruthy()
    // The session's next message takes the told line; it says the same again with no id.
    await say('Hmm.', shed)
    rows = await cliTakes()
    flow.statusAnswer = asking(OWN, 'Rubber (recommended) | Clay')
    await questionAfter(await turnEnds(rows, 'Noted.'))
    expect((await task()).status_report?.ask).toBe(OWN)
    expect(ridingLine(SID, `alike-answer:${pond}`)).toBeUndefined()
    await vi.waitFor(async () => {
      expect(ownAsk(await task())).toHaveLength(1)
      expect((await waitingOnHim()).some((t) => t.id === pond)).toBe(true)
    }, { timeout: 10_000, interval: 200 })
    expect((await readThreads(taskId)).threads.filter((t) => t.reportAsk).length).toBeLessThanOrEqual(1)
  }, 90_000)
})
