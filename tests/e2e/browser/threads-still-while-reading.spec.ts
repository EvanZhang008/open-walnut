/**
 * He reads a card of his Threads list and touches nothing: whatever comes in, the line at the middle of the list stays where it
 * is on the screen in every painted frame (2026-12-28, the user, for the sixth time: whatever is new may not disturb what he
 * reads; his own page's log that day: news drawn into the card he read, under its head and over his line, moved it 166 and 54 px).
 * The chat's half of the same rule: chat-still-while-reading.spec.ts.
 *
 * With the pointer on the card, with it in the chat beside the list, and while he writes in the chat's composer, each kind of
 * update is sent once: to the card he reads, to those around it, and room that opens inside his card with no name at all,
 * so an update made later is held to the rule without an entry here.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { THREAD_FLAGS, THREAD_OFF } from './threads-switches'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const ids = { task: '', sid: '', threads: [] as string[] }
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
async function thread(request: APIRequestContext): Promise<string> {
  const k = ++n
  const { thread: t } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.task}/threads`, { text: `How is bed ${k} doing ${STAMP}?` })
  await agent(request, t.id, { title: `Garden bed ${k} ${STAMP}`, latest: `Bed ${k} is up`, reply: words(`Bed ${k} first`, 4), state: 'answered' })
  for (const q of ['second', 'third']) {
    await call(request, 'post', `/api/v1/tasks/${ids.task}/threads`, { text: `And its ${q} row?`, thread: t.id })
    await agent(request, t.id, { reply: words(`Bed ${k} ${q}`, 4), state: 'answered' })
  }
  return t.id
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const f = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, f.walnutHome, { ...Object.fromEntries(THREAD_FLAGS.map((x) => [x, true])), ...Object.fromEntries(THREAD_OFF.map((x) => [x, false])) })
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, source: 'local' })
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${f.fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  for (let i = 0; i < 8; i++) ids.threads.push(await thread(request))
})
test.afterAll(async ({ request }) => {
  await release?.(request)
  if (ids.sid) await request.post(`/api/v1/sessions/${ids.sid}/terminate`, { data: { force: true } })
  if (ids.task) await request.delete(`/api/tasks/${ids.task}?force=true`)
})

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

/** His task's chat with its Threads list beside it, drawn whole. */
async function open(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const chip = page.locator(panel()).getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  await expect.poll(() => page.locator(`${BOX()} ${CARD}`).count(), { timeout: 40_000 }).toBeGreaterThanOrEqual(7) // eight; the one a test before was done with may stand under Done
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
    // A Request over his line opens and all of his card is drawn anew in one go (2026-12-29, his page: 3,913 px down).
    await page.evaluate(() => {
      const card = (window as unknown as { __ts: Watch }).__ts.line.closest('[data-thread-id]')!
      for (const part of [...card.children]) part.replaceWith(part.cloneNode(true))
      card.prepend(Object.assign(document.createElement('div'), { style: 'height:3900px' }))
    })
    await stood(page, 'a Request over his line opens as his card is drawn anew')
  })
}

// His own press on a group's head, with no card under his pointer (a tap leaves none there): what it opens or shuts is laid out from the
// head, which stays in his sight. Held by the line at the middle, it went 750 px up or 650 px down (review, 2026-12-29).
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

// 2026-12-28, the user: a card of a subtask went to its one line 2 to 4 s after he wrote on it, and he lost what he read.
test('he writes at the foot of a card a subtask works on: it stands open as its work begins, goes on and is answered', async ({ page, request }) => {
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
// 2026-12-29, the user: "any time that page is gone, switched out and back, what is grayed out goes back to hidden". It folds as he
// leaves, where he sees none of it, and the line he read stands where it was in every frame he sees once he is back.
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

// 2026-12-29: his field stood in a Request he was done with, another row was held for it, and what he wrote in was 2,502 px away.
test('he leaves half a sentence in a Request he is done with: its field stands where it was as he comes back', async ({ page }) => {
  await open(page)
  const his = page.locator(`${BOX()} ${CARD}`).nth(3), mine = page.locator(`${BOX()} ${CARD}[data-thread-id="${await his.getAttribute('data-thread-id')}"]`)
  const key = mine.getByRole('button', { name: /^Acknowledge( all \d+)?$/ }).filter({ visible: true })
  while (await key.count()) { await key.last().click(); await rests(page, 400) }
  await mine.getByTestId('org-thread-box-reply').filter({ visible: true }).nth(1).click()
  const field = mine.locator('textarea:focus')
  await field.pressSequentially('And the far row')
  await field.evaluate((el) => el.scrollIntoView({ block: 'center' }))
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
