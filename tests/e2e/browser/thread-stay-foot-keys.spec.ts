/**
 * A greyed card's stay row ("Acknowledged", Undo, Clear all: web/src/components/org/stay-label.tsx) covers none
 * of the foot's own keys, and the card keeps its height, on every surface that greys a card with keys of its
 * own: the row stands over the keys the grey turns off, their room kept (web/src/styles/thread-ack-stay.css),
 * never in a new line of the foot (QA on the deployed build, 2026-12-16: on the Threads list, after
 * "Acknowledge 2 replies", Clear all covered Snooze, 47x27 px at 1440, and Snooze and Watch at 390; his rule,
 * 2026-12-08: a card does not jump on a press). Each card is read live at 1440, 800 and 390 px, light and
 * dark, then greyed once with a real click and read again at each: no two keys drawn on the card overlap
 * (thread-leave-stay-helpers.ts keyClashes, every key the card draws, so a new key or row is read too) and
 * its height is the live one there, so a fix for one rule cannot break the other.
 * Surfaces: the Threads list (a card greyed by "Acknowledge 2 replies", and a card of one box greyed by its
 * box's Acknowledge), the card of a task below on that list (PoppedThreadCard.tsx), and the new Threads
 * screen (threads_request_view: a request's "Acknowledge 2 replies" foot and a reply card's own Acknowledge).
 * The chat's thread card draws no Clear all (tests/web/ack-clear-guard.test.ts) and its foot is read for
 * overlaps at its own widths by chat-thread-card-foot.spec.ts. Invented garden data. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, cardSel, keyClashes, openLead, preparePage, press, resting, type View } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden foot ${STAMP}`
const PROJECT_NEW = `Garden foot plots ${STAMP}`
const OUT = process.env.STAY_FOOT_OUT ?? 'test-results/stay-foot-keys'
const CLEAR_ID = 'threads_ack_clear'
const NEW_SCREEN = 'threads_request_view'
const SWEEP_ID = 'threads_sweep'
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_requests: true, threads_one_card: true, threads_ack_stays: true }
const WIDE: View = { width: 1440, height: 900, theme: 'light' }
const SIZES = [{ width: 1440, height: 900 }, { width: 800, height: 600 }, { width: 390, height: 844 }] as const
const THEMES = ['light', 'dark'] as const

const hx = (n: number) => n.toString(16).padStart(12, '0')
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
/** The new screen's threads: two updates he has not read on one request, and one on another. */
const R = { two: `th-${hx(0xf7a1)}`, one: `th-${hx(0xf7a2)}` }
const ids = { two: '', one: `th-${hx(0xf7c2)}`, below: `th-${hx(0xf7b1)}`, filler: `th-${hx(0xf7c1)}` }
const made: string[] = []
const lead = { task: '' }
const leadNew = { task: '' }
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

const answered = (id: string, title: string, minAgo: number, answers: string[], via = 'chat') => ({
  id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 60), updatedAt: at(minAgo),
  messages: answers.map((text, i) => ({ id: `tm-${id.slice(3, 13)}${i + 1}`, at: at(minAgo + 40 - i), text: `How is the ${title.toLowerCase()}?`, via, readsNothing: true, answer: { text, at: at(minAgo - i * 0.1), part: true } })),
})
const reply = (name: string, minAgo: number, text: string) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind: 'update', text, from: 'answer' })
const request1 = (id: string, title: string, tno: number, req: number, minAgo: number, texts: string[]) => ({
  id, title: `${title} ${STAMP}`, titled: true, state: 'answered', tno, createdAt: at(minAgo + 40), updatedAt: at(minAgo),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 40), text: `What about the ${title.toLowerCase()}?`, via: 'chat', readsNothing: true, req, round: 'A',
    replies: texts.map((t, i) => reply(`A${i + 1}`, minAgo - i, t)) }],
})

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const fileOf = (task: string) => `${walnutHome}/org/threads/${task}.json`
  const threadsOf = async (task: string) => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  // The Threads list's lead: cards of one box (his question and its one answer: a box's own press greys the
  // whole card only when it reads the card's last unread word, useAckStay.tsx `last`), and (posted below) a
  // card of the node's opener and its update, two boxes, read by its "Acknowledge 2 replies".
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  fs.writeFileSync(fileOf(lead.task), JSON.stringify({ version: 1, taskId: lead.task, threads: [answered(ids.filler, 'Compost heap', 20, ['The compost heap is turned and covered.']), answered(ids.one, 'Bed one', 18, ['Bed one is dug over and raked.'])] }))
  await expect.poll(async () => (await threadsOf(lead.task)).filter((t) => t.id === ids.filler || t.id === ids.one).length === 2, { timeout: 30_000 }).toBe(true)
  const post = async (title: string, text: string) => (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${lead.task}/threads/open`, { title: `${title} ${STAMP}`, text, from: 'node', state: 'answered', reply: `${text} All of it, as asked.` })).thread.id
  ids.two = await post('Bed two', 'Bed two: is it dug over and raked?')
  // A task below the lead, whose card the lead's list holds (thread-popup.ts): two follow-ups answered and
  // unread, then his newest message still on its way, so his press reads the two and the card stays.
  const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Graft the rows ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead.task })).task.id
  made.push(below)
  await send(request, 'patch', `/api/tasks/${below}`, { threads_on: true })
  const grafts = answered(ids.below, 'Grafts below', 16, ['The plum grafts took.', 'The pear grafts took.'], 'follow-up')
  grafts.messages.push({ id: `tm-${ids.below.slice(3, 13)}9`, at: at(2), text: 'And the cherry grafts?', via: 'chat', readsNothing: true, delivery: { state: 'pending' } } as unknown as typeof grafts.messages[number])
  fs.writeFileSync(fileOf(below), JSON.stringify({ version: 1, taskId: below, threads: [grafts] }))
  await expect.poll(async () => (await threadsOf(below)).some((t) => t.id === ids.below), { timeout: 30_000 }).toBe(true)
  // The new screen's lead: its requests and replies stored, seeded before its first read.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plan the plots ${STAMP}`, project: PROJECT_NEW, source: 'local' })).task.id)
  leadNew.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT_NEW })).task.id
  made.push(leadNew.task)
  fs.writeFileSync(fileOf(leadNew.task), JSON.stringify({ version: 1, taskId: leadNew.task, threads: [
    request1(R.two, 'Hose reel', 41, 91, 8, ['It reaches the far beds with the ten metre extension.', 'The reel is oiled and turns freely again.']),
    request1(R.one, 'Water butt', 42, 92, 6, ['It is mended: a new tap and a patch on the seam.']),
  ] }))
  await expect.poll(async () => (await threadsOf(leadNew.task)).some((t) => t.id === R.two), { timeout: 30_000 }).toBe(true)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

type Size = (typeof SIZES)[number]
type Theme = (typeof THEMES)[number]
/** Each card's height at each size and theme, keyed `<width> <theme>`, read before his press. */
type Heights = Map<string, number>
const sized = (size: Size, theme: Theme) => `${size.width} ${theme}`

/** Every size and theme the spec reads, in one order: `read` with the page drawn at each, its pointer away. */
async function eachLook(page: Page, read: (size: Size, theme: Theme) => Promise<void>): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    for (const size of SIZES) {
      await page.setViewportSize(size)
      await framesDrawn(page, 6)
      await page.mouse.move(0, 0)
      await read(size, theme)
    }
  }
}

/**
 * The cards' heights at every size and theme, live, before his press; the page is put back at WIDE
 * after it. The greyed card keeps each (his rule, 2026-12-08: a card does not jump on a press, the grey
 * is a layer over it): the same walk as expectFootClear's, so a stay row moved into the foot's flow to
 * clear its keys, or one drawn over them, fails one check or the other.
 */
async function liveHeights(page: Page, cards: Locator[]): Promise<Heights[]> {
  const heights = cards.map((): Heights => new Map())
  await eachLook(page, async (size, theme) => {
    for (const [i, card] of cards.entries()) {
      await expect(card).toBeVisible()
      heights[i]!.set(sized(size, theme), (await card.boundingBox())!.height)
    }
  })
  await page.emulateMedia({ colorScheme: WIDE.theme })
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), WIDE.theme)
  await page.setViewportSize({ width: WIDE.width, height: WIDE.height })
  await framesDrawn(page, 6)
  return heights
}

/**
 * `card` read at every size and theme: no two keys on it overlap, and it is as tall as it was live
 * there (`live`, liveHeights). A still of each into OUT.
 */
async function expectFootClear(page: Page, card: Locator, name: string, live: Heights): Promise<void> {
  await eachLook(page, async (size, theme) => {
    await expect(card).toBeVisible()
    const { keys, clashes } = await keyClashes(card)
    expect(keys.length, `${name} ${size.width} ${theme}: the card draws keys`).toBeGreaterThan(0)
    await page.mouse.move(0, 0)
    const r = (await card.boundingBox())!
    const y = Math.max(0, r.y)
    await page.screenshot({ path: `${OUT}/${name}-${size.width}-${theme}.png`, clip: { x: Math.max(0, r.x), y, width: Math.min(r.width, size.width), height: Math.max(1, Math.min(r.y + r.height, size.height) - y) } })
    expect(clashes, `${name} at ${size.width} px, ${theme}: no key of the greyed card covers another (keys: ${keys.join(', ')})`).toEqual([])
    expect(r.height, `${name} at ${size.width} px, ${theme}: the greyed card keeps its live height`).toBeCloseTo(live.get(sized(size, theme))!, 0)
  })
}

/** The Threads list, opened wide (its sidebar leads to the node), the new screen off. */
async function openList(page: Page, first: string): Promise<void> {
  // His live config holds threads_ack_every_card since 2026-12-16 15:45Z: a one-box card's Acknowledge greys it for its stay.
  await preparePage(page, WIDE, [...PROD, CLEAR_ID, 'threads_ack_every_card'], [NEW_SCREEN, SWEEP_ID])
  await openLead(page, PROJECT, first)
}

async function shownCard(page: Page, id: string): Promise<Locator> {
  const card = page.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  return card
}

test('the Threads list: a card greyed by "Acknowledge 2 replies" covers none of its keys at any width', async ({ page }) => {
  await openList(page, ids.two)
  const card = await shownCard(page, ids.two)
  const key = card.getByTestId('org-thread-ack-all')
  await expect(key).toBeVisible({ timeout: 30_000 })
  const [live] = await liveHeights(page, [card])
  expect(await press(page, key, ids.two)).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay', /.*/, { timeout: 30_000 })
  await expect(card.getByTestId('thread-ack-stay-clear')).toBeVisible()
  await expectFootClear(page, card, 'list-ack-all', live!)
})

test('the Threads list: a card of one box greyed by its Acknowledge covers none of its keys at any width', async ({ page }) => {
  await openList(page, ids.one)
  const card = await shownCard(page, ids.one)
  const key = card.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"]').first()
  await expect(key).toBeVisible({ timeout: 30_000 })
  const [live] = await liveHeights(page, [card])
  expect(await press(page, key, ids.one)).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay', /.*/, { timeout: 30_000 })
  await expectFootClear(page, card, 'list-one-box', live!)
})

test('the card of a task below: greyed by "Acknowledge 2 replies", it covers none of its keys at any width', async ({ page }) => {
  await openList(page, ids.filler)
  const card = await shownCard(page, ids.below)
  await expect(card).toHaveClass(/\bis-popped\b/)
  const key = card.getByTestId('org-thread-ack-all')
  await expect(key).toBeVisible({ timeout: 30_000 })
  const [live] = await liveHeights(page, [card])
  expect(await press(page, key, ids.below)).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay', /.*/, { timeout: 30_000 })
  await expectFootClear(page, card, 'popped-ack-all', live!)
})

/** The new Threads screen of the second lead. */
async function openNewScreen(page: Page): Promise<Locator> {
  await preparePage(page, WIDE, ['threads_one_card', 'threads_reply_is_card', NEW_SCREEN, CLEAR_ID], ['threads_box_input', SWEEP_ID])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const rowKey = `project:${PROJECT_NEW.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const view = page.locator(`${RAIL} [data-testid="org-requests"][data-view="list"]`)
  await expect(view).toBeVisible({ timeout: 30_000 })
  await resting(page, page.locator(RAIL))
  return view
}

test('the new Threads screen: a request greyed by "Acknowledge 2 replies", and a reply card greyed by its Acknowledge, cover none of their keys at any width', async ({ page }) => {
  const view = await openNewScreen(page)
  const two = view.locator(`[data-testid="org-request-thread"][data-thread-id="${R.two}"]`).first()
  const all = two.getByTestId('org-request-ack-all')
  await expect(all).toBeVisible({ timeout: 30_000 })
  const one = view.locator(`[data-testid="org-request-thread"][data-thread-id="${R.one}"]`).first()
  const card = one.locator('[data-testid="org-request-card"][data-name="A1"]').first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  const [liveTwo, liveOne] = await liveHeights(page, [two, one])
  expect(await press(page, all, R.two)).toBe(200)
  await expect(two.getByTestId('org-request-foot-held')).toBeVisible({ timeout: 30_000 })
  expect(await press(page, card.getByTestId('org-request-ack'), R.one)).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
  await expectFootClear(page, two, 'request-ack-all', liveTwo!)
  await expectFootClear(page, one, 'request-reply-card', liveOne!)
})
