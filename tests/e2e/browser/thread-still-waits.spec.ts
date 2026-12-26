/**
 * A card says a message still waits only while it does (2026-12-08, the user, paraphrased: a box said
 * "Still working" a day after the work came back, and a line at the card's top said his answer was still
 * awaited though the node had answered there minutes before). One fact decides it
 * (core/org/thread-answer-facts.ts stillWaits: no result of the node's on the thread since), through the
 * built page, on a lead's Threads, with invented garden data. The page draws with production's switches
 * (pinned on the page only); the shared fixture server holds only the five its holding-words readers
 * need, inside the one test, released at its end.
 *
 *  1. the card the work came back to (two short messages with no answer, two sharing one holding part, a
 *     hand-off settled when its work came back, the result filed under a later message minutes ago): no
 *     box says "Still working", "Still waiting" or "No answer yet", and no line at its top says an
 *     answer is awaited;
 *  2. the opposite cards: holding words with nothing after them, under a question he asked after the
 *     node's last summary, are his to read ("Needs you", their time, never "No answer yet": a second
 *     word beside the status said two things, boxFootOf `word`) and the card carries the line that his
 *     question still waits; his newest message with no answer says "No answer yet" and carries a line.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, boxesOf, openCard, openLead, preparePage } from './thread-leave-stay-helpers'
import { NO_ANSWER_YET, STILL_WAITING, STILL_WORKING } from '../../../src/core/org/thread-card-words'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment waits ${STAMP}`
const OUT = process.env.STILLWAITS_OUT ?? 'test-results/still-waits'
/** What the page draws with: production's switches and the holding-words one, pinned on the page only. */
const ON = [...PROD, 'threads_holding_ack']
/** What the server itself acts on for holding words he can read (holding-ack-switch.ts, reply-is-card-switch.ts). */
const SERVER_ACK = ['threads_holding_ack', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']
const T = { came: 'th-00000000f901', holding: 'th-00000000f902', noAnswer: 'th-00000000f903' }
const RQ = 'rq-f90100000001'
const LONG = 'The north bed gets the tomatoes and the beans: the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking which compost the farm shop has in stock this week.'
const RESULT = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for you until Friday.'
const WAIT_WORDS = new RegExp(`${STILL_WORKING}|${STILL_WAITING}|${NO_ANSWER_YET}`)
const made: string[] = []
let leadId = ''
let walnutHomeDir = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const pump = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Fix the pond pump ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(pump)
  leadId = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(leadId)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeDir = walnutHome
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const held = (text: string, ago: number, extra: object = {}) => ({ text, at: at(ago), part: true, interim: true, ...extra })
  const base = (id: string, title: string, state: string, updatedAgo: number, extra: object = {}) => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(60 * 60), updatedAt: at(updatedAgo), ...extra })
  const shared = held(LONG, 25 * 60)
  const threads = [
    // 1. The work came back: two short messages with no answer, two sharing one holding part, a hand-off
    // settled an hour ago, and the result filed under a later message five minutes ago.
    { ...base(T.came, 'The north bed', 'answered', 5, { reply: RESULT, replyAt: at(5), tasks: [pump] }), messages: [
      { id: 'tm-00000000f9a1', at: at(26 * 60), text: 'And the roses?', via: 'chat', readsNothing: true },
      { id: 'tm-00000000f9a2', at: at(26 * 60 - 1), text: 'And the herbs?', via: 'chat', readsNothing: true },
      { id: 'tm-00000000f9a3', at: at(25 * 60 + 1), text: 'Where do the tomatoes go this year?', via: 'chat', readsNothing: true, answer: shared },
      { id: 'tm-00000000f9a4', at: at(25 * 60), text: 'And the beans?', via: 'chat', readsNothing: true, answer: shared },
      { id: 'tm-00000000f9a5', at: at(25 * 60 - 1), text: 'Why is the pond pump so loud?', via: 'chat', readsNothing: true,
        answer: held('The pump question went to the pump task.', 25 * 60 - 2, { handedTo: [pump], handedAsks: [RQ], handedSettledAt: at(60) }) },
      { id: 'tm-00000000f9a6', at: at(3 * 60), text: 'What about the compost?', via: 'chat', readsNothing: true, answer: { text: RESULT, at: at(5), part: true, resultOfAsks: [RQ] } },
    ] },
    // 2a. The opposite: an answered card he asked again on, and that question got holding words with
    // nothing after them, for hours. The node's summary is older than his question, so it answers
    // nothing of it (answered-since.ts: a summary written after his last message would, and then no
    // line says it waits).
    { ...base(T.holding, 'The far bed', 'answered', 4 * 60, { reply: RESULT, replyAt: at(6 * 60) }), messages: [
      { id: 'tm-00000000f9b0', at: at(6 * 60 + 1), text: 'Is there compost for the far bed?', via: 'chat', readsNothing: true, answer: { text: RESULT, at: at(6 * 60), part: true } },
      { id: 'tm-00000000f9b1', at: at(4 * 60 + 1), text: 'Is the hose long enough for the far bed?', via: 'chat', readsNothing: true, answer: held(LONG, 4 * 60) },
    ] },
    // 2b. The opposite: his newest message has no answer, an older one has its result.
    { ...base(T.noAnswer, 'The shed door', 'working', 3 * 60, { reply: RESULT, replyAt: at(5 * 60) }), messages: [
      { id: 'tm-00000000f9c1', at: at(5 * 60 + 1), text: 'Which green for the shed door?', via: 'chat', readsNothing: true, answer: { text: RESULT, at: at(5 * 60), part: true } },
      { id: 'tm-00000000f9c2', at: at(3 * 60), text: 'And the gate?', via: 'chat', readsNothing: true },
    ] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${leadId}.json`, storedThreads({ version: 1, taskId: leadId, threads }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${leadId}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === T.came) ?? false, { timeout: 30_000 }).toBe(true)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const footsOf = async (card: Locator): Promise<string[]> => (await card.locator('[data-testid="org-thread-entry"] .org-thread-entry-meta .org-thread-entry-by').allTextContents()).map((s) => s.replace(/\s+/g, ' ').trim())
const overdueOf = (card: Locator) => card.getByTestId('org-thread-overdue')

/** The recorded moment of the holding-words switch, set for the test and put back after it. */
async function holdMoment(request: APIRequestContext, moment: string): Promise<() => Promise<void>> {
  const cur = ((await (await request.get('/api/config')).json()) as { experimental_on?: Record<string, string> }).experimental_on?.threads_holding_ack ?? null
  const put = await request.put('/api/config', { data: { experimental_on: { threads_holding_ack: moment } } })
  expect(put.ok(), await put.text()).toBe(true)
  return async () => { await request.put('/api/config', { data: { experimental_on: { threads_holding_ack: cur } } }) }
}

test('the card the work came back to says nothing of waiting; the opposite cards say it', async ({ context, request }) => {
  const release = await holdServerFlags(request, walnutHomeDir, Object.fromEntries(SERVER_ACK.map((f) => [f, true])))
  // The holding-words switch came on long ago for this install, so the seeds are read by the answer's rules.
  const moment = await holdMoment(request, new Date(Date.now() - 72 * 3600_000).toISOString())
  try {
    const page = await context.newPage()
    await preparePage(page, { width: 1440, height: 1400, theme: 'light' }, ON)
    await openLead(page, PROJECT, T.came)
    for (const head of await page.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]').all()) await head.click().catch(() => undefined)

    const came = await openCard(page, T.came)
    await expect(boxesOf(came).first()).toBeVisible()
    const feet = await footsOf(came)
    expect(feet.length, 'its boxes are drawn').toBeGreaterThan(0)
    for (const f of feet) expect(f, 'no box says it still waits').not.toMatch(WAIT_WORDS)
    await expect(overdueOf(came), 'no line at its top says an answer is awaited').toHaveCount(0)
    await expect(came).not.toContainText(STILL_WORKING)
    await came.screenshot({ path: `${OUT}/came-back.png` })

    const holding = await openCard(page, T.holding)
    const held = boxesOf(holding).filter({ hasText: 'Is the hose long enough for the far bed?' })
    await expect(held).toHaveCount(1)
    await expect(held, 'the holding words are there to read').toContainText(LONG)
    await expect(held.getByTestId('org-conversation-status')).toHaveText('Needs you')
    await expect(held.locator('.org-thread-entry-meta .org-thread-entry-by'), 'their time alone').toHaveText(/^[^\u00b7]*\d:\d{2} [AP]M$/)
    await expect(overdueOf(holding)).toContainText('still waits')
    await holding.screenshot({ path: `${OUT}/still-working.png` })

    const noAnswer = await openCard(page, T.noAnswer)
    expect((await footsOf(noAnswer)).some((f) => f.startsWith(NO_ANSWER_YET)), 'his newest message with no answer').toBe(true)
    await expect(overdueOf(noAnswer)).toContainText(/No reply|Nothing new/)
    await page.close()
  } finally {
    await moment()
    await release(request)
  }
})
