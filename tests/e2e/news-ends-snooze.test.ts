/**
 * He puts a card aside, and later a turn of its session writes there (src/core/org/news-ends-snooze.ts; 2026-12-26: a new
 * result was Needs you on a card that stayed grey as Snoozed). Through real turn ends, with the switches of daily
 * use. What's real: server, routes, stores, the send path, the turn end. Mocked: constants, the daemon file
 * reader, the CLI. Garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-news-ends-snooze-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliStarts, cliTakes, flow, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
type Shown = OrgThread & { status5: { thread: string } }
const url = (id = '') => `${flow.base}/api/v1/tasks/${flow.taskId}/threads${id && `/${id}`}`
const shown = async (id: string): Promise<Shown> => ((await (await fetch(url())).json()) as { threads: Shown[] }).threads.find((t) => t.id === id)!
const press = async (id: string, body: object) => { const res = await fetch(url(id), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); expect(res.status, await res.clone().text()).toBe(200) }

let other = ''
/** One turn of the session: his message, on another card once there is one (his own words on a card end its snooze), then its reply. */
async function turn(question: string, reply: string): Promise<void> {
  await say(question, ...(other ? [other] : []))
  const rows = await cliTakes()
  cliStarts(rows)
  await questionAfter(await turnEnds(rows, reply))
}
/** A card with a result he read, put aside for two hours. */
async function aside(question: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  cliStarts(rows)
  const id = await opensHisChat(question.slice(0, 30))
  await questionAfter(await turnEnds(rows, `The first half is done, and the tools are back in the shed for tonight.\n\n<walnut-card thread="${id}" state="done" latest="Half done"/>`))
  await press(id, { ack_all: true }).catch(() => undefined)
  await press(id, { snooze: '2h' })
  expect((await shown(id)).status5.thread).toBe('wait')
  return id
}

beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000000ae511', title: 'Orchard helper', project: 'Garden' })
  flow.statusAnswer = WORKING
  await setTag(true, { ...LIVE_THREADS_FLAGS })
  await turn('Good morning', 'Good morning.')
  await say('What about the gate?')
  const rows = await cliTakes()
  cliStarts(rows)
  const gate = await opensHisChat('What about the gate?')
  await questionAfter(await turnEnds(rows, `The gate hangs straight.\n\n<walnut-card thread="${gate}" state="done" latest="Straight"/>`))
  other = gate
}, 60_000)
afterAll(stopFlow)

describe('a card he put aside', () => {
  it('comes back to him with a result a card line brings', async () => {
    const id = await aside('How is the pear bed?')
    await turn('Any news from outside?', `<walnut-card open="${id}"/>\nThe second half of the pear bed is dug now, and the clay is broken up all the way down.\n\n<walnut-card thread="${id}" state="done" latest="All dug"/>`)
    const t = await shown(id)
    expect(t.snoozed).toBeUndefined()
    expect(t.status5.thread).toBe('read')
  }, 90_000)

  it('comes back with a decision a card line asks', async () => {
    const id = await aside('How is the well?')
    await turn('And is the latch oiled?', `<walnut-card open="${id}"/>\nThe well is nine metres deep. A pump for it costs 200 euros, the bucket costs nothing.\n\n<walnut-card thread="${id}" needs="you" options="The pump; The bucket" kind="spending" why="the pump costs twice the budget he set" latest="Pump or bucket"/>`)
    const t = await shown(id)
    expect(t.snoozed).toBeUndefined()
    expect(t.status5.thread).toBe('decide')
  }, 90_000)

  it('comes back with news of a line whose work goes on', async () => {
    const id = await aside('How is the fig?')
    await turn('And the fig?', `<walnut-card open="${id}"/>\nThe frost split the trunk of the fig. I am wrapping what is left of it.\n\n<walnut-card thread="${id}" state="wip" latest="Trunk split by frost"/>`)
    const t = await shown(id)
    expect(t.snoozed).toBeUndefined()
    expect(t.status5.thread).toBe('read')
  }, 90_000)

  it('stays aside through words that only tell where it stands', async () => {
    const id = await aside('How is the herb bed?')
    await turn('Still at it?', `<walnut-card open="${id}"/>\nI am halfway through the herb bed, and the thyme goes in next.\n\n<walnut-card thread="${id}" state="wip" needs="nothing" latest="Halfway"/>`)
    const t = await shown(id)
    expect(t.snoozed).toBeDefined()
    expect(t.status5.thread).toBe('wait')
  }, 90_000)
})
