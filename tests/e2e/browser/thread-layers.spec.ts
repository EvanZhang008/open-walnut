/**
 * Threads under a parent (experiment threads_layers, variant A: a parent thread is one card and its
 * branches are rows inside it; core/org/thread-layers-view.ts, web/src/components/org/ThreadParentCard.tsx).
 * Real clicks only after the first load, in a node's grouped Threads (brief_off, the view the user
 * runs), at 1440x900 and at 800 wide, with a parent of 20 branches:
 *  - rule 10: folded, the card shows the rows with something new and "N more"; its head lists 10
 *    rows, then "Show 10 more"; a row opens the branch in place as its card, its × folds it back,
 *    its Acknowledge takes the row out of the card;
 *  - rule 4: a group's count counts threads, never the card; rule 6: the card sits in To review;
 *  - rule 5: the branch waiting on him is its own card in Needs you, "Belongs to" jumps to the parent
 *    card, its row in the card says "In Needs you" and "Go there" jumps back;
 *  - rule 9: a branch that moved to another lead's list is a row with that lead's name;
 *  - rule 8: Acknowledge all acknowledges only the rows with a result;
 *  - rule 7: a named parent goes when its last other branch closes; the last one is a card "Under";
 *  - Move under... and Take out from the card menu, each with an Undo toast that puts it back exactly;
 *  - off: the same threads draw as plain cards, and the stored parents are kept.
 * The fixture is shared: this file makes its own projects and tasks, and puts the flags back.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
const SHOTS = 'test-results/thread-layers-shots'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
// Video: run with PW_VIDEO=1 (tests/e2e/browser/pw-video.ts).
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const hex = (n: number) => n.toString(16).padStart(4, '0')
const P = 'th-00000000a000'
const NEEDS = 'th-00000000a001'
const RESULTS = ['th-00000000a002', 'th-00000000a003', 'th-00000000a004']
const WORKING = Array.from({ length: 15 }, (_, i) => `th-00000000b${hex(i).slice(1)}`)
const MOVED = 'th-00000000a005'
const NAMED = 'tp-00000000c000'
const VAN = 'th-00000000c001'
const DESKS = 'th-00000000c002'
const PLAIN = 'th-00000000d001'
const LONE = 'th-00000000e001'
const GARDEN = 'tp-00000000e000'

async function send<T>(request: APIRequestContext, method: 'post' | 'put' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

interface Stored { id: string; closed?: unknown; branchOf?: { id: string; name?: string; by: string } }
async function stored(request: APIRequestContext, lead: string): Promise<Stored[]> {
  return ((await (await request.get(`/api/v1/tasks/${lead}/threads?closed=all`)).json()) as { threads: Stored[] }).threads
}

/** One node's threads: a parent of 20 branches, a named parent of two, a lone branch, a plain thread. */
function threadsFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: at(1), via: 'said' } })
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
    ...extra,
  })
  return { version: 1, taskId: lead, threads: [
    thread(P, 'Release the spring catalogue', 'working', 40),
    thread(NEEDS, 'Pick the cover photo', 'needs', 90, under(P)),
    thread(RESULTS[0], 'Check the print costs', 'answered', 80, under(P)),
    thread(RESULTS[1], 'Proof the index pages', 'answered', 70, under(P)),
    thread(RESULTS[2], 'Confirm the paper stock', 'answered', 60, under(P)),
    ...WORKING.map((id, i) => thread(id, `Translate chapter ${i + 1}`, i % 3 === 2 ? 'pending' : 'working', 20 + i, under(P))),
    thread(MOVED, 'Draw the new map', 'working', 30, {
      ...under(P), closed: { how: 'dropped', at: at(30), by: 'walnut', told: true },
      movedTo: { task: 'none', title: 'Design lead', at: at(30), by: 'walnut', kind: 'work' },
    }),
    thread(VAN, 'Book the van', 'answered', 50, under(NAMED, 'Office move')),
    thread(DESKS, 'Measure the desks', 'pending', 45, under(NAMED, 'Office move')),
    thread(LONE, 'Water the seedlings', 'working', 35, under(GARDEN, 'Garden plans')),
    thread(PLAIN, 'Rename the phone tab', 'answered', 55),
  ] }
}

async function seedLead(request: APIRequestContext, project: string): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threadsFile(lead)))
  return lead
}

const group = (page: Page, g: string) => page.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)
const parentCard = (page: Page, id: string) => page.locator(`[data-testid="org-thread-parent"][data-parent-id="${id}"]`)
const rowsOf = (page: Page, id: string) => parentCard(page, id).getByTestId('org-thread-branch').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
const cardsIn = (page: Page, g: string) => group(page, g).locator('[data-testid="org-thread"]').evaluateAll((els) => els.filter((e) => !e.closest('[data-testid="org-thread-parent"]')).map((e) => e.getAttribute('data-thread-id')))

async function openLead(page: Page, project: string): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-thread-groups')).toBeVisible({ timeout: 20_000 })
}

async function shot(page: Page, name: string, el?: ReturnType<Page['locator']>): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const w = page.viewportSize()?.width ?? 0
  await (el ?? page.getByTestId('org-detail')).screenshot({ path: `${SHOTS}/${name}-${w}.png` })
}

async function menuPick(page: Page, threadId: string, label: string): Promise<void> {
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`).first()
  await card.scrollIntoViewIfNeeded()
  await card.getByTestId('org-thread-layer-menu-btn').click()
  await page.getByTestId('org-thread-layer-menu').locator('[role^="menuitem"]', { hasText: label }).click()
}

async function walk(page: Page, request: APIRequestContext, project: string, lead: string, full: boolean): Promise<void> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await openLead(page, project)
  const big = parentCard(page, P)

  // Rule 6: the parent card sits in To review (its branches with a result), never Working.
  await expect(group(page, 'read').locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"]`)).toBeVisible()
  await expect(group(page, 'read').locator(`[data-testid="org-thread-parent"][data-parent-id="${NAMED}"]`)).toBeVisible()
  // Rule 4: To review counts its 5 threads, not its 3 entries.
  await expect(group(page, 'read').getByTestId('org-thread-group-count')).toHaveText('5')
  await expect(big.getByTestId('org-thread-parent-mark')).toHaveText('1 waiting on you, 3 new results')
  await expect(big.getByTestId('org-thread-parent-roll')).toHaveText('21 branches: 1 waiting on you, 3 with results, 16 in progress, 1 in other lists')

  // Rule 10, folded: the rows with something new, then the rest in one row.
  await expect.poll(() => rowsOf(page, P)).toEqual([NEEDS, ...RESULTS])
  await expect(big.getByTestId('org-thread-parent-rest')).toHaveText(/17 more in progress or in other lists/)
  await expect(big.locator(`[data-thread-id="${RESULTS[0]}"] [data-testid="org-thread-branch-line"]`)).toHaveText('Check the print costs: where it stands now.')
  await shot(page, 'folded')

  // Rule 5: the branch waiting on him is its own card in Needs you, marked; Show jumps to the parent card.
  const needsCard = group(page, 'needs').locator(`[data-testid="org-thread"][data-thread-id="${NEEDS}"]`)
  await expect(needsCard.getByTestId('org-thread-under')).toContainText('Belongs to “Release the spring catalogue”')
  await needsCard.getByTestId('org-thread-under-jump').click()
  await expect(big).toHaveAttribute('data-focused', 'true')
  await expect(big).toBeInViewport()
  // ... and its row in the card says it waits in Needs you; Go there jumps back.
  await expect(big.locator(`[data-thread-id="${NEEDS}"] [data-testid="org-thread-branch-needs"]`)).toHaveText('In Needs you')
  await big.locator(`[data-thread-id="${NEEDS}"] [data-testid="org-thread-branch-go"]`).click()
  await expect(needsCard).toHaveAttribute('data-focused', 'true')
  await expect(needsCard).toBeInViewport()

  // Rule 10, unfolded by its head: 10 rows, then Show 10 more, kept as his view choice.
  await big.getByTestId('org-thread-parent-head').click()
  await expect(big).toHaveAttribute('data-open', 'true')
  await expect.poll(async () => (await rowsOf(page, P)).length).toBe(10)
  await expect(big.getByTestId('org-thread-parent-more')).toHaveText(/Show 10 more.*11 more/)
  await shot(page, 'unfolded', big)
  await big.getByTestId('org-thread-parent-more').click()
  await expect.poll(async () => (await rowsOf(page, P)).length).toBe(20)
  await big.getByTestId('org-thread-parent-more').click()
  await expect.poll(async () => (await rowsOf(page, P)).length).toBe(21)
  await expect(big.getByTestId('org-thread-parent-more')).toHaveCount(0)
  // Rule 9: the branch that moved on is a row with that lead's name.
  await expect(big.locator(`[data-thread-id="${MOVED}"] [data-testid="org-thread-branch-moved"]`)).toHaveText("In Design lead's list")
  await shot(page, 'all-rows', big)
  await big.getByTestId('org-thread-parent-head').click()
  await expect.poll(() => rowsOf(page, P)).toEqual([NEEDS, ...RESULTS])

  // Rule 10: a row opens the branch in place as its card; its × folds it back to the row.
  const row = big.locator(`[data-testid="org-thread-branch"][data-thread-id="${RESULTS[1]}"]`)
  await row.getByTestId('org-thread-branch-open').click()
  const inPlace = big.getByTestId('org-thread-branch-card').locator(`[data-testid="org-thread"][data-thread-id="${RESULTS[1]}"]`)
  await expect(inPlace).toBeVisible()
  await expect(inPlace.getByTestId('org-thread-title')).toHaveText('Proof the index pages')
  await shot(page, 'open-in-place', big)
  await inPlace.getByTestId('org-thread-close').click()
  await expect(inPlace).toHaveCount(0)
  await expect(row).toBeVisible()
  // ... and its Acknowledge takes the row out of the card.
  await row.getByTestId('org-thread-branch-open').click()
  await inPlace.getByTestId('org-thread-ack').click()
  await expect.poll(() => rowsOf(page, P)).toEqual([NEEDS, RESULTS[0], RESULTS[2]])
  await expect(group(page, 'read').getByTestId('org-thread-group-count')).toHaveText('4')
  await expect.poll(async () => !!(await stored(request, lead)).find((t) => t.id === RESULTS[1])?.closed, { timeout: 15_000 }).toBe(true)
  if (!full) { expect(errors).toEqual([]); return }

  // Move under... from the card menu, with an Undo that puts it back exactly.
  await menuPick(page, PLAIN, 'Office move')
  await expect(page.getByText('Moved under “Office move”')).toBeVisible()
  // Folded, the named parent's card shows its two rows with a result; Measure the desks is in its "1 more".
  await expect.poll(() => rowsOf(page, NAMED)).toEqual([PLAIN, VAN])
  await expect(parentCard(page, NAMED).getByTestId('org-thread-parent-rest')).toHaveText(/1 more in progress/)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf?.id, { timeout: 15_000 }).toBe(NAMED)
  await shot(page, 'moved-under')
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await expect.poll(() => cardsIn(page, 'read')).toContain(PLAIN)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf, { timeout: 15_000 }).toBeUndefined()

  // Rule 8: Acknowledge all acknowledges the two rows with a result, nothing in progress.
  await big.getByTestId('org-thread-parent-ack-all').click()
  await expect.poll(async () => (await stored(request, lead)).filter((t) => [RESULTS[0], RESULTS[2]].includes(t.id) && t.closed).length, { timeout: 15_000 }).toBe(2)
  const open = (await stored(request, lead)).filter((t) => (WORKING.includes(t.id) || t.id === NEEDS || t.id === P) && !t.closed)
  expect(open.length).toBe(17)
  // Rule 6 again: with no result left, the card goes to Working (folded until he opens it).
  await expect(group(page, 'read').locator(`[data-parent-id="${P}"]`)).toHaveCount(0)
  await group(page, 'working').getByTestId('org-thread-group-head').click()
  await expect(group(page, 'working').locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"]`)).toBeVisible()

  // Rule 7: the named parent's result acknowledged, it goes; its last branch is a card "Under".
  await parentCard(page, NAMED).locator(`[data-thread-id="${VAN}"] [data-testid="org-thread-branch-open"]`).click()
  await parentCard(page, NAMED).locator(`[data-testid="org-thread"][data-thread-id="${VAN}"] [data-testid="org-thread-ack"]`).click()
  await expect(parentCard(page, NAMED)).toHaveCount(0)
  await group(page, 'waiting').getByTestId('org-thread-group-head').click()
  await expect(group(page, 'waiting').locator(`[data-thread-id="${DESKS}"] [data-testid="org-thread-under"]`)).toContainText('Under “Office move”')

  // Take out the lone branch, then Undo: back under its named parent, its name kept.
  const lone = group(page, 'working').locator(`[data-testid="org-thread"][data-thread-id="${LONE}"]`)
  await expect(lone.getByTestId('org-thread-under')).toContainText('Under “Garden plans”')
  await menuPick(page, LONE, 'Take out')
  await expect(lone.getByTestId('org-thread-under')).toHaveCount(0)
  await expect(page.getByText('Taken out of “Garden plans”')).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await expect(lone.getByTestId('org-thread-under')).toContainText('Under “Garden plans”')
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === LONE)?.branchOf?.name, { timeout: 15_000 }).toBe('Garden plans')
  await shot(page, 'after')

  // Off: plain cards again, and the stored parents kept.
  await send(request, 'put', '/api/config', { experimental: { threads_layers: false } })
  await expect(page.getByTestId('org-thread-parent')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByTestId('org-thread-under')).toHaveCount(0)
  await expect((await stored(request, lead)).find((t) => t.id === DESKS)?.branchOf?.id).toBe(NAMED)
  await send(request, 'put', '/api/config', { experimental: { threads_layers: true } })
  expect(errors).toEqual([])
}

const PROJECTS = { wide: `Catalogue wide ${STAMP}`, narrow: `Catalogue narrow ${STAMP}` }
const leads = { wide: '', narrow: '' }

test.beforeAll(async ({ request }) => {
  leads.wide = await seedLead(request, PROJECTS.wide)
  leads.narrow = await seedLead(request, PROJECTS.narrow)
  await send(request, 'put', '/api/config', { experimental: { brief_off: true, threads_layers: true } })
})

test.afterAll(async ({ request }) => {
  await request.put('/api/config', { data: { experimental: { brief_off: false, threads_layers: false } } })
  for (const id of made) await removeTask(request, id)
})

test('a parent card at 1440x900: every rule he can see, the menu moves, and off', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await loadHome(page)
  await walk(page, request, PROJECTS.wide, leads.wide, true)
})

test('the same parent card at 800 wide', async ({ page, request }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await isolateUiPrefs(page)
  await loadHome(page)
  await walk(page, request, PROJECTS.narrow, leads.narrow, false)
})
