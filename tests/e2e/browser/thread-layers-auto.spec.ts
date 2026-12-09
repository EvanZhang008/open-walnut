/**
 * A thread Walnut put under a parent by itself (experiment threads_layers_auto; `via` walnut,
 * web/src/components/org/ThreadParentLine.tsx) says so on the same quiet line that names its parent,
 * "Parent: <parent> · put here by Walnut · Take out", with a one-click Take out (2026-12-03: nothing
 * is nested, every thread is its own card):
 *  - only Walnut's placements say "put here by Walnut" and offer Take out; the line of one a session
 *    named shows the parent alone;
 *  - one click takes it out: the line goes, the card stays where it was, stored with no parent and
 *    his no on it (`branchRefused`, so Walnut never places it again); no toast says it again;
 *  - a branch whose parent he closed carries the same line and Take out;
 *  - the line stays inside the card at 800 wide (it may wrap), Take out in sight;
 *  - the switch off: Walnut's lines are gone at once (the session's stays), nothing stored changes;
 *    on again, they are back.
 * Real clicks only after the first load, in a node's grouped Threads (brief_off), at 1440x900. The
 * fixture is shared: this file makes its own project and tasks; the switches that only choose what
 * the page draws are pinned on its own pages (page-flags.ts), and the one the server acts on (the
 * move route's threads_layers gate) is held with every other spec that needs it (server-flags.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PARENT_LABEL } from '../../../src/core/org/thread-card-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Bike repairs ${STAMP}`
const made: string[] = []
const SHOTS = 'test-results/thread-layers-auto-shots'

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1440, height: 900 } })

const P = 'th-00000000f000'
const TYRE = 'th-00000000f001'
const CHAIN = 'th-00000000f002'
const BRAKES = 'th-00000000f003'
const TOUR = 'th-00000000f004'
const ROUTE = 'th-00000000f005'

async function send<T>(request: APIRequestContext, method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

interface Stored { id: string; branchOf?: { id: string; by: string; via?: string }; branchRefused?: { apart: string[] } }
async function stored(request: APIRequestContext, lead: string, id: string): Promise<Stored | undefined> {
  return ((await (await request.get(`/api/v1/tasks/${lead}/threads?closed=all`)).json()) as { threads: Stored[] }).threads.find((t) => t.id === id)
}

/** A parent with three branches with a result: two Walnut put there, one the session named; a closed parent with one branch Walnut put there. */
function threadsFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  const under = (via: string) => ({ branchOf: { id: P, by: via === 'walnut' ? 'agent' : 'node', at: old, via } })
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(min - 5), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
    ...extra,
  })
  return { version: 1, taskId: lead, threads: [
    thread(P, 'Service the road bike', 'working', 40),
    thread(TYRE, 'Which tyre for the rear wheel', 'answered', 80, under('walnut')),
    thread(CHAIN, 'Chain skips on the small cog', 'answered', 70, under('walnut')),
    thread(BRAKES, 'Brake pads: order the spares', 'answered', 60, under('said')),
    // A parent he closed with one branch Walnut put under it.
    thread(TOUR, 'Plan the spring tour', 'answered', 20, { closed: { how: 'acked', at: at(30), by: 'human' } }),
    thread(ROUTE, 'Which route for the second day', 'answered', 90, { branchOf: { id: TOUR, name: 'Plan the spring tour', by: 'agent', at: old, via: 'walnut' } }),
  ] }
}

/** What these pages draw by: grouped Threads, the layers, and Walnut's placements drawn. */
const VIEW = { brief_off: true, threads_layers: true, threads_layers_auto: true }
let lead = ''
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Service the bikes ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threadsFile(lead)))
  release = await holdServerFlags(request, walnutHome, { threads_layers: true })
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made) {
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-thread-groups')).toBeVisible({ timeout: 20_000 })
}

const card = (page: Page, id: string) => page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`).first()
const lineOf = (page: Page, id: string) => card(page, id).getByTestId('org-thread-parent-line')
const PLACED = new RegExp(`^${PARENT_LABEL}: Service the road bike\\s+\\u00b7\\s+put here by Walnut\\s+\\u00b7\\s+Take out$`)
/** The ids of the cards the For your information group draws, in order. */
const readIds = (page: Page) => page.locator('section[data-testid="org-thread-group"][data-group="read"] [data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))

// The two that take a thread out run last: they change what is stored, and the fixture is seeded once.
test('at 800 wide the line stays inside the card with Take out in sight', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  const line = lineOf(page, TYRE)
  await expect(line).toHaveText(PLACED)
  await card(page, TYRE).scrollIntoViewIfNeeded()
  const box = (await line.boundingBox())!
  const cardBox = (await card(page, TYRE).boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1)
  await expect(line.getByTestId('org-thread-parent-takeout')).toBeInViewport()
  await page.screenshot({ path: `${SHOTS}/walnut-line-800.png` })
})

test('the switch off drops Walnut\'s lines at once; on again, they are back', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  await expect(lineOf(page, TYRE)).toHaveText(PLACED)
  // What is stored (the parent and his no), not the list's drawn `parent`, which follows the switch.
  const kept = async () => JSON.stringify(await Promise.all([TYRE, CHAIN].map(async (id) => { const t = await stored(request, lead, id); return [t?.branchOf, t?.branchRefused] })))
  const before = await kept()
  await flags.set({ threads_layers_auto: false })
  // Off: no line on Walnut's threads, each still its own card; the session's line stays.
  await expect(lineOf(page, TYRE)).toHaveCount(0)
  await expect(lineOf(page, CHAIN)).toHaveCount(0)
  await expect(lineOf(page, ROUTE)).toHaveCount(0)
  await expect(card(page, TYRE)).toBeVisible()
  await expect(card(page, CHAIN)).toBeVisible()
  await expect(lineOf(page, BRAKES)).toHaveText(`${PARENT_LABEL}: Service the road bike`)
  expect(await kept()).toBe(before)
  // On again: the lines are back, as they were.
  await flags.set({ threads_layers_auto: true })
  await expect(lineOf(page, TYRE)).toHaveText(PLACED)
  await expect(lineOf(page, CHAIN).getByTestId('org-thread-parent-takeout')).toBeVisible()
  expect(errors).toEqual([])
})

test('a thread Walnut placed: the line says so, Take out is one click and the card stays', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  // Only Walnut's placements say so and offer Take out; the session's line names the parent alone.
  await expect(lineOf(page, TYRE)).toHaveText(PLACED)
  await expect(lineOf(page, CHAIN)).toHaveText(PLACED)
  await expect(lineOf(page, BRAKES)).toHaveText(`${PARENT_LABEL}: Service the road bike`)
  await expect(lineOf(page, BRAKES).getByTestId('org-thread-parent-takeout')).toHaveCount(0)
  fs.mkdirSync(SHOTS, { recursive: true })
  await card(page, TYRE).screenshot({ path: `${SHOTS}/walnut-line.png` })
  await page.screenshot({ path: `${SHOTS}/walnut-placed-view.png` })
  // Nothing is drawn inside another card.
  expect(await page.locator('[data-testid="org-thread"] [data-testid="org-thread"]').count()).toBe(0)

  // One click: the line goes, the card stays in its place; stored with no parent and his no on it.
  const before = await readIds(page)
  const top = (await card(page, CHAIN).boundingBox())!.y
  await lineOf(page, TYRE).getByTestId('org-thread-parent-takeout').click()
  await expect(lineOf(page, TYRE)).toHaveCount(0)
  await expect.poll(async () => (await stored(request, lead, TYRE))?.branchOf).toBeUndefined()
  expect((await stored(request, lead, TYRE))?.branchRefused?.apart).toEqual(expect.arrayContaining([P, CHAIN, BRAKES]))
  expect(await readIds(page)).toEqual(before)
  await expect(page.getByText('Taken out of')).toHaveCount(0)
  // The card below did not move (the line above it went with its own, one line of height at most).
  expect(Math.abs((await card(page, CHAIN).boundingBox())!.y - top)).toBeLessThanOrEqual(28)
  await page.screenshot({ path: `${SHOTS}/taken-out.png` })
  // A mis-click is recoverable: mod+z puts it back as Walnut's placement and takes his stored no off.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(lineOf(page, TYRE)).toHaveText(PLACED)
  await expect.poll(async () => (await stored(request, lead, TYRE))?.branchOf).toMatchObject({ id: P, by: 'agent', via: 'walnut' })
  expect((await stored(request, lead, TYRE))?.branchRefused).toBeUndefined()
  expect(errors).toEqual([])
})

test('a branch whose parent he closed says it too, and takes out in one click', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  await expect(lineOf(page, ROUTE)).toHaveText(new RegExp(`^${PARENT_LABEL}: Plan the spring tour\\s+\\u00b7\\s+put here by Walnut\\s+\\u00b7\\s+Take out$`))
  await lineOf(page, ROUTE).getByTestId('org-thread-parent-takeout').click()
  await expect(lineOf(page, ROUTE)).toHaveCount(0)
  await expect(card(page, ROUTE)).toBeVisible()
  await expect.poll(async () => (await stored(request, lead, ROUTE))?.branchOf).toBeUndefined()
  expect((await stored(request, lead, ROUTE))?.branchRefused?.apart).toEqual(expect.arrayContaining([TOUR]))
})
