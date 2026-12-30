/**
 * Search inside an agent's Threads view (experiment threads_search; web/src/components/org/
 * ThreadsViewSearch.tsx). A task keeps 12 threads, 3 of them holding this run's word, and another
 * task keeps a thread with the same word.
 *
 *  1. Off a phone the field is always there under the pane's bar, one line, with no key and without
 *     the focus; typing asks for this agent's threads alone (`within=`) and shows only its matching
 *     ones as their real thread cards, in the answer's order (the stub's rank, which is neither the
 *     order they were made in nor their request numbers'), the searched word marked on each card;
 *     the bar stays put and the list is not drawn again across keystrokes (its draw counter proved
 *     alive in the same test).
 *  2. A found card looks as the same card in the list does, and its controls work: Acknowledge
 *     changes the thread, Follow up sends under it. Clearing the words gives the list back with its
 *     cards where they stood; Esc on the empty field only leaves it.
 *  3. All agents on: the other agent's hit is a row under "Other agents" (no `within=`), the count
 *     says how many are theirs, and the row opens that agent's thread, by Tab and Space too.
 *  4. No hits: the empty state with the words and Clear search. A failed request: Retry.
 *  5. Threads only mode (experiment threads_modes) and a lead's Threads on the Org page: the field
 *     is there with no press, without the focus, the list under it.
 *  6. At 390 wide the key opens the field, which takes the bar's row, and the first found card is in
 *     view. Threads only there: the key sits in the phone's top bar before its menu.
 *
 * Real: server, tasks, sessions, threads, the page, the opener. Stubbed: the thread lane of the search
 * answer, as the shared fixture runs with its index off (WALNUT_DISABLE_SEARCH): the stub answers
 * with the real threads' ids in the route's own shape and applies `within` as the server does (the
 * route and its scope are tests/e2e/thread-search-within.test.ts).
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { CARDS_PAGE, FLAGS, TEST_PORT, answered, call, cardsOnScreen, fieldOf, found, foundIds, layerOf, openPane, panelOf, ranked, removeMade, stubThreadLane as stubLane, taskWithThreads, type Doc, type Lane } from './threads-view-search-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { cssColorToRgba } from './css-color'
import { PHONE } from './phone-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startNode } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// A made-up word only this run's replies hold.
const WORD = `sorrelmint${STAMP}`
const SHOTS = process.env.VIEWSEARCH_SHOTS ?? ''
const made: string[] = []
let release: RestoreServerFlags | undefined

const docs: Doc[] = []
let herbs = { id: '', sid: '', title: `Herb spiral ${STAMP}` }
let pond = { id: '', sid: '', title: `Pond edge ${STAMP}` }
// The lead of the first task's project: its Threads on the Org page.
let lead = ''

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, FLAGS)
  herbs = await taskWithThreads(request, herbs.title, made)
  pond = await taskWithThreads(request, pond.title, made)
  const beds = ['Thyme', 'Sage', 'Rosemary', 'Oregano', 'Chives', 'Parsley', 'Dill', 'Fennel', 'Basil', 'Lovage', 'Tarragon', 'Borage']
  for (const [i, bed] of beds.entries()) {
    const word = i % 4 === 1 ? ` A cutting of ${WORD} goes in beside it.` : ''
    await answered(request, docs, herbs.id, `${bed} corner`, `${bed} wants a sunny corner with gritty soil and little water.${word} Mulch it with gravel, not bark.`)
  }
  await answered(request, docs, pond.id, 'Marginal shelf', `The marginal shelf takes ${WORD} in a basket, with water mint beside it.`)
  const contact = await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: herbs.title })
  lead = contact.task.id
  if (!made.includes(lead)) made.push(lead)
  await call(request, 'patch', `/api/tasks/${lead}`, { threads_on: true })
  await startNode(request, lead)
  await answered(request, docs, lead, 'Compost bay', `The compost bay takes the trimmings of ${WORD} once they dry.`)
  await answered(request, docs, lead, 'Water butt', 'The water butt sits under the shed gutter.')
})

test.afterAll(async ({ request }) => {
  await removeMade(request, made)
  await release?.(request)
})

const stubThreadLane = (page: Page, lane: Lane = {}) => stubLane(page, docs, lane)

async function still(target: Locator, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function lightAndDark(page: Page, target: Locator, name: string): Promise<void> {
  await still(target, `${name}-light`)
  await page.emulateMedia({ colorScheme: 'dark' })
  await still(target, `${name}-dark`)
  await page.emulateMedia({ colorScheme: 'light' })
}

const box = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: Math.round(b.x), y: Math.round(b.y), h: Math.round(b.height) } }
/** This agent's threads holding the word, in the stub's rank order (`all`: ranked among every agent's, All agents on). */
const herbHits = (all = false) => ranked(docs.filter((d) => d.reply.includes(WORD) && (all || d.node === herbs.id))).filter((d) => d.node === herbs.id).map((d) => d.threadId)

/** What a card looks like and where it stands across its scroller: the box it fills, less the scroller's own scrollbar. */
const lookOf = (card: Locator) => card.evaluate((el) => {
  const s = getComputedStyle(el)
  const list = getComputedStyle(el.parentElement!)
  let scroller: HTMLElement | null = el.parentElement
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
  const r = el.getBoundingClientRect()
  const title = getComputedStyle(el.querySelector('[data-testid="org-thread-title"]')!)
  return {
    style: {
      font: `${s.fontFamily} ${s.fontSize} ${s.lineHeight}`, color: s.color, background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
      radius: s.borderTopLeftRadius, padding: s.padding, shadow: s.boxShadow, title: `${title.fontFamily} ${title.fontSize} ${title.fontWeight} ${title.color}`,
      gap: list.rowGap,
    },
    x: Math.round(r.left),
    // The room the card fills, the scroller's scrollbar put back (one list scrolls, the other may not).
    width: Math.round(r.width + (scroller ? scroller.offsetWidth - scroller.clientWidth : 0)),
  }
})

/** The field is there with no press, one line, and the page's focus is not in it. */
async function fieldIsThere(scope: Locator): Promise<Locator> {
  const field = fieldOf(scope)
  await expect(field).toBeVisible({ timeout: 15_000 })
  await expect(field).not.toBeFocused()
  await expect(field).toHaveValue('')
  await expect(scope.getByTestId('threads-search-key')).toHaveCount(0)
  // One line: the hits' head line (the count, All agents) comes with the words.
  await expect(scope.getByTestId('threads-search-head')).toHaveCount(0)
  return field
}

test('the pane keeps its field, shows the found threads as their cards in rank order, and gives the list back', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const withins = await stubThreadLane(page)
  const pane = await openPane(page, herbs.sid)
  const bar = pane.locator('.session-threads-bar')
  const field = await fieldIsThere(pane)
  // The field under the bar, the list under the field.
  const scroller = pane.locator('.session-threads-body')
  const rowBox = (await pane.getByTestId('threads-search-row').boundingBox())!
  const barAt = (await bar.boundingBox())!
  expect(rowBox.y).toBeGreaterThanOrEqual(barAt.y + barAt.height - 1)
  expect((await scroller.boundingBox())!.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1)
  await lightAndDark(page, pane, 'field-always')

  // The list scrolled down a little: the place he comes back to.
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 30_000 }).toBeGreaterThan(240)
  await scroller.evaluate((el) => { el.scrollTop = 240 })
  await page.mouse.move(0, 0)
  await expect.poll(async () => { const a = JSON.stringify(await cardsOnScreen(scroller)); await page.waitForTimeout(300); return a === JSON.stringify(await cardsOnScreen(scroller)) }, { timeout: 30_000 }).toBe(true)
  const before = await cardsOnScreen(scroller)
  expect(Object.keys(before).length).toBeGreaterThan(1)

  // Typing draws the field's row, never the list: eight keystrokes, no draw of OrgThreads (a second
  // go when the list's own minute tick fell in the first).
  const barBox = await box(bar)
  let drew = -1
  for (let go = 0; go < 2 && drew !== 0; go++) {
    await field.fill('')
    await page.evaluate(() => { (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts = {} })
    await field.click()
    for (const ch of WORD.slice(0, 8)) {
      await field.press(ch)
      expect(await box(bar)).toEqual(barBox)
    }
    drew = await page.evaluate(() => (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts.OrgThreads ?? 0)
  }
  expect(drew, 'OrgThreads drawn while typing 8 characters').toBe(0)

  await field.fill(WORD)
  // The found threads as their real cards, in the answer's order, and no row for a thread this view lists.
  await expect.poll(() => foundIds(pane), { timeout: 15_000 }).toEqual(herbHits())
  await expect(layerOf(pane).locator('.thread-search-row')).toHaveCount(0)
  expect(await box(bar)).toEqual(barBox)
  expect(withins.at(-1)).toBe(herbs.id)
  // The rank is its own order: not the order the threads were made in, nor that backwards.
  const madeOrder = docs.filter((d) => d.node === herbs.id && d.reply.includes(WORD)).map((d) => d.threadId)
  expect(herbHits()).not.toEqual(madeOrder)
  expect(herbHits()).not.toEqual([...madeOrder].reverse())
  // Each card shows the word in its own text, so the word is marked there and no line says why it
  // matched (the line and the marks: threads-view-search-found.spec.ts). No request number anywhere.
  await expect(layerOf(pane).locator('[data-testid="threads-found-hit"]')).toHaveCount(herbHits().length)
  await expect(layerOf(pane).getByTestId('threads-found-why')).toHaveCount(0)
  await expect(layerOf(pane).getByTestId('threads-found-list')).not.toContainText(/#\d/)
  // The count says what it counts, in Home's words, on the hits' head line under the field.
  await expect(pane.getByTestId('threads-search-count')).toHaveText(`${herbHits().length} threads`)
  const fieldBox = await box(field)
  expect((await box(pane.getByTestId('threads-search-head'))).y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.h - 1)
  await lightAndDark(page, pane, 'found-1440')

  // A found card looks as the same thread's card in the list does, and fills the same room.
  const sample = herbHits()[1]!
  const inLayer = layerOf(pane).locator(`[data-testid="org-thread"][data-thread-id="${sample}"]`)
  const inList = scroller.locator(`[data-testid="org-thread"][data-thread-id="${sample}"]:not([data-copy])`)
  expect(await lookOf(inLayer)).toEqual(await lookOf(inList))

  // Cleared: the list as it was, each card where it stood (within 1 px), the field still there.
  await pane.getByTestId('threads-search-clear').click()
  await expect(layerOf(pane)).toHaveCount(0)
  await expect(pane.getByTestId('threads-search-head')).toHaveCount(0)
  await page.mouse.move(0, 0)
  await expect.poll(async () => {
    const after = await cardsOnScreen(scroller)
    return Math.max(...Object.keys(before).map((id) => (after[id] === undefined ? 9999 : Math.abs(after[id]! - before[id]!))))
  }, { timeout: 10_000 }).toBeLessThanOrEqual(1)

  // Searched again: every control on a found card works there.
  await field.fill(WORD)
  await expect.poll(() => foundIds(pane), { timeout: 15_000 }).toEqual(herbHits())
  // Follow up on a found card sends under that thread.
  const words = `Add ${STAMP} grit to the mix`
  await inLayer.getByTestId('org-thread-follow-input').fill(words)
  await inLayer.getByTestId('org-thread-follow-send').click()
  const threadNow = async (id: string) => JSON.stringify((await (await request.get(`/api/v1/tasks/${herbs.id}/threads/${id}`)).json()).thread)
  await expect.poll(() => threadNow(sample), { timeout: 30_000 }).toContain(words)

  // Acknowledge on a found card changes that thread.
  const acked = herbHits()[0]!
  const ackCard = layerOf(pane).locator(`[data-testid="org-thread"][data-thread-id="${acked}"]`)
  const was = await threadNow(acked)
  await ackCard.getByTestId('org-thread-ack').click()
  await expect.poll(() => threadNow(acked), { timeout: 30_000 }).not.toBe(was)
  await still(pane, 'found-after-ack')
  // The draw counter that read 0 while he typed is alive: his Follow up and his Acknowledge changed
  // the threads, which draws the list.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts.OrgThreads ?? 0), { timeout: 15_000 }).toBeGreaterThan(0)

  // Esc with words clears them; Esc on the empty field only leaves it.
  await field.press('Escape')
  await expect(field).toHaveValue('')
  await expect(layerOf(pane)).toHaveCount(0)
  await expect(field).toBeFocused()
  await field.press('Escape')
  await expect(field).not.toBeFocused()
  await expect(pane.getByTestId('threads-search-row')).toBeVisible()
  await expect(pane).toBeVisible()
  expect(errors).toEqual([])
})

test('All agents puts the other agent\'s thread in a row under Other agents and opens it there; no hits and a failure say so', async ({ page }) => {
  const lane: { fail?: boolean } = {}
  const withins = await stubThreadLane(page, lane)
  const pane = await openPane(page, herbs.sid, 800)
  const field = await fieldIsThere(pane)
  await field.fill(WORD)
  await expect(found(pane)).toHaveCount(herbHits().length, { timeout: 15_000 })
  await lightAndDark(page, pane, 'found-800')

  const all = pane.getByTestId('threads-search-all')
  await expect(all).toHaveAttribute('aria-pressed', 'false')
  // The family's on/off key, as Home's Threads key: off the plain key, on the theme's own accent
  // (a hue, not the chat's grey), so on never reads as off.
  await expect(all).toHaveClass('btn btn-round')
  const look = () => all.evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, color: s.color, edge: s.borderTopColor } })
  await page.mouse.move(0, 0)
  const off = await look()
  await all.click()
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.move(0, 0)
  // The key's colours ease over 0.12s (.btn): read them once they settled, never mid-way (a read
  // right after the press can see a grey between the two in WebKit under load).
  const hueOf = (color: string) => { const [r, g, b] = cssColorToRgba(color); return Math.max(r, g, b) - Math.min(r, g, b) }
  await expect.poll(async () => hueOf((await look()).color), { timeout: 5_000 }).toBeGreaterThan(24)
  const on = await look()
  expect(on.bg).not.toBe(off.bg)
  // The other agent's hit is a row, under its heading, below this view's cards.
  const pondDoc = docs.find((d) => d.node === pond.id)!
  const others = pane.getByTestId('threads-found-others')
  const pondHit = others.locator(`.thread-search-row[data-thread-hit="${pondDoc.threadId}"]`)
  await expect(pondHit).toBeVisible({ timeout: 15_000 })
  await expect(others.getByRole('heading', { name: 'Other agents' })).toBeVisible()
  expect(withins.at(-1)).toBeNull()
  expect(await foundIds(pane)).toEqual(herbHits(true))
  await expect(layerOf(pane).locator(`[data-testid="org-thread"][data-thread-id="${pondDoc.threadId}"]`)).toHaveCount(0)
  expect((await others.boundingBox())!.y).toBeGreaterThan((await found(pane).last().boundingBox())!.y)
  // Counted with the other agents' threads (the pond's and the lead's), and said how many are theirs.
  const everyHit = docs.filter((d) => d.reply.includes(WORD))
  await expect(pane.getByTestId('threads-search-count')).toHaveText(`${everyHit.length} threads, ${everyHit.filter((d) => d.node !== herbs.id).length} in other agents`)
  await still(pane, 'all-agents')

  // No hits: the words and Clear search.
  await field.fill(`nothinghere${STAMP}`)
  await expect(pane.getByTestId('thread-search-empty')).toContainText(`nothinghere${STAMP}`, { timeout: 15_000 })
  // The empty state says it: no "0" beside the field too.
  await expect(pane.getByTestId('threads-search-count')).toHaveText('')
  await still(pane, 'no-hits')
  await pane.getByTestId('thread-search-clear').click()
  await expect(field).toHaveValue('')
  await expect(layerOf(pane)).toHaveCount(0)

  // A failed request: Retry, then the hits.
  lane.fail = true
  await field.fill(WORD)
  const failed = pane.getByTestId('thread-search-failed')
  await expect(failed).toBeVisible({ timeout: 15_000 })
  lane.fail = false
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(found(pane)).toHaveCount(herbHits().length, { timeout: 15_000 })

  // Another agent's hit opens that agent's thread, as Home's hit does. All agents went off with the
  // words: the next search starts in this view.
  await expect(all).toHaveAttribute('aria-pressed', 'false')
  await all.click()
  await expect(pondHit).toBeVisible({ timeout: 15_000 })
  // From the keys: the row reached by Tab shows the family's ring on its highlight, and Space opens
  // it as a click does (a role="button" row, so the browser does neither for it).
  await pondHit.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(pondHit).toBeFocused()
  expect(await pondHit.locator('.todo-row-pill').evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`)).toBe('solid 2px')
  await page.keyboard.press(' ')
  const pondCard = panelOf(page, pond.sid).getByTestId('session-threads-pane').locator(`[data-testid="org-thread"][data-thread-id="${pondDoc.threadId}"]`)
  await expect(pondCard).toBeVisible({ timeout: 30_000 })
})

test('Threads only mode: the field under the header with no press, the list under it, the box where it was', async ({ page, request }) => {
  await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: true })
  try {
    const withins = await stubThreadLane(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, CARDS_PAGE)
    await seedColumns(page, [herbs.sid])
    await loadHome(page)
    const panel = panelOf(page, herbs.sid)
    const view = panel.getByTestId('threads-only-view')
    await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
    const header = panel.locator('.session-panel-header').first()
    const field = await fieldIsThere(panel)
    // The field sits under the see-through header, never behind it, and the list starts under the field.
    const head = (await header.boundingBox())!
    const row = (await panel.getByTestId('threads-search-row').boundingBox())!
    expect(row.y).toBeGreaterThanOrEqual(head.y + head.height - 2)
    expect((await view.boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height - 1)
    const firstCard = (await view.locator('[data-testid="org-thread"]').first().boundingBox())!
    expect(firstCard.y, 'the first card is under the field, not behind it').toBeGreaterThanOrEqual(row.y + row.height)
    await lightAndDark(page, panel, 'threads-only-field')
    const input = panel.locator('.session-panel-input').first()
    const inputBox = await box(input)

    await field.fill(WORD)
    await expect.poll(() => foundIds(panel), { timeout: 15_000 }).toEqual(herbHits())
    expect(withins.at(-1)).toBe(herbs.id)
    expect(await box(input)).toEqual(inputBox)
    // A found card stands where the same card stands in the list beneath.
    // A thread the first test did not act on.
    const sample = herbHits()[2]!
    expect(await lookOf(layerOf(panel).locator(`[data-testid="org-thread"][data-thread-id="${sample}"]`)))
      .toEqual(await lookOf(view.locator(`[data-testid="org-thread"][data-thread-id="${sample}"]:not([data-copy])`)))
    await lightAndDark(page, panel, 'threads-only-found')

    // Esc clears; Esc again only leaves the field, which stays.
    await field.press('Escape')
    await expect(field).toHaveValue('')
    await field.press('Escape')
    await expect(field).not.toBeFocused()
    await expect(panel.getByTestId('threads-search-row')).toBeVisible()
  } finally {
    await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: false })
  }
})

test('a lead\'s Threads on the Org page: the field is there with no press, and its hits are the cards', async ({ page }) => {
  await stubThreadLane(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, CARDS_PAGE)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(herbs.title)
  await page.locator(`[data-testid="org-channel"][data-key="project:${herbs.title.trim().toLowerCase()}"]`).click()
  if ((await page.getByTestId('org-top-threads').getAttribute('aria-selected')) !== 'true') await page.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  const field = await fieldIsThere(rail)
  // Under the rail's head, the list under it.
  const top = (await rail.getByTestId('org-top').boundingBox())!
  const row = (await rail.getByTestId('threads-search-row').boundingBox())!
  expect(row.y).toBeGreaterThanOrEqual(top.y + top.height - 1)
  const scroller = rail.locator('.threads-search-host > .org-rail-body')
  expect((await scroller.boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height - 1)
  await lightAndDark(page, rail, 'rail-field')

  const leadHits = docs.filter((d) => d.node === lead && d.reply.includes(WORD)).map((d) => d.threadId)
  await field.fill(WORD)
  // Its own thread is a card (a thread of a task below that its view lists would be one too).
  const sample = leadHits[0]!
  await expect.poll(() => foundIds(rail), { timeout: 15_000 }).toContain(sample)
  await expect(layerOf(rail).locator('.thread-search-row')).toHaveCount(0)
  expect(await lookOf(layerOf(rail).locator(`[data-testid="org-thread"][data-thread-id="${sample}"]`)))
    .toEqual(await lookOf(scroller.locator(`[data-testid="org-thread"][data-thread-id="${sample}"]:not([data-copy])`)))
  await still(rail, 'rail-found')

  // Only while its Threads tab shows.
  await page.getByTestId('org-top-task').click()
  await expect(rail.getByTestId('threads-search-row')).toHaveCount(0)
})

test.describe('at 390 wide', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent, deviceScaleFactor: PHONE.deviceScaleFactor })

  test('the key opens the field, which takes the bar\'s row, and the first found card is in view', async ({ page }) => {
    await stubThreadLane(page)
    await isolateUiPrefs(page)
    await pinPageFlags(page, CARDS_PAGE)
    await loadHome(page)
    const row = page.getByRole('button', { name: new RegExp(`^${herbs.title}`) }).first()
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.click()
    await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).click()
    await page.getByTestId('phone-row-threads').click()
    const pane = page.getByTestId('session-threads-pane')
    await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
    // A phone keeps the key: no field until it is pressed.
    await expect(pane.getByTestId('threads-search-row')).toHaveCount(0)
    await pane.getByTestId('threads-search-key').tap()
    await expect(pane.locator('.session-threads-bar')).toBeHidden()
    const field = fieldOf(pane)
    await expect(field).toBeFocused()
    await field.fill(WORD)
    await expect.poll(() => foundIds(pane), { timeout: 15_000 }).toEqual(herbHits())
    await expect(found(pane).first()).toBeInViewport()
    // The field takes the row: the words he typed are whole, never squeezed by the count or the key.
    expect(await field.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(200)
    await expect(pane.getByTestId('threads-search-count')).toHaveText(`${herbHits().length} threads`)
    // A found card fills the phone's width as its card in the list does.
    // A thread the first test did not act on.
    const sample = herbHits()[2]!
    expect(await lookOf(layerOf(pane).locator(`[data-testid="org-thread"][data-thread-id="${sample}"]`)))
      .toEqual(await lookOf(pane.locator(`.session-threads-body [data-testid="org-thread"][data-thread-id="${sample}"]:not([data-copy])`)))
    await still(page.locator('body'), 'found-390')
    // Esc clears, Esc again closes: the bar is back.
    await field.press('Escape')
    await field.press('Escape')
    await expect(pane.getByTestId('threads-search-row')).toHaveCount(0)
    await expect(pane.locator('.session-threads-bar')).toBeVisible()
  })

  test('Threads only: the key sits in the top bar before the menu, and the field opens above the list', async ({ page, request }) => {
    await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: true })
    try {
      const withins = await stubThreadLane(page)
      await isolateUiPrefs(page)
      await pinPageFlags(page, CARDS_PAGE)
      await loadHome(page)
      const row = page.getByRole('button', { name: new RegExp(`^${herbs.title}`) }).first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await row.click()
      const view = page.getByTestId('threads-only-view')
      await expect(view.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
      const bar = page.locator('.phone-topbar')
      const key = bar.getByTestId('threads-search-key')
      await expect(key).toBeVisible({ timeout: 15_000 })
      await expect(key).toHaveAttribute('aria-label', 'Search threads')
      const menu = bar.getByRole('button', { name: 'More actions' })
      const keyBox = (await key.boundingBox())!
      expect(keyBox.x + keyBox.width).toBeLessThanOrEqual((await menu.boundingBox())!.x + 1)
      // A finger's target (standard rule 7).
      expect(Math.round(keyBox.width)).toBeGreaterThanOrEqual(44)
      await still(page.locator('body'), 'threads-only-key-390')

      await key.tap()
      const field = page.getByRole('searchbox', { name: 'Search threads' })
      await expect(field).toBeVisible()
      // The field sits under the top bar, never behind it.
      const barBox = (await bar.boundingBox())!
      expect((await page.getByTestId('threads-search-row').boundingBox())!.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 2)
      await field.fill(WORD)
      await expect.poll(() => foundIds(page.locator('body')), { timeout: 15_000 }).toEqual(herbHits())
      expect(withins.at(-1)).toBe(herbs.id)
      await expect(found(page.locator('body')).first()).toBeInViewport()
      await still(page.locator('body'), 'threads-only-found-390')
    } finally {
      await call(request, 'patch', `/api/tasks/${herbs.id}`, { threads_only: false })
    }
  })
})
