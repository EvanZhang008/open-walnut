/**
 * What he answered on other tasks' cards is listed at the end of the very turn that puts a new question to him by a card
 * line in its reply (src/core/recent-answers.ts asksHimNow), and not at the end of the turns before it, which ask nothing.
 *
 * The turn is a real one (tests/helpers/reply-card-flow.ts): he writes through the phone's send route, the CLI takes the
 * line, the turn ends with the runner's event, and the status question is the one the turn-complete hook arms.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-recent-answers-asking-turn'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cardOf, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-00000000b2a5'
const HEAD = 'The user answered these on cards of other tasks in the last 7 days'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Compost helper', project: 'Orchard' })
  await setTag(true, { ask_threads: true, threads_pop_up: true, asks_once_across_org: true })
  await vi.waitFor(async () => expect(await asksOnceOn()).toBe(true), { timeout: 5000 })
  // He answered a card of another team's task, from its lead's Threads.
  const lead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  await updateTaskRaw(lead, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  const pump = (await addTask({ title: 'Greenhouse pump', project: 'Orchard', parent_task_id: lead } as never)).task.id
  await updateTaskRaw(pump, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  const card = {
    id: 'th-feed0201', title: 'Greenhouse pump restart', titled: true, ask: 'Restart the pump now, or tonight?', state: 'needs', options: [{ id: 'o1', label: 'Restart it now' }, { id: 'o2', label: 'Tonight' }],
    needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${pump}`, reply: 'The timer restarts it at nine tonight.', replyAt: ago(30), reply_by: `task:${pump}`,
    opener: { text: 'The pump stalled at noon.', at: ago(31), from: 'node', by: `task:${pump}` }, messages: [],
  } as OrgThread
  await writeThreadsFor(pump, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
  const askId = (await readThreads(pump)).threads[0]!.askId!
  const res = await fetch(`${flow.base}/api/v1/tasks/${lead}/threads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Tonight', thread: 'th-feed0201', ask_id: askId }) })
  expect(res.status, await res.text()).toBeLessThan(300)
}, 60_000)

afterAll(stopFlow)

describe('his answers elsewhere, at the end of the turn whose card line asks him', () => {
  it('a turn that asks nothing is given none; the turn whose line asks is given them at its own end; the next is not', async () => {
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Pricing the bins.'
    await say('Price a wooden and a plastic compost bin.')
    let rows = await cliTakes()
    const bin = await cardOf(rows[0])
    const quiet = await questionAfter(await turnEnds(rows, 'Pricing both now.'))
    expect(quiet.prompt).not.toContain(HEAD)
    expect((await getTask(flow.taskId))!.answers_listed_at).toBeUndefined()

    await say('Put the choice to me as a decision.', bin)
    rows = await cliTakes()
    flow.statusAnswer = 'FOR_USER_STATE: needs-you\nFOR_USER_NOW: The bin choice waits for him.\nFOR_USER_NEXT: He picks, then I order.'
    const asking = await questionAfter(await turnEnds(rows, `Both last.\n\n<walnut-card thread="${bin}" state="needs" title="Compost bin" ask="Wood or plastic for the compost bin?" summary="${withAfterPick('Both were priced this week: the first costs less, the second lasts twice as long.')}" options="Wood (recommended); Plastic" kind="spending" why="the wooden bin costs twice the budget he set"/>`))
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === bin)).toMatchObject({ state: 'needs' })
    expect(asking.prompt).toContain(HEAD)
    expect(asking.prompt).toMatch(/card th-feed0201 "Greenhouse pump restart" .*He chose "Tonight"/)
    expect((await getTask(flow.taskId))!.answers_listed_at).toBeTruthy()

    await say('Thanks.')
    const after = await questionAfter(await turnEnds(await cliTakes(), 'Noted.'))
    expect(after.prompt).not.toContain(HEAD)
  }, 90_000)
})
