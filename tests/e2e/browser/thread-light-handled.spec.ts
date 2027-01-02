/**
 * What the reader is through with on the lighter thread card (threads_light_card), at 1568 and 390 px, made-up threads:
 *  1. The line at the card's top opens to one line for each Request of it; a press opens that one, Expand all every one: its title, the user's words, each answer with its time alone, and its field.
 *     Words begun in such a field stay with the Request as the line folds, and after a reload.
 *  2. A press on "Acknowledged" puts that answer in its Request's line now; opened, the answer says its time alone and its menu brings it back.
 *  3. A decision he picked: a check where the number stood, its last row the Request's field, and what he sends from it stands under it.
 *     A card with nothing else on it starts as that one line too, in its group and in Watching; his press opens it, and it is one line as he comes back.
 *  4. By the Requests open on it a card has "New request", no field at its foot, or a plain field for the thread.
 *  5. Thirty Requests in the line: it opens, and the list scrolls over them.
 *  6. On a phone a press on an answer shows its menu, and the next press on another moves it there.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, key, moved, wheelToMiddle } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_light_card', 'threads_layers']
const WIDTHS = [1568, 390] as const
type Width = (typeof WIDTHS)[number]
const WALKS = { line: 1, did: 2, pick: 3, none: 4, many: 5, one: 6, tap: 7, seen: 8 } as const
type Walk = keyof typeof WALKS
const code = (walk: Walk, w: Width) => `${WALKS[walk]}${w === 390 ? 2 : 1}`
const ID = (walk: Walk, w: Width) => `th-0fa${code(walk, w)}0000000`
const DONE = ['Mow the lawn', 'Rake the path'] as const, HEDGE = 'The hedge is cut back.', LADDER = 'The ladder is in the shed.', GATE = 'Which gate goes in?'
let look: Look | undefined, release: RestoreServerFlags | undefined
test.setTimeout(150_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light handled', STAMP, ({ thread }) => WIDTHS.flatMap((w) => (Object.keys(WALKS) as Walk[]).map((k) => {
    const c = code(k, w)
    let n = 0
    const asked = (req: number, title: string, min: number, answers: readonly string[], done: boolean | 'first', more: object = {}) => ({
      id: `tm-0fa${c}0000${String(req).padStart(2, '0')}1`, at: ago(min), text: `Please ${title.toLowerCase()}.`, asks: title, via: 'chat', readsNothing: true, req, round: 'A',
      replies: answers.map((text, i) => ({ id: `rp-0fa${c}0000${String(++n).padStart(3, '0')}`, name: `A${i + 1}`, at: ago(min - 1 - i), filedAt: ago(min - 1 - i), kind: 'answer', text, from: 'answer', placed: true, ...(done === true || (done === 'first' && !i) ? { acted: { how: 'ack', at: ago(min - 3) } } : {}), ...more })),
    })
    const old = DONE.map((title, i) => asked(i + 1, title, 90 - i * 10, [`${title}: done.`], true)), ask = { from: 'ask', kind: 'ask', ask: GATE, askId: `ak-0fa${c}000001`, options: ['The oak one', 'The iron one'] }
    const gate = asked(4, 'Hang the gate', 30, ['Both gates fit the post.'], false, ask)
    const rows = k === 'none' || k === 'seen' ? old
      : k === 'one' ? [...old, asked(3, 'Trim the hedge', 40, [HEDGE], false)]
        : k === 'many' ? [...Array.from({ length: 30 }, (_, i) => asked(i + 1, `Weed bed ${i + 1}`, 300 - i * 5, [`Bed ${i + 1} is weeded.\n\n- The roots are out.\n- The soil is raked.`], true)), asked(31, 'Trim the hedge', 40, [HEDGE], false)]
          : k === 'pick' ? [...old, asked(3, 'Trim the hedge', 40, [HEDGE], false), gate]
            : [...old, asked(3, 'Trim the hedge', 40, [HEDGE, 'The clippings are bagged.'], false), asked(4, 'Put it all away', 30, [LADDER], false)]
    const t = thread(ID(k, w), `Garden ${k} ${c}`, rows, 2)
    return { ...t, ...(k === 'seen' ? { watched: { by: 'human', at: ago(100) } } : {}), ...(k === 'line' ? { branchOf: { id: T.frame, by: 'agent', at: ago(600), via: 'said' } } : {}), ...(k === 'pick' ? { state: 'needs', ask: GATE, askId: ask.askId, needsAt: ago(29), user_kind: 'user_own', user_kind_why: 'only the owner knows', options: ask.options.map((label, i) => ({ id: `o${i + 1}`, label })) } : {}) }
  })) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const cardOf = (page: Page, walk: Walk, w: Width) => at(page, 'org-thread').and(page.locator(`[data-thread-id="${ID(walk, w)}"]`)).first()
async function open(page: Page, width: Width, walk: Walk): Promise<Locator> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1100, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  else await page.getByTestId('org-rail-fullscreen').click()
  const card = cardOf(page, walk, width)
  await card.scrollIntoViewIfNeeded()
  await framesDrawn(page, 10)
  return card
}
async function reload(page: Page, width: Width, walk: Walk): Promise<Locator> {
  if (width > 500) await page.getByTestId('org-rail-fullscreen').click()
  return open(page, width, walk)
}
const line = (card: Locator) => card.getByTestId('org-thread-handled'), list = (card: Locator) => card.getByTestId('org-thread-handled-list')
const request = (card: Locator, title: string) => card.locator('li.is-request').filter({ has: card.page().getByText(title, { exact: true }) })
/** The field of a Request, shut or open. */
const own = (li: Locator) => li.getByTestId('org-thread-box-reply').first()
/** In the middle of the list by his wheel: the list holds the place he had against any other scroll. */
const inSight = wheelToMiddle

for (const width of WIDTHS) {
  const narrow = width < 500
  test(`${width}: Expand all in the line at the top opens each Request whole, and his words in one stay with it`, async ({ page }) => {
    let card = await open(page, width, 'line')
    await inSight(line(card))
    await shot(page, card, `light-handled-${width}-shut`)
    expect(await moved(page, [card.getByTestId('org-thread-head'), line(card)], async () => { await line(card).click(); await expect(list(card)).toBeVisible() }), 'the line stays where he pressed it').toEqual([0, 0])
    await card.getByTestId('org-request-all').click()
    for (const title of DONE) {
      const one = request(list(card), title)
      await expect(one).toContainText(`Please ${title.toLowerCase()}.`)
      await expect(one).toContainText(`${title}: done.`)
      await expect(own(one), 'its own field').toBeVisible()
    }
    await expect(list(card), 'the time alone').not.toContainText('Acknowledged')
    await expect(key(list(card), 'Undo')).toHaveCount(0)
    await expect(card.getByTestId('org-request-all')).toHaveText('Collapse all')
    await shot(page, card, `light-handled-${width}-open`)
    // What he writes there moves nothing over it, and nothing of its Request folds.
    const mow = request(list(card), DONE[0]), still = [line(card), mow, answer(mow, `${DONE[0]}: done.`), request(list(card), DONE[1])]
    await inSight(own(mow))
    expect(await moved(page, still, async () => { await own(mow).click(); await page.keyboard.type('And the edge along the wall') }), 'nor anything under it').toEqual([0, 0, 0, 0])
    await expect(mow.locator('textarea')).toHaveValue('And the edge along the wall')
    await line(card).click()
    await expect(list(card)).toHaveCount(0)
    await expect(request(card, DONE[0]).locator('textarea'), 'folded, his words stand by themselves').toHaveValue('And the edge along the wall')
    card = await reload(page, width, 'line')
    await expect(request(card, DONE[0]).locator('textarea'), 'and after a reload').toHaveValue('And the edge along the wall')
    // What his unsent words are written under stands with them (unsent-in.ts); the other handled Requests are in the line.
    await expect(answer(card, `${DONE[0]}: done.`), 'the answer over his words').toHaveCount(1)
    await expect(answer(card, `${DONE[1]}: done.`), 'the rest is in the line').toHaveCount(0)
    await shot(page, card, `light-handled-${width}-words`)
  })

  for (const view of ['list', 'thread'] as const) test(`${width}, ${view === 'list' ? 'List' : 'By thread'}: the line at the top opens to one line for each Request, and a press opens that one`, async ({ page }) => {
    let card = await open(page, width, 'line')
    if (view === 'thread') {
      // A narrow list has the two orders of Time in a menu: chosen while it is wide.
      await page.setViewportSize({ width: 1568, height: 1100 })
      await page.getByTestId('org-threads-view-time').click()
      const by = page.getByTestId('org-threads-time-thread').filter({ visible: true }), menu = page.getByText(/^By (thread|conversat)/).filter({ visible: true }).first()
      await expect(by.or(menu).first()).toBeVisible()
      if (await by.count()) await by.click()
      else { await menu.click(); await page.getByRole('menuitemradio', { name: 'By thread' }).or(page.getByRole('option', { name: 'By thread' })).or(page.getByRole('menuitem', { name: 'By thread' })).first().click() }
      if (width < 500) await page.setViewportSize({ width, height: 844 })
      card = page.locator(`[data-thread-id="${ID('line', width)}"]:not([data-copy])`).filter({ has: page.getByTestId('org-thread-handled') }).first()
      await framesDrawn(page, 20)
      await shot(page, page.locator('body'), `light-lines-thread-${width}-before`)
    }
    await expect(line(card)).toBeVisible()
    await inSight(line(card))
    const head = card.getByTestId('org-thread-head').first(), over = [...(await head.count() ? [head] : []), line(card)], still = over.map(() => 0), names = list(card).getByTestId('org-thread-box-line'), one = (i: number) => request(list(card), DONE[i]!)
    expect(await moved(page, over, async () => { await line(card).click(); await expect(list(card)).toBeVisible() }), 'nothing over it moves').toEqual(still)
    await shot(page, card, `light-lines-${view}-${width}-open`)
    await expect(names, 'a line each').toHaveCount(DONE.length)
    for (const [i, title] of DONE.entries()) { await expect(names.nth(i)).toContainText(title); expect((await one(i).boundingBox())!.height, 'one line').toBeLessThanOrEqual(56); await expect(one(i)).not.toContainText(`${title}: done.`) }
    // A press opens that one, where it stands.
    const nameAt = async (k: number) => (await one(k).getByText(DONE[k]!, { exact: true }).first().boundingBox())!.y
    for (const k of [1, 0]) {
      const was = await nameAt(k)
      expect(await moved(page, over, async () => { await one(k).getByTestId('org-thread-box-line').click(); await expect(one(k)).toContainText(`${DONE[k]}: done.`) }), 'it opens downwards').toEqual(still)
      expect(Math.abs(await nameAt(k) - was), 'its name where he pressed it').toBeLessThanOrEqual(2)
      if (k) { await one(k).getByTestId('org-thread-box-less').click(); await expect(names, 'its name folds it again').toHaveCount(DONE.length) }
    }
    await expect(one(1), 'the other is a line still').not.toContainText(`${DONE[1]}: done.`)
    await shot(page, card, `light-lines-${view}-${width}-one`)
    // The line shut and opened again: what he had opened is open.
    await line(card).click()
    await expect(list(card)).toHaveCount(0)
    await line(card).click()
    await expect(one(0), 'what he opened stands').toContainText(`${DONE[0]}: done.`)
    await expect(names).toHaveCount(1)
    const all = card.getByTestId('org-request-all')
    expect(await moved(page, over, async () => { await all.click(); await expect(one(1)).toContainText(`${DONE[1]}: done.`) }), 'Expand all moves nothing over it').toEqual(still)
    await expect(all).toHaveText('Collapse all')
    await shot(page, card, `light-lines-${view}-${width}-all`)
    await all.click()
    await expect(names, 'and each is a line again').toHaveCount(DONE.length)
  })

  test(`${width}: a press on Acknowledged folds that answer, and its menu brings it back`, async ({ page }) => {
    const card = await open(page, width, 'did'), hedge = answer(card, HEDGE), over = [card.getByTestId('org-thread-head'), request(card, 'Trim the hedge').locator('.org-request-title')]
    await inSight(hedge)
    expect(await moved(page, [...over, hedge, answer(card, LADDER)], async () => { await key(hedge, 'Acknowledge').click(); await expect(hedge.getByTestId('org-response-fold')).toBeVisible() })).toEqual([0, 0, 0, 0])
    await shot(page, card, `light-handled-${width}-acknowledged`)
    await hedge.getByTestId('org-response-fold').click()
    await expect(hedge).toHaveCount(0)
    await expect(answer(card, 'The clippings are bagged.'), 'what he has not read stays').toBeVisible()
    await shot(page, card, `light-handled-${width}-folded`)
    await request(card, 'Trim the hedge').getByTestId('org-request-read').click()
    await expect(hedge).toBeVisible()
    await expect(hedge).not.toContainText('Acknowledged')
    await expect(key(hedge, 'Undo')).toHaveCount(0)
    await shot(page, card, `light-handled-${width}-folded-open`)
    await hedge.hover()
    await hedge.getByTestId('org-thread-box-more').click()
    await page.getByTestId('org-thread-box-menu').getByRole('menuitem', { name: 'Mark unread' }).click()
    await expect(key(hedge, 'Acknowledge'), 'his to read again').toBeVisible()
  })

  test(`${width}: what he writes under a decision he picked has the one field, and his words go under it`, async ({ page }) => {
    const card = await open(page, width, 'pick'), gate = request(card, 'Hang the gate'), words = 'Paint it green before it goes in.'
    await inSight(gate.getByTestId('org-answer-option').first())
    const option = gate.getByTestId('org-answer-option').first(), question = gate.getByTestId('org-thread-decision-question')
    expect(await moved(page, [question, option, gate], async () => { await option.click(); await expect(option).toHaveAttribute('data-chosen', 'true'); await framesDrawn(page, 90) }), 'his pick moves nothing').toEqual([0, 0, 0])
    await shot(page, card, `light-handled-${width}-picked`)
    expect(await option.locator('.light-option-tick').evaluate((e) => getComputedStyle(e).backgroundColor), 'a check where its number stood').not.toBe('rgba(0, 0, 0, 0)')
    // The row under the options is the field of the Request: pressed, it is as tall as it was.
    expect(await moved(page, [question, option, gate], async () => { await gate.getByTestId('org-decision-own-reply').click(); await expect(gate.locator('textarea').filter({ visible: true })).toBeFocused(); await page.keyboard.type(words.slice(0, 9), { delay: 20 }) })).toEqual([0, 0, 0])
    await page.keyboard.type(words.slice(9), { delay: 20 })
    await expect(gate.locator('textarea').filter({ visible: true })).toHaveValue(words)
    await expect(gate.locator('textarea').filter({ visible: true })).toBeFocused()
    await shot(page, card, `light-handled-${width}-under`)
    await page.keyboard.press('Enter')
    await expect(gate.getByText(words)).toHaveCount(1)
    await framesDrawn(page, 20)
    await expect(option, 'his pick stands').toHaveAttribute('data-chosen', 'true')
    await shot(page, card, `light-handled-${width}-under-sent`)
  })

  test(`${width}: the foot is for a new Request with several open, none with one, plain with none; and the parent thread is in the menu`, async ({ page }) => {
    const several = await open(page, width, 'did'), none = cardOf(page, 'none', width), one = cardOf(page, 'one', width)
    await expect(several.getByTestId('org-thread-reply-key')).toHaveText('New request')
    await expect(one.getByTestId('org-thread-reply-key')).toHaveCount(0)
    // A card he is through with is a line under its group.
    const done = page.locator('[data-testid="org-thread-group"][data-group="finished"]').first()
    if (await done.getAttribute('data-open') !== 'true') await done.getByTestId('org-thread-group-head').click()
    const show = none.getByTestId('org-thread-show')
    if (await show.count()) await show.click()
    await none.scrollIntoViewIfNeeded()
    const plain = none.getByTestId('org-thread-reply-key')
    await expect(plain).toHaveText('')
    await expect(plain.getByRole('textbox')).toHaveAccessibleName('Write in this thread')
    await shot(page, none, `light-handled-${width}-none`)
    await one.scrollIntoViewIfNeeded()
    await shot(page, one, `light-handled-${width}-one`)
    await one.getByTestId('org-thread-menu-btn').click()
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: 'New request\u2026' }).click()
    await expect(one.getByTestId('org-thread-light-foot').locator('textarea')).toBeFocused()
    await page.keyboard.press('Escape')
    const child = cardOf(page, 'line', width)
    await child.getByTestId('org-thread-menu-btn').click()
    await shot(page, page.locator('body'), `light-handled-${width}-menu`)
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: 'Parent thread' }).click()
    await expect(at(page, 'org-thread').and(page.locator(`[data-thread-id="${T.frame}"]`)).first()).toBeInViewport()
  })

  test(`${width}: a card that holds only what he is through with is one line, till he opens it and once he comes back`, async ({ page }) => {
    await open(page, width, 'did')
    const none = cardOf(page, 'none', width)
    const opened = async (group: string) => {
      const of = page.locator(`[data-testid="org-thread-group"][data-group="${group}"]`).first()
      await of.scrollIntoViewIfNeeded()
      if (await of.getAttribute('data-open') !== 'true') await of.getByTestId('org-thread-group-head').click()
      await expect(of).toHaveAttribute('data-open', 'true')
      return of
    }
    const comes = async () => {
      await opened('finished')
      const show = none.getByTestId('org-thread-show')
      await expect(line(none).or(show).first()).toBeVisible()
      if (await show.count()) await show.click()
      await expect(line(none)).toHaveAttribute('aria-expanded', 'false')
      await expect(none).not.toContainText(`${DONE[0]}: done.`)
      await expect(none, 'nor his own words').not.toContainText(`Please ${DONE[0]!.toLowerCase()}.`)
    }
    await comes()
    await inSight(line(none))
    await shot(page, none, `light-handled-${width}-only`)
    expect(await moved(page, [none.getByTestId('org-thread-head'), line(none)], async () => { await line(none).click(); await expect(list(none)).toBeVisible() }), 'the line stays where he pressed it').toEqual([0, 0])
    await none.getByTestId('org-request-all').click()
    for (const title of DONE) await expect(list(none)).toContainText(`${title}: done.`)
    await shot(page, none, `light-handled-${width}-only-open`)
    await at(page, 'org-threads-view-time').click()
    await framesDrawn(page, 20)
    await at(page, 'org-threads-view-list').click()
    await comes()
    // The same card in Watching, where a press on its line opens it in place.
    const copy = (await opened('watching')).locator(`[data-thread-id="${ID('seen', width)}"]`).first()
    await copy.scrollIntoViewIfNeeded()
    if (!await line(copy).count()) await copy.click()
    await expect(line(copy)).toHaveAttribute('aria-expanded', 'false')
    await expect(copy).not.toContainText(`${DONE[0]}: done.`)
    await shot(page, copy, `light-handled-${width}-watching`)
  })

  test(`${width}: thirty Requests in the line open, and the list scrolls over them`, async ({ page }) => {
    const card = await open(page, width, 'many')
    await card.getByTestId('org-thread-head').scrollIntoViewIfNeeded()
    const took = await card.evaluate(async (c) => {
      const from = performance.now();
      (c.querySelector('[data-testid="org-thread-handled"]') as HTMLElement).click()
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      return Math.round(performance.now() - from)
    })
    await expect(list(card).locator('> li')).toHaveCount(30)
    await shot(page, card, `light-handled-${width}-thirty`)
    const box = (await list(card).boundingBox())!
    await page.mouse.move(box.x + 100, 500)
    await page.evaluate(() => { const w = window as Window & { gaps?: number[] }, gaps: number[] = w.gaps = []; let was = performance.now(); const tick = (now: number) => { gaps.push(now - was); was = now; if (gaps.length < 240) requestAnimationFrame(tick) }; requestAnimationFrame(tick) })
    for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 150); await framesDrawn(page, 1) }
    await page.waitForFunction(() => (window as Window & { gaps?: number[] }).gaps!.length >= 240)
    const gaps = (await page.evaluate(() => (window as Window & { gaps?: number[] }).gaps!)).sort((a, b) => a - b)
    test.info().annotations.push({ type: 'speed', description: `open ${took} ms; frames: median ${gaps[120]!.toFixed(1)}, 95% ${gaps[228]!.toFixed(1)}, most ${gaps[239]!.toFixed(1)}` })
    await line(card).scrollIntoViewIfNeeded()
    expect(await moved(page, [line(card)], async () => { await line(card).click(); await expect(list(card)).toHaveCount(0) })).toEqual([0])
  })
}

test.describe('a phone', () => {
  test.use({ hasTouch: true, isMobile: true })
  test('390: a press on an answer shows its menu, and on another moves it there', async ({ page }) => {
    const card = await open(page, 390, 'tap'), more = (words: string) => answer(card, words).getByTestId('org-thread-box-more'), shown = (words: string) => more(words).evaluate((b) => getComputedStyle(b).opacity)
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
    await inSight(answer(card, HEDGE))
    // A phone has no pointer over the page.
    await page.mouse.move(0, 0)
    await expect.poll(() => shown(HEDGE)).toBe('0')
    const still = [answer(card, HEDGE), answer(card, LADDER), card.getByTestId('org-thread-head')]
    expect(await moved(page, still, async () => { await answer(card, HEDGE).locator('.org-request-words').tap(); await expect.poll(() => shown(HEDGE)).toBe('1') })).toEqual([0, 0, 0])
    await shot(page, card, 'light-handled-390-tap')
    await more(HEDGE).tap()
    await expect(page.getByTestId('org-thread-box-menu')).toBeVisible()
    await shot(page, page.locator('body'), 'light-handled-390-tap-menu')
    await page.keyboard.press('Escape')
    await answer(card, LADDER).locator('.org-request-words').tap()
    await expect.poll(() => shown(LADDER)).toBe('1')
    await expect.poll(() => shown(HEDGE)).toBe('0')
  })
})
