/**
 * The Threads view search leaves his list where it was (experiment threads_search;
 * web/src/components/org/useThreadsViewSearch.ts). On a list long enough to scroll, scrolled to its
 * middle, every card on screen before he searches stands at the same viewport y (within 1 px) after
 * he ends the search, by each way it ends, in each view that draws it:
 *
 *   the pane     a task's Threads pane beside its chat
 *   Threads only a task's session page drawn as its Threads view
 *   the lead     a lead's Threads view on the Org page
 *
 * each at 1440 and 800 wide, Threads only at 390 too. Off a phone (1440, 800) the field always
 * shows: a search starts with a click in it and ends when its words go. At 390 the key opens the
 * field and Esc on the empty field closes it.
 *
 * The ways: Esc in the field (clears; again, it leaves the field, or on a phone closes it), the
 * field's clear key, a found card's head pressed over the list, All agents on and off, and on a
 * phone the magnifier pressed again (with words it only puts the focus back in the field: the words
 * stay; cleared, it closes). In the lead's view and on Threads only at 1440, Esc with the pointer
 * resting on a card, read once every slide has ended (the list's keeper makes room under a resting
 * pointer and slides it away later). Esc on the empty field leaves the pane open (the pane's own
 * Esc is the next press's).
 *
 * His own scrolling while the field has the focus is never thrown away: scrolled far with no words
 * (or after the words were cleared), Esc leaves each card on screen where it stood, moved up only by
 * what opening the field moved the list down (nothing, where the field always shows).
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
import { PHONE } from './phone-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startNode } from './thread-reply-card-helpers'
import { CARDS_PAGE, FLAGS, TEST_PORT, answered, call, removeMade, showThreadsPane, stubThreadLane, taskWithThreads, type Doc } from './threads-view-search-helpers'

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
  await startNode(request, lead)
  await plant(request, lead)
})

test.afterAll(async ({ request }) => {
  await removeMade(request, made)
  await release?.(request)
})

/** One view's parts: what holds it, its scroller, and on a phone (the only layout with one) its search key. */
interface View { scope: Locator; scroller: Locator; key?: Locator }

async function paneView(page: Page, width: number): Promise<View> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, CARDS_PAGE)
  await seedColumns(page, [bed.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${bed.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const pane = await showThreadsPane(page, panel)
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { scope: pane, scroller: pane.locator('.session-threads-body') }
}

async function onlyView(page: Page, width: number): Promise<View> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, CARDS_PAGE)
  await seedColumns(page, [bed.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${bed.sid}"]`)
  const view = panel.getByTestId('threads-only-view')
  await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { scope: panel, scroller: view }
}

async function leadView(page: Page, width: number): Promise<View> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, CARDS_PAGE)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(bed.title)
  await page.locator(`[data-testid="org-channel"][data-key="project:${bed.title.trim().toLowerCase()}"]`).click()
  if ((await page.getByTestId('org-top-threads').getAttribute('aria-selected')) !== 'true') await page.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  // A lead's cards gain their Acknowledge key a moment after the list draws (read once on a loaded host
  // after the cards had stood still for three reads): every card holds it before anything is measured.
  // Since 2026-12-24 the lead's summaries are its session's own words, newer than his message: none says it is old.
  await expect.poll(() => rail.locator('[data-testid="org-thread"]').evaluateAll((cs) => cs.filter((c) => c.querySelector('[data-testid="org-thread-ack"]')).length), { timeout: 30_000 }).toBeGreaterThanOrEqual(PLANTS.length)
  await expect(rail.getByTestId('org-thread-summary-stale')).toHaveCount(0)
  return { scope: rail, scroller: rail.locator('.threads-search-host > .org-rail-body') }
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

/** Waits until the cards on screen stand still for three reads (a card growing, a slide ending). */
async function settled(page: Page, v: View): Promise<void> {
  const reads: string[] = []
  await expect.poll(async () => { await frames(page); reads.push(JSON.stringify(await cardsOnScreen(v.scroller))); return reads.slice(-3).every((r) => r === reads.at(-1)) && reads.length >= 3 }, { timeout: 30_000, intervals: [500] }).toBe(true)
}

/** The card in the middle of the scroller's view, a little below its top; with none whole in view (a card can be taller than the list), the middle of what shows of the one that shows most. */
const middleCard = (scroller: Locator) => scroller.evaluate((el) => {
  const box = el.getBoundingClientRect()
  const all = Array.from(el.querySelectorAll('[data-testid="org-thread"]')).map((c) => c.getBoundingClientRect()).filter((r) => r.height > 0)
  const seen = all.filter((r) => r.top >= box.top && r.bottom <= box.bottom)
  const whole = seen[Math.floor(seen.length / 2)]
  if (whole) return { x: whole.left + whole.width / 2, y: whole.top + Math.min(24, whole.height / 2) }
  const shown = (r: DOMRect) => Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top)
  const r = all.reduce((a, b) => (shown(b) > shown(a) ? b : a))
  if (!(shown(r) > 0)) throw new Error('no card of the list is in view')
  return { x: r.left + r.width / 2, y: (Math.max(r.top, box.top) + Math.min(r.bottom, box.bottom)) / 2 }
})

const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))

type Ending = (v: View, page: Page) => Promise<void>

const field = (v: View) => v.scope.getByRole('searchbox', { name: 'Search threads' })
/** The found threads: their cards in the layer over the list. */
const hits = (v: View) => v.scope.getByTestId('threads-search-layer').locator('[data-testid="org-thread"]')

/**
 * The search begins: on a phone the key opens the field; off it the field is always there and takes
 * the focus by a click (`keys`: from the keyboard, the pointer left where it rests).
 */
async function begin(v: View, page: Page, keys = false): Promise<void> {
  if (v.key) { if (keys) { await v.key.focus(); await page.keyboard.press('Enter') } else await v.key.click() }
  else if (keys) await field(v).focus()
  else await field(v).click()
  await expect(field(v)).toBeFocused()
}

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
    // A phone's clear key on the empty field closes it; off a phone the key went with the words.
    if (v.key) await v.scope.getByTestId('threads-search-clear').click()
    else await expect(v.scope.getByTestId('threads-search-clear')).toHaveCount(0)
  },
  'a found card pressed': async (v) => {
    await typeWord(v)
    // Its head opens its conversation in place, over the list: the list beneath is not touched.
    const head = hits(v).nth(1).getByTestId('org-thread-head')
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'true')
    await expect(hits(v).first()).toBeVisible()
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
}

/** A phone's own way: the magnifier pressed again. */
const MAGNIFIER_AGAIN: Ending = async (v) => {
  await typeWord(v)
  // With words it only puts the focus back in the field: one stray press never loses them.
  await v.key!.click()
  await expect(field(v)).toBeFocused()
  await expect(field(v)).toHaveValue(WORD)
  await expect(hits(v).first()).toBeVisible()
  await field(v).fill('')
  await v.key!.click()
}

/**
 * Scrolled to its middle, searched, ended `end`'s way: every card on screen stands where it stood.
 * `rest`: the pointer rests on a card in the middle of the list the whole time (the search begun
 * from the keyboard), and the cards are read once every slide has ended.
 */
async function holdsItsPlace(page: Page, v: View, end: Ending, label: string, rest = false): Promise<void> {
  // Every planted card drawn first: the list's box shows a moment before its cards (the lead's view
  // read 0 px of scroll room once, its 16 cards drawn a moment later).
  await expect.poll(() => v.scroller.evaluate((el) => Array.from(el.querySelectorAll('[data-testid="org-thread"]')).filter((c) => c.getBoundingClientRect().height > 0).length), { timeout: 30_000 }).toBeGreaterThanOrEqual(PLANTS.length)
  const room = await v.scroller.evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(room, 'the list scrolls').toBeGreaterThan(200)
  await v.scroller.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await page.mouse.move(0, 0)
  if (rest) { const spot = await middleCard(v.scroller); await page.mouse.move(spot.x, spot.y) }
  // The cards drawn to their full height first (a new lead's cards gain their Acknowledge row a
  // moment after its list): what moves after this is the search's doing. Still for three reads.
  await settled(page, v)
  const before = await cardsOnScreen(v.scroller)
  const shot = async (at: string) => {
    if (!SHOTS || !label.endsWith('Esc in the field')) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await v.scope.screenshot({ path: `${SHOTS}/${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${at}.png` })
  }
  await shot('1-before')
  const keys = Object.keys(before)
  expect(keys.length).toBeGreaterThan(1)
  await begin(v, page, rest)
  await end(v, page)
  await closed(v)
  await frames(page)
  if (rest) await settled(page, v)
  else { await page.mouse.move(0, 0); await frames(page) }
  const after = await yNow(v.scroller, keys)
  await shot('2-after')
  const moved = keys.map((k, i) => (after[i] === null ? 9999 : Math.abs(after[i]! - before[k]!)))
  console.log(`place: ${label}: ${JSON.stringify(moved)}`)
  expect.soft(Math.max(...moved), `cards moved ${JSON.stringify(moved)}`).toBeLessThanOrEqual(1)
}

/**
 * The search ended by the way under test: on a phone the field's row gone; off it the field empty,
 * still there, and nothing over the list. Else (a failure said) ended by Esc, so the next way starts
 * from no search.
 */
async function closed(v: View): Promise<void> {
  const row = v.scope.getByTestId('threads-search-row')
  const layer = v.scope.getByTestId('threads-search-layer')
  if (v.key) {
    await expect.soft(row, 'the search closed').toHaveCount(0, { timeout: 3_000 })
    if (await row.count()) { await field(v).fill(''); await field(v).press('Escape'); await expect(row).toHaveCount(0) }
    return
  }
  await expect.soft(field(v), 'the words gone').toHaveValue('', { timeout: 3_000 })
  await expect.soft(layer, 'the list back').toHaveCount(0, { timeout: 3_000 })
  await expect.soft(row, 'the field still there').toBeVisible()
  if (await layer.count()) { await field(v).fill(''); await expect(layer).toHaveCount(0) }
  await field(v).blur()
}

/**
 * Opened, scrolled far by him (after words typed and cleared when `typed`), then Esc: each card on
 * screen stands where it stood before Esc, moved up only by what opening the field moved it down.
 */
async function keepsHisScroll(page: Page, v: View, label: string, typed: boolean): Promise<void> {
  await v.scroller.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 4) })
  await page.mouse.move(0, 0)
  await settled(page, v)
  const shut = await cardsOnScreen(v.scroller)
  const probe = Object.keys(shut)[0]!
  await begin(v, page)
  await frames(page)
  const opening = (await yNow(v.scroller, [probe]))[0]! - shut[probe]!
  if (!v.key) expect.soft(opening, 'the field always shows: taking the focus moves nothing').toBe(0)
  if (typed) { await typeWord(v); await field(v).fill(''); await expect(hits(v)).toHaveCount(0) }
  await v.scroller.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * 3 / 4) })
  await page.mouse.move(0, 0)
  await settled(page, v)
  const before = await cardsOnScreen(v.scroller)
  const keys = Object.keys(before)
  expect(keys.length).toBeGreaterThan(1)
  await field(v).press('Escape')
  await closed(v)
  await frames(page)
  await settled(page, v)
  const after = await yNow(v.scroller, keys)
  const moved = keys.map((k, i) => (after[i] === null ? 9999 : Math.abs(after[i]! - (before[k]! - opening))))
  console.log(`place: ${label}: opening moved ${opening}, then ${JSON.stringify(moved)}`)
  expect.soft(Math.max(...moved), `cards moved ${JSON.stringify(moved)} beyond the field's row (${opening})`).toBeLessThanOrEqual(1)
}

/** Both ways his own scrolling meets Esc. */
async function keepsHisScrolls(page: Page, v: View, name: string): Promise<void> {
  await test.step('scrolled with no words, then Esc', () => keepsHisScroll(page, v, `${name}, scrolled with no words`, false))
  await test.step('words typed and cleared, scrolled, then Esc', () => keepsHisScroll(page, v, `${name}, scrolled after clearing`, true))
}

/** Esc with the pointer resting on a card in the middle of the list (QA's case). */
const restingEsc = (page: Page, v: View, name: string) =>
  test.step('Esc with the pointer resting on a card', () => holdsItsPlace(page, v, ENDINGS['Esc in the field']!, `${name}, Esc with the pointer resting`, true))

/** A card's place on screen as the pointer rests on it, and the drawn card just before it (above it in the list). */
const readAndAbove = (scroller: Locator, at: { x: number; y: number }) => scroller.evaluate((el, p) => {
  const cards = Array.from(el.querySelectorAll('[data-testid="org-thread"]')).filter((c) => c.getBoundingClientRect().height > 0)
  const read = document.elementFromPoint(p.x, p.y)?.closest('[data-testid="org-thread"]')
  const i = read ? cards.indexOf(read) : -1
  return i > 0 ? { i, y: Math.round(cards[i]!.getBoundingClientRect().top) } : null
}, at)

/**
 * 2026-12-11 review: opening the field told the list's keeper to let go where no scroll followed, so a
 * card growing above the card he reads moved it. With the field open and the pointer resting on a card,
 * a card above it grows by 60 px: the card he reads stays where it stands.
 */
async function holdsWithFieldOpen(page: Page, v: View, label: string): Promise<void> {
  await v.scroller.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await page.mouse.move(0, 0)
  const spot = await middleCard(v.scroller)
  await page.mouse.move(spot.x, spot.y)
  await settled(page, v)
  await begin(v, page, true)
  await settled(page, v)
  const read = await readAndAbove(v.scroller, spot)
  expect(read, 'the pointer rests on a card with one above it').not.toBeNull()
  await v.scroller.evaluate((el, i) => {
    const c = Array.from(el.querySelectorAll('[data-testid="org-thread"]')).filter((x) => x.getBoundingClientRect().height > 0)[i - 1] as HTMLElement
    c.style.minHeight = `${c.getBoundingClientRect().height + 60}px`
  }, read!.i)
  await settled(page, v)
  const now = await readAndAbove(v.scroller, spot)
  console.log(`place: ${label}: the read card moved ${now ? Math.abs(now.y - read!.y) : 'away'}`)
  expect.soft(now?.i, 'the pointer still rests on the card he reads').toBe(read!.i)
  expect.soft(now ? Math.abs(now.y - read!.y) : 9999, 'the card he reads stays while a card above it grows').toBeLessThanOrEqual(1)
  await v.scroller.evaluate((el) => { for (const c of Array.from(el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]'))) c.style.minHeight = '' })
  await field(v).press('Escape')
  await closed(v)
  await page.mouse.move(0, 0)
  await frames(page)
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
    await keepsHisScrolls(page, v, name)
    if (name === 'the lead at 1440') await restingEsc(page, v, name)
    if (name.startsWith('the pane')) await test.step('a card above the card he reads grows with the field open', () => holdsWithFieldOpen(page, v, `${name}, a card grows with the field open`))
    // Esc on the empty field only leaves it: the field stays, and the pane (or the rail) stays open
    // (its own Esc is the next one).
    await begin(v, page)
    await field(v).press('Escape')
    await expect(field(v)).not.toBeFocused()
    await expect(v.scope.getByTestId('threads-search-row')).toBeVisible()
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
      await keepsHisScrolls(page, v, `Threads only at ${width}`)
      if (width === 1440) await restingEsc(page, v, `Threads only at ${width}`)
    } finally {
      await call(request, 'patch', `/api/tasks/${bed.id}`, { threads_only: false })
    }
  })
}

test.describe('Threads only at 390', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent, deviceScaleFactor: PHONE.deviceScaleFactor })

  test('every way the search ends leaves the list where it was', async ({ page, request }) => {
    await call(request, 'patch', `/api/tasks/${bed.id}`, { threads_only: true })
    try {
      await stubThreadLane(page, docs)
      await isolateUiPrefs(page)
      await pinPageFlags(page, CARDS_PAGE)
      await loadHome(page)
      const row = page.getByRole('button', { name: new RegExp(`^${bed.title}`) }).first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await row.click()
      const view = page.getByTestId('threads-only-view')
      await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
      // On a phone the key sits in the top bar, before its menu.
      const v: View = { scope: page.locator('body'), scroller: view, key: page.locator('.phone-topbar').getByTestId('threads-search-key') }
      await expect(v.key!).toBeVisible({ timeout: 15_000 })
      for (const [way, end] of Object.entries({ ...ENDINGS, 'the magnifier again': MAGNIFIER_AGAIN })) {
        await test.step(way, () => holdsItsPlace(page, v, end, `Threads only at 390, ${way}`))
      }
      await keepsHisScrolls(page, v, 'Threads only at 390')
    } finally {
      await call(request, 'patch', `/api/tasks/${bed.id}`, { threads_only: false })
    }
  })
})
