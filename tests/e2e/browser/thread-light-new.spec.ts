/**
 * An answer that comes while he has the lighter card in sight waits, and the one key "New" of the bar over the list says so (threads_light_card; news-later.ts,
 * useNewsLater.ts), at 1510 and 390 px, made-up garden threads:
 *  1. It comes: every card, answer and key stands where it stood, and is as tall; the bar says "New" and counts it, and no head says it.
 *  2. "Acknowledge 2" reads the two he has in front of him and not that one, on the server too; the key shows it, unread.
 *  3. The field of a Request stands while he acknowledges one of two answers.
 *  4. A decision that takes the place of the one he is about to answer waits: that one stands and answers nothing. One beside it waits too: that one is answered where it stands, and the key shows both.
 *  5. Out of his sight nothing waits: scrolled away and back, or the page drawn anew, all of it is there. The bar's key shows it, then goes to it.
 *  6. By conversation the same, for the one item it came to.
 *  7. A press on an option reads what is drawn: what waits is unread on the server after it, and on the page drawn anew.
 *  8. At 390 and 320 every key over the cards takes its press: "One thread" in Card, where nothing is new and its seat is empty, and those of the List with a "New".
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, crowded, key, moved, wheelToMiddle } from './thread-light-helpers'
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
const WALKS = { answer: 1, two: 2, decide: 3, away: 4, time: 5, press: 6, both: 7, bothTime: 8, beside: 9 } as const
type Walk = keyof typeof WALKS
const code = (walk: Walk, w: Width) => `${WALKS[walk]}${w === 390 ? 2 : 1}`
const ID = (walk: Walk, w: Width) => `th-0fc${code(walk, w)}0000000`
const SAID = ['The hedge is cut back to the wall.', 'The clippings are in the green bag.'] as const, NEW = 'The ladder is back in the shed, and the shed is locked.'
/** Two lines on a narrow card, or its fade has no line to spare. */
const LONG_NAME = ': the hedge along the south wall, its ladder and the bags'
/** Two decisions of one card, each card its own: the same question on two cards is one decision. */
const BOTH = [{ ask: (c: string) => `Which gravel for bed ${c}?`, options: ['Grey gravel', 'Red gravel'] }, { ask: (c: string) => `Which edge for bed ${c}?`, options: ['A stone edge', 'A wooden edge'] }] as const
let look: Look | undefined
const undo: RestoreServerFlags[] = []
test.setTimeout(150_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  fs.mkdirSync(OUT, { recursive: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light new', STAMP, ({ thread }) => WIDTHS.flatMap((w) => (Object.keys(WALKS) as Walk[]).map((k) => {
    const c = code(k, w), asks = k === 'decide' || k === 'beside' || k === 'press', ask = 'Oak or larch for the gate?', choices = [{ id: '1', label: 'Oak', detail: 'It lasts longer' }, { id: '2', label: 'Larch', detail: 'It is cheaper' }]
    const replies = asks
      ? [{ id: `rp-0fc${c}000001`, name: 'A1', at: ago(20), filedAt: ago(20), kind: 'ask', text: 'Both are in the yard today.', from: 'ask', ask, askId: `ask-${c}`, options: choices.map((x) => x.label), choices, placed: true }]
      : SAID.map((text, i) => ({ id: `rp-0fc${c}00000${i + 1}`, name: `A${i + 1}`, at: ago(20 - i), filedAt: ago(20 - i), kind: 'answer', text, from: 'answer', placed: true }))
    if (k === 'both' || k === 'bothTime') {
      const ask = (n: number, q: string, options: string[], more: object = {}) => ({ id: `rp-0fc${c}00000${n}`, name: `A${n}`, at: ago(20 - n), filedAt: ago(20 - n), kind: 'ask', text: 'Both are in stock.', from: 'ask', ask: q, askId: `ask-bed${c}${n}`, options, choices: options.map((label, i) => ({ id: `${i + 1}`, label })), placed: true, ...more })
      const [one, two] = [ask(1, BOTH[0].ask(c), [...BOTH[0].options], { undecided: true, keptOpen: ago(18) }), ask(2, BOTH[1].ask(c), [...BOTH[1].options])]
      return { ...thread(ID(k, w), `Garden job ${c}`, [{ id: `tm-0fc${c}000001`, at: ago(30), text: `Please see to garden job ${c}.`, asks: `Garden job ${c}`, via: 'chat', readsNothing: true, req: 1, round: 'A', replies: [one, two] }], 2), state: 'needs', ask: two.ask, askId: two.askId, needsAt: two.at, options: two.choices, reply: two.text, replyAt: two.at }
    }
    const his = { id: `tm-0fc${c}000001`, at: ago(30), text: `Please see to garden job ${c}.`, asks: `Garden job ${c}`, via: 'chat', readsNothing: true, req: 1, round: 'A', replies }
    return { ...thread(ID(k, w), `Garden job ${c}${k === 'away' ? LONG_NAME : ''}`, [his], 2), ...(asks ? { state: 'needs', ask, askId: `ask-${c}`, needsAt: ago(20), reply: 'Both are in the yard today.', replyAt: ago(20), options: choices } : {}) }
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
const askedOn = async (page: Page, walk: Walk, w: Width) => ((await threadsOf(page.request, look!.lead)).find((x) => x.id === ID(walk, w)) as unknown as { messages: Array<{ replies?: Array<{ kind: string; text?: string; ask?: string; acted?: { how: string; pick?: { label?: string } } }> }> }).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask')
const counted = async (page: Page) => Number((await at(page, 'thread-sweep-ack').getAttribute('aria-label'))!.split(' ')[0])
async function open(page: Page, w: Width, walk: Walk, more: readonly string[] = []): Promise<Locator> {
  await preparePage(page, w < 500 ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1000, theme: 'light' }, [...FLAGS, ...more])
  await openLead(page, look!.project, T.beds[38]!)
  if (w < 500) await page.setViewportSize({ width: w, height: 844 })
  else await page.getByTestId('org-rail-fullscreen').click()
  const card = cardOf(page, walk, w)
  await card.getByTestId('org-thread-menu-btn').scrollIntoViewIfNeeded()
  await framesDrawn(page, 12)
  return card
}
/** The bar says that something new is in the list, no head does, and a press on that key goes to it. */
const inBar = async (page: Page, key: Locator) => { await expect(at(page, 'thread-light-new')).toBeVisible(); await expect(key, 'the head says nothing').toBeHidden() }
const goNew = async (page: Page) => { await at(page, 'thread-light-new').click() }
/** Every card and answer on the page, for what must not move. */
const all = async (page: Page, card: Locator) => [card, card.getByTestId('org-thread-title').first(), card.getByTestId('org-thread-menu-btn'), ...await card.getByTestId('org-request-response').all(), ...await card.locator('xpath=following-sibling::*[1]').all(), ...await card.locator('xpath=preceding-sibling::*[1]').all()]

for (const width of [390, 320]) test(`${width}: every key over the cards takes its press, in Card with no "New" in its seat and in the List with one`, async ({ page }) => {
  const card = await open(page, 390, width === 390 ? 'answer' : 'two', ['threads_card_view'])
  if (width !== 390) await page.setViewportSize({ width, height: 844 })
  /** The keys from the top of the list's bar to the end of `last` that something else lies over, by what is at the middle of each on the screen. */
  const covered = (last: Locator) => last.evaluate((key) => {
    const end = key.getBoundingClientRect().bottom + 4, root = key.closest('.org-threads')!
    return [...root.querySelectorAll<HTMLButtonElement>('button:not([disabled])')].flatMap((b) => {
      const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
      if (r.width < 2 || r.height < 2 || r.bottom > end || b.closest('.org-thread') || b.closest('[aria-hidden="true"]') || getComputedStyle(b).visibility === 'hidden') return []
      const hit = document.elementFromPoint(x, y)
      // What is scrolled behind the panel's own head is not in the list any more.
      return !hit || !root.contains(hit) || b.contains(hit) || hit.contains(b) ? [] : [`${b.textContent?.trim() || b.getAttribute('aria-label')}: ${hit.className}`]
    })
  })
  await at(page, 'org-threads-view-card').click()
  const one = at(page, 'org-threads-card-thread'), on = page.locator('[aria-pressed="true"], [aria-selected="true"], [aria-checked="true"]')
  await expect(one).toBeVisible()
  await framesDrawn(page, 20)
  expect(await covered(one), 'its seat is empty').toEqual([])
  await one.click()
  await expect(one.and(on)).toBeVisible()
  await shot(page, 390, `${width}-card`)
  await at(page, 'org-threads-view-list').click()
  await expect(card).toBeVisible()
  await card.getByTestId('org-thread-menu-btn').scrollIntoViewIfNeeded()
  await framesDrawn(page, 12)
  await says(page, width === 390 ? 'answer' : 'two', 390, { state: 'answered', reply: NEW })
  const news = at(page, 'thread-light-new')
  await expect(news).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 20)
  await shot(page, 390, `${width}-list-new`)
  expect(await covered(news), 'with something new').toEqual([])
})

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
    await inBar(page, news(card))
    const places = () => Promise.all([card.getByTestId('org-thread-title').first(), ...SAID.map((words) => answer(card, words))].map((x) => x.boundingBox())), was = await places()
    await goNew(page)
    await expect(answer(card, NEW)).toBeVisible()
    await framesDrawn(page, 10)
    // On the short list of a phone it stood out of his sight, so the list went to it; nothing over it moved by itself.
    const went = (await places()).map((r, i) => [r!.x - was[i]!.x, r!.y - was[i]!.y])
    expect(went).toEqual(was.map(() => [0, w < 500 ? went[0]![1] : 0]))
    await expect(answer(card, NEW)).toBeInViewport()
    await expect(answer(card, NEW)).toHaveAttribute('data-needs-him')
    await expect(news(card)).toHaveCount(0)
    expect(await acted(page, 'answer', w)).toEqual([...SAID])
    await shot(page, w, '4-shown')
  })

  test(`${w}: the field stays as he acknowledges one of two`, async ({ page }) => {
    const card = await open(page, w, 'two'), reply = card.getByTestId('reply-open-mic').filter({ visible: true }).first(), still = [card, reply, ...SAID.map((words) => answer(card, words))]
    await expect(reply).toBeVisible()
    await key(answer(card, SAID[0]), 'Acknowledge').scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    expect(await moved(page, still, async () => { await key(answer(card, SAID[0]), 'Acknowledge').click(); await expect(answer(card, SAID[0])).toContainText('Acknowledged') })).toEqual(still.map(() => 0))
    await expect(reply).toBeVisible()
    await shot(page, w, '5-reply-stays')
  })

  // One that covers his question takes its place. One asked with no word of it is another question, so the one before him stays his to pick.
  for (const [walk, name] of [['decide', 'a decision in the place of the one before him waits, and that one answers nothing'], ['beside', 'a second decision waits, and then stands beside the one before him']] as const) test(`${w}: ${name}`, async ({ page }) => {
    const card = await open(page, w, walk), still = await all(page, card), options = card.getByTestId('org-thread-decision-answer'), covering = walk === 'decide'
    const url = `/api/v1/tasks/${look!.lead}/threads/${ID(walk, w)}`, covers = covering ? { covers: (await (await page.request.get(url)).json()).thread.replyAt as string } : {}
    expect(await moved(page, still, async () => { await says(page, walk, w, { ...PINE, ...covers }); await expect(news(card)).toHaveText('1 new, to decide') })).toEqual(still.map(() => 0))
    await expect(options).toHaveCount(1)
    if (covering) await expect(options).toHaveAttribute('inert', '')
    else await expect(options, 'the one before him asks on, and is answered where it stands').not.toHaveAttribute('inert', '')
    await expect(options).not.toContainText('Pine')
    expect(await crowded(card)).toEqual([])
    await shot(page, w, `6-${walk}-came`)
    const head = (await card.getByTestId('org-thread-head').boundingBox())!
    await page.screenshot({ path: `${OUT}/${w}-6-${walk}-head.png`, clip: { x: Math.max(0, head.x + head.width - 340), y: head.y, width: 340, height: head.height } })
    await goNew(page)
    const offered = card.getByTestId('org-answer-option').filter({ visible: true })
    await expect(offered, 'each question that asks him with its own options').toContainText([...(covering ? [] : ['Oak', 'Larch']), 'Oak', 'Larch', 'Pine'])
    for (const option of await offered.all()) await expect(option).toBeEnabled()
    await expect(card.locator('[inert]').filter({ has: offered })).toHaveCount(0)
    await expect(news(card)).toHaveCount(0)
    await framesDrawn(page, 8)
    await shot(page, w, `7-${walk}-shown`)
  })

  // That press read the one he had not seen, and it was gone from what is his.
  test(`${w}: his press on an option leaves the one that waits his to read`, async ({ page }) => {
    const card = await open(page, w, 'press'), told = async () => ((await threadsOf(page.request, look!.lead)).find((x) => x.id === ID('press', w)) as unknown as { messages: Array<{ replies?: Array<{ text: string; kind: string; acted?: { how: string } }> }> }).messages.flatMap((m) => m.replies ?? [])
    await says(page, 'press', w, { state: 'answered', reply: NEW })
    await expect(news(card)).toHaveText('1 new')
    await expect(card).not.toContainText(NEW)
    expect((await told()).find((r) => r.text === NEW), 'filed, and his to read').not.toHaveProperty('acted')
    await card.getByTestId('org-answer-option').filter({ hasText: 'Oak' }).click()
    await expect.poll(async () => (await told()).find((r) => r.kind === 'ask')?.acted?.how, { timeout: 15_000 }).toBe('choice')
    expect((await told()).find((r) => r.text === NEW), 'on the server').not.toHaveProperty('acted')
    await shot(page, w, '11-pressed')
    await page.reload()
    const again = cardOf(page, 'press', w)
    await expect(answer(again, NEW)).toHaveAttribute('data-needs-him', { timeout: 60_000 })
    await expect(key(answer(again, NEW), 'Acknowledge')).toBeVisible()
    await again.getByTestId('org-thread-menu-btn').scrollIntoViewIfNeeded()
    await shot(page, w, '12-after-reload')
  })

  // With "1 new" on the card the other decision said it was no longer asked, and its options were dead, while the head said "1 to decide".
  for (const view of ['List', 'By conversation'] as const) test(`${w}, ${view}: of two decisions he answers one; the other stays his to pick, whatever comes`, async ({ page }) => {
    const walk = view === 'List' ? 'both' : 'bothTime', c = code(walk, w), [first, second] = BOTH
    const show = async () => {
      if (view === 'List') return
      await at(page, 'org-threads-view-time').click()
      if (w < 500) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    }
    const optionOf = (label: string) => at(page, view === 'List' ? 'org-thread' : 'thread-time-item').and(page.locator(`[data-thread-id="${ID(walk, w)}"]`)).getByTestId('org-answer-option').filter({ hasText: label, visible: true }).first()
    const card = optionOf(second.options[0]).locator(`xpath=ancestor::*[@data-testid="${view === 'List' ? 'org-thread' : 'thread-time-item'}"][1]`)
    await open(page, w, walk)
    await show()
    await optionOf(first.options[0]).click()
    await expect.poll(async () => (await askedOn(page, walk, w)).filter((r) => r.acted?.how === 'choice').map((r) => [r.ask, r.acted!.pick?.label]), { timeout: 15_000 }).toEqual([[first.ask(c), first.options[0]]])
    await page.reload()
    await expect(optionOf(second.options[0])).toBeVisible({ timeout: 60_000 })
    await optionOf(second.options[0]).scrollIntoViewIfNeeded()
    await framesDrawn(page, 12)
    const waits = async (name: string) => {
      await expect(card).not.toContainText(/No longer asked|Asked again/)
      await expect(card.locator('[inert]').filter({ has: optionOf(second.options[0]) })).toHaveCount(0)
      await expect(optionOf(second.options[1])).toBeEnabled()
      await shot(page, w, `${name}${view === 'List' ? '' : '-conversation'}`)
    }
    // No word on where the thread stands: it waits on, so the question said once more is that question. After "answered" it would be a new one, "Asked again".
    await says(page, walk, w, { reply: NEW })
    await expect(news(card)).toHaveText('1 new')
    await waits('13-answer-came')
    await says(page, walk, w, { state: 'needs', ask: second.ask(c), ask_id: `ask-bed${c}2`, reply: 'And the bags are gone.', options: second.options.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which edge he likes' })
    // The same question, so none to decide beside the one he sees; its new words are a message he has not read.
    await expect(news(card)).toHaveText('2 new')
    await waits('14-asked-once-more')
    // By his wheel to the middle: under the card's pinned name the click itself would scroll the list.
    await wheelToMiddle(optionOf(second.options[1]))
    await framesDrawn(page, 12)
    // Nothing of it moves for words he has not seen: they come under its own once he goes to them.
    expect(await moved(page, [optionOf(second.options[1])], async () => { await optionOf(second.options[1]).click(); await expect(optionOf(second.options[1])).toHaveAttribute('data-chosen', 'true') }), 'his pick moves nothing').toEqual([0])
    await expect.poll(async () => (await askedOn(page, walk, w)).filter((r) => r.acted?.how === 'choice').map((r) => r.acted!.pick?.label), { timeout: 15_000 }).toEqual([first.options[0], second.options[1]])
    await shot(page, w, `15-picked${view === 'List' ? '' : '-conversation'}`)
    // Whatever came is on the card once he opens it.
    await goNew(page)
    await expect(card).toContainText(NEW)
    await expect(card).toContainText('And the bags are gone.')
    await shot(page, w, `16-shown${view === 'List' ? '' : '-conversation'}`)
  })

  test(`${w}: out of his sight nothing waits, and the bar's key shows what does`, async ({ page }) => {
  const card = await open(page, w, 'away')
  await says(page, 'away', w, { state: 'answered', reply: NEW })
  await expect(news(card)).toHaveText('1 new')
  await shot(page, w, '8-long-name')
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
    await goNew(page)
    await expect(answer(item, NEW)).toHaveAttribute('data-needs-him')
    await shot(page, w, '10-conversation-shown')
  })
}
