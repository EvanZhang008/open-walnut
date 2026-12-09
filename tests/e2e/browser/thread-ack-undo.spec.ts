/**
 * His Undo on a box or card greyed by his Acknowledge (threads_ack_stays: web/src/components/org/
 * useAckStay.tsx StayLabel, ack-stay.ts undoOf/undoStay; the server's inverse:
 * src/core/org/thread-ack-undo.ts), through the built page, on a node's Threads:
 *  - a card with two unread boxes: he acknowledges one, it greys with "Acknowledged" and an Undo key
 *    that takes the keyboard; Undo puts the box back with its Acknowledge, and after a reload the box
 *    is still unread (stored on the server);
 *  - a card acknowledged whole: Undo puts it back live, in its group, at the same place (top within 1 px);
 *  - a card acknowledged whole that the node then places closed (ack_means_known: his Acknowledge sends it
 *    to Acknowledged, the node's thread_update `place: closed` closes it): Undo brings it back open in its group.
 * Stills of each step at 1280 px. Invented garden data, written into the node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { framesOfCard, heldPlace } from './thread-leave-stay-helpers'
import { ACK_WORD, UNDO_WORD } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// Seven switches, each on in production: boxed cards greyed in place. Not threads_close_motion: it only
// draws how a greyed card leaves when its stay runs out, which no Undo here waits for; so the case that
// adds ack_means_known pins eight, the page limit.
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_leave_at_once', 'threads_card_boxes', 'threads_ack_stays']
const SHOTS = 'test-results/ackundo-shots'
/** The server's switches its read of a boxed card needs, each on in production: so it reads the card as the page draws it. */
const CARD_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_card', 'threads_one_matter']
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const TOPICS = ['pea netting', 'leek bed', 'cold frame', 'water butt', 'compost bay']
const node = { project: `Allotment undo ${STAMP}`, lead: '', ids: [] as string[] }
const made: string[] = []
/** The switches the server itself acts on here (a press is recorded only while greyed cards stay), held for the run (server-flags.ts): the stay on, Acknowledged off until the last walk. */
let walnutHomeOfRun = ''
let releaseStays: RestoreServerFlags | undefined
let releaseKnown: RestoreServerFlags | undefined
/** A caller the server cannot place reads as an agent: the node's own write, as its session's would be. */
const AGENT = { 'x-walnut-caller-sid': `spec-agent-${STAMP}` }

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  releaseStays = await holdServerFlags(request, walnutHome, { threads_ack_stays: true })
  releaseKnown = await holdServerFlags(request, walnutHome, { ack_means_known: false })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plot undo ${STAMP}`, project: node.project, source: 'local' })).task.id)
  node.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: node.project })).task.id
  made.push(node.lead)
  const threads = TOPICS.map((topic, n) => ({
    id: `th-${`a7f${n}`.padStart(12, '0')}`, title: `The ${topic} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60 + n), updatedAt: at(2 + n),
    // The node's own first post, unread, the card's first box with its own Acknowledge; two answers below it.
    ...(n === 4 ? { by: 'task:spec-node', opener: { text: `The ${topic} needs turning before the frost.`, at: at(50), from: 'node', by: 'task:spec-node' } } : {}),
    messages: n === 4
      ? [
        { id: `tm-0000a7e${n}1`, at: at(45), text: 'How full is it?', via: 'chat', readsNothing: true, answer: { text: `The ${topic} is two thirds full.`, at: at(20) } },
        { id: `tm-0000a7e${n}2`, at: at(44), text: 'Is it warm inside?', via: 'chat', readsNothing: true, answer: { text: `The ${topic} is warm in the middle, cold at the edges.`, at: at(2) } },
      ]
      : n === 0
      // Two unread answers, one box each with its own Acknowledge (both asked before either answer).
      ? [
        { id: 'tm-0000a7d0', at: at(40), text: `Is the ${topic} up?`, via: 'chat', readsNothing: true, answer: { text: `The ${topic} is up along the north row.`, at: at(38) } },
        { id: 'tm-0000a7d0b', at: at(39), text: 'Will it hold in the wind?', via: 'chat', readsNothing: true, answer: { text: 'Yes, the posts are deep.', at: at(1) } },
      ]
      : [{ id: `tm-0000a7d${n}`, at: at(30 + n), text: `How is the ${topic}?`, via: 'chat', readsNothing: true, answer: { text: `The ${topic} is fine this week.`, at: at(2 + n) } }],
  }))
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${node.lead}.json`, JSON.stringify({ version: 1, taskId: node.lead, threads }))
  node.ids = threads.map((t) => t.id)
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseKnown?.(request)
  await releaseStays?.(request)
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page, pinned = true, more: readonly string[] = []): Promise<Locator> {
  if (pinned) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await isolateUiPrefs(page)
    await page.emulateMedia({ colorScheme: 'light' })
    await pinPageFlags(page, [...ON, ...more])
  }
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(node.project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(node.project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(page.locator(cardSel(node.ids[0]!))).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 20)
  return rail
}

const boxAck = (card: Locator, ack: string) => card.locator(`[data-testid="org-thread-entry"][data-ack-id="${ack}"] [data-testid="org-thread-entry-ack"]`)
async function boxIds(card: Locator): Promise<string[]> {
  return card.locator('[data-testid="org-thread-entry"][data-ack-id]').evaluateAll((els) => els.filter((e) => !!e.querySelector('[data-testid="org-thread-entry-ack"]')).map((e) => (e as HTMLElement).dataset.ackId!))
}
/** A click whose write the server answered. */
async function answered(page: Page, id: string, click: () => Promise<void>): Promise<void> {
  const done = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await click()
  expect((await done).ok()).toBe(true)
}
async function still(page: Page, card: Locator, name: string): Promise<void> {
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('Undo on a box he acknowledged: unread again, and still unread after a reload', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openLead(page)
  const id = node.ids[0]!
  const card = page.locator(cardSel(id))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  const boxes = await boxIds(card)
  expect(boxes, 'two boxes, each with its own Acknowledge').toHaveLength(2)
  const box = card.locator(`[data-testid="org-thread-entry"][data-ack-id="${boxes[0]}"]`)
  await box.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  await answered(page, id, () => boxAck(card, boxes[0]!).click())
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  await expect(box.getByTestId('thread-ack-stay-label')).toHaveText(ACK_WORD)
  const undo = box.getByTestId('thread-ack-stay-undo')
  await expect(undo).toHaveText(UNDO_WORD)
  // The one control in the greyed box that works: it takes the keyboard, the rest stays out of its way.
  await undo.focus()
  await expect(undo).toBeFocused()
  await expect(boxAck(card, boxes[0]!)).toHaveAttribute('tabindex', '-1')
  await still(page, card, '1-box-greyed-with-undo')
  await answered(page, id, () => page.keyboard.press('Enter'))
  await expect(box).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(boxAck(card, boxes[0]!), 'its Acknowledge is back').toBeVisible()
  await expect(boxAck(card, boxes[1]!), 'the other box as it was').toBeVisible()
  await still(page, card, '2-box-after-undo')
  await openLead(page, false)
  const again = page.locator(cardSel(id))
  if (await again.getByTestId('org-thread-folded').count()) await again.getByTestId('org-thread-show').click()
  await expect(again.getByTestId('org-thread-boxes')).toBeVisible()
  expect(await boxIds(again), 'both boxes unread after a reload').toEqual(boxes)
  await still(page, again, '3-box-after-reload')
  expect(errors).toEqual([])
})

/** The card's top and height now. */
async function placeOf(card: Locator): Promise<{ top: number; height: number }> {
  const b = (await card.boundingBox())!
  return { top: b.y, height: b.height }
}

/**
 * His Acknowledge of the card's opening box (the node's own first post), then its Undo, on the card
 * `sel` names: the box greys with its Undo, and the Undo puts it back unread, first, with its own
 * Acknowledge, the card's top and height as before the press on every frame.
 */
async function openerUndo(page: Page, id: string, sel: string, shots: string): Promise<void> {
  const card = page.locator(sel)
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  const ids = await boxIds(card)
  expect(ids[0], 'the opener is the card\'s first box, with its own Acknowledge').toBe('opener')
  // Its still first (a screenshot may scroll it into view), then its place, read at rest.
  await still(page, card, `${shots}-0-before`)
  await framesDrawn(page, 6)
  const before = await placeOf(card)
  await answered(page, id, () => boxAck(card, 'opener').click())
  const opener = card.locator('[data-testid="org-thread-entry"][data-ack-id="opener"]')
  await expect(opener).toHaveAttribute('data-ack-stay-box', '')
  const undo = opener.getByTestId('thread-ack-stay-undo')
  await expect(undo).toHaveText(UNDO_WORD)
  heldPlace('greyed, its Undo shown', before, await framesOfCard(page, sel, 500), 0)
  await answered(page, id, () => undo.click())
  const after = await framesOfCard(page, sel)
  heldPlace('two seconds after his Undo', before, after, 0)
  await expect(opener).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(boxAck(card, 'opener'), 'its Acknowledge is back').toBeVisible()
  expect(await boxIds(card), 'every box as before his press').toEqual(ids)
  await still(page, card, `${shots}-2-opener-after-undo`)
}

test('Undo on the card\'s opening box: back unread, first, with its Acknowledge, nothing moved', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // The server reads the card as the page does (his messages after the opener read nothing on it).
  const release = await holdServerFlags(request, walnutHomeOfRun, Object.fromEntries(CARD_FLAGS.map((f) => [f, true])))
  try {
  await openLead(page)
  const id = node.ids[4]!
  const card = page.locator(cardSel(id))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await openerUndo(page, id, cardSel(id), '8-rail')
  // Stored: a reload draws the opener unread, its Acknowledge there.
  await openLead(page, false)
  const again = page.locator(cardSel(id))
  if (await again.getByTestId('org-thread-folded').count()) await again.getByTestId('org-thread-show').click()
  await expect(boxAck(again, 'opener')).toBeVisible()
  expect(errors).toEqual([])
  } finally { await release(request) }
})

test('Undo on a card he acknowledged whole: back in its group, at the same place', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openLead(page)
  const id = node.ids[2]!
  const card = page.locator(cardSel(id))
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 10)
  // Its group, where the list draws groups (null in a list of one group).
  const groupOf = () => card.evaluate((el) => el.closest('section[data-group]')?.getAttribute('data-group') ?? null)
  const group = await groupOf()
  const top = (await card.boundingBox())!.y
  // A card of one box: that box's Acknowledge is the card's (its press greys the card whole).
  await answered(page, id, () => card.getByTestId('org-thread-entry-ack').click())
  await expect(card).toHaveAttribute('data-ack-stay', '')
  const undo = card.getByTestId('thread-ack-stay-undo')
  await expect(undo).toHaveText(UNDO_WORD)
  await still(page, card, '4-card-greyed-with-undo')
  await answered(page, id, () => undo.click())
  await expect(card).not.toHaveAttribute('data-ack-stay', '')
  await expect(card.getByTestId('org-thread-entry-ack'), 'its Acknowledge is back').toBeVisible()
  await framesDrawn(page, 10)
  expect(await groupOf()).toBe(group)
  expect(Math.abs((await card.boundingBox())!.y - top), 'top within 1 px').toBeLessThanOrEqual(1)
  await still(page, card, '5-card-after-undo')
  // Stored: a reload shows it open, unread.
  await openLead(page, false)
  await expect(page.locator(cardSel(id)).getByTestId('org-thread-entry-ack')).toBeVisible()
  expect(errors).toEqual([])
})

test('Undo on a card he acknowledged that the node then placed closed: open again, in its group', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // This walk needs Acknowledged on: it lets the run's hold of it off go, and holds it on to its end.
  await releaseKnown?.(request)
  releaseKnown = await holdServerFlags(request, walnutHomeOfRun, { ack_means_known: true })
  try {
    await openLead(page, true, ['ack_means_known'])
    const id = node.ids[3]!
    const card = page.locator(cardSel(id))
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 10)
    const groupOf = () => card.evaluate((el) => el.closest('section[data-group]')?.getAttribute('data-group') ?? null)
    const group = await groupOf()
    await answered(page, id, () => card.getByTestId('org-thread-entry-ack').click())
    await expect(card).toHaveAttribute('data-ack-stay', '')
    // The node reads his Acknowledge and places it closed (its thread_update place).
    const res = await request.patch(`/api/v1/tasks/${node.lead}/threads/${id}`, { data: { place: 'closed', place_why: 'The water butt is full, nothing left.' }, headers: AGENT })
    expect(res.ok(), await res.text()).toBe(true)
    const placed = (await res.json()) as { thread: { closed?: unknown; ackPlaced?: { to: string } } }
    expect(placed.thread.closed, 'the node closed it').toBeTruthy()
    expect(placed.thread.ackPlaced?.to).toBe('closed')
    const undo = card.getByTestId('thread-ack-stay-undo')
    await expect(undo).toHaveText(UNDO_WORD)
    await still(page, card, '6-placed-closed-with-undo')
    await answered(page, id, () => undo.click())
    await expect(card).not.toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('org-thread-entry-ack'), 'open again, its Acknowledge back').toBeVisible()
    expect(await groupOf()).toBe(group)
    await still(page, card, '7-placed-closed-after-undo')
    const got = await request.get(`/api/v1/tasks/${node.lead}/threads/${id}`)
    expect(got.ok(), await got.text()).toBe(true)
    const stored = (await got.json()) as { thread: { closed?: unknown; ackPlaced?: unknown; ackedAt?: unknown } }
    expect(stored.thread.closed ?? null).toBeNull()
    expect(stored.thread.ackPlaced ?? null).toBeNull()
    expect(stored.thread.ackedAt ?? null).toBeNull()
    expect(errors).toEqual([])
  } finally {
    await releaseKnown?.(request)
    releaseKnown = undefined
  }
})
