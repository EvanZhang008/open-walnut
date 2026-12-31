/**
 * The Threads of the CEO and of a VP chosen by place (experiment threads_by_place; ThreadPlaces.tsx): the column at the
 * left of the threads in a wide pane, one Filter key with the same list in a narrow one and on a phone.
 *
 * Made-up projects, two VPs; every thread is of a task below. PLACES_SHOTS=<dir> keeps the stills.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, RAIL, cardSel, preparePage } from './thread-leave-stay-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SHOTS = process.env.PLACES_SHOTS ?? ''
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...PROD, 'threads_compact', 'threads_organize', 'threads_cards_tree', 'threads_time_view', 'threads_sweep', 'threads_watch_bar', 'threads_keys_below', 'threads_card_view', 'threads_by_place']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true, threads_pop_up: true, threads_by_place: true }

const name = (p: string) => `${p} ${STAMP}`
/** A VP's own project first, then the ones under it; the threads of each project's one task. */
const ORG: Record<string, Record<string, string[]>> = {
  Garden: {
    Garden: ['Which seeds to order for the spring beds'],
    Kitchen: ['Which oven to keep: the gas one bakes evenly, the electric one is cheaper to run', 'Is the tap still dripping'],
    Orchard: ['When to prune the plum trees'],
  },
  House: { House: ['Which paint for the hall'], Roof: ['Slate or tile for the north side of the roof', 'Is the gutter clear'] },
}
const made: string[] = []
const threadId: Record<string, string> = {}
const leadOf: Record<string, string> = {}
const SHELF = 'Is the kitchen shelf up'
let release: RestoreServerFlags | undefined

test.setTimeout(420_000)

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  let n = 0
  for (const [vp, projects] of Object.entries(ORG)) {
    for (const [project, titles] of Object.entries(projects)) {
      const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${project} work ${STAMP}`, project: name(project), source: 'local' })).task.id
      made.push(task)
      await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
      const threads = titles.map((title) => {
        const min = 40 + 10 * ++n
        const id = (threadId[title] = `th-0b${n.toString(16).padStart(2, '0')}`.padEnd(15, '0'))
        return {
          id, title, titled: true, state: 'needs', createdAt: ago(min + 600), updatedAt: ago(min),
          messages: [{ id: `tm-0b00${n.toString(16).padStart(6, '0')}`, at: ago(min + 2), text: title, via: 'chat', readsNothing: true, answer: { text: `Here is what was found about it: ${title.toLowerCase()}. Two ways are open and both can be undone later.`, at: ago(min), part: true } }],
        }
      })
      fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, storedThreads({ version: 1, taskId: task, threads }))
      const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: name(project) })).task.id
      made.push(lead)
      leadOf[project] = lead
      if (project !== vp) await send(request, 'post', '/api/v1/org/vp', { project: name(project), vp: name(vp) })
      // One of the VP's own, answered and unread: it only wants reading. It names the kitchen's task.
      if (project === 'Kitchen') {
        const at = ago(12)
        fs.writeFileSync(`${walnutHome}/org/threads/${leadOf.Garden}.json`, storedThreads({ version: 1, taskId: leadOf.Garden!, threads: [{
          id: (threadId[SHELF] = 'th-0bff00000000'), title: SHELF, titled: true, state: 'answered', tasks: [task], createdAt: ago(400), updatedAt: at,
          messages: [{ id: 'tm-0b00ffffff', at: ago(14), text: SHELF, via: 'chat', readsNothing: true, answer: { text: 'The shelf is up, level and holds 40 kg.', at, part: true } }],
        }] }))
      }
    }
  }
  await send(request, 'post', '/api/v1/org/main', {})
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made) await removeTask(request, id)
})

const shot = async (page: Page, file: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${file}.png` }) }
const card = (page: Page, title: string) => page.locator(cardSel(threadId[title]!))
// A popover he closed fades out as a copy (utils/overlay-exit.ts): its rows are no rows to press.
const place = (page: Page, label: string) => page.locator('[data-testid="thread-place"]:not([data-overlay-exit] *)').filter({ has: page.locator('.thread-place-label', { hasText: label }) })
const openMenu = (page: Page) => page.locator('[data-testid="thread-places-menu"]:not([data-overlay-exit])')
const KITCHEN_CARD = ORG.Garden!.Kitchen![0]!, PLUM = ORG.Garden!.Orchard![0]!, SLATE = ORG.House!.Roof![0]!

async function openCeo(page: Page): Promise<void> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await page.getByTestId('org-channel-main').click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(RAIL).getByTestId('org-thread-groups')).toBeVisible({ timeout: 90_000 })
  await expect(card(page, KITCHEN_CARD)).toBeVisible({ timeout: 90_000 })
  await framesDrawn(page, 20)
}
const wide = async (page: Page) => { await page.getByTestId('org-rail-fullscreen').click(); await expect(page.getByTestId('thread-places-column')).toBeVisible() }

test('the CEO in a wide pane: a column of VPs; one opens to its projects; a pick, a hidden project and both after a reload', async ({ page }) => {
  await preparePage(page, { width: 1680, height: 980, theme: 'light' }, FLAGS)
  await openCeo(page)
  await expect(page.getByTestId('thread-places-key')).toBeVisible()
  await shot(page, 'ceo-0-rail')
  await wide(page)
  await shot(page, 'ceo-1-rest')
  const column = page.getByTestId('thread-places-column')
  await expect(column).toBeVisible()
  // Closed at first: the VPs alone.
  await expect(place(page, name('Garden'))).toHaveCount(1)
  await expect(place(page, name('Kitchen'))).toHaveCount(0)
  await place(page, name('Garden')).getByTestId('thread-place-name').click()
  await expect(card(page, SLATE)).toHaveCount(0)
  await expect(card(page, KITCHEN_CARD)).toBeVisible()
  await shot(page, 'ceo-2-vp')
  await place(page, name('Kitchen')).getByTestId('thread-place-name').click()
  await expect(card(page, PLUM)).toHaveCount(0)
  await expect(card(page, KITCHEN_CARD)).toBeVisible()
  await shot(page, 'ceo-3-project')
  await page.reload()
  await expect(card(page, KITCHEN_CARD)).toBeVisible({ timeout: 90_000 })
  if (!(await column.isVisible())) await wide(page)
  await expect(card(page, PLUM)).toHaveCount(0)
  // Everything again, but for a project he does not want to see.
  await page.getByTestId('thread-place-all').click()
  await expect(card(page, SLATE)).toBeVisible()
  await page.getByTestId('thread-places-ticks').click()
  await place(page, name('Kitchen')).locator('label').click()
  await expect(card(page, KITCHEN_CARD)).toHaveCount(0)
  await expect(card(page, PLUM)).toBeVisible()
  await shot(page, 'ceo-4-ticks')
  await page.getByTestId('thread-places-ticks').click()
  await expect(place(page, name('Kitchen'))).toHaveCount(0)
  await expect(page.getByTestId('thread-places-foot')).toContainText('2 threads hidden by you')
  await page.getByTestId('thread-places-show-hidden').click()
  await expect(card(page, KITCHEN_CARD)).toBeVisible()
  // Everything hidden: nothing of his reads as seen.
  await page.getByTestId('thread-places-ticks').click()
  for (const vp of ['Garden', 'House']) await place(page, `${name(vp)} VP`).locator('label').click()
  await expect(page.locator(RAIL).getByTestId('thread-sweep-said')).toHaveText(/^0 of \d+ need you$/)
  await shot(page, 'ceo-6-all-hidden')
  await page.getByTestId('thread-places-ticks').click()
  await page.getByTestId('thread-places-show-hidden').click()
  await expect(card(page, KITCHEN_CARD)).toBeVisible()
  // The line he reads stands still as the column goes and comes, wherever the middle of the pane falls: the letter there, not its box.
  for (const share of [0.1, 0.25, 0.33, 0.4, 0.5, 0.58, 0.66, 0.75, 0.83, 0.9]) {
    await page.locator(RAIL).evaluate((el, f) => { const box = el.closest('[data-testid="org-rail"]') ?? el; const s = [box, ...Array.from(box.querySelectorAll('*'))].find((b) => b.scrollHeight > b.clientHeight + 40 && getComputedStyle(b).overflowY !== 'visible')!; s.scrollTop = (s.scrollHeight - s.clientHeight) * f; s.setAttribute('data-test-pane', '') }, share)
    await framesDrawn(page, 30)
    const letter = await page.evaluateHandle(() => {
      const at = document.querySelector('.org-thread')!.getBoundingClientRect(), pane = document.querySelector('[data-test-pane]')!.getBoundingClientRect()
      for (let down = 0; Math.abs(down) <= 160; down = down > 0 ? -down : 8 - down) {
        const r = document.caretRangeFromPoint(at.left + at.width / 3, (Math.max(pane.top, 0) + Math.min(pane.bottom, innerHeight)) / 2 + down)
        // A card's head and foot stick to the list's edges: they stand still whatever happens to the words.
        let stuck = false
        for (let p = r?.startContainer.parentElement ?? null; p; p = p.parentElement) if (getComputedStyle(p).position === 'sticky') stuck = true
        if (stuck) continue
        if (r && r.startContainer.nodeType === Node.TEXT_NODE && (r.startContainer.textContent ?? '').trim()) { r.setEnd(r.startContainer, Math.min(r.startOffset + 1, r.startContainer.textContent!.length)); return r }
      }
      return null
    })
    const letterY = () => letter.evaluate((r) => (r ? (r as Range).getBoundingClientRect().top : NaN))
    const y = await letterY()
    if (Number.isNaN(y)) continue
    await page.getByTestId('thread-places-away').click()
    await framesDrawn(page, 60)
    expect(Math.abs((await letterY()) - y), `as the column goes, ${share} down`).toBeLessThan(1.5)
    await page.getByTestId('thread-places-key').click()
    await page.getByTestId('thread-places-column-on').click()
    await framesDrawn(page, 60)
    expect(Math.abs((await letterY()) - y), `as it comes back, ${share} down`).toBeLessThan(1.5)
  }
  // The column put away: the key stands in the bar, with the same list.
  await page.getByTestId('thread-places-away').click()
  await expect(column).toHaveCount(0)
  await page.getByTestId('thread-places-key').click()
  await expect(openMenu(page)).toBeVisible()
  await shot(page, 'ceo-5-key')
  await page.getByTestId('thread-places-column-on').click()
  await expect(column).toBeVisible()
})

test('a press on a place chooses in every view of the list', async ({ page }) => {
  page.setDefaultTimeout(30_000)
  await preparePage(page, { width: 1680, height: 980, theme: 'light' }, FLAGS)
  await openCeo(page)
  await wide(page)
  const list = page.locator(RAIL)
  const says = (title: string) => list.getByText(title.slice(0, 40)).filter({ visible: true })
  const view = async (id: string) => { await list.getByTestId(`org-threads-view-${id}`).click(); await framesDrawn(page, 20) }
  for (const [at, go] of [
    ['tree', () => view('tree')],
    ['time', () => view('time')],
    ['conversation', async () => { await list.getByTestId('org-threads-time-conversation').first().click(); await framesDrawn(page, 20) }],
    ['card', () => view('card')],
  ] as const) {
    await go()
    await place(page, name('House')).getByTestId('thread-place-name').first().click()
    await expect(says(SLATE).or(says(ORG.House!.House![0]!)).first(), `${at}: the chosen VP's threads`).toBeVisible()
    await expect(says(KITCHEN_CARD), `${at}: no thread from elsewhere`).toHaveCount(0)
    await shot(page, `view-${at}`)
    await page.getByTestId('thread-place-all').click()
    if (at !== 'card') await expect(says(KITCHEN_CARD).first(), `${at}: everything again`).toBeVisible()
  }
})

/** The popover stands where it opened while the key above it says a longer and a shorter name. */
async function stillAsItIsPressed(page: Page, width: number): Promise<void> {
  await page.getByTestId('thread-places-key').click()
  const menu = openMenu(page)
  const at = async () => { const b = (await menu.boundingBox())!; return [b.x, b.y] as const }
  let was: readonly [number, number] = [-1, -1]
  await expect.poll(async () => { const before = was; was = await at(); return Math.hypot(was[0] - before[0], was[1] - before[1]) < 0.1 }, { timeout: 10_000 }).toBe(true)
  for (const p of [`${name('Garden')} VP`, `${name('House')} VP`]) {
    await place(page, p).getByTestId('thread-place-name').click()
    await expect(page.getByTestId('thread-places-key')).toContainText(p)
    const now = await at()
    expect(now.map((v, i) => Math.round(v - was[i]!)), `the popover at ${width}, ${p} pressed`).toEqual([0, 0])
    if (p.includes('Garden')) await shot(page, `narrow-${width}`)
  }
  await page.keyboard.press('Escape')
  await page.getByTestId('thread-places-clear').click()
}

for (const theme of ['light', 'dark'] as const) {
  test(`the CEO on a phone (${theme}): one Filter key, its list, the pick named on it`, async ({ page }) => {
    await preparePage(page, { width: 1256, height: 775, theme }, FLAGS)
    await openCeo(page)
    await expect(page.getByTestId('thread-places-column')).toHaveCount(0)
    await shot(page, `mid-1-${theme}`)
    // The side pane as it opens: a long name leaves the key that clears it under his pointer.
    for (const width of [862, 960, 1100, 1256]) {
      await page.setViewportSize({ width, height: 775 })
      await stillAsItIsPressed(page, width)
    }
    // A new size of the window with the popover open: it hangs under the key where the bar put it.
    await page.setViewportSize({ width: 960, height: 820 })
    await page.getByTestId('thread-places-key').click()
    await page.setViewportSize({ width: 1070, height: 820 })
    await framesDrawn(page, 40)
    const [keyBox, menuBox] = [await page.getByTestId('thread-places-key').boundingBox(), await openMenu(page).boundingBox()]
    expect(menuBox!.y, 'the popover covers no part of its key').toBeGreaterThanOrEqual(keyBox!.y + keyBox!.height - 0.5)
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1256, height: 775 })
    await page.getByTestId('thread-places-key').click()
    await place(page, `${name('Garden')} VP`).getByTestId('thread-place-name').click()
    await place(page, name('Orchard')).getByTestId('thread-place-name').click()
    await page.keyboard.press('Escape')
    await shot(page, `mid-2-${theme}`)
    await page.getByTestId('thread-places-clear').click({ timeout: 10_000 })
    await expect(page.getByTestId('thread-places-key')).toHaveText('Filter')
    await page.setViewportSize({ width: 390, height: 844 })
    const key = page.getByTestId('thread-places-key')
    await expect(key).toBeVisible()
    await shot(page, `phone-1-${theme}`)
    // The bar's keys stay inside the screen.
    const keys = (await page.getByTestId('thread-list-bar-keys').boundingBox())!
    expect(keys.x).toBeGreaterThanOrEqual(0)
    expect(keys.x + keys.width).toBeLessThanOrEqual(390)
    await key.click()
    await expect(openMenu(page)).toBeVisible()
    const menuX = async () => (await openMenu(page).boundingBox())!.x
    // Its opening motion is over: it stands still.
    let at = -1
    await expect.poll(async () => { const was = at; at = await menuX(); return Math.abs(at - was) < 0.1 }, { timeout: 10_000 }).toBe(true)
    const before = at
    await place(page, `${name('House')} VP`).getByTestId('thread-place-name').click()
    expect(Math.abs((await menuX()) - before), 'the popover stays under the pointer when the key says a longer name').toBeLessThan(1)
    expect((await place(page, name('Roof')).getByTestId('thread-place-name').boundingBox())!.height, 'a finger high').toBeGreaterThanOrEqual(44)
    await shot(page, `phone-2-${theme}`)
    await page.getByTestId('thread-places-close').click()
    await expect(key).toContainText('House')
    // What the rest of the list holds is said beside the count, and the name whole.
    await expect(page.locator(RAIL).getByTestId('thread-sweep-key')).toContainText(/3 of \d+ need you/)
    await expect(page.locator('.thread-sweep-where')).toHaveText(`in ${name('House')} VP`)
    await expect(card(page, SLATE)).toBeVisible()
    await expect(card(page, KITCHEN_CARD)).toHaveCount(0)
    await shot(page, `phone-3-${theme}`)
    await page.reload()
    await expect(card(page, SLATE)).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('thread-places-clear').click()
    await expect(key).toHaveText('Filter')
    await expect(card(page, KITCHEN_CARD)).toHaveCount(1)
    // The whole list from its start, not from the card he was at.
    await expect(card(page, ORG.Garden!.Garden![0]!)).toBeInViewport({ timeout: 10_000 })
  })
}

test('a VP chooses a project directly, and what he decides apart from what he reads', async ({ page }) => {
  await preparePage(page, { width: 1680, height: 980, theme: 'light' }, FLAGS)
  await openCeo(page)
  await page.locator(`[data-testid="org-channel"][data-key="project:${name('Garden').toLowerCase()}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', `project:${name('Garden').toLowerCase()}`)
  await expect(card(page, PLUM)).toBeVisible({ timeout: 90_000 })
  if (!(await page.getByTestId('thread-places-column').isVisible())) await wide(page)
  await framesDrawn(page, 20)
  await shot(page, 'vp-1-rest')
  await place(page, name('Orchard')).getByTestId('thread-place-name').click()
  await expect(card(page, PLUM)).toBeVisible()
  await expect(card(page, KITCHEN_CARD)).toHaveCount(0)
  await page.getByTestId('thread-place-all').click()
  await page.getByTestId('thread-place-read').click()
  await expect(card(page, SHELF)).toBeVisible()
  await expect(card(page, KITCHEN_CARD)).toHaveCount(0)
  await shot(page, 'vp-2-read')
})
