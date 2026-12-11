/**
 * His reply on a decision card of a task below a lead, in the lead's classic Threads list
 * (threads_ack_stays; web/src/components/org/useAckStay.tsx hold, stay-said.tsx, stay-row-read.ts):
 * the card greys whole in its place, every box of it; where the decision's field was, his own words in
 * his bubble with "Sent" and the stay's "Replied"; the options stay drawn, greyed and inert, none
 * marked after typed words, the one he clicked marked after a click; no blank taller than one row of
 * small controls anywhere in the greyed card, no key in it that looks live and takes no pointer; the
 * card never gets shorter. When the answer to his reply comes, the card's grey ends at once, its place
 * held, and the answer is on it, also when the lead's list holds the thread no more.
 *
 * Before (2026-12-11, production): the decision greyed alone with "Replied" over a blank of about
 * 170 px and 140 px (its options and field hidden with their room kept), his words nowhere, the answer
 * two minutes later never drawn, and an Acknowledge above it drawn live that did nothing.
 *
 * The fixture has the shape of that card, in garden words: a lead, a task below; on the task below one
 * thread waiting on his decision, a long summary, three options with a line of detail each, and before
 * it one follow-up of his answered at length and not read. The lead's list is read as production read it
 * once his reply reached the task: the thread no longer listed above the lead (thread-view.ts
 * listedAbove), through a route on the page's reads; the answer to his reply comes on the thread's own
 * read the same way. Only the switches these cards read are pinned (eight on the page, seven on the
 * server; threads_reply_tag and threads_one_matter are what threads_reply_is_card needs to be in force,
 * thread-reply-view.ts REPLY_IS_CARD_NEEDS). Left out, as no reading of these cards depends on them:
 * threads_box_input (a card of a task below draws the decision's own field without it), threads_below
 * (the leader's notice, server side), threads_feed_stable, threads_card_stream (no session writes
 * here), threads_close_motion and threads_done_group (no card leaves during the walk), threads_layers,
 * threads_decision_one_card.
 * Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { boxOf, cardSel, preparePage, resting, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { blankRun, controlRow, deadControls } from './stay-ink'
import { STAY_KINDS } from './stay-kinds'
import { REPLIED_WORD, choseWord } from '../../../web/src/components/org/stay-words'
import { SENT_WORD } from '../../../web/src/components/org/stay-words-sent'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Rose garden ${STAMP}`
const SHOTS = process.env.REPLY_STAY_SHOTS ?? 'test-results/reply-stays'
const PAGE_FLAGS = ['threads_ack_stays', 'threads_card_boxes', 'threads_reply_tag', 'threads_choice_reads_box', 'threads_one_card', 'threads_reply_is_card', 'threads_leave_at_once', 'threads_one_matter']
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_card', 'threads_one_matter', 'threads_pop_up', 'threads_ack_stays', 'threads_choice_reads_box']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', below: '' }
const tid = (k: string) => `th-e9${k}`.padEnd(15, '0')
const mid = (k: string, i: number) => `tm-e9${k}${i}`.padEnd(15, '0')
const FILLER = 'a1'
const REPLY_LIGHT = 'b1'
const REPLY_DARK = 'd1'
const CHOICE = 'c1'
const SUMMARY = 'The south bed gets sun from ten until five and the soil there holds water after rain. The roses were pruned in March and the new canes are about a hand high. Mulch keeps the roots cool in summer and stops the weeds coming back between the plants. '.repeat(8).trim()
const ANSWER1 = 'Yes: a handful of rose feed around each plant first, watered in, and then the mulch two fingers deep, kept off the stems so they do not rot. '.repeat(11).trim()
const TYPED = 'Go with the pine bark, but keep it a hand away from the stems. And please check the two roses by the gate first: their leaves were spotted last week, and I would rather treat them before anything goes on top. If the spots are back, leave those two bare for now and tell me.'
const ANSWER2 = 'Done: the pine bark is down on the south bed, a hand away from every stem. The two roses by the gate had black spot again, so they are bare for now; I picked off the spotted leaves and will spray them on Thursday. '.repeat(18).trim()
const OPTIONS = [
  { id: 'o-bark', label: 'Pine bark', detail: 'Lasts two seasons; slightly acid, which roses like.', recommended: true },
  { id: 'o-compost', label: 'Leaf compost', detail: 'Feeds the soil as it breaks down; needs topping up each spring.' },
  { id: 'o-straw', label: 'Barley straw', detail: 'Cheap and light; blows about in the wind.' },
]

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

/** A thread of the task below waiting on his decision, his follow-up before it answered at length and unread. */
function decisionCard(k: string) {
  const asked = at(10)
  return {
    id: tid(k), title: `Mulch for the roses ${k} ${STAMP}`, titled: true, state: 'needs', createdAt: at(120), updatedAt: asked,
    ask: 'Which mulch goes on the rose bed?', reply: SUMMARY, replyAt: asked, replyIs: 'reply', needsAt: asked, options: OPTIONS,
    messages: [{ id: mid(k, 1), at: at(30), text: 'Do the roses need feeding before the mulch goes on?', via: 'follow-up', answer: { text: ANSWER1, at: at(26), part: true } }],
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Edge the lawn ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const filler = {
    id: tid(FILLER), title: `Lavender hedge ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(30),
    messages: [{ id: mid(FILLER, 1), at: at(40), text: 'Is the lavender trimmed?', via: 'chat', readsNothing: true, answer: { text: 'Trimmed after flowering.', at: at(30) } }],
  }
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [filler] }))
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mulch the beds ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  await send(request, 'patch', `/api/tasks/${ids.below}`, { threads_on: true })
  const below = [REPLY_LIGHT, REPLY_DARK, CHOICE].map(decisionCard)
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.below}.json`, JSON.stringify({ version: 1, taskId: ids.below, threads: below }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${ids.below}/threads`)).json()) as { threads?: unknown[] }).threads?.length ?? 0, { timeout: 30_000 }).toBe(below.length)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
})
test.afterEach(async ({ request }) => { await releaseServer?.(request); releaseServer = undefined })
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

type Row = { id: string; messages: Array<{ id: string; via?: string; text?: string; readAt?: string; answer?: { text: string; at: string; part?: boolean }; delivery?: Record<string, unknown> }> }

/**
 * The page's reads as production made them once his reply reached the task below: `gone`, the lead's
 * list holds the thread no more; `answered`, the thread's own read has the answer to his reply.
 */
async function readsAsProduction(page: Page, id: string): Promise<{ gone: () => void; answered: () => void }> {
  const mode = { gone: false, answered: false }
  const list = `/api/v1/tasks/${ids.lead}/threads`
  await page.route((u) => u.pathname === list || u.pathname === `${list}/${id}`, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { threads?: Row[]; thread?: Row }
    if (body.threads && mode.gone) body.threads = body.threads.filter((t) => t.id !== id)
    if (body.thread && mode.answered) {
      const his = [...body.thread.messages].reverse().find((m) => m.via === 'follow-up' && !m.answer)
      if (his) { his.answer = { text: ANSWER2, at: new Date().toISOString(), part: true }; his.delivery = { ...his.delivery, state: 'delivered', seen: true } }
      // His reply read the answers before it (thread-view.ts readAfter); the answer to it is new, unread.
      for (const m of body.thread.messages) if (m !== his && m.answer && !m.readAt) m.readAt = new Date().toISOString()
    }
    await route.fulfill({ response: res, json: body })
  })
  return { gone: () => { mode.gone = true }, answered: () => { mode.answered = true } }
}

/** The lead's Threads on the Org page, the card `id` drawn whole and resting. */
async function openCard(page: Page, view: View, id: string): Promise<Locator> {
  await page.setViewportSize({ width: view.width, height: view.height })
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const card = page.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(decisionOf(card).getByTestId('org-answer-option')).toHaveCount(OPTIONS.length, { timeout: 30_000 })
  await resting(page, page.getByTestId('org-rail'))
  return card
}

const decisionOf = (card: Locator) => card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')

/** The page at 1280 px, the card's decision box (or, once the grey ended, its newest box) in the middle of the rail. */
async function shot(card: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const at = (await decisionOf(card).count()) ? decisionOf(card) : card.locator('[data-testid="org-thread-entry"]').last()
  await at.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(card.page(), 2)
  await card.page().screenshot({ path: `${SHOTS}/${name}.png` })
}

/** A change on the lead's own Threads (its other card watched and back): the page reads the list and each held card again. */
async function touchLead(request: APIRequestContext): Promise<void> {
  for (const watch of [true, false]) await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${tid(FILLER)}`, { watch })
}

/** What every greyed card is held to: no blank over one row of small controls, no key that looks live and does nothing, never shorter. */
async function heldWell(page: Page, card: Locator, before: number, when: string): Promise<{ blank: number; height: number }> {
  const row = await controlRow(page)
  const blank = await blankRun(card)
  expect(blank.run, `${when}: the tallest blank in the greyed card (at ${blank.at} px from its top, over ${blank.where})`).toBeLessThanOrEqual(row)
  expect(await deadControls(card), `${when}: no key that looks live and takes no pointer`).toEqual([])
  const height = (await card.boundingBox())!.height
  expect(height, `${when}: never shorter than at his press`).toBeGreaterThanOrEqual(before - 1)
  return { blank: blank.run, height }
}

const numbers: Record<string, unknown> = {}

for (const theme of ['light', 'dark'] as const) {
  test(`${STAY_KINDS.reply!.walk} (${theme}): his words at once, no blank, no dead key, the answer when it comes`, async ({ page, request }) => {
    const k = theme === 'light' ? REPLY_LIGHT : REPLY_DARK
    const id = tid(k)
    const view: View = { width: 1280, height: 1400, theme }
    await preparePage(page, view, PAGE_FLAGS)
    const reads = await readsAsProduction(page, id)
    const card = await openCard(page, view, id)
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const decision = decisionOf(card)
    const first = boxOf(card, mid(k, 1))
    await expect(first.getByTestId('org-thread-entry-ack'), 'his follow-up\'s answer waits for him').toBeVisible()
    await decision.getByTestId('org-thread-popped-input').click()
    await page.keyboard.type(TYPED, { delay: 2 })
    await framesDrawn(page, 4)
    const before = (await card.boundingBox())!
    await shot(card, `${theme}-1-before`)
    // Production: once his reply reached the task, the lead's list held the thread no more.
    reads.gone()
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads` && r.ok(), { timeout: 30_000 })
    await decision.getByTestId('org-thread-popped-send').click()
    await posted
    // B: his words where the field was, at once, with "Sent"; the whole card greyed.
    await expect(card, 'greyed whole in place').toHaveAttribute('data-ack-stay', '')
    const said = card.getByTestId('thread-stay-said')
    await expect(said, 'his words on the card').toBeVisible()
    await expect(said).toContainText('keep it a hand away from the stems')
    await expect(card.getByTestId('thread-stay-sent')).toHaveText(SENT_WORD)
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
    // D: the options drawn, greyed and inert, none marked after typed words.
    const options = decision.getByTestId('org-answer-option')
    await expect(options).toHaveCount(OPTIONS.length)
    for (let i = 0; i < OPTIONS.length; i++) {
      await expect(options.nth(i), `option ${i + 1} drawn`).toBeVisible()
      await expect(options.nth(i), `option ${i + 1} out of the keyboard's way`).toHaveAttribute('aria-disabled', 'true')
      await expect(options.nth(i), `option ${i + 1} not marked`).not.toHaveAttribute('data-chosen', 'true')
    }
    // E (amended): no live Acknowledge in a card he replied on.
    await expect(first.getByTestId('org-thread-entry-ack'), 'no live Acknowledge above it').not.toBeVisible()
    await framesDrawn(page, 4)
    const reply = await heldWell(page, card, before.height, 'right after his reply')
    await shot(card, `${theme}-2-after-reply`)
    // The page reads the list again (the thread not in it) and the thread on its own: still held, his words still there.
    await touchLead(request)
    await page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads/${id}` && r.ok(), { timeout: 30_000 })
    await framesDrawn(page, 4)
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await expect(said).toBeVisible()
    // C: the answer to his reply comes: the grey ends at once, the card in its place, his words and the answer on it.
    const top = (await card.boundingBox())!.y
    reads.answered()
    await touchLead(request)
    await expect(card, 'the grey ends with the answer').not.toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
    await expect(card, 'the answer to his reply is on the card').toContainText('the pine bark is down on the south bed')
    await expect(card, 'his own words are on the card').toContainText('keep it a hand away from the stems')
    await framesDrawn(page, 4)
    const after = (await card.boundingBox())!
    expect(Math.abs(after.y - top), 'the card keeps its place').toBeLessThanOrEqual(1)
    await shot(card, `${theme}-3-after-answer`)
    numbers[theme] = { heightBefore: Math.round(before.height), afterReply: Math.round(reply.height), blankAfterReply: reply.blank, afterAnswer: Math.round(after.height) }
    fs.mkdirSync(SHOTS, { recursive: true })
    fs.writeFileSync(`${SHOTS}/numbers-${theme}.json`, JSON.stringify(numbers[theme], null, 2))
  })
}

test(`${STAY_KINDS.choice!.walk}: the option he clicked marked, no blank, no dead key`, async ({ page }) => {
  const id = tid(CHOICE)
  const view: View = { width: 1280, height: 1400, theme: 'light' }
  await preparePage(page, view, PAGE_FLAGS)
  const reads = await readsAsProduction(page, id)
  const card = await openCard(page, view, id)
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const before = (await card.boundingBox())!
  reads.gone()
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads` && r.ok(), { timeout: 30_000 })
  await decisionOf(card).getByTestId('org-answer-option').filter({ hasText: 'Leaf compost' }).click()
  await posted
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveText(choseWord('Leaf compost'))
  await expect(decisionOf(card).locator('[data-testid="org-answer-option"][data-chosen="true"]'), 'the one he clicked marked').toHaveText(/Leaf compost/)
  await expect(card.getByTestId('thread-stay-said'), 'no bubble for a click').toHaveCount(0)
  await framesDrawn(page, 4)
  await heldWell(page, card, before.height, 'right after his choice')
  await shot(card, 'choice-after')
})
