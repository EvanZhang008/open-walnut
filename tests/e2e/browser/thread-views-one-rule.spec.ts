/**
 * What two raters saw in the Threads views (2026-12-26), at a desk's and a phone's width: a lead's Threads, real server, his real
 * presses, invented garden threads.
 *
 *  1. By conversation, the number over the list is what he finds in it: one for each red dot, and its key goes to each, down the page.
 *     In List and By thread it is the threads'.
 *  2. The line under a card's title stops asking once he has decided, in List and in Time, and nothing under it moves at his pick.
 *  3. Scrolling a card, a Request's title is one line under the card's name, and leaves with the last line of its words; a table
 *     wider than its message scrolls to its last column, and its edge says so. The phone turned, the title wraps anew.
 *  4. Clear all folds what he read in a Request that still has something for him.
 *
 * Stills: LOOK_SHOTS=<directory>.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, barBottom, cleanLook, scroller, seedLook, setScroll, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [1568, 390] as const
type Width = (typeof WIDTHS)[number]
const ids = (n: number): Record<Width, string> => ({ 1568: `th-0f8a${n}0000000`, 390: `th-0f8b${n}0000000` })
const VAN = ids(1), HEATER = ids(2)
const QUESTION = 'Which day does the van come?', LINE = 'Pick a day for the van to come with all fourteen plants', ABOUT = 'Order the plants in as few trips as we can.'
const FROST = 'Did the flowers on the benches and the ones in the corner freeze in the night before the heater was repaired?'
const TABLE = ['Every plant, as of this morning:', '', '| Place | Plants | Brown tips | What to do next |', '| --- | --- | --- | --- |', ...['Bench 1', 'Bench 2', 'Bench 3', 'Corner', 'Floor'].map((x, i) => `| ${x} | ${24 - i} | ${i} | Keep the straw on until Friday |`)].join('\n')
const LONG = Array.from({ length: 14 }, (_, i) => `Bench ${i + 1}: every plant on it is alive, and the straw over it stays on until the nights are warm again.`).join('\n\n')
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'One rule', STAMP, ({ thread }) => WIDTHS.flatMap((w) => {
    const k = w === 390 ? 'b' : 'a'
    const said = (n: number, name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0fc0000${k}${n}${name.slice(1)}`, name, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true, ...more })
    const asked = (n: number, min: number, text: string, asks: string | null, replies: object[]) => ({ id: `tm-0fc00000${k}${n}`, at: ago(min), text, via: 'chat', readsNothing: true, req: (w === 390 ? 10 : 0) + n, round: 'A', ...(asks ? { asks } : {}), replies })
    const options = [{ id: 'o1', label: 'On Monday', recommended: true }, { id: 'o2', label: 'On Friday' }]
    const ask = { ask: QUESTION, askId: `ask-0fc${k}`, options }, words = 'The van is free on two days. My pick is Monday.'
    return [
      { ...thread(VAN[w], `The plant order ${w}`, [asked(1, 130, 'fewer trips please, put them in one van', null, [said(1, 'A1', 110, words, { kind: 'ask', from: 'ask', ask: QUESTION, askId: ask.askId, options: options.map((o) => o.label) })])], 24), state: 'needs', needsAt: ago(110), ...ask, reply: words, replyAt: ago(110), latest: LINE, latest_at: ago(110), description: ABOUT },
      thread(HEATER[w], `The greenhouse heater ${w}`, [
        asked(2, 90, 'did the flowers freeze', FROST, [said(2, 'A1', 80, LONG), said(2, 'A2', 40, TABLE)]),
        asked(3, 38, 'can I turn the old alarm off now', 'Can the old alarm go off?', [said(3, 'A1', 36, 'Not yet, wait for one more night.')]),
      ], 22),
    ]
  }))
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const VIEWS = { list: ['org-threads-view-list'], thread: ['org-threads-view-time', 'org-threads-time-thread'], conversation: ['org-threads-view-time', 'org-threads-time-conversation'] } as const
async function view(page: Page, v: keyof typeof VIEWS): Promise<void> {
  for (const key of VIEWS[v]) await at(page, key).click()
  await framesDrawn(page, 8)
}
async function open(page: Page, width: Width): Promise<void> {
  await preparePage(page, { width: width === 390 ? 1256 : width, height: width === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width === 390) await page.setViewportSize({ width, height: 844 })
}
const still = (page: Page, name: string, width: Width) => shot(page, at(page, 'org-threads').first(), `${width}-${name}`)
const card = (page: Page, id: string) => at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]:not([data-copy])`)).filter({ visible: true }).first()
const acks = (el: Locator) => el.getByRole('button', { name: 'Acknowledge', exact: true })
const number = async (page: Page) => Number(/^\d+/.exec(await at(page, 'thread-sweep-key').innerText())?.[0])
/** The whole list drawn: it draws more as its end comes near. */
async function toEnd(page: Page): Promise<void> {
  await expect.poll(async () => { await setScroll(page, 1e6); return at(page, 'thread-time-end').count() }, { timeout: 60_000 }).toBe(0)
  await framesDrawn(page, 6)
}
/** What needs him in By conversation: each item with a red dot, and each card of a task below. */
const dots = async (page: Page) => (await at(page, 'thread-time-unread').count()) + (await at(page, 'thread-time-list').locator('[data-testid="org-thread"]').count())
/** `el` scrolled so that its top (or `end`: its end) is `under` px under the list's bar. */
async function under(page: Page, el: Locator, px: number, end = false): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const b = (await el.boundingBox())!, top = await scroller(page).evaluate((x) => x.scrollTop)
    await setScroll(page, top + (end ? b.y + b.height : b.y) - (await barBottom(page)) - px)
  }
}

for (const width of WIDTHS) {
  test(`${width}: over By conversation the number is what he finds in it; over the cards it is the threads'`, async ({ page }) => {
    await open(page, width)
    const threads = await number(page)
    await view(page, 'conversation')
    const talks = await number(page)
    for (const c of await at(page, 'org-threads-origin-chip').all()) await expect(c.locator('.wn-chip-count'), 'the filter under it says no other number').toHaveCount(0)
    await still(page, 'number-1-by-conversation', width)
    const key = at(page, 'thread-sweep-key')
    await expect(key).toHaveAccessibleName(`${talks} conversations need you: go to the next one`)
    await expect(key).toHaveAttribute('title', /conversations need you/)
    // Its key: each conversation with something for him in turn, down the page, two of one thread as two.
    const asks = await at(page, 'thread-time-list').evaluate((ul) => [...ul.children].flatMap((el) => (el.matches('[data-testid="org-thread"]') ? [(el as HTMLElement).dataset.threadId!] : el.querySelector('[data-testid="thread-time-unread"]') ? [(el as HTMLElement).dataset.group!] : [])).slice(0, 6))
    const went: string[] = []
    for (const _ of asks) {
      await key.click()
      await expect.poll(async () => { const now = await page.evaluate(() => { const f = document.activeElement as HTMLElement | null; return f?.dataset.group?.includes('/') ? f.dataset.group : f?.dataset.threadId ?? '' }); return now && now !== went.at(-1) }).toBe(true)
      went.push(await page.evaluate(() => { const f = document.activeElement as HTMLElement; return f.dataset.group?.includes('/') ? f.dataset.group! : f.dataset.threadId! }))
      if (went.length === 2) await still(page, 'number-2-second-stop', width)
    }
    expect(went).toEqual(asks)
    const thread = (id: string) => id.split('/').find((x) => x.startsWith('th-'))
    expect(new Set(asks.map((it) => thread(it))).size, 'two of one thread among them').toBeLessThan(asks.length)
    await toEnd(page)
    expect(await dots(page), 'one for each red dot').toBe(talks)
    expect(talks, 'more than the threads they are on').toBeGreaterThan(threads)
    // One conversation read: one less here, and its thread still needs him for the other.
    const heater = items(page).and(page.locator(`[data-thread-id="${HEATER[width]}"]`)).filter({ hasText: 'the old alarm' })
    await heater.scrollIntoViewIfNeeded()
    await acks(heater).click()
    await expect.poll(() => number(page)).toBe(talks - 1)
    await toEnd(page)
    expect(await dots(page)).toBe(talks - 1)
    await view(page, 'thread')
    expect(await number(page), 'By thread').toBe(threads)
    await view(page, 'list')
    expect(await number(page), 'List').toBe(threads)
  })

  test(`${width}: turned while a Request's title is pinned, the title is as tall as its words are now`, async ({ page }) => {
    // Before the test under it folds these words.
    await open(page, width)
    await view(page, 'list')
    const it = card(page, HEATER[width]), box = it.getByTestId('org-thread-entry').filter({ hasText: 'Bench 9:' }), title = box.locator('.org-request-title')
    const tall = async () => Math.round((await title.boundingBox())!.height)
    await it.scrollIntoViewIfNeeded()
    await under(page, box.getByText('Bench 9:'), 200)
    await expect(title).toHaveAttribute('data-one-line', '')
    const was = await tall()
    await page.setViewportSize(width === 390 ? { width: 844, height: 700 } : { width: 1100, height: 900 })
    await under(page, box.getByText('Bench 9:'), 200)
    await expect(title).toHaveAttribute('data-one-line', '')
    const pinned = await tall()
    await still(page, 'turned-1-pinned', width)
    await under(page, box, 90)
    await expect(title).not.toHaveAttribute('data-one-line', '')
    expect(pinned, 'as tall as at its own place').toBe(await tall())
    if (width === 390) expect(pinned, 'fewer lines than upright').toBeLessThan(was)
  })

  test(`${width}: a Request's title is one line while its words are read and leaves with them; a wide table reaches its last column; Hide all folds what he read`, async ({ page }) => {
    await open(page, width)
    for (const v of ['list', 'thread'] as const) {
      await view(page, v)
      const it = card(page, HEATER[width]), box = it.getByTestId('org-thread-entry').filter({ hasText: 'Bench 9:' })
      await it.scrollIntoViewIfNeeded()
      const title = box.locator('.org-request-title'), name = title.getByTestId('org-request-asks')
      await under(page, box.getByText('Bench 9:'), 200)
      await still(page, `title-1-reading-${v}`, width)
      await expect(name).toBeInViewport()
      const lines = await name.evaluate((el) => new Set([...el.getClientRects()].map((r) => Math.round(r.top))).size)
      expect(lines, 'one line').toBe(1)
      const table = box.locator('table').first(), wide = await table.evaluate((el) => { const s = [el, ...(function* () { for (let x = el.parentElement; x; x = x.parentElement) yield x })()].find((x) => x.scrollWidth > x.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(x).overflowX)); return s ? { more: s.getAttribute('data-strip-more'), over: s.scrollWidth - s.clientWidth } : null })
      await under(page, table, 160)
      await still(page, `table-1-${v}`, width)
      if (width === 390) {
        expect(wide, 'it scrolls sideways').not.toBeNull()
        expect(wide!.more, 'the edge with more past it fades').toBe('right')
        const last = table.getByRole('columnheader', { name: 'What to do next' })
        // On its first row, which is what he sees of it: its middle can be under the card's own last row in so short a view.
        const row = (await table.getByRole('columnheader').first().boundingBox())!
        await page.mouse.move(row.x + 20, row.y + 12)
        await page.mouse.wheel(600, 0)
        await framesDrawn(page, 8)
        const b = (await last.boundingBox())!
        expect(b.x + b.width, 'its last column is in view').toBeLessThanOrEqual(391)
        await still(page, `table-2-last-column-${v}`, width)
      }
      // The words are gone under the card's name: the title went with them.
      const lastRow = table.locator('tr').last()
      await under(page, lastRow, (await it.locator('.org-thread-head').first().boundingBox())!.height - 8, true)
      await still(page, `title-2-words-gone-${v}`, width)
      const t = (await title.boundingBox())!, head = (await it.locator('.org-thread-head').first().boundingBox())!
      expect(t.y + t.height, 'nothing named over keys alone').toBeLessThanOrEqual(head.y + head.height + 34)
    }
    await view(page, 'list')
    const box = card(page, HEATER[width]).getByTestId('org-thread-entry').filter({ hasText: 'Every plant, as of this morning' })
    await box.scrollIntoViewIfNeeded()
    await acks(box).first().click()
    await framesDrawn(page, 6)
    await still(page, 'clear-1-one-read', width)
    await card(page, HEATER[width]).getByTestId('thread-ack-stay-clear').filter({ visible: true }).first().click()
    await framesDrawn(page, 30)
    await expect(box.getByTestId('org-request-fold')).toHaveCount(1)
    // The line says the word alone, no number: what it holds is its own mark, the answer he read. His question is not in it: it stands while an
    // answer under it is his to read.
    await expect(box.getByTestId('org-request-fold')).toHaveText(/^\W*Acknowledged\s*$/)
    await expect(box.getByTestId('org-request-fold')).toHaveAttribute('data-holds', '1')
    await expect(box.getByText('did the flowers freeze', { exact: true }), 'his question stands over the answer he has not read').toBeVisible()
    await expect(box.getByText('Bench 9:'), 'what he read is folded').toBeHidden()
    await expect(acks(box), 'what he has not read stays').toHaveCount(1)
    await box.getByTestId('org-request-fold').scrollIntoViewIfNeeded()
    await still(page, 'clear-2-folded', width)
  })

  test(`${width}: the line under a title no longer asks what he has decided`, async ({ page }) => {
    await open(page, width)
    const it = card(page, VAN[width]), line = it.locator('.org-thread-head .org-thread-tldr').first()
    await it.scrollIntoViewIfNeeded()
    await expect(line).toHaveText(LINE)
    const option = it.getByText('On Monday', { exact: true }).filter({ visible: true }).first()
    // In the middle of the view, so the press itself scrolls nothing.
    await under(page, option, 180)
    await framesDrawn(page, 6)
    const place = async () => ({ option: Math.round((await option.boundingBox())!.y), head: Math.round((await it.locator('.org-thread-head').first().boundingBox())!.height), card: Math.round((await it.boundingBox())!.y) })
    const before = await place()
    await still(page, 'decided-0-before', width)
    await option.click()
    await expect(it.getByText('Chose On Monday').first()).toBeVisible()
    await expect(line).toHaveText('Chose On Monday')
    await framesDrawn(page, 6)
    await still(page, 'decided-1-list', width)
    expect(await place(), 'what he pressed stands where he pressed it, and the head is as tall as it was').toEqual(before)
    await under(page, it, 4)
    await framesDrawn(page, 6)
    await still(page, 'decided-1-list-top', width)
    await view(page, 'thread')
    // The agent works on it now, so in Time it is under the line at the end.
    const rest = at(page, 'org-threads').getByRole('button', { name: /WIP and Done$/ }).first()
    await rest.scrollIntoViewIfNeeded()
    if (await rest.getAttribute('aria-expanded') !== 'true') await rest.click()
    await it.scrollIntoViewIfNeeded()
    await expect(it).toContainText('Chose On Monday')
    await expect(it).not.toContainText(LINE)
    await still(page, 'decided-2-by-thread', width)
  })
}
