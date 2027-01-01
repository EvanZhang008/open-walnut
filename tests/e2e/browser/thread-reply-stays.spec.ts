/**
 * His reply on a decision card of a task below a lead, in the lead's classic Threads list
 * (threads_ack_stays; web/src/components/org/useAckStay.tsx hold, stay-said.tsx, stay-row-read.ts):
 * the card greys whole in its place, every box of it; where the decision's field was, his own words in
 * his bubble with "Sent" and the stay's "Replied"; the options stay drawn, greyed and inert, none
 * marked after typed words, the one he clicked marked after a click; no blank taller than one row of
 * small controls anywhere in the greyed card, no key in it that looks live and takes no pointer; the
 * card never gets shorter; and every part of the card that had a box before his press, is still on the
 * page and is still drawn by its style, has one after it (box-kept-helpers.ts: the wrappers around the
 * decision's field draw no box while it is live and are boxes while the card is held, stay-said.tsx,
 * and the field's controls row is a query container). When the answer to his reply comes, the card's grey ends at once, its place
 * held, and the answer is on it, also when the lead's list holds the thread no more.
 *
 * Before (2026-12-11, production): the decision greyed alone with "Replied" over a blank of about
 * 170 px and 140 px (its options and field hidden with their room kept), his words nowhere, the answer
 * two minutes later never drawn, and an Acknowledge above it drawn live that did nothing.
 *
 * The fixture has the shape of that card, in garden words: a lead, a task below; on the task below one
 * thread waiting on his decision, a long summary, three options with a line of detail each, and before
 * it one follow-up of his answered at length and not read. His reply reaching the task and its answer are
 * written into the task's threads file (onServer); every list the page reads is the server's own: the
 * thread leaves the lead's list once his reply reached the task, and the answer lists it there again,
 * his to read, until he acknowledged it (2026-12-12: it left at his next press, its answer unread). Only the switches these cards read are pinned (eight on the page, seven on the
 * server; threads_reply_tag and threads_one_matter are what threads_reply_is_card needs to be in force,
 * thread-reply-view.ts replyIsCardWith). Left out, as no reading of these cards depends on them:
 * threads_box_input (a card of a task below draws the decision's own field without it),
 * threads_feed_stable, threads_card_stream (no session writes
 * here), threads_close_motion and threads_done_group (no card leaves during the walk), threads_layers.
 * The grouped walk (GROUPED) holds production's grouped Threads list on the server instead (every
 * experiment on, the threads kept in their files): there the answer to his reply took the card from Needs
 * you to the results group at the list's end, 7,870 px under him (2026-12-12; useAckStay.tsx
 * letPlacesGo, turn-groups.ts `placed`). It asserts the card's offset in its scroller and its group.
 * Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { ACK_STAY_MS } from '../../../web/src/components/org/ack-stay'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { boxOf, cardSel, preparePage, resting, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { movesSeen, noteMove, watchMoves } from './thread-place-helpers'
import { blankRun, controlRow, deadControls } from './stay-ink'
import { STAY_KINDS } from './stay-kinds'
import { boxesLost, noteBoxes } from './box-kept-helpers'
import { REPLIED_WORD, choseWord } from '../../../web/src/components/org/stay-words'
import { SENT_WORD } from '../../../web/src/components/org/stay-words-sent'
import { ackRepliesLabel } from '../../../web/src/components/org/thread-card-ack'
import { storedNext, storedThreads } from '../../helpers/numbered-threads'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Rose garden ${STAMP}`
const SHOTS = process.env.REPLY_STAY_SHOTS ?? 'test-results/reply-stays'
const PAGE_FLAGS = ['threads_ack_stays', 'threads_card_boxes', 'threads_reply_tag', 'threads_choice_reads_box', 'threads_one_card', 'threads_reply_is_card', 'threads_leave_at_once', 'threads_one_matter']
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_card', 'threads_one_matter', 'threads_pop_up', 'threads_ack_stays', 'threads_choice_reads_box']
/** A walk whose title holds this runs under production's grouped Threads list, held on the server. */
const GROUPED = 'grouped list'
/**
 * Production's switches: every experiment on (the grouped list, its folds and modes with it), the threads
 * kept in their files as the fixture writes them, and Clear all off: its key sits in the greyed card's
 * tools row, above the screen once the card is scrolled to its decision, where the dead-key probe
 * (stay-ink.ts deadControls, elementFromPoint) cannot reach it (thread-ack-clear-fit.spec.ts walks that key).
 * The four switches the page pins that "every experiment on" never turns on (experimental.ts
 * ownSwitchOnly) are on by their own switch, as on the page: without the reply as the card in force
 * on the server, no answer to his reply is his to read there, and the lead's list never lists the card
 * (2026-12-12: the page drew the answer to read while the server's list had no row for it).
 */
const GROUPED_SERVER = { every_experiment: true, threads_sqlite: false, threads_ack_clear: false, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_ack_stays: true }
/**
 * The list as its user runs it: the grouped list's switches and the four "every experiment on" leaves to their own
 * switch (experimental.ts ownSwitchOnly): the keys below each message, each request with its responses, the folds by
 * state, the Time view. There the field for a decision stands in the card's last row, under the decision's box.
 */
const KEYS_BELOW = 'keys below'
const KEYS_BELOW_SERVER = { ...GROUPED_SERVER, threads_keys_below: true, threads_request_response: true, threads_ack_every_card: true, threads_fold_by_state: true, threads_time_view: true }
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', below: '' }
const tid = (k: string) => `th-e9${k}`.padEnd(15, '0')
const mid = (k: string, i: number) => `tm-e9${k}${i}`.padEnd(15, '0')
const FILLER = 'a1'
const REPLY_LIGHT = 'b1'
const REPLY_DARK = 'd1'
/** A card whose reply is one short line (the field never grew). */
const REPLY_LINE = 'e1'
/** The three-line reply walked under the grouped list. */
const REPLY_GROUPED = 'a7'
/** The reply walked with the keys below. */
const REPLY_BELOW = 'a9'
/** The choice clicked with the keys below. */
const CHOICE_BELOW = 'a8'
/** The choice clicked with the keys below on a phone's width: filed by its own walk, so the walks above keep their list. */
const CHOICE_PHONE = 'b8'
const CHOICE = 'c1'
/** The one-line reply walked at each window width, under a task with a long name: a card for each, filed by its own test so the walks above keep their list. */
const WIDTHS = [{ width: 1440, k: 'b4' }, { width: 1100, k: 'b5' }, { width: 800, k: 'b6' }, { width: 390, k: 'b7' }] as const
const BELOW = `Mulch the beds ${STAMP}`
const BELOW_LONG = `Mulch the beds along the south wall, then the rose border by the gate and the two raised beds behind the greenhouse ${STAMP}`
/** Cards the guard walks the other kinds of stay on: two answers unread (each its own box), one answer unread (ids are hex). */
const TWO_BOXES = 'f2'
const ONE_BOX = 'f3'
const SUMMARY = 'The south bed gets sun from ten until five and the soil there holds water after rain. The roses were pruned in March and the new canes are about a hand high. Mulch keeps the roots cool in summer and stops the weeds coming back between the plants. '.repeat(8).trim()
const ANSWER1 = 'Yes: a handful of rose feed around each plant first, watered in, and then the mulch two fingers deep, kept off the stems so they do not rot. '.repeat(11).trim()
/** One line in the field. */
const TYPED_LINE = 'Pine bark, please.'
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

/** The first option's name on the phone's card: longer than its decision's last row is wide there. */
const LONG_OPTION = 'Pine bark, the coarse grade from the yard by the river'

/** A thread of the task below waiting on his decision, its own (one question on two cards is one decision: his choice on either ends both, 2026-12-27), his follow-up before it answered at length and unread. `first`: its first option under another name. */
function decisionCard(k: string, first?: string) {
  const asked = at(10)
  return {
    id: tid(k), title: `Mulch for the roses ${k} ${STAMP}`, titled: true, state: 'needs', createdAt: at(120), updatedAt: asked,
    ask: `Which mulch goes on the rose bed ${k}?`, reply: SUMMARY, replyAt: asked, replyIs: 'reply', needsAt: asked, options: first ? [{ ...OPTIONS[0]!, label: first }, ...OPTIONS.slice(1)] : OPTIONS,
    messages: [{ id: mid(k, 1), at: at(30), text: 'Do the roses need feeding before the mulch goes on?', via: 'follow-up', answer: { text: ANSWER1, at: at(26), part: true } }],
  }
}

/**
 * A result of the task below for him to read: `n` questions of his, each answered and unread, each its own
 * box. Each was typed in the lead's list, so each carries what a reply there stores (thread-reply.ts
 * replyOnThread: `delivery.via` the lead, delivered and seen); the lead's list lists the card for them.
 */
function resultCard(k: string, n: number) {
  const qs = ['Are the rose canes tied in?', 'Is the bed by the gate weeded?']
  return {
    id: tid(k), title: `Rose bed checks ${k} ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(5),
    messages: qs.slice(0, n).map((q, i) => ({ id: mid(k, i + 1), at: at(30 - i * 5), text: q, via: 'follow-up', delivery: { state: 'delivered', at: at(30 - i * 5), via: ids.lead, seen: at(29 - i * 5) }, answer: { text: `${ANSWER1.slice(0, 300)} (${i + 1})`, at: at(20 - i * 5), part: true } })),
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
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: BELOW, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  await send(request, 'patch', `/api/tasks/${ids.below}`, { threads_on: true })
  const below = [...[REPLY_LIGHT, REPLY_DARK, REPLY_LINE, CHOICE, REPLY_GROUPED, REPLY_BELOW, CHOICE_BELOW].map((k) => decisionCard(k)), resultCard(TWO_BOXES, 2), resultCard(ONE_BOX, 1)]
  // As the server stores them: which Request a decision stands in is written there, and his answer to it reads by that.
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.below}.json`, storedThreads({ version: 1, taskId: ids.below, threads: below }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${ids.below}/threads`)).json()) as { threads?: unknown[] }).threads?.length ?? 0, { timeout: 30_000 }).toBe(below.length)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }, info) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, info.title.includes(KEYS_BELOW) ? KEYS_BELOW_SERVER : info.title.includes(GROUPED) ? GROUPED_SERVER : Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
})
test.afterEach(async ({ request }) => { await releaseServer?.(request); releaseServer = undefined })
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

type Row = { id: string; state?: string; updatedAt?: string; messages: Array<{ id: string; via?: string; text?: string; readAt?: string; answer?: { text: string; at: string; part?: boolean }; delivery?: Record<string, unknown> }> }

/**
 * The task below as production has it once it took his reply (`answer` absent: delivered, not answered
 * yet), or once it answered it: written into its threads file as the server stores it, which it reads by its stamp.
 * The lists the page reads are the server's own (thread-view.ts ABOVE_REASONS): delivered and not
 * answered, the lead's list holds the thread no more; answered, it lists it again, his to read there.
 */
function onServer(id: string, answer?: string): void {
  const file = `${walnutHomeOfRun}/org/threads/${ids.below}.json`
  const was = fs.readFileSync(file, 'utf8'), doc = JSON.parse(was) as { version: number; taskId: string; threads: Row[] }
  const t = doc.threads.find((x) => x.id === id)!
  const his = [...t.messages].reverse().find((m) => m.via === 'follow-up' && !m.answer)!
  expect(his.delivery?.via, 'his reply was typed in the lead\'s list').toBe(ids.lead)
  const now = new Date().toISOString()
  his.delivery = { ...his.delivery, state: 'delivered', at: now, seen: now }
  // Its answer is filed under his words, unread: his reply read the ones before it as it was stored.
  if (answer) { his.answer = { text: answer, at: now, part: true }; t.state = 'answered'; t.updatedAt = now }
  fs.writeFileSync(file, storedNext(was, doc))
}

/** The lead's list as the server answers it: whether it holds `id`. */
async function leadLists(request: APIRequestContext, id: string): Promise<boolean> {
  const body = await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json() as { threads?: Row[] }
  return !!body.threads?.some((t) => t.id === id)
}

/** The lead's Threads on the Org page, the card `id` drawn whole and resting. */
async function openCard(page: Page, view: View, id: string, decision = true): Promise<Locator> {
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
  if (decision) await expect(decisionOf(card).getByTestId('org-answer-option')).toHaveCount(OPTIONS.length, { timeout: 30_000 })
  else await expect(card.getByTestId('org-thread-entry-ack').first()).toBeVisible({ timeout: 30_000 })
  await resting(page, page.getByTestId('org-rail'))
  return card
}

const decisionOf = (card: Locator) => card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')

/**
 * He reads the answer above the decision before he answers. The page counts it as had once a line of it stood in his sight for a moment
 * (had-on-screen.ts SIGHT) and marks it as he leaves it sooner: gone past at once, it stays his and the card rightly does not grey whole.
 */
async function readsAbove(card: Locator, above: Locator): Promise<void> {
  const words = above.getByText(ANSWER1.slice(0, 40)).first(), notHad = card.locator('[data-not-on-screen]').filter({ hasText: ANSWER1.slice(0, 40) })
  await expect(async () => {
    await words.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await framesDrawn(card.page(), 30)
    await decisionOf(card).getByTestId('org-answer-option').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(card.page(), 4)
    expect(await notHad.count(), 'the answer above was on his screen').toBe(0)
  }).toPass({ timeout: 20_000 })
}

/** The card greys whole at his answer to its decision: `above`, the answer that stood before it in its Request, is read with it, and no box greys by itself. */
async function greyedWhole(card: Locator, above: Locator): Promise<void> {
  await expect(card, 'the card greyed whole in place').toHaveAttribute('data-ack-stay', '')
  await expect(card.locator('[data-ack-stay-box]'), 'no box greyed on its own').toHaveCount(0)
  await expect(above, 'the answer above the decision still drawn').toHaveCount(1)
  await expect(above.getByTestId('org-thread-entry-ack'), 'and read with it: no live Acknowledge').not.toBeVisible()
}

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
  // "No change, just grey out": the card has the height it had at his press, to the pixel.
  expect(Math.abs(height - before), `${when}: the card's height as at his press (${before} px, now ${height} px)`).toBeLessThanOrEqual(1)
  return { blank: blank.run, height }
}

const numbers: Record<string, unknown> = {}

/** Where the card stands in the list: its offset in its scroller (the nearest ancestor that scrolls) and the group section it is drawn in ('' in the flat list). */
const cardPlaceOf = (card: Locator) => card.evaluate((el) => {
  let p = el.parentElement
  while (p && !(p.scrollHeight > p.clientHeight + 1 && getComputedStyle(p).overflowY !== 'visible')) p = p.parentElement
  const offset = p ? el.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop : el.getBoundingClientRect().top + window.scrollY
  return { offset: Math.round(offset * 10) / 10, group: el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? '' }
})

const REPLY_WALKS = [
  { theme: 'light', k: REPLY_LIGHT, words: TYPED, lines: 'three lines' },
  { theme: 'dark', k: REPLY_DARK, words: TYPED, lines: 'three lines' },
  { theme: 'light', k: REPLY_LINE, words: TYPED_LINE, lines: 'one line' },
  { theme: 'light', k: REPLY_GROUPED, words: TYPED, lines: `three lines, ${GROUPED}` },
] as const
for (const { theme, k, words, lines } of REPLY_WALKS) {
  test(`${STAY_KINDS.reply!.walk} (${theme}, ${lines}): his words at once in the field as he left it, the height to the pixel, no dead key, the answer when it comes`, async ({ page, request }) => {
    const id = tid(k)
    const view: View = { width: 1280, height: 1400, theme }
    await preparePage(page, view, PAGE_FLAGS)
    const card = await openCard(page, view, id)
    /** His next input elsewhere in the list: the end of a press on another card. */
    const nextInputElsewhere = () => page.locator(cardSel(tid(FILLER))).evaluate((el) => {
      const W = el.ownerDocument.defaultView!
      el.dispatchEvent(new W.PointerEvent('pointerup', { bubbles: true, pointerId: 1, isPrimary: true }))
    })
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const decision = decisionOf(card)
    const first = boxOf(card, mid(k, 1))
    await expect(first.getByTestId('org-thread-entry-ack'), 'his follow-up\'s answer waits for him').toBeVisible()
    await readsAbove(card, first)
    await decision.getByTestId('org-thread-follow-input').click()
    await page.keyboard.type(words, { delay: 2 })
    await framesDrawn(page, 4)
    const before = (await card.boundingBox())!
    // The field as he left it: three lines or more of words grew it, one line did not.
    const field = decision.getByTestId('org-thread-follow-input')
    const fieldLines = await field.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))
    if (lines === 'one line') expect(fieldLines, 'one line in the field').toBeLessThanOrEqual(2)
    else expect(fieldLines, 'the field grew to three lines or more').toBeGreaterThanOrEqual(3)
    const shotName = lines === 'one line' ? `${theme}-line` : lines.includes(GROUPED) ? `${theme}-grouped` : theme
    // Where his words show in the field at his press: the textarea's text box in its card, and its scroll.
    const atPress = await field.evaluate((el) => { const c = el.closest('[data-testid="org-thread"]')!.getBoundingClientRect(); const r = el.getBoundingClientRect(); return { left: r.left + el.clientLeft - c.left, top: r.top + el.clientTop - c.top, width: el.clientWidth, height: el.clientHeight } })
    await shot(card, `${shotName}-1-before`)
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads` && r.ok(), { timeout: 30_000 })
    // What has a box now, the field's controls row (a query container) among it.
    expect((await noteBoxes(card)).containers, 'the decision\'s field has its controls row drawn').toBeGreaterThan(0)
    await decision.getByTestId('org-thread-follow-send').click()
    await posted
    // B: his words where the field was, at once, with "Sent". They end the decision and read what stood before it in its Request,
    // the answer above it too; nothing else on the card waits for him, so it greys whole and its head says so.
    await greyedWhole(card, first)
    await expect(card.getByTestId('org-thread-state').first(), 'the head says what he did').toHaveText(REPLIED_WORD)
    const said = card.getByTestId('thread-stay-said')
    await expect(said, 'his words on the card').toBeVisible()
    await expect(said, 'his own words, whole').toHaveText(words)
    await expect(card.getByTestId('thread-stay-box').getByTestId('thread-stay-said'), 'in the field\'s own box').toHaveCount(1)
    // One word for the result in the field, where the send key was; the stay's word in the card's tools row.
    await expect(card.getByTestId('thread-stay-sent')).toHaveText(SENT_WORD)
    await expect(card.getByTestId('thread-stay-box').getByTestId('thread-ack-stay-label'), 'no stay word in the field').toHaveCount(0)
    await expect(card.locator('.ask-card-tools [data-testid="thread-ack-stay-label"]'), 'the stay word in the card\'s tools row').toHaveText(REPLIED_WORD)
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
    await expect(card.getByText(SENT_WORD, { exact: true }), 'the result said once').toHaveCount(1)
    // His words in the text box the field had at his press, from his first line on: what does not fit goes on under Show all.
    const held = await said.evaluate((el) => { const c = el.closest('[data-testid="org-thread"]')!.getBoundingClientRect(); const r = el.getBoundingClientRect(); return { left: r.left - c.left, top: r.top - c.top, width: r.width, height: r.height, scrollTop: el.scrollTop } })
    for (const k of ['left', 'top', 'width'] as const) expect(Math.abs(held[k] - atPress[k]), `his words' ${k} as at his press (${atPress[k]}, now ${held[k]})`).toBeLessThanOrEqual(1)
    // Longer than the field: they end with a whole line, so less than a line of that height is left empty under them (stay-said.tsx linesIn).
    const ends = await said.evaluate((el) => { const cs = getComputedStyle(el), line = parseFloat(cs.lineHeight) || 20; return { on: el.hasAttribute('data-lines'), line, part: (el.getBoundingClientRect().height - parseFloat(cs.paddingTop)) % line } })
    expect(atPress.height - held.height, `his words' height, never more than at his press (${atPress.height}, now ${held.height})`).toBeGreaterThanOrEqual(-1)
    expect(atPress.height - held.height, `his words' height, less than a line under it (${atPress.height}, now ${held.height})`).toBeLessThan(ends.on ? ends.line : 1.01)
    expect(held.scrollTop, 'his first line is the first one shown').toBe(0)
    const cut = await said.evaluate((el) => el.scrollHeight > el.clientHeight + 1)
    await expect(card.getByTestId('org-sent-whole'), 'the key to the rest, where there is more').toHaveCount(cut ? 1 : 0)
    if (cut && ends.on) expect(Math.min(ends.part, ends.line - ends.part), 'the last line shown is whole').toBeLessThan(0.6)
    else if (cut) expect(await said.evaluate((el) => getComputedStyle(el).maskImage), 'it fades at its end, never at its start').toMatch(/^linear-gradient\(rgb\(0, 0, 0\) calc\(100% - 28px\)/)
    expect(await wordsCovered(said), 'nothing lies over his words').toEqual([])
    expect(await card.getByTestId('org-sent-whole').evaluateAll((els) => els.filter((el) => { const r = el.getBoundingClientRect(), foot = el.parentElement!.getBoundingClientRect(); return r.left < foot.left - 0.5 || r.right > foot.right + 0.5 }).length), 'the key whole').toBe(0)
    // D: the options drawn, greyed and inert, none marked after typed words.
    const options = decision.getByTestId('org-answer-option')
    await expect(options).toHaveCount(OPTIONS.length)
    for (let i = 0; i < OPTIONS.length; i++) {
      await expect(options.nth(i), `option ${i + 1} drawn`).toBeVisible()
      await expect(options.nth(i), `option ${i + 1} out of the keyboard's way`).toHaveAttribute('aria-disabled', 'true')
      await expect(options.nth(i), `option ${i + 1} not marked`).not.toHaveAttribute('data-chosen', 'true')
    }
    await framesDrawn(page, 4)
    const reply = await heldWell(page, card, before.height, 'right after his reply')
    // The field is kept under the held box (one tree): its parts and every other part of the card keep their boxes.
    const heldBoxes = await boxesLost(card)
    expect(heldBoxes.containersKept, 'the field\'s controls row is still on the page, held').toBeGreaterThan(0)
    expect(heldBoxes.lost, 'parts of the card drawn by their style with no box right after his reply').toEqual([])
    await shot(card, `${shotName}-2-after-reply`)
    // His reply reached the task: the lead's list holds the thread no more (nothing for him on it yet).
    onServer(id)
    await expect.poll(() => leadLists(request, id), { timeout: 30_000 }).toBe(false)
    // The page reads the list again (the thread not in it) and the thread on its own: still held, his words still there.
    await touchLead(request)
    await page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads/${id}` && r.ok(), { timeout: 30_000 })
    await framesDrawn(page, 4)
    await greyedWhole(card, first)
    await expect(said).toBeVisible()
    // C: the answer to his reply comes: the grey ends at once, the card in its place, his words and the answer on it.
    const top = (await card.boundingBox())!.y
    const placeBefore = await cardPlaceOf(card)
    await noteBoxes(card)
    onServer(id, ANSWER2)
    await touchLead(request)
    await expect(card, 'the grey ends with the answer').not.toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
    await expect(card, 'the answer to his reply is on the card').toContainText('the pine bark is down on the south bed')
    await expect(card, 'his own words are on the card').toContainText(words)
    await framesDrawn(page, 4)
    expect((await boxesLost(card)).lost, 'parts of the card drawn by their style with no box once the grey has ended').toEqual([])
    const after = (await card.boundingBox())!
    expect(Math.abs(after.y - top), 'the card keeps its place').toBeLessThanOrEqual(1)
    // Its place in the list, not only on the screen: the same offset in its scroller, the same group.
    const placeAfter = await cardPlaceOf(card)
    expect(placeAfter.group, 'the group it was drawn in').toBe(placeBefore.group)
    expect(Math.abs(placeAfter.offset - placeBefore.offset), `its offset in its scroller (${placeBefore.offset} px, now ${placeAfter.offset} px)`).toBeLessThanOrEqual(1)
    if (lines.includes(GROUPED)) expect(placeBefore.group, 'drawn in Needs you under the grouped list').toBe('needs')
    await shot(card, `${shotName}-3-after-answer`)
    // The lead's list itself holds it again, his to read there (the stay is not what keeps it).
    await expect.poll(() => leadLists(request, id), { timeout: 30_000 }).toBe(true)
    // His next input elsewhere in the list (the end of a press on another card) lets the held place go.
    await nextInputElsewhere()
    await framesDrawn(page, 4)
    await expect(card, 'still in the lead\'s list').toHaveCount(1)
    await expect(card, 'drawn live, not greyed').not.toHaveAttribute('data-ack-stay', '')
    await expect(card, 'the answer on it').toContainText('the pine bark is down on the south bed')
    const ack = card.getByTestId('org-thread-entry-ack').last()
    await expect(ack, 'an Acknowledge for the answer').toBeVisible()
    // Its word is To read, its group Needs you; its place is where the list's own order puts it, as for every placed card
    // once its stay lets go (not asserted; the distance it moved is written with the numbers).
    await expect(card, 'drawn as To read').toHaveAttribute('data-group', 'read')
    const released = await cardPlaceOf(card)
    if (lines.includes(GROUPED)) expect(released.group, 'in Needs you under the grouped list').toBe('needs')
    const letGoMoved = Math.round(released.offset - placeAfter.offset)
    await shot(card, `${shotName}-4-let-go`)
    // His Acknowledge of the answer: the lead's list no longer lists it, and the card stands grey where he pressed till the stay's minute is
    // over (stay-minute.ts), whatever he does elsewhere meanwhile, in the grouped list as in the flat one. The page's clock is moved past it here.
    // Expected in both: nothing on it is his once he read that answer, so the card greys whole at his press and never leaves with the next read of the list.
    await ack.click()
    await expect.poll(() => leadLists(request, id), { timeout: 30_000 }).toBe(false)
    await framesDrawn(page, 4)
    await expect(card, 'greyed where he pressed').toHaveCount(1)
    await nextInputElsewhere()
    await framesDrawn(page, 4)
    await expect(card, 'kept for the stay').toHaveCount(1)
    await expect(card, 'and grey').toHaveAttribute('data-ack-stay', '')
    await page.evaluate((ms) => { const now = Date.now; Date.now = () => now() + ms + 11_000; document.dispatchEvent(new Event('visibilitychange')); Date.now = now }, ACK_STAY_MS)
    await expect(card, 'gone once its stay is over').toHaveCount(0, { timeout: 30_000 })
    numbers[shotName] = { heightBefore: Math.round(before.height), afterReply: Math.round(reply.height), blankAfterReply: reply.blank, afterAnswer: Math.round(after.height), letGoMoved }
    fs.mkdirSync(SHOTS, { recursive: true })
    fs.writeFileSync(`${SHOTS}/numbers-${shotName}.json`, JSON.stringify(numbers[shotName], null, 2))
  })
}

for (const { how, k, width } of [{ how: 'typed', k: REPLY_BELOW, width: 1280 }, { how: 'choice', k: CHOICE_BELOW, width: 1280 }, { how: 'choice', k: CHOICE_PHONE, width: 390 }] as const) test(`${STAY_KINDS.reply!.walk} (light, ${KEYS_BELOW}, ${how}, ${width} px): the card greys whole, the answer above the decision read with it, and keeps its place and its height, no blank, no dead key`, async ({ page, request }) => {
  const id = tid(k)
  if (k === CHOICE_PHONE) {
    const file = `${walnutHomeOfRun}/org/threads/${ids.below}.json`
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; taskId: string; threads: unknown[] }
    fs.writeFileSync(file, storedThreads({ ...doc, threads: [...doc.threads, decisionCard(k, LONG_OPTION)] }))
    await expect.poll(() => leadLists(request, id), { timeout: 30_000 }).toBe(true)
  }
  // A phone's Org page opens behind its Menu key: opened wide there, then narrowed.
  const view: View = { width: Math.max(width, 800), height: width < 800 ? 844 : 1400, theme: 'light' }
  await preparePage(page, view, PAGE_FLAGS)
  const card = await openCard(page, view, id)
  if (width < view.width) { await page.setViewportSize({ width, height: view.height }); await resting(page, page.getByTestId('org-rail')) }
  const names = `light-below-${how}${width === 1280 ? '' : `-${width}`}`
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const decision = decisionOf(card)
  const first = boxOf(card, mid(k, 1))
  await expect(first.getByTestId('org-thread-entry-ack'), 'his follow-up\'s answer waits for him').toBeVisible()
  await expect(card, 'drawn with its keys below').toHaveClass(/is-keys-below/)
  await readsAbove(card, first)
  // The field he answers the decision in stands in the card's last row here.
  // The option under the pointer before anything is measured: the scroll that brings it clear of the pinned field is not his press (364 px, read as the card moving).
  if (how === 'typed') { await card.getByTestId('org-thread-follow-input').click(); await page.keyboard.type(TYPED_LINE, { delay: 2 }) } else await decision.getByTestId('org-answer-option').first().hover()
  await framesDrawn(page, 4)
  const rowOf = () => decision.locator('.org-thread-entry-meta').first().evaluate((el) => Math.round(el.getBoundingClientRect().height * 10) / 10)
  const rowBefore = await rowOf()
  await watchMoves(page)
  const topOf = async (step: string) => { const b = (await card.boundingBox())!; await noteMove(page, `${step}: the card's top ${b.y}, its height ${b.height}`); return b }
  await topOf('before the walk\'s pictures')
  const head = (await card.getByTestId('org-thread-state').first().innerText()).trim()
  // The tallest blank the card has before his press, read with the card at its start: scrolled on, its pinned head leaves its own place empty above the screen.
  const blankAt = async () => { const top = await card.evaluate((el) => { let p: HTMLElement | null = el.parentElement; while (p && !(p.scrollHeight > p.clientHeight + 1 && getComputedStyle(p).overflowY !== 'visible')) p = p.parentElement; const was = p?.scrollTop ?? 0; el.scrollIntoView({ block: 'start' }); return was }); await framesDrawn(page, 2); const b = await blankRun(card); await card.evaluate((el, was) => { let p: HTMLElement | null = el.parentElement; while (p && !(p.scrollHeight > p.clientHeight + 1 && getComputedStyle(p).overflowY !== 'visible')) p = p.parentElement; if (p) p.scrollTop = was }, top); await framesDrawn(page, 2); return b }
  // Each part of the card and of the decision's box, by its class, with its height: which one a press changes.
  const partsOf = () => card.evaluate((el) => { const h = (e: Element) => Math.round(e.getBoundingClientRect().height * 10) / 10; const name = (e: Element) => `${e.tagName.toLowerCase()}.${String((e as HTMLElement).className).trim().split(/\s+/).slice(0, 3).join('.')}`; const out: Record<string, number> = {}; const walk = (e: Element, depth: number, path: string) => { Array.from(e.children).forEach((c, i) => { const k = `${path}/${i}:${name(c)}`; out[k] = h(c); if (depth < 3) walk(c, depth + 1, k) }) }; walk(el, 0, ''); const d = el.querySelector('[data-testid="org-thread-entry"][data-kind="decision"]'); if (d) Array.from(d.children).forEach((c, i) => { out[`decision/${i}:${name(c)}`] = h(c); Array.from(c.children).forEach((x, j) => { out[`decision/${i}/${j}:${name(x)}`] = h(x) }) }); return out })
  const partsBefore = await partsOf()
  const blankBefore = await blankAt()
  await shot(card, `${names}-1-before`)
  // Where the card stands at his press: read with the pointer on the key he presses, after every scroll of the walk's own (the
  // blank's reading, the picture's `scrollIntoView` to the middle, the scroll that brings the key under the pointer). Read before
  // them, those scrolls were counted as the list moving at his click (2026-12-24: 364 px at a clicked option, the picture's scroll).
  const key = how === 'typed' ? card.getByTestId('org-thread-follow-send') : decision.getByTestId('org-answer-option').first()
  await key.hover()
  await framesDrawn(page, 4)
  const before = await topOf('at his press')
  await key.click()
  // Expected, as with the keys on the card: it greys whole, for his answer reads the one above the decision in its Request, and
  // nothing changes its height: not the decision's last row, not the card, and no new blank.
  await greyedWhole(card, first)
  await expect(card.getByTestId('org-thread-state').first(), 'the head keeps a status word').toHaveText(/\S/)
  await framesDrawn(page, 4)
  const after = await topOf('four frames after his press')
  const partsAfter = await partsOf()
  const changed = Object.fromEntries([...new Set([...Object.keys(partsBefore), ...Object.keys(partsAfter)])].filter((k) => partsBefore[k] !== partsAfter[k]).map((k) => [k, `${partsBefore[k] ?? 'none'} -> ${partsAfter[k] ?? 'none'}`]))
  const rowAfter = await rowOf()
  console.log(`[keys-below ${how} ${width}] card ${before.height} -> ${after.height}, its top ${before.y} -> ${after.y}, the decision's last row ${rowBefore} -> ${rowAfter}; parts whose height changed at his press: ${JSON.stringify(changed)}`)
  expect(Math.abs(rowAfter - rowBefore), `the decision's last row as tall as at his press (${rowBefore} px, now ${rowAfter} px)`).toBeLessThanOrEqual(1)
  // Nothing he looks at moves by itself: the card stands where it stood, at his press and a second after it. Who moved it is said with the failure.
  await framesDrawn(page, 45)
  const late = await topOf('a second after his press')
  const moves = await movesSeen(page)
  console.log(`[keys-below ${how} ${width}] its top a second on ${late.y}, its height ${late.height}; ${moves}`)
  expect(Math.abs(after.y - before.y), `the card stands where it stood (${before.y} px, now ${after.y} px); ${moves}`).toBeLessThanOrEqual(1)
  expect(Math.abs(late.y - before.y), `the card stands where it stood a second on (${before.y} px, now ${late.y} px); ${moves}`).toBeLessThanOrEqual(1)
  expect(Math.abs(after.height - before.height), `the card's height as at his press (${before.height} px, now ${after.height} px)`).toBeLessThanOrEqual(1)
  // What he did is said once on the card: in the decision's own last row, never again in the card's tools row.
  const saidTimes = await card.evaluate((el, word) => Array.from(el.querySelectorAll<HTMLElement>('.thread-ack-stay-label')).filter((e) => !e.parentElement?.closest('.thread-ack-stay-label') && getComputedStyle(e).visibility === 'visible' && e.getBoundingClientRect().width > 2 && (e.innerText ?? '').includes(word)).length, REPLIED_WORD)
  // What the decision's last row says now, and the head.
  const row = await decision.locator('.org-thread-entry-meta').first().evaluate((el) => ({ height: Math.round(el.getBoundingClientRect().height), says: (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim() })).catch(() => null)
  const blankAfter = await blankAt()
  const dead = await deadControls(card)
  const numbersBelow = { heightBefore: Math.round(before.height), afterReply: Math.round(after.height), blankBefore: blankBefore.run, blankAfterReply: blankAfter.run, blankOver: blankAfter.where, headBefore: head, headAfter: (await card.getByTestId('org-thread-state').first().innerText()).trim(), decisionRow: row, saidTimes, dead }
  console.log(`[keys-below ${how} ${width}] ${JSON.stringify(numbersBelow)}`)
  await shot(card, `${names}-2-after`)
  // What the decision's last row says after his press, by itself.
  await decision.locator('.org-thread-entry-meta').first().screenshot({ path: `${SHOTS}/${names}-3-row.png` })
  if (how === 'typed') expect(saidTimes, `"${REPLIED_WORD}" is said once on the card`).toBe(1)
  // After a clicked option he reads what he chose in that row, whole or cut at its end inside its own room: never a check mark alone, never over the row's time.
  if (how === 'choice') {
    const said = await decision.locator('.org-thread-entry-meta').first().evaluate((el) => {
      const words = el.querySelector<HTMLElement>('.thread-ack-stay-label .thread-ack-stay-said')
      const time = el.querySelector<HTMLElement>(':scope > .org-thread-entry-by')
      const w = words?.getBoundingClientRect(), t = time?.getBoundingClientRect(), row = el.getBoundingClientRect()
      const timeSeen = !!time && getComputedStyle(time).visibility === 'visible' && !!t && t.width > 0
      return { text: (words?.innerText ?? '').trim(), width: Math.round(w?.width ?? 0), cut: !!words && words.scrollWidth > words.clientWidth + 1, timeSeen, inRow: !!w && w.left >= row.left - 0.5 && w.right <= row.right + 0.5, overTime: timeSeen && !!w && !!t && w.left < t.right && t.left < w.right }
    })
    console.log(`[keys-below ${how} ${width}] what he chose, in the decision's last row: ${JSON.stringify(said)}`)
    expect(said.text, 'the row says what he chose').toBe(choseWord(k === CHOICE_PHONE ? LONG_OPTION : OPTIONS[0]!.label))
    expect(said.width, 'its words are drawn, not a check mark alone').toBeGreaterThan(30)
    expect(said.inRow, 'its words stay inside the row').toBe(true)
    expect(said.overTime, 'its words never stand over the time').toBe(false)
  }
  expect(blankAfter.run, `his press leaves no blank the card did not have (before ${blankBefore.run} px, at ${blankAfter.at} px over ${blankAfter.where})`).toBeLessThanOrEqual(Math.max(await controlRow(page), blankBefore.run))
  expect(dead, 'no key that looks live and takes no pointer').toEqual([])
  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(`${SHOTS}/numbers-${names}.json`, JSON.stringify(numbersBelow, null, 2))
})

/**
 * His choice on one card and every OTHER card of the list, their task's file written before its messages had numbers
 * and ids. The write of his choice gives them to every thread of the file, and each box with something to put aside
 * gets its "..." then: its place is kept from the start, so no card he did not press changes its height, none moves,
 * and the list writes no scroll. (2026-12-24: each other decision card grew 20 px half a second after his press.)
 * Each width has a task of its own, so its file has had no write.
 */
for (const { width, n } of [{ width: 1440, n: 0 }, { width: 1280, n: 1 }, { width: 390, n: 2 }]) test(`his choice on one card moves no other card, their messages stored before ids (light, ${KEYS_BELOW}, ${width} px)`, async ({ page, request }) => {
  const owner = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Feed the beds ${width} ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(owner)
  await send(request, 'patch', `/api/tasks/${owner}`, { threads_on: true })
  const keys = ['c', 'd', 'e'].map((x) => `${x}${n}7`)
  const file = `${walnutHomeOfRun}/org/threads/${owner}.json`
  const old = JSON.stringify({ version: 1, taskId: owner, threads: [...keys.map((k) => decisionCard(k)), resultCard(`f${n}7`, 1)] })
  fs.writeFileSync(file, old)
  await expect.poll(() => leadLists(request, tid(keys[2]!)), { timeout: 30_000 }).toBe(true)
  const mine = [...keys, `f${n}7`].map(tid)
  // A phone's Org page opens behind its Menu key: opened wide there, then narrowed.
  const view: View = { width: Math.max(width, 800), height: width < 800 ? 844 : 1000, theme: 'light' }
  await preparePage(page, view, PAGE_FLAGS)
  await openCard(page, view, tid(keys[0]!))
  if (width < view.width) await page.setViewportSize({ width, height: view.height })
  const rail = page.getByTestId('org-rail')
  await resting(page, rail)
  /** The cards of this width's task, as the list has them. */
  const inOrder = await rail.evaluate((el, mine) => Array.from(el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')).map((c) => c.dataset.threadId!).filter((id) => mine.includes(id)), mine)
  expect([...inOrder].sort(), 'the four cards of the task are in the list').toEqual([...mine].sort())
  // The last decision of them is pressed: cards that would grow stand over it.
  const pressedId = [...inOrder].reverse().find((id) => id !== tid(`f${n}7`))!
  const others = inOrder.filter((id) => id !== pressedId)
  const pressed = page.locator(cardSel(pressedId))
  await expect(pressed, 'drawn with its keys below').toHaveClass(/is-keys-below/)
  /** Every card of the list but the pressed one: its top and height, and the last row of each of its boxes. */
  const stand = () => rail.evaluate((el, pressedId) => {
    const px = (v: number) => Math.round(v * 10) / 10
    return Object.fromEntries(Array.from(el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')).filter((c) => c.dataset.threadId !== pressedId).map((c) => {
      const r = c.getBoundingClientRect()
      return [c.dataset.threadId!, { top: px(r.top), height: px(r.height), rows: Array.from(c.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"] > .org-thread-entry-meta')).map((m) => `${m.parentElement!.dataset.kind} ${px(m.getBoundingClientRect().height)}`) }]
    }))
  }, pressedId)
  /** The menu keys of the other cards of this task: those drawn, and the places kept for one. */
  const menus = (id: string) => { const all = page.locator(cardSel(id)).getByTestId('org-thread-box-more'); return { drawn: all.and(page.locator(':not([data-live-room])')), place: all.and(page.locator('[data-live-room]')) } }
  const filed = () => (JSON.parse(fs.readFileSync(file, 'utf8')) as { threads: Array<{ id: string; nextN?: number }> }).threads.filter((t) => t.nextN).length
  // Walnut's own looks over the threads write the file too, which numbers it before his press: put back as it was, and read again.
  await expect(async () => {
    if (filed()) { fs.writeFileSync(file, old); await touchLead(request); await resting(page, rail) }
    expect(filed(), 'no message of the task has a number or an id yet').toBe(0)
  }).toPass({ timeout: 60_000 })

  // By Tab from the first key of another card to past its decision's Reply: the place is no stop.
  const near = page.locator(cardSel(others.find((id) => id !== tid(`f${n}7`))!))
  await near.getByRole('button').first().focus()
  const stops: string[] = []
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const at = await near.evaluate((el) => (el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.testid ?? document.activeElement!.tagName : null))
    if (at === null) break
    stops.push(at)
  }
  expect(stops.length, 'Tab walked the card').toBeGreaterThan(3)
  expect(stops, 'the place of a key is no stop of Tab').not.toContain('org-thread-box-more')
  expect(await near.getByRole('button', { name: /^More for this/ }).count(), 'and no key by name').toBe(0)

  const option = decisionOf(pressed).getByTestId('org-answer-option').first()
  await option.hover()
  await framesDrawn(page, 30)
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/others-${width}-1-before.png` })
  await near.screenshot({ path: `${SHOTS}/others-${width}-1-before-card.png` })
  await option.hover()
  await framesDrawn(page, 4)
  const places = await menus(others[0]!).place.count()
  await watchMoves(page)
  const before = await stand()
  await noteMove(page, 'his press')
  await option.click()
  await expect(decisionOf(pressed), 'the decision he answered greyed in place').toHaveAttribute('data-ack-stay-box', '')
  // The ids came: the store wrote them for every thread of the file, and each other card of it drew its keys.
  await expect.poll(filed, { timeout: 30_000 }).toBe(mine.length)
  for (const id of others) await expect(menus(id).drawn.first(), `the key of another card came (${id})`).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 70)
  const after = await stand()
  const moves = (await movesSeen(page)).split('\n')
  const sinceHisPress = moves.slice(moves.indexOf('WALK his press') + 1)
  const scrolls = sinceHisPress.filter((m) => /^\+\d+ms (scrollTop of|scrollTo |scrollBy |scrollIntoView |SCROLLED )/.test(m))
  await page.screenshot({ path: `${SHOTS}/others-${width}-2-after.png` })
  await near.screenshot({ path: `${SHOTS}/others-${width}-2-after-card.png` })
  const table = Object.keys(before).map((id) => ({ id, mine: mine.includes(id), top: [before[id]!.top, after[id]?.top], height: [before[id]!.height, after[id]?.height], rows: [before[id]!.rows, after[id]?.rows] }))
  console.log(`[others ${width}] places kept on the first other card: ${places}; ${JSON.stringify(table)}\n${sinceHisPress.join('\n')}`)
  fs.writeFileSync(`${SHOTS}/others-${width}.json`, JSON.stringify({ places, table, sinceHisPress }, null, 2))
  for (const c of table) {
    expect.soft(Math.abs((c.height[1] ?? -1e6) - c.height[0]!), `${width} px, a card he did not press keeps its height (${c.id}: ${c.height.join(' to ')} px; its rows ${JSON.stringify(c.rows)})`).toBeLessThanOrEqual(1)
    expect.soft(Math.abs((c.top[1] ?? -1e6) - c.top[0]!), `${width} px, a card he did not press stands where it stood (${c.id}: ${c.top.join(' to ')} px)`).toBeLessThanOrEqual(1)
    expect.soft(c.rows[1], `${width} px, each box's last row as tall as it was (${c.id})`).toEqual(c.rows[0])
  }
  expect.soft(scrolls, `${width} px, nothing wrote a scroll since his press`).toEqual([])
  expect(places, 'the place of a key was kept before the ids came').toBeGreaterThan(0)
})

test(`${STAY_KINDS.choice!.walk}: the option he clicked marked, no blank, no dead key`, async ({ page }) => {
  const id = tid(CHOICE)
  const view: View = { width: 1280, height: 1400, theme: 'light' }
  await preparePage(page, view, PAGE_FLAGS)
  const card = await openCard(page, view, id)
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await readsAbove(card, boxOf(card, mid(CHOICE, 1)))
  const before = (await card.boundingBox())!
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads` && r.ok(), { timeout: 30_000 })
  expect((await noteBoxes(card)).containers, 'the decision\'s field has its controls row drawn').toBeGreaterThan(0)
  await decisionOf(card).getByTestId('org-answer-option').filter({ hasText: 'Leaf compost' }).click()
  await posted
  await greyedWhole(card, boxOf(card, mid(CHOICE, 1)))
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveText(choseWord('Leaf compost'))
  await expect(decisionOf(card).locator('[data-testid="org-answer-option"][data-chosen="true"]'), 'the one he clicked marked').toHaveText(/Leaf compost/)
  await expect(card.getByTestId('thread-stay-said'), 'no words of his for a click').toHaveCount(0)
  await framesDrawn(page, 4)
  await heldWell(page, card, before.height, 'right after his choice')
  const heldBoxes = await boxesLost(card)
  expect(heldBoxes.containersKept, 'the field\'s controls row is still on the page, held').toBeGreaterThan(0)
  expect(heldBoxes.lost, 'parts of the card drawn by their style with no box right after his choice').toEqual([])
  await shot(card, 'choice-after')
})

/**
 * The guard over the other kinds of stay (stay-kinds.ts `walk`): on a card of several boxes, each press
 * greys in place with the card's height to the pixel, no blank taller than one row of small controls,
 * no key that looks live and takes no pointer; its Undo puts the card back as it was (its Acknowledge
 * back, the height as before the press). `held` reads what the kind itself draws after the press.
 */
async function walkKind(page: Page, card: Locator, pressKey: Locator, greyed: Locator, back: Locator, when: string, held?: () => Promise<void>): Promise<void> {
  const name = when.replace(/[^a-z]+/gi, '-').toLowerCase()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await framesDrawn(page, 4)
  const before = (await card.boundingBox())!
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/kind-${name}-before.png` })
  const id = (await card.getAttribute('data-thread-id'))!
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await noteBoxes(card)
  await pressKey.click()
  expect((await answered).status(), `${when}: the server took the press`).toBe(200)
  await expect(greyed, `${when}: greyed in place`).toHaveCount(1)
  await framesDrawn(page, 4)
  await heldWell(page, card, before.height, `${when}, after the press`)
  expect((await boxesLost(card)).lost, `${when}: parts of the card drawn by their style with no box after the press`).toEqual([])
  expect(await labelCovers(card), `${when}: "Acknowledged" lies over no drawn control`).toEqual([])
  if (held) await held()
  await page.screenshot({ path: `${SHOTS}/kind-${name}.png` })
  const undo = card.getByTestId('thread-ack-stay-undo').first()
  const undone = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await noteBoxes(card)
  await undo.click()
  expect((await undone).status(), `${when}: the server took the Undo`).toBe(200)
  await expect(back, `${when}: its Acknowledge back after the Undo`).toBeVisible()
  await expect(card, `${when}: not greyed after the Undo`).not.toHaveAttribute('data-ack-stay', '')
  await expect(card.locator('[data-ack-stay-box]'), `${when}: no box greyed after the Undo`).toHaveCount(0)
  await framesDrawn(page, 4)
  expect((await boxesLost(card)).lost, `${when}: parts of the card drawn by their style with no box after the Undo`).toEqual([])
  const after = (await card.boundingBox())!
  expect(Math.abs(after.height - before.height), `${when}: the card as it was after the Undo`).toBeLessThanOrEqual(1)
}

/** Every drawn element of the card whose box lies over the text box of his held words (each named by its test id, class or text). */
function wordsCovered(said: Locator): Promise<string[]> {
  return said.evaluate((words) => {
    const card = words.closest('[data-testid="org-thread"]')!
    const w = words.getBoundingClientRect()
    const out: string[] = []
    for (const e of Array.from(card.querySelectorAll<HTMLElement>('*'))) {
      if (e.contains(words) || words.contains(e) || getComputedStyle(e).visibility !== 'visible' || e.closest('[aria-hidden="true"]')) continue
      const r = e.getBoundingClientRect()
      const wide = Math.min(r.right, w.right) - Math.max(r.left, w.left)
      if (r.width && r.height && wide > 1 && Math.min(r.bottom, w.bottom) - Math.max(r.top, w.top) > 1) out.push(`${e.dataset.testid ?? (e.className || (e.textContent ?? '').trim().slice(0, 40))}: ${wide.toFixed(1)} of its ${r.width.toFixed(1)} px`)
    }
    return out
  })
}

/** Drawn keys and fields in `card` that its stay label lies over (each named by its test id or its text). */
function labelCovers(card: Locator): Promise<string[]> {
  return card.evaluate((root) => {
    const out: string[] = []
    for (const label of Array.from(root.querySelectorAll('[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]:not([data-testid="thread-ack-stay-slot"] *)'))) {
      const l = label.getBoundingClientRect()
      for (const e of Array.from(root.querySelectorAll<HTMLElement>('button, a[href], input, textarea'))) {
        if (label.contains(e) || getComputedStyle(e).visibility !== 'visible' || e.closest('[aria-hidden="true"]')) continue
        const r = e.getBoundingClientRect()
        if (r.width && r.height && r.left < l.right - 1 && r.right > l.left + 1 && r.top < l.bottom - 1 && r.bottom > l.top + 1) out.push(e.dataset.testid ?? (e.textContent ?? '').trim().slice(0, 40))
      }
    }
    return out
  })
}

/**
 * One box of two greyed: its "Acknowledged" stands over its own Acknowledge in that row (ending where the
 * box's keys ended, inside the key's row), and the card's "Acknowledge n replies", now with one box left,
 * says that one and stays live in its place, never hidden with its room left (2026-12-11: a 57 px blank
 * above the card's answer row; then, drawn off, it still said "Acknowledge 2 replies").
 */
async function oneBoxHeld(card: Locator, box: Locator, keyMid: number): Promise<void> {
  const place = await box.evaluate((el) => {
    const top = el.getBoundingClientRect().top
    const end = el.querySelector('.org-thread-box-end')!.getBoundingClientRect()
    const label = el.querySelector('[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]')!.getBoundingClientRect()
    return { endRight: end.right, labelRight: label.right, labelTop: label.top - top, labelBottom: label.bottom - top }
  })
  expect(Math.abs(place.labelRight - place.endRight), '"Acknowledged" ends where the box\'s keys ended').toBeLessThanOrEqual(1)
  expect(place.labelTop <= keyMid && place.labelBottom >= keyMid, `"Acknowledged" is in the row his Acknowledge had (the key's middle ${keyMid} px down its box, the label ${place.labelTop} to ${place.labelBottom})`).toBe(true)
  const all = card.getByTestId('org-thread-ack-all')
  await expect(all, 'the card\'s Acknowledge all is drawn live in its place').toBeVisible()
  await expect(all).toBeEnabled()
  await expect(all, 'it says the one still unread').toHaveText(ackRepliesLabel(1))
  await expect(card.getByTestId('org-thread-ack-all-off')).toHaveCount(0)
}

/**
 * The card greyed whole by "Acknowledge n replies": "Acknowledged" stands over that key on its line, and
 * the row's reply field and Snooze are drawn greyed in place, never hidden with their room left.
 */
async function ackAllHeld(card: Locator): Promise<void> {
  const place = await card.evaluate((el) => {
    const key = el.querySelector('.org-thread-ack-all')!.getBoundingClientRect()
    const label = el.querySelector('[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]')!.getBoundingClientRect()
    const shown = (s: string) => { const e = el.querySelector(s); return !!e && getComputedStyle(e).visibility === 'visible' }
    return { keyLeft: key.left, keyTop: key.top, keyBottom: key.bottom, labelLeft: label.left, labelMid: label.top + label.height / 2, field: shown(':is([data-testid="org-thread-popped-input"], [data-testid="org-thread-follow-input"])'), snooze: shown('[data-testid="org-thread-snooze"]') }
  })
  expect(Math.abs(place.labelLeft - place.keyLeft), '"Acknowledged" starts where the card\'s key started').toBeLessThanOrEqual(1)
  expect(place.labelMid >= place.keyTop && place.labelMid <= place.keyBottom, '"Acknowledged" is on the line of the card\'s key').toBe(true)
  expect(place.field, 'the reply field is drawn greyed').toBe(true)
  expect(place.snooze, 'Snooze is drawn greyed').toBe(true)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${STAY_KINDS.ackBox!.walk} (${theme}): its "Acknowledged" over its Acknowledge, its menu drawn, the card's Acknowledge all live in its place saying the one left, no blank`, async ({ page }) => {
    const view: View = { width: 1280, height: 1400, theme }
    await preparePage(page, view, PAGE_FLAGS)
    const two = await openCard(page, view, tid(TWO_BOXES), false)
    const firstAck = boxOf(two, mid(TWO_BOXES, 1)).getByTestId('org-thread-entry-ack')
    await expect(firstAck).toBeVisible({ timeout: 30_000 })
    const box = two.locator(`[data-ack-stay-box][data-ack-id="${mid(TWO_BOXES, 1)}"]`)
    // Where the key stands in its box at his press: greyed, the key gives its room in the row to the label (thread-card-boxes.css).
    const keyMid = await firstAck.evaluate((el) => { const k = el.getBoundingClientRect(); return k.top + k.height / 2 - el.closest('[data-testid="org-thread-entry"]')!.getBoundingClientRect().top })
    await walkKind(page, two, firstAck, box, firstAck, `one box ${theme}`, () => oneBoxHeld(two, box, keyMid))
  })
}

test(`${STAY_KINDS.ackAll!.walk}: the card greys in place to the pixel, "Acknowledged" over its key, no dead key, Undo puts it back`, async ({ page }) => {
  const view: View = { width: 1280, height: 1400, theme: 'light' }
  await preparePage(page, view, PAGE_FLAGS)
  const two = await openCard(page, view, tid(TWO_BOXES), false)
  const firstAck = boxOf(two, mid(TWO_BOXES, 1)).getByTestId('org-thread-entry-ack')
  await expect(firstAck).toBeVisible({ timeout: 30_000 })
  // Acknowledge all: the card greys whole.
  await walkKind(page, two, two.getByTestId('org-thread-ack-all'), page.locator(`${cardSel(tid(TWO_BOXES))}[data-ack-stay]`), firstAck, 'Acknowledge all', () => ackAllHeld(two))
})

/**
 * The card greyed whole by its only box's Acknowledge: "Acknowledged" stands in that box's foot where the
 * key he pressed was (ack-stay.ts cardLabelBox), and the card's reply field and Snooze are drawn greyed in
 * place, never hidden with their room left (2026-12-11: a 36 px blank where they were).
 */
async function oneBoxCardHeld(card: Locator, box: Locator): Promise<void> {
  const place = await card.evaluate((el, boxId) => {
    const b = el.querySelector(`[data-ack-id="${boxId}"]`)!
    const end = b.querySelector('.org-thread-box-end')!.getBoundingClientRect()
    const label = el.querySelectorAll('[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]:not([data-testid="thread-ack-stay-slot"] *)')
    const r = label[0]!.getBoundingClientRect()
    const shown = (s: string) => { const e = el.querySelector(s); return !!e && getComputedStyle(e).visibility === 'visible' }
    return { labels: label.length, inBox: b.contains(label[0]!), endRight: end.right, labelRight: r.right, field: shown('[data-testid="org-thread-popped-input"]'), snooze: shown('[data-testid="org-thread-snooze"]') }
  }, (await box.getAttribute('data-ack-id'))!)
  expect(place.labels, 'one "Acknowledged" on the card').toBe(1)
  expect(place.inBox, '"Acknowledged" in the box whose Acknowledge he pressed').toBe(true)
  expect(Math.abs(place.labelRight - place.endRight), '"Acknowledged" ends where the box\'s keys ended').toBeLessThanOrEqual(1)
  expect(place.field, 'the reply field is drawn greyed').toBe(true)
  expect(place.snooze, 'Snooze is drawn greyed').toBe(true)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${STAY_KINDS.ackCard!.walk} (${theme}): the card greys in place to the pixel, "Acknowledged" where the key was, its field and Snooze drawn greyed, Undo puts it back`, async ({ page }) => {
    const view: View = { width: 1280, height: 1400, theme }
    await preparePage(page, view, PAGE_FLAGS)
    // The card's one box: his Acknowledge of the card.
    const one = await openCard(page, view, tid(ONE_BOX), false)
    if (await one.getByTestId('org-thread-folded').count()) await one.getByTestId('org-thread-show').click()
    const box = boxOf(one, mid(ONE_BOX, 1))
    const onlyAck = box.getByTestId('org-thread-entry-ack')
    await expect(onlyAck).toBeVisible({ timeout: 30_000 })
    await walkKind(page, one, onlyAck, page.locator(`${cardSel(tid(ONE_BOX))}[data-ack-stay]`), onlyAck, `the card's Acknowledge ${theme}`, () => oneBoxCardHeld(one, box))
  })
}

/** The line under a field saying whose session his words go to (thread-card-answer.tsx GoesTo): each one drawn and its place in the card. */
const goesToLines = (card: Locator) => card.getByTestId('org-thread-goes-to').evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => {
  const c = el.closest('[data-testid="org-thread"]')!.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  return { top: r.top - c.top, height: r.height, seen: getComputedStyle(el).visibility === 'visible', text: el.textContent }
}))

/** The Threads pane with that line in its middle. */
async function lineShot(card: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await card.getByTestId('org-thread-goes-to').last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(card.page(), 2)
  await card.page().getByTestId('org-rail').screenshot({ path: `${SHOTS}/${name}.png` })
}

/** What is drawn at the end of his long words once they are sent: the key's label off the box's right edge, and his words off its left one. */
const heldEnds = (card: Locator) => card.getByTestId('thread-stay-box').evaluate((box) => {
  const words = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect() }
  const b = box.getBoundingClientRect(), key = box.querySelector('[data-testid="org-sent-whole"]')!, label = words(key.querySelector('.wn-disclosure-label') ?? key)
  return { left: words(box.querySelector('[data-testid="thread-stay-said-words"]')!).left - b.left, right: b.right - label.right, chevron: key.getBoundingClientRect().left - b.left, foot: key.parentElement!.getBoundingClientRect().left - b.left }
})

for (const { width, k } of [{ width: 390, k: 'b9' }, { width: 1280, k: 'ba' }] as const) test(`at ${width} px, a long reply just sent: Show all stands off the box's right edge${width === 390 ? ' as far as his words off its left' : ''}, and on none of his words`, async ({ page, request }) => {
  const file = `${walnutHomeOfRun}/org/threads/${ids.below}.json`
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; taskId: string; threads: unknown[] }
  fs.writeFileSync(file, storedThreads({ ...doc, threads: [...doc.threads, decisionCard(k)] }))
  await expect.poll(() => leadLists(request, tid(k)), { timeout: 30_000 }).toBe(true)
  // A phone's Org page opens behind its Menu key: opened wide there, then narrowed.
  const view: View = { width: Math.max(width, 800), height: 1000, theme: 'light' }
  await preparePage(page, view, PAGE_FLAGS)
  const card = await openCard(page, view, tid(k))
  await page.setViewportSize({ width, height: view.height })
  await resting(page, page.getByTestId('org-rail'))
  await card.getByTestId('org-thread-follow-input').click()
  await page.keyboard.type(TYPED, { delay: 2 })
  await card.getByTestId('org-thread-follow-send').click()
  await expect(card.getByTestId('org-sent-whole')).toBeVisible()
  await framesDrawn(page, 4)
  await card.getByTestId('thread-stay-box').screenshot({ path: `${SHOTS}/show-all-${width}.png` })
  const ends = await heldEnds(card)
  expect(await wordsCovered(card.getByTestId('thread-stay-said')), 'nothing lies over his words').toEqual([])
  expect(ends.chevron, `its chevron whole (${JSON.stringify(ends)})`).toBeGreaterThanOrEqual(ends.foot - 0.5)
  // A desktop field's two 28 px keys leave the key only their own room: there it stands inside the edge.
  expect(ends.right, `off the right edge (${JSON.stringify(ends)})`).toBeGreaterThanOrEqual(width === 390 ? ends.left - 1 : 2)
})

for (const { width, k } of WIDTHS) {
  test(`at ${width} px, a card of a task with a long name: the line saying where his words go keeps its place, and the card its height, when his reply greys the card`, async ({ page, request }) => {
    const file = `${walnutHomeOfRun}/org/threads/${ids.below}.json`
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; taskId: string; threads: unknown[] }
    fs.writeFileSync(file, storedThreads({ ...doc, threads: [...doc.threads, decisionCard(k)] }))
    await expect.poll(() => leadLists(request, tid(k)), { timeout: 30_000 }).toBe(true)
    await send(request, 'patch', `/api/tasks/${ids.below}`, { title: BELOW_LONG })
    try {
      // A phone's Org page opens behind its Menu key: opened wide there, then narrowed.
      const view: View = { width: Math.max(width, 800), height: 1000, theme: 'light' }
      await preparePage(page, view, PAGE_FLAGS)
      const card = await openCard(page, view, tid(k))
      await page.setViewportSize({ width, height: view.height })
      await resting(page, page.getByTestId('org-rail'))
      await readsAbove(card, boxOf(card, mid(k, 1)))
      const input = card.getByTestId('org-thread-follow-input')
      await input.click()
      await page.keyboard.type(TYPED_LINE, { delay: 2 })
      await framesDrawn(page, 4)
      const height = (await card.boundingBox())!.height
      const lines = await goesToLines(card)
      expect(lines.map((l) => l.text), 'the line under his field').toEqual([`Goes to ${BELOW_LONG}`])
      expect(lines.every((l) => l.seen), 'it is drawn').toBe(true)
      await lineShot(card, `long-name-${width}-1-before`)
      await card.getByTestId('org-thread-follow-send').click()
      await greyedWhole(card, boxOf(card, mid(k, 1)))
      await framesDrawn(page, 4)
      await lineShot(card, `long-name-${width}-2-after-reply`)
      const after = await goesToLines(card)
      expect(after.map((l) => [l.text, l.seen]), 'the same line, drawn on the greyed card').toEqual(lines.map((l) => [l.text, true]))
      for (const [i, l] of after.entries()) {
        expect(Math.abs(l.top - lines[i]!.top), `the line keeps its place (${lines[i]!.top} px, now ${l.top} px)`).toBeLessThanOrEqual(1)
        expect(Math.abs(l.height - lines[i]!.height), 'the line keeps its height').toBeLessThanOrEqual(1)
      }
      const now = (await card.boundingBox())!.height
      expect(Math.abs(now - height), `the card's height as at his press (${height} px, now ${now} px)`).toBeLessThanOrEqual(1)
    } finally {
      await send(request, 'patch', `/api/tasks/${ids.below}`, { title: BELOW })
    }
  })
}
