/**
 * The Time view of a Threads list (experiment threads_time_view; web/src/components/org/ThreadTimeList.tsx),
 * by thread and by conversation, in the side pane and at a phone's width. Made-up threads only
 * (thread-look-helpers.ts). Held here: newest first and no groups; a read conversation is one line and
 * folded again each time he comes back; what he sends while scrolled down is in sight at once and moves
 * nothing else; Acknowledge greys it in place, with its Undo; the end of the list draws every one.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, send } from './thread-reply-card-helpers'
import { FLAGS as LOOK_FLAGS, T, barBottom, cleanLook, scroller, seedLook, setScroll, shot, type Look } from './thread-look-helpers'

/** With what a card of today is drawn by, beside the helper's own list: every message's keys at its foot, each card its Acknowledge. */
const FLAGS = [...LOOK_FLAGS, 'threads_keys_below', 'threads_ack_every_card', 'threads_holding_ack', 'ask_threads', 'threads_card_reasons', 'threads_reply_said', 'threads_compact_ask', 'threads_explicit_open', 'threads_followup_joins', 'threads_apart_own_card', 'threads_requests', 'threads_leave_at_once']
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** The one decision of the lead's own, with choices. */
const PATH_THREAD = 'th-0ff500000000'
/** Another, for words that are begun and never sent. */
const GATE_THREAD = 'th-0ffa00000000'
/** A third, chosen with its number key. */
const FENCE_THREAD = 'th-0ffb00000000'
/** Two of it wait: the sweep goes from the one to the other. */
const LID_THREAD = 'th-0ffc00000000'
/** Taller than the view, the oldest of all, one per walk: words to read by thread, a decision by conversation. */
const LONG_WALKS = [['the side pane', 1440, 'thread', 'th-0ffd00000000'], ['a phone', 390, 'thread', 'th-0ffe00000000'], ['the side pane', 1440, 'conversation', 'th-0fff00000000']] as const
/** Near the top of the list however many threads the tests before added, so it is drawn when the page opens. */
const NEAR_TOP = T.beds[38]!
/** Two he acknowledged and closed, one per size. */
const CLOSED = ['th-0ff600000000', 'th-0ff700000000']
/** At work, with an update he has not read, and one at work with nothing for him. */
const AT_WORK = { news: 'th-0ff800000000', quiet: 'th-0ff900000000' }
/** The server's switches as they are for someone with every experiment on: each reply is kept under the question it answers, and each thread's status is served. */
const SERVER_ON = Object.fromEntries(['threads_ack_stays', 'threads_conversation_status', 'threads_requests', 'threads_reply_said', 'threads_kept_by_walnut', 'threads_card_stream', 'threads_one_matter', 'threads_box_input', 'threads_holding_ack', 'threads_followup_joins', 'threads_explicit_open', 'threads_join_later', 'threads_line_words_current', 'threads_ask_is_needs', 'threads_done_has_result', 'threads_apart_own_card', 'threads_ack_every_card', 'ack_means_known'].map((id) => [id, true]))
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

const at = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="${id}"]`)
const items = (page: Page) => at(page, 'thread-time-item')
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
  await nodeSays(request, look!.lead, PATH_THREAD, { reply: 'The bricks come on Tuesday.', state: 'answered' })
  await expect(items(page).filter({ hasText: 'The bricks come on Tuesday.' })).toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'decision-answered')
  await expect(said, 'his words stay where he wrote them').toHaveText('Take the brick, with a gravel edge')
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
  await expect(row(AT_WORK.quiet)).toHaveClass(/org-thread-folded/)
})

test('what he acknowledged keeps its place and its height past the stay, both ways, and is a line when he comes back', async ({ page }) => {
  await page.clock.install({ time: new Date() })
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  for (const way of ['conversation', 'thread'] as const) {
    await at(page, `org-threads-time-${way}`).click()
    const rowOf = (n: number) => (way === 'conversation' ? items(page) : at(page, 'org-thread')).and(page.locator(`[data-thread-id="${T.beds[n]!}"]`)).first()
    const rows = (way === 'conversation' ? [30, 29, 28] : [26, 25, 24]).map(rowOf)
    await rows[1]!.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    const places = async () => Promise.all(rows.map(async (r) => { const b = (await r.boundingBox())!; return [Math.round(b.y), Math.round(b.height)] }))
    const was = await places()
    for (const r of rows.slice(0, 2)) await r.getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
    await framesDrawn(page, 10)
    await page.waitForTimeout(900)
    const pressed = await places()
    await shot(page, at(page, 'org-threads').first(), `stay-${way}-pressed`)
    await page.mouse.move(4, 4)
    await page.clock.fastForward(310_000)
    await page.waitForTimeout(1_500)
    await framesDrawn(page, 10)
    const past = await places()
    await shot(page, at(page, 'org-threads').first(), `stay-${way}-past`)
    console.log('PLACES', way, JSON.stringify({ was, pressed, past }))
    if (way === 'conversation') {
      expect(await Promise.all(rows.slice(0, 2).map((r) => r.evaluate((el) => el.classList.contains('is-line'))))).toEqual([false, false])
      for (const [a, b] of [[was, pressed], [was, past]] as const) a.forEach((v, i) => { expect(Math.abs(v[0]! - b[i]![0]!), `row ${i} stands still: ${JSON.stringify({ was, pressed, past })}`).toBeLessThan(2) })
      await expect(rows[1]!.getByRole('button', { name: 'Reply', exact: true }), 'read, and he can still reply').toBeVisible()
      await at(page, 'org-threads-view-list').click()
      await at(page, 'org-threads-view-time').click()
      await expect(rows[0]!).toHaveClass(/is-line/)
    }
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

/** His Clear all on `el`, once his Acknowledge of it is on the server (before that it stays: stay-clear-all.ts). */
async function clearAll(el: Locator): Promise<void> {
  await expect(async () => {
    const key = el.getByRole('button', { name: /^Clear all/ }).first()
    if (await key.isVisible()) await key.click({ timeout: 1_000 })
    await expect(el).toHaveClass(/is-line|org-thread-folded/, { timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
}

test('words begun on a decision wait there; Clear all leaves one line; what he opens or folds stays where he pressed it', async ({ page, request }) => {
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
  const one = two.first()
  await one.scrollIntoViewIfNeeded()
  const nameAt = async () => { const b = (await one.locator('.thread-time-name').boundingBox())!; return [Math.round(b.x), Math.round(b.height)] }
  const was = await nameAt()
  await one.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(one).toHaveClass(/is-greyed/)
  await framesDrawn(page, 10)
  expect(await nameAt(), 'greyed, its name stands where it stood, on as many lines').toEqual(was)
  await clearAll(one)
  await expect(two.nth(1)).not.toHaveClass(/is-line|is-greyed/)

  // Deep in the list he writes in one, looks at the List and comes back: what he read is where it was.
  const deep = items(page).and(page.locator(`[data-thread-id="${T.beds[20]!}"]`)).first()
  await expect(async () => { await setScroll(page, 4_000); await expect(deep).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await deep.scrollIntoViewIfNeeded()
  await deep.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.keyboard.type('Plant it a week later')
  await page.keyboard.press('Enter')
  // The server's copy is its own item under it. His words are in sight at once, and stay where he wrote them.
  await expect(items(page).and(page.locator(`[data-thread-id="${T.beds[20]!}"]`))).toHaveCount(2, { timeout: 30_000 })
  expect(await inView(page, 'Plant it a week later'), 'his words are in sight').toBe(true)
  await deep.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(deep.getByTestId('org-thread-box-reply-sent')).toHaveText('Plant it a week later')
  await framesDrawn(page, 8)
  const top = () => scroller(page).evaluate((box) => { const edge = box.querySelector('[data-thread-list-bar]')!.getBoundingClientRect().bottom; const el = [...box.querySelectorAll<HTMLElement>('[data-group].thread-time-item')].find((e) => e.getBoundingClientRect().bottom > edge + 1)!; return { id: el.dataset.group!, y: Math.round(el.getBoundingClientRect().top) } })
  const read = await top()
  await at(page, 'org-threads-view-list').click()
  const count = page.locator(RAIL).getByRole('tab', { name: /^Threads/ })
  const threadsBefore = (await count.textContent())!
  const { thread: late } = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${look!.lead}/threads`, { text: 'Is the hose mended?' })
  await nodeSays(request, look!.lead, late.id, { reply: 'The hose is mended.', state: 'answered' })
  // The List keeps it above, behind its own dot; the tab's count says it is here.
  await expect(count).not.toHaveText(threadsBefore, { timeout: 30_000 })
  await at(page, 'org-threads-view-time').click()
  await expect.poll(top, { message: 'back where he read' }).toEqual(read)
  await expect(at(page, 'thread-feed-top-dot'), 'what came while he was away is said at the top').toBeVisible()
  await expect(async () => { await setScroll(page, 1e6); await expect(two).toHaveCount(2, { timeout: 500 }) }).toPass({ timeout: 20_000 })

  // A read one opened, and folded again: its head stays where he pressed, also with the pointer elsewhere before.
  await one.getByTestId('thread-time-line').scrollIntoViewIfNeeded()
  await scroller(page).evaluate((el) => { el.scrollTop -= 160 })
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
  await expect(lock.first()).toBeAttached({ timeout: 30_000 })
  const say = async (reply: string, state: string) => {
    await nodeSays(request, look!.lead, thread.id, { reply, state })
    await expect(lock.filter({ hasText: reply })).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 10)
  }
  await say('It sticks, a locksmith is asked.', 'working')
  await expect(lock, 'the question and its answer are one item').toHaveCount(1)
  // He reads further down: longer words there move nothing he looks at, and the dot at the top says so.
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[30]!}"]`)).first()
  // It came in above what he had: once he has it in view there is nothing new.
  await setScroll(page, 0)
  await expect(at(page, 'thread-feed-top-dot')).toHaveCount(0)
  await bed.scrollIntoViewIfNeeded()
  await bed.hover()
  await expect(at(page, 'thread-feed-top-dot')).toHaveCount(0)
  const y = (await bed.boundingBox())!.y
  await say('A locksmith comes at three. He brings a new cylinder. It takes half an hour, and the old keys do not fit after that. Keep the spare key at hand until he is done.', 'answered')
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
      return { id: el.getAttribute(id!)!, y: Math.round(el.getBoundingClientRect().top) }
    }, [sel, id])
    const ways = [['conversation', '.thread-time-item[data-group]', 'data-group'], ['thread', 'li.org-thread[data-thread-id]', 'data-thread-id']] as const
    const back = async (n: number, was: { id: string; y: number }) => {
      const [way, sel, id] = ways[n]!
      await expect.poll(() => read(sel, id), { message: `by ${way}: the one he read, where it stood` }).toEqual(was)
      await framesDrawn(page, 20)
      expect(await read(sel, id), `by ${way}: it stays there`).toEqual(was)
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
    await at(page, 'org-threads-time-conversation').click()
    await back(0, left[0]!)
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
    await expect(gateCard).toBeAttached({ timeout: 30_000 })
    await framesDrawn(page, 10)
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
      await expect(items(page).and(page.locator(`[data-thread-id="${thread.id}"]`))).toHaveCount(1, { timeout: 30_000 })
      await framesDrawn(page, 10)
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
    await expect(read).toHaveClass(/is-line/)
    await read.getByTestId('thread-time-line').click()
    await expect(read).not.toHaveClass(/is-line/)
    await expect(read.getByText('The hedge is cut.')).toBeVisible()
    await oneEdge(page)
    await shot(page, at(page, 'org-threads').first(), `${tag}-read-opened`)

    // Reply while scrolled down: his words show at once, in sight.
    const pond = items(page).and(page.locator(`[data-thread-id="${T.pond}"]`))
    await pond.first().scrollIntoViewIfNeeded()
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
    // The server's copy and the reply come: they stay where he sent them.
    await expect(items(page).and(page.locator(`[data-thread-id="${T.pond}"]`))).toHaveCount(2)
    await expect.poll(() => items(page).filter({ hasText: `Check it again ${tag}` }).last().getAttribute('data-group'), { timeout: 30_000 }).toMatch(/\/tm-/)
    await framesDrawn(page, 10)
    await shot(page, at(page, 'org-threads').first(), `${tag}-sent-later`)
    const said = pond.first().locator('.org-thread-box-sent-words')
    expect(await said.evaluate((el) => getComputedStyle(el).backgroundColor), 'his words are a bubble where he wrote them').not.toBe('rgba(0, 0, 0, 0)')
    expect(Math.abs((await pond.first().boundingBox())!.y - wrote), 'the one he wrote from stands where it stood').toBeLessThan(2)
    expect(await inView(page, `Check it again ${tag}`), 'his words are still in sight').toBe(true)

    // A closed thread's conversation is a line; opened, he can reply there too, and his words show at once, in sight.
    const shut = items(page).and(page.locator(`[data-thread-id="${CLOSED[phone ? 1 : 0]!}"]`))
    await shut.first().scrollIntoViewIfNeeded()
    await shut.first().getByTestId('thread-time-line').click()
    await shut.first().getByRole('button', { name: 'Reply', exact: true }).click()
    await page.keyboard.type(`Turn it once more ${tag}`)
    await page.keyboard.press('Enter')
    await expect.poll(() => items(page).filter({ hasText: `Turn it once more ${tag}` }).last().getAttribute('data-group'), { timeout: 30_000 }).toMatch(/\/tm-/)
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
    for (let i = 0; i < 12 && !(await read.count()); i++) { await setScroll(page, 1e6); await framesDrawn(page, 4) }
    await expect(read).toHaveClass(/is-line/)
    expect(await scroller(page).evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing sideways').toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })
}

test('Clear all far below a decision he just answered in words: what he reads stands where it stood', async ({ page }) => {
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
  await expect(items(page).filter({ hasText: 'Oak, left untreated' }).first(), 'his words came in above').toBeAttached({ timeout: 30_000 })
  await framesDrawn(page, 12)
  await shot(page, at(page, 'org-threads').first(), 'cleared-below')
  expect(Math.abs(await y(above) - stood), 'what he reads stands where it stood').toBeLessThan(2)
  await expect(next).toBeInViewport()
})

test('the count key goes to a decision, its number key chooses; words he began keep their place through the List', async ({ page }) => {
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
  const stood = (await bed.boundingBox())!.y
  await at(page, 'org-threads-view-list').click()
  await framesDrawn(page, 8)
  await at(page, 'org-threads-view-time').click()
  await expect(bed.locator('textarea')).toHaveValue('Plant it on Monday')
  await framesDrawn(page, 20)
  expect(Math.abs((await bed.boundingBox())!.y - stood), 'the one he writes in stands where it stood').toBeLessThan(2)
})

test('Clear all right under one he replied in: what he pressed it on stands where it stood', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const wrote = items(page).and(page.locator(`[data-thread-id="${T.beds[25]!}"]`))
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[24]!}"]`)).first()
  await expect(async () => { await setScroll(page, 1e6); await expect(bed).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await wrote.first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await wrote.first().getByRole('button', { name: 'Reply', exact: true }).click()
  await page.keyboard.type('Move it to Friday please')
  await page.keyboard.press('Enter')
  await expect(wrote).toHaveCount(2, { timeout: 30_000 })
  // He reads on in the next one, the focus still on the key he used: the answer moves nothing under his pointer.
  await bed.hover({ position: { x: 60, y: 20 } })
  const reads = (await bed.boundingBox())!.y
  await nodeSays(request, look!.lead, T.beds[25]!, { reply: 'Moved to Friday. The seeds are ready.', state: 'answered' })
  await expect(wrote.filter({ hasText: 'Moved to Friday' })).toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 10)
  await shot(page, at(page, 'org-threads').first(), 'replied-answered')
  expect(Math.abs((await bed.boundingBox())!.y - reads), 'what he points at stands still as the answer comes').toBeLessThan(2)
  await expect(wrote.first().getByTestId('org-thread-box-reply-sent'), 'his words stay where he wrote them').toHaveText('Move it to Friday please')
  await expect(wrote.first().getByTestId('thread-time-fold'), 'and it folds by its own key').toBeVisible()
  // The one he wrote in: just gone under the bar.
  const old = wrote.first()
  const under = await barBottom(page)
  await scroller(page).evaluate((box, by) => { box.scrollTop += by }, (await old.boundingBox())!.y + (await old.boundingBox())!.height - under + 20)
  await framesDrawn(page, 6)
  await bed.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(bed).toHaveClass(/is-greyed/)
  await framesDrawn(page, 8)
  const stood = (await bed.boundingBox())!.y
  await clearAll(bed)
  await framesDrawn(page, 40)
  await shot(page, at(page, 'org-threads').first(), 'cleared-under-reply')
  expect(Math.abs((await bed.boundingBox())!.y - stood), 'it stands where he pressed').toBeLessThan(2)

  // Two greyed, one right under the other: the one he presses it on is the one that stands.
  const [upper, lower] = [T.beds[23]!, T.beds[22]!].map((id) => items(page).and(page.locator(`[data-thread-id="${id}"]`)).first()) as [typeof bed, typeof bed]
  await lower.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  for (const l of [upper, lower]) { await l.getByRole('button', { name: 'Acknowledge', exact: true }).click(); await expect(l).toHaveClass(/is-greyed/) }
  await framesDrawn(page, 8)
  const two = (await lower.boundingBox())!.y
  await lower.getByRole('button', { name: /^Clear all/ }).click()
  await expect(lower).toHaveClass(/is-line/)
  await framesDrawn(page, 40)
  expect(Math.abs((await lower.boundingBox())!.y - two), 'the lower of two stands where he pressed').toBeLessThan(2)
})

test('a newer one of the thread he is on takes no focus; Enter does his, and the sweep then goes to the newer', async ({ page, request }) => {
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

test('a title pressed and Time again at once: back at his place', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, NEAR_TOP)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  const bed = items(page).and(page.locator(`[data-thread-id="${T.beds[18]!}"]`)).first()
  await expect(async () => { await setScroll(page, 1e6); await expect(bed).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
  await bed.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  const stood = (await bed.boundingBox())!.y
  await bed.getByTestId('thread-time-card').click()
  await expect(at(page, 'thread-time-list')).toHaveCount(0)
  await framesDrawn(page, 8)
  await at(page, 'org-threads-view-time').click()
  await expect(bed).toBeAttached()
  await framesDrawn(page, 20)
  expect(Math.abs((await bed.boundingBox())!.y - stood)).toBeLessThan(2)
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
  for (const width of [332, 356, 372, 388, 400, 428, 460, 500, 540, 700]) {
    await row.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = 'none' }, width)
    await framesDrawn(page, 2)
    expect(await over(), `${width} px`).toEqual([])
    if (width === 356) await shot(page, at(page, 'org-threads').first(), 'phone-bar')
  }
})

for (const [name, width, way, id] of LONG_WALKS) {
  test(`${name}, by ${way}, one taller than the view: its line stays in sight at Clear all, and the dot shows the new card`, async ({ page, request }) => {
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
    await pick.click()
    await clearAll(long)
    await framesDrawn(page, 12)
    await shot(page, at(page, 'org-threads').first(), `long-cleared-${way}-${width}`)
    expect(await wholeOrFromItsTop(page, long), 'its line is in sight, not above the view').toBe(true)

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
