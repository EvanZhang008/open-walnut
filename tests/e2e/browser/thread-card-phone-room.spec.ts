/**
 * The room an open thread card leaves for its conversation on a phone (experiment
 * threads_keys_below; web/src/styles/thread-keys-below.css, org-threads.css). A look at the real page
 * at 359 px wide (2026-12-23) found ONE line of the card's messages in sight: between the page's
 * header, the list's bar row, the card's pinned head and its pinned foot nothing was left. The name
 * and its one line stay in sight; everything else of the head and the foot costs as little height
 * as the phone's keys allow:
 *
 *  - the thread's id (a developer's switch) takes no line of its own;
 *  - the Description row is one compact line;
 *  - the foot (the reply field, then the card's keys) keeps no room it does not use.
 *
 * Read at 359 x 780 and 390 x 844 with one open decision card at the top of the list, the list's
 * bar row with a decisions key, the count key and the older cards' box: how many px of the card's
 * messages (from the rule under its head to the top of its pinned foot) are in sight. A floor on
 * that number at each size fails when a later change takes the room back. Made-up garden threads.
 * CARD_ROOM_SHOTS=<dir> is where the pictures go, named by CARD_ROOM_PHASE (before / after).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD, RAIL, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { pinHiddenLines } from './hidden-lines-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden card room ${STAMP}`
const SHOTS = process.env.CARD_ROOM_SHOTS ?? 'test-results/thread-card-phone-room'
const PHASE = process.env.CARD_ROOM_PHASE ?? 'after'
const ON = [...PROD, SWEEP_ID, 'threads_keys_below', 'threads_cards_tree', 'threads_organize', 'threads_ack_clear', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_pop_up: true, threads_ack_stays: true, threads_feed_stable: true, [SWEEP_ID]: true }
const DESK = { width: 1256, height: 775 }
/** The phones, and the least of the card's messages that is in sight at each (px): what the change reached (180.2 and 244.2, from 112.2 and 176.2 before it), less 4 px for a font a little taller. CARD_ROOM_FLOOR_359=0 CARD_ROOM_FLOOR_390=0 reads a build before it. */
const PHONES = [
  { width: 359, height: 780, floor: Number(process.env.CARD_ROOM_FLOOR_359 ?? 176) },
  { width: 390, height: 844, floor: Number(process.env.CARD_ROOM_FLOOR_390 ?? 240) },
] as const
const CARD = 'th-00000000ce01'
const OLD = ['th-00000000ce81', 'th-00000000ce82']

const made: string[] = []
let lead = ''
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden rows ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const message = (id: string, req: number, minAgo: number, text: string, answer: string, more: Record<string, unknown> = {}, reply: Record<string, unknown> = {}) => ({
    id, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true,
    answer: { text: answer, at: at(minAgo - 1), part: true }, replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: at(minAgo - 1), filedAt: at(minAgo - 1), kind: 'answer', text: answer, from: 'answer', ...reply }], ...more,
  })
  const LONG = Array.from({ length: 14 }, (_, i) => `Row ${i + 1}: dig a hand deep, set the bulbs pointed end up, cover them, and water the row once.`).join('\n\n')
  // One decision that is open, its name two lines on a phone, with a description, a message he acknowledged long ago (under "Load earlier") and a long answer he has not read.
  const threads = [
    {
      id: CARD, title: `Plant the tulip bulbs along the south path before the frost ${STAMP}`, titled: true, latest: 'The bulbs are in the shed, one day to pick', description: 'Two hundred bulbs for the south path. The ground is dug; what is left is the day and who brings the cans.', createdAt: at(90), updatedAt: at(5),
      state: 'needs', needsAt: at(5), askId: 'ask-00000000ce01', ask: 'Which day do we plant the tulips?', reply: 'The ground is dug and the bulbs are in the shed.', replyIs: 'reply', replyAt: at(5),
      options: ['Saturday morning', 'Sunday morning', 'After the rain'].map((label, i) => ({ id: `day-${i + 1}`, label, ...(i === 0 ? { recommended: true } : {}) })),
      messages: [
        message('tm-00000000ce11', 1, 80, 'How deep do the bulbs go?', 'Three times their own height.', { readAt: at(70) }, { acted: { how: 'ack', at: at(70) } }),
        message('tm-00000000ce12', 2, 40, 'How do we plant each row?', LONG),
      ],
    },
    ...OLD.map((id, k) => cardBefore(STAMP, id, `Old path ${k + 1}`)),
  ]
  writeLeadThreads(home, lead, threads)
  await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(threads.length)
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  if (home && lead) fs.rmSync(`${home}/org/threads/${lead}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

/**
 * The open card as it is drawn: what of its messages is in sight (from the rule under its head, or
 * the bottom of its pinned head when that is lower, to the top of its pinned foot or the window's
 * bottom), and every part of the card with its place and height, top to bottom.
 */
const roomOf = (page: Page) => page.evaluate((sel) => {
  const card = document.querySelector<HTMLElement>(sel)!
  const r1 = (n: number) => Math.round(n * 10) / 10
  const box = (el: Element) => el.getBoundingClientRect()
  const ground = card.querySelector<HTMLElement>('.org-thread-boxes-ground, .ask-card-detail')!
  const head = card.querySelector<HTMLElement>(':scope > .org-thread-head, :scope > .ask-card > .ask-card-question')!
  const feet = Array.from(card.querySelectorAll<HTMLElement>(':scope > .org-thread-follow.is-card-field, :scope > .ask-card-answer, :scope > .ask-card.org-thread-ask, :scope > .org-thread-actions, :scope > .ask-card > .ask-card-answer')).filter((el) => box(el).height > 0)
  const footTop = feet.length ? Math.min(...feet.map((el) => box(el).top)) : window.innerHeight
  const footBottom = feet.length ? Math.max(...feet.map((el) => box(el).bottom)) : window.innerHeight
  const top = Math.max(box(ground).top, box(head).bottom)
  const bottom = Math.min(footTop, window.innerHeight, box(ground).bottom)
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ').filter(Boolean).slice(0, 3).join('.')}`
  const parts = (root: Element, depth: number): Array<{ part: string; top: number; height: number; left: number; width: number }> => Array.from(root.children).flatMap((el) => {
    const r = box(el)
    if (r.height < 1) return []
    return [{ part: `${'  '.repeat(2 - depth)}${name(el)}`, top: r1(r.top), height: r1(r.height), left: r1(r.left), width: r1(r.width) }, ...(depth > 0 ? parts(el, depth - 1) : [])]
  })
  const pageHead = document.querySelector<HTMLElement>(`[data-testid="org-rail"] [data-testid="thread-list-bar"]`)!
  return {
    window: [window.innerWidth, window.innerHeight], messages: r1(Math.max(0, bottom - top)),
    bar: { top: r1(box(pageHead).top), height: r1(box(pageHead).height) },
    card: { top: r1(box(card).top), height: r1(box(card).height) }, head: { top: r1(box(head).top), height: r1(box(head).height) },
    ground: { top: r1(box(ground).top) }, foot: { top: r1(footTop), height: r1(footBottom - footTop) },
    aboveMessages: r1(box(ground).top - box(card).top), parts: parts(card, 2),
  }
}, cardSel(CARD))

for (const phone of PHONES) {
  test(`an open decision card at the top of the list leaves its messages room: ${phone.width} x ${phone.height}`, async ({ page }) => {
    await pinHiddenLines(page, true)
    await preparePage(page, { ...DESK, theme: 'light' }, ON)
    await openLead(page, PROJECT, CARD)
    await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
    await page.setViewportSize({ width: phone.width, height: phone.height })
    await framesDrawn(page, 10)
    // The list alone on the screen, as he reads it on a phone (its own key, over the chat under it).
    await page.getByTestId('org-rail-fullscreen').click()
    await expect(page.getByTestId('org-rail')).toHaveAttribute('data-fullscreen', '1')
    await framesDrawn(page, 10)
    await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const card = page.locator(cardSel(CARD))
    await expect(card).toHaveClass(/\bis-keys-below\b/)
    await expect(card.locator('.org-thread-id')).toBeVisible()
    // The id takes no line of its own: it stands on the Description line, clear of that line's keys.
    const [idBox, lineBox, pencil] = [(await card.locator('.org-thread-id').boundingBox())!, (await card.locator('.org-thread-description-line').boundingBox())!, (await card.locator('.org-thread-description-line > :last-child').boundingBox())!]
    expect.soft(Math.abs(idBox.y + idBox.height / 2 - (lineBox.y + lineBox.height / 2)), 'the id stands on the Description line (their middles, px apart)').toBeLessThanOrEqual(1)
    expect.soft(idBox.x - (pencil.x + pencil.width), 'the id starts clear of the Description line\'s keys (px)').toBeGreaterThanOrEqual(8)
    // The name and its one line are in sight, whole.
    await expect(card.locator('.org-thread-title').first()).toBeInViewport({ ratio: 1 })
    await expect(card.locator('.org-thread-tldr').first()).toBeInViewport({ ratio: 1 })
    await framesDrawn(page, 10)
    const at = await roomOf(page)
    console.log(`[thread-card-phone-room] ${PHASE} ${phone.width} x ${phone.height}: ${at.messages} px of the card's messages in sight; the bar ${JSON.stringify(at.bar)}, the card ${JSON.stringify(at.card)}, its head ${JSON.stringify(at.head)}, the rule at ${at.ground.top}, ${at.aboveMessages} px of the card above its messages, its foot ${JSON.stringify(at.foot)}`)
    for (const p of at.parts) console.log(`[thread-card-phone-room] ${PHASE} ${phone.width}   ${p.part} top ${p.top} height ${p.height} left ${p.left} width ${p.width}`)
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    await page.screenshot({ path: `${SHOTS}/${PHASE}-${phone.width}-open-card.png` })
    // Every key of the card's foot still takes a finger.
    const keys = await card.locator(':scope > .org-thread-follow.is-card-field, :scope > .ask-card-answer, :scope > .ask-card.org-thread-ask, :scope > .org-thread-actions').locator('button:visible, textarea:visible').evaluateAll((all) => all.map((el) => {
      const r = el.getBoundingClientRect()
      const x = r.left + r.width / 2, y = r.top + r.height / 2
      const hit = (dy: number) => { const on = document.elementFromPoint(x, y + dy); return !!on && (on === el || el.contains(on) || on.contains(el)) }
      return { key: (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 30), height: Math.round(r.height), finger: r.height >= 44 || (hit(-21) && hit(21)) }
    }))
    console.log(`[thread-card-phone-room] ${PHASE} ${phone.width} the foot's keys: ${JSON.stringify(keys)}`)
    expect.soft(keys.filter((k) => !k.finger), 'every key of the card\'s foot takes a finger 44 px tall about its middle').toEqual([])
    expect.soft(at.messages, `${phone.width} x ${phone.height}: the card's messages in sight (px), never under the floor`).toBeGreaterThanOrEqual(phone.floor)
    expect(test.info().errors, 'see the soft failures above').toEqual([])
  })
}
