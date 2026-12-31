/**
 * By conversation as he reads it, at a desk's and a phone's width (web/src/components/org/ThreadTimeList.tsx; 2026-12-26, two
 * raters' faults). A lead's Threads, real server, his real presses, invented garden threads, the switches of daily use:
 *
 *  1. Hide all folds every message he is done with, at the press, in each item that stays; nothing unread and no sentence of
 *     his folds. The line says "Acknowledged" alone; what he chose is in it, now and when he comes back, and no word in it is broken at its end.
 *  2. Scrolling a long answer, what it answers stays in sight in one line with the key that reads it; words with no title are drawn with none,
 *     and scroll away under the thread's name, which nothing is drawn over.
 *  3. A sentence of his nobody answered stands once with no word on it, its Request WIP, after a reload too, whatever the agent wrote on the thread
 *     naming no message, which stands in the same item, to read; answered, it stands once with its answer.
 *
 * Stills: LOOK_SHOTS=<directory>.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, noLongerWaits, scroller, seedLook, setScroll, shot, stillWaits, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [1568, 390] as const
type Width = (typeof WIDTHS)[number]
const ids = (n: number): Record<Width, string> => ({ 1568: `th-0f7a${n}0000000`, 390: `th-0f7b${n}0000000` })
const VAN = ids(1), LONG = ids(2), ROSES = ids(3), BARE = ids(4)
const VAN_WAITS = 'and does the driver need the gate key', LONG_ASKS = 'Which plants came through the frost?', TYPED = 'and are the climbing roses fine too'
const long = Array.from({ length: 40 }, (_, i) => `Bed ${i + 1}: every plant in it is alive, and the straw over it stays on until the nights are warm again.`).join('\n\n')
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'By conversation', STAMP, ({ thread }) => WIDTHS.flatMap((w) => {
    const k = w === 390 ? 'b' : 'a'
    const said = (n: number, name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0fa0000${k}${n}${name.slice(1)}`, name, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true, ...more })
    // A number is one Request's in the whole list, so each is its own here too.
    const asked = (n: number, min: number, text: string, asks: string | null, replies: object[] = [], more: object = {}) => ({ id: `tm-0fa00000${k}${n}`, at: ago(min), text, via: 'chat', readsNothing: true, req: (w === 390 ? 10 : 0) + n, round: 'A', ...(asks ? { asks } : {}), ...(replies.length ? { replies } : {}), ...more })
    const pick = { kind: 'ask', from: 'ask', ask: 'Which day does the van come?', askId: `ask-0fa0000${k}1`, options: ['On Monday', 'On Friday'] }
    return [
      // He chose, read one answer, has three to read, and a sentence of his has no answer: the item stays when all he can read is read.
      thread(VAN[w], `Plant order ${w}`, [
        asked(1, 200, 'order the plants for the south bed', 'Order the plants for the south bed', [
          said(1, 'A1', 190, 'The van is free on two days. My pick is Monday.', { ...pick, acted: { how: 'choice', at: ago(180), pick: { label: 'On Monday' } } }),
          said(1, 'A2', 170, 'The van is booked for Monday at nine.', { acted: { how: 'ack', at: ago(165) } }),
          said(1, 'A3', 60, 'The nursery packed twelve of the fourteen plants.'), said(1, 'A4', 50, 'The last two came in this morning.'), said(1, 'A5', 40, 'All fourteen are on the van.')]),
        asked(2, 30, VAN_WAITS, null, [], { re: `tm-0fa00000${k}1`, sameAs: `tm-0fa00000${k}1`, round: 'B' }),
      ], 30),
      thread(LONG[w], `Winter beds ${w}`, [asked(3, 100, 'go through all the beds and tell me which plants came through', LONG_ASKS, [said(3, 'A1', 20, `All of them.\n\n${long}`)])], 20),
      thread(BARE[w], `Garden tools ${w}`, [asked(5, 90, 'go through the tools too', null, [said(5, 'A1', 15, `All sharp.\n\n${long}`)])], 15),
      thread(ROSES[w], `Rose arch ${w}`, [asked(4, 120, 'did the rose arch hold in the storm', 'Did the rose arch hold in the storm?', [said(4, 'A1', 110, 'It held, one screw is new.', { acted: { how: 'ack', at: ago(105) } })])], 105),
    ]
  }))
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

async function toConversations(page: Page, width: Width): Promise<void> {
  if (width === 390) await page.setViewportSize({ width, height: 844 })
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  await framesDrawn(page, 8)
}
async function open(page: Page, width: Width): Promise<void> {
  page.on('response', (r) => { if (r.request().method() === 'PATCH' && !r.ok()) void r.text().then((x) => console.log(`[by-conversation] refused ${r.status()} ${r.url()} ${r.request().postData()} ${x}`)).catch(() => undefined) })
  await preparePage(page, { width: width === 390 ? 1256 : width, height: width === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  await toConversations(page, width)
}
/** The page anew: it comes back to this list by itself. */
async function again(page: Page, width: Width): Promise<void> {
  if (width === 390) await page.setViewportSize({ width: 1256, height: 775 })
  await page.reload()
  await expect(items(page).first()).toBeVisible({ timeout: 60_000 })
  if (width === 390) await page.setViewportSize({ width, height: 844 })
  await framesDrawn(page, 8)
}
const ofThread = (page: Page, id: string) => items(page).and(page.locator(`[data-thread-id="${id}"]`))
/** Every item there is, those under the foot's line too. */
async function showRest(page: Page): Promise<void> {
  const rest = at(page, 'thread-time-rest')
  await expect.poll(async () => { await setScroll(page, 1e6); return rest.count() }, { timeout: 30_000 }).toBe(1)
  if (await rest.count() && await rest.getAttribute('aria-expanded') === 'false') await rest.click()
  await framesDrawn(page, 6)
}
const still = (page: Page, name: string, width: Width) => shot(page, at(page, 'org-threads').first(), `${width}-${name}`)
const acks = (el: Locator) => el.getByRole('button', { name: 'Acknowledge', exact: true })
const folds = (el: Locator) => el.getByTestId('org-request-fold')
/** What he is through with in item `el` is behind one line that says no more than that; opened, it says what he chose. Shut again after. */
async function holdsHisChoice(el: Locator): Promise<void> {
  const line = el.getByTestId('org-request-read')
  await expect(line).toHaveText(/^\s*Acknowledged\s*$/)
  await expect(el, 'said in the line alone').not.toContainText('Chose On Monday')
  await line.click()
  await expect(el, 'what he chose').toContainText('Chose On Monday')
  expect(await brokenWords(el), 'no word is broken over two lines').toEqual([])
  await line.click()
  await expect(el).not.toContainText('Chose On Monday')
}
/** Each line of words in `el` that breaks inside a word. */
const brokenWords = (el: Locator) => el.evaluate((root) => {
  const out: string[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) for (const w of (n.textContent ?? '').matchAll(/[\p{L}\d]+/gu)) {
    const r = document.createRange(); r.setStart(n, w.index); r.setEnd(n, w.index + w[0].length)
    if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) out.push(w[0])
  }
  return out
})
const answers = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ id: string; text: string; replies?: Array<{ acted?: unknown; loose?: boolean }> }> }> }).threads.find((t) => t.id === id)!.messages

for (const width of WIDTHS) {
  test(`${width}: Hide all folds every message he is done with, and the line says what he chose`, async ({ page, request }) => {
    await open(page, width)
    const van = ofThread(page, VAN[width])
    await expect(van).toHaveCount(1)
    await van.scrollIntoViewIfNeeded()
    await expect(folds(van), 'the decision he made, and the one message he read').toHaveCount(1)
    // His message stands over the answers to it he has not read.
    await expect(folds(van).first()).toHaveAttribute('data-holds', '2')
    await holdsHisChoice(van)
    await still(page, 'clear-1-before', width)
    for (let left = 3; left > 0; left--) { await expect(acks(van)).toHaveCount(left); await acks(van).first().click(); await framesDrawn(page, 4) }
    await expect.poll(async () => (await answers(request, VAN[width]))[0]!.replies!.every((r) => !!r.acted)).toBe(true)
    await still(page, 'clear-2-read', width)
    await van.getByTestId('thread-ack-stay-clear').filter({ visible: true }).first().click()
    await framesDrawn(page, 30)
    await still(page, 'clear-3-cleared', width)
    await expect(van.getByTestId('org-request-response').filter({ hasText: 'Acknowledged' }), 'all he read is in a line at the press').toHaveCount(0)
    await expect(van.getByText(VAN_WAITS), 'his own sentence stays').toBeVisible()
    await stillWaits(van)
    await again(page, width)
    await showRest(page)
    await van.scrollIntoViewIfNeeded()
    await still(page, 'clear-4-back', width)
    await expect(folds(van), 'all he is done with is one line').toHaveCount(1)
    await expect(folds(van).last()).toHaveAttribute('data-holds', '6')
    await holdsHisChoice(van)
  })

  test(`${width}: scrolling a long answer, what it answers stays in sight in one line with its key`, async ({ page, request }) => {
    await open(page, width)
    const beds = ofThread(page, LONG[width])
    await beds.getByText('Bed 20:').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 8)
    await still(page, 'long-1-scrolled', width)
    const view = (await scroller(page).boundingBox())!, seen = async (el: Locator) => { const b = (await el.boundingBox())!; return b.y >= view.y - 1 && b.y + b.height <= view.y + view.height + 1 }
    const title = beds.getByTestId('org-request-asks')
    await expect(title).toHaveText(LONG_ASKS)
    expect(await seen(title), 'the Request it answers').toBe(true)
    expect(await title.evaluate((el) => new Set([...el.getClientRects()].map((r) => Math.round(r.top))).size), 'in one line').toBe(1)
    expect(await seen(acks(beds)), 'the key that reads it').toBe(true)
    await acks(beds).click()
    await expect(beds).toHaveClass(/is-greyed/)
    await expect.poll(async () => (await answers(request, LONG[width]))[0]!.replies!.every((r) => !!r.acted), 'read on the server').toBe(true)
  })

  test(`${width}: words with no title scroll away under the thread's name, never over it`, async ({ page }) => {
    await open(page, width)
    const tools = ofThread(page, BARE[width]), head = tools.locator('.thread-time-head'), said = tools.locator('.org-request-said')
    await tools.scrollIntoViewIfNeeded()
    await expect(tools.locator('.org-request-title'), 'no title, and no name made up for one').toHaveCount(0)
    for (const words of ['go through the tools too', 'All sharp.', 'Needs you']) await expect(tools.getByText(words).filter({ visible: true }).first(), words).toBeVisible()
    for (const share of [0.5, 0.9]) {
      // His words partly behind the pinned name.
      for (let i = 0; i < 4; i++) {
        const h = (await head.boundingBox())!, n = (await said.boundingBox())!, by = n.y - (h.y + h.height - n.height * share)
        if (Math.abs(by) < 1) break
        await scroller(page).evaluate((el, d) => { el.scrollTop += d }, by)
        await framesDrawn(page, 6)
      }
      await still(page, `bare-${share * 10}`, width)
      const over = await tools.evaluate((el) => {
        const head = el.querySelector('.thread-time-head')!, h = head.getBoundingClientRect(), out: string[] = []
        for (const part of el.querySelectorAll('.org-request-said')) {
          const r = part.getBoundingClientRect(), y = Math.max(r.top, h.top) + 2
          if (!r.width || y > Math.min(r.bottom, h.bottom) - 2) continue
          out.push(head.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 20), y)) ? 'under' : `over: ${part.textContent}`)
        }
        return out
      })
      expect(over.length, 'they meet').toBeGreaterThan(0)
      expect(over.filter((x) => x !== 'under')).toEqual([])
    }
  })

  test(`${width}: a sentence of his nobody answered stands once and says so, until an answer names it`, async ({ page, request }) => {
    await open(page, width)
    await showRest(page)
    const roses = ofThread(page, ROSES[width]), once = async (what: string) => {
      await showRest(page)
      await expect(items(page).getByText(TYPED, { exact: true }).filter({ visible: true }), what).toHaveCount(1)
      await expect(roses, `${what}: in one item`).toHaveCount(1)
    }
    await roses.scrollIntoViewIfNeeded()
    if (await roses.getByTestId('thread-time-line').count()) await roses.getByTestId('thread-time-line').click()
    await roses.getByTestId('org-thread-box-reply').click()
    const field = roses.getByTestId('org-thread-box-reply-field').locator('textarea')
    await expect(field).toBeFocused()
    await page.keyboard.type(TYPED)
    await expect(field).toHaveValue(TYPED)
    await page.keyboard.press('Enter')
    await stillWaits(roses)
    await still(page, 'typed-1-sent', width)
    await expect.poll(async () => (await answers(request, ROSES[width])).filter((m) => m.text === TYPED).length).toBe(1)
    await again(page, width)
    await still(page, 'typed-2-reloaded-top', width)
    await once('sent and reloaded')
    await roses.first().scrollIntoViewIfNeeded()
    await still(page, 'typed-3-reloaded', width)
    const his = roses.filter({ hasText: TYPED })
    await stillWaits(his)
    // The agent writes on the thread, naming no message while others wait: it stands in that item, to read, and his sentence still waits, before and after he read that.
    const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457)), file = `${walnutHome}/org/threads/${look!.lead}.json`
    /** A reply as the store keeps one, under the message he typed. */
    const keep = (n: number, name: string, text: string, more: object) => {
      const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as { threads: Array<{ id: string; messages: Array<{ text: string; replies?: object[] }> }> }, when = new Date().toISOString()
      const typed = kept.threads.find((t) => t.id === ROSES[width])!.messages.find((m) => m.text === TYPED)!
      typed.replies = [...(typed.replies ?? []), { id: `rp-0fa0000${width === 390 ? 'b' : 'a'}${n}`, name, at: when, filedAt: when, kind: 'answer', placed: true, text, ...more }]
      fs.writeFileSync(file, JSON.stringify(kept))
    }
    keep(98, 'Z8', 'The arch has a second screw now.', { from: 'summary', noAnswer: true })
    await again(page, width)
    await once('the agent wrote, naming no message')
    await stillWaits(his)
    await his.scrollIntoViewIfNeeded()
    await expect(his.getByText('The arch has a second screw now.').filter({ visible: true }), 'what it wrote is in sight').toHaveCount(1)
    await expect(acks(his), 'and his to read').toHaveCount(1)
    await still(page, 'typed-4-update', width)
    await acks(his).click()
    await framesDrawn(page, 8)
    await his.scrollIntoViewIfNeeded()
    await stillWaits(his)
    await still(page, 'typed-5-update-read', width)
    // An answer that names it, as the store keeps one.
    keep(99, 'Z9', 'They are, all four.', { from: 'answer' })
    await again(page, width)
    await once('answered and reloaded')
    await expect(his).toContainText('They are, all four.')
    await noLongerWaits(his)
    await his.scrollIntoViewIfNeeded()
    await still(page, 'typed-6-answered', width)
  })
}
