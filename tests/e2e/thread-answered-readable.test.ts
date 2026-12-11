/**
 * A thread never reaches him answered with nothing to read (src/core/org/thread-answered-readable.ts),
 * through the real doors on a real server, only the CLI faked (tests/helpers/reply-card-flow.ts).
 * 2026-12-11, production: a subject a node opened itself went answered with no description (its status
 * line's words went to the latest line only), and three older cards were opened answered by the open
 * route with no summary. Each case: a thread with no message of his (the node's own subject) and one
 * with his request, with words and with none. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-answered-readable'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { answeredEmpty, readableOn } from '../../src/core/org/thread-answered-readable.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { flow, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, cliTakes, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000a7d4'
const NOTICE = '[walnut] A teammate task says: the allotment committee met tonight; carry on with your own plan.'
// The thread switches production runs with (2026-12-11).
const SWITCHES = {
  threads_kept_by_walnut: true, threads_reminder: false, threads_one_matter: true, threads_reply_is_card: true,
  threads_line_words_current: true, threads_card_stream: true, threads_reply_said: true, threads_requests: true,
  threads_close_settled: true, threads_layers: true, reply_turn_threads: true, threads_card_full: true,
}

const all = async () => (await readThreads(flow.taskId)).threads
const byTitle = async (title: string) => (await all()).find((t) => t.title === title)
const byId = async (id: string) => (await all()).find((t) => t.id === id)
const refOf = (prompt: string, title: string) => new RegExp(`\\b(t\\d+) "${title}"`).exec(prompt)?.[1]
const status = (extra = '') => `FOR_USER_STATE: working\nFOR_USER_NOW: Allotment plan.${extra ? `\n${extra}` : ''}`

/** A subject the node opens itself through its status answer (FOR_USER_THREAD_NEW), as the production card was. */
async function openBySubject(title: string, words: string): Promise<string> {
  flow.statusAnswer = status(`FOR_USER_THREAD_NEW: working | ${title} | ${words}`)
  await questionAfter(await noticeTurnEnds(NOTICE, 'Looked over the allotment plan; nothing needs you yet.'))
  const t = await byTitle(title)
  expect(t, 'opened').toBeTruthy()
  expect(t!.state).toBe('working')
  return t!.id
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Garden' })
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => {
  // Whatever each case did, no thread of the task reads answered with nothing to read.
  expect((await all()).filter(answeredEmpty).map((t) => t.title)).toEqual([])
  await stopFlow()
})

describe('the node\'s own subject at a turn end', () => {
  it('the status answer\'s "answered | words": the words become its description', async () => {
    const id = await openBySubject('Hedge watering rota', 'Rota drafted for the beech hedge')
    flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Hedge watering rota')} | answered | Rota agreed: watering on Tuesdays`)
    await questionAfter(await noticeTurnEnds(NOTICE, 'Rota sent to the allotment group.'))
    const t = await byId(id)
    expect(t!.state).toBe('answered')
    expect(descriptionOf(t!)).toBe('Rota agreed: watering on Tuesdays')
  }, 90_000)

  it('a card line answered with only latest="...": its words become the description', async () => {
    const id = await openBySubject('Compost bins', 'Comparing two bin sizes')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card thread="${id}" state="answered" latest="Two 300 l bins ordered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('answered')
    expect(descriptionOf(t!)).toBe('Two 300 l bins ordered')
  }, 90_000)

  it('a card line answered with no words at all: it keeps its state', async () => {
    const id = await openBySubject('Bean poles', 'Counting the hazel poles')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card thread="${id}" state="answered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(readableOn(t!)).toBe(false)
  }, 90_000)

  it('the line after another thread\'s pair, with its latest only: answered with those words', async () => {
    const a = await openBySubject('Shed roof', 'Felt quote requested')
    const b = await openBySubject('Water butt', 'Looking for a 200 l butt')
    flow.statusAnswer = status()
    const reply = `<walnut-card open="${a}"/>\nThe shed roof felt is quoted at 60 pounds, fitted next week.\n<walnut-card thread="${a}" state="answered"/>\n\nA 200 l water butt with a diverter kit is on order.\n<walnut-card thread="${b}" state="answered" latest="Butt ordered"/>`
    await questionAfter(await noticeTurnEnds(NOTICE, reply))
    expect(descriptionOf((await byId(a))!)).toContain('60 pounds')
    const tb = await byId(b)
    expect(tb!.state).toBe('answered')
    expect(readableOn(tb!)).toBe(true)
  }, 120_000)
})

describe('a thread with his request', () => {
  it('a reply with words above its line answers it; a later bare status line changes nothing', async () => {
    await say('How many seed trays do we need for the leeks?')
    const rows = await cliTakes()
    const id = (await all()).find((t) => t.messages.some((m) => m.text.includes('seed trays')))!.id
    flow.statusAnswer = status()
    await questionAfter(await turnEnds(rows, `Two trays of 24 cells cover the 40 leeks with spares.\n\n<walnut-card thread="${id}" state="answered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('answered')
    expect(readableOn(t!)).toBe(true)
  }, 120_000)
})

describe('the open route', () => {
  const open = (body: Record<string, unknown>) => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  it('refuses state answered with no reply, naming the field, and opens nothing', async () => {
    const before = (await all()).length
    const res = await open({ title: 'Greenhouse vents', text: 'The greenhouse vent openers arrived and are fitted on both roof panes.', state: 'answered' })
    expect(res.status).toBe(422)
    const body = await res.json() as { error?: { message?: string }; message?: string }
    expect(JSON.stringify(body)).toMatch(/reply is required with state answered/)
    expect((await all()).length).toBe(before)
  }, 60_000)

  it('opens it answered with its reply as the description', async () => {
    const res = await open({ title: 'Greenhouse vents', text: 'The greenhouse vent openers arrived.', state: 'answered', reply: 'Both roof vents now open by themselves above 20 degrees.' })
    expect(res.status).toBeLessThan(300)
    const { thread } = await res.json() as { thread: { id: string } }
    expect(descriptionOf((await byId(thread.id))!)).toMatch(/20 degrees/)
  }, 60_000)
})
