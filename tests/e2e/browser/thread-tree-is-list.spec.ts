/**
 * The Tree of a node's Threads is its List (web/src/components/org/thread-cards-tree.tsx,
 * thread-cards-tree-model.ts inFamilies): the same groups, in the same order, every thread drawn by
 * the List's own folded row, each sub-thread under its parent with one more indent.
 *
 * The Tree must not be a separate view of rows in one color sorted only by time: threads that need a
 * decision would be scattered with no red mark, rows would carry a number that no card carries, and
 * nothing would name the task a thread comes from.
 *
 * The guard of the class, on one page with one set of made-up threads, real clicks only:
 *  - every group is opened, the List is read (each group, its threads in order, each thread's state
 *    word and dot), the Tree is read the same way, and the two are compared: the groups the Tree draws
 *    are the List's in the List's order, every thread is drawn once, a thread in no family keeps its
 *    place, and a family stands where its first member stands in the List;
 *  - what needs the user: the Tree's first group is Needs you, every thread the List draws there is there
 *    in the Tree, and its row carries the same word and the same red dot as its card;
 *  - a sub-thread stands right under its parent, further in than it; a named parent's name stands
 *    over its sub-threads;
 *  - no row carries a number of its own; a thread of a task below names that task, as its card does;
 *  - a row opens its card in the List.
 * The same comparison with groups folded (with every group open, a family that changes its group at a
 * fold would go unseen): each group is folded and opened again in the Tree,
 * and no other group's count or rows change.
 * And a row stands for its card: a card he snoozed in the List is greyed on its row with the card's
 * word and Undo (at 1280 and 390 wide, a parent with two sub-threads, one held; shots kept); a thread
 * that arrives while the Tree shows is behind no dot in the List; the sweep's key pressed in the Tree
 * goes to a card of the List and marks no row.
 * Shots of the Tree at 1440 and 390 wide and of the List at 1440 are kept for the review.
 * Made-up threads only, seeded per node; the page's switches are pinned on its own pages (page-flags.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
const SHOTS = 'test-results/thread-tree-is-list-shots'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const CATALOGUE = 'th-00000000a000'
const COVER = 'th-00000000a001'
const PRINT_LAYOUT = 'th-00000000a002'
const INDEX = 'th-00000000a003'
const SHED_PAINT = 'th-00000000a100'
const PAINT_SAMPLES = 'th-00000000a101'
const MODEL_LAMP = 'th-00000000a200'
const SEED_LIST = 'th-00000000a300'
const NAMED = 'tp-00000000c000'
const VAN = 'th-00000000c001'
const RETURNS_BOX = 'th-00000000c002'
const TOUR = 'th-00000000d100'
const ROUTE = 'th-00000000d101'
const BELOW = ['th-00000000b101', 'th-00000000b102']
/** Each sub-thread's parent (a thread, or the named parent). */
const PARENT_OF: Record<string, string> = { [COVER]: CATALOGUE, [PRINT_LAYOUT]: CATALOGUE, [INDEX]: CATALOGUE, [PAINT_SAMPLES]: SHED_PAINT, [VAN]: NAMED, [RETURNS_BOX]: NAMED, [ROUTE]: TOUR }
/** The node's own threads that need his decision; with the two of the task below, six. */
const NEEDS_OWN = [COVER, SHED_PAINT, MODEL_LAMP, SEED_LIST]

/** A decision with choices that still stands: what makes a thread his to decide (thread-status5.ts). */
const DECISION = { ask: 'Which one do we go with?', options: [{ id: 'o-first', label: 'The first', recommended: true }, { id: 'o-second', label: 'The second' }] }

function threadsFile(lead: string, without: readonly string[] = []) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: old, via: 'said' } })
  const shut = (min: number) => ({ closed: { how: 'acked', at: at(min), by: 'human' } })
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
    ...(state === 'needs' ? DECISION : {}),
    ...extra,
  })
  return { version: 1, taskId: lead, threads: [
    // A parent at work with a sub-thread that needs the user, one with a result and a closed one.
    thread(CATALOGUE, 'Release the spring catalogue', 'working', 40),
    thread(COVER, 'Pick the cover photo', 'needs', 90, under(CATALOGUE)),
    thread(PRINT_LAYOUT, 'Check the print layout', 'answered', 80, under(CATALOGUE)),
    thread(INDEX, 'Proof the index pages', 'answered', 70, { ...under(CATALOGUE), ...shut(75) }),
    // A parent that needs the user, its sub-thread at work.
    thread(SHED_PAINT, 'Choose the paint for the garden shed', 'needs', 100, {}),
    thread(PAINT_SAMPLES, 'Check the paint samples', 'working', 60, under(SHED_PAINT)),
    // Two more that need the user, on their own.
    thread(MODEL_LAMP, 'Choose the lamp for the lighthouse model', 'needs', 85),
    thread(SEED_LIST, 'Approve the autumn seed list', 'needs', 30),
    // Two sub-threads of a named parent.
    thread(VAN, 'Print the shelf labels', 'answered', 50, under(NAMED, 'Library shelves')),
    thread(RETURNS_BOX, 'Measure the returns box', 'pending', 45, under(NAMED, 'Library shelves')),
    // A closed parent with an open sub-thread.
    thread(TOUR, 'Plan the paper-boat race', 'answered', 20, shut(25)),
    thread(ROUTE, 'Which course for the second heat', 'answered', 95, under(TOUR)),
    // Plain ones: results, at work, closed.
    ...Array.from({ length: 4 }, (_, i) => thread(`th-00000000e00${i + 1}`, `Order batch ${i + 1}: confirm the delivery window`, 'answered', 10 + i)),
    ...Array.from({ length: 3 }, (_, i) => thread(`th-00000000e10${i + 1}`, `Draft the ${['welcome', 'pricing', 'returns'][i]} page`, 'working', 15 + i)),
    ...Array.from({ length: 3 }, (_, i) => thread(`th-00000000e20${i + 1}`, `Archive the ${['winter', 'autumn', 'summer'][i]} photos`, 'answered', 5 + i, shut(8 + i))),
  ].filter((t) => !without.includes(t.id)) }
}

/** The task below's own threads file: two threads waiting on him (what comes up to its leader). */
function belowFile(child: string) {
  const t0 = Date.now() - 2 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const thread = (id: string, title: string, min: number) => ({
    id, title, titled: true, state: 'needs', reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat' }],
    ...DECISION,
  })
  return { version: 1, taskId: child, threads: [thread(BELOW[0]!, 'Which paper weight for the cover', 30), thread(BELOW[1]!, 'Which of the two printer quotes', 20)] }
}

async function send<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

const seeded: string[] = []
async function seedLead(request: APIRequestContext, project: string, without: readonly string[] = []): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threadsFile(lead, without)))
  // A task below with Threads on and threads of its own: they come up to the lead's list as cards.
  const child = (await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Paper supply ${STAMP}`, project, source: 'local', parent_task_id: lead })).task.id
  made.push(child)
  const on = await request.patch(`/api/tasks/${child}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  fs.writeFileSync(`${walnutHome}/org/threads/${child}.json`, JSON.stringify(belowFile(child)))
  seeded.push(lead, child)
  return lead
}

async function openLead(page: Page, project: string): Promise<void> {
  const detail = page.getByTestId('org-detail')
  // A phone keeps the sidebar behind its Menu key.
  if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-threads')).toBeVisible({ timeout: 20_000 })
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()?.width ?? 0}.png` })
}

const LIST = '[data-testid="org-detail"] [data-testid="org-threads"]'
const listKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-list')
const treeKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-tree')
const treeRow = (page: Page, id: string) => page.locator(`${LIST} [data-testid="org-threads-tree"] li[data-thread-id="${id}"]`)

interface DrawnRow { id: string; depth: string | null; word: string; dot: string; left: number; title: string; from: string | null; folded: boolean }
interface DrawnGroup { group: string; label: string; rows: DrawnRow[] }

/** Every group the list draws, in order, with the threads drawn in it (no Watching copy): the same read for the List and the Tree. */
const drawn = (page: Page): Promise<DrawnGroup[]> => page.evaluate((list) => {
  const root = document.querySelector(list)!
  return Array.from(root.querySelectorAll<HTMLElement>('[data-testid="org-thread-group"]')).map((section) => ({
    group: section.dataset.group ?? '',
    label: section.querySelector('.org-thread-group-label')?.textContent ?? '',
    rows: Array.from(section.querySelectorAll<HTMLElement>('ul[data-testid="org-thread-list"] > li[data-thread-id]:not([data-copy])')).map((li) => {
      const state = li.querySelector<HTMLElement>('[data-testid="org-thread-state"]')
      const dot = state?.querySelector('i')
      return {
        id: li.dataset.threadId ?? '', depth: li.getAttribute('data-depth'),
        word: (state?.getAttribute('aria-label') ?? state?.textContent ?? '').trim(),
        dot: dot ? getComputedStyle(dot).backgroundColor : '',
        left: Math.round((li.querySelector('[data-testid="org-thread-state"]') ?? li).getBoundingClientRect().left),
        title: li.querySelector('[data-testid="org-thread-title"]')?.textContent ?? '',
        from: li.querySelector('[data-testid="org-thread-from"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
        folded: li.classList.contains('org-thread-folded'),
      }
    }),
  }))
}, LIST)

/** Opens every group that is folded, by its own head, until none is. */
async function openEveryGroup(page: Page): Promise<void> {
  const folded = page.locator(`${LIST} [data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]`)
  for (let i = 0; i < 12 && (await folded.count()) > 0; i++) {
    const before = await folded.count()
    await folded.first().click()
    await expect(folded).toHaveCount(before - 1)
  }
  await expect(folded).toHaveCount(0)
  // Every card past the list's first ones is drawn (cards-soon.tsx): none is a title only.
  await expect(page.locator(`${LIST} .is-soon`)).toHaveCount(0, { timeout: 30_000 })
}

const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true, threads_cards_tree: true, threads_conversation_status: true, brief_off: true }
/** With the switches that keep their own (experimental.ts ownSwitchOnly): a press greys its card in place, a card arriving in view waits behind a dot, every group folds, the sweep's bar. */
const HIS_STAYS = { ...HIS, threads_ack_stays: true, threads_close_motion: true, threads_feed_stable: true, threads_fold_by_state: true, threads_sweep: true }
const PROJECTS = { wide: `Tree is list ${STAMP}`, phone: `Tree is list phone ${STAMP}`, folds: `Tree folds ${STAMP}`, held: `Tree held ${STAMP}`, heldPhone: `Tree held phone ${STAMP}` }
/** The lead of each project, by its name. */
const LEADS: Record<string, string> = {}

let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // The server's switches: a task below's threads come up to its leader, and each thread carries its status from its conversations.
  release = await holdServerFlags(request, walnutHome, { threads_pop_up: true, threads_conversation_status: true })
  await seedLead(request, PROJECTS.wide)
  await seedLead(request, PROJECTS.phone)
  LEADS[PROJECTS.folds] = await seedLead(request, PROJECTS.folds)
  // The held walks: the catalogue with two sub-threads (one that needs him, one with a result).
  LEADS[PROJECTS.held] = await seedLead(request, PROJECTS.held, [INDEX])
  LEADS[PROJECTS.heldPhone] = await seedLead(request, PROJECTS.heldPhone, [INDEX])
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  for (const id of seeded) fs.rmSync(`${walnutHome}/org/threads/${id}.json`, { force: true })
  for (const id of made) {
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await expect.poll(async () => (await request.get('/api/config')).ok(), { timeout: 5000 }).toBe(true)
    }
  }
})

/** The family a thread is in: its parent's, or its own. */
const fam = (id: string) => PARENT_OF[id] ?? id
/** The families in the order drawn, each with the group it stands in (its first member's place). */
const families = (groups: DrawnGroup[]) => {
  const flat = groups.flatMap((g) => g.rows.map((r) => ({ g: g.group, id: r.id })))
  return flat.filter((x, i) => flat.findIndex((y) => fam(y.id) === fam(x.id)) === i).map((x) => `${x.g}:${fam(x.id)}`)
}

/** Each group's head as drawn: its group, whether it is open, and the count it says. */
const heads = (page: Page): Promise<Array<{ group: string; open: boolean; count: string }>> => page.evaluate((list) =>
  Array.from(document.querySelectorAll<HTMLElement>(`${list} [data-testid="org-thread-group"]`)).map((section) => ({
    group: section.dataset.group ?? '', open: section.dataset.open === 'true',
    count: section.querySelector('[data-testid="org-thread-group-count"]')?.textContent?.trim() ?? '',
  })), LIST)

/** The lead's list with its threads read, on a page with the user's switches. */
async function openList(page: Page, project: string): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, HIS_STAYS)
  await loadHome(page)
  await openLead(page, project)
  for (const id of BELOW) await expect(page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${id}"]`).first()).toBeAttached({ timeout: 30_000 })
  return errors
}

/** The Tree, every row of the List drawn in it. */
async function toTree(page: Page, rows: number): Promise<void> {
  await treeKey(page).click()
  await expect(page.getByTestId('org-threads-tree')).toBeVisible()
  await expect.poll(async () => (await drawn(page)).flatMap((g) => g.rows).length).toBe(rows)
}

/**
 * A card he snoozed in the List is held on its row in the Tree: greyed, with the card's word and its
 * Undo, under its parent beside the sub-thread that needs him. The shot is kept (`name`).
 */
async function heldWalk(page: Page, project: string, name: string): Promise<void> {
  const errors = await openList(page, project)
  await openEveryGroup(page)
  const listRows = (await drawn(page)).flatMap((g) => g.rows).length
  const card = page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${PRINT_LAYOUT}"]:not([data-copy])`).first()
  await card.scrollIntoViewIfNeeded()
  // Folded to its line by its word: opened by its own Show, as he would.
  if (await card.evaluate((el) => el.classList.contains('org-thread-folded'))) await card.getByTestId('org-thread-show').click()
  await expect(card).not.toHaveClass(/org-thread-folded/)
  // His Snooze, from the card: it greys where it stands and says so.
  await card.getByTestId('org-thread-snooze').click()
  const menu = page.getByTestId('org-thread-snooze-menu')
  await expect(menu).toBeVisible()
  await menu.getByRole('button', { name: '2h', exact: true }).click()
  await expect(menu).toHaveCount(0)
  await expect(card, 'the card he snoozed greys in place').toHaveAttribute('data-ack-stay', '', { timeout: 20_000 })
  const cardWord = (await card.locator('.thread-ack-stay-said').first().textContent())?.trim()
  expect(cardWord).toBe('Snoozed')
  const until = await card.getAttribute('data-ack-until')

  // The Tree: its row says what the card says.
  await toTree(page, listRows)
  const row = treeRow(page, PRINT_LAYOUT)
  await expect(row, 'the row is greyed as its card is').toHaveAttribute('data-ack-stay-box', '')
  await expect(row).toHaveAttribute('data-ack-until', until!)
  await expect(row.locator('.thread-ack-stay-said'), 'the row says the card\'s word').toHaveText(cardWord!)
  // The word is drawn, at every width: a check mark alone says Acknowledged, never Snoozed.
  expect(await row.locator('.thread-ack-stay-said').evaluate((el) => el.getBoundingClientRect().width), 'the word is on screen').toBeGreaterThan(20)
  await expect(row.getByTestId('thread-ack-stay-undo'), 'with the card\'s Undo').toBeVisible()
  await expect(row.getByTestId('org-thread-state'), 'no state word of a live thread on a held row').toHaveCount(0)
  // Under its parent, one indent in, beside the sub-thread that needs him, which is not greyed.
  const flat = (await drawn(page)).flatMap((g) => g.rows)
  const at = flat.findIndex((r) => r.id === CATALOGUE)
  expect(flat.slice(at + 1, at + 3).map((r) => r.id).sort(), 'the parent\'s two sub-threads stand under it').toEqual([PRINT_LAYOUT, COVER].sort())
  expect(flat.slice(at + 1, at + 3).map((r) => r.depth)).toEqual(['1', '1'])
  await expect(treeRow(page, COVER)).not.toHaveAttribute('data-ack-stay-box', '')
  const look = async (id: string) => treeRow(page, id).getByTestId('org-thread-title').evaluate((el) => getComputedStyle(el).color)
  expect(await look(PRINT_LAYOUT), 'a held row is drawn greyed, a live one is not').not.toBe(await look(COVER))
  // No row is wider than the pane.
  const pane = (await page.locator(LIST).boundingBox())!
  const wide = await page.getByTestId('org-threads-tree').evaluate((root, right) => Array.from(root.querySelectorAll<HTMLElement>('li[data-thread-id]')).filter((li) => li.getBoundingClientRect().right > right + 1).map((li) => li.dataset.threadId), pane.x + pane.width)
  expect(wide, 'rows wider than the pane').toEqual([])
  // Its Show is named by the word it shows and the title drawn.
  await expect(row.getByTestId('org-thread-show')).toHaveText('Show')
  await expect(row.getByTestId('org-thread-show')).toHaveAttribute('aria-label', 'Show the card of Check the print layout in the list')
  await treeRow(page, CATALOGUE).scrollIntoViewIfNeeded()
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${SHOTS}/${name}.png` })

  // His Undo, on the row: the thread is live again, on its row and on its card.
  await row.getByTestId('thread-ack-stay-undo').click()
  await expect(treeRow(page, PRINT_LAYOUT), 'the row is live again').not.toHaveAttribute('data-ack-stay-box', '', { timeout: 20_000 })
  await expect(treeRow(page, PRINT_LAYOUT).getByTestId('org-thread-state')).toHaveCount(1)
  expect(errors).toEqual([])
}

test.describe('at 1440 wide', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the Tree draws the List\'s groups in the List\'s order with the List\'s rows; what needs him leads, red; a sub-thread stands under its parent', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await isolateUiPrefs(page)
    await pinPageFlags(page, HIS)
    await loadHome(page)
    await openLead(page, PROJECTS.wide)
    for (const id of BELOW) await expect(page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${id}"]`).first()).toBeAttached({ timeout: 30_000 })

    // The List, every group open.
    await openEveryGroup(page)
    const list = await drawn(page)
    await shot(page, 'list')
    const listIds = list.flatMap((g) => g.rows.map((r) => r.id))
    expect(listIds.length, 'the made-up threads are all drawn').toBeGreaterThanOrEqual(24)
    expect(list[0]!.group).toBe('needs')
    const needs = list[0]!.rows.map((r) => r.id)
    // What he decides and what he reads stand in that one group under one word and one red dot.
    const decides = list[0]!.rows.filter((r) => r.word === 'Needs you').map((r) => r.id)
    const atWorkWithFamily = [CATALOGUE]
    expect(decides.length, 'at least five need his decision').toBeGreaterThanOrEqual(5)
    for (const id of [...NEEDS_OWN, ...BELOW]) expect(decides, id).toContain(id)
    for (const r of list[0]!.rows.filter((x) => !decides.includes(x.id) && !atWorkWithFamily.includes(x.id))) expect(r.word, `${r.id} is his to decide or to read`).toBe('Needs you')

    // The Tree: the same groups, the folds he opened still open.
    await treeKey(page).click()
    const tree = page.getByTestId('org-threads-tree')
    await expect(tree).toBeVisible()
    await expect(tree.getByTestId('org-threads-tree-hint')).toBeVisible()
    await expect(page.locator(`${LIST} [data-testid="org-thread-group"][data-open="false"]`)).toHaveCount(0)
    await expect.poll(async () => (await drawn(page)).flatMap((g) => g.rows).length).toBe(listIds.length)
    const rows = await drawn(page)
    await shot(page, 'tree')

    // Every thread once, each as the List's folded row.
    expect(rows.flatMap((g) => g.rows.map((r) => r.id)).sort()).toEqual([...listIds].sort())
    for (const r of rows.flatMap((g) => g.rows)) expect(r.folded, `${r.id} is the list's folded row`).toBe(true)
    // The groups the Tree draws are the List's, in the List's order, under the List's names.
    const order = list.map((g) => g.group)
    const treeOrder = rows.map((g) => g.group)
    expect(treeOrder, 'the Tree\'s groups in the List\'s order').toEqual(order.filter((g) => treeOrder.includes(g)))
    for (const g of rows) expect(g.label).toBe(list.find((x) => x.group === g.group)!.label)
    // A thread in no family keeps its place; a family stands where its first member stands in the List.
    expect(families(rows)).toEqual(families(list))

    // What needs him comes first: nothing the List draws in Needs you is anywhere else in the Tree.
    expect(rows[0]!.group).toBe('needs')
    const treeNeeds = rows[0]!.rows.map((r) => r.id)
    for (const id of needs) expect(treeNeeds, `${id} needs him: in the Tree's first group`).toContain(id)
    // Its row says so as its card does: the same word, the same dot, and that dot is red.
    const cardOf = new Map(list.flatMap((g) => g.rows).map((r) => [r.id, r]))
    for (const r of rows.flatMap((g) => g.rows)) {
      expect(r.word, `${r.id}: the row's word is its card's`).toBe(cardOf.get(r.id)!.word)
      expect(r.dot, `${r.id}: the row's dot is its card's`).toBe(cardOf.get(r.id)!.dot)
      expect(r.title, `${r.id}: the row's title is its card's, no number before it`).toBe(cardOf.get(r.id)!.title)
      expect(r.title).not.toMatch(/^T\d+\b/)
    }
    const red = rows[0]!.rows.find((r) => r.id === MODEL_LAMP)!.dot
    const [rr, gg, bb] = red.match(/\d+/g)!.map(Number) as [number, number, number]
    expect(rr > 150 && rr > gg + 60 && rr > bb + 60, `Needs you is marked red (${red})`).toBe(true)
    for (const id of decides) {
      expect(rows[0]!.rows.find((r) => r.id === id)!.dot, `${id} carries the red dot`).toBe(red)
      expect(rows[0]!.rows.find((r) => r.id === id)!.word, `${id} says it needs him`).toBe('Needs you')
    }
    const other = rows.flatMap((g) => g.rows).find((r) => !needs.includes(r.id) && r.id === `th-00000000e101`)!
    expect(other.dot, 'a thread at work is not red').not.toBe(red)

    // A sub-thread stands right under its parent, one indent in; the parent leads.
    const flat = rows.flatMap((g) => g.rows)
    for (const [parent, kids] of [[CATALOGUE, [COVER, PRINT_LAYOUT, INDEX]], [SHED_PAINT, [PAINT_SAMPLES]], [TOUR, [ROUTE]]] as const) {
      const at = flat.findIndex((r) => r.id === parent)
      expect(flat[at]!.depth, `${parent} is a parent`).toBe('0')
      expect(flat.slice(at + 1, at + 1 + kids.length).map((r) => r.id).sort(), `under ${parent}`).toEqual([...kids].sort())
      for (const kid of flat.slice(at + 1, at + 1 + kids.length)) {
        expect(kid.depth, kid.id).toBe('1')
        expect(kid.left, `${kid.id} is further in than its parent`).toBeGreaterThan(flat[at]!.left + 8)
      }
    }
    // The parent at work stands in Needs you with its sub-thread that needs him: the family is where the List shows it first.
    expect(treeNeeds).toContain(CATALOGUE)
    // A named parent: its name over its sub-threads, which stand together one indent in.
    const name = tree.getByTestId('org-thread-tree-name')
    await expect(name).toHaveCount(1)
    await expect(name).toHaveText('Library shelves')
    const van = flat.findIndex((r) => r.id === VAN)
    const desks = flat.findIndex((r) => r.id === RETURNS_BOX)
    expect(Math.abs(van - desks), 'the named parent\'s sub-threads stand together').toBe(1)
    expect([flat[van]!.depth, flat[desks]!.depth]).toEqual(['1', '1'])
    // A plain thread is not indented.
    expect(flat.find((r) => r.id === MODEL_LAMP)!.depth).toBe('0')

    // A thread of a task below names that task on its row, as its card does in the List.
    for (const id of BELOW) {
      expect(flat.find((r) => r.id === id)!.from, `${id} names its task`).toContain(`Paper supply ${STAMP}`)
      expect(cardOf.get(id)!.from, `${id}'s card names its task`).toContain(`Paper supply ${STAMP}`)
    }
    expect(flat.find((r) => r.id === MODEL_LAMP)!.from, 'a thread of this task names no other task').toBeNull()

    // A row opens its card in the List; back in the Tree, that row is the one marked.
    await treeRow(page, PAINT_SAMPLES).getByTestId('org-thread-show').click()
    await expect(tree).toHaveCount(0)
    const card = page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${PAINT_SAMPLES}"]`).first()
    await expect(card).toBeInViewport({ timeout: 20_000 })
    await expect(card).not.toHaveClass(/org-thread-folded/)
    await treeKey(page).click()
    await expect(treeRow(page, PAINT_SAMPLES)).toHaveAttribute('aria-current', 'true')
    await expect(page.locator(`${LIST} [data-testid="org-threads-tree"] li[aria-current="true"]`)).toHaveCount(1)
    await listKey(page).click()
    await expect(tree).toHaveCount(0)
    expect(errors).toEqual([])
  })
})

test.describe('at 390 wide (a phone)', () => {
  test.use({ viewport: { width: 390, height: 1500 } })

  test('the Tree on a phone: Needs you first, each row inside the pane, a sub-thread under its parent', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await isolateUiPrefs(page)
    await pinPageFlags(page, HIS)
    await loadHome(page)
    await openLead(page, PROJECTS.phone)
    for (const id of BELOW) await expect(page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${id}"]`).first()).toBeAttached({ timeout: 30_000 })
    const list = await drawn(page)
    await treeKey(page).click()
    const tree = page.getByTestId('org-threads-tree')
    await expect(tree).toBeVisible()
    await expect.poll(async () => (await drawn(page))[0]?.rows.length ?? 0).toBeGreaterThanOrEqual(5)
    const rows = await drawn(page)
    await shot(page, 'tree')
    expect(rows[0]!.group).toBe('needs')
    for (const r of list[0]!.rows) expect(rows[0]!.rows.map((x) => x.id), r.id).toContain(r.id)
    // The groups folded in the List are folded here too: the same folds.
    expect(rows.map((g) => g.group)).toEqual(list.map((g) => g.group).filter((g) => rows.some((x) => x.group === g)))
    // No row is wider than the pane.
    const pane = (await page.locator(LIST).boundingBox())!
    const wide = await tree.evaluate((root, right) => Array.from(root.querySelectorAll<HTMLElement>('li[data-thread-id]')).filter((li) => li.getBoundingClientRect().right > right + 1).map((li) => li.dataset.threadId), pane.x + pane.width)
    expect(wide, 'rows wider than the pane').toEqual([])
    const flat = rows.flatMap((g) => g.rows)
    const at = flat.findIndex((r) => r.id === CATALOGUE)
    expect(flat[at + 1]!.depth).toBe('1')
    expect(flat[at + 1]!.left).toBeGreaterThan(flat[at]!.left + 8)
    expect(errors).toEqual([])
  })
})

test.describe('with groups folded, at 1440 wide', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('a family\'s group never depends on what is folded: folding a group, and opening it again, moves no row and changes no count', async ({ page }) => {
    const errors = await openList(page, PROJECTS.folds)
    await openEveryGroup(page)
    const listRows = (await drawn(page)).flatMap((g) => g.rows).length
    await toTree(page, listRows)
    // The Tree with every group open: what each group holds, and the count its head says.
    const open = await drawn(page)
    const said = await heads(page)
    const rowsOf = (groups: DrawnGroup[]) => Object.fromEntries(groups.map((g) => [g.group, g.rows.map((r) => r.id)]))
    const counts = (h: Awaited<ReturnType<typeof heads>>) => Object.fromEntries(h.map((x) => [x.group, x.count]))
    expect(said.map((h) => h.group)).toEqual(open.map((g) => g.group))
    // The families that reach across groups are here: the parent at work stands in Needs you, the closed parent with its open sub-thread.
    expect(rowsOf(open).needs).toEqual(expect.arrayContaining([CATALOGUE, COVER, PRINT_LAYOUT, INDEX, SHED_PAINT, PAINT_SAMPLES]))
    const head = (g: string) => page.locator(`${LIST} [data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread-group-head"]`)
    const section = (g: string) => page.locator(`${LIST} [data-testid="org-thread-group"][data-group="${g}"]`)
    const folds: string[] = []
    for (const { group } of said) {
      // A group whose head folds it (every group with threads_fold_by_state; else the ones below those for him).
      if ((await head(group).getAttribute('aria-expanded')) === null) continue
      folds.push(group)
      await head(group).click()
      await expect(section(group)).toHaveAttribute('data-open', 'false')
      const now = await drawn(page)
      const nowSaid = await heads(page)
      // The same groups, each saying the same count: no family went to another group.
      expect(counts(nowSaid), `the counts with ${group} folded`).toEqual(counts(said))
      // Every other group draws the rows it drew, in their order; the folded one draws none.
      expect(rowsOf(now), `the rows with ${group} folded`).toEqual({ ...rowsOf(open), [group]: [] })
      await head(group).click()
      await expect(section(group)).toHaveAttribute('data-open', 'true')
      await expect.poll(async () => rowsOf(await drawn(page)), { message: `the rows with ${group} open again` }).toEqual(rowsOf(open))
      expect(counts(await heads(page))).toEqual(counts(said))
    }
    // A group that is for him, the one at work and one of what is over were each folded here.
    expect(folds).toEqual(expect.arrayContaining(['needs', 'working', 'done']))
    // Two folded at once, the one a family stands in and the one its parent came from: still nothing moves.
    for (const g of ['working', 'done']) { await head(g).click(); await expect(section(g)).toHaveAttribute('data-open', 'false') }
    expect(counts(await heads(page))).toEqual(counts(said))
    expect(rowsOf(await drawn(page))).toEqual({ ...rowsOf(open), working: [], done: [] })
    // The List under the same folds says the same groups; and its own counts are its own rows, as before the Tree.
    await listKey(page).click()
    await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
    for (const g of ['working', 'done']) await expect(section(g)).toHaveAttribute('data-open', 'false')
    expect(errors).toEqual([])
  })
})

test.describe('a row stands for its card, at 1280 wide', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('a card he snoozed in the List is greyed on its row in the Tree, with the card\'s word and Undo', async ({ page }) => {
    await heldWalk(page, PROJECTS.held, 'held-1280')
  })

  test('a thread that arrives while the Tree shows is behind no dot in the List', async ({ page, request }) => {
    // His own writes to the list (a card of a write of his lands at once for a while: api/own-thread-writes.ts).
    let wrote = Date.now()
    const note = (r: { method: () => string; url: () => string }) => { if (r.method() !== 'GET' && /\/threads(?:[-/?]|$)|\/human-inbox\//.test(new URL(r.url()).pathname)) wrote = Date.now() }
    page.on('request', note)
    page.on('requestfinished', note)
    const errors = await openList(page, PROJECTS.held)
    // He reads the List at its top, where what needs him starts: a card that arrives there would wait
    // behind a dot (useFeedHold.ts R1: its place in view, the group's head above it and cards below it).
    const needsHead = page.locator(`${LIST} [data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread-group-head"]`)
    await expect(needsHead).toBeInViewport()
    await treeKey(page).click()
    await expect(page.getByTestId('org-threads-tree')).toBeVisible()
    await expect(needsHead).toBeInViewport()
    await expect(treeRow(page, MODEL_LAMP)).toBeVisible()
    const before = (await drawn(page)).find((g) => g.group === 'needs')!.rows.length
    // What arrives now is no move of his: the page sent no write to the list for longer than one lets its cards land at once (OWN_MOVE_MS, 8 s).
    await expect.poll(() => Date.now() - wrote, { timeout: 60_000, intervals: [500], message: 'no write of his to the list in the last 8 s' }).toBeGreaterThan(8_500)
    // A thread that needs him arrives while he reads the Tree: its row is drawn there, first of its group.
    const { thread } = await send<{ thread: { id: string } }>(request, `/api/v1/tasks/${LEADS[PROJECTS.held]}/threads/open`, { title: `Book the courier ${STAMP}`, text: 'Which courier do we book for Friday?', from: 'node', state: 'needs' })
    await expect(treeRow(page, thread.id), 'its row in the Tree').toBeVisible({ timeout: 30_000 })
    await expect(treeRow(page, thread.id)).toBeInViewport()
    const inTree = (await drawn(page)).find((g) => g.group === 'needs')!.rows
    expect(inTree[0]!.id, 'the new row leads its group').toBe(thread.id)
    expect(inTree.length).toBe(before + 1)
    // Back in the List: he has seen it, so its card is drawn and nothing waits behind a dot.
    await listKey(page).click()
    await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
    await expect(page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${thread.id}"]:not([data-copy])`).first(), 'its card is drawn').toBeAttached({ timeout: 20_000 })
    await expect(page.locator(`${LIST} .is-soon`)).toHaveCount(0, { timeout: 30_000 })
    await expect(page.locator(`${LIST} .thread-feed-dot:not(.is-top)`), 'no card waits behind a dot').toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('the sweep\'s key pressed in the Tree goes to a card of the List and presses no row', async ({ page }) => {
    const errors = await openList(page, PROJECTS.held)
    await treeKey(page).click()
    const tree = page.getByTestId('org-threads-tree')
    await expect(tree).toBeVisible()
    await expect(tree.locator('li[aria-current="true"]')).toHaveCount(0)
    // The count key of the bar: on to the next card that needs him.
    const key = page.locator(`${LIST} [data-testid="thread-sweep-key"]`)
    await expect(key).toBeVisible({ timeout: 20_000 })
    await key.click()
    // The List shows, and the sweep's focus is on a card of it that needs him.
    await expect(tree).toHaveCount(0)
    const swept = () => page.evaluate(() => { const a = document.activeElement; return a instanceof HTMLElement && a.hasAttribute('data-sweep-at') && a.matches('[data-testid="org-thread"]') ? a.dataset.threadId ?? null : null })
    await expect.poll(swept, { timeout: 20_000, message: 'the sweep holds a card of the List' }).not.toBeNull()
    expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group')), 'a card of Needs you').toBe('needs')
    // No row was pressed: back in the Tree none is marked as the one he came from.
    await treeKey(page).click()
    await expect(tree).toBeVisible()
    await expect(tree.locator('li[data-thread-id]').first()).toBeVisible()
    await expect(tree.locator('li[aria-current="true"]'), 'no row he never picked is marked').toHaveCount(0)
    expect(errors).toEqual([])
  })
})

test.describe('a row stands for its card, at 390 wide (a phone)', () => {
  test.use({ viewport: { width: 390, height: 1500 } })

  test('a card he snoozed in the List is greyed on its row in the Tree, inside the pane', async ({ page }) => {
    await heldWalk(page, PROJECTS.heldPhone, 'held-390')
  })
})
