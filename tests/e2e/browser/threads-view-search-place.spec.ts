/**
 * The Threads view search leaves his list where it was (experiment threads_search;
 * web/src/components/org/useThreadsViewSearch.ts). On a list long enough to scroll, scrolled to its
 * middle, every card on screen before he opens the search stands at the same viewport y (within
 * 1 px) after he ends it, by each way it ends, in each view that draws it:
 *
 *   the pane     a task's Threads pane beside its chat
 *   Threads only a task's session page drawn as its Threads view
 *   the lead     a lead's Threads view on the Org page
 *
 * each at 1440 and 800 wide.
 *
 * The ways: Esc in the field (clears, then closes), the field's clear key (clears, then closes),
 * the magnifier pressed again, a hit opened and Results, All agents on and off. One Esc that
 * closes the search leaves the pane open (the pane's own Esc is the next press's).
 *
 * Real: server, tasks, threads, the page. Stubbed: the search answer's thread lane
 * (threads-view-search-helpers.ts), as the shared fixture runs with its index off.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { FLAGS, TEST_PORT, answered, call, removeMade, stubThreadLane, taskWithThreads, type Doc } from './threads-view-search-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WORD = `quincebloom${STAMP}`
// Stills of the first way (Esc) in each view, before opening and after it ended, when set.
const SHOTS = process.env.VIEWSEARCH_SHOTS ?? ''
const made: string[] = []
const docs: Doc[] = []
let release: RestoreServerFlags | undefined
let bed = { id: '', sid: '', title: `Raised bed ${STAMP}` }
let lead = ''

test.setTimeout(300_000)
// Each test stands alone (a failed one restarts the worker, and the next makes its own tasks).

const PLANTS = ['Thyme', 'Sage', 'Rosemary', 'Oregano', 'Chives', 'Parsley', 'Dill', 'Fennel', 'Basil', 'Lovage', 'Tarragon', 'Borage', 'Sorrel', 'Chervil', 'Hyssop', 'Savory']

async function plant(request: Parameters<typeof answered>[0], node: string): Promise<void> {
  for (const [i, name] of PLANTS.entries()) {
    const word = i % 3 === 1 ? ` A cutting of ${WORD} goes in beside it.` : ''
    await answered(request, docs, node, `${name} row`, `${name} wants a sunny row with gritty soil and little water.${word} Mulch it with gravel, not bark, and keep the path clear.`)
  }
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, FLAGS)
  bed = await taskWithThreads(request, bed.title, made)
  await plant(request, bed.id)
  const contact = await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: bed.title })
  lead = contact.task.id
  if (!made.includes(lead)) made.push(lead)
  await call(request, 'patch', `/api/tasks/${lead}`, { threads_on: true })
  await plant(request, lead)
})

test.afterAll(async ({ request }) => {
  await removeMade(request, made)
  await release?.(request)
})

/** One view's parts: what holds it, its scroller, and its search key. */
interface View { scope: Locator; scroller: Locator; key: Locator }

async function paneView(page: Page, width: number): Promise<View> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [bed.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${bed.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { scope: pane, scroller: pane.locator('.session-threads-body'), key: pane.getByTestId('threads-search-key') }
}

async function onlyView(page: Page, width: number): Promise<View> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [bed.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${bed.sid}"]`)
  const view = panel.getByTestId('threads-only-view')
  await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { scope: panel, scroller: view, key: panel.locator('.session-panel-header').first().getByTestId('threads-search-key') }
}

async function leadView(page: Page, width: number): Promise<View> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(bed.title)
  await page.locator(`[data-testid="org-channel"][data-key="project:${bed.title.trim().toLowerCase()}"]`).click()
  if ((await page.getByTestId('org-top-threads').getAttribute('aria-selected')) !== 'true') await page.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { scope: rail, scroller: rail.locator('.threads-search-host > .org-rail-body'), key: rail.getByTestId('threads-search-key') }
}

/** Where each card in the scroller's view stands on screen (viewport y, rounded). */
const cardsOnScreen = (scroller: Locator) => scroller.evaluate((el) => {
  const box = el.getBoundingClientRect()
  const out: Record<string, number> = {}
  for (const c of Array.from(el.querySelectorAll('[data-testid="org-thread"]'))) {
    const r = c.getBoundingClientRect()
    if (r.height > 0 && r.bottom > box.top && r.top < box.bottom) out[`${c.getAttribute('data-thread-id')}|${c.getAttribute('data-group') ?? ''}`] = Math.round(r.top)
  }
  return out
})

const yNow = (scroller: Locator, keys: string[]) => scroller.evaluate((el, ks) => ks.map((k) => {
  const [id, group] = k.split('|')
  const c = Array.from(el.querySelectorAll(`[data-testid="org-thread"][data-thread-id="${id}"]`)).find((x) => (x.getAttribute('data-group') ?? '') === group)
  return c ? Math.round(c.getBoundingClientRect().top) : null
}), keys)

const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))

type Ending = (v: View, page: Page) => Promise<void>

const field = (v: View) => v.scope.getByRole('searchbox', { name: 'Search threads' })
const hits = (v: View) => v.scope.getByTestId('threads-search-layer').locator('[data-thread-hit]')

async function typeWord(v: View): Promise<void> {
  await field(v).fill(WORD)
  await expect(hits(v).first()).toBeVisible({ timeout: 15_000 })
}

const ENDINGS: Record<string, Ending> = {
  'Esc in the field': async (v) => {
    await typeWord(v)
    await field(v).press('Escape')
    await expect(field(v)).toHaveValue('')
    await field(v).press('Escape')
  },
  'the clear key': async (v) => {
    await typeWord(v)
    await v.scope.getByTestId('threads-search-clear').click()
    await expect(field(v)).toHaveValue('')
    await v.scope.getByTestId('threads-search-clear').click()
  },
  'a hit and Results': async (v) => {
    await typeWord(v)
    await hits(v).nth(1).click()
    await expect(v.scope.getByTestId('threads-search-layer')).toHaveCount(0)
    await v.scope.getByTestId('threads-search-back').click()
    await expect(hits(v).first()).toBeVisible({ timeout: 15_000 })
    await field(v).press('Escape')
    await field(v).press('Escape')
  },
  'All agents on and off': async (v) => {
    await typeWord(v)
    const all = v.scope.getByTestId('threads-search-all')
    await all.click()
    await expect(all).toHaveAttribute('aria-pressed', 'true')
    await all.click()
    await expect(all).toHaveAttribute('aria-pressed', 'false')
    await expect(hits(v).first()).toBeVisible({ timeout: 15_000 })
    await field(v).press('Escape')
    await field(v).press('Escape')
  },
  'the magnifier again': async (v) => {
    await typeWord(v)
    await v.key.click()
  },
}

/** Scrolled to its middle, opened, ended `end`'s way: every card on screen stands where it stood. */
async function holdsItsPlace(page: Page, v: View, end: Ending, label: string): Promise<void> {
  const room = await v.scroller.evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(room, 'the list scrolls').toBeGreaterThan(200)
  await v.scroller.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await page.mouse.move(0, 0)
  // The cards drawn to their full height first (a new lead's cards gain their Acknowledge row a
  // moment after its list): what moves after this is the search's doing. Still for three reads.
  const reads: string[] = []
  await expect.poll(async () => { await frames(page); reads.push(JSON.stringify(await cardsOnScreen(v.scroller))); return reads.slice(-3).every((r) => r === reads.at(-1)) && reads.length >= 3 }, { timeout: 30_000, intervals: [500] }).toBe(true)
  const before = await cardsOnScreen(v.scroller)
  const shot = async (at: string) => {
    if (!SHOTS || !label.endsWith('Esc in the field')) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await v.scope.screenshot({ path: `${SHOTS}/${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${at}.png` })
  }
  await shot('1-before')
  const keys = Object.keys(before)
  expect(keys.length).toBeGreaterThan(1)
  await v.key.click()
  await expect(field(v)).toBeFocused()
  await end(v, page)
  const row = v.scope.getByTestId('threads-search-row')
  await expect.soft(row, 'the search closed').toHaveCount(0, { timeout: 3_000 })
  // Not closed (a failure said above): closed by Esc, so the next way starts from a closed field.
  if (await row.count()) { await field(v).fill(''); await field(v).press('Escape'); await expect(row).toHaveCount(0) }
  await frames(page)
  await page.mouse.move(0, 0)
  await frames(page)
  const after = await yNow(v.scroller, keys)
  await shot('2-after')
  const moved = keys.map((k, i) => (after[i] === null ? 9999 : Math.abs(after[i]! - before[k]!)))
  console.log(`place: ${label}: ${JSON.stringify(moved)}`)
  expect.soft(Math.max(...moved), `cards moved ${JSON.stringify(moved)}`).toBeLessThanOrEqual(1)
}

const VIEWS: Array<[string, (page: Page) => Promise<View>]> = [
  ['the pane at 1440', (page) => paneView(page, 1440)],
  ['the pane at 800', (page) => paneView(page, 800)],
  ['the lead at 1440', (page) => leadView(page, 1440)],
  ['the lead at 800', (page) => leadView(page, 800)],
]

for (const [name, open] of VIEWS) {
  test(`${name}: every way the search ends leaves the list where it was`, async ({ page }) => {
    await stubThreadLane(page, docs)
    const v = await open(page)
    for (const [way, end] of Object.entries(ENDINGS)) {
      await test.step(way, () => holdsItsPlace(page, v, end, `${name}, ${way}`))
    }
    // One Esc that closes the search leaves the pane (or the rail) open: its own Esc is the next one.
    await v.key.click()
    await field(v).press('Escape')
    await expect(v.scope.getByTestId('threads-search-row')).toHaveCount(0)
    await expect(v.scope).toBeVisible()
    await expect(v.scope.getByTestId('org-threads')).toBeVisible()
  })
}

for (const width of [1440, 800]) {
  test(`Threads only at ${width}: every way the search ends leaves the list where it was`, async ({ page, request }) => {
    await call(request, 'patch', `/api/tasks/${bed.id}`, { threads_only: true })
    try {
      await stubThreadLane(page, docs)
      const v = await onlyView(page, width)
      for (const [way, end] of Object.entries(ENDINGS)) {
        await test.step(way, () => holdsItsPlace(page, v, end, `Threads only at ${width}, ${way}`))
      }
    } finally {
      await call(request, 'patch', `/api/tasks/${bed.id}`, { threads_only: false })
    }
  })
}
