/**
 * The Time view of a Threads list (experiment threads_time_view; web/src/components/org/ThreadTimeList.tsx),
 * by thread and by conversation, in the side pane and at a phone's width. Made-up threads only
 * (thread-look-helpers.ts). Held here: newest first and no groups; what has nothing for him is under one line at the
 * end, each a line of its own, folded again each time he comes back; what he sends while scrolled down is in sight at once and moves
 * nothing else; Acknowledge greys it in place, with its Undo; the end of the list draws every one.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, endTimer, openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, send } from './thread-reply-card-helpers'
import { T, barBottom, cleanLook, scroller, seedLook, setScroll, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS as FLAGS, TIME_SERVER_ON, at, items, openRest, restLine } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** The one decision of the lead's own, with choices. */
const PATH_THREAD = 'th-0ff500000000'
/** Another, for words that are begun and never sent. */
const GATE_THREAD = 'th-0ffa00000000'
/** A third, chosen with its number key. */
const FENCE_THREAD = 'th-0ffb00000000'
/** Two of it wait: each is a stop of the sweep. */
const LID_THREAD = 'th-0ffc00000000'
/** Taller than the view, the oldest of all, one per walk: words to read by thread, a decision by conversation. */
const LONG_WALKS = [['the side pane', 1440, 'thread', 'th-0ffd00000000'], ['a phone', 390, 'thread', 'th-0ffe00000000'], ['the side pane', 1440, 'conversation', 'th-0fff00000000']] as const
/** Near the top of the list however many threads the tests before added, so it is drawn when the page opens. */
const NEAR_TOP = T.beds[38]!
/** His own words on a decision end it: without `threads_answer_before_ask` one he answered in words stays open, and comes back whole at his Clear all. */
const SERVER_ON = { ...TIME_SERVER_ON, threads_answer_before_ask: true }
/** Two he acknowledged and closed, one per size. */
const CLOSED = ['th-0ff600000000', 'th-0ff700000000']
/** At work, with an update he has not read, and one at work with nothing for him. */
const AT_WORK = { news: 'th-0ff800000000', quiet: 'th-0ff900000000' }
let look: Look | undefined
test.setTimeout(240_000)
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  look = await seedLook(request, 'Time view', STAMP, ({ q, thread }) => [{ ...thread(PATH_THREAD, 'Greenhouse path', [q(150, 'Gravel path or brick path?', 'Both fit. My pick is brick.')], 60), state: 'needs', needsAt: new Date(Date.now() - 60 * 60_000).toISOString(), ask: 'Gravel path or brick path?', options: [{ id: 'o1', label: 'Brick path', recommended: true }, { id: 'o2', label: 'Gravel path' }] },
    { ...thread(GATE_THREAD, 'Garden gate', [q(149, 'Oak or steel for the gate?', 'Both last. My pick is oak.')], 59), state: 'needs', needsAt: new Date(Date.now() - 59 * 60_000).toISOString(), ask: 'Oak or steel for the gate?', options: [{ id: 'o1', label: 'Oak gate', recommended: true }, { id: 'o2', label: 'Steel gate' }] },
    { ...thread(FENCE_THREAD, 'Fence colour', [q(148, 'White or green for the fence?', 'Both last. My pick is white.')], 58), state: 'needs', needsAt: new Date(Date.now() - 58 * 60_000).toISOString(), ask: 'White or green for the fence?', options: [{ id: 'o1', label: 'White fence', recommended: true }, { id: 'o2', label: 'Green fence' }] },
    ...LONG_WALKS.map(([, , way, id], n) => ({ ...thread(id, `Attic list ${n + 1}`, [q(3000 + n, `What of attic ${n + 1} goes?`, Array.from({ length: 60 }, (_, i) => `- Box ${i + 1} holds seed trays and twine.`).join('\n'))], 2900), ...(way === 'conversation' ? { state: 'needs', needsAt: new Date(Date.now() - 2900 * 60_000).toISOString(), ask: `Which boxes of attic ${n + 1} go?`, options: [{ id: 'o1', label: 'The first ten', recommended: true }, { id: 'o2', label: 'None' }] } : {}) })),
    thread(LID_THREAD, 'Rain barrel lid', [q(146, 'Is the lid ordered?', 'The lid is ordered.')], 57),
    { ...thread(AT_WORK.news, 'Pond pump', [{ ...q(170, 'Is the pump ordered?', 'The pump came and runs. The filter is next.'), req: 1, round: 'A', replies: [{ name: 'A1', id: 'rp-0ff8000001', at: new Date(Date.now() - 40 * 60_000).toISOString(), filedAt: new Date(Date.now() - 40 * 60_000).toISOString(), kind: 'update', text: 'The pump came and runs. The filter is next.', from: 'answer' }] }], 40), state: 'working' },
    { ...thread(AT_WORK.quiet, 'Tool shed', [q(171, 'Is the shed painted?', 'One coat is on.', true)], 41), state: 'working' },
    ...CLOSED.map((id, i) => ({ ...thread(id, `Compost bin ${i + 1}`, [q(240 - i, `Is bin ${i + 1} turned?`, `Bin ${i + 1} is turned.`, true)], 120), closed: { how: 'acked', at: new Date(Date.now() - 100 * 60_000).toISOString(), by: 'user' } }))])
  // The server keeps what an Acknowledge changed, so his Undo can name it; and serves each thread's status, which the cards go by.
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, SERVER_ON)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

/** The server holds these words of his on that thread. */
const filed = (request: APIRequestContext, id: string, words: string) => expect.poll(async () => {
  const { threads } = await (await request.get(`/api/v1/tasks/${look!.lead}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }
  return threads.find((t) => t.id === id)?.messages.some((m) => m.text === words)
}, { timeout: 30_000 }).toBe(true)
/** Whether `sel` is wholly inside the list's view, under its bar row. */
/** His words are in sight, where he sent them or in their own item: one gives way to the other as the server's copy comes. */
const inView = (page: Page, words: string) => scroller(page).evaluate((box, words) => {
  const all = [...box.querySelectorAll<HTMLElement>('[data-testid="org-threads"] *')].filter((el) => !el.children.length && el.textContent?.trim() === words)
  const bar = box.querySelector('[data-thread-list-bar]')?.getBoundingClientRect().bottom ?? box.getBoundingClientRect().top
  return all.some((el) => { const words = document.createRange(); words.selectNodeContents(el); const r = words.getBoundingClientRect(); return r.height > 0 && r.top >= bar - 1 && r.bottom <= box.getBoundingClientRect().bottom + 1 })
}, words)

/** `el` is whole in the list's view, or starts right at its top. */
async function wholeOrFromItsTop(page: Page, el: Locator): Promise<boolean> {
  const view = (await scroller(page).boundingBox())!, box = (await el.boundingBox())!
  // In a phone's short pane the bar row scrolls away with the list.
  const pinned = page.locator(`${RAIL} [data-thread-list-bar]`)
  const from = await pinned.count() ? Math.max(view.y, await barBottom(page)) : view.y
  return box.y >= from - 1 && (box.y + box.height <= view.y + view.height + 1 || box.y - from < 24)
}

/** One right edge for every time, and one place every name starts at, whatever the row is. */
async function oneEdge(page: Page): Promise<void> {
  const edges = await at(page, 'thread-time-list').evaluate((list) => {
    const seen = (sel: string) => [...list.querySelectorAll<HTMLElement>(sel)].filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect())
    return { times: [...new Set(seen('.thread-time-when').map((r) => Math.round(r.right)))], names: [...new Set(seen('.thread-time-name, .thread-time-line-name, .top-thread-line-title').map((r) => Math.round(r.left)))] }
  })
  expect(edges.times, 'times end at one edge').toHaveLength(1)
  expect(edges.names, 'names start at one place').toHaveLength(1)
}

test('a decision answered in his own words: greyed where it stands, his words in it, also once it is answered', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const path = items(page).and(page.locator(`[data-thread-id="${PATH_THREAD}"]`)).first()
  await path.scrollIntoViewIfNeeded({ timeout: 20_000 })
  await path.locator('textarea').first().click()
  await page.keyboard.type('Take the brick, with a gravel edge')
  await framesDrawn(page, 6)
  await shot(page, at(page, 'org-threads').first(), 'decision-typing')
  const was = (await path.boundingBox())!
  await page.keyboard.press('Enter')
  const held = path.getByTestId('thread-stay-box')
  const said = held.getByTestId('thread-stay-said-words')
  for (const when of ['sent', 'later']) {
    await expect(said).toHaveText('Take the brick, with a gravel edge')
    await page.waitForTimeout(when === 'sent' ? 500 : 5_000)
    await shot(page, at(page, 'org-threads').first(), `decision-${when}`)
    const box = (await held.boundingBox())!, words = (await said.boundingBox())!, now = (await path.boundingBox())!
    expect(words.x >= box.x && words.x + words.width <= box.x + box.width + 1 && words.y >= box.y - 1 && words.y + words.height <= box.y + box.height + 1, `his words inside the room the field had (${when})`).toBe(true)
    expect(await held.locator('.thread-stay-said').evaluate((el) => getComputedStyle(el).backgroundColor), 'a bubble, as every word of his').not.toBe('rgba(0, 0, 0, 0)')
    expect(Math.abs(now.y - was.y) + Math.abs(now.height - was.height), 'the item stands where it was').toBeLessThan(2)
    // As a picked one: its foot says what he did with his Clear all, and what he chose among are keys that are off.
    await expect(path.getByTestId('thread-ack-stay-clear')).toBeVisible()
    await expect(path.getByTestId('thread-ack-stay-label')).toContainText('Replied')
    for (const key of await path.locator('.org-answer-options .btn').all()) await expect(key).toHaveAttribute('aria-disabled', 'true')
    // The field his words lie over is not seen through them.
    expect(await path.locator('textarea').first().evaluate((el) => { let seen = 1; for (let e: Element | null = el; e; e = e.parentElement) seen *= Number(getComputedStyle(e).opacity); return seen }), 'no field under his words').toBe(0)
  }
  // He reads the next one, the pointer off the list: its answer moves nothing.
  await page.mouse.move(4, 4)
  await expect(items(page).filter({ hasText: 'Take the brick, with a gravel edge' }), 'his words stand once').toHaveCount(1)
  const stood = (await path.boundingBox())!
  const group = await path.getAttribute('data-group')
  await nodeSays(request, look!.lead, PATH_THREAD, { reply: 'The bricks come on Tuesday.', state: 'answered' })
  await expect(items(page).filter({ hasText: 'The bricks come on Tuesday.' })).toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 10)
  const his = items(page).and(page.locator(`[data-group="${group}"]`))
  const now = (await his.boundingBox())!
  expect(Math.abs(now.y - stood.y) + Math.abs(now.height - stood.height), 'nothing he looks at moved as its answer came').toBeLessThan(2)
  await shot(page, at(page, 'org-threads').first(), 'decision-answered')
  await expect(his.getByTestId('thread-stay-said-words'), 'his words stay where he wrote them').toHaveText('Take the brick, with a gravel edge')
  // The node asks another thing: the question is drawn whole, with a field for his words, and no blank where his answer was.
  await nodeSays(request, look!.lead, PATH_THREAD, { reply: 'Two edges are in stock. My pick is slate. Once you pick, I order it.', state: 'needs', ask: 'Slate or oak for the edge?', options: [{ id: 'o1', label: 'Slate edge', recommended: true }, { id: 'o2', label: 'Oak edge' }], user_kind: 'user_own', user_kind_why: 'It is his path.' })
  const asks = items(page).filter({ has: page.getByText('Slate or oak for the edge?') })
  await expect(asks, 'the new question is one item, not drawn again in the one he answered').toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'decision-asked-again')
  await expect(asks.locator('.org-answer-options .btn').first()).toBeVisible()
  await expect(asks.locator('textarea').first()).toBeEditable()
  await expect(asks, 'only what he answered is grey').not.toHaveClass(/is-greyed/)
  await expect(asks.getByTestId('thread-time-unread')).toBeAttached()
  // Two items of one thread now, the new one above.
  const answered = items(page).and(page.locator(`[data-thread-id="${PATH_THREAD}"]`)).filter({ has: page.getByTestId('thread-stay-said-words') })
  await expect(answered, 'the one he answered stays as he left it').toHaveClass(/is-greyed/)
  await expect(answered.getByTestId('thread-stay-said-words')).toHaveText('Take the brick, with a gravel edge')
  await expect(answered.locator('.org-answer-options')).toHaveCount(1)
  await setScroll(page, 0)
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'decision-new-question')
})

test('a thread at work with an update he has not read is open; one with nothing for him is a line', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_conversation_status', 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-thread').click()
  const row = (id: string) => at(page, 'org-threads').locator(`li[data-thread-id="${id}"]`).first()
  await row(AT_WORK.news).scrollIntoViewIfNeeded()
  await framesDrawn(page, 8)
  await shot(page, at(page, 'org-threads').first(), 'at-work')
  await expect(row(AT_WORK.news).getByText('Needs you').first()).toBeVisible()
  await expect(row(AT_WORK.news)).not.toHaveClass(/org-thread-folded/)
  await expect(row(AT_WORK.news).getByText('The pump came and runs.').first()).toBeVisible()
  await expect(row(AT_WORK.quiet), 'it stands under the line of what is not for him').toHaveCount(0)
  await openRest(page)
  await expect(row(AT_WORK.quiet)).toHaveClass(/org-thread-folded/)
})

test('what he acknowledged keeps its place and its height while he reads there, both ways; its minute over and he past it, it is a line, and the one he reads stands', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  for (const way of ['conversation', 'thread'] as const) {
    await at(page, `org-threads-time-${way}`).click()
    const all = way === 'conversation' ? items(page) : at(page, 'org-thread')
    const ids = (way === 'conversation' ? [30, 29, 28] : [26, 25, 24]).map((n) => T.beds[n]!), rows = ids.map((id) => all.and(page.locator(`[data-thread-id="${id}"]`)).first())
    const [above, reads, below] = rows as [Locator, Locator, Locator]
    await reads.scrollIntoViewIfNeeded()
    const placeOf = async (r: Locator) => { const b = (await r.boundingBox())!; return [Math.round(b.y), Math.round(b.height)] as const }
    const stands = async (r: Locator, was: readonly [number, number], what: string) => { const now = await placeOf(r); for (const i of [0, 1] as const) expect(Math.abs(now[i] - was[i]), `${way}, ${what}: ${['its top', 'its height'][i]}, ${was[i]} px, now ${now[i]} px`).toBeLessThan(2) }
    const all3 = async () => [await placeOf(above), await placeOf(reads), await placeOf(below)] as const
    const greyed = (r: Locator) => (way === 'conversation' ? expect(r).toHaveClass(/is-greyed/) : expect(r).toHaveAttribute('data-ack-stay', ''))
    for (const [n, r] of [above, reads].entries()) {
      // Its key under the pointer before anything is measured: a scroll that brings it there is no work of his press.
      const key = r.getByRole('button', { name: 'Acknowledge', exact: true }).first()
      await key.hover()
      await framesDrawn(page, 8)
      const stood = await all3()
      await key.click()
      await greyed(r)
      await framesDrawn(page, 45)
      for (const [i, x] of rows.entries()) await stands(x, stood[i]!, `row ${i} at his press on row ${n}`)
    }
    await shot(page, at(page, 'org-threads').first(), `stay-${way}-pressed`)
    // The middle line of the list, which says what he reads (web/src/components/org/reads-here.ts), runs through the second of them.
    await reads.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.mouse.move(4, 4)
    await framesDrawn(page, 8)
    const was = await all3()

    // Both minutes over: the one he reads in stays as it is, the one above it leaves, and nothing he reads moves for it.
    expect(await endTimer(page, 'last', 50)).toBeGreaterThan(0)
    const left = (r: Locator) => (way === 'conversation' ? expect(r).toHaveClass(/is-line/) : expect(r).toHaveCount(0))
    await left(above)
    await framesDrawn(page, 90)
    await shot(page, at(page, 'org-threads').first(), `stay-${way}-past`)
    await greyed(reads)
    await stands(reads, was[1], 'the one he reads, past its minute')
    await stands(below, was[2], 'the one under it')
    await expect(reads.getByRole('button', { name: 'Reply', exact: true }).first(), 'read, and he can still reply').toBeVisible()

    // He scrolls on to the next: the one he read is a line too, and the next stands where his scroll left it.
    const box = (await scroller(page).boundingBox())!, by = Math.ceil(was[2][0] + was[2][1] / 2 - (box.y + box.height / 2))
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 24)
    await page.mouse.wheel(0, by)
    await left(reads)
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `stay-${way}-read-on`)
    await stands(below, [was[2][0] - by, was[2][1]], 'the one he reads now')
    if (way === 'conversation') {
      await at(page, 'org-threads-view-list').click()
      await at(page, 'org-threads-view-time').click()
      await openRest(page)
      for (const r of [above, reads]) await expect(r, 'a line still as he comes back').toHaveClass(/is-line/)
    } else {
      await openRest(page)
      for (const id of ids.slice(0, 2)) await expect(at(page, 'org-threads').locator(`li[data-thread-id="${id}"]`).first(), 'a line under the one at the end').toHaveClass(/org-thread-folded/)
    }
  }
})

test('by thread, a read one he opened is its line each time he comes back; his Reply stays a bubble once it is answered', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-thread').click()
  const row = (id: string) => at(page, 'org-threads').locator(`li[data-thread-id="${id}"]`).first()
  const hedge = row(T.hedge), LINE = /org-thread-folded/
  const show = async () => { await hedge.getByTestId('org-thread-show').click(); await expect(hedge).not.toHaveClass(LINE) }
  await openRest(page)
  await expect(hedge).toHaveClass(LINE)
  await show()
  // Words that come while he reads it leave it open.
  await nodeSays(request, look!.lead, T.beds[7]!, { reply: 'Bed 8 is weeded.', state: 'answered' })
  await expect(row(T.beds[7]!)).toContainText('Bed 8 is weeded.', { timeout: 30_000 })
  await expect(hedge).not.toHaveClass(LINE)
  for (const [out, back] of [['org-threads-view-list', 'org-threads-view-time'], ['org-threads-time-conversation', 'org-threads-time-thread']] as const) {
    await at(page, out).click()
    await framesDrawn(page, 6)
    await at(page, back).click()
    await openRest(page)
    await expect(hedge, `${out} and back`).toHaveClass(LINE)
    await show()
  }
  await page.locator('.sidebar-nav a[href="/"]').first().click()
  await expect(page.getByTestId('org-page')).toBeHidden()
  await page.getByTestId('sidebar-org').click()
  await openRest(page)
  await expect(hedge, 'another page and back').toHaveClass(LINE, { timeout: 30_000 })

  const bed = row(T.beds[9]!)
  // The cards are drawn a few a frame as he comes back.
  await expect(async () => { await bed.scrollIntoViewIfNeeded({ timeout: 1_000 }) }).toPass({ timeout: 20_000 })
  await bed.getByRole('button', { name: 'Reply', exact: true }).first().click()
  await page.keyboard.type('Water it twice')
  await page.keyboard.press('Enter')
  const said = bed.locator('.org-thread-box-sent-words')
  await expect(said).toHaveText('Water it twice')
  await framesDrawn(page, 10)
  const stood = (await bed.boundingBox())!.y
  await nodeSays(request, look!.lead, T.beds[9]!, { reply: 'It is watered twice a day now.', state: 'answered' })
  await expect(bed).toContainText('It is watered twice a day now.', { timeout: 30_000 })
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'reply-answered-by-thread')
  await expect(said, 'his words stay where he wrote them').toHaveText('Water it twice')
  expect(await said.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
  expect(Math.abs((await bed.boundingBox())!.y - stood)).toBeLessThan(2)
})

test('by thread, Hide all leaves the name where it stood, and the card above it; so too under another greyed one', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-thread').click()
  const row = (n: number) => at(page, 'org-threads').locator(`li[data-thread-id="${T.beds[n]!}"]`).first()
  const y = async (n: number) => (await row(n).boundingBox())!.y
  // [the one cleared, the one that must stand with it, one above it greyed too]
  for (const [n, above, also] of [[33, 34, null], [31, 31, 32]] as const) {
    await expect(row(n)).toBeAttached()
    await row(n).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 6)
    for (const id of [also, n]) if (id !== null) { await row(id).getByRole('button', { name: 'Acknowledge', exact: true }).first().click(); await expect(row(id)).toHaveAttribute('data-ack-stay', /.*/) }
    // Every card drawn: one still to come is as tall as it was in the List, and what it lacks (half a pixel each) is no doing of the Hide all.
    await expect(at(page, 'org-threads').locator('.is-soon')).toHaveCount(0, { timeout: 60_000 })
    await framesDrawn(page, 8)
    const was = [await y(n), await y(above)]
    await clearAll(row(n))
    await expect(row(n)).toHaveClass(/org-thread-folded/)
    await framesDrawn(page, 30)
    await shot(page, at(page, 'org-threads').first(), `cleared-by-thread-${n}`)
    expect([await y(n), await y(above)].map((v, i) => Math.round(Math.abs(v - was[i]!))), `bed ${n}: its name and the one above stand`).toEqual([0, 0])
  }
})

test('two conversations of one thread acknowledged: each has its own Undo, whichever came last', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const two = items(page).and(page.locator(`[data-thread-id="${T.barrel}"]`))
  await setScroll(page, 1e6)
  await expect(async () => { await setScroll(page, 1e6); await expect(two).toHaveCount(2, { timeout: 500 }) }).toPass({ timeout: 20_000 })
  const key = (n: number, name: string) => two.nth(n).getByRole('button', { name, exact: true })
  for (const [first, last] of [[0, 1], [1, 0]] as const) {
    await two.first().scrollIntoViewIfNeeded()
    for (const n of [first, last]) { await key(n, 'Acknowledge').click(); await expect(key(n, 'Undo')).toBeVisible() }
    await shot(page, at(page, 'org-threads').first(), `two-acknowledged-${first}`)
    // The first press taken back: that one is live, the other as it was, and it can still be undone.
    await key(first, 'Undo').click()
    await expect(key(first, 'Acknowledge')).toBeVisible()
    await expect(key(last, 'Undo')).toBeVisible()
    await expect(two.nth(last)).toHaveClass(/is-greyed/)
    await shot(page, at(page, 'org-threads').first(), `first-undone-${first}`)
    await key(last, 'Undo').click()
    await expect(key(last, 'Acknowledge')).toBeVisible()
  }
})

/** Time by conversation made anew: its newest first, right under the bar. */
async function atTheTop(page: Page): Promise<void> {
  // Its first of any kind: a decision is drawn as its card, among the conversations.
  await expect(at(page, 'thread-time-list').locator('> li').first()).toBeInViewport()
  await framesDrawn(page, 20)
  expect(await scroller(page).evaluate((box) => box.scrollTop), 'from its top').toBe(0)
}
/** Down the list till `el` is drawn. */
async function reach(page: Page, el: Locator): Promise<void> {
  await expect(async () => { await setScroll(page, 1e6); await expect(el).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 40_000 })
}
/** His Clear all on `el`; it goes once his Acknowledge of it is on the server (stay-clear-all.ts). */
async function clearAll(el: Locator): Promise<void> {
  await expect(async () => {
    const key = el.getByRole('button', { name: /^Hide all/ }).first()
    if (await key.isVisible()) await key.click({ timeout: 1_000 })
    await expect(el).toHaveClass(/is-line|org-thread-folded/, { timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
}

test('words begun on a decision wait there; Hide all leaves one line; what he opens or folds stays where he pressed it', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  // Words he left in a decision, a look at the List, and back: they are in its field, once.
  const gate = items(page).and(page.locator(`[data-thread-id="${GATE_THREAD}"]`)).first()
  await gate.scrollIntoViewIfNeeded({ timeout: 20_000 })
  const words = 'Oak, if it is dry'
  await gate.locator('textarea').first().click()
  await page.keyboard.type(words)
  await framesDrawn(page, 6)
  await at(page, 'org-threads-view-list').click()
  await framesDrawn(page, 12)
  await at(page, 'org-threads-view-time').click()
  await gate.scrollIntoViewIfNeeded({ timeout: 20_000 })
  await expect(gate.locator('textarea').first()).toHaveValue(words)
  // Again: the card takes them as it did, and they come along as they did.
  await at(page, 'org-threads-view-list').click()
  await expect(at(page, 'org-thread').and(page.locator(`[data-thread-id="${GATE_THREAD}"]`)).first().locator('textarea').first()).toHaveValue(words)
  await at(page, 'org-threads-view-time').click()
  await gate.scrollIntoViewIfNeeded({ timeout: 20_000 })
  await expect(gate.locator('textarea').first()).toHaveValue(words)
  await shot(page, at(page, 'org-threads').first(), 'words-back')
  await gate.locator('textarea').first().fill('')

  // One of a thread's two acknowledged, then Clear all: it is a line, the other as it was.
  const two = items(page).and(page.locator(`[data-thread-id="${T.frame}"]`))
  await expect(async () => { await setScroll(page, 1e6); await expect(two).toHaveCount(2, { timeout: 500 }) }).toPass({ timeout: 20_000 })
  // By its own name: once he is done with it, it stands under the line, after the other.
  const one = items(page).and(page.locator(`[data-group="${await two.first().getAttribute('data-group')}"]`))
  const other = two.and(page.locator(`:not([data-group="${await one.getAttribute('data-group')}"])`))
  await one.scrollIntoViewIfNeeded()
  const nameAt = async () => { const b = (await one.locator('.thread-time-name').boundingBox())!; return [Math.round(b.x), Math.round(b.height)] }
  const was = await nameAt()
  await one.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(one).toHaveClass(/is-greyed/)
  await framesDrawn(page, 10)
  expect(await nameAt(), 'greyed, its name stands where it stood, on as many lines').toEqual(was)
  await clearAll(one)
  await expect(other).not.toHaveClass(/is-line|is-greyed/)

  // Deep in the list he writes in one, looks at the List and comes back: Time is by the time again, its newest on top, and he is there.
  const deep = items(page).and(page.locator(`[data-thread-id="${T.beds[20]!}"]`)).first()
  await expect(async () => { await setScroll(page, 4_000); await expect(deep).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await deep.scrollIntoViewIfNeeded()
  await deep.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.keyboard.type('Plant it a week later')
  await page.keyboard.press('Enter')
  // His words are in sight at once, and stay where he wrote them, once.
  await filed(request, T.beds[20]!, 'Plant it a week later')
  await expect(items(page).and(page.locator(`[data-thread-id="${T.beds[20]!}"]`))).toHaveCount(1)
  expect(await inView(page, 'Plant it a week later'), 'his words are in sight').toBe(true)
  await deep.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(deep.getByTestId('org-thread-box-reply-sent')).toHaveText('Plant it a week later')
  await framesDrawn(page, 8)
  await at(page, 'org-threads-view-list').click()
  const count = page.locator(RAIL).getByRole('tab', { name: /^Threads/ })
  const threadsBefore = (await count.textContent())!
  const { thread: late } = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${look!.lead}/threads`, { text: 'Is the hose mended?' })
  await nodeSays(request, look!.lead, late.id, { reply: 'The hose is mended.', state: 'answered' })
  // The List keeps it above, behind its own dot; the tab's count says it is here.
  await expect(count).not.toHaveText(threadsBefore, { timeout: 30_000 })
  await at(page, 'org-threads-view-time').click()
  await expect(items(page).first(), 'what came meanwhile is the first').toHaveAttribute('data-thread-id', late.id)
  await expect.poll(() => inView(page, 'The hose is mended.'), { message: 'and in his view' }).toBe(true)
  // What he wrote before he left waits for its answer: not for him yet, so it is the first under the line at the end.
  await expect(items(page).and(page.locator(`[data-thread-id="${T.beds[20]!}"]`))).toHaveCount(0)
  await openRest(page)
  await expect(at(page, 'thread-time-list-rest').locator('> li').first(), 'then what he wrote before he left').toHaveAttribute('data-thread-id', T.beds[20]!)
  await expect(async () => { await setScroll(page, 1e6); await expect(two).toHaveCount(2, { timeout: 500 }) }).toPass({ timeout: 20_000 })

  // A read one opened, and folded again: its head stays where he pressed, also with the pointer elsewhere before.
  // In the middle of his view: near the list's end its line stands low, and scrolled down out of it, the click itself scrolled.
  await one.getByTestId('thread-time-line').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 8)
  const y = (await one.boundingBox())!.y
  await one.getByTestId('thread-time-line').click()
  await framesDrawn(page, 10)
  expect(Math.abs((await one.boundingBox())!.y - y), 'opened where it stood').toBeLessThan(2)
  const colours = await one.evaluate((el) => ['.thread-time-name button', '.org-thread-words', '.org-thread-summary'].map((k) => getComputedStyle(el.querySelector(k)!).color))
  expect(new Set(colours).size, `seen is grey to the last word: ${colours.join(' ')}`).toBe(1)
  await one.getByTestId('thread-time-fold').click()
  await framesDrawn(page, 10)
  expect(Math.abs((await one.boundingBox())!.y - y), 'folded where it stood').toBeLessThan(2)
})

test('an answer written on the thread is in the question it answers; what he looks at stands still as more comes', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const base = `/api/v1/tasks/${look!.lead}/threads`
  const { thread } = await send<{ thread: { id: string } }>(request, 'post', base, { text: 'Is the lock mended?' })
  const lock = items(page).and(page.locator(`[data-thread-id="${thread.id}"]`))
  // His question alone is not for him: it is under the line at the end till there is an answer to read.
  await filed(request, thread.id, 'Is the lock mended?')
  await expect(lock).toHaveCount(0)
  const say = async (reply: string, state: string) => {
    await nodeSays(request, look!.lead, thread.id, { reply, state })
    await expect(lock.filter({ hasText: reply })).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 10)
  }
  // Nor is a word on the way: its card calls it handled too, so it is under that line (9de0ce8883).
  await nodeSays(request, look!.lead, thread.id, { reply: 'It sticks.', state: 'working' })
  await framesDrawn(page, 60)
  await expect(lock).toHaveCount(0)
  await say('It sticks, a locksmith is asked.', 'answered')
  await expect(lock, 'the question and its answer are one item').toHaveCount(1)
  // He reads further down: longer words there move nothing he looks at, and the dot at the top says so.
  // One no test before this has acknowledged: a read one is under the line at the end, and never comes in as he scrolls.
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[28]!}"]`)).first()
  // It came in above what he had: once he has it in view there is nothing new.
  await setScroll(page, 0)
  await expect(at(page, 'thread-feed-top-dot')).toHaveCount(0)
  // More are drawn as the end comes near.
  await expect(async () => { if (!(await bed.count())) await setScroll(page, 1e6); await bed.scrollIntoViewIfNeeded({ timeout: 1_000 }) }).toPass({ timeout: 20_000 })
  await bed.hover()
  await expect(at(page, 'thread-feed-top-dot')).toHaveCount(0)
  const y = (await bed.boundingBox())!.y
  await say('The lock on the lighthouse model is mended. It has a new cylinder. The model door closes well now, and the old toy keys do not fit after that. Keep the spare toy key in the box beside the model.', 'answered')
  await expect(lock).toHaveCount(1)
  expect(Math.abs((await bed.boundingBox())!.y - y), 'what he reads stands still').toBeLessThan(2)
  await expect(at(page, 'thread-feed-top-dot'), 'newer words in one he had are said at the top').toBeVisible()
  await setScroll(page, 0)
  await framesDrawn(page, 8)
  await shot(page, at(page, 'org-threads').first(), 'answer-in-its-question')
  await expect(lock.first()).toContainText('Is the lock mended?')
  await lock.first().getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(lock.first()).toHaveClass(/is-greyed/)
  await expect(lock.first().getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
})

for (const width of [1440, 390, 320]) {
  test(`${width} wide: every row says its time whole, and nothing he did runs out of its item`, async ({ page }) => {
    await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
    await openLead(page, look!.project, NEAR_TOP)
    if (width < 500) await page.setViewportSize({ width, height: 780 })
    await at(page, 'org-threads-view-time').click()
    // By thread: the head of a card says the time it goes by.
    await at(page, 'org-threads-time-thread').click()
    const bed = at(page, 'org-thread').and(page.locator(`[data-thread-id="${T.beds[36]!}"]`)).first()
    await expect(bed).toBeAttached()
    await bed.scrollIntoViewIfNeeded()
    await expect(bed.getByTestId('org-thread-time')).toBeVisible()
    await framesDrawn(page, 8)
    await shot(page, at(page, 'org-threads').first(), `times-thread-${width}`)
    if (width === 320) {
      const [state, time, title] = await Promise.all(['.org-thread-state', '[data-testid="org-thread-time"]', '.org-thread-title'].map(async (sel) => (await bed.locator(`.org-thread-head ${sel}`).first().boundingBox())!))
      expect(Math.abs(state!.y - title!.y), 'the status is beside the first line of the name').toBeLessThan(6)
      expect(state!.x, 'at its right').toBeGreaterThanOrEqual(title!.x + title!.width)
      expect(time!.y, 'and the time is under it').toBeGreaterThan(state!.y + state!.height - 2)
      expect(Math.abs(time!.x + time!.width - state!.x - state!.width), 'both end at one edge').toBeLessThan(2)
    }
    const fold = bed.getByTestId('org-thread-close')
    await fold.click()
    await expect(bed.getByTestId('org-thread-folded-time')).toBeVisible()
    await shot(page, at(page, 'org-threads').first(), `times-thread-folded-${width}`)
    const ends = await at(page, 'org-threads').first().evaluate((list) => [...new Set([...list.querySelectorAll<HTMLElement>('[data-testid="org-thread-folded-time"], [data-testid="org-thread-time"]')].filter((el) => el.getClientRects().length).map((el) => Math.round(el.getBoundingClientRect().right)))])
    expect(ends, 'by thread too the times end at one edge, a card\'s and a line\'s').toHaveLength(1)
    await bed.getByTestId('org-thread-show').click()

    await setScroll(page, 0)
    await at(page, 'org-threads-time-conversation').click()
    const item = items(page).and(page.locator(`[data-thread-id="${T.beds[36]!}"]`)).first()
    await expect(item).toBeAttached()
    await item.scrollIntoViewIfNeeded()
    await item.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect(item).toHaveClass(/is-greyed/)
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `times-conversation-${width}`)
    const out = await items(page).evaluateAll((els) => els.flatMap((el) => {
      const box = el.getBoundingClientRect()
      const when = el.querySelector<HTMLElement>('.thread-time-when')
      const cut = when && when.scrollWidth > when.clientWidth + 1 ? [`time cut: ${el.textContent!.slice(0, 40)}`] : []
      const past = [...el.querySelectorAll<HTMLElement>('button, .thread-ack-stay-label, .thread-time-when')].filter((k) => k.getClientRects().length && k.getBoundingClientRect().right > box.right + 1)
      const foot = [...el.querySelectorAll<HTMLElement>('.org-thread-entry-meta > *, .org-thread-entry-meta button')].filter((k) => k.getClientRects().length && getComputedStyle(k).visibility !== 'hidden')
      const over = foot.flatMap((a) => foot.filter((b) => b !== a && !a.contains(b) && !b.contains(a)).filter((b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return x.left < y.left && x.right > y.left + 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1 }).map((b) => `over each other: ${a.textContent!.slice(0, 30)} / ${b.textContent!.slice(0, 30)}`))
      return [...cut, ...over, ...past.map((k) => `past its edge: ${k.textContent!.slice(0, 40)}`)]
    }))
    expect(out).toEqual([])
    await oneEdge(page)
    await item.getByRole('button', { name: 'Undo', exact: true }).click()
    // One he puts aside: until when it says at its foot, and every key stays inside.
    const aside = items(page).and(page.locator(`[data-thread-id="${T.beds[{ 1440: 35, 390: 17, 320: 16 }[width]!]!}"]`)).first()
    // Further down than what is drawn first: more comes as he scrolls to the end.
    await expect(async () => { if (!(await aside.count())) await setScroll(page, 1e6); await aside.scrollIntoViewIfNeeded({ timeout: 1_000 }) }).toPass({ timeout: 20_000 })
    await aside.getByTestId('org-thread-box-more').click()
    await page.getByRole('menuitem', { name: 'Snooze 10 min' }).click()
    await expect(aside.locator('.org-conversation-status')).toContainText('Snoozed until')
    await framesDrawn(page, 8)
    await shot(page, at(page, 'org-threads').first(), `snoozed-${width}`)
    expect(await aside.evaluate((el) => { const right = el.getBoundingClientRect().right; return [...el.querySelectorAll('button')].filter((k) => k.getClientRects().length && k.getBoundingClientRect().right > right).map((k) => k.textContent) }), 'no key past its edge').toEqual([])
  })
}

for (const [name, width] of [['the side pane', 1440], ['a phone', 390]] as const) {
  test(`${name}: each way of Time comes back at what he read`, async ({ page }) => {
    await preparePage(page, width === 390 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
    await openLead(page, look!.project, NEAR_TOP)
    if (width === 390) await page.setViewportSize({ width, height: 780 })
    await at(page, 'org-threads-view-time').click()
    const read = (sel: string, id: string) => scroller(page).evaluate((box, [sel, id]) => {
      const edge = Math.max(box.getBoundingClientRect().top, box.querySelector('[data-thread-list-bar]')?.getBoundingClientRect().bottom ?? 0)
      const el = [...box.querySelectorAll<HTMLElement>(sel!)].find((e) => e.getBoundingClientRect().bottom > edge + 1)!
      return { id: el.getAttribute(id!)!, y: el.getBoundingClientRect().top }
    }, [sel, id])
    const ways = [['conversation', '.thread-time-item[data-group]', 'data-group'], ['thread', 'li.org-thread[data-thread-id]', 'data-thread-id']] as const
    // Cards over it are drawn after it, each of a height with a part of a pixel, and a list scrolls by whole ones: within half of one is where it stood.
    // Rounded first, a row 0.3 px off read as a whole pixel off.
    const HALF = 0.5 + 1 / 64
    const back = async (n: number, was: { id: string; y: number }) => {
      const [way, sel, id] = ways[n]!
      const off = async () => { const now = await read(sel, id); return now.id === was.id ? Math.abs(now.y - was.y) : `at ${now.id}` }
      await expect.poll(async () => { const px = await off(); return typeof px === 'number' && px <= HALF ? 'there' : px }, { message: `by ${way}: the one he read, where it stood` }).toBe('there')
      await framesDrawn(page, 20)
      await expect(at(page, 'org-threads').locator('.is-soon')).toHaveCount(0, { timeout: 60_000 })
      expect(await off(), `by ${way}: it stays there`).toBeLessThanOrEqual(HALF)
    }
    const left: Array<{ id: string; y: number }> = []
    for (const [n, [way, sel, id]] of ways.entries()) {
      await at(page, `org-threads-time-${way}`).click()
      for (let i = 0; i < 3; i++) { await scroller(page).hover(); await page.mouse.wheel(0, 2_600); await framesDrawn(page, 8) }
      left.push(await read(sel, id))
      // A look at another tab of the pane and back.
      await page.locator(RAIL).getByRole('tab', { name: /^Tasks/ }).click()
      await framesDrawn(page, 8)
      await page.locator(RAIL).getByRole('tab', { name: /^Threads/ }).click()
      await back(n, left[n]!)
    }
    // A phone's bar row scrolls away with the list: its switch is pressed at the top, so that is the place he leaves.
    if (width === 390) return
    await at(page, 'org-threads-view-list').click()
    await framesDrawn(page, 8)
    await at(page, 'org-threads-view-time').click()
    await back(1, left[1]!)
    // By conversation goes by the time: picked again, it is made anew and he starts at its top.
    await at(page, 'org-threads-time-conversation').click()
    await atTheTop(page)
  })
}

for (const [name, view, phone] of [['the side pane', { width: 1440, height: 900, theme: 'light' as const }, false], ['a phone', { width: 390, height: 780, theme: 'light' as const }, true]] as const) {
  test(`Time in ${name}: by thread, by conversation, his words at once, read ones folded`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await preparePage(page, phone ? { width: 1256, height: 775, theme: 'light' } : view, [...FLAGS, 'threads_time_view'])
    await openLead(page, look!.project, NEAR_TOP)
    if (phone) await page.setViewportSize({ width: view.width, height: view.height })
    await framesDrawn(page, 8)
    const tag = phone ? 'phone' : 'pane'

    // By thread, the first pick: every thread one card in one plain list, the newest content first.
    await at(page, 'org-threads-view-time').click()
    await expect(at(page, 'org-threads-time-thread')).toHaveAttribute('aria-checked', 'true')
    await expect(at(page, 'org-thread-group')).toHaveCount(0)
    await framesDrawn(page, 8)
    await shot(page, at(page, 'org-threads').first(), `${tag}-by-thread`)

    // At the very top too, a card that comes in and its reply move nothing he looks at.
    const card = at(page, 'org-thread').filter({ hasText: 'Greenhouse path' }).first()
    await setScroll(page, 0)
    await framesDrawn(page, 6)
    const stands = (await card.boundingBox())!.y
    const { thread: gate } = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${look!.lead}/threads`, { text: `Is the shed locked, ${tag}?` })
    const gateCard = at(page, 'org-thread').and(page.locator(`[data-thread-id="${gate.id}"]`)).first()
    // His question alone is not for him yet: it is under the line at the end.
    await filed(request, gate.id, `Is the shed locked, ${tag}?`)
    await framesDrawn(page, 10)
    await expect(gateCard).toHaveCount(0)
    expect(Math.abs((await card.boundingBox())!.y - stands), 'by thread, a new card came in: his card stands still').toBeLessThan(2)
    await nodeSays(request, look!.lead, gate.id, { reply: 'The shed is locked.', state: 'answered' })
    await expect(gateCard).toContainText('The shed is locked.', { timeout: 30_000 })
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `${tag}-by-thread-new`)
    expect(Math.abs((await card.boundingBox())!.y - stands), 'by thread, its reply came: his card stands still').toBeLessThan(2)
    // It went in above the view: the dot says so until he has it in view.
    if (!phone) await expect(at(page, 'thread-feed-top-dot'), 'by thread, what came is said at the top').toBeVisible()
    if (!phone) {
      await at(page, 'thread-feed-top-dot').click()
      await framesDrawn(page, 10)
      expect(await scroller(page).evaluate((el) => el.scrollTop), 'by thread, the dot goes to the very top').toBeLessThanOrEqual(1)
      await expect(at(page, 'org-thread').first(), 'and the newest words stand there').toHaveAttribute('data-thread-id', gate.id)
    } else await setScroll(page, 0)
    await expect(at(page, 'thread-feed-top-dot')).toHaveCount(0)

    // By conversation: each question with its reply is one item, a thread's two are two, the read one a line.
    await at(page, 'org-threads-time-conversation').click()
    await expect(at(page, 'thread-time-list')).toBeVisible()
    await framesDrawn(page, 8)
    await shot(page, at(page, 'org-threads').first(), `${tag}-by-conversation`)
    const words = items(page).first().getByTestId('org-thread-bubble').first()
    expect((await words.boundingBox())!.width, 'his words are a bubble as wide as they are, on a phone too').toBeLessThan((await items(page).first().boundingBox())!.width * 0.8)
    await expect(at(page, 'thread-time-list').locator('> li')).toHaveCount(20)
    // At the very top, the pointer away and then on the first item: what comes in goes above, and what he looks at stands still.
    const top = at(page, 'thread-time-list').locator('> li').first()
    const first = await top.getAttribute('data-thread-id')
    const held = at(page, 'thread-time-list').locator(`> li[data-thread-id="${first}"]`).first()
    for (const [n, away] of [[1, true], [2, false]] as const) {
      // On a phone the bar row is as tall as an item, so one that came in would take its place and be in view: he has read on past it.
      if (phone) { const gap = (await held.boundingBox())!.y - (await scroller(page).boundingBox())!.y; await scroller(page).evaluate((el, by) => { el.scrollTop += by }, gap - 12); await framesDrawn(page, 6) }
      const box = (await held.boundingBox())!
      await page.mouse.move(...(away ? [4, 4] as const : [box.x + 60, box.y + 30] as const))
      const y = box.y
      const { thread } = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${look!.lead}/threads`, { text: `Is the gate ${n} painted, ${tag}?` })
      await filed(request, thread.id, `Is the gate ${n} painted, ${tag}?`)
      await framesDrawn(page, 10)
      await expect(items(page).and(page.locator(`[data-thread-id="${thread.id}"]`)), 'nothing for him in it yet').toHaveCount(0)
      expect(Math.abs((await held.boundingBox())!.y - y), `a new one came in (${n}): his card stands still`).toBeLessThan(2)
      await nodeSays(request, look!.lead, thread.id, { reply: `Gate ${n} is painted green.`, state: 'answered' })
      await expect(at(page, 'thread-feed-top-dot')).toBeVisible({ timeout: 30_000 })
      await framesDrawn(page, 10)
      expect(Math.abs((await held.boundingBox())!.y - y), `its reply came (${n}): his card stands still`).toBeLessThan(2)
      if (away) await shot(page, at(page, 'org-threads').first(), `${tag}-new-above`)
      // Only its foot in view: he has not had it, the dot stays.
      if (away && !phone) {
        const fresh = items(page).and(page.locator(`[data-thread-id="${thread.id}"]`)).first()
        const foot = (await fresh.boundingBox())!
        const up = await barBottom(page) + 45 - (foot.y + foot.height)
        await scroller(page).evaluate((el, by) => { el.scrollTop -= by }, up)
        await framesDrawn(page, 6)
        await shot(page, at(page, 'org-threads').first(), `${tag}-foot-only`)
        await expect(at(page, 'thread-feed-top-dot'), 'its foot alone is not seen').toBeVisible()
      }
      // In a phone's short pane the bar row scrolls away with the list: nothing to stand under.
      if (!phone) expect((await at(page, 'thread-feed-top-dot').boundingBox())!.y, 'the dot is under the bar row').toBeGreaterThanOrEqual(await barBottom(page) - 13)
      await at(page, 'thread-feed-top-dot').click()
      await expect(top).toHaveAttribute('data-thread-id', thread.id)
      await framesDrawn(page, 6)
      if (phone) expect(await wholeOrFromItsTop(page, top), 'the dot shows the newest whole').toBe(true)
      else expect(await scroller(page).evaluate((el) => el.scrollTop), 'the dot goes to the very top').toBeLessThanOrEqual(1)
      await expect(at(page, 'thread-feed-top-dot')).toHaveCount(0)
    }
    for (let i = 0; i < 12 && await at(page, 'thread-time-list').locator('xpath=following-sibling::*[@data-testid="thread-time-end"]').count(); i++) { await setScroll(page, 1e6); await framesDrawn(page, 4) }
    await expect(at(page, 'thread-time-list').locator('xpath=following-sibling::*[@data-testid="thread-time-end"]')).toHaveCount(0)
    await expect(items(page).and(page.locator(`[data-thread-id="${T.frame}"]`))).toHaveCount(2)
    const read = items(page).and(page.locator(`[data-thread-id="${T.hedge}"]`))
    await expect(read, 'the read one is under the line at the end').toHaveCount(0)
    await expect(restLine(page)).toHaveText(/^\d+ WIP and Done$/)
    await openRest(page)
    await expect(read).toHaveClass(/is-line/)
    await read.getByTestId('thread-time-line').click()
    await expect(read).not.toHaveClass(/is-line/)
    await expect(read.getByText('The hedge is cut.')).toBeVisible()
    await oneEdge(page)
    await shot(page, at(page, 'org-threads').first(), `${tag}-read-opened`)

    // Reply while scrolled down: his words show at once, in sight.
    const pond = items(page).and(page.locator(`[data-thread-id="${T.pond}"]`))
    await pond.first().scrollIntoViewIfNeeded()
    const had = await pond.count()
    await pond.first().getByRole('button', { name: 'Reply', exact: true }).click()
    await page.keyboard.type(`Check it again ${tag}`)
    await shot(page, at(page, 'org-threads').first(), `${tag}-typing`)
    const wrote = (await pond.first().boundingBox())!.y
    // Asked of a server that takes its time: his words show from his Send on, never an empty field.
    let answer = () => {}
    const slow = new Promise<void>((done) => { answer = done })
    await page.route('**/api/**', async (route) => { if (route.request().method() === 'POST' && route.request().postData()?.includes(`Check it again ${tag}`)) await slow; await route.fallback() })
    await page.keyboard.press('Enter')
    await expect(pond.first().getByTestId('org-thread-box-reply-sent')).toHaveText(`Check it again ${tag}`, { timeout: 2_000 })
    await framesDrawn(page, 4)
    expect(await inView(page, `Check it again ${tag}`), 'his words are in sight at once').toBe(true)
    await shot(page, at(page, 'org-threads').first(), `${tag}-sending`)
    answer()
    await expect(at(page, 'org-threads').getByText(`Check it again ${tag}`, { exact: true }).first()).toBeVisible({ timeout: 10_000 })
    await framesDrawn(page, 4)
    await shot(page, at(page, 'org-threads').first(), `${tag}-sent`)
    expect(await inView(page, `Check it again ${tag}`), 'his words are in sight').toBe(true)
    // The server has them: they stand where he sent them, once, and nothing came in under them.
    await filed(request, T.pond, `Check it again ${tag}`)
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `${tag}-sent-later`)
    await expect(pond, 'no second item for his own words').toHaveCount(had)
    const from = pond.filter({ has: page.getByTestId('org-thread-box-reply-sent') }).first()
    const said = from.locator('.org-thread-box-sent-words')
    expect(await said.evaluate((el) => getComputedStyle(el).backgroundColor), 'his words are a bubble where he wrote them').not.toBe('rgba(0, 0, 0, 0)')
    expect(Math.abs((await from.boundingBox())!.y - wrote), 'the one he wrote from stands where it stood').toBeLessThan(2)
    expect(await inView(page, `Check it again ${tag}`), 'his words are still in sight').toBe(true)
    // Its reply comes with his words as an item on top, like every new one; where he reads nothing moves.
    await nodeSays(request, look!.lead, T.pond, { reply: `The tear holds, ${tag}.`, state: 'answered' })
    await expect(at(page, 'thread-feed-top-dot')).toBeVisible({ timeout: 30_000 })
    await expect(pond.filter({ hasText: `The tear holds, ${tag}.` })).toContainText(`Check it again ${tag}`, { timeout: 30_000 })
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `${tag}-reply-answered`)
    expect(Math.abs((await from.boundingBox())!.y - wrote), 'its answer came: the one he wrote from stands where it stood').toBeLessThan(2)
    await expect(said).toHaveText(`Check it again ${tag}`)

    // A closed thread's conversation is a line; opened, he can reply there too, and his words show at once, in sight.
    const shut = items(page).and(page.locator(`[data-thread-id="${CLOSED[phone ? 1 : 0]!}"]`))
    await shut.first().scrollIntoViewIfNeeded()
    await shut.first().getByTestId('thread-time-line').click()
    await shut.first().getByRole('button', { name: 'Reply', exact: true }).click()
    await page.keyboard.type(`Turn it once more ${tag}`)
    await page.keyboard.press('Enter')
    await expect(shut.getByTestId('org-thread-box-reply-sent')).toHaveText(`Turn it once more ${tag}`, { timeout: 10_000 })
    await filed(request, CLOSED[phone ? 1 : 0]!, `Turn it once more ${tag}`)
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `${tag}-closed-replied`)
    await expect.poll(() => inView(page, `Turn it once more ${tag}`), { message: 'his words on the closed thread are in sight' }).toBe(true)

    // Acknowledge greys it where it stands.
    const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[phone ? 6 : 5]!}"]`))
    await bed.scrollIntoViewIfNeeded()
    const before = (await bed.boundingBox())!.y
    await bed.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect(bed.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
    await framesDrawn(page, 8)
    expect(Math.abs((await bed.boundingBox())!.y - before), 'it stays where he pressed').toBeLessThan(2)
    await shot(page, at(page, 'org-threads').first(), `${tag}-acknowledged`)
    await bed.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(bed.getByRole('button', { name: 'Acknowledge', exact: true })).toBeVisible()
    await expect(bed.getByTestId('thread-time-unread')).toBeVisible()

    // Away and back: what he had opened is a line again.
    await at(page, 'org-threads-view-list').click()
    await expect(at(page, 'thread-time-list')).toHaveCount(0)
    await at(page, 'org-threads-view-time').click()
    await expect(at(page, 'org-threads-time-conversation')).toHaveAttribute('aria-checked', 'true')
    await expect(at(page, 'thread-time-list')).toBeVisible()
    await openRest(page)
    await expect(read).toHaveClass(/is-line/)
    expect(await scroller(page).evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing sideways').toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })
}

test('Hide all far below a decision he just answered in words: what he reads stands where it stood', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const gate = items(page).and(page.locator(`[data-thread-id="${GATE_THREAD}"]`)).first()
  await gate.scrollIntoViewIfNeeded({ timeout: 20_000 })
  await gate.locator('textarea').first().click()
  await page.keyboard.type('Oak, left untreated')
  await page.keyboard.press('Enter')
  await expect(gate).toHaveClass(/is-greyed/)
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[28]!}"]`)).first()
  const next = items(page).and(page.locator(`[data-thread-id="${T.beds[27]!}"]`)).first()
  // The words he sent come in as the clear lets the decision go: within the moment they are brought into sight for.
  // Drawn as the end of what is drawn comes near: how far down it is goes by what the tests before wrote.
  await expect(async () => { await setScroll(page, 1e6); await expect(bed).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await bed.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 4)
  await bed.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(bed).toHaveClass(/is-greyed/)
  const y = async (l: typeof next) => Math.round((await l.boundingBox())!.y)
  const above = items(page).and(page.locator(`[data-thread-id="${T.beds[29]!}"]`)).first()
  const stood = await y(above)
  await clearAll(bed)
  // The clear lets the decision above go too: one line where it stood; what he wrote waits for its answer, under the line at the end.
  await expect(gate, 'the decision he answered is one line above').toHaveClass(/is-line/, { timeout: 30_000 })
  await framesDrawn(page, 12)
  await shot(page, at(page, 'org-threads').first(), 'cleared-below')
  expect(Math.abs(await y(above) - stood), 'what he reads stands where it stood').toBeLessThan(2)
  await expect(next).toBeInViewport()
  await openRest(page)
  await expect(at(page, 'thread-time-list-rest').getByText('Oak, left untreated').first(), 'and his words are there').toBeAttached({ timeout: 20_000 })
})

test('the count key goes to a decision, its number key chooses; words he began are in it after the List', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const fence = items(page).and(page.locator(`[data-thread-id="${FENCE_THREAD}"]`)).first()
  // Past the cards that are newer than it, one a press.
  await expect(async () => {
    await at(page, 'thread-sweep-key').click()
    await expect(fence).toBeFocused({ timeout: 400 })
  }).toPass({ timeout: 90_000, intervals: [50] })
  await expect(fence).toHaveAttribute('data-sweep-keys', 'armed')
  await expect(fence.getByTestId('thread-sweep-pick')).toBeVisible()
  await shot(page, at(page, 'org-threads').first(), 'number-keys')
  await page.keyboard.press('2')
  await expect(fence).toHaveClass(/is-greyed/)
  // On a phone too the foot of the decision says what he chose in words, never a bare tick.
  await page.setViewportSize({ width: 390, height: 844 })
  await fence.scrollIntoViewIfNeeded()
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'phone-chose')
  expect(await fence.locator('.thread-ack-stay-said').first().evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(40)
  await page.setViewportSize({ width: 1440, height: 900 })

  // One above it folds while he is away; the one he writes in is where it was.
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[36]!}"]`)).first()
  const above = items(page).and(page.locator(`[data-thread-id="${T.beds[37]!}"]`)).first()
  await bed.scrollIntoViewIfNeeded()
  await bed.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  await above.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await bed.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.keyboard.type('Plant it on Monday')
  await framesDrawn(page, 6)
  await at(page, 'org-threads-view-list').click()
  await framesDrawn(page, 8)
  await at(page, 'org-threads-view-time').click()
  await atTheTop(page)
  await reach(page, bed)
  await expect(bed.locator('textarea'), 'his words are still in it').toHaveValue('Plant it on Monday')
  // On a phone too: the decision he writes in keeps his words.
  await page.setViewportSize({ width: 390, height: 780 })
  const field = items(page).and(page.locator(`[data-thread-id="${PATH_THREAD}"]`)).first().locator('textarea').first()
  await field.click()
  await page.keyboard.type('Oak, but painted')
  await field.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 8)
  await shot(page, at(page, 'org-threads').first(), 'phone-draft')
  for (const to of ['org-threads-view-list', 'org-threads-view-tree', 'org-threads-view-time']) { await at(page, to).click(); await framesDrawn(page, 10) }
  await atTheTop(page)
  await reach(page, field)
  await expect(field).toHaveValue('Oak, but painted')
  await shot(page, at(page, 'org-threads').first(), 'phone-draft-back')
  await field.fill('')
})

for (const [name, width, n] of [['the side pane', 1440, 22], ['a phone', 390, 10]] as const) test(`${name}: Hide all right under one he replied in: what he pressed it on stands where it stood`, async ({ page, request }) => {
  await preparePage(page, { width: width < 500 ? 1256 : width, height: width < 500 ? 775 : 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  if (width < 500) await page.setViewportSize({ width, height: 780 })
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const wrote = items(page).and(page.locator(`[data-thread-id="${T.beds[n + 3]!}"]`))
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[n + 2]!}"]`)).first()
  await expect(async () => { await setScroll(page, 1e6); await expect(bed).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await wrote.first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await wrote.first().getByRole('button', { name: 'Reply', exact: true }).click()
  await page.keyboard.type('Move it to Friday please')
  await page.keyboard.press('Enter')
  const old = wrote.filter({ has: page.getByTestId('org-thread-box-reply-sent') }).first()
  await expect(old).toContainText('Move it to Friday please')
  // He reads on in the next one, the focus still on the key he used: the answer moves nothing under his pointer.
  await bed.hover({ position: { x: 60, y: 20 } })
  const reads = (await bed.boundingBox())!.y
  await nodeSays(request, look!.lead, T.beds[n + 3]!, { reply: 'Moved to Friday. The seeds are ready.', state: 'answered' })
  await expect(wrote.filter({ hasText: 'Moved to Friday' })).toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), `replied-answered-${width}`)
  expect(Math.abs((await bed.boundingBox())!.y - reads), 'what he points at stands still as the answer comes').toBeLessThan(2)
  await expect(old.getByTestId('org-thread-box-reply-sent'), 'his words stay where he wrote them').toHaveText('Move it to Friday please')
  await expect(old.getByTestId('thread-time-fold'), 'and it folds by its own key').toBeVisible()
  // The one he wrote in: just gone under the bar.
  const under = await barBottom(page)
  await scroller(page).evaluate((box, by) => { box.scrollTop += by }, (await old.boundingBox())!.y + (await old.boundingBox())!.height - under + 20)
  // Its own head is cut a little by the bar: the line it becomes comes out from under it, and stands no lower.
  await framesDrawn(page, 6)
  await bed.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(bed).toHaveClass(/is-greyed/)
  await framesDrawn(page, 8)
  const stood = (await bed.boundingBox())!.y
  await clearAll(bed)
  await framesDrawn(page, 40)
  await shot(page, at(page, 'org-threads').first(), `cleared-under-reply-${width}`)
  const moved = (await bed.boundingBox())!.y - Math.max(stood, under)
  expect(Math.abs(moved), 'it stands where he pressed').toBeLessThan(2)

  // Two greyed, one right under the other: the one he presses it on is the one that stands.
  const [upper, lower] = [T.beds[n + 1]!, T.beds[n]!].map((id) => items(page).and(page.locator(`[data-thread-id="${id}"]`)).first()) as [typeof bed, typeof bed]
  await lower.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  for (const l of [upper, lower]) { await l.getByRole('button', { name: 'Acknowledge', exact: true }).click(); await expect(l).toHaveClass(/is-greyed/) }
  await framesDrawn(page, 8)
  // As he presses: the key in his view, so the press scrolls nothing.
  await lower.getByRole('button', { name: /^Hide all/ }).first().scrollIntoViewIfNeeded()
  await framesDrawn(page, 6)
  const reading = items(page).and(page.locator(`[data-thread-id="${T.beds[n - 1]!}"]`)).first()
  const [two, read, bar] = [(await lower.boundingBox())!.y, (await reading.boundingBox())!.y, await barBottom(page)]
  await shot(page, at(page, 'org-threads').first(), `two-greyed-${width}`)
  await clearAll(lower)
  await framesDrawn(page, 40)
  const after = { second: (await lower.boundingBox())!.y, reading: (await reading.boundingBox())!.y }
  console.log('TWO', width, JSON.stringify({ two, read, bar, after }))
  // In a phone's short pane its head is under the bar as he presses: then the next one, which he sees whole or in part, stands (keep-past-clear.ts).
  if (two >= bar - 16) expect(Math.abs(after.second - Math.max(two, bar)), 'the lower of two stands where he pressed').toBeLessThan(2)
  else expect(Math.abs(after.reading - read), 'its head out of sight, the one he sees under it stands where it stood').toBeLessThan(2)

  // Again under one whose words have no answer yet: let go, they are an item of their own far above, and nothing moves for it.
  const asked = items(page).and(page.locator(`[data-thread-id="${T.beds[n - 1]!}"]`)).first()
  const next = items(page).and(page.locator(`[data-thread-id="${T.beds[n - 2]!}"]`)).first()
  await asked.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await asked.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.keyboard.type('Two rows then')
  await page.keyboard.press('Enter')
  await expect(asked.getByTestId('org-thread-box-reply-sent')).toHaveText('Two rows then')
  await filed(request, T.beds[n - 1]!, 'Two rows then')
  // Its head just under the bar, in a phone's short pane too.
  await scroller(page).evaluate((box, by) => { box.scrollTop += by }, (await next.boundingBox())!.y - (await barBottom(page)) - 6)
  await framesDrawn(page, 6)
  await next.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(next).toHaveClass(/is-greyed/)
  await framesDrawn(page, 8)
  const last = (await next.boundingBox())!.y
  await clearAll(next)
  await framesDrawn(page, 40)
  await shot(page, at(page, 'org-threads').first(), `cleared-under-waiting-${width}`)
  expect(Math.abs((await next.boundingBox())!.y - last), 'under words with no answer yet too').toBeLessThan(2)
})

test('a newer one of the thread he is on takes no focus; Enter does his, and a jump to the thread then goes to the newer', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const lid = items(page).and(page.locator(`[data-thread-id="${LID_THREAD}"]`))
  const his = lid.filter({ hasText: 'The lid is ordered.' })
  await expect(at(page, 'thread-sweep-key')).toBeVisible()
  await expect(async () => {
    await at(page, 'thread-sweep-key').click()
    await expect(his).toBeFocused({ timeout: 400 })
  }).toPass({ timeout: 90_000, intervals: [50] })
  await expect(his).toHaveAttribute('data-sweep-keys', 'armed')
  await nodeSays(request, look!.lead, LID_THREAD, { reply: 'One more thing: the lid is green.', state: 'answered' })
  const newer = lid.filter({ hasText: 'the lid is green' })
  await expect(newer).toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 8)
  await expect(his, 'the focus stays on the one he is on').toBeFocused()
  await expect(his).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(his).toHaveClass(/is-greyed/)
  await expect(newer, 'a jump to the thread goes to the one that waits').toHaveAttribute('data-thread-item', '')
  await expect(his).not.toHaveAttribute('data-thread-item', '')
})

test('a title pressed and Time again at once: made anew by the time, from its top', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[18]!}"]`)).first()
  await expect(async () => { await setScroll(page, 1e6); await expect(bed).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await bed.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  // One above it is greyed: it comes back as a line.
  const above = items(page).and(page.locator(`[data-thread-id="${T.beds[19]!}"]`)).first()
  await above.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(above).toHaveClass(/is-greyed/)
  await framesDrawn(page, 8)
  await bed.getByTestId('thread-time-card').click()
  await expect(at(page, 'thread-time-list')).toHaveCount(0)
  await framesDrawn(page, 8)
  await at(page, 'org-threads-view-time').click()
  await atTheTop(page)
  await openRest(page)
  await expect(above).toHaveClass(/is-line/)
})

test('the bar row: no key covers the count, at every width', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await page.setViewportSize({ width: 390, height: 844 })
  const row = at(page, 'thread-list-bar').first()
  await expect(row).toBeVisible()
  // A key's box reaches past its drawing to take a finger, so two that stand apart may share up to 4 px.
  const over = () => row.evaluate((el) => {
    const boxes = [...el.querySelectorAll<HTMLElement>('.thread-sweep-top > .btn, .wn-seg, .org-organize-key')].filter((b) => b.getClientRects().length).map((b) => ({ n: b.dataset.testid ?? b.className, r: b.getBoundingClientRect() }))
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 4 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5).map((b) => `${a.n} / ${b.n} ${[a.r, b.r].map((r) => [r.left, r.right, r.top, r.bottom].map(Math.round).join(' ')).join(' / ')}`))
  })
  // At the list's start, where every line of the row is in its place (scrolled, some go under the first: thread-list-bar.css).
  await setScroll(page, 0)
  for (const width of [332, 356, 372, 388, 400, 428, 460, 500, 540, 700]) {
    await row.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = 'none' }, width)
    await framesDrawn(page, 2)
    expect(await over(), `${width} px`).toEqual([])
    if (width === 356) await shot(page, at(page, 'org-threads').first(), 'phone-bar')
  }
})

for (const [name, width, way, id] of LONG_WALKS) {
  test(`${name}, by ${way}, one taller than the view: its line stays in sight at Hide all, and the dot shows the new card`, async ({ page, request }) => {
    await preparePage(page, { width: width < 500 ? 1256 : width, height: width < 500 ? 775 : 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
    await openLead(page, look!.project, NEAR_TOP)
    if (width < 500) await page.setViewportSize({ width, height: 780 })
    await at(page, 'org-threads-view-time').click()
    await at(page, `org-threads-time-${way}`).click()
    const row = (id: string) => (way === 'thread' ? at(page, 'org-thread') : items(page)).and(page.locator(`[data-thread-id="${id}"]`)).first()
    const long = row(id)
    await expect(async () => { await setScroll(page, 1e6); await expect(long).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 40_000 })
    const pick = way === 'thread' ? long.getByRole('button', { name: 'Acknowledge', exact: true }).last() : long.locator('.org-answer-options .btn').first()
    await pick.scrollIntoViewIfNeeded()
    // What he picked is a line of its own once the decision is let go: the one he pressed goes by its own name.
    const line = way === 'thread' ? long : items(page).and(page.locator(`[data-group="${await long.getAttribute('data-group')}"]`))
    // His Clear all comes before the server has his press: it goes at the answer, and its line is where he looks then too.
    let answer = () => {}
    const slow = new Promise<void>((done) => { answer = done })
    await page.route(`**/${id}*/**`, async (route) => { if (route.request().method() !== 'GET') await slow; await route.fallback() })
    await page.route(`**/${id}*`, async (route) => { if (route.request().method() !== 'GET') await slow; await route.fallback() })
    await pick.click()
    await line.getByRole('button', { name: /^Hide all/ }).first().click()
    await framesDrawn(page, 6)
    answer()
    await clearAll(line)
    await framesDrawn(page, 12)
    await shot(page, at(page, 'org-threads').first(), `long-cleared-${way}-${width}`)
    expect(await wholeOrFromItsTop(page, line), 'its line is in sight, not above the view').toBe(true)

    // New words far above: the dot takes him to the card that has them, whole or from its top.
    await nodeSays(request, look!.lead, T.beds[5]!, { reply: `Rain is due, so bed 6 waits (${name}, ${way}).`, state: 'answered' })
    await expect(at(page, 'thread-feed-top-dot')).toBeVisible({ timeout: 30_000 })
    await at(page, 'thread-feed-top-dot').click()
    await framesDrawn(page, 14)
    await shot(page, at(page, 'org-threads').first(), `dot-first-${way}-${width}`)
    const first = row(T.beds[5]!)
    expect(await wholeOrFromItsTop(page, first), 'the new card is whole in view, or from its top').toBe(true)
  })
}

// A list just switched to draws its cards a few at a time. One that came in then stood in view for a moment as its words were drawn, and counted as seen.
test('by thread, a card that comes in above while the list still draws has its dot', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await framesDrawn(page, 8)
  const soon = at(page, 'org-threads').locator('.is-soon'), text = `Is the seed box dry, ${STAMP}?`
  await at(page, 'org-threads-view-time').click()
  await framesDrawn(page, 8)
  // Slow enough that the cards out of sight are still to come as it does.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await framesDrawn(page, 6)
  const count = async () => (await at(page, 'thread-sweep-key').first().innerText()).trim(), before = await count()
  const { thread: box } = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${look!.lead}/threads`, { text })
  await filed(request, box.id, text)
  await framesDrawn(page, 10)
  // Where the new card stands, read as each thing is drawn and in every frame: the page is laid out there and then, so its moment in view is there each time.
  await page.evaluate((id) => {
    const moments: string[] = (window as unknown as { __came: string[] }).__came = []
    const look = () => { const r = document.querySelector(`li[data-thread-id="${id}"]`)?.getBoundingClientRect(), now = r ? `${Math.round(r.top)}..${Math.round(r.bottom)}` : 'not there'; if (moments.at(-1) !== now) moments.push(now) }
    new MutationObserver(look).observe(document.querySelector('[data-testid="org-threads"]')!, { childList: true, subtree: true })
    const frame = () => { look(); requestAnimationFrame(frame) }
    frame()
  }, box.id)
  await nodeSays(request, look!.lead, box.id, { reply: 'The seed box is dry.', state: 'answered' })
  const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${box.id}"]`)).first()
  await expect(card).toContainText('The seed box is dry.', { timeout: 30_000 })
  const left = await soon.count()
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await expect(soon).toHaveCount(0, { timeout: 60_000 })
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'came-while-drawing')
  console.log(`[thread-time-view] came while drawing: ${left} cards still to come, it stood at ${(await page.evaluate(() => (window as unknown as { __came: string[] }).__came)).join(', ')}, the count "${before}" then "${await count()}"`)
  expect(left, 'the walk is of a list that still draws').toBeGreaterThan(0)
  const view = (await scroller(page).boundingBox())!, stands = (await card.boundingBox())!
  expect(stands.y, 'it came in above what he looks at').toBeLessThan(view.y)
  await expect(at(page, 'thread-feed-top-dot'), 'and the dot says so').toBeVisible()
})
