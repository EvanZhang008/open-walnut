/**
 * An answer that comes while he has the lighter card in sight waits behind "1 new" in its head (threads_light_card; news-later.ts,
 * useNewsLater.ts), at 1510 and 390 px, made-up garden threads:
 *  1. It comes: every card, answer and key stands where it stood, and is as tall; the head says "1 new", the bar counts it.
 *  2. "Acknowledge 2" reads the two he has in front of him and not that one, on the server too; the key shows it, unread.
 *  3. "Reply to thread..." stands while he acknowledges one of two answers.
 *  4. A decision that takes the place of the one he is about to answer: that one stands and answers nothing, the head says "1 new, to decide". One beside it: that one is answered where it stands, and the key shows both.
 *  5. Out of his sight nothing waits: scrolled away and back, or the page drawn anew, all of it is there, and the head says so till he has been at it. The bar's key shows it, then goes to it.
 *  6. By conversation the same, for the one item it came to.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, crowded, key, moved } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, setScroll, type Look } from './thread-look-helpers'
import { holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.LIGHT_NEW_OUT ?? 'test-results/thread-light-new'
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_light_card'])]
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
const WALKS = { answer: 1, two: 2, decide: 3, away: 4, time: 5, beside: 6 } as const
type Walk = keyof typeof WALKS
const code = (walk: Walk, w: Width) => `${WALKS[walk]}${w === 390 ? 2 : 1}`
const ID = (walk: Walk, w: Width) => `th-0fc${code(walk, w)}0000000`
const SAID = ['The hedge is cut back to the wall.', 'The clippings are in the green bag.'] as const, NEW = 'The ladder is back in the shed, and the shed is locked.'
let look: Look | undefined
const undo: RestoreServerFlags[] = []
test.setTimeout(150_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  fs.mkdirSync(OUT, { recursive: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light new', STAMP, ({ thread }) => WIDTHS.flatMap((w) => (Object.keys(WALKS) as Walk[]).map((k) => {
    const c = code(k, w), asks = k === 'decide' || k === 'beside', ask = 'Oak or larch for the gate?', choices = [{ id: '1', label: 'Oak', detail: 'It lasts longer' }, { id: '2', label: 'Larch', detail: 'It is cheaper' }]
    const replies = asks
      ? [{ id: `rp-0fc${c}000001`, name: 'A1', at: ago(20), filedAt: ago(20), kind: 'ask', text: 'Both are in the yard today.', from: 'ask', ask, askId: `ask-${c}`, options: choices.map((x) => x.label), choices, placed: true }]
      : SAID.map((text, i) => ({ id: `rp-0fc${c}00000${i + 1}`, name: `A${i + 1}`, at: ago(20 - i), filedAt: ago(20 - i), kind: 'answer', text, from: 'answer', placed: true }))
    const his = { id: `tm-0fc${c}000001`, at: ago(30), text: `Please see to garden job ${c}.`, asks: `Garden job ${c}`, via: 'chat', readsNothing: true, req: 1, round: 'A', replies }
    return { ...thread(ID(k, w), `Garden job ${c}`, [his], 2), ...(asks ? { state: 'needs', ask, askId: `ask-${c}`, needsAt: ago(20), reply: 'Both are in the yard today.', replyAt: ago(20), options: choices } : {}) }
  })) as never)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  undo.push(await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_sweep: true }), await holdSweepMoment(request, walnutHome) as RestoreServerFlags)
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { for (const f of undo.reverse()) await f(request); await cleanLook(request, look) })

const says = (page: Page, walk: Walk, w: Width, patch: Record<string, unknown>) => nodeSays(page.request, look!.lead, ID(walk, w), patch)
/** The node asks again, with one more wood. */
const PINE = { state: 'needs', ask: 'Oak, larch or pine for the gate?', reply: 'Pine came in as well.', options: [{ label: 'Oak' }, { label: 'Larch' }, { label: 'Pine' }], user_kind: 'user_own', user_kind_why: 'Only the user knows which wood he likes' }
const shot = (page: Page, w: Width, name: string) => page.screenshot({ path: `${OUT}/${w}-${name}.png` })
const news = (el: Locator) => el.getByTestId('thread-light-news')
const cardOf = (page: Page, walk: Walk, w: Width) => at(page, 'org-thread').and(page.locator(`[data-thread-id="${ID(walk, w)}"]`)).first()
/** The replies of the thread he acted on, as the server holds them. */
const acted = async (page: Page, walk: Walk, w: Width) => ((await threadsOf(page.request, look!.lead)).find((x) => x.id === ID(walk, w)) as unknown as { messages: Array<{ replies?: Array<{ text: string; acted?: unknown }> }> }).messages.flatMap((m) => m.replies ?? []).filter((r) => r.acted).map((r) => r.text)
const counted = async (page: Page) => Number((await at(page, 'thread-sweep-ack').getAttribute('aria-label'))!.split(' ')[0])
async function open(page: Page, w: Width, walk: Walk): Promise<Locator> {
  await preparePage(page, w < 500 ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1000, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (w < 500) await page.setViewportSize({ width: w, height: 844 })
  else await page.getByTestId('org-rail-fullscreen').click()
  const card = cardOf(page, walk, w)
  await card.getByTestId('org-thread-menu-btn').scrollIntoViewIfNeeded()
  await framesDrawn(page, 12)
  return card
}
/** Every card and answer on the page, for what must not move. */
const all = async (page: Page, card: Locator) => [card, card.getByTestId('org-thread-title').first(), card.getByTestId('org-thread-menu-btn'), ...await card.getByTestId('org-request-response').all(), ...await card.locator('xpath=following-sibling::*[1]').all(), ...await card.locator('xpath=preceding-sibling::*[1]').all()]

for (const w of WIDTHS) {
  test(`${w}: it waits, no press on the card reads it, and the key shows it`, async ({ page }) => {
    const card = await open(page, w, 'answer')
    // The key for both counts what he has had on his screen (had-on-screen.ts).
    for (const words of SAID) { await answer(card, words).scrollIntoViewIfNeeded(); await expect(answer(card, words)).not.toHaveAttribute('data-not-on-screen') }
    const still = await all(page, card), before = await counted(page)
    await expect(key(card, 'Acknowledge all 2')).toBeVisible()
    await shot(page, w, '1-before')
    expect(await moved(page, still, async () => { await says(page, 'answer', w, { state: 'answered', reply: NEW, latest: 'The ladder is back' }); await expect(news(card)).toHaveText('1 new') })).toEqual(still.map(() => 0))
    await expect(card).not.toContainText(NEW)
    await expect.poll(() => counted(page), { message: 'the bar counts it' }).toBe(before + 1)
    expect(await crowded(card)).toEqual([])
    await shot(page, w, '2-came')

    await key(card, 'Acknowledge 2').click()
    for (const words of SAID) await expect(answer(card, words)).toContainText('Acknowledged')
    await expect.poll(() => acted(page, 'answer', w), { timeout: 15_000 }).toEqual([...SAID])
    await expect(news(card)).toHaveText('1 new')
    await expect.poll(() => counted(page), 'the one he has not seen is left').toBe(before - 1)
    await shot(page, w, '3-acknowledged')

    // By its words: the newest answer of a Request is drawn anew as a newer one comes.
    await news(card).scrollIntoViewIfNeeded()
    await framesDrawn(page, 6)
    const places = () => Promise.all([card.getByTestId('org-thread-title').first(), ...SAID.map((words) => answer(card, words))].map((x) => x.boundingBox())), was = await places()
    await news(card).click()
    await expect(answer(card, NEW)).toBeVisible()
    await framesDrawn(page, 10)
    // On the short list of a phone it stood out of his sight, so the list went to it; nothing over it moved by itself.
    const went = (await places()).map((r, i) => [r!.x - was[i]!.x, r!.y - was[i]!.y])
    expect(went).toEqual(was.map(() => [0, w < 500 ? went[0]![1] : 0]))
    await expect(answer(card, NEW)).toBeInViewport()
    await expect(answer(card, NEW)).toContainText('Needs you')
    await expect(news(card)).toHaveCount(0)
    expect(await acted(page, 'answer', w)).toEqual([...SAID])
    await shot(page, w, '4-shown')
  })

  test(`${w}: "Reply to thread..." stays as he acknowledges one of two`, async ({ page }) => {
    const card = await open(page, w, 'two'), reply = key(card, 'Reply to thread\u2026'), still = [card, reply, ...SAID.map((words) => answer(card, words))]
    await expect(reply).toBeVisible()
    await key(answer(card, SAID[0]), 'Acknowledge').scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    expect(await moved(page, still, async () => { await key(answer(card, SAID[0]), 'Acknowledge').click(); await expect(answer(card, SAID[0])).toContainText('Acknowledged') })).toEqual(still.map(() => 0))
    await expect(reply).toBeVisible()
    await shot(page, w, '5-reply-stays')
  })

  test(`${w}: a decision in the place of the one before him`, async ({ page }) => {
    const card = await open(page, w, 'decide'), still = await all(page, card), options = card.getByTestId('org-thread-decision-answer')
    const url = `/api/v1/tasks/${look!.lead}/threads/${ID('decide', w)}`, covers = (await (await page.request.get(url)).json()).thread.replyAt as string
    expect(await moved(page, still, async () => { await says(page, 'decide', w, { ...PINE, covers }); await expect(news(card)).toHaveText('1 new, to decide') })).toEqual(still.map(() => 0))
    await expect(options).toHaveAttribute('inert', '')
    await expect(options).not.toContainText('Pine')
    expect(await crowded(card)).toEqual([])
    await shot(page, w, '6-decision-came')
    const head = (await card.getByTestId('org-thread-head').boundingBox())!
    await page.screenshot({ path: `${OUT}/${w}-6-head.png`, clip: { x: Math.max(0, head.x + head.width - 340), y: head.y, width: 340, height: head.height } })
    await news(card).click()
    await expect(card.getByTestId('org-thread-decision-answer').filter({ hasText: 'Pine' })).not.toHaveAttribute('inert', '')
    await expect(news(card)).toHaveCount(0)
    await framesDrawn(page, 8)
    await shot(page, w, '7-decision-shown')
  })

  test(`${w}: a decision beside the one before him`, async ({ page }) => {
    const card = await open(page, w, 'beside'), options = card.getByTestId('org-thread-decision-answer')
    await says(page, 'beside', w, PINE)
    await expect(news(card)).toHaveText('1 new, to decide')
    await expect(options).toHaveCount(1)
    await expect(options, 'the one before him asks on, and is answered where it stands').not.toHaveAttribute('inert', '')
    await expect(options).not.toContainText('Pine')
    await news(card).click()
    await expect(card.getByRole('button', { name: 'Pine' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Oak' }), 'one of each question').toHaveCount(2)
    await expect(card.locator('[inert] button', { hasText: /Oak|Pine/ })).toHaveCount(0)
    await shot(page, w, '7-beside-shown')
  })

  test(`${w}: out of his sight nothing waits, and the bar's key shows what does`, async ({ page }) => {
    const card = await open(page, w, 'away')
    await says(page, 'away', w, { state: 'answered', reply: NEW })
    await expect(news(card)).toHaveText('1 new')
    await setScroll(page, 100_000)
    await expect(answer(card, NEW)).toHaveCount(1)
    // It is drawn, and its head says so till he has had it on his screen (had-on-screen.ts).
    await answer(card, NEW).scrollIntoViewIfNeeded()
    await expect(news(card)).toHaveCount(0)
    await card.getByTestId('org-thread-menu-btn').scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    // The page behind another one: it rests, and reads its threads as he is back. What came meanwhile is drawn, and waits for no press.
    const shows = (is: 'hidden' | 'visible') => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }, is)
    const [away, more] = ['The pond is full again.', 'And the gate is oiled.'] as const
    await shows('hidden')
    await says(page, 'away', w, { state: 'answered', reply: away })
    await shows('visible')
    await answer(card, away).scrollIntoViewIfNeeded()
    await expect(news(card)).toHaveCount(0)
    // Its head a little under the bar, so it is the next the bar goes to.
    const list = await card.evaluate((el) => { const bar = document.querySelector('[data-testid="org-rail"] [data-thread-list-bar]')!.getBoundingClientRect().bottom; return el.closest('.org-rail-body')!.scrollTop + el.getBoundingClientRect().top - bar - 60 })
    await setScroll(page, list)
    await framesDrawn(page, 8)
    await says(page, 'away', w, { state: 'answered', reply: more })
    await expect(news(card)).toHaveText('1 new')
    await at(page, 'thread-sweep-ack').click()
    await expect(answer(card, more)).toBeInViewport()
    await expect(answer(card, more), 'it is the one the bar went to').toHaveAttribute('data-light-here', '')
    await expect(news(card)).toHaveCount(0)
    expect(await acted(page, 'away', w)).toEqual([])
    await framesDrawn(page, 8)
    await shot(page, w, '8-from-the-bar')
  })

  test(`${w}: By conversation it waits for the item it came to`, async ({ page }) => {
    await open(page, w, 'time')
    await setScroll(page, 0)
    await at(page, 'org-threads-view-time').click()
    if (w < 500) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    const item = at(page, 'thread-time-item').and(page.locator(`[data-thread-id="${ID('time', w)}"]`)).first()
    await item.scrollIntoViewIfNeeded()
    await framesDrawn(page, 12)
    const still = [item, ...SAID.map((words) => answer(item, words)), item.locator('xpath=following-sibling::*[1]')], before = await counted(page)
    expect(await moved(page, still, async () => { await says(page, 'time', w, { state: 'answered', reply: NEW }); await expect(news(item)).toHaveText('1 new') })).toEqual(still.map(() => 0))
    await expect.poll(() => counted(page)).toBe(before + 1)
    expect(await crowded(item)).toEqual([])
    await shot(page, w, '9-conversation-came')
    await news(item).click()
    await expect(answer(item, NEW)).toContainText('Needs you')
    await shot(page, w, '10-conversation-shown')
  })
}
