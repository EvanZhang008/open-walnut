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

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { openThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { answeredEmpty, readableOn } from '../../src/core/org/thread-answered-readable.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { flow, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, cliTakes, turnEnds } from '../helpers/reply-card-flow.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000a7d4'
const NOTICE = '[walnut] A teammate task says: the allotment committee met tonight; carry on with your own plan.'
// The thread switches production runs with (2026-12-11).
const SWITCHES = {
  threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true,
  threads_line_words_current: true, threads_card_stream: true, threads_reply_said: true, threads_requests: true,
  threads_close_settled: true, threads_layers: true, reply_turn_threads: true, threads_card_full: true,
}

const all = async () => (await readThreads(flow.taskId)).threads
const byTitle = async (title: string) => (await all()).find((t) => t.title === title)
const byId = async (id: string) => (await all()).find((t) => t.id === id)
const refOf = (prompt: string, title: string) => new RegExp(`\\b(t\\d+) "${title}"`).exec(prompt)?.[1]
const status = (extra = '') => `FOR_USER_STATE: working\nFOR_USER_NOW: Allotment plan.${extra ? `\n${extra}` : ''}`

/**
 * A subject the node opened itself, working, with no description, as the store holds one (the production
 * card was opened by its status answer's FOR_USER_THREAD_NEW, which opens nothing now).
 */
async function openBySubject(title: string, words: string): Promise<string> {
  const id = await writeThreadsFor(flow.taskId, (cur) => {
    const r = openThread(cur, { title, text: words, from: 'node', state: 'working' }, `task:${flow.taskId}`, new Date().toISOString())
    return { file: r.file, out: r.thread.id }
  })
  const t = await byTitle(title)
  expect(t?.id, 'opened').toBe(id)
  expect(t!.state).toBe('working')
  return id
}

/** What the session was told after a turn's end about thread `id` (reply-card-told.ts tellRefusals' row). */
const toldAbout = (id: string) => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === 'reply card lines: refused')
  .flatMap(([, d]) => (d as { refused: Array<{ thread?: string; reason: string; told: string }> }).refused).filter((r) => r.thread === id && r.told === 'now')
const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID }) as Promise<{ ok: boolean; message?: string; error?: string }>

beforeAll(async () => {
  vi.spyOn(log.task, 'info')
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Garden' })
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => {
  // Whatever each case did, no thread of the task reads answered with nothing to read, but the one opened so on purpose.
  expect((await all()).filter(answeredEmpty).map((t) => t.title)).toEqual(['Greenhouse vents answered'])
  await stopFlow()
})

describe('the node\'s own subject at a turn end', () => {
  // A status answer moves the state alone, its words written nowhere (status-thread-line.ts stateOnlyLine):
  // with nothing to read on the card, an answered line keeps its state, and the session is told.
  it('the status answer\'s "answered | words": its words are written nowhere, it keeps its state, and the session is told', async () => {
    const id = await openBySubject('Hedge watering rota', 'Rota drafted for the beech hedge')
    flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Hedge watering rota')} | answered | Rota agreed: watering on Tuesdays`)
    await questionAfter(await noticeTurnEnds(NOTICE, 'Rota sent to the allotment group.'))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toContain('Rota agreed')
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 90_000)

  it('a card line answered with only latest="...": its words become the description', async () => {
    const id = await openBySubject('Compost bins', 'Comparing two bin sizes')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card thread="${id}" state="answered" latest="Two 300 l bins ordered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('answered')
    expect(descriptionOf(t!)).toBe('Two 300 l bins ordered')
  }, 90_000)

  it('a card line answered with no words at all: it keeps its state, and the session is told', async () => {
    const id = await openBySubject('Bean poles', 'Counting the hazel poles')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card thread="${id}" state="answered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(readableOn(t!)).toBe(false)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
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

describe('the node\'s own subject: words that are no result, and none at all', () => {
  it('the status answer\'s "working | words", then "answered | the same words": no latest line, no description, it keeps its state', async () => {
    const id = await openBySubject('Seed potatoes', 'Chitting the first earlies')
    flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Seed potatoes')} | working | Planted two rows of earlies`)
    await questionAfter(await noticeTurnEnds(NOTICE, 'Planting went fine.'))
    expect((await byId(id))!.latest).toBeUndefined()
    flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Seed potatoes')} | answered | Planted two rows of earlies`)
    await questionAfter(await noticeTurnEnds(NOTICE, 'The earlies are in.'))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toContain('Planted two rows')
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 120_000)

  it('the status answer\'s "answered | See my reply above": no description, it keeps its state, and the session is told', async () => {
    const id = await openBySubject('Fruit cage', 'Measuring the netting')
    flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Fruit cage')} | answered | See my reply above`)
    await questionAfter(await noticeTurnEnds(NOTICE, 'The fruit cage netting is 4 m by 6 m.'))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toMatch(/reply above/)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 90_000)

  it('a bare answered status line with threads_line_words_current off: it keeps its state, and the session is told once', async () => {
    await setTag(true, { ...SWITCHES, threads_line_words_current: false })
    try {
      const id = await openBySubject('Leaf mould', 'Bagging the autumn leaves')
      for (const reply of ['Bagged the leaves.', 'Stacked the bags.']) {
        flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Leaf mould')} | answered`)
        await questionAfter(await noticeTurnEnds(NOTICE, reply))
      }
      expect((await byId(id))!.state).toBe('working')
      await vi.waitFor(() => expect(toldAbout(id).length).toBe(1), { timeout: 15_000 })
    } finally { await setTag(true, SWITCHES) }
  }, 150_000)

  it('thread_update answered with no reply is refused with the call that goes through; with its reply it is answered', async () => {
    const id = await openBySubject('Cold frame', 'Building the cold frame lid')
    const bare = await asSession('thread_update', { id, state: 'answered' })
    expect(bare.ok).toBe(false)
    expect(String(bare.message ?? bare.error)).toMatch(/nothing for him to read[\s\S]*The call that goes through: thread_update \{[^}]*"reply"/)
    expect((await byId(id))!.state).toBe('working')
    const given = await asSession('thread_update', { id, state: 'answered', reply: 'The cold frame lid is glazed and hinged.' })
    expect(given.ok, given.message).toBe(true)
    expect(descriptionOf((await byId(id))!)).toBe('The cold frame lid is glazed and hinged.')
  }, 90_000)
})

describe('the node\'s own subject: words that only hold the work (2026-12-12, production)', () => {
  // The production shape: an open line, only holding words (Chinese: "working on it, will reply later"), an answered line.
  const HELD_ZH = '\u6b63\u5728\u5904\u7406\uff0c\u7a0d\u540e\u56de\u590d\u3002'

  it('a reply\'s answered line under only Chinese holding words: it keeps its state, and the session is told', async () => {
    const id = await openBySubject('Netting the brassicas', 'Measuring the brassica bed')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${HELD_ZH}\n<walnut-card thread="${id}" state="answered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toBe(HELD_ZH)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 90_000)

  it('the same line under a real result in Chinese: the result is its description', async () => {
    // Chinese: the netting is up over both beds, pegged down.
    const RESULT_ZH = '\u4e24\u5f20\u9632\u866b\u7f51\u5df2\u7ecf\u76d6\u597d\u4e24\u5757\u83dc\u5730\uff0c\u56db\u8fb9\u90fd\u538b\u4f4f\u4e86\u3002'
    const id = await openBySubject('Netting the kale', 'Measuring the kale bed')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${RESULT_ZH}\n<walnut-card thread="${id}" state="answered"/>`))
    const t = await byId(id)
    expect(t!.state).toBe('answered')
    expect(descriptionOf(t!)).toBe(RESULT_ZH)
  }, 90_000)

  it('thread_update answered with only English holding words is refused as nothing to read', async () => {
    const id = await openBySubject('Raised bed edging', 'Pricing the oak sleepers')
    const held = await asSession('thread_update', { id, state: 'answered', reply: 'On it, will report back shortly.' })
    expect(held.ok).toBe(false)
    expect(String(held.message ?? held.error)).toMatch(/nothing for him to read/)
    expect((await byId(id))!.state).toBe('working')
  }, 90_000)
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

  it('a reply to his request with only English holding words above an answered line: his question still waits, and the session is told', async () => {
    await say('How deep should the asparagus trench be?')
    const rows = await cliTakes()
    const id = (await all()).find((t) => t.messages.some((m) => m.text.includes('asparagus')))!.id
    flow.statusAnswer = status()
    await questionAfter(await turnEnds(rows, `On it, will report back shortly.\n\n<walnut-card thread="${id}" state="answered"/>`))
    const t = await byId(id)
    expect(t!.state).not.toBe('answered')
    expect(readableOn(t!)).toBe(false)
    // Filed as holding words under his message, which the next result takes the place of.
    const his = t!.messages.find((m) => m.text.includes('asparagus'))!
    if (his.answer) expect(his.answer.interim).toBe(true)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 120_000)
})

describe('the open route', () => {
  const open = (body: Record<string, unknown>) => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  it('opens in the state it gives on the first call: answered with no reply, and working (2026-12-21)', async () => {
    for (const state of ['answered', 'working']) {
      const res = await open({ title: `Greenhouse vents ${state}`, text: 'The greenhouse vent openers arrived and are fitted on both roof panes.', state })
      expect(res.status, state).toBe(201)
      const { thread } = await res.json() as { thread: { id: string } }
      expect(await byId(thread.id), state).toMatchObject({ state, opener: { text: 'The greenhouse vent openers arrived and are fitted on both roof panes.' } })
    }
  }, 60_000)

  it('opens it answered with its reply as the description', async () => {
    const res = await open({ title: 'Greenhouse vents', text: 'The greenhouse vent openers arrived.', state: 'answered', reply: 'Both roof vents now open by themselves above 20 degrees.' })
    expect(res.status).toBeLessThan(300)
    const { thread } = await res.json() as { thread: { id: string } }
    expect(descriptionOf((await byId(thread.id))!)).toMatch(/20 degrees/)
  }, 60_000)
})
