/**
 * The cards a Threads view's search found (experiment threads_search, the cards list:
 * web/src/components/org/threads-found.tsx, useThreadsViewSearch.ts), after their review. A task keeps
 * 12 threads and a lead 14; in each a few replies hold this run's word, a few another word, and one
 * thread is found only by an older message its card does not show.
 *
 *  1. The list stays his until the first answer: with the answer seconds away, after the first
 *     keystroke the list is on screen, not inert and not covered, no "Searching threads" stands over
 *     it, the field's ring turns, and the list's host box has not moved. From the answer on the found
 *     cards cover it, and more typing does not move their layer. Search A, clear, type B: while B's
 *     answer is on its way nothing of A shows (no card, no count, no failure) and the list does.
 *  2. The searched word is marked on a found card's own text (CSS.highlights holds the name with a
 *     range inside that card) and such a card has no line above it; a card found only by an older
 *     message has the line, its marked word inside the line's box. In the pane at 800 wide and in
 *     the Org rail. The hits are one ordered list, each item its line (if any) and its card.
 *  3. A jump to a thread from outside the search (a found card's parent link) ends the search, and
 *     the card it asked for is in view in the list, where the jump put it.
 *  4. Under the user's own switches (all on): the field is there, typing shows the cards in rank
 *     order, Acknowledge on a found card leaves every hit with its card or with nothing (never a
 *     lone line) and the count true, and clearing the words gives the list back at its place with
 *     that card as the server has it.
 *
 * Real: server, tasks, sessions, threads, the page. Stubbed: the thread lane of the search answer
 * (threads-view-search-helpers.ts), as the shared fixture runs with its index off; for the thread
 * found by an older message the stub answers what the index would (words the card does not show).
 * The lead's threads are written as stored, so one of them can stand under a parent.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { CARDS_PAGE, FLAGS, TEST_PORT, answered, call, cardsOnScreen, fieldOf, found, foundIds, layerOf, openPane, ranked, removeMade, stubThreadLane, taskWithThreads, type Doc, type Lane } from './threads-view-search-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// Two made-up words only this run's replies hold.
const WORD = `damsonplum${STAMP}`
const OTHER = `greengage${STAMP}`
/** The highlight the searched words are painted under (web/src/components/org/threads-found-marks.ts). */
const MARKS = 'walnut-threads-found'
/** The user's own switches, all on (2026-12-16), and the cards list. */
const HIS = ['threads_search', 'threads_modes', 'threads_one_card', 'brief_off', 'top_thread', 'threads_card_whole', 'threads_card_full', 'threads_reply_is_card', 'threads_card_boxes', 'threads_box_input', 'threads_holding_ack', 'threads_ack_stays', 'threads_close_motion', 'threads_feed_stable', 'threads_fold_by_state', 'threads_done_group', 'threads_layers', 'threads_card_stream', 'threads_card_check', 'threads_close_settled', 'threads_ask_is_needs']
const HIS_PAGE = { ...Object.fromEntries(HIS.map((f) => [f, true])), threads_request_view: false }
const made: string[] = []
const docs: Doc[] = []
let release: RestoreServerFlags | undefined
let plot = { id: '', sid: '', title: `Fruit cage ${STAMP}` }
let lead = ''
/** In each node, the thread found only by an older message: its card shows none of the word. */
const quiet = { plot: '', lead: 'th-9f00000000c1' }
/** The lead's thread under a parent, and that parent (no hit). */
const BRANCH = 'th-9f00000000b1'
const PARENT = 'th-9f00000000a0'

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })

const BEDS = ['Thyme', 'Sage', 'Rosemary', 'Oregano', 'Chives', 'Parsley', 'Dill', 'Fennel', 'Basil', 'Lovage', 'Tarragon', 'Borage']
const olderMessage = (bed: string) => `An older message asked where the ${WORD} cutting went beside the ${bed.toLowerCase()}.`

/** The lead's threads as stored: twelve beds, three of them holding the word; a parent with no word and a branch under it that holds it; one found only by an older message. */
function leadThreads(node: string) {
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  const thread = (id: string, title: string, reply: string, minAgo: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state: 'answered', reply, createdAt: at(600), updatedAt: at(minAgo),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(minAgo + 1), text: `What about the ${title.toLowerCase()}?`, via: 'chat', answer: { at: at(minAgo), text: reply } }],
    ...extra,
  })
  const threads = BEDS.map((bed, i) => {
    const id = `th-9f${i.toString(16).padStart(10, '0')}`
    const reply = `${bed} wants a sheltered row with gritty soil.${i % 4 === 1 ? ` A graft of ${WORD} takes beside it.` : ''} Keep the path clear.`
    if (i % 4 === 1) docs.push({ node, threadId: id, title: `${bed} row`, reply })
    return thread(id, `${bed} row`, reply, 30 + i * 10)
  })
  const branchReply = `The rootstock for the ${WORD} graft is on order.`
  docs.push({ node, threadId: BRANCH, title: 'Graft stock', reply: branchReply })
  docs.push({ node, threadId: quiet.lead, title: 'Netting', reply: olderMessage('netting') })
  return { version: 1, taskId: node, threads: [
    ...threads,
    // The oldest of the list, far from the newest: the jump to it has somewhere to go.
    thread(PARENT, 'Orchard plan', 'The orchard plan is drawn: four rows running north to south.', 400),
    thread(BRANCH, 'Graft stock', branchReply, 20, { branchOf: { id: PARENT, by: 'node', at: at(500), via: 'said' } }),
    thread(quiet.lead, 'Netting', 'The netting goes over the cage once the fruit has set.', 25),
  ] }
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, FLAGS)
  plot = await taskWithThreads(request, plot.title, made)
  for (const [i, bed] of BEDS.entries()) {
    const word = i % 4 === 1 ? ` A cutting of ${WORD} goes in beside it.` : i % 4 === 2 ? ` A stone of ${OTHER} is saved for it.` : ''
    await answered(request, docs, plot.id, `${bed} corner`, `${bed} wants a sunny corner with gritty soil and little water.${word} Mulch it with gravel, not bark.`)
  }
  // Found only by an older message: the card's own words hold none of the word, the index's answer does.
  quiet.plot = await answered(request, docs, plot.id, 'Water butt', 'The water butt sits under the shed gutter.')
  docs.at(-1)!.reply = olderMessage('water butt')
  lead = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: plot.title })).task.id
  if (!made.includes(lead)) made.push(lead)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(leadThreads(lead)))
})

test.afterAll(async ({ request }) => {
  await removeMade(request, made)
  await release?.(request)
})

/** A node's threads holding `word`, in the stub's rank order. */
const hitsOf = (node: string, word: string) => ranked(docs.filter((d) => d.node === node && d.reply.includes(word))).map((d) => d.threadId)
const hitOf = (scope: Locator, id: string) => layerOf(scope).locator(`[data-testid="threads-found-hit"][data-found-thread="${id}"]`)
const rect = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } }
const inert = (scroller: Locator) => scroller.evaluate((el) => (el as HTMLElement).inert)
const ring = (scope: Locator) => scope.locator('.threads-search-row .wn-field-busy')

/** The lead's Threads on the Org page. */
async function openRail(page: Page, flags: Record<string, boolean>): Promise<{ rail: Locator; scroller: Locator }> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, flags)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(plot.title)
  await page.locator(`[data-testid="org-channel"][data-key="project:${plot.title.trim().toLowerCase()}"]`).click()
  if ((await page.getByTestId('org-top-threads').getAttribute('aria-selected')) !== 'true') await page.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { rail, scroller: rail.locator('.threads-search-host > .org-rail-body') }
}

/** The list is his: on screen, not inert, nothing over it (no hits, no "Searching threads", no head line with a count). */
async function listIsHis(scope: Locator, scroller: Locator): Promise<void> {
  await expect(layerOf(scope)).toHaveCount(0)
  await expect(scope.getByTestId('thread-search-pending')).toHaveCount(0)
  await expect(scope.getByTestId('thread-search-failed')).toHaveCount(0)
  await expect(scope.getByTestId('threads-search-head')).toHaveCount(0)
  await expect(scroller).toBeVisible()
  expect(await inert(scroller)).toBe(false)
  // The point in the middle of a card on screen is that card's: nothing stands over the list.
  expect(await scroller.evaluate((el) => {
    const view = el.getBoundingClientRect()
    const card = Array.from(el.querySelectorAll('[data-testid="org-thread"]')).find((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.top >= view.top && r.top + 20 < view.bottom })
    if (!card) return false
    const r = card.getBoundingClientRect()
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(20, r.height / 2))
    return !!at && card.contains(at)
  })).toBe(true)
}

test('the list stays his until the first answer, and the next words never start under the last search', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const lane: Lane = {}
  await stubThreadLane(page, docs, lane)
  const pane = await openPane(page, plot.sid)
  const field = fieldOf(pane)
  await expect(field).toBeVisible({ timeout: 15_000 })
  const scroller = pane.locator('.session-threads-body')
  const host = pane.locator('.threads-search-host')
  await expect(scroller.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const bare = { host: await rect(host), list: await rect(scroller) }

  // The first keystroke, its answer seconds away (long enough for a slow machine to look twice): the list is still his and nothing moved.
  lane.delayMs = 8_000
  await field.click()
  await field.press(WORD[0]!)
  await expect(ring(pane)).toBeVisible()
  await listIsHis(pane, scroller)
  expect(await rect(host)).toEqual(bare.host)
  expect(await rect(scroller)).toEqual(bare.list)
  await field.fill(WORD)
  await listIsHis(pane, scroller)
  expect(await rect(host)).toEqual(bare.host)

  // From the answer on the found cards cover the list, under their head line.
  await expect.poll(() => foundIds(pane), { timeout: 40_000 }).toEqual(hitsOf(plot.id, WORD))
  expect(await inert(scroller)).toBe(true)
  await expect(pane.getByTestId('threads-search-count')).toHaveText(`${hitsOf(plot.id, WORD).length} threads`)
  // More typing keeps the last answer up, with no "Searching threads" between, and moves nothing.
  const layer = await rect(layerOf(pane))
  for (const key of ['Backspace', 'Backspace']) {
    await field.press(key)
    expect(await rect(layerOf(pane))).toEqual(layer)
    await expect(pane.getByTestId('thread-search-pending')).toHaveCount(0)
    expect(await found(pane).count()).toBe(hitsOf(plot.id, WORD).length)
  }

  // Search A, clear, type B with B's answer seconds away: nothing of A while B waits, and the list is there.
  await field.fill('')
  await expect(layerOf(pane)).toHaveCount(0)
  lane.delayMs = 10_000
  await field.fill(OTHER)
  for (const wait of [0, 700, 700]) {
    if (wait) await page.waitForTimeout(wait)
    await listIsHis(pane, scroller)
    await expect(ring(pane)).toBeVisible()
  }
  await expect.poll(() => foundIds(pane), { timeout: 40_000 }).toEqual(hitsOf(plot.id, OTHER))
  await expect(pane.getByTestId('threads-search-count')).toHaveText(`${hitsOf(plot.id, OTHER).length} threads`)

  // A failure goes with the words too: B never starts under A's "did not answer".
  await field.fill('')
  lane.delayMs = 0
  lane.fail = true
  await field.fill(WORD)
  await expect(pane.getByTestId('thread-search-failed')).toBeVisible({ timeout: 15_000 })
  await field.fill('')
  await expect(layerOf(pane)).toHaveCount(0)
  lane.fail = false
  lane.delayMs = 10_000
  await field.fill(OTHER)
  await page.waitForTimeout(700)
  await listIsHis(pane, scroller)
  await expect(ring(pane)).toBeVisible()
  await expect.poll(() => foundIds(pane), { timeout: 40_000 }).toEqual(hitsOf(plot.id, OTHER))
  expect(errors).toEqual([])
})

/** How many ranges of the marks' highlight lie inside the card and hold the word. -1: the page has no such highlight. */
const marksIn = (card: Locator) => card.evaluate((el, [name, word]) => {
  const all = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights?.get(name)
  if (!all) return -1
  return Array.from(all).filter((r) => el.contains(r.startContainer) && r.toString().toLowerCase() === word).length
}, [MARKS, WORD] as const)

/** The found cards of `node` in `scope` for the word: marks on the cards that show it, the line on the one that does not. */
async function marksAndLine(scope: Locator, node: string, quietId: string): Promise<void> {
  const ids = hitsOf(node, WORD)
  expect(ids).toContain(quietId)
  await expect.poll(() => foundIds(scope), { timeout: 20_000 }).toEqual(ids)
  // One ordered list of hits; each item holds its card in a list of its own.
  const list = layerOf(scope).getByTestId('threads-found-list')
  expect(await list.evaluate((el) => el.tagName)).toBe('OL')
  expect(await list.locator(':scope > li').count()).toBe(ids.length)
  for (const id of ids) {
    const hit = hitOf(scope, id)
    const card = hit.locator('[data-testid="org-thread"]')
    expect(await hit.evaluate((el) => [el.tagName, el.querySelectorAll(':scope > ul.org-thread-list').length, el.querySelectorAll('[data-testid="org-thread"]').length])).toEqual(['LI', 1, 1])
    const why = hit.getByTestId('threads-found-why')
    if (id !== quietId) {
      // The card shows the word: marked on its own text, and no line above it.
      await expect(card).toContainText(WORD)
      await expect.poll(() => marksIn(card), { timeout: 10_000 }).toBeGreaterThan(0)
      await expect(why).toHaveCount(0)
      continue
    }
    // Found by an older message: nothing to mark on the card, so the line says why, its word marked inside it.
    await expect(card).not.toContainText(WORD)
    expect(await marksIn(card)).toBe(0)
    await expect(why).toBeVisible()
    expect(await why.evaluate((el) => el.tagName), 'words, not a key').toBe('P')
    const mark = why.locator('mark.search-mark')
    await expect(mark).toHaveText(WORD)
    const [line, word, below] = [(await why.boundingBox())!, (await mark.boundingBox())!, (await card.boundingBox())!]
    expect(word.x, 'the marked word inside the line, left').toBeGreaterThanOrEqual(line.x - 0.5)
    expect(word.x + word.width, 'right').toBeLessThanOrEqual(line.x + line.width + 0.5)
    expect(word.y, 'top').toBeGreaterThanOrEqual(line.y - 0.5)
    expect(word.y + word.height, 'bottom').toBeLessThanOrEqual(line.y + line.height + 0.5)
    expect(line.y + line.height, 'the line stands above its card').toBeLessThanOrEqual(below.y + 0.5)
  }
  // No request number reads as a rank beside the cards.
  await expect(layerOf(scope).getByTestId('threads-found-why')).not.toContainText(/#\d/)
}

test('the pane at 800: the word is marked on the cards that show it, and the card found by an older message has its line', async ({ page }) => {
  await stubThreadLane(page, docs)
  const pane = await openPane(page, plot.sid, 800)
  await fieldOf(pane).fill(WORD)
  await marksAndLine(pane, plot.id, quiet.plot)
  // The marks go with the words.
  await fieldOf(pane).fill('')
  await expect(layerOf(pane)).toHaveCount(0)
  await expect.poll(() => page.evaluate((name) => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has(name), MARKS)).toBe(false)
})

test('the Org rail: the same marks and line, and a found card\'s parent link ends the search at the card it asked for', async ({ page }) => {
  await stubThreadLane(page, docs)
  const { rail, scroller } = await openRail(page, { ...CARDS_PAGE, threads_layers: true })
  const field = fieldOf(rail)
  await expect(field).toBeVisible({ timeout: 15_000 })
  // The list stands at the end farthest from the parent's card: the jump has somewhere to go.
  const parent = scroller.locator(`[data-testid="org-thread"][data-thread-id="${PARENT}"]:not([data-copy])`)
  await expect(parent).toHaveCount(1, { timeout: 30_000 })
  await scroller.evaluate((el, id) => {
    const card = el.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!
    const down = card.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    el.scrollTop = down > (el.scrollHeight - el.clientHeight) / 2 ? 0 : el.scrollHeight
  }, PARENT)
  await page.mouse.move(0, 0)
  await expect(parent).not.toBeInViewport()

  await field.fill(WORD)
  await marksAndLine(rail, lead, quiet.lead)

  // A jump from outside the search: the found branch's "Parent" link. The words go, the list is back,
  // and the parent's card is where the jump put it: at the top of the view, or as near as the list goes.
  const link = layerOf(rail).locator(`[data-testid="org-thread"][data-thread-id="${BRANCH}"]`).getByTestId('org-thread-parent-link')
  await expect(link).toBeVisible()
  await link.click()
  await expect(field).toHaveValue('')
  await expect(layerOf(rail)).toHaveCount(0)
  expect(await inert(scroller)).toBe(false)
  await expect(parent).toBeInViewport({ timeout: 15_000 })
  await expect.poll(() => scroller.evaluate((el, id) => {
    const top = el.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!.getBoundingClientRect().top - el.getBoundingClientRect().top
    return (top >= -1 && top <= 80) || el.scrollTop >= el.scrollHeight - el.clientHeight - 1
  }, PARENT), { timeout: 15_000 }).toBe(true)
  // The search is over, not parked: the field is empty and still there.
  await expect(rail.getByTestId('threads-search-row')).toBeVisible()
  await expect(rail.getByTestId('threads-search-head')).toHaveCount(0)
})

test.describe('under the user\'s own switches', () => {
  test('the field is there, the cards come in rank order, Acknowledge leaves no lone line and a true count, and clearing gives the list back', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await stubThreadLane(page, docs)
    const pane = await openPane(page, plot.sid, 1440, HIS_PAGE)
    const field = fieldOf(pane)
    await expect(field).toBeVisible({ timeout: 15_000 })
    await expect(field).not.toBeFocused()
    await expect(pane.getByTestId('threads-search-key')).toHaveCount(0)
    const scroller = pane.locator('.session-threads-body')
    await expect(scroller.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })

    await field.fill(WORD)
    const ids = hitsOf(plot.id, WORD)
    await expect.poll(() => foundIds(pane), { timeout: 20_000 }).toEqual(ids)
    await expect(pane.getByTestId('threads-search-count')).toHaveText(`${ids.length} threads`)
    await field.fill('')
    await expect(layerOf(pane)).toHaveCount(0)

    // The hit that stands lowest in the list is the one he acknowledges: the cards above it are the place.
    const order = await scroller.evaluate((el) => Array.from(el.querySelectorAll('[data-testid="org-thread"]:not([data-copy])')).map((c) => c.getAttribute('data-thread-id')))
    const acked = ids.filter((id) => id !== quiet.plot).sort((a, b) => order.indexOf(b) - order.indexOf(a))[0]!
    const above = new Set(order.slice(0, order.indexOf(acked)))
    await page.mouse.move(0, 0)
    await expect.poll(async () => { const a = JSON.stringify(await cardsOnScreen(scroller)); await page.waitForTimeout(300); return a === JSON.stringify(await cardsOnScreen(scroller)) }, { timeout: 30_000 }).toBe(true)
    const before = Object.fromEntries(Object.entries(await cardsOnScreen(scroller)).filter(([id]) => above.has(id)))
    expect(Object.keys(before).length, 'cards above the one he acknowledges, on screen').toBeGreaterThan(0)

    await field.fill(WORD)
    await expect.poll(() => foundIds(pane), { timeout: 20_000 }).toEqual(ids)
    const threadNow = async () => JSON.stringify((await (await request.get(`/api/v1/tasks/${plot.id}/threads/${acked}`)).json()).thread)
    const was = await threadNow()
    await layerOf(pane).locator(`[data-testid="org-thread"][data-thread-id="${acked}"]`).getByRole('button', { name: /^Acknowledge/ }).first().click()
    await expect.poll(threadNow, { timeout: 30_000 }).not.toBe(was)
    // Every hit keeps its card or shows nothing, read while the press settles: never a line alone.
    const lone = () => layerOf(pane).locator('[data-testid="threads-found-hit"]').evaluateAll((hits) => hits.filter((h) => {
      const line = h.querySelector<HTMLElement>('[data-testid="threads-found-why"]')
      return !!line && line.getClientRects().length > 0 && !h.querySelector('[data-testid="org-thread"]')
    }).map((h) => h.getAttribute('data-found-thread')))
    for (let read = 0; read < 4; read++) {
      expect(await lone()).toEqual([])
      await page.waitForTimeout(400)
    }
    // The count says what the hits show.
    await expect.poll(async () => {
      const shown = await layerOf(pane).locator('[data-testid="threads-found-hit"]:not([hidden]) [data-testid="org-thread"]').count()
      return [await pane.getByTestId('threads-search-count').textContent(), `${shown} ${shown === 1 ? 'thread' : 'threads'}`]
    }, { timeout: 20_000 }).toEqual([`${ids.length} threads`, `${ids.length} threads`])

    // Cleared: the list is back at its place, and that thread's card there is as the server has it:
    // acknowledged, with no Acknowledge left to press.
    await pane.getByTestId('threads-search-clear').click()
    await expect(layerOf(pane)).toHaveCount(0)
    expect(await inert(scroller)).toBe(false)
    await page.mouse.move(0, 0)
    await expect.poll(async () => {
      const after = await cardsOnScreen(scroller)
      return Math.max(...Object.keys(before).map((id) => (after[id] === undefined ? 9999 : Math.abs(after[id]! - before[id]!))))
    }, { timeout: 10_000 }).toBeLessThanOrEqual(1)
    await expect(scroller.locator(`[data-testid="org-thread"][data-thread-id="${acked}"]:not([data-copy])`).getByRole('button', { name: /^Acknowledge/ }).first()).toBeHidden()
    expect(errors).toEqual([])
  })
})
