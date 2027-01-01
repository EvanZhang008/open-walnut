/**
 * The user reads a card of the Threads list and touches nothing: whatever comes in, the line at the middle of the list stays
 * where it is on the screen in every painted frame. New content may not disturb what is being read: news drawn into the card
 * being read, under its head and above the line being read, would otherwise push that line down.
 * The chat's half of the same rule: chat-still-while-reading.spec.ts.
 *
 * With the pointer on the card, with it in the chat beside the list, and while the user writes in the chat's composer, each kind
 * of update is sent once: to the card being read, to those around it, and room that opens inside that card with no name at all,
 * so an update made later is held to the rule without an entry here.
 */
import { expect, test, type APIRequestContext, type Page, type Locator } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { taskRowFromSearch } from './home-search-open'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { THREAD_FLAGS, THREAD_OFF } from './threads-switches'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const ids = { task: '', sid: '', other: '', threads: [] as string[] }
let release: RestoreServerFlags | null = null
let n = 0

test.setTimeout(300_000)
test.use({ viewport: { width: 1500, height: 950 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}
const words = (k: string, lines: number) => Array.from({ length: lines }, (_, i) => `${k}, line ${i + 1}: the soil is moist, the seedlings are up and the netting holds against the birds.`).join('\n\n')
/** What the agent that keeps the cards writes on one. */
const agent = (request: APIRequestContext, id: string, data: unknown) => call(request, 'patch', `/api/v1/tasks/${ids.task}/threads/${id}`, data, ids.sid)
/** A thread of three messages of his, each answered with some lines. */
async function thread(request: APIRequestContext, more: readonly string[] = ['second', 'third']): Promise<string> {
  const k = ++n
  const { thread: t } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.task}/threads`, { text: `How is bed ${k} doing ${STAMP}?` })
  await agent(request, t.id, { title: `Garden bed ${k} ${STAMP}`, latest: `Bed ${k} is up`, reply: words(`Bed ${k} first`, 4), state: 'answered' })
  for (const q of more) {
    await call(request, 'post', `/api/v1/tasks/${ids.task}/threads`, { text: `And its ${q} row?`, thread: t.id })
    await agent(request, t.id, { reply: words(`Bed ${k} ${q}`, 4), state: 'answered' })
  }
  return t.id
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const f = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, f.walnutHome, { ...Object.fromEntries(THREAD_FLAGS.map((x) => [x, true])), ...Object.fromEntries(THREAD_OFF.map((x) => [x, false])), threads_card_view: true })
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, source: 'local' })
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${f.fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  for (let i = 0; i < 8; i++) ids.threads.push(await thread(request))
  // Another task he looks at meanwhile.
  ids.other = (await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard ${STAMP}`, source: 'local' })).task.id
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${f.fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.other })
})
test.afterAll(async ({ request }) => {
  await release?.(request)
  if (ids.sid) await request.post(`/api/v1/sessions/${ids.sid}/terminate`, { data: { force: true } })
  for (const id of [ids.task, ids.other, ...before]) if (id) await request.delete(`/api/tasks/${id}?force=true`)
})

/** The task the list was of before a test made one of its own. */
const before: string[] = []
const panel = () => `.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`
const BOX = () => `${panel()} .session-threads-body`
const CARD = '[data-testid="org-thread"]:not([data-copy])'
type Watch = { frames: number; far: number; line: Element; words: string; card: string; stop: boolean }

/** A card with its head in view and its second message across the middle of the list; returns its thread and the line's place. */
async function read(page: Page, at: number): Promise<{ id: string; x: number; y: number }> {
  return page.evaluate(({ box, card, at }) => {
    const b = document.querySelector<HTMLElement>(box)!, r = b.getBoundingClientRect()
    const el = [...b.querySelectorAll<HTMLElement>(card)][at]!
    b.scrollTop += el.getBoundingClientRect().top - r.top - 110
    return { id: el.dataset.threadId!, x: r.left + r.width * 0.35, y: r.top + r.height / 2 }
  }, { box: BOX(), card: CARD, at })
}
/** Watches the line across the middle as each frame ends (chat-still-while-reading.spec.ts `watch`). */
const watch = (page: Page) => page.evaluate(({ box }) => {
  const w = window as unknown as { __ts?: Watch }
  if (w.__ts) w.__ts.stop = true
  const b = document.querySelector<HTMLElement>(box)!, r = b.getBoundingClientRect(), mid = r.top + r.height / 2
  const lines = () => [...b.querySelectorAll('p')].filter((p) => p.getClientRects().length > 0)
  const line = lines().filter((p) => p.closest('[data-thread-id]') && !p.closest('[data-copy]')).sort((x, y) => Math.abs(x.getBoundingClientRect().top - mid) - Math.abs(y.getBoundingClientRect().top - mid))[0]!
  const stood = line.getBoundingClientRect().top
  const s: Watch = w.__ts = { frames: 0, far: 0, line, words: line.textContent!, card: line.closest('[data-thread-id]')!.getAttribute('data-thread-id')!, stop: false }
  const speck = document.body.appendChild(document.createElement('i'))
  speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden'
  const ro = new ResizeObserver(() => {
    if (s.stop) { ro.disconnect(); speck.remove(); return }
    s.frames++
    if (!s.line.isConnected) s.line = lines().find((p) => p.textContent === s.words) ?? s.line
    // Off the screen as another page covers it: only what he sees counts.
    const by = b.closest('.main-page-wrapper-hidden') || document.visibilityState === 'hidden' ? 0 : s.line.isConnected ? s.line.getBoundingClientRect().top - stood : 9999
    if (Math.abs(by) > Math.abs(s.far)) s.far = by
    requestAnimationFrame(() => { speck.style.width = `${1 + (s.frames % 2)}px` })
  })
  ro.observe(speck)
  return { words: s.words, card: s.card }
}, { box: BOX() })
const seen = (page: Page) => page.evaluate(() => { const s = (window as unknown as { __ts: Watch }).__ts; return { frames: s.frames, far: Math.round(s.far) } })
async function stood(page: Page, what: string): Promise<void> {
  const from = (await seen(page)).frames
  await expect.poll(async () => (await seen(page)).frames, { timeout: 60_000 }).toBeGreaterThan(from + 50)
  expect.soft(Math.abs((await seen(page)).far), `${what}: the line he reads was painted elsewhere (px)`).toBeLessThanOrEqual(1)
  await watch(page)
}
/** What the list draws of a card, until the update sent shows in it. */
const shows = (page: Page, id: string, text: string) => expect.poll(() => page.evaluate(({ box, id, text }) => [...document.querySelectorAll(`${box} [data-thread-id="${id}"]`)].some((e) => e.textContent!.includes(text)), { box: BOX(), id, text }), { timeout: 30_000 }).toBe(true)

/** The field at the end of `card`: the card's own, or the one its last Request opens in the place of its Reply. */
async function footOf(card: Locator): Promise<Locator> {
  const field = card.locator('[data-testid="org-thread-follow-input"], [data-testid="org-thread-box-follow-input"]').filter({ visible: true }).last()
  if (!(await field.count())) await card.getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
  return field
}

/** His task's chat with its Threads list beside it, drawn whole. */
async function open(page: Page, cards = 7): Promise<void> {
  await isolateUiPrefs(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const chip = page.locator(panel()).getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  await expect.poll(() => page.locator(`${BOX()} ${CARD}`).count(), { timeout: 40_000 }).toBeGreaterThanOrEqual(cards) // eight; the one a test before was done with may stand under Done
}

for (const where of ['his pointer on the card', 'his pointer in the chat', 'writing in the chat'] as const) {
  test(`he reads a card, ${where}: no update moves the line at the middle of his list`, async ({ page, request }) => {
    await open(page)
    const list = (await page.locator(BOX()).boundingBox())!
    await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2)
    await page.mouse.wheel(0, 40)
    await page.evaluate(() => new Promise((done) => setTimeout(done, 600)))
    const { id, x, y } = await read(page, 3)
    await page.mouse.move(x, y + 3)
    if (where !== 'his pointer on the card') {
      const field = page.locator(`${panel()} .chat-input-textarea`).last()
      const c = (await field.boundingBox())!
      if (where === 'writing in the chat') { await field.click(); await page.keyboard.type('Then let us') } else await page.mouse.move(c.x + 40, c.y - 160)
    }
    await page.evaluate(() => new Promise((done) => setTimeout(done, 1200)))
    const on = await watch(page)
    expect(on.card, 'the line at the middle is in the card he reads').toBe(id)
    const order = await page.locator(`${BOX()} ${CARD}`).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')!))
    const above = order[order.indexOf(id) - 1]!, below = order[order.indexOf(id) + 1]!

    await agent(request, id, { latest: `It stands at ${words('step', 2).replace(/\n+/g, ' ')}` }); await shows(page, id, 'It stands at'); await stood(page, 'the line that says where his card stands grows')
    await agent(request, id, { state: 'working' }); await stood(page, 'his card is worked on')
    await agent(request, id, { reply: words(`Late ${where}`, 5), state: 'answered' }); await shows(page, id, `Late ${where}`); await stood(page, 'an answer comes on his card')
    await agent(request, above, { reply: words(`Above ${where}`, 6), state: 'answered' }); await shows(page, above, `Above ${where}`); await stood(page, 'an answer comes on the card above')
    await agent(request, below, { reply: words(`Below ${where}`, 6), state: 'answered' }); await stood(page, 'an answer comes on the card below')
    ids.threads.push(await thread(request)); await stood(page, 'a new thread comes')
    await call(request, 'patch', `/api/v1/tasks/${ids.task}/threads/${above}`, { close: 'acked' }); await stood(page, 'the card above is closed')
    await page.evaluate(() => { const l = (window as unknown as { __ts: Watch }).__ts.line; l.closest('[data-testid="org-thread-entry"], [data-testid="org-request-response"]')!.before(Object.assign(document.createElement('div'), { style: 'height:160px' })) })
    await stood(page, 'room opens inside his card, over the part he reads')
    await page.evaluate(() => { const l = (window as unknown as { __ts: Watch }).__ts.line; l.closest('[data-thread-id]')!.prepend(Object.assign(document.createElement('div'), { style: 'height:90px' })) })
    await stood(page, 'and at the very top of it')
    await page.evaluate(() => { (window as unknown as { __ts: Watch }).__ts.line.before(Object.assign(document.createElement('div'), { style: 'height:70px' })) })
    await stood(page, 'words come over his line in the very part he reads')
    // A line comes over the list, and goes (2026-12-29): useHeldInWindow.ts holds the list for it, once.
    const over = (px: number) => page.locator(BOX()).evaluate((b, px) => {
      document.getElementById('over')?.remove()
      if (px) b.before(Object.assign(document.createElement('div'), { id: 'over', style: `height:${px}px;flex:none` }))
      return Math.round(b.getBoundingClientRect().top)
    }, px)
    const was = await over(0)
    expect(await over(41), 'the list itself went down').toBe(was + 41)
    await stood(page, 'a line comes over the list')
    await over(0); await stood(page, 'and goes')
    // A Request over the line being read opens and the whole card is drawn anew in one go: the line must not be pushed down by its height.
    await page.evaluate(() => {
      const card = (window as unknown as { __ts: Watch }).__ts.line.closest('[data-thread-id]')!
      for (const part of [...card.children]) part.replaceWith(part.cloneNode(true))
      card.prepend(Object.assign(document.createElement('div'), { style: 'height:3900px' }))
    })
    await stood(page, 'a Request over the line being read opens as its card is drawn anew')
  })
}

// A press on a group's head, with no card under the pointer (a tap leaves none there): what it opens or shuts is laid out from the
// head, which stays in sight. Holding the line at the middle instead would move the head out of view.
// At the very top nothing is over what is being read, so another width keeps the list at the top: holding the line at the middle would
// scroll the list down by all its rows grew over that line, and what stands first in it would go out of sight.
test('the window gets narrower as he is at the top of the list: he stays at the top', async ({ page }) => {
  await open(page)
  const list = page.locator(BOX())
  await rests(page, 3800)
  expect(await list.evaluate((b) => b.scrollTop)).toBe(0)
  const wide = await list.evaluate((b) => b.clientWidth)
  await page.setViewportSize({ width: 900, height: 950 })
  await expect.poll(() => list.evaluate((b) => b.clientWidth)).toBeLessThan(wide - 100)
  await rests(page, 1500)
  expect(await list.evaluate((b) => b.scrollTop), 'narrow').toBe(0)
  await page.setViewportSize({ width: 1500, height: 950 })
  await rests(page, 1500)
  expect(await list.evaluate((b) => b.scrollTop), 'and wide again').toBe(0)
})

// 2026-12-30: laid out for another width a list is shorter for a moment, and one read near its end was pulled up by the engine then: read as
// his own scroll, that stayed (51 px at once, 446 px as the window's edge was dragged).
for (const way of ['at once', 'by its edge'] as const) test(`the window is made narrower and wide again ${way} as he reads near the end of the list: the line he reads stays`, async ({ page }) => {
  await open(page)
  const list = page.locator(BOX())
  await rests(page, 3800)
  const at = (await list.boundingBox())!
  await page.mouse.move(at.x + at.width * 0.4, at.y + at.height / 2)
  await page.mouse.wheel(0, 20_000)
  await rests(page, 1000)
  await page.mouse.wheel(0, -120)
  await rests(page, 1000)
  // By a character of the line across the middle: its paragraph's top goes up as the words before it wrap to more lines.
  await page.evaluate((sel) => {
    const b = document.querySelector<HTMLElement>(sel)!, r = b.getBoundingClientRect(), mid = r.top + r.height / 2
    const first = [...b.querySelectorAll('p')].flatMap((p) => { const t = p.firstChild; if (!(t instanceof Text) || !p.getClientRects().length) return []; const c = document.createRange(); return Array.from({ length: t.length }, (_, i) => { c.setStart(t, i); c.setEnd(t, i + 1); return { t, i, top: c.getBoundingClientRect().top } }) }).filter((c) => c.top >= mid - 1).sort((x, y) => x.top - y.top)[0]!
    const mark = document.createRange()
    mark.setStart(first.t, first.i); mark.setEnd(first.t, first.i + 1)
    const s = ((window as unknown as { __rz: { far: number; end: number } }).__rz = { far: 0, end: 0 })
    const see = () => { s.end = mark.getBoundingClientRect().top - first.top; if (Math.abs(s.end) > Math.abs(s.far)) s.far = s.end }
    // As each frame ends, after the observers that put the place back (`watch`): a task between two frames may read a width laid out and not painted yet.
    const speck = document.body.appendChild(document.createElement('i'))
    speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden'
    let n = 0
    new ResizeObserver(() => { see(); requestAnimationFrame(() => { speck.style.width = `${1 + (++n % 2)}px` }) }).observe(speck)
  }, BOX())
  const widths = way === 'at once' ? [900, 1500] : [1420, 1340, 1260, 1180, 1100, 1020, 940, 900, 940, 1020, 1100, 1180, 1260, 1340, 1420, 1500]
  for (const width of widths) { await page.setViewportSize({ width, height: 950 }); await rests(page, way === 'at once' || width === 900 ? 1500 : 60) }
  await rests(page, 1500)
  const line = await page.evaluate(() => (window as unknown as { __rz: { far: number; end: number } }).__rz)
  // One line up or down: the character is not the first of its line at every width.
  expect(Math.abs(line.end), 'the line he reads, wide again (px)').toBeLessThanOrEqual(1)
  expect(Math.abs(line.far), 'the farthest it was painted from its place (px)').toBeLessThanOrEqual(30)
})

test('he presses a group head with his pointer off the list: the head stays in his sight', async ({ page }) => {
  await open(page)
  const list = (await page.locator(BOX()).boundingBox())!, field = (await page.locator(`${panel()} .chat-input-textarea`).last().boundingBox())!
  await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2)
  await page.mouse.wheel(0, 40)
  await page.mouse.move(field.x + 40, field.y - 160)
  const heads = page.locator(`${BOX()} [data-testid="org-thread-group-head"]`), went: string[] = []
  await expect(heads.first()).toBeVisible()
  for (let i = 0; i < await heads.count(); i++) {
    for (const turn of ['first', 'again']) {
      const by = await heads.nth(i).evaluate(async (h, box) => {
        const b = document.querySelector<HTMLElement>(box)!, view = b.getBoundingClientRect()
        const frames = (k: number) => new Promise<void>((done) => { const on = () => { if (k-- > 0) requestAnimationFrame(on); else done() }; on() })
        b.scrollTop += h.getBoundingClientRect().top - view.top - 60
        await frames(30)
        const at = h.getBoundingClientRect().top - view.top
        ;(h.matches('button') ? h as HTMLElement : h.querySelector('button') ?? h as HTMLElement).click()
        await frames(40)
        const to = h.getBoundingClientRect().top - view.top
        return { at: Math.round(at), to: Math.round(to), seen: h.isConnected && to >= -1 && to < view.height }
      }, BOX())
      went.push(`${i} ${turn}: ${by.at} to ${by.to}`)
      expect.soft(by.seen, `head ${went.at(-1)}`).toBe(true)
    }
  }
})

// A card of a subtask must not fold to its one line after a message is written on it: folding would take away the text being read.
test('a message written at the foot of a card a subtask works on: the card stands open as its work begins, goes on and is answered', async ({ page, request }) => {
  const id = await thread(request)
  ids.threads.push(id)
  const { task: child } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Netting ${STAMP}`, source: 'local', parent_task_id: ids.task })
  await agent(request, id, { tasks: [child.id] })
  await open(page)
  const card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`)
  await expect(card).toBeVisible({ timeout: 40_000 })
  const field = card.getByTestId('org-thread-follow-input').last()
  await field.scrollIntoViewIfNeeded()
  await field.click()
  await page.keyboard.type('Then put the netting on')
  const tall = (await card.boundingBox())!.height
  await page.keyboard.press('Enter')
  await expect(card).toContainText('Then put the netting on')
  await card.evaluate((el) => {
    const w = window as unknown as { __low: { px: number; from: number; at: number } }
    w.__low = { px: Infinity, from: performance.now(), at: 0 }
    const look = () => { w.__low.px = Math.min(w.__low.px, el.isConnected ? el.getBoundingClientRect().height : 0); w.__low.at = performance.now() - w.__low.from; requestAnimationFrame(look) }
    look()
  })
  const low = () => page.evaluate(() => (window as unknown as { __low: { px: number; at: number } }).__low)
  const open6s = async (what: string) => {
    const from = (await low()).at
    await expect.poll(async () => (await low()).at, { timeout: 60_000 }).toBeGreaterThan(from + 6000)
    expect((await low()).px, `${what}: the card stands open, as tall as he left it`).toBeGreaterThanOrEqual(tall - 60)
  }
  await agent(request, id, { state: 'working' }); await open6s('its work begins')
  await agent(request, id, { state: 'pending' }); await open6s('it waits on the subtask')
  await agent(request, id, { latest: 'The netting is on', reply: 'The netting is on, held by nine pegs.', state: 'answered' }); await shows(page, id, 'nine pegs'); await open6s('it is answered')
  await request.delete(`/api/tasks/${child.id}?force=true`)
})

const rests = (page: Page, ms: number) => page.evaluate((x) => new Promise((done) => setTimeout(done, x)), ms)
// Leaving the page and coming back, by any way, folds what is grayed out (decided 2026-12-29). It folds as the user
// leaves, where none of it is seen, and the line being read stands where it was in every frame seen after the return.
for (const way of ['another page of Walnut', 'the window hidden'] as const) {
  test(`he leaves by ${way} and comes back: what he is done with is folded, and the line he read has not moved`, async ({ page }) => {
    await open(page)
    const cards = page.locator(`${BOX()} ${CARD}`), at = way === 'the window hidden' ? 5 : 2
    const his = cards.nth(at), over = cards.nth(at - 1)
    const [id, overId] = [await his.getAttribute('data-thread-id'), await over.getAttribute('data-thread-id')]
    const [mine, above] = [id, overId].map((x) => page.locator(`${BOX()} ${CARD}[data-thread-id="${x}"]`)) as [typeof his, typeof his]
    const key = (card: typeof his) => card.getByRole('button', { name: /^Acknowledge( all \d+)?$/ }).filter({ visible: true })
    while (await key(above).count()) { await key(above).last().click(); await rests(page, 400) }
    await key(mine).first().click()
    await rests(page, 800)
    const tall = (card: typeof his) => card.evaluate((x) => Math.round(x.getBoundingClientRect().height))
    const grey = [await tall(above), await tall(mine)]
    await page.evaluate(({ box, id }) => {
      const b = document.querySelector<HTMLElement>(box)!, r = b.getBoundingClientRect()
      const lines = [...b.querySelectorAll<HTMLElement>(`[data-thread-id="${id}"] [data-needs-him] p`)].filter((p) => p.getClientRects().length)
      b.scrollTop += lines[lines.length - 3]!.getBoundingClientRect().top - r.top - r.height / 2
    }, { box: BOX(), id })
    await rests(page, 1200)
    expect((await watch(page)).card, 'he reads his card').toBe(id)
    await rests(page, 3000)
    expect([await tall(above), await tall(mine)], 'nothing folds while he looks').toEqual(grey)
    const turn = async (gone: boolean) => {
      if (way === 'the window hidden') await page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }, gone ? 'hidden' : 'visible')
      else await page.locator('#primary-sidebar').getByRole('link', { name: gone ? 'Settings' : 'Home', exact: true }).click()
      await rests(page, 1500)
    }
    await turn(true)
    await turn(false)
    await stood(page, 'he is back')
    // A card he is done with whole goes under Done, as after a reload; his own card keeps what still asks him.
    const now = [await above.count() ? await tall(above) : 0, await tall(mine)]
    expect(now[0], `the card he is done with, ${grey[0]} px before`).toBeLessThan(grey[0]! / 2)
    expect(now[1], `what he is done with in his card, ${grey[1]} px before`).toBeLessThan(grey[1]! - 100)
  })
}

// Moving between views inside Walnut must preserve the reading position (decided 2026-12-29). The list is taken off the page and drawn
// anew, with what is done with folded: its cards are shorter, so neither the scroll's number nor the card's name says where the user was.
for (const way of ['Time and the List again', 'the Threads key off and on', 'another task and back'] as const) {
  test(`the list drawn anew by ${way}: the line he read is where it was, and with that one done with his card is still in view`, async ({ page, request }) => {
    const made = [await thread(request), await thread(request)]
    await open(page)
    const order = await page.locator(`${BOX()} ${CARD}`).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')!))
    const [over, id] = made.sort((a, b) => order.indexOf(a) - order.indexOf(b)) as [string, string]
    const card = (x: string) => page.locator(`${BOX()} ${CARD}[data-thread-id="${x}"]`)
    const key = (x: string) => card(x).getByRole('button', { name: /^Acknowledge( all \d+)?$/ }).filter({ visible: true })
    /** A card's height; none once it stands with those that are over. */
    const tall = async (x: string) => (await card(x).evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().height))))[0] ?? 0
    /** The line `words` of his card to the middle of his view, by his own wheel's last step. */
    const to = async (words: string) => {
      await page.evaluate(({ box, id, words }) => {
        const b = document.querySelector<HTMLElement>(box)!, r = b.getBoundingClientRect()
        const p = [...b.querySelectorAll<HTMLElement>(`[data-thread-id="${id}"] p`)].find((x) => x.getClientRects().length && x.textContent!.includes(words))!
        b.scrollTop += p.getBoundingClientRect().top - r.top - r.height / 2 - 40
      }, { box: BOX(), id, words })
      const list = (await page.locator(BOX()).boundingBox())!
      await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2)
      await page.mouse.wheel(0, 40)
      await rests(page, 1200)
    }
    const lineAt = (words: string) => page.evaluate(({ box, id, words }) => {
      const p = [...document.querySelectorAll<HTMLElement>(`${box} [data-thread-id="${id}"] p`)].find((x) => x.getClientRects().length && x.textContent!.includes(words))
      return p ? Math.round(p.getBoundingClientRect().top - document.querySelector(box)!.getBoundingClientRect().top) : null
    }, { box: BOX(), id, words })
    const away = async () => {
      const keys = page.locator(panel()).getByRole('radiogroup', { name: 'Show threads as' }), chip = page.locator(panel()).getByTestId('session-threads-chip')
      if (way === 'Time and the List again') for (const v of ['Time', 'List']) { await keys.getByRole('radio', { name: v, exact: true }).click(); await rests(page, 1200) }
      else if (way === 'the Threads key off and on') for (const on of ['false', 'true']) { await chip.click(); await expect(chip).toHaveAttribute('aria-pressed', on); await rests(page, 800) }
      else {
        // The list stands over the whole page: he leaves that first, to see the other task's row.
        await page.locator(panel()).getByRole('button', { name: 'Exit full screen', exact: true }).click()
        await (await taskRowFromSearch(page, STAMP, ids.other)).getByText(`Orchard ${STAMP}`).click()
        // A wide window draws the two side by side: he closes his.
        if (await page.locator(panel()).count()) await page.locator(panel()).getByRole('button', { name: 'Close session panel' }).click()
        await expect(page.locator(panel())).toHaveCount(0)
        await rests(page, 800)
        await (await taskRowFromSearch(page, STAMP, ids.task)).getByText(`Garden ${STAMP}`, { exact: true }).click()
        await expect(chip).toBeVisible({ timeout: 30_000 })
        if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
      }
      await expect(card(id)).toBeVisible({ timeout: 30_000 })
      await rests(page, 2000)
    }
    while (await key(over).count()) { await key(over).last().click(); await rests(page, 400) }
    // A Request that still waits for him, under one he is done with.
    await key(id).first().click()
    await rests(page, 800)
    const n = Number(/Garden bed (\d+)/.exec(await card(id).textContent() ?? '')![1]), reads = `Bed ${n} third, line 2`
    await to(reads)
    const before = [await tall(over), await lineAt(reads)]
    await away()
    expect(await tall(over), `the card over it, done with, ${before[0]} px before`).toBeLessThan(before[0]! / 2)
    expect(Math.abs((await lineAt(reads) ?? 9999) - before[1]!), `the line he read, at ${before[1]} px before`).toBeLessThanOrEqual(2)
    // One he is done with himself, read as it stands grey: folded as he comes back, its card is still in his view.
    await key(id).first().click()
    await rests(page, 400)
    await to(`Bed ${n} second, line 2`)
    await away()
    const at = await card(id).evaluate((e, box) => { const r = e.getBoundingClientRect(), b = document.querySelector(box)!.getBoundingClientRect(); return { from: r.top - b.top, to: r.bottom - b.top, half: b.height / 2 } }, BOX())
    expect(at.to, 'his card is in view').toBeGreaterThan(80)
    expect(at.from, 'in its upper half').toBeLessThan(at.half)
  })
}

// A field with a draft can stand in a Request that is done with: the field itself is held, since holding another row for it would put the draft far out of view.
for (const what of ['a Request', 'a Request he wrote on again'] as const) {
test(`he leaves half a sentence in ${what} he is done with: its field stands where it was as he comes back`, async ({ page, request }) => {
  const again = what === 'a Request' ? null : await thread(request)
  await open(page)
  const mine = page.locator(`${BOX()} ${CARD}[data-thread-id="${again ?? await page.locator(`${BOX()} ${CARD}`).nth(3).getAttribute('data-thread-id')}"]`)
  // The answer over the field is mostly a line in its message, read before: drawn whole again as he comes back, 163 px taller.
  if (again) {
    const foot = await footOf(mine)
    await foot.scrollIntoViewIfNeeded()
    await foot.click()
    await page.keyboard.type('Then put the netting on')
    await page.keyboard.press('Enter')
    await expect(mine).toContainText('Then put the netting on')
    await agent(request, again, { state: 'working' })
    await agent(request, again, { latest: 'The netting is on', reply: 'The netting is on, held by nine pegs.', state: 'answered' })
    await shows(page, again, 'nine pegs')
    await page.reload()
    await expect(mine).toContainText('nine pegs', { timeout: 60_000 })
    await expect(page.locator(`${BOX()} .is-soon`)).toHaveCount(0, { timeout: 30_000 })
  }
  const key = mine.getByRole('button', { name: /^Acknowledge( all \d+)?$/ }).filter({ visible: true })
  while (await key.count()) { await key.last().click(); await rests(page, 400) }
  await mine.getByTestId('org-thread-box-reply').filter({ visible: true }).nth(1).click()
  const field = mine.locator('textarea:focus')
  await field.pressSequentially('And the far row')
  // Over the middle, so the list has more to scroll back than what folds over the field: at its start a list stays at its start.
  await field.evaluate((el, sel) => { const b = document.querySelector<HTMLElement>(sel)!; b.scrollTop += el.getBoundingClientRect().top - b.getBoundingClientRect().top - b.clientHeight * 0.3 }, BOX())
  // What is typed in a field is its value, no text a locator can filter by.
  const top = () => mine.evaluate((x) => { const f = [...x.querySelectorAll('textarea')].find((t) => t.value === 'And the far row'); return f?.getClientRects().length ? Math.round(f.getBoundingClientRect().y) : null })
  await rests(page, 1200)
  const at = await top()
  expect(at, 'his field is on the page').not.toBeNull()
  for (const to of ['Settings', 'Home']) { await page.locator('#primary-sidebar').getByRole('link', { name: to, exact: true }).click(); await rests(page, 1500) }
  const back = await top()
  expect(back, 'his field, with his words in it, is on the page').not.toBeNull()
  expect(Math.abs(back! - at!), 'his field moved (px)').toBeLessThanOrEqual(1)
})
}

// 2026-12-29: two lines written at the foot of a card in Time, the List looked at and back: every card stood 526 px lower. That foot stays
// at the view's bottom while its card goes on below, and at the card's end once that is in view: both are left and come back to.
for (const view of ['Time', 'List'] as const) {
  test(`he writes at the foot of a card in ${view}, looks at another view and comes back: nothing has moved`, async ({ page }) => {
    await open(page)
    const keys = page.locator(panel()).getByRole('radiogroup', { name: 'Show threads as' })
    const show = async (v: string) => { await keys.getByRole('radio', { name: v, exact: true }).click(); await rests(page, 1500) }
    const tops = () => page.evaluate((box) => {
      const b = document.querySelector(box)!.getBoundingClientRect().top
      return Object.fromEntries([...document.querySelectorAll<HTMLElement>(`${box} [data-testid="org-thread"]:not([data-copy])`)].map((e) => [e.dataset.threadId!, Math.round(e.getBoundingClientRect().top - b)]))
    }, BOX())
    await show(view)
    // The last: a reload, of the first card, over which nothing is still to be drawn: his field is one line tall as it comes.
    for (const [at, nth, back] of [['stays at the bottom of the view', 3, 'switch'], ['stands at the end of its card', 3, 'switch'], ['stands at the end of its card', 0, 'reload']] as const) {
      // Of the cards with a field at their foot: one with a single Request left open has that Request's own field alone.
      const id = (await page.locator(`${BOX()} ${CARD}`).filter({ has: page.getByTestId('org-thread-follow-input') }).nth(nth).getAttribute('data-thread-id'))!
      const card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`), field = card.getByTestId('org-thread-follow-input').last()
      // The card's end this far under the bottom of his view (above it: less than none).
      const under = at.startsWith('stays') ? 300 : -120
      const place = () => page.evaluate(({ box, id, under }) => {
        const b = document.querySelector<HTMLElement>(box)!, c = b.querySelector(`[data-thread-id="${id}"]:not([data-copy])`)!
        b.scrollTop += c.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom - under
      }, { box: BOX(), id, under })
      await place()
      await field.click()
      await field.fill('wait, before you do that:\nwhich bed do you mean,\nthe one by the wall or the one by the door?')
      await place()
      await rests(page, 1500)
      const before = await tops(), stood = (await field.boundingBox())!.y
      if (back === 'reload') { await page.reload(); await expect(field).toBeVisible({ timeout: 40_000 }); await rests(page, 2500) }
      else { await show(view === 'Time' ? 'List' : 'Time'); await show(view) }
      const now = await tops()
      expect(Math.abs((await field.boundingBox())!.y - stood), `the foot ${at}, ${back}: his field moved (px)`).toBeLessThanOrEqual(1)
      // What he read before a reload is done with then, and folds: only his field is held.
      if (back === 'switch') expect(Object.entries(before).map(([k, y]) => [k, now[k]! - y]).filter(([, by]) => Math.abs(Number(by)) > 1), `the foot ${at}: the cards that moved (px)`).toEqual([])
      await expect(field).toHaveValue(/which bed do you mean/)
      await field.fill('')
    }
  })
}

// 2026-12-29: the card above a chat tries the rooms it may take on the page, at every change of it: the chat was 75 px off its end after each.
test('he stands at the end of the chat as the card above it changes: the newest line stays at the end', async ({ page, request }) => {
  await open(page)
  const chip = page.locator(panel()).getByTestId('session-threads-chip'), top = page.locator(`${panel()} .session-top .org-thread`).first()
  await chip.click()
  await expect(top).toBeVisible({ timeout: 30_000 })
  const id = (await top.getAttribute('data-thread-id'))!
  // A chat longer than its box, whatever this session has said, and its end in view.
  await page.evaluate((p) => {
    const b = document.querySelector<HTMLElement>(`${p} .session-history`)!, tall = document.createElement('div')
    tall.style.cssText = 'height:3000px;flex:none'
    b.prepend(tall)
    b.dispatchEvent(new Event('walnut:reader-scroll'))
    b.scrollTop = b.scrollHeight
    const w = window as unknown as { __end: { far: number; frames: number } }
    w.__end = { far: 0, frames: 0 }
    const look = () => { w.__end.far = Math.max(w.__end.far, b.scrollHeight - b.scrollTop - b.clientHeight); w.__end.frames++; requestAnimationFrame(look) }
    requestAnimationFrame(look)
  }, panel())
  const frames = () => page.evaluate(() => (window as unknown as { __end: { frames: number } }).__end.frames)
  for (const latest of ['The far bed is watered', 'The far bed is watered and its path is swept, and both of the taps by the wall run clear again']) {
    await agent(request, id, { latest })
    await top.evaluate((e) => { const s = document.createElement('span'); s.hidden = true; e.append(s) }) // a change that needs no room at all
    const from = await frames()
    await expect.poll(frames, { timeout: 30_000 }).toBeGreaterThan(from + 60)
  }
  expect(await page.evaluate(() => (window as unknown as { __end: { far: number } }).__end.far), 'the farthest the chat stood from its end (px)').toBeLessThanOrEqual(3)
})

// A card answered in the list stays in its place, whatever is pressed in the list next, until the page is left; then it stands in its
// own group. Leaving for WIP at the next press would move every card under it up.
for (const where of ['at the very top', 'down the list'] as const) {
  test(`he writes in a card ${where} and sends, then presses another, scrolls and types on: nothing moves but by his own words, and the card goes to its group as he leaves`, async ({ page, request }) => {
    // Each of one short answer, so his words are all that is new on his and it is no longer his to act on: it would leave the group.
    for (let k = 0; k < 6; k++) ids.threads.push(await thread(request, []))
    await open(page)
    const top = where === 'at the very top'
    const cards = page.locator(`${BOX()} ${CARD}`), at = top ? 0 : 3
    const id = (await cards.nth(at).getAttribute('data-thread-id'))!, next = (await cards.nth(at + 1).getAttribute('data-thread-id'))!
    const card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`), beside = page.locator(`${BOX()} ${CARD}[data-thread-id="${next}"]`)
    const groupOf = () => card.first().evaluate((e) => e.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group, undefined, { timeout: 3_000 }).catch(() => 'a folded group')
    /** The top of each card and of each group's head in the list, from the list's own top; `h` the height of his card. */
    const places = () => page.evaluate(({ box, card, id }) => {
      const b = document.querySelector<HTMLElement>(box)!, y = b.getBoundingClientRect().top
      const of = (sel: string, name: (e: HTMLElement) => string) => [...b.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getClientRects().length).map((e) => [name(e), Math.round(e.getBoundingClientRect().top - y)] as const)
      return { cards: Object.fromEntries(of(card, (e) => e.dataset.threadId!)), heads: Object.fromEntries(of('[data-testid="org-thread-group-head"]', (e) => e.closest<HTMLElement>('[data-group]')?.dataset.group ?? '')), h: Math.round(b.querySelector(`${card}[data-thread-id="${id}"]`)!.getBoundingClientRect().height), scroll: b.scrollTop }
    }, { box: BOX(), card: CARD, id })
    const moved = (a: Record<string, number>, b: Record<string, number>) => Object.entries(a).filter(([k]) => k in b).map(([k, y]) => [k === id ? 'his card' : k === next ? 'the next card' : k, b[k]! - y] as const).filter(([, by]) => Math.abs(by) > 1)
    if (!top) await page.evaluate(({ box, card, id }) => { const b = document.querySelector<HTMLElement>(box)!, c = b.querySelector(`${card}[data-thread-id="${id}"]`)!; b.scrollTop += c.getBoundingClientRect().bottom - b.getBoundingClientRect().top - b.clientHeight * 0.7 }, { box: BOX(), card: CARD, id })
    const field = await footOf(card)
    await field.click()
    await page.keyboard.type('Mulch them after the frost')
    await rests(page, 1000)
    const before = await places(), group = await groupOf(), y = (await field.boundingBox())!.y
    await page.keyboard.press('Enter')
    await expect(card).toContainText('Mulch them after the frost')
    // While its session works, the card is held for that; what is judged is after it. It begins within these moments, if it does.
    await rests(page, 3000)
    await expect.poll(async () => ((await (await request.get(`/api/sessions/${ids.sid}`)).json()) as { session?: { process_status?: string } }).session?.process_status, { timeout: 60_000 }).not.toBe('running')
    await rests(page, 2500)
    const sent = await places()
    console.log('[his-send]', where, JSON.stringify({ card: moved(before.cards, sent.cards), heads: moved(before.heads, sent.heads), grew: sent.h - before.h, field: Math.round((await field.boundingBox())!.y - y), scroll: [before.scroll, sent.scroll] }))
    expect.soft(Math.abs((await field.boundingBox())!.y - y), 'the field he types on in, after his send (px)').toBeLessThanOrEqual(1)
    // On a spot of it he sees: a press on one he does not would scroll there first.
    const [b, view] = [(await beside.boundingBox())!, (await page.locator(BOX()).boundingBox())!]
    const spot = b.y > view.y ? b.y + 5 : b.y + b.height - 5
    expect(spot, 'the next card is in view').toBeLessThan(view.y + view.height)
    await page.mouse.click(b.x + 5, spot)
    await rests(page, 1500)
    const pressed = await places()
    console.log('[his-press]', where, JSON.stringify({ cards: moved(sent.cards, pressed.cards), heads: moved(sent.heads, pressed.heads), group: [group, await groupOf()] }))
    expect.soft(moved(sent.cards, pressed.cards), 'his press on another card: the cards that moved (px)').toEqual([])
    expect.soft(await groupOf(), 'the card he wrote in stands in the group he wrote in').toBe(group)
    const list = (await page.locator(BOX()).boundingBox())!
    await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2)
    for (const by of [120, -120]) { await page.mouse.wheel(0, by); await rests(page, 700) }
    const wheeled = await places()
    expect.soft(moved(pressed.cards, wheeled.cards), 'his wheel down and up again: the cards that moved (px)').toEqual([])
    const link = (name: string) => page.locator('#primary-sidebar').getByRole('link', { name, exact: true })
    await link('Settings').click()
    await rests(page, 1500)
    await link('Home').click()
    await rests(page, 1500)
    console.log('[his-return]', where, JSON.stringify({ group: await groupOf() }))
    expect(await groupOf(), 'he is back: the card stands in its own group').not.toBe(group)
  })
}

// A Reply under an answer may not move the words over the field, neither as it is sent nor as the server answers and the room it took is gone.
test('he replies under an answer whose Request has had news since: the words over his field make room for his own message as he sends, and for nothing else', async ({ page, request }) => {
  const id = await thread(request), k = n
  for (let i = 1; i <= 5; i++) await agent(request, id, { latest: `Bed ${k} news ${i}: the hose is moved`, reply: `News ${i} of bed ${k}: the hose is moved and the next row is being watered.`, state: 'working' })
  await open(page)
  const card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`).first()
  const answer = card.getByTestId('org-thread-entry').filter({ hasText: `Bed ${k} third, line 1` }).first()
  await answer.getByTestId('org-thread-box-reply').first().click()
  const field = answer.getByTestId('org-thread-box-follow-input').first()
  await field.fill('Mulch them after the frost')
  // The unread answer over it has begun behind the card's head: one with its first line in sight keeps it there, and the field goes down instead.
  await field.evaluate((el, sel) => { const b = document.querySelector<HTMLElement>(sel)!; b.scrollTop += el.getBoundingClientRect().top - b.getBoundingClientRect().top - b.clientHeight * 0.62 }, BOX())
  await field.focus()
  await rests(page, 1000)
  const { card: read } = await watch(page)
  expect(read, 'the line at the middle is of the card he replies in').toBe(id)
  // Whatever his Send brings into the Request over that line in the same draw, and takes out again as the server answers.
  await answer.evaluate((el) => {
    const room = document.createElement('div')
    room.style.height = '202px'
    const mo = new MutationObserver(() => {
      if (!el.querySelector('[data-testid="org-thread-box-reply-sent"]')) return
      mo.disconnect()
      el.querySelector('[data-testid="org-request-response"]')!.before(room)
      setTimeout(() => room.remove(), 2400)
    })
    mo.observe(el, { childList: true, subtree: true })
  })
  const at = (await field.boundingBox())!.y, below = () => answer.evaluate((el) => [...el.querySelectorAll('[data-testid="org-thread-box-follow-input"]')].at(-1)!.getBoundingClientRect().y)
  await page.keyboard.press('Enter')
  await expect(answer.getByTestId('org-thread-box-reply-sent')).toContainText('Mulch them after the frost')
  await rests(page, 1500)
  // His message comes in at the end of the Request: the words over it make room for that message, and for nothing else.
  const mine = async () => ({ moved: (await seen(page)).far, his: await answer.getByTestId('org-thread-box-reply-sent').evaluate((el) => el.getBoundingClientRect().height) + 24 })
  const first = await mine()
  expect.soft(first.moved, 'the line at the middle did not go down (px)').toBeLessThanOrEqual(1)
  expect.soft(-first.moved, `it went up no further than his message is tall, ${first.his} px with its gaps`).toBeLessThanOrEqual(first.his)
  await rests(page, 4000)
  expect(Math.abs((await mine()).moved - first.moved), 'the line at the middle, that room gone again (px)').toBeLessThanOrEqual(1)
  // Up to its last px: an answer not read yet over it stays in sight.
  expect(Math.abs((await below()) - at), 'his field (px)').toBeLessThanOrEqual(24)
})

// Sending several lines from the foot of a card with unread answers takes the field back to one line: the words over it may not go down
// by the height it loses.
test('he sends several lines from the foot of a card with answers on it: the words over the field never go down, and up by no more than his message is taller than what the field gives up', async ({ page, request }) => {
  const id = await thread(request)
  await open(page)
  const field = await footOf(page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`).first())
  await field.fill(['Mulch them after the frost', 'and water the far bed', 'then sweep the path', 'and close the gate'].join('\n'))
  // Over the card's own last row, which stands over what is under it: a field behind that row comes up from it as he sends.
  await field.evaluate((el, sel) => { const b = document.querySelector<HTMLElement>(sel)!; b.scrollTop += el.getBoundingClientRect().bottom - b.getBoundingClientRect().top - b.clientHeight * 0.9 }, BOX())
  await field.focus()
  await rests(page, 1000)
  const tall = (await field.boundingBox())!.height
  const { card: read } = await watch(page)
  expect(read, 'the line at the middle is of the card he writes in').toBe(id)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await field.boundingBox())!.height, { timeout: 30_000 }).toBeLessThan(tall - 40)
  await rests(page, 5000)
  const card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`).first(), sent = card.locator('[data-testid="org-thread-box-reply-sent"], [data-message]').filter({ hasText: 'then sweep the path' }).filter({ visible: true }).last()
  const his = (await sent.boundingBox({ timeout: 5_000 }))!.height + 24, gave = tall - (await field.boundingBox())!.height, { far } = await seen(page)
  console.log('[his-lines]', JSON.stringify({ far, his, gave }))
  expect(far, 'the line at the middle did not go down (px)').toBeLessThanOrEqual(1)
  expect(-far, 'it went up for his message alone (px)').toBeLessThanOrEqual(Math.max(1, his - gave))
})

// The list can come back in another order with the card being read still only a title: the place is found by that card, not by where
// another card had been, and a press before the rest is drawn may not end the search for it.
for (const on of ['the page', 'List in its bar'] as const) test(`he loads the page again after the order of the list has changed, and presses ${on} before it is all drawn: the line he reads is where it was`, async ({ page, request }) => {
  for (let k = 0; k < 6; k++) ids.threads.push(await thread(request, []))
  await open(page)
  const { id } = await read(page, 5)
  // The card over it goes to the front of the list as the page comes back.
  const over = await page.evaluate(({ box, card, id }) => { const all = [...document.querySelectorAll(`${box} ${card}`)].map((c) => c.getAttribute('data-thread-id')!); return all[all.indexOf(id) - 1]! }, { box: BOX(), card: CARD, id })
  await agent(request, over, { latest: 'The gate is up', reply: 'The gate is up and it opens to the path.', state: 'answered' })
  await rests(page, 1500)
  // In the window, and in the list: a notice over the list that goes meanwhile moves the list, and he sees the window.
  const top = () => page.evaluate(({ box, card, id }) => { const b = document.querySelector(box), c = b?.querySelector(`${card}[data-thread-id="${id}"]`), y = c?.getBoundingClientRect().top; return b && y !== undefined ? { seen: y, list: y - b.getBoundingClientRect().top } : null }, { box: BOX(), card: CARD, id })
  const was = (await top())!
  await page.addInitScript(({ box, inBar }) => {
    const press = () => {
      const at = inBar ? document.querySelector(`${box} [data-testid="org-threads-view-list"]`) : window
      if (!document.querySelector(`${box} li.org-thread`) || !at) { requestAnimationFrame(press); return }
      requestAnimationFrame(() => { at.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); if (at instanceof HTMLElement) at.click() })
    }
    requestAnimationFrame(press)
  }, { box: BOX(), inBar: on === 'List in its bar' })
  await page.reload()
  await expect.poll(top, { timeout: 60_000 }).not.toBeNull()
  await expect(page.locator(`${BOX()} .is-soon`)).toHaveCount(0, { timeout: 30_000 })
  await rests(page, 2500)
  const now = (await top())!
  expect(Math.min(Math.abs(now.seen - was.seen), Math.abs(now.list - was.list)), `the card he reads (px): ${JSON.stringify({ was, now })}`).toBeLessThanOrEqual(1)
})

/** The page's clock moved to just past the end of every greyed card in the list, and the page told it is shown again: its timers look at the clock (thread-ack-stays.spec.ts). */
const minutePasses = (page: Page) => page.evaluate((box) => {
  const ends = [...document.querySelectorAll<HTMLElement>(`${box} [data-ack-until]`)].map((e) => Number(e.dataset.ackUntil)).filter((x) => x > 0)
  if (!ends.length) throw new Error('no greyed card carries its end')
  const real = Date.now.bind(Date), by = Math.max(...ends) + 200 - real()
  Date.now = () => real() + by
  document.dispatchEvent(new Event('visibilitychange'))
}, BOX())

// What he is done with leaves by itself a minute after his press: the line he reads stays where it is, whatever left; what he
// reads in waits, and goes once he has scrolled off it.
for (const where of ['above the line he reads', 'under his pointer, above that line', 'under his pointer, below that line', 'the card he reads in'] as const) {
  test(`a card he acknowledged leaves by itself, ${where}: the line he reads does not move`, async ({ page, request }) => {
    for (let k = 0; k < 6; k++) ids.threads.push(await thread(request, []))
    await open(page)
    const cards = page.locator(`${BOX()} ${CARD}`), at = 3
    const id = (await cards.nth(at).getAttribute('data-thread-id'))!, card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`)
    /** Its place: its foot over the middle of the list, its head well under it, or its own middle on it. */
    await page.evaluate(({ box, card, id, where }) => {
      const b = document.querySelector<HTMLElement>(box)!, r = b.getBoundingClientRect(), c = b.querySelector(`${card}[data-thread-id="${id}"]`)!.getBoundingClientRect(), mid = r.top + r.height / 2
      b.scrollTop += where.includes('above') ? c.bottom - mid + 60 : where.includes('below') ? c.top - mid - 160 : c.top + c.height / 2 - mid
    }, { box: BOX(), card: CARD, id, where })
    await card.getByTestId('org-thread-entry-ack').first().click()
    await expect(card).toHaveAttribute('data-ack-stay', '')
    const list = (await page.locator(BOX()).boundingBox())!
    // Its key stood out of sight: the press brought it into view. He scrolls back, his pointer on its head.
    if (where.includes('below')) {
      await page.mouse.move(list.x + list.width * 0.35, list.y + 200)
      const by = await card.evaluate((c, box) => { const r = document.querySelector(box)!.getBoundingClientRect(); return c.getBoundingClientRect().top - (r.top + r.height / 2) - 100 }, BOX())
      await page.mouse.wheel(0, by)
      await rests(page, 800)
      await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2 + 140)
    }
    if (!where.startsWith('under')) await page.mouse.move(list.x + list.width + 200, list.y + 300)
    await rests(page, 1500)
    const read = await watch(page)
    expect(read.card === id, 'he reads in the card that is to leave').toBe(where.startsWith('the card'))
    await minutePasses(page)
    if (where.startsWith('the card')) {
      await rests(page, 3000)
      await expect(card, 'it waits while he reads in it').toHaveAttribute('data-ack-stay', '')
      expect.soft(Math.abs((await seen(page)).far), 'the line he reads, past the minute (px)').toBeLessThanOrEqual(1)
      await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2)
      await page.mouse.wheel(0, 600)
      await rests(page, 1200)
      await watch(page)
    }
    await expect(card, 'it has left').toHaveCount(0, { timeout: 15_000 })
    await rests(page, 1500)
    console.log('[left]', where, JSON.stringify(await seen(page)))
    expect(Math.abs((await seen(page)).far), 'the line he reads, as it left (px)').toBeLessThanOrEqual(1)
  })
}

test('a Request he acknowledged leaves by itself out of a card with more to read: the line he reads under it does not move', async ({ page, request }) => {
  const id = await thread(request)
  await open(page)
  const card = page.locator(`${BOX()} ${CARD}[data-thread-id="${id}"]`), grey = card.locator('[data-ack-stay-box]')
  await card.getByTestId('org-thread-entry-ack').first().click()
  await expect(grey).toHaveCount(1)
  // He reads on in the last answer of that card, his pointer in the chat.
  await card.evaluate((c, box) => { const b = document.querySelector<HTMLElement>(box)!, r = b.getBoundingClientRect(); b.scrollTop += c.getBoundingClientRect().bottom - (r.top + r.height / 2) - 260 }, BOX())
  const list = (await page.locator(BOX()).boundingBox())!
  await page.mouse.move(list.x + list.width + 200, list.y + 300)
  await rests(page, 1500)
  expect((await watch(page)).card, 'the line at the middle is of that card').toBe(id)
  await minutePasses(page)
  await rests(page, 3000)
  console.log('[request-left] in the card', JSON.stringify(await seen(page)), 'grey', await grey.count())
  expect.soft(Math.abs((await seen(page)).far), 'the line he reads in the same card, past the minute (px)').toBeLessThanOrEqual(1)
  // He goes on to the next card.
  await page.mouse.move(list.x + list.width * 0.35, list.y + list.height / 2)
  await page.mouse.wheel(0, 700)
  await rests(page, 200)
  expect((await watch(page)).card, 'he reads another card').not.toBe(id)
  await expect(grey, 'it has left').toHaveCount(0, { timeout: 15_000 })
  await rests(page, 1500)
  console.log('[request-left] from the next card', JSON.stringify(await seen(page)))
  expect(Math.abs((await seen(page)).far), 'the line he reads in the next card (px)').toBeLessThanOrEqual(1)
})

// Last: it moves to a task of its own. 2026-12-30: 808 px of blank room stood over the last card for good, in a list too short to scroll past it,
// and with his wheel as his last act the card slid 594 px as the one above it was closed.
test('every card above the one he reads is closed on another screen, his wheel his last act: it does not move, and the blank room goes by his own wheel down', async ({ page, request }) => {
  await page.setViewportSize({ width: 1500, height: 1700 })
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pond ${STAMP}`, source: 'local' })
  before.push(ids.task)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${(await discoverBrowserFixture(PORT)).fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  for (let i = 0; i < 5; i++) await thread(request, [])
  await open(page, 5)
  await rests(page, 3800)
  const list = page.locator(BOX()), box = (await list.boundingBox())!
  const order = await list.locator(CARD).evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => e.getAttribute('data-thread-id')!))
  const card = list.locator(`[data-thread-id="${order.at(-1)}"]`).first(), top = async () => (await card.boundingBox())!.y
  await list.evaluate((b, id) => { b.scrollTop += b.querySelector(`[data-thread-id="${id}"]`)!.getBoundingClientRect().top - b.getBoundingClientRect().top - 200 }, order.at(-1)!)
  await rests(page, 500)
  await page.mouse.move(box.x + box.width * 0.35, Math.max((await top()) + 60, box.y + 300))
  await page.mouse.wheel(0, 2)
  await rests(page, 1000)
  const place = await top()
  for (const id of order.slice(0, -1)) {
    await call(request, 'patch', `/api/v1/tasks/${ids.task}/threads/${id}`, { close: 'acked' })
    await rests(page, 1500)
    expect.soft(Math.abs((await top()) - place), 'the card he reads, as one above it is closed (px)').toBeLessThanOrEqual(1)
  }
  const wheels = async (by: number) => { const was = await top(); await page.mouse.wheel(0, by); await rests(page, 1000); return Math.round(was - (await top())) }
  expect(await list.evaluate((b) => b.scrollTop), 'no scroll is left, the room holds the card').toBe(0)
  expect(await wheels(-120), 'a wheel up at the top').toBe(0)
  expect(await wheels(60), 'a wheel down').toBe(60)
  expect(await wheels(40), 'and one more').toBe(40)
})

// The Card view scrolls in a box of its own, inside the list's: the list's box has nowhere to go (20 px of it took the whole view along at a
// press), and a scroll of his in the card is no move of the page in the log, however long after it something changes.
test('he reads on in the Card view: no update moves his line, the list around the card has nothing to scroll, and his own scroll is not logged as a move', async ({ page, request }) => {
  const id = await thread(request, ['second', 'third', 'fourth', 'fifth'])
  await agent(request, id, { reply: words('The long answer', 30), state: 'answered' })
  const said: string[] = []
  page.on('console', (m) => { if (m.text().includes('moved by itself')) said.push(m.text()) })
  await open(page, 1)
  await page.locator(panel()).getByTestId('org-threads-view-card').click()
  await page.locator(BOX()).getByTestId('org-threads-card-thread').click()
  const body = page.locator(`${BOX()} .one-card-body`)
  await expect(body.locator(`[data-thread-id="${id}"]`).first()).toBeVisible({ timeout: 20_000 })
  await rests(page, 1500)
  const spare = () => page.locator(BOX()).evaluate((b) => b.scrollHeight - b.clientHeight)
  expect(await spare(), 'the list around the card scrolls nowhere (px)').toBe(0)
  const at = (await body.boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  await rests(page, 600)
  await page.mouse.wheel(0, 300)
  await expect.poll(() => body.evaluate((b) => b.scrollTop)).toBeGreaterThan(250)
  await rests(page, 1500)
  await watch(page)
  await agent(request, id, { latest: 'Now with straw' }); await shows(page, id, 'Now with straw'); await stood(page, 'a new line of the card')
  await agent(request, id, { reply: words('News on it', 5), state: 'answered' }); await shows(page, id, 'News on it'); await stood(page, 'another answer on the card')
  await agent(request, ids.threads[0]!, { reply: words('Other news', 5), state: 'answered' }); await stood(page, 'an answer on another card')
  await thread(request, []); await stood(page, 'a new thread')
  await page.setViewportSize({ width: 1500, height: 930 }); await rests(page, 1200); await page.setViewportSize({ width: 1500, height: 950 }); await rests(page, 1200)
  expect(await spare(), 'and nowhere after the pane was lower and is as tall again (px)').toBe(0)
  // A line comes under the card as it stands (what the list says of a place he hid), and goes again.
  const under = (on: boolean) => page.locator(BOX()).evaluate((b, on) => {
    const view = b.querySelector('.one-card-body')!.closest('.org-threads > *')!
    if (!on) { view.parentElement!.querySelector('[data-under]')!.remove(); return }
    const line = view.parentElement!.appendChild(document.createElement('div'))
    line.dataset.under = ''
    line.style.cssText = 'flex:none;height:30px'
  }, on)
  const over = () => page.locator(BOX()).evaluate((b) => b.querySelector('.one-card-body')!.getBoundingClientRect().bottom - b.querySelector('[data-under]')!.getBoundingClientRect().top)
  await under(true)
  await expect.poll(spare, { message: 'the line under the card has its room, and the list still scrolls nowhere (px)' }).toBe(0)
  expect(await over(), 'the card stands over no part of the line (px)').toBeLessThanOrEqual(0)
  await under(false)
  await rests(page, 600)
  expect(await spare()).toBe(0)
  expect(said, 'what the page log calls a move of its own').toEqual([])
})
