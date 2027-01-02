/**
 * What the node answered him is never missing in By conversation (web/src/components/org/thread-time-model.ts;
 * 2026-12-25): a question of days ago stands by its newest answer, on top and unread, not at the end by its first
 * one; and what came between the words he typed on a decision and the next decision stands between the two, with its
 * own Acknowledge, in the one item their Request is (each decision is drawn in the Request it was asked in, by time). On the switches of daily use, made-up threads only.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, scroller, seedLook, setScroll, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const DAY = 24 * 60
const WIDTHS = [1440, 390] as const
/** One of each per width: what one walk does to a thread is not there for the other. */
const SHED = { 1440: 'th-0f9100000000', 390: 'th-0f9200000000' }
const ORDER = { 1440: 'th-0f9300000000', 390: 'th-0f9400000000' }
const PLANT = { 1440: ['th-0f9500000000', 'th-0f9600000000'], 390: ['th-0f9700000000', 'th-0f9800000000'] }
/** Answered days ago, not read; its next answer is written as an agent writes one, before he comes. */
const GATE = { 1440: 'th-0f9900000000', 390: 'th-0f9a00000000' }
const GATE_FIRST = 'The latch is worn, a new one is ordered.', GATE_NEXT = 'The new latch is on and the gate shuts.'
const PLANT_TYPED = 'Fewer trips please, put them in one van', PLANT_SAID = 'All of it fits in one van.', PLANT_ASKS = 'The van is free on two days. My pick is Monday.', PLANT_ASK = 'Which day does the van come?'
const NEW_HINGE = 'A new hinge is on, the door shuts.', SHOPS = 'Two shops have it. My pick is the near one.'
let look: Look | undefined
let release: RestoreServerFlags | undefined
let sid = ''
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  // One clock for all of it: an answer and the record of it say the same time.
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const said = (id: string, name: string, min: number, text: string) => ({ id, name, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true })
  look = await seedLook(request, 'Time answers', STAMP, ({ thread }) => WIDTHS.flatMap((w, i) => [
    // Asked four days ago and answered at once, which he has read: that one is the message's own answer. The newest came a minute ago, filed after it.
    { ...thread(SHED[w], `Shed door ${w}`, [{ id: `tm-0fe100000${i}a1`, at: ago(4 * DAY), text: 'Why is the shed door open?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: 'The hinge is loose.', at: ago(4 * DAY - 10), part: true }, readAt: ago(4 * DAY - 30),
      replies: [{ ...said(`rp-0fe10000${i}1`, 'A1', 4 * DAY - 10, 'The hinge is loose.'), acted: { how: 'ack', at: ago(4 * DAY - 30) } }, said(`rp-0fe10000${i}2`, 'A2', 1, NEW_HINGE)] }], 1), reply: NEW_HINGE, replyAt: ago(1) },
    { ...thread(GATE[w], `Garden gate ${w}`, [{ id: `tm-0fe900000${i}a1`, at: ago(4 * DAY), text: 'Why does the gate not shut?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: GATE_FIRST, at: ago(4 * DAY - 10) },
      replies: [said(`rp-0fe90000${i}1`, 'A1', 4 * DAY - 10, GATE_FIRST)] }], 4 * DAY - 10), reply: GATE_FIRST, replyAt: ago(4 * DAY - 10) },
    // He typed on a decision, was answered, and the turn that asked the next one wrote its words as the message's own answer. `n` 0: he has not read that answer; 1: he has.
    ...PLANT[w].map((id, n) => ({ ...thread(id, `Plant order ${w} ${n}`, [{ id: `tm-0fe500000${i}${n}a`, at: ago(130), text: PLANT_TYPED, via: 'follow-up', readsNothing: true, req: 1, round: 'A', answer: { text: PLANT_ASKS, at: ago(110 - n), part: true },
      replies: [{ ...said(`rp-0fe50000${i}${n}1`, 'A1', 125, PLANT_SAID), ...(n ? { acted: { how: 'ack', at: ago(120) } } : {}) }, { ...said(`rp-0fe50000${i}${n}2`, 'A2', 110 - n, PLANT_ASKS), kind: 'ask', ask: PLANT_ASK, askId: `ask-0fe50000${i}${n}`, options: ['On Monday', 'On Friday'] }] }], 110 - n),
      reply: PLANT_ASKS, replyAt: ago(110 - n), state: 'needs', needsAt: ago(110 - n), askId: `ask-0fe50000${i}${n}`, ask: PLANT_ASK, options: [{ id: 'o1', label: 'On Monday', recommended: true }, { id: 'o2', label: 'On Friday' }] })),
    { ...thread(ORDER[w], `Soil order ${w}`, [{ id: `tm-0fe300000${i}a1`, at: ago(150), text: 'We need new soil', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: SHOPS, at: ago(60), part: true },
      replies: [{ ...said(`rp-0fe30000${i}1`, 'A1', 60, SHOPS), kind: 'ask', ask: 'Which shop for the soil?', askId: `ask-0fe30000${i}1`, options: ['The near shop', 'The big shop'] }] }], 60),
      reply: SHOPS, replyAt: ago(60), state: 'needs', needsAt: ago(60), askId: `ask-0fe30000${i}1`, ask: 'Which shop for the soil?', options: [{ id: 'o1', label: 'The near shop', recommended: true }, { id: 'o2', label: 'The big shop' }] },
  ]))
  // His words on a decision answer it, as in daily use: without that switch it stays open, and the next question gives its words back as his to read.
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_answer_before_ask: true })
  sid = await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

/** By conversation, in the side pane or at a phone's width. */
async function open(page: Page, width: number): Promise<void> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  await framesDrawn(page, 8)
}
/** A decision in its Request, by words in it. */
const decision = (item: Locator, words: string) => item.locator('[data-decision-box]').filter({ hasText: words })
/** What he is done with stands behind the Request's own line of it: he opens each such line. */
async function openHandled(item: Locator): Promise<void> {
  const shut = item.locator('[data-testid="org-request-read"]:not([aria-expanded="true"])')
  for (let i = 0; i < 4 && await shut.count(); i++) await shut.first().click()
  await expect(shut).toHaveCount(0)
}
const tops = (parts: Locator[]) => Promise.all(parts.map(async (l) => (await l.boundingBox())!.y))
const ofThread = (page: Page, id: string) => items(page).and(page.locator(`[data-thread-id="${id}"]`))
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads`)).json()) as { threads: Array<{ id: string; state: string; messages: Array<{ replies?: Array<{ text: string; acted?: unknown }> }> }> }).threads.find((t) => t.id === id)!

for (const width of WIDTHS) {
  test(`${width}: a new answer to a question of four days ago is on top, unread, and says when it came`, async ({ page, request }) => {
    await open(page, width)
    const shed = ofThread(page, SHED[width])
    await expect(shed, 'one question with all its answers is one item').toHaveCount(1)
    // The other width's is as new: one of the two is first, the other next to it.
    expect(await items(page).evaluateAll((els, id) => els.findIndex((el) => (el as HTMLElement).dataset.threadId === id), SHED[width]), 'by its newest answer it is on top').toBeLessThan(2)
    await expect(shed.locator('.thread-time-when')).not.toHaveText(/\dd ago/)
    await expect(shed.getByTestId('thread-time-unread')).toBeVisible()
    await shed.scrollIntoViewIfNeeded()
    // What he asked and its first answer, which he has read, are behind the line of what is done with.
    await openHandled(shed)
    await expect(shed).toContainText('Why is the shed door open?')
    await expect(shed.getByText(NEW_HINGE)).toBeVisible()
    const ack = shed.getByRole('button', { name: 'Acknowledge', exact: true })
    await expect(ack).toHaveCount(1)
    await shot(page, at(page, 'org-threads').first(), `answers-newest-${width}`)
    // The key is in view first, so the press scrolls nothing.
    await ack.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    const stood = (await shed.boundingBox())!
    await ack.click()
    await expect(shed).toHaveClass(/is-greyed/)
    await framesDrawn(page, 8)
    const greyed = (await shed.boundingBox())!
    expect(Math.abs(greyed.y - stood.y) + Math.abs(greyed.height - stood.height), 'greyed where it stands, as tall as it was').toBeLessThan(2)
    await expect.poll(async () => (await stored(request, SHED[width])).messages[0]!.replies!.every((r) => !!r.acted), { message: 'read on the server' }).toBe(true)
  })

  test(`${width}: the next answer an agent writes to a question with one he has not read is in that question's item, each read by its own press`, async ({ page, request }) => {
    await nodeSays(request, look!.lead, GATE[width], { reply: GATE_NEXT, state: 'answered' })
    await open(page, width)
    const gate = ofThread(page, GATE[width])
    await expect(gate, 'one question with all its answers is one item').toHaveCount(1)
    await gate.scrollIntoViewIfNeeded()
    for (const words of ['Why does the gate not shut?', GATE_FIRST, GATE_NEXT]) await expect(gate.getByText(words), 'once').toHaveCount(1)
    expect(await items(page).evaluateAll((els, id) => els.findIndex((el) => (el as HTMLElement).dataset.threadId === id), GATE[width]), 'by its newest answer it is on top').toBeLessThan(4)
    await expect(gate.getByTestId('thread-time-unread')).toBeVisible()
    await shot(page, at(page, 'org-threads').first(), `answers-next-${width}`)
    // Each is read by its own press: the newest alone leaves the older one unread, and it still asks him.
    const acks = gate.getByRole('button', { name: 'Acknowledge', exact: true })
    await expect(acks).toHaveCount(2)
    const read = async () => (await stored(request, GATE[width])).messages[0]!.replies!.map((r) => !!r.acted)
    await acks.last().click()
    await expect.poll(read).toEqual([false, true])
    await expect(acks).toHaveCount(1)
    await expect(gate.getByTestId('thread-time-unread')).toBeVisible()
    await acks.click()
    await expect(gate).toHaveClass(/is-greyed/)
    await expect(gate.getByRole('button', { name: 'Undo', exact: true }), 'each its own Undo').toHaveCount(2)
    await expect.poll(read).toEqual([true, true])
  })

  test(`${width}: he types on a decision, is answered and asked the next one as he looks: the answer stays where he reads it, its Acknowledge reads it alone`, async ({ page, request }) => {
    await open(page, width)
    const order = ofThread(page, ORDER[width])
    await shot(page, at(page, 'org-threads').first(), `answers-open-${width}`)
    await order.first().scrollIntoViewIfNeeded({ timeout: 20_000 })
    const typed = 'The near one, and put the orders together', said = 'Six orders became two.'
    await order.first().locator('textarea').first().click()
    await page.keyboard.type(typed)
    await page.keyboard.press('Enter')
    // His words are said once: on the decision he answered, which stands greyed where it was while he looks.
    const first = decision(order, 'Which shop for the soil?'), asks = decision(order, 'Does the order go today?')
    await expect(first).toHaveAttribute('data-ack-stay-box', '')
    await expect(first).toContainText(typed)
    // The agent has his words: what it writes while they wait in its session's queue answers none of them, and its next question is then refused (`returned_ask`).
    await expect.poll(async () => (await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).text()).includes(`processed your message: ${typed}`), { timeout: 30_000, message: 'the agent has his words' }).toBe(true)
    await nodeSays(request, look!.lead, ORDER[width], { reply: said, state: 'answered' })
    const answer = order.getByTestId('org-request-response').filter({ hasText: said })
    await expect(answer, 'its answer comes in').toHaveCount(1, { timeout: 30_000 })
    await expect(order, 'one Request is one item').toHaveCount(1)
    await expect(order.getByText(typed)).toHaveCount(1)
    // He reads that answer as the next question comes: it stays where it is, and the question stands after it.
    await answer.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    const stood = (await answer.boundingBox())!
    await nodeSays(request, look!.lead, ORDER[width], { reply: 'Two crates wait at the door. Once you say yes, they go.', state: 'needs', ask: 'Does the order go today?', options: [{ id: 'o1', label: 'It goes today', recommended: true }, { id: 'o2', label: 'It waits' }], user_kind: 'user_own', user_kind_why: 'It is his order.' })
    await expect(asks).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `answers-asked-${width}`)
    const stands = (await answer.boundingBox())!
    expect(Math.abs(stands.y - stood.y) + Math.abs(stands.height - stood.height), 'nothing of what he reads moved').toBeLessThan(2)
    await expect(order).toHaveCount(1)
    const inTurn = await tops([first, answer, asks])
    expect(inTurn, 'the decision he answered, its answer, the next decision').toEqual([...inTurn].sort((a, b) => a - b))

    // As he meets it when he comes back, with nothing kept from before.
    await at(page, 'org-threads-view-list').click()
    await framesDrawn(page, 8)
    await at(page, 'org-threads-view-time').click()
    await setScroll(page, 0)
    await framesDrawn(page, 10)
    await expect(answer, 'said once').toHaveCount(1)
    await expect(order.getByTestId('thread-time-unread')).toBeVisible()
    await openHandled(order)
    await expect(order.getByText(typed)).toHaveCount(1)
    await expect(order.getByText('Which shop for the soil?')).toHaveCount(1)
    const again = await tops([order.getByText('Which shop for the soil?'), order.getByText(typed), answer, asks])
    expect(again, 'the decision, his words on it, their answer, the next decision').toEqual([...again].sort((a, b) => a - b))
    await expect(asks).not.toContainText(typed)
    await expect(asks.locator('.org-answer-options .btn').first()).toBeVisible()
    await shot(page, at(page, 'org-threads').first(), `answers-back-${width}`)
    // His Acknowledge reads that answer alone: the decision is still his to make.
    await answer.scrollIntoViewIfNeeded()
    const tall = (await answer.boundingBox())!.height
    await answer.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect.poll(async () => (await stored(request, ORDER[width])).messages.flatMap((m) => m.replies ?? []).filter((r) => r.text === said).every((r) => !!r.acted), { message: 'on the server too' }).toBe(true)
    // Read alone, the rest of its Request still his: it is drawn once, as tall as it was, with one Undo.
    await framesDrawn(page, 20)
    await expect(order.getByText(said)).toHaveCount(1)
    await expect(answer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(1)
    expect(Math.abs((await answer.boundingBox())!.height - tall), 'as tall as it was').toBeLessThan(2)
    await expect(asks).toHaveAttribute('data-kind', 'decision')
    await expect(order).not.toHaveClass(/is-greyed|is-line/)
    expect((await stored(request, ORDER[width])).state, 'the server has the decision open').toBe('needs')
    await framesDrawn(page, 8)
    await shot(page, at(page, 'org-threads').first(), `answers-acknowledged-${width}`)
    expect(await scroller(page).evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing sideways').toBeLessThanOrEqual(1)
  })

  test(`${width}: the answer his typed words had stands under them when the next decision took the message's own answer`, async ({ page }) => {
    await open(page, width)
    for (const [n, id] of PLANT[width].entries()) {
      const plant = ofThread(page, id)
      await plant.first().scrollIntoViewIfNeeded({ timeout: 20_000 })
      await expect(plant, 'his words, their answer and the question he has to decide are one item').toHaveCount(1)
      const asks = decision(plant, PLANT_ASK), answer = plant.getByTestId('org-request-response').filter({ hasText: PLANT_SAID })
      await expect(asks).toHaveCount(1)
      await expect(asks).not.toContainText(PLANT_TYPED)
      if (n) {
        // Read already: behind the line of what is done with, over the question, till he opens it.
        await expect(plant.getByText(PLANT_SAID)).toHaveCount(0)
        await openHandled(plant)
      }
      await expect(plant.getByText(PLANT_TYPED), 'said once').toHaveCount(1)
      await expect(plant.getByText(PLANT_SAID), 'said once').toHaveCount(1)
      await expect(answer, 'with the answer they had').toBeVisible()
      await expect(answer.getByRole('button', { name: 'Acknowledge', exact: true })).toHaveCount(n ? 0 : 1)
      const inTurn = await tops([plant.getByText(PLANT_TYPED), answer, asks])
      expect(inTurn, 'his words, their answer, the next question').toEqual([...inTurn].sort((a, b) => a - b))
      await shot(page, at(page, 'org-threads').first(), `answers-stored-${width}-${n}`)
    }
  })
}
