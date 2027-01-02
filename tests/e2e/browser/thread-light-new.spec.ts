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
 *  8. At 390 and 320, in every view, no key over the cards meets another or a card's, with "New" and without; a press on the middle of "New" opens what came. In a wide row the same,
 *     with the eye, the switch of the two ways and "Hide all acknowledged" in it.
 *  9. In Card, "1 new on this" opens what came as "New" does, and both go once he has had it.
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
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_card_view', 'threads_watch_bar', 'threads_light_card'])]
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

/** What stands wrong around the keys over the cards (the bar's own, and the row over one card): two that meet, one cut by another or by a card's, and one whose middle something else takes. */
const met = (page: Page) => page.evaluate(() => {
  const root = [...document.querySelectorAll<HTMLElement>('.org-threads')].find((x) => x.getBoundingClientRect().width > 0)!, bar = root.querySelector('.thread-list-bar')!
  const line = root.querySelector('.thread-light-where[data-on]'), ground = Math.max(bar.getBoundingClientRect().bottom, line ? line.getBoundingClientRect().bottom : 0), counts = bar.querySelector('.thread-light-keys-line')!
  const name = (b: Element) => b.getAttribute('data-testid') || b.textContent?.trim() || String(b.getAttribute('class'))
  /** What of `b` is in sight: less what its scrollers cut, and what lies under the bar. */
  const box = (b: Element) => {
    const r = b.getBoundingClientRect(), is = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    for (let el = b.parentElement; el; el = el.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(el).overflowY)) { const v = el.getBoundingClientRect(); is.left = Math.max(is.left, v.left); is.right = Math.min(is.right, v.right); is.top = Math.max(is.top, v.top); is.bottom = Math.min(is.bottom, v.bottom) }
    if (!bar.contains(b)) is.top = Math.max(is.top, ground)
    else if (!counts.contains(b) && is.bottom > counts.getBoundingClientRect().top) is.bottom = is.top
    return is
  }
  const at = (b: Element) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) }
  const all = [...root.querySelectorAll<HTMLElement>('button:not([disabled]), label')].filter((b) => box(b).right - box(b).left > 2 && box(b).bottom - box(b).top > 2 && !b.closest('[aria-hidden="true"]') && getComputedStyle(b).visibility !== 'hidden')
  const keys = all.filter((b) => b.closest('.thread-list-bar, .one-card-nav')), cards = all.filter((b) => !keys.includes(b))
  const over = (x: Element, y: Element) => { const a = box(x), b = box(y); return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5 }
  const pairs = keys.flatMap((a, i) => [...keys.slice(i + 1), ...cards].filter((b) => !a.contains(b) && !b.contains(a) && over(a, b)).map((b) => `${name(a)} meets ${name(b)}`))
  // Wider than the list, it makes the list scroll sideways, and its keys go out at the left.
  let list: HTMLElement | null = root
  while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
  const end = list!.getBoundingClientRect().left + list!.clientWidth - list!.scrollLeft, wide = list!.scrollWidth > list!.clientWidth ? [...list!.querySelectorAll('*')].filter((b) => b.getBoundingClientRect().right > end + 0.5).slice(0, 8).map((b) => `${name(b).slice(0, 40)} (${b.getAttribute('class')}) ends ${Math.round(b.getBoundingClientRect().right - end)} px past the list`) : []
  // A card's key in sight that something of the bar lies over: the press goes there.
  const under = cards.filter((b) => { const r = b.getBoundingClientRect(), y = r.top + r.height / 2, is = box(b); return y > is.top && y < is.bottom && !!at(b)?.closest('.thread-list-bar') }).map((b) => `${name(b)} is under ${at(b)?.className}`)
  return [...pairs, ...wide, ...under, ...keys.filter((b) => !b.contains(at(b))).map((b) => `${name(b)} is under ${at(b)?.className}`)]
})
/** All of `el` is on the screen, under nothing. */
const sees = (el: Locator) => el.evaluate((x) => { const r = x.getBoundingClientRect(); return [r.top + 2, r.bottom - 2].every((y) => { const hit = document.elementFromPoint(r.left + 8, y); return !!hit && (x === hit || x.contains(hit)) }) })
const VIEWS = { 'Card, one request': 'org-threads-card-request', 'Card, one thread': 'org-threads-card-thread', List: 'list', Tree: 'tree', 'Time, by thread': 'By thread', 'Time, by conversation': 'By conversation' } as const
type View = keyof typeof VIEWS
async function goView(page: Page, view: View, narrow: boolean): Promise<void> {
  const goes = VIEWS[view]
  if (view.startsWith('Card')) { await at(page, 'org-threads-view-card').click(); await at(page, goes).click() }
  else if (!view.startsWith('Time')) await at(page, `org-threads-view-${goes}`).click()
  else {
    await at(page, 'org-threads-view-time').click()
    if (narrow) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText(goes).click() } else await at(page, `org-threads-time-${goes === 'By thread' ? 'thread' : 'conversation'}`).click()
  }
  await framesDrawn(page, 20)
}

for (const width of [390, 320]) for (const view of Object.keys(VIEWS) as View[]) test(`${width}, ${view}: "New" and every key by it stand apart, and its press opens what came`, async ({ page }) => {
   await open(page, 390, width === 390 ? 'answer' : 'two', ['threads_card_view'])
  if (width !== 390) await page.setViewportSize({ width, height: 844 })
  await goView(page, view, true)
  const name = `8-${width}-${view.replace(/\W+/g, '-').toLowerCase()}`, words = `The gate is oiled, seen from ${name}.`
  const first = page.locator('.org-threads [data-thread-id]').filter({ visible: true }).first(), bar = page.locator('.org-threads .thread-list-bar'), news = at(page, 'thread-light-new')
  await expect(first).toBeVisible()
  await shot(page, 390, `${name}-before`)
  expect.soft(await met(page), 'nothing new').toEqual([])
  const still = [bar, first, ...await bar.locator('button').filter({ visible: true }).all(), ...await page.locator('.one-card-nav button').all()], to = (await first.getAttribute('data-thread-id'))!, n = await counted(page)
  // The Tree draws no card, so nothing waits on one: the counts say it.
  const comes = async () => { await nodeSays(page.request, look!.lead, to, { reply: words }); if (view === 'Tree') await expect.poll(() => counted(page), { timeout: 30_000 }).toBeGreaterThan(n); else await expect(news).toBeVisible({ timeout: 30_000 }) }
  expect.soft(await moved(page, still, comes), 'nothing moves as it comes').toEqual(still.map(() => 0))
  await shot(page, 390, `${name}-new`)
  expect.soft(await met(page), 'with something new').toEqual([])
  if (view === 'Tree') return
  if (!view.startsWith('Card')) {
    // At every place of the list, a card's last row passing by: 30 px at a time, as long as it is there.
    const list = (await bar.boundingBox())!, wrong: string[] = []
    let steps = 0
    await page.mouse.move(list.x + list.width / 2, 480)
    for (; steps < 20 && await news.isVisible(); steps++) { await page.mouse.wheel(0, 30); await framesDrawn(page, 8); wrong.push(...(await met(page)).map((x) => `${(steps + 1) * 30} px down: ${x}`)) }
    await shot(page, 390, `${name}-scrolled`)
    expect(steps, 'scrolled by with it there').toBeGreaterThan(5)
    expect.soft(wrong, 'as the cards scroll by').toEqual([])
    // What he scrolled to he has had once it stood there a moment: nothing is left to press for.
    await framesDrawn(page, 90)
    if (!await news.isVisible()) return
  }
  const k = (await news.boundingBox())!, came = page.locator('.org-threads').getByText(words).first()
  await page.mouse.click(k.x + k.width / 2, k.y + k.height / 2)
  await expect(came).toBeVisible()
  // What came to the same card in the view before this one and was never in his sight comes first: one press each.
  for (let i = 0; i < 6 && !(await sees(came)); i++) { await framesDrawn(page, 20); if (await sees(came) || !await news.isVisible()) break; await news.click() }
  expect(await sees(came), 'all its words').toBe(true)
  expect(await page.locator('.org-threads').evaluate((el) => { let at: HTMLElement | null = el as HTMLElement; while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement; return at!.scrollLeft }), 'never sideways').toBe(0)
  await framesDrawn(page, 20)
  await shot(page, 390, `${name}-opened`)
  expect.soft(await met(page), 'opened').toEqual([])
})

test('a wide row: no key lies on another, with watched threads and without, and the name of the card he is on has the room that is free', async ({ page }) => {
  test.setTimeout(300_000)
  await open(page, 1510, 'answer')
  let cleared = false
  const wrong: string[] = []
  for (const watched of [[], ['time', 'press', 'decide', 'away']] as Walk[][]) {
    for (const walk of watched) expect((await page.request.patch(`/api/v1/tasks/${look!.lead}/threads/${ID(walk, 1510)}`, { data: { watch: true } })).ok()).toBe(true)
    for (const column of [true, false]) {
      await page.setViewportSize({ width: 1568, height: 995 })
      if (column && !await at(page, 'thread-places-away').count()) { await at(page, 'thread-places-key').click(); await page.getByTestId('thread-places-column-on').click() }
      if (!column) await at(page, 'thread-places-away').click()
      for (const view of ['List', 'Time, by thread', 'Time, by conversation'] as View[]) {
        await goView(page, view, false)
        // What he pressed away brings "Hide all acknowledged", the widest the row is.
        if (!cleared) { await page.locator('.org-threads').getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).first().click(); cleared = true }
        const list = (await at(page, 'thread-list-bar').boundingBox())!
        await page.mouse.move(list.x + 300, 700)
        await page.mouse.wheel(0, 420)
        for (const width of [1568, 1280]) {
          await page.setViewportSize({ width, height: 995 })
          await framesDrawn(page, 30)
          const when = `${width}, ${view}, ${column ? 'the column of places' : 'no column'}, ${watched.length} watched`
          await shot(page, 1510, `9-${when.replace(/\W+/g, '-').toLowerCase()}`)
          // "Hide all acknowledged" as it stands once he has something to hide, wherever this row has it.
          await at(page, 'thread-light-clear').evaluateAll((all) => all.forEach((x) => { (x as HTMLButtonElement).disabled = false; x.removeAttribute('data-seat'); x.removeAttribute('aria-hidden') }))
          wrong.push(...(await met(page)).map((x) => `${when}: ${x}`))
          const room = await at(page, 'thread-light-where').evaluate((el) => el.clientWidth), name = await at(page, 'thread-light-where').locator('.thread-light-where-name').evaluate((el) => (getComputedStyle(el).visibility === 'hidden' ? 999 : el.clientWidth))
          if (room < 76 || (width === 1568 && !watched.length && name < 60)) wrong.push(`${when}: ${room} px for where he is, ${name} for the name`)
        }
      }
    }
  }
  expect(wrong).toEqual([])
})

test('at every width of the list no key of the bar lies on another: 320 to 1400 px, every view, the column of places open and folded', async ({ page }) => {
  test.setTimeout(900_000)
  await open(page, 1510, 'answer', ['threads_card_view'])
  await page.setViewportSize({ width: 2400, height: 995 })
  const list = page.locator('.org-threads'), bar = at(page, 'thread-list-bar'), wrong: string[] = [], gave = new Map<string, number>()
  const wide = (px: number) => list.evaluate((el, px) => { let box = el as HTMLElement; while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!; box.style.cssText = px ? `width:${px}px;max-width:none;box-sizing:border-box` : '' }, px)
  const widthOf = () => bar.evaluate((el) => (el as HTMLElement).offsetWidth)
  await page.locator('.org-threads').getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).first().click()
  for (const watched of [false, true]) {
    if (watched) for (const walk of ['time', 'press', 'decide', 'away'] as Walk[]) expect((await page.request.patch(`/api/v1/tasks/${look!.lead}/threads/${ID(walk, 1510)}`, { data: { watch: true } })).ok()).toBe(true)
    for (const column of [true, false]) {
      await wide(0)
      await framesDrawn(page, 10)
      if (column && !await at(page, 'thread-places-away').count()) { await at(page, 'thread-places-key').click(); await page.getByTestId('thread-places-column-on').click() }
      if (!column) await at(page, 'thread-places-away').click()
      for (const view of (watched ? ['List', 'Time, by conversation'] : Object.keys(VIEWS)) as View[]) {
        await wide(0)
        await framesDrawn(page, 10)
        await goView(page, view, false)
        await wide(1500)
        await framesDrawn(page, 10)
        const beside = 1500 - await widthOf()
        let named = 0
        // Scrolled, so the card's name stands in the bar too.
        const top = (await bar.boundingBox())!
        const on = () => at(page, 'thread-light-where').evaluateAll((all) => all.some((x) => x.hasAttribute('data-on')))
        await page.mouse.move(top.x + 150, 700)
        for (let px = 1400; px >= 320; px -= 20) {
          await wide(px + beside)
          await framesDrawn(page, 5)
          if (view !== 'Tree' && !await on()) { await page.mouse.wheel(0, 300); await framesDrawn(page, 12) }
          const is = await widthOf(), when = `${view}, ${column ? 'column' : 'no column'}, ${watched ? 'watched' : 'none watched'}, ${is} px`
          // "Hide all acknowledged" and "New" as they stand once there is something for them, wherever this row has them.
          for (const fresh of [false, true]) {
            await at(page, 'thread-light-clear').evaluateAll((all) => all.forEach((x) => { (x as HTMLButtonElement).disabled = false; x.removeAttribute('data-seat'); x.removeAttribute('aria-hidden') }))
            await bar.evaluate((el, fresh) => { const seat = el.querySelector('.thread-light-new'), key = seat?.querySelector('button'); if (!seat || !key) return; seat.toggleAttribute('data-on', fresh); key.toggleAttribute('data-seat', !fresh); key.disabled = !fresh; if (fresh) key.removeAttribute('aria-hidden'); else key.setAttribute('aria-hidden', 'true') }, fresh)
            wrong.push(...(await met(page)).map((x) => `${when}${fresh ? ', New' : ''}: ${x}`))
          }
          if (await on()) named += 1
          // A count of one digit more (9, then 10) changes no height of the row, and nothing meets then either.
          const tall = () => bar.evaluate((el) => (el as HTMLElement).offsetHeight), was = await tall()
          const counts = (more: boolean) => bar.evaluate((el, more) => { for (const key of el.querySelectorAll<HTMLElement>('.thread-light-key > .btn-reserve')) { const says = key.firstElementChild!; if (more) { key.dataset.was = key.dataset.r1; key.dataset.said = says.textContent!; key.dataset.r1 = `1${key.dataset.r1}`; says.textContent = `1${says.textContent}` } else { key.dataset.r1 = key.dataset.was; says.textContent = key.dataset.said! } } }, more)
          await counts(true)
          await framesDrawn(page, 4)
          if (await tall() !== was) wrong.push(`${when}: ${was} px tall, ${await tall()} with a digit more`)
          wrong.push(...(await met(page)).map((x) => `${when}, a digit more: ${x}`))
          await counts(false)
          const gives = `${view}, ${column}, ${watched}: ${await bar.getAttribute('data-gives') || 'nothing'}`
          if (!gave.has(gives)) gave.set(gives, is)
          if ([1400, 1180, 1000, 860, 700, 500].includes(px)) await shot(page, 1510, `11-${when.replace(/\W+/g, '-').toLowerCase()}`)
        }
        // (The Tree draws no card, and a card of the Card view scrolls in its own box: no name leaves the top there.)
        if (view !== 'Tree' && !view.startsWith('Card') && named < 20) wrong.push(`${view}: the name stood in the bar at ${named} widths only`)
      }
    }
  }
  fs.writeFileSync(`${OUT}/11-gives.txt`, [...gave].map(([k, v]) => `${k} from ${v} px down`).join('\n'))
  expect(wrong).toEqual([])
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

// (Last: it puts more answers on the cards of the cases above.)
for (const width of [1568, 1280]) test(`${width}, Card, one thread: "1 new on this" opens what came, and goes once it has been on his screen, by either key`, async ({ page }) => {
  await open(page, 1510, 'answer')
  await page.setViewportSize({ width, height: 995 })
  await goView(page, 'Card, one thread', false)
  const shown = () => page.locator('.one-card [data-thread-id]').first().getAttribute('data-thread-id'), fresh = at(page, 'one-card-fresh')
  // A short card, on which an answer is in his sight as it is drawn, and one with two decisions.
  for (const walk of ['both', width === 1568 ? 'answer' : 'two'] as Walk[]) {
    for (let i = 0; i < 62 && await shown() !== ID(walk, 1510); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 3) }
    expect(await shown()).toBe(ID(walk, 1510))
    for (const by of ['thread-light-new', 'one-card-fresh'] as const) {
      const words = `The path is swept, seen by ${by} at ${width}.`
      await says(page, walk, 1510, { reply: words })
      await expect(at(page, 'thread-light-new')).toBeVisible({ timeout: 30_000 })
      // An answer of another case over what he sees is said first, in the same place.
      for (let i = 0; i < 6 && await at(page, 'one-card-above').count(); i++) { await at(page, 'one-card-above').click(); await framesDrawn(page, 30) }
      await expect(fresh).toContainText('1 new on this')
      await framesDrawn(page, 10)
      await at(page, by).click()
      // The answer itself: the head of the card says its words too.
      const came = page.locator('.one-card .org-request-response').getByText(words)
      await expect.poll(async () => await came.count() > 0 && sees(came.first())).toBe(true)
      await expect(fresh, `${walk}, ${by}: he has had it`).toHaveCount(0)
      await expect(at(page, 'thread-light-new')).toBeHidden()
      await shot(page, 1510, `10-${width}-${walk}-${by}`)
    }
  }
})
