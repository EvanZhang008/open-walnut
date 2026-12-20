/**
 * His Acknowledge on a box of a card of a task below, on a lead's Threads: the box greys in place, the
 * focus stays in the card (on its next live Acknowledge, or the greyed box's Undo), the box stays in
 * view and the list does not scroll. Through a box's own Acknowledge and through the sweep's Enter.
 * The cards (invented garden data): one of a task below that waits on his decision and holds no message
 * of its own (its boxes are the replies of its opener, the task's first post), one of a task below
 * answered with messages, and cards of the lead's own around them so the list scrolls.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { ago as at, holdSweepMoment, readToEnd, settle, swept, sweepTo, threadsOf } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard ${STAMP}`
const VIEW = { width: Number(process.env.ACK_BELOW_W ?? 1256), height: Number(process.env.ACK_BELOW_H ?? 775), theme: 'light' as const }
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_card_boxes: true, threads_ack_stays: true, [SWEEP_ID]: true }
const hx = (n: number) => n.toString(16).padStart(12, '0')
/** The card of a task below waiting on his decision, with no message of its own: its boxes are its opener's replies. */
const NEEDS = `th-${hx(0xf2a0)}`
/** The same shape again, for the sweep's Enter (the first one's box is read by then). */
const NEEDS2 = `th-${hx(0xf2e0)}`
/** The card of a task below answered, with messages of his. */
const ANSWERED = `th-${hx(0xf2b0)}`
const OWN = [0, 1, 2, 3, 4, 5].map((n) => `th-${hx(0xf2c0 + n)}`)
const reply = (name: string, minAgo: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'opener', ...more })

const made: string[] = []
const ids = { lead: '', below: '' }
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
let page: Page

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

const TREES = ['apple', 'pear', 'plum', 'cherry', 'quince', 'medlar']

test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the trees ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  await send(request, 'patch', `/api/tasks/${ids.below}`, { threads_on: true })
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, walnutHome)
  // Below: a decision waiting on him, no message of its own; the task's first post and its replies are its boxes.
  const needs = {
    id: NEEDS, title: `Winter pruning ${STAMP}`, titled: true, state: 'needs', tno: 4, createdAt: at(300), updatedAt: at(5), by: `task:${ids.below}`,
    messages: [],
    opener: {
      text: 'The old apple tree has canker on two limbs.', at: at(300), from: 'node', by: `task:${ids.below}`, req: 1, round: 'A',
      replies: [
        reply('A1', 200, 'update', 'I cut the first limb back to clean wood and painted the wound.'),
        reply('A2', 100, 'update', 'The second limb carries most of the fruit; cutting it halves next year\'s crop.'),
        reply('A3', 5, 'ask', 'Cut the second limb or keep it one more year?', { ask: 'Cut the second limb now?', options: ['Cut it now', 'Keep it a year'], askId: `ak-${hx(0xf2a9)}` }),
      ],
    },
  }
  const needs2 = {
    ...needs, id: NEEDS2, title: `Spring feed ${STAMP}`, tno: 5, updatedAt: at(4),
    opener: { ...needs.opener, text: 'The pear trees want feeding before the blossom.', replies: [
      reply('A1', 90, 'update', 'I spread the compost under the two old pears.'),
      reply('A2', 4, 'ask', 'Feed the young pears too, or leave them this year?', { ask: 'Feed the young pears?', options: ['Feed them', 'Leave them'], askId: `ak-${hx(0xf2e9)}` }),
    ] },
  }
  // Below: an answered card with messages of his, both answers unread.
  const answered = {
    id: ANSWERED, title: `Grease bands ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(10),
    messages: [
      { id: `tm-${hx(0xf2b1)}`, at: at(50), text: 'Are the grease bands on?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(50), via: ids.lead, seen: at(49) }, answer: { text: 'On every tree since Sunday.', at: at(12), part: true } },
      { id: `tm-${hx(0xf2b2)}`, at: at(49), text: 'And the stakes?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(49), via: ids.lead, seen: at(48) }, answer: { text: 'Two replaced, the rest are sound.', at: at(11), part: true } },
    ],
  }
  // The lead's own cards, each answer read: the list is long enough to scroll, and the sweep counts none of them.
  const own = OWN.map((id, n) => ({
    id, title: `The ${TREES[n]} tree ${STAMP}`, titled: true, state: 'answered', createdAt: at(400 + n), updatedAt: at(20 + n * 3),
    messages: [{ id: `tm-${hx(0xf2d0 + n)}`, at: at(60 + n), text: `How is the ${TREES[n]} tree?`, via: 'chat', readsNothing: true, readAt: at(15), answer: { text: `The ${TREES[n]} tree came through the frost; the buds are swelling.`, at: at(20 + n * 3), part: true } }],
  }))
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.below}.json`, JSON.stringify({ version: 1, taskId: ids.below, threads: [needs, needs2, answered] }))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: own }))
  await expect.poll(async () => { const l = await threadsOf(request, ids.lead); return [NEEDS, NEEDS2, ANSWERED, OWN[0]].every((id) => l.some((t) => t.id === id)) }, { timeout: 30_000 }).toBe(true)
  page = await browser.newPage({ viewport: { width: VIEW.width, height: VIEW.height } })
  const off = process.env.ACK_BELOW_STAYS_OFF ? ['threads_ack_stays'] : []
  await preparePage(page, VIEW, [...PROD.filter((f) => !off.includes(f)), SWEEP_ID], off)
  await openLead(page, PROJECT, NEEDS)
  await framesDrawn(page, 10)
})

test.afterAll(async ({ request }) => {
  await page?.close()
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** The live boxes of a card with their own Acknowledge, by the id each sends. */
const liveBoxes = (card: Locator) => card.locator('[data-testid="org-thread-entry"][data-ack-id]:not([data-ack-stay-box])').evaluateAll((els) =>
  els.filter((e) => !!e.querySelector('[data-testid="org-thread-entry-ack"]')).map((e) => (e as HTMLElement).dataset.ackId!))

/** Where the focus is, where the list stands, and whether the greyed box is in view, a moment after a press. */
async function after(p: Page, threadId: string, ack: string) {
  return p.evaluate(({ threadId, ack }) => {
    const a = document.activeElement as HTMLElement | null
    const card = document.querySelector<HTMLElement>(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${threadId}"]:not([data-copy])`)
    const box = card?.querySelector<HTMLElement>(`[data-testid="org-thread-entry"][data-ack-id="${ack}"]`) ?? card
    const body = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
    const r = box?.getBoundingClientRect()
    const v = body.getBoundingClientRect()
    return {
      inCard: !!card && !!a && card.contains(a),
      onBody: !a || a === document.body,
      active: a ? `${a.tagName.toLowerCase()}[${a.dataset.testid ?? ''}]` : null,
      scrollTop: body.scrollTop,
      boxInView: !!r && r.bottom > v.top && r.top < v.bottom,
      cardDrawn: !!card,
    }
  }, { threadId, ack })
}

/** The list's scroll and the focus watched from just before a press until it rested: the largest move, any painted frame with the focus on the page. */
async function watchFrom(p: Page): Promise<void> {
  await p.evaluate(() => {
    const body = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
    const w = window as unknown as { __ab?: { top0: number; maxMove: number; bodyFrames: number; stop: boolean } }
    const s = (w.__ab = { top0: body.scrollTop, maxMove: 0, bodyFrames: 0, stop: false })
    // Read after each frame is painted (a task the frame queued), so what counts is what he saw: never a
    // state between a commit and the frame's own callbacks that no paint showed.
    const sample = () => {
      if (s.stop) return
      s.maxMove = Math.max(s.maxMove, Math.abs(body.scrollTop - s.top0))
      if (document.activeElement === document.body || !document.activeElement) s.bodyFrames++
    }
    const tick = () => {
      if (s.stop) return
      setTimeout(sample, 0)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
const watched = (p: Page) => p.evaluate(() => { const s = (window as unknown as { __ab: { maxMove: number; bodyFrames: number; stop: boolean } }).__ab; s.stop = true; return { maxMove: s.maxMove, bodyFrames: s.bodyFrames } })

async function openWhole(p: Page, id: string): Promise<Locator> {
  const card = p.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible({ timeout: 30_000 })
  await framesDrawn(p, 6)
  return card
}

/** A box's own Acknowledge, clicked; the focus, scroll and box read a second later. */
async function ackBox(p: Page, id: string) {
  const card = await openWhole(p, id)
  const boxes = await liveBoxes(card)
  expect(boxes.length, `${id}: a box with its own Acknowledge`).toBeGreaterThan(0)
  const ack = boxes[0]!
  const box = card.locator(`[data-testid="org-thread-entry"][data-ack-id="${ack}"]`)
  await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(p, 6)
  await watchFrom(p)
  const done = p.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  expect((await done).ok()).toBe(true)
  await expect(box).toHaveAttribute('data-ack-stay-box', '', { timeout: 15_000 })
  // The saved row replaces the drawn one and the list redraws: read once that settled.
  await p.waitForTimeout(1_500)
  await framesDrawn(p, 10)
  return { ...(await after(p, id, ack)), ...(await watched(p)), boxes }
}

const stayed = (label: string, s: Awaited<ReturnType<typeof ackBox>>) => {
  const said = `${label}: ${JSON.stringify(s)}`
  expect(s.onBody, `${said}: the focus never falls to the page`).toBe(false)
  expect(s.bodyFrames, `${said}: no frame with the focus on the page`).toBe(0)
  expect(s.inCard, `${said}: the focus stays in the card`).toBe(true)
  expect(s.boxInView, `${said}: the greyed box stays in view`).toBe(true)
  expect(s.maxMove, `${said}: the list did not scroll`).toBeLessThanOrEqual(4)
}

test('a box\'s own Acknowledge on a card of a task below answered with messages keeps the focus in the card', async () => {
  stayed('answered', await ackBox(page, ANSWERED))
})

test('a box\'s own Acknowledge on a card of a task below waiting on his decision, with no message of its own, keeps the focus in the card', async () => {
  stayed('needs', await ackBox(page, NEEDS))
})

test('the sweep\'s Enter on such a card never leaves the focus on the page, and keeps it in the card unless the sweep moves on', async () => {
  // The answered card's other box read first, so the sweep has nowhere to go on to from this card.
  const other = await openWhole(page, ANSWERED)
  for (const id of await liveBoxes(other)) {
    const done = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${ANSWERED}`), { timeout: 30_000 })
    await other.locator(`[data-testid="org-thread-entry"][data-ack-id="${id}"] [data-testid="org-thread-entry-ack"]`).click()
    expect((await done).ok()).toBe(true)
  }
  await openWhole(page, NEEDS2)
  await sweepTo(page, [NEEDS2])
  await settle(page)
  await readToEnd(page, NEEDS2)
  const card = page.locator(cardSel(NEEDS2))
  const ack = (await liveBoxes(card))[0]
  expect(ack, 'its first post is a box with its own Acknowledge').toBe('opener')
  await framesDrawn(page, 6)
  await watchFrom(page)
  const done = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${NEEDS2}`), { timeout: 30_000 })
  await page.keyboard.press('Enter')
  expect((await done).ok()).toBe(true)
  await page.waitForTimeout(1_500)
  await framesDrawn(page, 10)
  const s = { ...(await after(page, NEEDS2, ack!)), ...(await watched(page)), sweptTo: await swept(page) }
  const said = `sweep: ${JSON.stringify(s)}`
  test.info().annotations.push({ type: 'after Enter', description: said })
  expect(s.onBody, `${said}: the focus never falls to the page`).toBe(false)
  expect(s.bodyFrames, `${said}: no frame with the focus on the page`).toBe(0)
  // The sweep goes on to the next card it counts (useThreadSweep.ts press), its frame taking the focus; else the focus stays in this card, the list still.
  if (s.sweptTo && s.sweptTo !== NEEDS2) return
  expect(s.inCard, `${said}: the focus stays in the card`).toBe(true)
  expect(s.maxMove, `${said}: the list did not scroll`).toBeLessThanOrEqual(4)
})
