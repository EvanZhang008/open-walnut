/**
 * A row Walnut put under its parent by itself (experiment threads_layers_auto; `via` walnut,
 * web/src/components/org/ThreadBranchRow.tsx) says so quietly and has a one-click Take out on the row:
 *  - only Walnut's rows show "Walnut put it here" and Take out; a row a session named shows neither;
 *  - one click takes it out: its own card again, stored with no parent and his no on it
 *    (`branchRefused`, so Walnut never places it again), and the Undo toast puts it back as Walnut's
 *    placement with his no taken off;
 *  - a branch drawn as its own card with "Under X" (its parent closed, it the only row left) carries
 *    the same line and Take out (WalnutPlacedMark.tsx, 2026-12-02 review);
 *  - the switch off: Walnut's rows are cards of their own at once (the session's row stays in the
 *    card), nothing stored changes; on again, they are rows again.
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

/** A parent with three branches with a result: two Walnut put there, one the session named. */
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
    // A parent he closed with one branch Walnut put under it: that branch is drawn as its own card.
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

const row = (page: Page, id: string) => page.locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"] [data-testid="org-thread-branch"][data-thread-id="${id}"]`)

test('a row Walnut placed: quiet mark, one-click Take out, and Undo', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  const card = page.locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"]`)
  await expect(card).toBeVisible()
  // Only Walnut's rows say so and offer Take out; the session's row shows neither.
  await expect(row(page, TYRE).getByTestId('org-thread-branch-auto')).toHaveText(/Walnut put it here/)
  await expect(row(page, CHAIN).getByTestId('org-thread-branch-takeout')).toBeVisible()
  await expect(row(page, BRAKES).getByTestId('org-thread-branch-auto')).toHaveCount(0)
  fs.mkdirSync(SHOTS, { recursive: true })
  await card.screenshot({ path: `${SHOTS}/walnut-rows.png` })

  // One click: out of the card, its own card again; stored with no parent and his no on it.
  await row(page, TYRE).getByTestId('org-thread-branch-takeout').click()
  await expect(row(page, TYRE)).toHaveCount(0)
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${TYRE}"]`).first()).toBeVisible()
  await expect(page.getByText('Taken out of “Service the road bike”')).toBeVisible()
  await expect.poll(async () => (await stored(request, lead, TYRE))?.branchOf).toBeUndefined()
  expect((await stored(request, lead, TYRE))?.branchRefused?.apart).toEqual(expect.arrayContaining([P, CHAIN, BRAKES]))
  await page.screenshot({ path: `${SHOTS}/taken-out.png` })

  // Undo: back as Walnut's placement, his no taken off.
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await expect(row(page, TYRE)).toBeVisible()
  await expect(row(page, TYRE).getByTestId('org-thread-branch-takeout')).toBeVisible()
  await expect.poll(async () => (await stored(request, lead, TYRE))?.branchOf).toMatchObject({ id: P, by: 'agent', via: 'walnut' })
  expect((await stored(request, lead, TYRE))?.branchRefused).toBeUndefined()
  expect(errors).toEqual([])
})

test('a branch drawn as its own card says Walnut put it there, and takes it out in one click', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${ROUTE}"]`).first()
  await expect(card).toBeVisible()
  await expect(card.getByTestId('org-thread-under')).toHaveText(/Under “Plan the spring tour”/)
  await expect(card.getByTestId('org-thread-branch-auto')).toHaveText(/Walnut put it here/)
  fs.mkdirSync(SHOTS, { recursive: true })
  await card.screenshot({ path: `${SHOTS}/walnut-own-card.png` })
  // A card of a session's own parent, or of no parent, shows none of it.
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${BRAKES}"] [data-testid="org-thread-branch-auto"]`)).toHaveCount(0)

  await card.getByTestId('org-thread-branch-takeout').click()
  await expect(page.getByText('Taken out of “Plan the spring tour”')).toBeVisible()
  await expect.poll(async () => (await stored(request, lead, ROUTE))?.branchOf).toBeUndefined()
  expect((await stored(request, lead, ROUTE))?.branchRefused?.apart).toEqual(expect.arrayContaining([TOUR]))
  const after = page.locator(`[data-testid="org-thread"][data-thread-id="${ROUTE}"]`).first()
  await expect(after).toBeVisible()
  await expect(after.getByTestId('org-thread-under')).toHaveCount(0)
  await expect(after.getByTestId('org-thread-branch-auto')).toHaveCount(0)
  await after.screenshot({ path: `${SHOTS}/walnut-own-card-taken-out.png` })
  expect(errors).toEqual([])
})

test('the switch off draws Walnut\'s rows as their own cards at once; on again, rows again', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page)
  await expect(row(page, TYRE)).toBeVisible()
  await expect(row(page, CHAIN)).toBeVisible()
  // What is stored (the parent and his no), not the list's drawn `parent`, which follows the switch.
  const kept = async () => JSON.stringify(await Promise.all([TYRE, CHAIN].map(async (id) => { const t = await stored(request, lead, id); return [t?.branchOf, t?.branchRefused] })))
  const before = await kept()
  await flags.set({ threads_layers_auto: false })
  // Off: no Walnut row, each its own card; the session's row stays under its parent.
  await expect(row(page, TYRE)).toHaveCount(0)
  await expect(row(page, CHAIN)).toHaveCount(0)
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${TYRE}"]`).first()).toBeVisible()
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${CHAIN}"]`).first()).toBeVisible()
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${TYRE}"] [data-testid="org-thread-under"]`)).toHaveCount(0)
  await expect(row(page, BRAKES)).toBeVisible()
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"]`).screenshot({ path: `${SHOTS}/switch-off.png` })
  expect(await kept()).toBe(before)
  // On again: rows again, as they were.
  await flags.set({ threads_layers_auto: true })
  await expect(row(page, TYRE)).toBeVisible()
  await expect(row(page, CHAIN).getByTestId('org-thread-branch-takeout')).toBeVisible()
  expect(errors).toEqual([])
})
