/**
 * Threads under a parent (experiment threads_layers, variant A: a parent thread is one card and its
 * branches are rows inside it; core/org/thread-layers-view.ts, web/src/components/org/ThreadParentCard.tsx).
 * Real clicks only after the first load, in a node's grouped Threads (brief_off, the view the user
 * runs, with his switches: every_experiment and the Done group on, so the first group reads "To review"), at 1440x900
 * and at 800 wide, with a parent of 20 branches:
 *  - rule 10: folded, the card shows the rows with something new and "N more"; its head lists 10
 *    rows, then "Show 10 more"; a row opens the branch in place as its card, its × folds it back,
 *    its Acknowledge takes the row out of the card;
 *  - rule 4: a group's count counts threads, never the card; rule 6: the card sits in To review;
 *  - rule 5: the branch waiting on him is its own card in Needs you, "Belongs to" jumps to the parent
 *    card, its row in the card says "In Needs you" and "Open in Needs you" jumps back; only the latest
 *    destination is outlined; the row keeps the Needs you red dot in the flat layout too;
 *  - one summary line on the card (no badge beside it), its part waiting on him in red;
 *  - the dragged title stays inside the window and off the card it would go under;
 *  - rule 9: a branch that moved to another lead's list is a row with that lead's name;
 *  - rule 8: Acknowledge all acknowledges only the rows with a result;
 *  - rule 7: a named parent goes when its last other branch closes; the last one is a card "Under";
 *  - Move under... and Take out from the card menu, each with an Undo toast that puts it back exactly;
 *  - off: the same threads draw as plain cards, and the stored parents are kept;
 *  - with the close motion on too (threads_close_motion): Move under, Take out and a drop change a
 *    thread's look and never leave, so no grey copy is drawn in any frame and the list rests as it should.
 * The fixture is shared: this file makes its own projects and tasks; the switches that choose what
 * the page draws are pinned on its own pages (page-flags.ts), and the one the server acts on (the move
 * route's threads_layers gate) is held with every other spec that needs it (server-flags.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags, type PageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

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
/** The branch that just arrived: shown while folded, marked New. */
const ARRIVED = WORKING[14]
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

interface Stored { id: string; closed?: unknown; ackedAt?: string; branchOf?: { id: string; name?: string; by: string } }
/** He acknowledged it: closed, or (ack_means_known, one of his switches) Acknowledged while its work is open. */
const acked = (t: Stored | undefined) => !!t?.closed || !!t?.ackedAt
async function stored(request: APIRequestContext, lead: string): Promise<Stored[]> {
  return ((await (await request.get(`/api/v1/tasks/${lead}/threads?closed=all`)).json()) as { threads: Stored[] }).threads
}

/** One node's threads: a parent of 20 branches, a named parent of two, a lone branch, a plain thread. */
function threadsFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  // Hung there two days ago: none is new to him, but the one that just arrived (ARRIVED).
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  const under = (id: string, name?: string, when = old) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: when, via: 'said' } })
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
    ...WORKING.map((id, i) => thread(id, `Translate chapter ${i + 1}`, i % 3 === 2 ? 'pending' : 'working', 20 + i, under(P, undefined, id === ARRIVED ? at(170) : old))),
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

async function seedLead(request: APIRequestContext, project: string, threads: (lead: string) => unknown = threadsFile): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threads(lead)))
  return lead
}

/** The Needs you red (--error), as the browser reports it. */
const RED = 'rgb(255, 59, 48)'
/**
 * His switches as he runs them: every experiment on (Settings' first switch) and the ones that keep
 * their own switch set on by him, Threads' Done group with its rule among them (so the first group
 * reads "To review"); the layers.
 */
const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true }
const group = (page: Page, g: string) => page.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)
const parentCard = (page: Page, id: string) => page.locator(`[data-testid="org-thread-parent"][data-parent-id="${id}"]`)
const rowsOf = (page: Page, id: string) => parentCard(page, id).getByTestId('org-thread-branch').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
const cardsIn = (page: Page, g: string) => group(page, g).locator('[data-testid="org-thread"]').evaluateAll((els) => els.filter((e) => !e.closest('[data-testid="org-thread-parent"]')).map((e) => e.getAttribute('data-thread-id')))

/** The flat layout's node (the Brief on): a parent whose branches are all in progress but one waiting on him. */
function flatFile(lead: string) {
  const full = threadsFile(lead)
  // The parent and its branches in progress put aside till tomorrow: they sit in the folded Snoozed list.
  const until = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
  const quiet = (t: Record<string, unknown>) => ({ ...t, snoozed: { until, at: new Date().toISOString(), by: 'human' } })
  return { ...full, threads: full.threads.filter((t) => [P, NEEDS, WORKING[0], WORKING[1]].includes(t.id)).map((t) => (t.id === NEEDS ? t : quiet(t))) }
}

async function openLead(page: Page, project: string, groups = true): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId(groups ? 'org-thread-groups' : 'org-threads')).toBeVisible({ timeout: 20_000 })
}

async function shot(page: Page, name: string, el?: ReturnType<Page['locator']>): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const w = page.viewportSize()?.width ?? 0
  await (el ?? page.getByTestId('org-detail')).screenshot({ path: `${SHOTS}/${name}-${w}.png` })
}

/** The viewport as he sees it, at most 1280 wide (it is never wider here). */
async function viewShot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()?.width ?? 0}.png` })
}

/** The card's menu open on its Move under... list (a listbox of its own, with a filter box once long). */
async function openPlaces(page: Page, threadId: string) {
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`).first()
  await card.scrollIntoViewIfNeeded()
  await card.getByTestId('org-thread-layer-menu-btn').click()
  await page.getByTestId('org-thread-layer-menu').locator('[role^="menuitem"]', { hasText: 'Move under' }).click()
  const list = page.getByRole('listbox', { name: /^Put ".*" under$/ })
  await expect(list).toBeVisible()
  return list
}

/** Pick `label` from the card's menu: a place from the Move under... list, or the Take out row. */
async function menuPick(page: Page, threadId: string, label: string): Promise<void> {
  if (label === 'Take out') {
    const card = page.locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`).first()
    await card.scrollIntoViewIfNeeded()
    await card.getByTestId('org-thread-layer-menu-btn').click()
    await page.getByTestId('org-thread-layer-menu').locator('[role^="menuitem"]', { hasText: label }).click()
    return
  }
  const list = await openPlaces(page, threadId)
  await list.getByRole('option', { name: label }).click()
}

async function walk(page: Page, request: APIRequestContext, project: string, lead: string, full: boolean, flags: PageFlags): Promise<void> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await openLead(page, project)
  const big = parentCard(page, P)

  // Rule 6: the parent card sits in To review (its branches with a result), never Working.
  await expect(group(page, 'read').locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"]`)).toBeVisible()
  await expect(group(page, 'read').locator(`[data-testid="org-thread-parent"][data-parent-id="${NAMED}"]`)).toBeVisible()
  // With his switches the group reads To review (threads_done_group, which he turned on).
  await expect(group(page, 'read').locator('.org-thread-group-label')).toHaveText('To review')
  // Rule 4: To review counts its 5 threads, not its 3 entries.
  await expect(group(page, 'read').getByTestId('org-thread-group-count')).toHaveText('5')
  // Its 20 branches in one summary line, said once (2026-12-02 review: a badge said them again);
  // the parent's own thread is no branch; the part waiting on him is red, the new one stays.
  await expect(big.getByTestId('org-thread-parent-mark')).toHaveCount(0)
  await expect(big.getByTestId('org-thread-parent-roll')).toHaveText('20 branches: 1 waiting on you, 3 with results, 15 in progress, 1 in other lists, 1 new')
  await expect(big.getByTestId('org-thread-parent-needs')).toHaveCSS('color', RED)

  // Rule 10, folded: the rows with something new (the one that just arrived marked New), then the rest in one row.
  await expect.poll(() => rowsOf(page, P)).toEqual([NEEDS, ...RESULTS, ARRIVED])
  await expect(big.locator(`[data-thread-id="${ARRIVED}"] [data-testid="org-thread-branch-new"]`)).toHaveText('New')
  await expect(big.getByTestId('org-thread-parent-rest')).toHaveText(/15 more in progress or in other lists/)
  // The parent's own thread from the head: its latest line, opened in place and closed again.
  await expect(big.getByTestId('org-thread-parent-self')).toContainText('Release the spring catalogue: where it stands now.')
  await big.getByTestId('org-thread-parent-self-open').click()
  await expect(big.locator(`[data-testid="org-thread-branch-card"][data-thread-id="${P}"] [data-testid="org-thread-title"]`)).toHaveText('Release the spring catalogue')
  await big.getByTestId('org-thread-parent-self-open').click()
  await expect(big.locator(`[data-testid="org-thread-branch-card"][data-thread-id="${P}"]`)).toHaveCount(0)
  await expect(big.locator(`[data-thread-id="${RESULTS[0]}"] [data-testid="org-thread-branch-line"]`)).toHaveText('Check the print costs: where it stands now.')
  // The picture starts at the card's head, its one summary line in view (at 800 wide the pane is short).
  await big.getByTestId('org-thread-parent-head').scrollIntoViewIfNeeded()
  await shot(page, 'folded')

  // Rule 5: the branch waiting on him is its own card in Needs you, marked; Show jumps to the parent card.
  const needsCard = group(page, 'needs').locator(`[data-testid="org-thread"][data-thread-id="${NEEDS}"]`)
  await expect(needsCard.getByTestId('org-thread-under')).toContainText('Belongs to “Release the spring catalogue”')
  await needsCard.getByTestId('org-thread-under-jump').click()
  await expect(big).toHaveAttribute('data-focused', 'true')
  await expect(big).toBeInViewport()
  // ... and its row in the card says it waits in Needs you; Open in Needs you jumps back.
  await expect(big.locator(`[data-thread-id="${NEEDS}"] [data-testid="org-thread-branch-needs"]`)).toHaveText('In Needs you')
  const go = big.locator(`[data-thread-id="${NEEDS}"] [data-testid="org-thread-branch-go"]`)
  await expect(go).toHaveText('Open in Needs you')
  await go.click()
  await expect(needsCard).toHaveAttribute('data-focused', 'true')
  await expect(needsCard).toBeInViewport()
  // Only the latest destination is outlined: the second jump cleared the first.
  await expect(big).not.toHaveAttribute('data-focused', 'true')
  await expect(page.locator('[data-focused="true"]')).toHaveCount(1)

  // Rule 10, unfolded by its head: 10 rows, then Show 10 more, kept as his view choice.
  await big.getByTestId('org-thread-parent-head').click()
  await expect(big).toHaveAttribute('data-open', 'true')
  await expect.poll(async () => (await rowsOf(page, P)).length).toBe(10)
  await expect(big.getByTestId('org-thread-parent-more')).toHaveText('Show the last 10')
  await shot(page, 'unfolded', big)
  await big.getByTestId('org-thread-parent-more').click()
  await expect.poll(async () => (await rowsOf(page, P)).length).toBe(20)
  await expect(big.getByTestId('org-thread-parent-more')).toHaveCount(0)
  // Rule 9: the branch that moved on is a row with that lead's name.
  const movedRow = big.locator(`[data-thread-id="${MOVED}"] [data-testid="org-thread-branch-moved"]`)
  await expect(movedRow).toHaveText("In Design lead's list")
  // The last rows, as the pane shows them (a picture of the viewport: the card is taller than the pane).
  await movedRow.scrollIntoViewIfNeeded()
  await viewShot(page, 'all-rows-end')
  await big.getByTestId('org-thread-parent-head').click()
  // Unfolded once, the arrival is seen: folded again, only what waits on him or has a result.
  await expect.poll(() => rowsOf(page, P)).toEqual([NEEDS, ...RESULTS])

  // Rule 10: a row opens the branch in place as its card; its × folds it back to the row.
  const row = big.locator(`[data-testid="org-thread-branch"][data-thread-id="${RESULTS[1]}"]`)
  await row.getByTestId('org-thread-branch-open').click()
  const inPlace = big.getByTestId('org-thread-branch-card').locator(`[data-testid="org-thread"][data-thread-id="${RESULTS[1]}"]`)
  await expect(inPlace).toBeVisible()
  await expect(inPlace.getByTestId('org-thread-title')).toHaveText('Proof the index pages')
  // Its title stays in view inside the pane, with its actions as far as they fit (at 800 wide too).
  await expect(inPlace.getByTestId('org-thread-title')).toBeInViewport()
  // The jump's outline is brief (FOCUS_MARK_MS): by now no card is outlined.
  await expect(page.locator('[data-focused="true"]')).toHaveCount(0)
  await viewShot(page, 'open-in-place')
  await inPlace.getByTestId('org-thread-close').click()
  await expect(inPlace).toHaveCount(0)
  await expect(row).toBeVisible()
  // ... and its Acknowledge takes the row out of the card.
  await row.getByTestId('org-thread-branch-open').click()
  await inPlace.getByTestId('org-thread-ack').click()
  await expect.poll(() => rowsOf(page, P)).toEqual([NEEDS, RESULTS[0], RESULTS[2]])
  await expect(group(page, 'read').getByTestId('org-thread-group-count')).toHaveText('4')
  await expect.poll(async () => acked((await stored(request, lead)).find((t) => t.id === RESULTS[1])), { timeout: 15_000 }).toBe(true)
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
  await expect.poll(async () => (await stored(request, lead)).filter((t) => [RESULTS[0], RESULTS[2]].includes(t.id) && acked(t)).length, { timeout: 15_000 }).toBe(2)
  const open = (await stored(request, lead)).filter((t) => (WORKING.includes(t.id) || t.id === NEEDS || t.id === P) && !acked(t))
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

  // Drag (the design's other way): the lone card by its grip onto the parent card, then Undo.
  const grip = lone.getByTestId('org-thread-layer-grip')
  const target = big.getByTestId('org-thread-parent-head')
  await grip.scrollIntoViewIfNeeded()
  const from = (await grip.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y - 12, { steps: 4 })
  await target.scrollIntoViewIfNeeded()
  const to = (await target.boundingBox())!
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 12 })
  await expect(big).toHaveAttribute('data-drop-target', 'true')
  // The dragged title: inside the window, and off the card it would go under (its title and summary readable).
  const chip = (await page.getByTestId('org-thread-layer-drag').boundingBox())!
  const view = page.viewportSize()!
  expect(chip.x >= 0 && chip.y >= 0 && chip.x + chip.width <= view.width && chip.y + chip.height <= view.height).toBe(true)
  for (const part of ['org-thread-parent-title', 'org-thread-parent-roll']) {
    const box = (await big.getByTestId(part).boundingBox())!
    expect(chip.y + chip.height <= box.y || chip.y >= box.y + box.height, part).toBe(true)
  }
  await viewShot(page, 'drag')
  await page.mouse.up()
  await expect(page.getByText('Moved under “Release the spring catalogue”')).toBeVisible()
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === LONE)?.branchOf?.id, { timeout: 15_000 }).toBe(P)
  await page.getByRole('button', { name: 'Undo' }).first().click()
  // Back as it was: under its named parent, hung there by the node, not by him.
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === LONE)?.branchOf, { timeout: 15_000 }).toMatchObject({ id: GARDEN, name: 'Garden plans', by: 'node' })

  // Off (said alone: every_experiment never turns an experiment on that he set off): plain cards again, and the stored parents kept.
  await flags.set({ threads_layers: false })
  await expect(page.getByTestId('org-thread-parent')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByTestId('org-thread-under')).toHaveCount(0)
  await expect((await stored(request, lead)).find((t) => t.id === DESKS)?.branchOf?.id).toBe(NAMED)
  await flags.set({ threads_layers: true })
  expect(errors).toEqual([])
}

/** A node with 30 open threads, long titles, each answered (so each is a card in To review). */
const MANY = Array.from({ length: 30 }, (_, i) => `th-00000000f${hex(i).slice(1)}`)
const manyTitle = (i: number) => `Order batch ${i + 1}: confirm the delivery window with the supplier and check the invoice against the quote`
function manyFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  return { version: 1, taskId: lead, threads: MANY.map((id, i) => ({
    id, title: manyTitle(i), titled: true, state: 'answered', reply: `Batch ${i + 1}: where it stands now.`, createdAt: at(0), updatedAt: at(10 + i),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(9 + i), text: `Batch ${i + 1}?`, via: 'chat', answer: { at: at(10 + i), text: `Batch ${i + 1}: the answer is in.` } }],
  })) }
}

const PROJECTS = { wide: `Catalogue wide ${STAMP}`, narrow: `Catalogue narrow ${STAMP}`, flat: `Catalogue flat ${STAMP}`, many: `Catalogue many ${STAMP}`, moves: `Catalogue moves ${STAMP}` }
const leads = { wide: '', narrow: '', flat: '', many: '', moves: '' }
/** What these pages draw by: his switches and grouped Threads (the Brief off), pinned on each page (page-flags.ts). */
const VIEW = { ...HIS, brief_off: true }
let release: RestoreServerFlags | undefined

test.beforeAll(async ({ request }) => {
  leads.wide = await seedLead(request, PROJECTS.wide)
  leads.narrow = await seedLead(request, PROJECTS.narrow)
  leads.flat = await seedLead(request, PROJECTS.flat, flatFile)
  leads.many = await seedLead(request, PROJECTS.many, manyFile)
  leads.moves = await seedLead(request, PROJECTS.moves, manyFile)
  // The one switch the server acts on here (its move route's gate), held with every spec that needs it (server-flags.ts).
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { threads_layers: true })
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made) await removeTask(request, id)
})

test('a parent card at 1440x900: every rule he can see, the menu moves, and off', async ({ page, request }) => {
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, VIEW)
  await loadHome(page)
  await walk(page, request, PROJECTS.wide, leads.wide, true, flags)
})

test('the same parent card at 800 wide', async ({ page, request }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, VIEW)
  await loadHome(page)
  await walk(page, request, PROJECTS.narrow, leads.narrow, false, flags)
})

test('the flat layout (the Brief on): Show on the Needs you card opens the folded list and brings the parent card into view', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, { ...VIEW, brief_off: false })
  await loadHome(page)
  await openLead(page, PROJECTS.flat, false)
  const big = parentCard(page, P)
  // The parent card sits in the folded Snoozed list: not drawn yet.
  await expect(page.getByTestId('org-thread-list-snoozed')).toHaveCount(0)
  await expect(big).toHaveCount(0)
  const needsCard = page.getByTestId('org-thread-list').locator(`[data-testid="org-thread"][data-thread-id="${NEEDS}"]`)
  await expect(needsCard.getByTestId('org-thread-under')).toContainText('Belongs to “Release the spring catalogue”')
  await needsCard.getByTestId('org-thread-under-jump').click()
  await expect(page.getByTestId('org-thread-list-snoozed').locator(`[data-testid="org-thread-parent"][data-parent-id="${P}"]`)).toBeVisible()
  await expect(big).toHaveAttribute('data-focused', 'true')
  await expect(big).toBeInViewport()
  // Its row waiting on him keeps the Needs you red dot here too, by its kind, not its list.
  await expect(big.locator(`[data-testid="org-thread-branch"][data-thread-id="${NEEDS}"] .org-thread-branch-dot`)).toHaveCSS('background-color', RED)
  await viewShot(page, 'flat-reveal')
})

/** A close motion copy drawn in a frame: which thread, its look a frame before and now, and what stood around it. */
interface Seen { id: string; before: string; after: string; act: string; msSinceAct: number; scrolledPx: number; focusInCopy: boolean }

/**
 * Every close motion copy (`thread-leaving`) drawn in a frame from now on, once each, with what
 * names its case when one shows: the thread's look (card, row, expanded branch, parent card, in a
 * folded parent's "N more", none) the frame before and at that frame, the last action and how long
 * ago it was, how far the list scrolled since, and whether the focus was in the copy.
 */
async function watchLeaving(page: Page): Promise<{ act: (what: string) => Promise<void>; seen: () => Promise<Seen[]> }> {
  await page.evaluate(() => {
    const w = window as unknown as { __leaving: Seen[]; __act: { what: string; at: number; top: number } }
    const seen: Seen[] = []
    w.__leaving = seen
    w.__act = { what: 'none', at: performance.now(), top: 0 }
    const noted = new WeakSet<Element>()
    const box = () => {
      let b = document.querySelector('[data-testid="org-threads"]')?.parentElement ?? null
      while (b && !/auto|scroll/.test(getComputedStyle(b).overflowY)) b = b.parentElement
      return b
    }
    ;(window as unknown as { __box: typeof box }).__box = box
    const live = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel)).filter((e) => !e.closest('[data-leaving]'))
    const looks = () => {
      const m = new Map<string, string>()
      const add = (id: string | undefined, look: string) => { if (id) m.set(id, m.has(id) ? `${m.get(id)}+${look}` : look) }
      for (const e of live('[data-testid="org-thread"][data-thread-id]')) add(e.dataset.threadId, e.closest('[data-testid="org-thread-branch-card"]') ? 'expanded branch' : 'card')
      for (const e of live('[data-testid="org-thread-branch"][data-thread-id]')) add(e.dataset.threadId, 'row')
      for (const e of live('[data-testid="org-thread-parent"]')) {
        add(e.dataset.parentId, 'parent')
        const drawn = new Set(Array.from(e.querySelectorAll<HTMLElement>('[data-thread-id]')).map((x) => x.dataset.threadId))
        for (const id of (e.dataset.branches ?? '').split(' ')) if (id && !drawn.has(id)) add(id, 'in N more')
      }
      return m
    }
    let prev = looks()
    const tick = () => {
      const now = looks()
      for (const g of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="thread-leaving"]'))) {
        if (noted.has(g)) continue
        noted.add(g)
        const id = g.dataset.leavingId ?? g.querySelector<HTMLElement>('[data-leaving-id]')?.dataset.leavingId ?? '?'
        const focus = document.activeElement
        seen.push({
          id, before: prev.get(id) ?? 'none', after: now.get(id) ?? 'none', act: w.__act.what,
          msSinceAct: Math.round(performance.now() - w.__act.at), scrolledPx: Math.round((box()?.scrollTop ?? 0) - w.__act.top),
          focusInCopy: !!focus && focus !== document.body && g.contains(focus),
        })
      }
      prev = now
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return {
    act: (what) => page.evaluate((what) => {
      const w = window as unknown as { __act: { what: string; at: number; top: number }; __box: () => HTMLElement | null }
      w.__act = { what, at: performance.now(), top: w.__box()?.scrollTop ?? 0 }
    }, what),
    seen: () => page.evaluate(() => [...(window as unknown as { __leaving: Seen[] }).__leaving]),
  }
}

// With the close motion on too: a thread still drawn after a layer change (a card that became a
// row, a row that became a card, a card dropped under a parent) never leaves, so no grey copy plays
// and nothing keeps its room.
test('with the close motion on, Move under, Take out and a drop play no leave', async ({ page, request }, info) => {
  // A node of its own each run (a repeat starts from the threads as seeded).
  const project = `Catalogue motion ${STAMP} ${info.repeatEachIndex}`
  const lead = await seedLead(request, project)
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  // What the page draws by is pinned on it (page-flags.ts): his switches, grouped Threads, and the close motion.
  await pinPageFlags(page, { ...VIEW, threads_close_motion: true })
  // A server that answers a move late: its redraw lands well after the click that asked for it.
  await page.route('**/threads/*', async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 700))
    await route.continue()
  })
  await loadHome(page)
  await openLead(page, project)
  const leaving = await watchLeaving(page)
  const rested = async () => {
    await expect(page.locator('[data-leaving]')).toHaveCount(0)
    const seen = await leaving.seen()
    expect(seen, `a grey copy was drawn: ${JSON.stringify(seen)}`).toEqual([])
  }

  // A card becomes a row of the parent card it moved under.
  await leaving.act('Move under')
  await menuPick(page, PLAIN, 'Office move')
  await expect.poll(() => rowsOf(page, NAMED)).toEqual([PLAIN, VAN])
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf?.id, { timeout: 15_000 }).toBe(NAMED)
  await page.waitForTimeout(800)
  await rested()

  // That row, opened in place, taken out again: a row becomes a card.
  await leaving.act('open the row')
  await parentCard(page, NAMED).locator(`[data-thread-id="${PLAIN}"] [data-testid="org-thread-branch-open"]`).click()
  await leaving.act('Take out')
  await menuPick(page, PLAIN, 'Take out')
  await expect(page.getByText('Taken out of “Office move”')).toBeVisible()
  await expect.poll(() => cardsIn(page, 'read')).toContain(PLAIN)
  await expect.poll(() => rowsOf(page, NAMED)).toEqual([VAN])
  await page.waitForTimeout(800)
  await rested()

  // A card dragged onto a parent card: it becomes one of its rows.
  const big = parentCard(page, P)
  const grip = page.locator(`[data-testid="org-thread"][data-thread-id="${PLAIN}"]`).first().getByTestId('org-thread-layer-grip')
  const target = big.getByTestId('org-thread-parent-head')
  // Both in view before the drag, so nothing scrolls under it.
  await target.scrollIntoViewIfNeeded()
  await grip.scrollIntoViewIfNeeded()
  await expect(target).toBeInViewport()
  const from = (await grip.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y - 12, { steps: 4 })
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 12 })
  await expect(big).toHaveAttribute('data-drop-target', 'true')
  await leaving.act('drop')
  await page.mouse.up()
  await expect(page.getByText('Moved under “Release the spring catalogue”')).toBeVisible()
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf?.id, { timeout: 15_000 }).toBe(P)
  await expect.poll(() => rowsOf(page, P)).toContain(PLAIN)
  expect(await cardsIn(page, 'read')).not.toContain(PLAIN)
  await page.waitForTimeout(800)
  await rested()
})

test('two moves in a row leave one Undo toast, and its Undo puts the latest move back', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page, PROJECTS.moves)
  // The newest cards first: batch 30 under batch 29, then batch 28 under batch 27.
  await menuPick(page, MANY[29], manyTitle(28))
  await expect(page.getByText(`Moved under “${manyTitle(28)}”`)).toBeVisible()
  const firstSeen = Date.now()
  await menuPick(page, MANY[27], manyTitle(26))
  await expect(page.getByText(`Moved under “${manyTitle(26)}”`)).toBeVisible()
  // One toast, naming the latest move: the first was taken down by the second, not left to expire
  // (a toast lives 8 s; on a box too slow to make both moves in that time the test cannot tell).
  const between = Date.now() - firstSeen
  test.skip(between > 6500, `the second move took ${between} ms: too slow to tell a replaced toast from an expired one`)
  // Counted now, not awaited: a waiting count would pass once the first toast expired by itself.
  expect(await page.getByText(/^Moved under /).count()).toBe(1)
  await expect.poll(async () => (await stored(request, leads.moves)).find((t) => t.id === MANY[27])?.branchOf?.id, { timeout: 15_000 }).toBe(MANY[26])
  expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(1)
  await viewShot(page, 'one-toast')
  await page.getByRole('button', { name: 'Undo' }).click()
  // The latest move is back; the earlier one stays (it has its Take out).
  await expect.poll(async () => (await stored(request, leads.moves)).find((t) => t.id === MANY[27])?.branchOf, { timeout: 15_000 }).toBeUndefined()
  expect((await stored(request, leads.moves)).find((t) => t.id === MANY[29])?.branchOf?.id).toBe(MANY[28])
})

for (const width of [1440, 1100, 800]) {
  test(`the Move under list holds at most 8 rows and scrolls inside itself at ${width} wide`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, VIEW)
    await loadHome(page)
    await openLead(page, PROJECTS.many)
    const list = await openPlaces(page, MANY[0])
    const view = page.viewportSize()!
    const box = (await list.boundingBox())!
    // 29 places, a filter box above them: never taller than 8 rows and the box, inside the window.
    expect(box.height).toBeLessThanOrEqual(8 * 30 + 44 + 8 + 2)
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height).toBe(true)
    // It hangs against the card's ⋯ button (below it, or above it near the window's foot), not at the window's edge.
    const btn = (await page.locator(`[data-testid="org-thread"][data-thread-id="${MANY[0]}"]`).first().getByTestId('org-thread-layer-menu-btn').boundingBox())!
    expect(Math.min(Math.abs(box.y - (btn.y + btn.height)), Math.abs(btn.y - (box.y + box.height)))).toBeLessThanOrEqual(16)
    await expect(list.getByRole('option')).toHaveCount(29)
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expect(list.getByRole('textbox')).toBeVisible()
    // The newest first, its full title readable (it wraps, never cut), and the last one reached by scrolling.
    await expect(list.getByRole('option').first()).toHaveText(manyTitle(29))
    const first = list.getByRole('option').first()
    expect(await first.locator('.wn-title').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const last = list.getByRole('option').last()
    await last.scrollIntoViewIfNeeded()
    await expect(last).toHaveText(manyTitle(1))
    await expect(last).toBeInViewport()
    expect(await list.evaluate((el) => el.scrollTop > 0)).toBe(true)
    await viewShot(page, 'places')
    if (width !== 800) { await page.keyboard.press('Escape'); await expect(list).toHaveCount(0); return }
    // Typing narrows it; the arrow key goes down to the match and Enter takes it.
    await list.getByRole('textbox').fill('batch 7:')
    await expect(list.getByRole('option')).toHaveCount(1)
    await list.getByRole('textbox').press('ArrowDown')
    await expect(list.getByRole('option').first()).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, leads.many)).find((t) => t.id === MANY[0])?.branchOf?.id, { timeout: 15_000 }).toBe(MANY[6])
  })
}
