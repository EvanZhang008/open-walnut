/**
 * Shapes a long-kept list has that a fresh one has not (2026-12-26, a check of real cards), in the List and by conversation:
 *
 *  1. What the agent wrote by itself, whose stored reply has no id, says "Needs you" and has an Acknowledge that reads it
 *     and nothing beside it; read, it folds as any other.
 *  2. A Request with nothing left but the decision asked in it is folded; the decision's own box says it needs him.
 *  3. What he chose is said at the end of the line that what he is through with folds to.
 *  4. A question later in one Request says "No reply yet" until it is answered there, whatever is answered in another.
 *  5. The answer to what he asks in a Request stands in that Request, one card of it, before a reload and after.
 *
 *  6. A card is as wide as its column, and its rows start on one line and end on one (card-lines.ts), By thread too.
 *
 * Made-up threads only. Stills: LOOK_SHOTS.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { expectCardLines } from './card-lines'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [1440, 390] as const, VIEWS = ['list', 'time'] as const
const POST = 'th-0f7000000001', PICK = 'th-0f7000000002', CHOSE = 'th-0f7000000003', TWO = 'th-0f7000000004'
const FIRST = 'The seed order went out this morning.', NEWS = 'The shop is out of beans, so I took peas.'
let look: Look | undefined, release: RestoreServerFlags | undefined

/** The four threads, their replies stored with no id. */
function threads(now: number): object[] {
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const said = (name: string, min: number, text: string, more: object = {}) => ({ name, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true, ...more })
  const ack = { acted: { how: 'ack', at: ago(10) } }
  const his = (n: number, req: number, min: number, text: string, more: object) => ({ id: `tm-0f70000000${String(n).padStart(2, '0')}`, at: ago(min), text, via: 'chat', readsNothing: true, req, round: 'A', ...more })
  const thread = (id: string, title: string, min: number, more: object) => ({ id, title, titled: true, state: 'answered', createdAt: ago(200), updatedAt: ago(min), messages: [], ...more })
  const ask = (more: object) => said('A2', 28, 'The van is free on two days.', { kind: 'ask', from: 'ask', ask: 'Which day should I dig?', askId: 'ask-day', options: ['On Monday', 'On Friday'], ...more })
  return [
    thread(POST, 'Spring seeds', 9, { latest: 'Peas in place of beans', reply: NEWS, replyAt: ago(9), opener: { from: 'node', text: FIRST, at: ago(100), req: 1, round: 'A', replies: [said('A1', 100, FIRST, { kind: 'update', from: 'opener', placed: undefined }), said('A2', 9, NEWS, { kind: 'update', from: 'summary', placed: undefined })] } }),
    thread(PICK, 'The new bed', 28, { state: 'needs', latest: 'Which day to dig', ask: 'Which day should I dig?', askId: 'ask-day', needsAt: ago(28), options: [{ id: 'o1', label: 'On Monday' }, { id: 'o2', label: 'On Friday' }], messages: [his(1, 2, 50, 'Is the bed marked out?', { asks: 'Is the bed marked out?', readAt: ago(10), replies: [said('A1', 40, 'Yes, with string.', ack), ask({})] })] }),
    thread(CHOSE, 'The far bed', 5, { latest: 'It is dug', messages: [his(2, 3, 50, 'Can you dig the far bed?', { asks: 'Can you dig the far bed?', readAt: ago(10), answer: { text: 'It is dug.', at: ago(5) }, replies: [said('A1', 40, 'I can, with the big spade.', ack), ask({ acted: { how: 'choice', at: ago(20), pick: { label: 'On Monday' } } }), said('A3', 5, 'It is dug.')] })] }),
    thread(TWO, 'The old alarm', 4, { latest: 'The roses are fine', messages: [
      his(3, 4, 80, 'Can the old alarm go off?', { asks: 'Can the old alarm go off?', readAt: ago(10), answer: { text: 'Not yet, wait one more night.', at: ago(70) }, replies: [said('A1', 70, 'Not yet, wait one more night.', ack)] }),
      his(4, 5, 60, 'Did the roses freeze?', { asks: 'Did the roses freeze?', answer: { text: 'No, they are fine.', at: ago(4) }, replies: [said('A1', 4, 'No, they are fine.')] }),
      his(5, 6, 30, 'and who hears the bell', { sameAs: 'tm-0f7000000003' }),
    ] }),
  ]
}

interface Reply { id?: string; text: string; acted?: { how: string } }
interface Kept { id: string; opener?: { id?: string; replies?: Reply[] }; messages: Array<{ id: string; text: string; sameAs?: string; req?: number; replies?: Reply[] }> }
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads?rows=whole&limit=200`)).json()) as { threads: Kept[] }).threads.find((t) => t.id === id)!
const ofThread = (page: Page, id: string, view: string) => (view === 'time' ? items(page) : at(page, 'org-thread')).and(page.locator(`[data-thread-id="${id}"]`))
const message = (el: Locator, words: string) => el.getByTestId('org-request-response').filter({ hasText: words })
const button = (el: Locator, name: string) => el.getByRole('button', { name, exact: true }).filter({ visible: true })
async function openView(page: Page, width: number, view: string, wide = 1440): Promise<void> {
  await preparePage(page, { width: wide, height: 1100, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  if (view === 'time') { await at(page, 'org-threads-view-time').click(); await at(page, 'org-threads-time-conversation').click() }
  if (view === 'thread') { await at(page, 'org-threads-view-time').click(); await at(page, 'org-threads-time-thread').click() }
  await framesDrawn(page, 8)
}

test.afterEach(async ({ request }) => { await release?.(request); release = undefined; await cleanLook(request, look); look = undefined })

for (const width of WIDTHS) for (const view of VIEWS) test(`${width}, ${view}: cards kept from before say what they are, and one Request is one card`, async ({ page, request }) => {
  test.setTimeout(180_000)
  look = await seedLook(request, 'Real cards', `${STAMP}${width}${view}`, (() => threads(Date.now())) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_ack_clear: true, threads_reply_is_card: true })
  await openView(page, width, view)
  const show = async (id: string, name: string) => { const c = ofThread(page, id, view); await c.first().scrollIntoViewIfNeeded(); await shot(page, at(page, 'org-threads').first(), `${view}-${width}-${name}`); return c }

  // 1: both of them his to read. The copy of a first post is the post: it has the post's id once a write stored it (src/core/org/thread-message-fields.ts copyNamed).
  const first = (await stored(request, POST)).opener!
  expect([!!first.id, first.replies![0]!.id], 'one id').toEqual([true, first.id])
  const post = await show(POST, '1-its-own-words')
  for (const words of [FIRST, NEWS]) {
    await expect(message(post, words)).toContainText('Needs you')
    await expect(button(message(post, words), 'Acknowledge')).toBeVisible()
  }
  await button(message(post, FIRST), 'Acknowledge').click()
  await expect.poll(async () => (await stored(request, POST)).opener!.replies!.map((r) => !!r.acted)).toEqual([true, false])
  await expect(message(post, FIRST)).not.toContainText('Needs you')
  await expect(message(post, NEWS)).toContainText('Needs you')
  await show(POST, '1-one-read')

  // 2: only the decision is left.
  const pick = await show(PICK, '2-decision')
  await expect(pick.locator('.is-decision')).toContainText('The van is free on two days.')
  await expect(pick.getByText('Yes, with string.')).toHaveCount(0)
  if (view === 'list') {
    // Its Request stands while the decision waits; what he read in it is a line.
    await expect(pick.locator('[data-request].is-line')).toHaveCount(0)
    await expect(pick.getByTestId('org-request-read')).toContainText('Acknowledged')
    await expect(pick.locator('.org-thread-head')).toContainText('Needs you')
  }

  // 3: his choice, at the end of the line of all he is through with there, over the reply he has not read.
  const chose = await show(CHOSE, '3-choice'), through = chose.getByTestId('org-request-read').first()
  await expect(through).toContainText('Acknowledged')
  await expect(through).toContainText('Chose On Monday')
  // Both are read across on one line, never one under the other.
  const middles = await through.evaluate((el) => ['Acknowledged', 'Chose On Monday'].map((words) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange()
    while (walk.nextNode()) if (walk.currentNode.textContent!.includes(words)) { range.selectNodeContents(walk.currentNode); const r = range.getBoundingClientRect(); return { mid: r.top + r.height / 2, high: r.height } }
    return null
  }))
  expect(middles.every(Boolean), JSON.stringify(middles)).toBe(true)
  expect(Math.abs(middles[0]!.mid - middles[1]!.mid), 'on one line').toBeLessThan(6)
  for (const m of middles) expect(m!.high, 'each in one row').toBeLessThan(30)
  await expect(message(chose, 'It is dug.')).toContainText('Needs you')

  // 4: nobody answered his second question.
  // By conversation a question that waits for the agent, with nothing for him to do, is in the line of the rest, under all that is his.
  if (view === 'time') {
    const rest = at(page, 'thread-time-rest'), end = at(page, 'thread-time-end')
    await expect.poll(async () => { if (await end.isVisible()) await end.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined); return rest.isVisible() }, { timeout: 30_000 }).toBe(true)
    await rest.click()
  }
  const two = await show(TWO, '4-no-reply')
  const alarm = view === 'list' ? two.locator('[data-request="tm-0f7000000003"]') : two.filter({ hasText: 'who hears the bell' })
  await expect(alarm).toContainText('No reply yet')
  await expect(message(two, 'No, they are fine.')).toContainText('Needs you')

  // 5: he asks more in the second Request, and it is answered while he looks.
  const sid = await startNode(request, look!.lead)
  const roses = two.locator('[data-request="tm-0f7000000004"]').first()
  await button(roses.locator('.org-thread-entry-meta'), 'Reply').click()
  await page.keyboard.type('and the tulips')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await stored(request, TWO)).messages.find((m) => m.text === 'and the tulips')?.sameAs, { timeout: 30_000 }).toBe('tm-0f7000000004')
  // Two Requests wait now, so its words name the one they answer: with no number they answer neither (src/core/org/unnamed-answer.ts).
  const no = (await stored(request, TWO)).messages.find((m) => m.text === 'and the tulips')!.req
  const line = `The tulips are fine too.\n\n<walnut-card thread="${TWO}" state="answered" continues="#${no}"/>`
  const told = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: `stream-partial-say:${Buffer.from(line).toString('base64url')}` }, headers: { 'x-walnut-caller-sid': sid } })
  expect(told.ok(), await told.text()).toBe(true)
  await expect(message(two, 'The tulips are fine too.')).toHaveCount(1, { timeout: 30_000 })
  await framesDrawn(page, 20)
  await shot(page, at(page, 'org-threads').first(), `${view}-${width}-5-answered`)
  if (view === 'list') {
    const numbers = () => two.locator('[data-request][data-n]').evaluateAll((els) => els.map((x) => x.getAttribute('data-n')))
    expect(await numbers(), 'one card for one Request').toEqual(['1', '2'])
    await expect(roses).toContainText('The tulips are fine too.')
    await expect(alarm).toContainText('No reply yet')
    await page.setViewportSize({ width: 1440, height: 1100 })
    await page.reload()
    await openLead(page, look!.project, T.beds[38]!)
    if (width < 500) await page.setViewportSize({ width, height: 844 })
    await expect.poll(numbers, { timeout: 30_000 }).toEqual(['1', '2'])
    await expect(alarm).toContainText('No reply yet')
    await show(TWO, '5-after-reload')
  }
})

for (const width of [1568, 390]) for (const view of ['list', 'thread', 'time']) test(`${width}, ${view}: a card is as wide as its column, and its rows start on one line and end on one`, async ({ page, request }) => {
  test.setTimeout(180_000)
  look = await seedLook(request, 'Card lines', `${STAMP}l${width}${view}`, (() => threads(Date.now())) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_ack_clear: true, threads_reply_is_card: true })
  await openView(page, width, view, 1568)
  const cards = view === 'time' ? items(page) : at(page, 'org-thread')
  await expect(cards.first()).toBeVisible()
  await expectCardLines(cards, at(page, 'org-threads').first(), { least: 20 })
  await shot(page, at(page, 'org-threads').first(), `lines-${view}-${width}`)
})
