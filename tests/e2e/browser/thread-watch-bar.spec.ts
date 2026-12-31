/**
 * Watched threads in the bar over the Threads list (experiment threads_watch_bar; web/src/components/org/ThreadWatchBar.tsx):
 * the eye beside a card's name puts the thread in the bar; what is written on it lights its red dot and moves nothing; a press
 * opens the whole card under the key and puts the dot out; what has no room is under "+N"; a phone has one eye for all.
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { SHOTS, T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const IDS = Array.from({ length: 7 }, (_, i) => `th-0f9${i + 1}00000000`)
const NAMES = ['Lighthouse model: paper or plywood', 'Course for the paper boats', 'Why the bakery oven timer stops', 'Water the tomatoes by itself', 'Sort and file the seed packs', 'Which string for the labels', 'The model is too dark']
let look: Look | undefined, release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  // The first is not watched yet; the others are, in this order.
  look = await seedLook(request, 'Watch bar', STAMP, ({ q, thread }) => IDS.map((id, i) => ({ ...thread(id, NAMES[i]!, [q(30 + i * 7, 'How far is it?', 'Half of it is done.')], 28 + i * 7), ...(i ? { watched: { at: ago(3000 - i), by: 'human' } } : {}) })))
  // The task below has a session of its own, which writes on its thread.
  await startNode(request, look.child)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, TIME_SERVER_ON)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const at = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="${id}"]`)
const card = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]`).first()
const key = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="thread-watch-open"][data-thread-id="${id}"]`)
const place = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) })
const shot = async (page: Page, name: string) => { if (SHOTS) { await framesDrawn(page, 6); await page.screenshot({ path: `${SHOTS}/${name}.png` }) } }
/** No key of the bar lies on another or leaves it, and a press at its middle or its ends meets nothing else of the bar. (What stands outside the bar, a pane's edge, is not asked.) */
/** Once the bar has read how many names fit after a new width. */
const everyKeyIsClear = async (page: Page, when: string) => {
  const under = () => at(page, 'thread-list-bar').evaluate((bar) => {
    const view = bar.getBoundingClientRect()
    const keys = [...bar.querySelectorAll<HTMLElement>('button, label')].filter((b) => b.checkVisibility({ visibilityProperty: true })).map((b) => ({ b, r: b.getBoundingClientRect(), name: (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() }))
    return keys.flatMap(({ b, r, name }, i) => {
      if (r.left < view.left - 1 || r.right > view.right + 1) return [`${name} leaves the bar`]
      if ([r.left + 6, r.x + r.width / 2, r.right - 6].map((x) => document.elementFromPoint(x, r.y + r.height / 2)).some((hit) => bar.contains(hit) && !b.contains(hit))) return [`${name} is covered`]
      return keys.slice(i + 1).filter(({ r: o }) => !(r.right <= o.left + 1 || o.right <= r.left + 1 || r.bottom <= o.top + 1 || o.bottom <= r.top + 1)).map((o) => `${name} lies on ${o.name}`)
    })
  })
  await expect.poll(under, { message: when }).toEqual([])
}
const open = async (page: Page, width: number, ...more: string[]) => {
  await preparePage(page, { width, height: 950, theme: 'light' }, [...TIME_FLAGS, 'threads_time_view', 'threads_conversation_status', 'threads_request_response', 'threads_watch_bar', ...more])
  await openLead(page, look!.project, IDS[6]!)
}

test('the eye by the name puts a thread in the bar, news lights its dot, a press opens its card', async ({ page, request }) => {
  await open(page, 2300)
  await page.getByTestId('org-rail').getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(at(page, 'thread-watch-bar')).toBeVisible()
  await expect(key(page, IDS[1]!)).toBeVisible()
  await expect(key(page, IDS[0]!)).toHaveCount(0)
  const bar = await place(page, `${RAIL} [data-testid="thread-list-bar"]`)
  const eye = card(page, IDS[0]!).getByTestId('org-thread-watch')
  await expect(eye, 'one eye on a card').toHaveCount(1)
  await eye.click()
  await expect(eye).toHaveAttribute('aria-pressed', 'true')
  await expect(key(page, IDS[0]!)).toHaveCount(1)
  expect(await place(page, `${RAIL} [data-testid="thread-list-bar"]`), 'the bar keeps its height').toEqual(bar)
  await shot(page, 'watch-1-bar')

  // Written by the agent: the dot, and nothing moves.
  await framesDrawn(page, 6)
  const was = [await place(page, `${RAIL} [data-thread-id="${IDS[1]}"][data-testid="thread-watch-open"]`), await place(page, `${RAIL} [data-testid="org-thread"]`)]
  await nodeSays(request, look!.lead, IDS[1]!, { latest: 'The rain starts at 4' })
  await expect(key(page, IDS[1]!)).toHaveAttribute('data-news', '')
  await expect(key(page, IDS[2]!)).not.toHaveAttribute('data-news', '')
  await framesDrawn(page, 6)
  expect([await place(page, `${RAIL} [data-thread-id="${IDS[1]}"][data-testid="thread-watch-open"]`), await place(page, `${RAIL} [data-testid="org-thread"]`)]).toEqual(was)
  await shot(page, 'watch-2-news')
  await key(page, IDS[1]!).click()
  const float = page.getByTestId('thread-watch-card')
  await expect(float.getByTestId('org-thread')).toHaveAttribute('data-thread-id', IDS[1]!)
  await expect(float).toContainText('The rain starts at 4')
  await expect(key(page, IDS[1]!), 'seen').not.toHaveAttribute('data-news', '')
  await shot(page, 'watch-3-open')
  // Straight to another, in one press; then away.
  await key(page, IDS[2]!).click()
  await expect(float.getByTestId('org-thread')).toHaveAttribute('data-thread-id', IDS[2]!)
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await expect(key(page, IDS[2]!)).toBeFocused()

  // The dot stays out after a reload, and the bar is there in Tree and Time.
  for (const view of ['org-threads-view-tree', 'org-threads-view-time']) {
    await at(page, view).click()
    await expect(key(page, IDS[1]!)).toBeVisible()
    await expect(key(page, IDS[1]!)).not.toHaveAttribute('data-news', '')
  }
  await at(page, 'org-threads-view-list').click()
  await eye.click()
  await expect(key(page, IDS[0]!)).toHaveCount(0)
})

test('with no room the rest is under one key, which has the dot of any of them', async ({ page, request }) => {
  await open(page, 1680)
  await nodeSays(request, look!.lead, IDS[6]!, { latest: 'Trying a warm lamp' })
  const more = at(page, 'thread-watch-more')
  await expect(more).toHaveAttribute('data-news', '')
  const inside = await at(page, 'thread-list-bar').evaluate((el) => { const b = el.getBoundingClientRect(); return [...el.querySelectorAll('button')].filter((x) => x.getClientRects().length).every((x) => { const r = x.getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1 }) })
  expect(inside, 'every key of the bar is in it').toBe(true)
  await more.click()
  await shot(page, 'watch-4-more')
  await page.getByTestId('thread-watch-menu').getByRole('menuitem', { name: NAMES[6]! }).click()
  await expect(page.getByTestId('thread-watch-card').getByTestId('org-thread')).toHaveAttribute('data-thread-id', IDS[6]!)
  await expect(more).not.toHaveAttribute('data-news', '')
  await shot(page, 'watch-5-more-open')
})

test('a thread of a task below is watched from here, and its key stays when nothing lists it any more', async ({ page, request }) => {
  await open(page, 2300)
  await page.getByTestId('org-rail').getByRole('button', { name: 'Full screen', exact: true }).click()
  const below = card(page, T.netting)
  await below.scrollIntoViewIfNeeded()
  await below.getByTestId('org-thread-watch').click()
  await expect(key(page, T.netting)).toHaveCount(1)
  await expect(below.getByTestId('org-thread-watch')).toHaveAttribute('aria-pressed', 'true')
  // The task answers it: no longer the user's to decide, so the list lets it go; the bar does not.
  await nodeSays(request, look!.child, T.netting, { state: 'working', latest: 'The 19 mm one is ordered' })
  await expect(key(page, T.netting)).toHaveAttribute('data-news', '', { timeout: 30_000 })
  // The newest watched is the last in the bar: under "+2" where the column of places leaves no room for its name.
  if (await key(page, T.netting).isVisible()) await key(page, T.netting).click()
  else {
    await at(page, 'thread-watch-more').click()
    await page.getByTestId('thread-watch-menu').getByRole('menuitem').filter({ hasText: 'Which netting for the fruit cage' }).click()
  }
  await expect(page.getByTestId('thread-watch-card')).toContainText('The 19 mm one is ordered')
  const its = page.getByTestId('thread-watch-card').getByTestId('org-thread')
  await expect(its.getByTestId('org-thread-watch')).toHaveAttribute('aria-pressed', 'true')
  await expect(its, 'the card itself, never the list\'s held copy of it').not.toContainText('No longer in this list')
  await expect(key(page, T.netting)).not.toHaveAttribute('data-news', '')
  await shot(page, 'watch-6-below')
  // Watched no more, from the card itself: its key goes, and the card stays where it is being read.
  const stands = await place(page, '[data-testid="thread-watch-card"]')
  await its.getByTestId('org-thread-watch').click()
  await expect(key(page, T.netting)).toHaveCount(0)
  await framesDrawn(page, 12)
  expect(await place(page, '[data-testid="thread-watch-card"]')).toEqual(stands)
  await expect(its.getByTestId('org-thread-watch')).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('thread-watch-card')).toHaveCount(0)
})

test('a phone has one eye for all of them, clear of its neighbours, and every card keeps its own', async ({ page }) => {
  await open(page, 1256)
  await page.setViewportSize({ width: 359, height: 740 })
  const all = at(page, 'thread-watch-more')
  await expect(all).toBeVisible()
  await framesDrawn(page, 8)
  await everyKeyIsClear(page, 'phone')
  await shot(page, 'watch-7-phone')
  await page.getByTestId('org-rail').getByRole('button', { name: 'Full screen', exact: true }).click()
  const eye = card(page, IDS[0]!).getByTestId('org-thread-watch')
  await eye.scrollIntoViewIfNeeded()
  await expect(eye).toBeInViewport({ ratio: 0.9 })
  await shot(page, 'watch-7-phone-full')
  await all.click()
  await page.getByTestId('thread-watch-menu').getByRole('menuitem', { name: NAMES[3]! }).click()
  await expect(page.getByTestId('thread-watch-card').getByTestId('org-thread')).toHaveAttribute('data-thread-id', IDS[3]!)
  await shot(page, 'watch-8-phone-open')
})

test('over the lighter cards a narrow bar keeps the eye beside its counts, and a card\'s eye beside its name', async ({ page }) => {
  await open(page, 2300, 'threads_light_card')
  await shot(page, 'watch-9-light')
  await page.setViewportSize({ width: 359, height: 740 })
  await page.getByTestId('org-rail').getByRole('button', { name: 'Full screen', exact: true }).click()
  const all = at(page, 'thread-watch-more')
  await expect(all).toBeVisible()
  await framesDrawn(page, 8)
  const [, y, , h] = await place(page, `${RAIL} [data-testid="thread-watch-more"]`), [, cy, , ch] = await place(page, `${RAIL} .thread-light-keys-line`)
  expect(Math.abs(y! + h! / 2 - (cy! + ch! / 2)), 'on the counts\' line, the one that stays').toBeLessThanOrEqual(2)
  const [bx, , bw] = await place(page, `${RAIL} [data-testid="thread-list-bar"]`), [ex, , ew] = await place(page, `${RAIL} [data-testid="thread-watch-more"]`)
  expect(bx! + bw! - (ex! + ew!), 'at its end').toBeLessThanOrEqual(8)
  const eye = card(page, IDS[6]!).getByTestId('org-thread-watch')
  await eye.scrollIntoViewIfNeeded()
  await expect(eye).toBeInViewport({ ratio: 0.9 })
  await shot(page, 'watch-10-light-phone')
  // With something to hide there is a third key on that line, or in the Organize menu.
  await card(page, IDS[5]!).getByRole('button', { name: /^Acknowledge/ }).first().click()
  await expect(at(page, 'thread-light-clear')).toBeAttached()
  await framesDrawn(page, 8)
  await everyKeyIsClear(page, 'a phone, lighter cards, something acknowledged')
  await shot(page, 'watch-12-light-phone-clear')
  // A wide row: the names keep their places as the name of the card being read comes into the bar.
  await page.setViewportSize({ width: 2300, height: 950 })
  await framesDrawn(page, 8)
  const names = () => page.locator(`${RAIL} [data-testid="thread-watch-open"]:visible`).evaluateAll((all) => all.map((el) => [el.textContent, Math.round(el.getBoundingClientRect().x)]))
  const was = await names()
  expect(was.length, 'more than one name fits').toBeGreaterThan(1)
  await card(page, IDS[6]!).hover()
  // Step by step until a card's own name has left the top: one long turn of the wheel could stop between two cards, where none is being read.
  const where = at(page, 'thread-light-where')
  for (let i = 0; i < 60 && await where.getAttribute('data-on') === null; i++) { await page.mouse.wheel(0, 40); await framesDrawn(page, 4) }
  await expect(where).toHaveAttribute('data-on', '')
  await framesDrawn(page, 8)
  expect(await names()).toEqual(was)
  await everyKeyIsClear(page, 'a wide row, lighter cards, scrolled')
  await shot(page, 'watch-13-light-scrolled')
})

// By time, in a row 960 px wide or more, the switch of the two ways must not be drawn over "N need you", whatever is watched.
for (const light of [false, true]) test(`in every view, at every width, with none, three or many watched, no key of the bar covers another${light ? ', lighter cards' : ''}`, async ({ page, request }) => {
  await open(page, 2504, 'threads_sweep', ...(light ? ['threads_light_card'] : []))
  await page.getByTestId('org-rail').getByRole('button', { name: 'Full screen', exact: true }).click()
  const watch = async (ids: string[], on: boolean) => { for (const id of ids) expect((await request.patch(`/api/v1/tasks/${look!.lead}/threads/${id}`, { data: { watch: on } })).ok()).toBe(true) }
  await watch(IDS, true)
  for (const [n, off] of [[7, []], [3, IDS.slice(3)], [0, IDS.slice(0, 3)]] as const) {
    await watch([...off], false)
    for (const id of off) await expect(key(page, id)).toHaveCount(0)
    for (const view of ['list', 'tree', 'time']) {
      await page.setViewportSize({ width: 2504, height: 950 })
      await at(page, `org-threads-view-${view}`).click()
      for (const width of [2504, 1568, 1256, 1000, 700, 390]) {
        await page.setViewportSize({ width, height: 950 })
        await framesDrawn(page, 8)
        if (!light) await expect(at(page, 'thread-sweep-key')).toBeInViewport({ ratio: 0.9 })
        await everyKeyIsClear(page, `${n} watched, ${view}, ${width} px`)
        if (view === 'time' && (width === 1568 || width === 390)) await shot(page, `watch-11-time-${light ? 'light-' : ''}${n}-${width}`)
      }
    }
  }
})
