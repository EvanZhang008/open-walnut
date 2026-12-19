/**
 * List or Tree on the Threads list (experiment threads_cards_tree, with threads_layers on;
 * web/src/components/org/thread-cards-tree.tsx). The new Threads screen had List / Tree on its bar;
 * the cards had none, so a node showed the switch on one screen and not the other. Real clicks only
 * after the first load, in a node's grouped Threads with his switches (Organize, the sweep and Clear all
 * on, so the switch shares the bar with their keys), at 1440x900, 800 wide and 390 wide:
 *  - the bar holds List / Tree beside the list's other keys, List picked; the cards as before;
 *  - Tree: the cards give way to the tree, each sub-thread under its parent, a named parent with its
 *    sub-threads, a closed thread with a sub-thread still at the top, every row with its counts;
 *  - a row opens its card: back to List, that card in view and marked; a named parent's row opens its
 *    first sub-thread's card;
 *  - the pick is kept: a reload comes back on the Tree;
 *  - twenty quick switches in a row (a fuzz of his clicks) end on what was last picked, no page error;
 *  - the switch off (or threads_layers off): no List / Tree, the cards drawn whatever was kept.
 * Made-up threads only, seeded per node; the page's switches are pinned on its own pages (page-flags.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
const SHOTS = 'test-results/thread-cards-tree-shots'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const P = 'th-00000000a000'
const P_KIDS = ['th-00000000a001', 'th-00000000a002', 'th-00000000a003']
const NAMED = 'tp-00000000c000'
const VAN = 'th-00000000c001'
const DESKS = 'th-00000000c002'
const TOUR = 'th-00000000d100'
const ROUTE = 'th-00000000d101'
const PLAIN = 'th-00000000d001'

function threadsFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: old, via: 'said' } })
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
    ...extra,
  })
  return { version: 1, taskId: lead, threads: [
    thread(P, 'Release the spring catalogue', 'working', 40),
    thread(P_KIDS[0], 'Pick the cover photo', 'needs', 90, under(P)),
    thread(P_KIDS[1], 'Check the print costs', 'answered', 80, under(P)),
    thread(P_KIDS[2], 'Proof the index pages', 'answered', 70, under(P)),
    thread(VAN, 'Book the van', 'answered', 50, under(NAMED, 'Office move')),
    thread(DESKS, 'Measure the desks', 'pending', 45, under(NAMED, 'Office move')),
    thread(TOUR, 'Plan the spring tour', 'answered', 20, { closed: { how: 'acked', at: at(30), by: 'human' } }),
    thread(ROUTE, 'Which route for the second day', 'answered', 95, under(TOUR)),
    ...Array.from({ length: 12 }, (_, i) => thread(`th-00000000e${(i + 1).toString(16).padStart(3, '0')}`, `Order batch ${i + 1}: confirm the delivery window`, 'answered', 10 + i)),
    thread(PLAIN, 'Rename the phone tab', 'answered', 55),
  ] }
}

async function send<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function seedLead(request: APIRequestContext, project: string): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threadsFile(lead)))
  return lead
}

async function openLead(page: Page, project: string): Promise<void> {
  const detail = page.getByTestId('org-detail')
  // After a reload the page comes back on the node it showed (a phone draws only that node, no list beside it).
  const back = await page.getByTestId('org-page').isVisible() && (await detail.getAttribute('data-key', { timeout: 2000 }).catch(() => null)) === rowKey(project)
  if (!back) {
    // A phone keeps the sidebar behind its Menu key.
    if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByTestId('sidebar-org').click()
    await expect(page.getByTestId('org-page')).toBeVisible()
    await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  }
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-threads')).toBeVisible({ timeout: 20_000 })
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()?.width ?? 0}.png` })
}

const card = (page: Page, id: string) => page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`).first()
const row = (page: Page, id: string) => page.locator(`[data-testid="org-request-tree-row"][data-thread-id="${id}"]`)
const listKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-list')
const treeKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-tree')
const pressed = (el: ReturnType<Page['locator']>) => el.evaluate((e) => e.getAttribute('aria-checked') ?? e.getAttribute('aria-pressed') ?? e.getAttribute('aria-selected') ?? e.getAttribute('data-active'))

const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true, threads_cards_tree: true, threads_organize: true, threads_sweep: true, threads_ack_clear: true, brief_off: true }
const PROJECTS = { wide: `Tree wide ${STAMP}`, narrow: `Tree narrow ${STAMP}`, phone: `Tree phone ${STAMP}` }
const leads = { wide: '', narrow: '', phone: '' }

test.beforeAll(async ({ request }) => {
  leads.wide = await seedLead(request, PROJECTS.wide)
  leads.narrow = await seedLead(request, PROJECTS.narrow)
  leads.phone = await seedLead(request, PROJECTS.phone)
})

test.afterAll(async ({ request }) => {
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  for (const lead of Object.values(leads)) if (lead) fs.rmSync(`${walnutHome}/org/threads/${lead}.json`, { force: true })
  for (const id of made) {
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

async function walk(page: Page, project: string): Promise<void> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await openLead(page, project)

  // The bar holds List / Tree, List picked; the cards as before.
  await expect(listKey(page)).toBeVisible()
  await expect(treeKey(page)).toBeVisible()
  expect(String(await pressed(listKey(page)))).toBe('true')
  await expect(card(page, P_KIDS[0])).toBeVisible()
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  // The keys stay on one row, inside the pane.
  const bar = (await page.getByTestId('thread-list-bar-keys').boundingBox())!
  const pane = (await page.getByTestId('org-threads').boundingBox())!
  expect(bar.x + bar.width <= pane.x + pane.width + 1, 'the keys stay inside the list').toBe(true)
  // One row: no key wraps under another (a phone's switch is a 44 px touch target, its other keys shorter).
  const tops = await page.getByTestId('thread-list-bar-keys').evaluate((el) => Array.from(el.children).map((c) => { const r = c.getBoundingClientRect(); return [r.top, r.bottom] }))
  for (const [top] of tops) for (const [, bottom] of tops) expect(top < bottom, 'the keys stay on one row').toBe(true)
  // Every key of the row on its middle line. On a phone a segment is drawn 44 px tall (the finger rule
  // at its one definition): the row stands that tall and centres the shorter keys beside it.
  const mids = tops.map(([top, bottom]) => (top + bottom) / 2)
  for (const m of mids) expect(Math.abs(m - mids[0]!), 'the keys share one middle line').toBeLessThan(2)
  // The sweep's count key at the row's left stands on the same line.
  const count = await page.getByTestId('thread-sweep-key').boundingBox()
  // Soft from here: one layout run reports every rule of the row it breaks, not only the first.
  if (count) expect.soft(Math.abs(count.y + count.height / 2 - mids[0]!), 'the count key shares the keys\' middle line').toBeLessThan(2)
  const seg = (await treeKey(page).boundingBox())!
  const phone = (page.viewportSize()?.width ?? 1440) < 768
  if (phone) expect(seg.height >= 44, 'a phone draws the segment 44 px tall').toBe(true)
  else expect(seg.height <= 32, 'the switch is drawn at the keys\' height').toBe(true)
  // Nothing under the row's line stands beside the keys: the sweep's lines start below them.
  const under = await page.locator('.thread-sweep > :not(.thread-sweep-top)').first().boundingBox({ timeout: 2000 }).catch(() => null)
  const keysBottom = Math.max(...tops.map(([, bottom]) => bottom))
  if (under) expect(under.y >= keysBottom - 1, 'the sweep\'s lines start below the keys').toBe(true)
  // The decisions key on the count's line ("1 decision open": the fixture has a thread waiting on him, so
  // it is always drawn here) never stands beside the keys: it is clear of their box, and on a phone, where
  // it wraps, it starts below them.
  const decisions = page.getByTestId('thread-sweep-open')
  await expect(decisions).toBeVisible()
  const d = (await decisions.boundingBox())!
  const keys = (await page.getByTestId('thread-list-bar-keys').boundingBox())!
  const clear = d.x + d.width <= keys.x + 1 || d.y >= keys.y + keys.height - 1 || d.y + d.height <= keys.y + 1
  expect.soft(clear, 'the decisions key is clear of the keys').toBe(true)
  if (phone) expect.soft(d.y >= keysBottom - 1, 'on a phone the decisions key starts below the keys').toBe(true)
  // A tap 20 px above or below the middle of Tree still lands on it (44 px each way on a phone).
  if (phone) {
    for (const dy of [-20, 20]) {
      const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid]')?.getAttribute('data-testid') ?? null, [seg.x + seg.width / 2, seg.y + seg.height / 2 + dy])
      expect(hit, `a tap ${dy} px off the middle lands on Tree`).toBe('org-threads-view-tree')
    }
  }
  await shot(page, 'list')

  // Tree: the cards give way to the tree.
  await treeKey(page).click()
  await expect(page.getByTestId('org-threads-tree')).toBeVisible()
  await expect(page.locator('[data-testid="org-threads"] [data-testid="org-thread"]')).toHaveCount(0)
  // One line above the rows says what a row does.
  await expect(page.getByTestId('org-threads-tree-hint')).toHaveText('Pick a thread to go to its card in the list.')
  for (const id of P_KIDS) await expect(row(page, P).locator(`[data-testid="org-request-tree-row"][data-thread-id="${id}"]`)).toHaveAttribute('data-depth', '1')
  await expect(row(page, NAMED)).toHaveAttribute('data-depth', '0')
  await expect(row(page, NAMED).getByTestId('org-request-tree-name').first()).toHaveText('Office move')
  for (const id of [VAN, DESKS]) await expect(row(page, NAMED).locator(`[data-testid="org-request-tree-row"][data-thread-id="${id}"]`)).toBeVisible()
  // A closed thread with a sub-thread stays at the top with it; a top thread's row has its counts.
  await expect(row(page, TOUR).locator(`[data-testid="org-request-tree-row"][data-thread-id="${ROUTE}"]`)).toBeVisible()
  await expect(row(page, PLAIN).getByTestId('org-request-tree-counts')).not.toBeEmpty()
  await shot(page, 'tree')

  // A row opens its card: back to List, the card in view and marked.
  await row(page, P_KIDS[2]).getByTestId('org-request-tree-open').first().click()
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect(card(page, P_KIDS[2])).toHaveAttribute('data-focused', 'true')
  await expect(card(page, P_KIDS[2])).toBeInViewport()
  expect(String(await pressed(listKey(page)))).toBe('true')

  // A named parent's row opens its first sub-thread's card.
  await treeKey(page).click()
  await row(page, NAMED).getByTestId('org-request-tree-open').first().click()
  await expect(card(page, VAN)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, VAN)).toBeInViewport()

  // The pick is kept: a reload comes back on the Tree.
  await treeKey(page).click()
  await expect(page.getByTestId('org-threads-tree')).toBeVisible()
  await page.reload()
  // The page comes back on the node it showed (it may take its time to load).
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(project), { timeout: 30_000 })
  await openLead(page, project)
  await expect(page.getByTestId('org-threads-tree')).toBeVisible({ timeout: 20_000 })

  // Twenty quick switches (his clicks, made up at random): each ends where it was picked.
  let seed = 7
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  let last: 'list' | 'tree' = 'tree'
  for (let i = 0; i < 20; i++) {
    last = rand() < 0.5 ? 'list' : 'tree'
    await (last === 'list' ? listKey(page) : treeKey(page)).click()
  }
  if (last === 'tree') await expect(page.getByTestId('org-threads-tree')).toBeVisible()
  else { await expect(page.getByTestId('org-threads-tree')).toHaveCount(0); await expect(card(page, P_KIDS[0])).toBeVisible() }
  expect(errors).toEqual([])
}

test('List / Tree on the cards at 1440x900: the tree, a row opens its card, kept, quick switches, off', async ({ page }) => {
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, HIS)
  await loadHome(page)
  await walk(page, PROJECTS.wide)
  // Off, on the Tree: no switch, the cards drawn.
  await treeKey(page).click()
  await expect(page.getByTestId('org-threads-tree')).toBeVisible()
  await flags.set({ threads_cards_tree: false })
  await expect(page.getByTestId('org-threads-view-tree')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect(card(page, P_KIDS[0])).toBeVisible()
  // With threads_layers off the same, whatever the switch says.
  await flags.set({ threads_cards_tree: true, threads_layers: false })
  await expect(page.getByTestId('org-threads-view-tree')).toHaveCount(0, { timeout: 20_000 })
  await expect(card(page, P_KIDS[0])).toBeVisible()
  await flags.set({ threads_layers: true })
  await expect(page.getByTestId('org-threads-tree')).toBeVisible({ timeout: 20_000 })
})

test('the same at 800 wide', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, HIS)
  await loadHome(page)
  await walk(page, PROJECTS.narrow)
})

test('the same at 390 wide (a phone)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, HIS)
  await loadHome(page)
  await walk(page, PROJECTS.phone)
})
