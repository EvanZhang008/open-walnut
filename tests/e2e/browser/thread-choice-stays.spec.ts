/**
 * His choice on a decision box ends the way his Acknowledge does (experiment threads_ack_stays;
 * web/src/components/org/useAckStay.tsx `leave`, ack-stay.ts stayChose): nothing moves, the card he
 * acted on greys in place at once, says what he chose where the choices were, keeps its place and
 * its height for the stay, and leaves only at the stay's end. Before, his click took the card away
 * in the frame of his action (threads_leave_at_once) and the close motion played it out.
 *
 * On the Org page's rail of a lead, on an invented garden card: a thread of the lead's own waiting on
 * his decision (two choices, the first recommended), one earlier exchange of his read. Only the
 * switches the walk needs are pinned on the page, each one production has on; the shared fixture
 * server holds only the flags its reads need, inside the test. Every wait is for an end value.
 * Never production.
 *
 * The same on the cards of a task below the lead (threads_pop_up) and on a card of the lead's own
 * with another box still waiting for him: after his choice or his typed answer, with the server's write
 * landed, the card's top and height are read on every frame for two seconds and once more after the
 * page's next read of the list: nothing leaves the card, nothing new is drawn on it, and its height is
 * the one it had at his press to the pixel: a press only greys the card.
 *
 * A press greys its own part alone (2026-12-24; useAckStay.tsx hold, ack-stay.ts elseWaits, stay-seen.ts):
 * the card greys whole, every box of it, only when nothing else on it waits for him. While another answer
 * (or the opening post) is unread, his choice greys the decision's box alone, says there what he chose, and
 * reads that box alone: every other box keeps its place and its Acknowledge, unread on the server too, the
 * card's header keeps the word it had until he read the last of them, and past the stay the card is still
 * his to read. Before (2026-12-11), his choice read and greyed every box his card showed.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, boxOf, cardSel, endTimer, framesOfCard, heldPlace, preparePage, press, resting, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { CHOSE_WORD, REPLIED_WORD, choseWord } from '../../../web/src/components/org/stay-words'
import { storedThreads } from '../../helpers/numbered-threads'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Herb garden ${STAMP}`
const V: View = { width: 1280, height: 900, theme: 'light' }
/** Tall enough that a card with two long answers fits the rail whole, so no scroll moves it. */
const TALL: View = { ...V, height: 1600 }
const STILLS = process.env.CHOICE_STILLS ?? 'test-results/choice-stays'
/** The page's switches the walk reads, each one production has on (at most eight). */
const PAGE_FLAGS = ['threads_ack_stays', 'threads_card_boxes', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_leave_at_once', 'threads_close_motion']
/** What the server's reads of these cards need. */
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_card', 'threads_one_matter', 'threads_pop_up', 'threads_ack_stays']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', below: '' }
const tid = (k: string) => `th-d7${k}`.padEnd(15, '0')
const mid = (k: string, i: number) => `tm-d7${k}${i}`.padEnd(15, '0')
const FILLER = 'a1'
const DECIDE = 'c1'
const FIRST = 'Plant the basil now'
/** Cards of the task below: one decision box (an option, or words typed), three unread answers above it, his question it answers. */
const B_ONE = 'b1'
const B_TYPED = 'b2'
const B_THREE = 'b3'
const B_ASKED = 'b4'
/** The lead's own card with another answer still unread on it. */
const OWN_TWO = 'e1'
const TYPED = 'Sow them under the cloche'
/** A card of another task below with an answer his choice leaves unread (freshCard, readsBoxOnly). */
const B_FRESH = 'f1'
/** The same with two such answers: the header's word after his choice, then after each box read. */
const B_FRESH_TWO = 'f2'

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
test.use({ viewport: { width: V.width, height: V.height } })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Weed the paths ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const filler = {
    id: tid(FILLER), title: `Mint pots ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(30),
    messages: [{ id: mid(FILLER, 1), at: at(40), text: 'Are the mint pots watered?', via: 'chat', readsNothing: true, answer: { text: 'Watered this morning.', at: at(30) } }],
  }
  const asked = at(10)
  const decide = {
    id: tid(DECIDE), title: `When to plant the basil ${STAMP}`, titled: true, state: 'needs', createdAt: at(120), updatedAt: asked,
    ask: 'Plant the basil now, or wait for warmer nights?', reply: 'The nights are at 9 degrees; basil likes 12 or more. The seedlings are ready either way.', replyAt: asked, replyIs: 'reply', needsAt: asked,
    options: [{ id: 'o-now', label: FIRST, recommended: true }, { id: 'o-wait', label: 'Wait two weeks' }],
    known: { through: mid(DECIDE, 1), at: at(20) },
    // His earlier question, answered and read: the box he acknowledged.
    messages: [{ id: mid(DECIDE, 1), at: at(40), text: 'Are the basil seedlings hardened off?', via: 'chat', readsNothing: true, readAt: at(20), answer: { text: 'Yes, a week on the porch.', at: at(30), part: true } }],
  }
  // The lead's own card: the answer to his first question unread, the decision in the Request of his second. The first keeps its Acknowledge.
  const ownTwo = {
    ...asks(OWN_TWO, `Where the squash goes ${STAMP}`, 'Squash in the far bed, or along the fence?', ['The far bed', 'Along the fence']),
    messages: [
      { id: mid(OWN_TWO, 1), at: at(40), text: 'Is the far bed dug?', via: 'chat', readsNothing: true, answer: { text: 'Dug and manured.', at: at(30), part: true } },
      { id: mid(OWN_TWO, 2), at: at(15), text: 'How much sun does the fence get?', via: 'chat', readsNothing: true, readAt: at(11), answer: { text: 'Six hours in high summer.', at: at(12), part: true } },
    ],
  }
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, storedThreads({ version: 1, taskId: ids.lead, threads: [filler, decide, ownTwo] }))
  // A task below the lead, its cards waiting on his decision: listed on the lead's rail (thread-popup.ts).
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sow the beans ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  await send(request, 'patch', `/api/tasks/${ids.below}`, { threads_on: true })
  // An earlier exchange read through the known mark alone (no read time on it): no box waits for him.
  const readOnce = (k: string) => ({ messages: [{ id: mid(k, 1), at: at(40), text: 'Are the bean poles up?', via: 'chat', readsNothing: true, answer: { text: 'Up along the north row.', at: at(30), part: true } }], known: { through: mid(k, 1), at: at(20) } })
  const below = [
    { ...asks(B_ONE, `Bean variety ${STAMP}`, 'Runner beans or French beans this year?', ['Runner beans', 'French beans']), ...readOnce(B_ONE) },
    { ...asks(B_TYPED, `Bean sowing ${STAMP}`, 'Sow the beans in pots first, or straight in the ground?', ['In pots first', 'Straight in the ground']), ...readOnce(B_TYPED) },
    { ...asks(B_THREE, `Bean supports ${STAMP}`, 'Canes or netting for the beans?', ['Canes', 'Netting']),
      messages: ['Are the canes dry?', 'Is the netting long enough?', 'Which is cheaper?'].map((q, i) => ({ id: mid(B_THREE, i + 1), at: at(30 - i), text: q, via: 'chat', readsNothing: true, answer: { text: `Answer ${i + 1}: checked in the shed.`, at: at(20 - i), part: true } })) },
    // His question the decision answers: his bubble leads the decision box.
    { ...asks(B_ASKED, `Bean spacing ${STAMP}`, 'Space them a hand apart or two?', ['One hand', 'Two hands']),
      messages: [{ id: mid(B_ASKED, 1), at: at(15), text: 'How far apart do the beans go?', via: 'chat', readsNothing: true }] },
  ]
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.below}.json`, storedThreads({ version: 1, taskId: ids.below, threads: below }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${ids.below}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.length ?? 0, { timeout: 30_000 }).toBe(below.length)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  // The walks of a card with nothing else unread hold threads_choice_reads_box off (a card with something
  // unread turns it on, as production has it: readsBoxOnly). Held off by name: another spec holding every_experiment on the shared fixture server turns on every switch never set
  // alone, and his Undo then wrote an unack (CI, 2026-12-10: "no write for a press the server read nothing of").
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { ...Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])), threads_choice_reads_box: false })
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

/**
 * This walk's server holds threads_choice_reads_box on (and `more`): his choice reads the decision's own
 * box alone, so every other box is unread after it by rule. With it off his choice reads every answer
 * his card had drawn (threads-model.ts recordReaction).
 */
async function readsBoxOnly(request: import('@playwright/test').APIRequestContext, more: readonly string[] = []): Promise<void> {
  await releaseServer?.(request)
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, Object.fromEntries([...SERVER_FLAGS, 'threads_choice_reads_box', ...more].map((f) => [f, true])))
}

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** A thread waiting on his decision, asked ten minutes ago, its first choice recommended. */
function asks(k: string, title: string, ask: string, labels: [string, string]) {
  const asked = at(10)
  return {
    id: tid(k), title, titled: true, state: 'needs', createdAt: at(120), updatedAt: asked, ask, reply: 'Both work in this soil; the beds are ready.', replyAt: asked, replyIs: 'reply', needsAt: asked,
    options: labels.map((label, i) => ({ id: `o-${k}${i}`, label, ...(i === 0 ? { recommended: true } : {}) })),
  }
}

type Row = { id: string; state: string; messages?: Array<{ text?: string }> }
async function rowOf(request: import('@playwright/test').APIRequestContext, id: string, node = ids.lead): Promise<Row | undefined> {
  return (((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Row[] }).threads ?? []).find((t) => t.id === id)
}

/** The card's box on the page (top and height), rounded to a tenth of a pixel. */
async function boxOfCard(card: Locator): Promise<{ top: number; height: number } | null> {
  const b = await card.boundingBox()
  return b ? { top: b.y, height: b.height } : null
}

/** The lead's Threads on the Org page, its first card drawn, resting (thread-leave-stay-helpers.ts openLead, with no groups). */
async function openLeadThreads(page: Page, firstCard: string): Promise<void> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(cardSel(firstCard))).toBeVisible({ timeout: 30_000 })
  await resting(page, page.getByTestId('org-rail'))
}

async function still(page: Page, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: 0, y: 0, width: V.width, height: V.height } })
}

test('his choice on a decision box greys the card in place, says what he chose, keeps its place and height, and leaves at the stay\'s end', async ({ page, request }) => {
  const id = tid(DECIDE)
  await expect.poll(async () => (await rowOf(request, id))?.state ?? '', { timeout: 30_000 }).toBe('needs')
  await preparePage(page, V, PAGE_FLAGS)
  await openLeadThreads(page, tid(FILLER))
  const card = page.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const decision = card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
  const option = decision.getByTestId('org-answer-option').filter({ hasText: FIRST })
  await expect(option).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 6)
  const before = (await boxOfCard(card))!
  await still(page, '1-before-click')
  await option.click()
  // The server filed his choice: the thread is no longer waiting on him.
  await expect.poll(async () => (await rowOf(request, id))?.state ?? '', { timeout: 30_000 }).not.toBe('needs')
  const checks: Array<[string, () => Promise<void>]> = [
    ['one frame', () => framesDrawn(page, 1)],
    ['500 ms', () => page.waitForTimeout(500)],
    ['2 s', () => page.waitForTimeout(1500)],
  ]
  for (const [when, wait] of checks) {
    await wait()
    await expect(card, `${when} after the server answered: still drawn`).toHaveCount(1)
    await expect(card, `${when}: greyed in place`).toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('thread-ack-stay-label').first(), `${when}: says what he chose`).toHaveText(choseWord(FIRST))
    const now = (await boxOfCard(card))!
    expect(Math.abs(now.top - before.top), `${when}: its top as at his click`).toBeLessThanOrEqual(1)
    expect(Math.abs(now.height - before.height), `${when}: its height as at his click`).toBeLessThanOrEqual(1)
    if (when === 'one frame') await still(page, '2-right-after')
    if (when === '2 s') await still(page, '3-at-2s')
  }
  expect(await endTimer(page)).toBeGreaterThan(0)
  // At the stay's end it leaves its place as an acknowledged card does: no card of it greyed is left.
  await expect(page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"][data-ack-stay]`), 'its greyed card gone at the stay\'s end').toHaveCount(0, { timeout: 15_000 })
})

/** A still of `card` alone (the rail is narrower than 1280 px). */
async function stillOf(card: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await card.screenshot({ path: `${STILLS}/${name}.png` })
}


/**
 * The whole card greyed by his choice (`chosen`: the option he clicked) or reply: every box of it greyed
 * with the card, none with a live Acknowledge, its options as optionsGreyed has them.
 */
async function greyedWhole(card: Locator, decision: Locator, chosen?: string): Promise<void> {
  await expect(card, 'greyed whole').toHaveAttribute('data-ack-stay', '')
  await expect(card.locator('[data-ack-stay-box]'), 'no box greyed on its own').toHaveCount(0)
  const acks = card.getByTestId('org-thread-entry-ack')
  for (let i = 0; i < await acks.count(); i++) await expect(acks.nth(i), `no live Acknowledge (${i + 1})`).not.toBeVisible()
  await optionsGreyed(decision, chosen)
}

/**
 * The decision's box alone greyed by his choice of `chosen`, saying so with no Undo, while each box of
 * `unread` is as it was: drawn, not greyed, its own Acknowledge live. The card is not greyed, and its
 * header keeps the word it had at his press (`head`). `readWith`: the boxes that stood before the decision in its Request, which his
 * choice reads: greyed with it, none with a live Acknowledge.
 */
async function greyedAlone(card: Locator, decision: Locator, chosen: string, unread: readonly string[], head: string, readWith: readonly string[] = []): Promise<void> {
  await expect(decision, 'the decision\'s box greyed in place').toHaveAttribute('data-ack-stay-box', '')
  await expect(card, 'never the card whole while something on it is unread').not.toHaveAttribute('data-ack-stay', '')
  for (const id of readWith) {
    const box = card.locator(`[data-testid="org-thread-entry"][data-ack-id="${id}"][data-ack-stay-box]`)
    await expect(box, `${id} read with the decision: greyed`).toHaveCount(1)
    await expect(box.getByTestId('org-thread-entry-ack'), `${id} has no live Acknowledge`).not.toBeVisible()
  }
  await expect(card.locator('[data-ack-stay-box]'), 'no other box greys').toHaveCount(1 + readWith.length)
  // What he chose is said on the decision, and an answer read with it says that it is.
  await expect(card.getByTestId('thread-ack-stay-label'), 'said once on each').toHaveCount(1 + readWith.length)
  await expect(decision.getByTestId('thread-ack-stay-label'), 'what he chose').toHaveText(choseWord(chosen))
  await expect(card.getByTestId('thread-ack-stay-undo'), 'no Undo on his choice').toHaveCount(0)
  for (const id of unread) {
    await expect(boxOf(card, id), `${id} still drawn, not greyed`).toHaveCount(1)
    await expect(boxOf(card, id).getByTestId('org-thread-entry-ack'), `${id} keeps its Acknowledge`).toBeVisible()
    await expect(boxOf(card, id).getByTestId('org-thread-entry-ack'), `${id} keeps its Acknowledge live`).toBeEnabled()
  }
  await expect(card.getByTestId('org-thread-state').first(), 'the header keeps its word').toHaveText(head)
  await expect(card.getByTestId('org-thread-write-failed'), 'no refusal said on it').toHaveCount(0)
  await optionsGreyed(decision, chosen)
}

/** The options of an answered decision: drawn greyed, out of the keyboard's way, the one he clicked marked and no other. */
async function optionsGreyed(decision: Locator, chosen?: string): Promise<void> {
  const options = decision.getByTestId('org-answer-option')
  expect(await options.count(), 'its options drawn').toBeGreaterThan(0)
  for (let i = 0; i < await options.count(); i++) {
    await expect(options.nth(i), `option ${i + 1} drawn`).toBeVisible()
    await expect(options.nth(i), `option ${i + 1} out of the keyboard's way`).toHaveAttribute('aria-disabled', 'true')
  }
  const marked = decision.locator('[data-testid="org-answer-option"][data-chosen="true"]')
  if (chosen) await expect(marked, 'the one he clicked marked, alone').toHaveText(chosen)
  else await expect(marked, 'none marked after typed words').toHaveCount(0)
}

/** Each box drawn on the card, in order: which it is, and its top to the pixel. */
const topsOfBoxes = (card: Locator) => card.getByTestId('org-thread-entry').evaluateAll((els) => els.map((el) => `${(el as HTMLElement).dataset.entry ?? ''} at ${Math.round(el.getBoundingClientRect().top)}`))

type Act = { kind: 'option'; label: string } | { kind: 'typed'; words: string }

/**
 * His choice (or typed answer) on the decision of card `k` (of the task below when `node` is it):
 * the card's place read before, then on every frame for two seconds once the server filed it, then
 * after the page's next read of the list; each box of the card stands where it stood too. Returns the
 * card, its decision box, and the word its header had at his press.
 */
async function chooseAndHold(page: Page, request: import('@playwright/test').APIRequestContext, k: string, act: Act, node: string, stills?: string, view: View = V, flags: readonly string[] = PAGE_FLAGS): Promise<{ card: Locator; decision: Locator; before: { top: number; height: number }; head: string }> {
  const id = tid(k)
  await expect.poll(async () => (await rowOf(request, id, node))?.state ?? '', { timeout: 30_000 }).toBe('needs')
  await preparePage(page, view, flags)
  await openLeadThreads(page, tid(FILLER))
  const sel = cardSel(id)
  const card = page.locator(sel)
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const decision = card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
  await expect(decision).toBeVisible({ timeout: 30_000 })
  if (act.kind === 'typed') {
    await decision.getByTestId('org-thread-follow-input').click()
    await page.keyboard.type(act.words, { delay: 10 })
  }
  await framesDrawn(page, 6)
  const before = (await boxOfCard(card))!
  const tops = await topsOfBoxes(card)
  const head = (await card.getByTestId('org-thread-state').first().innerText()).trim()
  if (stills) await still(page, `${stills}-before`)
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/api/v1/tasks/${ids.lead}/threads` && r.ok(), { timeout: 60_000 })
  if (act.kind === 'option') await decision.getByTestId('org-answer-option').filter({ hasText: act.label }).click()
  else await decision.getByTestId('org-thread-follow-send').click()
  // The server filed it: the thread waits on him no more.
  await expect.poll(async () => (await rowOf(request, id, node))?.state ?? '', { timeout: 30_000 }).not.toBe('needs')
  heldPlace('two seconds after the server filed it', before, await framesOfCard(page, sel), 0)
  if (stills) await still(page, `${stills}-after-2s`)
  await read
  heldPlace('after the page read the list again', before, await framesOfCard(page, sel, 500))
  expect(await topsOfBoxes(card), 'every box of it where it stood').toEqual(tops)
  await expect(card.getByTestId('org-thread-popped-sent'), 'no Sent line drawn on it').toHaveCount(0)
  return { card, decision, before, head }
}

test('his choice on a card of a task below greys it whole in place, and nothing on it moves through the server\'s write and the next read', async ({ page, request }) => {
  const { card, decision } = await chooseAndHold(page, request, B_ONE, { kind: 'option', label: 'Runner beans' }, ids.below, 'below-1')
  await greyedWhole(card, decision, 'Runner beans')
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveText(choseWord('Runner beans'))
  // Drawn as at his press, its state word says what the stay says, never that it needs him.
  await expect(card.getByTestId('org-thread-state').first()).toHaveText(CHOSE_WORD)
})

test('his answer typed in the decision field of a card of a task below greys it whole in place, saying Replied', async ({ page, request }) => {
  const { card, decision } = await chooseAndHold(page, request, B_TYPED, { kind: 'typed', words: TYPED }, ids.below, 'below-2')
  await greyedWhole(card, decision)
  await expect(card.getByTestId('thread-stay-said'), 'his words in the field as he left it').toHaveText(TYPED)
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
  // Its state word says so in the box "Needs you" had: the card's height held to 0 px above.
  await expect(card.getByTestId('org-thread-state').first()).toHaveText(REPLIED_WORD)
})

test('on a card of a task below with three unread answers, his choice greys the decision and the answer before it in its Request: the two of other Requests keep their Acknowledge', async ({ page, request }) => {
  await readsBoxOnly(request)
  const others = [1, 2].map((i) => mid(B_THREE, i)), its = mid(B_THREE, 3)
  const { card, decision, head } = await chooseAndHold(page, request, B_THREE, { kind: 'option', label: 'Canes' }, ids.below, 'below-3')
  await greyedAlone(card, decision, 'Canes', others, head, [its])
  // The decision was asked in the Request of his last question, so his choice reads that answer (request-replied.ts); the others are Requests of their own.
  expect(await readAtOf(request, ids.below, tid(B_THREE), its), `${its} read on the server`).toBeTruthy()
  for (const m of others) expect(await readAtOf(request, ids.below, tid(B_THREE), m), `${m} unread on the server`).toBeUndefined()
})

test('on a card of a task below whose decision answers his question, nothing new is drawn on it after his choice', async ({ page, request }) => {
  const { card } = await chooseAndHold(page, request, B_ASKED, { kind: 'option', label: 'One hand' }, ids.below)
  await expect(card).toHaveAttribute('data-ack-stay', '')
})

test('on a card of the lead\'s own with another unread answer, his choice greys the decision alone, and that answer stays unread with its Acknowledge', async ({ page, request }) => {
  await readsBoxOnly(request)
  const { card, decision, head } = await chooseAndHold(page, request, OWN_TWO, { kind: 'option', label: 'The far bed' }, ids.lead)
  await greyedAlone(card, decision, 'The far bed', [mid(OWN_TWO, 1)], head)
  expect(await readAtOf(request, ids.lead, tid(OWN_TWO), mid(OWN_TWO, 1)), 'his choice read nothing of another Request').toBeUndefined()
  await stillOf(card, 'own-two-decision-greyed')
})

/** A task below of its own with card `k`, its answers unread, each a box of its own; a walk on it holds readsBoxOnly so his choice leaves them unread. */
async function freshCard(request: import('@playwright/test').APIRequestContext, k: string, title: string, questions: string[]): Promise<string> {
  const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${title} ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(node)
  await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true })
  const long = 'The fence bed gets sun from nine until three, and the soil there drains well after rain. '.repeat(7).trim()
  const card = {
    ...asks(k, `Squash place ${STAMP}`, 'Squash in the fence bed, or by the shed?', ['The fence bed', 'By the shed']),
    // Each its own words and time, so each is a box of its own with its own Acknowledge.
    messages: questions.map((q, i) => ({ id: mid(k, i + 1), at: at(questions.length - i), text: q, via: 'chat', readsNothing: true, answer: { text: i ? `Answer ${i + 1}: ${long}` : long, at: new Date(Date.now() - (questions.length - 1 - i) * 1000).toISOString(), part: true } })),
  }
  fs.writeFileSync(`${walnutHomeOfRun}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [card] }))
  return node
}

/** When the server holds answer `msg` of thread `id` on task `node` read, or undefined while unread. */
async function readAtOf(request: import('@playwright/test').APIRequestContext, node: string, id: string, msg: string): Promise<string | undefined> {
  const stored = (((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string; messages: Array<{ id: string; readAt?: string }> }> }).threads ?? []).find((t) => t.id === id)
  return stored?.messages.find((m) => m.id === msg)?.readAt
}

test('after his choice the card\'s header keeps its word while an answer is unread, and says the stay\'s word once he read the last', async ({ page, request }) => {
  await readsBoxOnly(request)
  const node = await freshCard(request, B_FRESH_TWO, 'Squash rows', ['How much sun does the fence bed get?', 'Does the shed bed drain?'])
  const id = tid(B_FRESH_TWO)
  const [one, two] = [mid(B_FRESH_TWO, 1), mid(B_FRESH_TWO, 2)]
  const { card, decision, before, head } = await chooseAndHold(page, request, B_FRESH_TWO, { kind: 'option', label: 'The fence bed' }, node, undefined, TALL)
  await greyedAlone(card, decision, 'The fence bed', [one, two], head)
  for (const m of [one, two]) expect(await readAtOf(request, node, id, m), `${m} unread after his choice`).toBeUndefined()
  await stillOf(card, 'stateword-1-two-unread')
  const word = card.getByTestId('org-thread-state').first()
  expect(head, 'the header asks him, before and after his choice').not.toBe(CHOSE_WORD)
  expect(await press(page, boxOf(card, one).getByTestId('org-thread-entry-ack'), id), 'the server took his first Acknowledge').toBe(200)
  await expect(boxOf(card, one), 'the first answer greys').toHaveCount(0)
  await expect(word, 'one answer still unread: the header\'s own word').toHaveText(head)
  await expect(boxOf(card, two).getByTestId('org-thread-entry-ack'), 'and its Acknowledge').toBeVisible()
  heldPlace('two seconds after the first answer read', before, await framesOfCard(page, cardSel(id)))
  expect(await press(page, boxOf(card, two).getByTestId('org-thread-entry-ack'), id), 'the server took his second Acknowledge').toBe(200)
  await expect(word, 'nothing on it waits: the stay\'s word').toHaveText(CHOSE_WORD)
  heldPlace('two seconds after the last answer read', before, await framesOfCard(page, cardSel(id)))
  for (const m of [one, two]) expect(await readAtOf(request, node, id, m), `${m} read by its own Acknowledge`).toBeDefined()
  await stillOf(card, 'stateword-2-none-unread')
})

test('after his choice the one other answer, longer than the decision, stays unread with its Acknowledge, and no box offers an Undo', async ({ page, request }) => {
  await readsBoxOnly(request)
  const node = await freshCard(request, B_FRESH, 'Squash beds', ['How much sun does the fence bed get?'])
  const id = tid(B_FRESH)
  const { card, decision, head } = await chooseAndHold(page, request, B_FRESH, { kind: 'option', label: 'The fence bed' }, node)
  await greyedAlone(card, decision, 'The fence bed', [mid(B_FRESH, 1)], head)
  expect(await readAtOf(request, node, id, mid(B_FRESH, 1)), 'the other answer unread on the server').toBeUndefined()
  await still(page, 'fresh-decision-greyed')
})

/**
 * His choice reads the decision's own box alone (threads_choice_reads_box, core/org/choice-reads.ts): on a
 * card of a task below holding two answers to questions he asked from its card, not read, beside the
 * decision, after his choice the server holds both unread, and past the stay (the page's clock moved,
 * never a real wait) the card is still drawn, nothing on it greyed, each answer with its Acknowledge.
 * Before (2026-12-11), his choice read both and the card left with the stay.
 */
test('after his choice and past the stay, the card\'s other unread answers are still there with their Acknowledge', async ({ page, request }) => {
  await readsBoxOnly(request)
  const k = 'd1'
  const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pea rows ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(node)
  await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true })
  const thread = {
    ...asks(k, `Pea supports ${STAMP}`, 'Netting or pea sticks for the peas?', ['Netting', 'Pea sticks']),
    // Both asked from its card before either answer came: each answer is unread, its own box.
    messages: [
      { id: mid(k, 1), at: at(30), text: 'How high do they climb?', via: 'follow-up', answer: { text: 'About five feet by midsummer.', at: at(20), part: true } },
      { id: mid(k, 2), at: at(28), text: 'Do they need tying in?', via: 'follow-up', answer: { text: 'No, their tendrils hold on by themselves.', at: at(18), part: true } },
    ],
  }
  fs.writeFileSync(`${walnutHomeOfRun}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [thread] }))
  const both = [mid(k, 1), mid(k, 2)]
  const { card, decision, head } = await chooseAndHold(page, request, k, { kind: 'option', label: 'Netting' }, node, undefined, TALL)
  await greyedAlone(card, decision, 'Netting', both, head)
  // On the server: his choice filed, neither answer read by it.
  const stored = (((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string; messages: Array<{ id: string; readAt?: string; chose?: boolean }> }> }).threads ?? []).find((t) => t.id === tid(k))
  expect(stored?.messages.filter((x) => both.includes(x.id) && !x.readAt).map((x) => x.id), 'both answers unread on the server').toEqual(both)
  expect(stored?.messages.some((m) => m.chose), 'his choice filed').toBe(true)
  expect(await endTimer(page)).toBeGreaterThan(0)
  await expect(card.locator('[data-ack-stay-box]'), 'the stay ended').toHaveCount(0, { timeout: 15_000 })
  await expect(card, 'the card is still drawn').toHaveCount(1)
  for (const m of both) await expect(boxOf(card, m).getByTestId('org-thread-entry-ack'), `${m} keeps its Acknowledge past the stay`).toBeVisible()
  await stillOf(card, 'past-the-stay-two-unread')
})

/**
 * Where the card is after the stay (threads_choice_reads_box, core/org/thread-view.ts choiceLeftUnread):
 * on a card of a task below whose only box besides the decision is the node's opening post, his choice
 * reads the decision alone. Past the stay (the page's clock moved) the card is under Needs you with the
 * post and its Acknowledge, though the thread now says working. Before (2026-12-11), his choice read the
 * post with it and the card left his list with the post never read. The groups are drawn with the Brief
 * off (brief_off); the page's switches are the eight this walk reads.
 */
test('after his choice and past the stay, a card whose opening post is unread is under Needs you with the post\'s Acknowledge', async ({ page, request }) => {
  await readsBoxOnly(request, ['threads_card_boxes', 'brief_off'])
  const k = 'c7'
  const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Leek rows ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(node)
  await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true })
  const thread = {
    ...asks(k, `Leek spacing ${STAMP}`, 'Leeks a hand apart, or two?', ['One hand', 'Two hands']),
    opener: { text: 'The leek seedlings are pencil thick and ready to go out.', at: at(60), from: 'node' },
    messages: [],
  }
  fs.writeFileSync(`${walnutHomeOfRun}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [thread] }))
  const flags = ['threads_ack_stays', 'threads_card_boxes', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_choice_reads_box']
  const { card, decision, head } = await chooseAndHold(page, request, k, { kind: 'option', label: 'Two hands' }, node, undefined, TALL, flags)
  await greyedAlone(card, decision, 'Two hands', ['opener'], head)
  const stored = (((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string; state: string; entriesRead?: Record<string, string> }> }).threads ?? []).find((t) => t.id === tid(k))
  expect(stored?.state, 'the thread says working').toBe('working')
  expect(stored?.entriesRead?.opener, 'the opening post unread on the server').toBeUndefined()
  expect(await endTimer(page)).toBeGreaterThan(0)
  await expect(card.locator('[data-ack-stay-box]'), 'the stay ended').toHaveCount(0, { timeout: 15_000 })
  const listed = page.locator(cardSel(tid(k), `${RAIL} [data-testid="org-thread-group"][data-group="needs"]`))
  await expect(listed, 'under Needs you past the stay').toHaveCount(1, { timeout: 15_000 })
  await expect(boxOf(listed, 'opener'), 'the opening post drawn').toContainText('pencil thick')
  await expect(boxOf(listed, 'opener').getByTestId('org-thread-entry-ack'), 'with its own Acknowledge').toBeVisible()
  await stillOf(listed, 'past-the-stay-post-unread')
})
