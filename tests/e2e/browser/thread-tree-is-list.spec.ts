/**
 * The Tree of a node's Threads is its List (web/src/components/org/thread-cards-tree.tsx,
 * thread-cards-tree-model.ts inFamilies): the same groups, in the same order, every thread drawn by
 * the List's own folded row, each sub-thread under its parent with one more indent.
 *
 * 2026-12-23 a first-use walk found the Tree still the retired view's tree: 28 rows of the same blue
 * text sorted only by time, the threads that needed a decision scattered among them with no red mark,
 * a number on each row that no card carried, and no word of the task a thread came from.
 *
 * The guard of the class, on one page with one set of made-up threads, real clicks only:
 *  - every group is opened, the List is read (each group, its threads in order, each thread's state
 *    word and dot), the Tree is read the same way, and the two are compared: the groups the Tree draws
 *    are the List's in the List's order, every thread is drawn once, a thread in no family keeps its
 *    place, and a family stands where its first member stands in the List;
 *  - what needs him: the Tree's first group is Needs you, every thread the List draws there is there
 *    in the Tree, and its row carries the same word and the same red dot as its card;
 *  - a sub-thread stands right under its parent, further in than it; a named parent's name stands
 *    over its sub-threads;
 *  - no row carries a number of its own; a thread of a task below names that task, as its card does;
 *  - a row opens its card in the List.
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
const COSTS = 'th-00000000a002'
const INDEX = 'th-00000000a003'
const LEASE = 'th-00000000a100'
const DEPOSIT = 'th-00000000a101'
const VENUE = 'th-00000000a200'
const BUDGET = 'th-00000000a300'
const NAMED = 'tp-00000000c000'
const VAN = 'th-00000000c001'
const DESKS = 'th-00000000c002'
const TOUR = 'th-00000000d100'
const ROUTE = 'th-00000000d101'
const BELOW = ['th-00000000b101', 'th-00000000b102']
/** Each sub-thread's parent (a thread, or the named parent). */
const PARENT_OF: Record<string, string> = { [COVER]: CATALOGUE, [COSTS]: CATALOGUE, [INDEX]: CATALOGUE, [DEPOSIT]: LEASE, [VAN]: NAMED, [DESKS]: NAMED, [ROUTE]: TOUR }
/** The node's own threads that need his decision; with the two of the task below, six. */
const NEEDS_OWN = [COVER, LEASE, VENUE, BUDGET]

/** A decision with choices that still stands: what makes a thread his to decide (thread-status5.ts). */
const DECISION = { ask: 'Which one do we go with?', options: [{ id: 'o-first', label: 'The first', recommended: true }, { id: 'o-second', label: 'The second' }] }

function threadsFile(lead: string) {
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
    // A parent at work with a sub-thread that needs him, one with a result and a closed one.
    thread(CATALOGUE, 'Release the spring catalogue', 'working', 40),
    thread(COVER, 'Pick the cover photo', 'needs', 90, under(CATALOGUE)),
    thread(COSTS, 'Check the print costs', 'answered', 80, under(CATALOGUE)),
    thread(INDEX, 'Proof the index pages', 'answered', 70, { ...under(CATALOGUE), ...shut(75) }),
    // A parent that needs him, its sub-thread at work.
    thread(LEASE, 'Sign the lease for the new office', 'needs', 100, {}),
    thread(DEPOSIT, 'Check the deposit terms', 'working', 60, under(LEASE)),
    // Two more that need him, on their own.
    thread(VENUE, 'Choose the venue for the launch', 'needs', 85),
    thread(BUDGET, 'Approve the autumn budget', 'needs', 30),
    // Two sub-threads of a named parent.
    thread(VAN, 'Book the van', 'answered', 50, under(NAMED, 'Office move')),
    thread(DESKS, 'Measure the desks', 'pending', 45, under(NAMED, 'Office move')),
    // A closed parent with an open sub-thread.
    thread(TOUR, 'Plan the spring tour', 'answered', 20, shut(25)),
    thread(ROUTE, 'Which route for the second day', 'answered', 95, under(TOUR)),
    // Plain ones: results, at work, closed.
    ...Array.from({ length: 4 }, (_, i) => thread(`th-00000000e00${i + 1}`, `Order batch ${i + 1}: confirm the delivery window`, 'answered', 10 + i)),
    ...Array.from({ length: 3 }, (_, i) => thread(`th-00000000e10${i + 1}`, `Draft the ${['welcome', 'pricing', 'returns'][i]} page`, 'working', 15 + i)),
    ...Array.from({ length: 3 }, (_, i) => thread(`th-00000000e20${i + 1}`, `Archive the ${['winter', 'autumn', 'summer'][i]} photos`, 'answered', 5 + i, shut(8 + i))),
  ] }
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
async function seedLead(request: APIRequestContext, project: string): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threadsFile(lead)))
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
const PROJECTS = { wide: `Tree is list ${STAMP}`, phone: `Tree is list phone ${STAMP}` }

let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // The server's switches: a task below's threads come up to its leader, and each thread carries its status from its conversations.
  release = await holdServerFlags(request, walnutHome, { threads_pop_up: true, threads_conversation_status: true })
  await seedLead(request, PROJECTS.wide)
  await seedLead(request, PROJECTS.phone)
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
    expect(needs.length, 'at least five need his decision').toBeGreaterThanOrEqual(5)
    for (const id of [...NEEDS_OWN, ...BELOW]) expect(needs, id).toContain(id)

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
    const red = rows[0]!.rows.find((r) => r.id === VENUE)!.dot
    const [rr, gg, bb] = red.match(/\d+/g)!.map(Number) as [number, number, number]
    expect(rr > 150 && rr > gg + 60 && rr > bb + 60, `Needs you is marked red (${red})`).toBe(true)
    for (const id of needs) {
      expect(rows[0]!.rows.find((r) => r.id === id)!.dot, `${id} carries the red dot`).toBe(red)
      expect(rows[0]!.rows.find((r) => r.id === id)!.word, `${id} says it is his to decide`).toBe('Need you to decide')
    }
    const other = rows.flatMap((g) => g.rows).find((r) => !needs.includes(r.id) && r.id === `th-00000000e101`)!
    expect(other.dot, 'a thread at work is not red').not.toBe(red)

    // A sub-thread stands right under its parent, one indent in; the parent leads.
    const flat = rows.flatMap((g) => g.rows)
    for (const [parent, kids] of [[CATALOGUE, [COVER, COSTS, INDEX]], [LEASE, [DEPOSIT]], [TOUR, [ROUTE]]] as const) {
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
    await expect(name).toHaveText('Office move')
    const van = flat.findIndex((r) => r.id === VAN)
    const desks = flat.findIndex((r) => r.id === DESKS)
    expect(Math.abs(van - desks), 'the named parent\'s sub-threads stand together').toBe(1)
    expect([flat[van]!.depth, flat[desks]!.depth]).toEqual(['1', '1'])
    // A plain thread is not indented.
    expect(flat.find((r) => r.id === VENUE)!.depth).toBe('0')

    // A thread of a task below names that task on its row, as its card does in the List.
    for (const id of BELOW) {
      expect(flat.find((r) => r.id === id)!.from, `${id} names its task`).toContain(`Paper supply ${STAMP}`)
      expect(cardOf.get(id)!.from, `${id}'s card names its task`).toContain(`Paper supply ${STAMP}`)
    }
    expect(flat.find((r) => r.id === VENUE)!.from, 'a thread of this task names no other task').toBeNull()

    // A row opens its card in the List; back in the Tree, that row is the one marked.
    await treeRow(page, DEPOSIT).getByTestId('org-thread-show').click()
    await expect(tree).toHaveCount(0)
    const card = page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${DEPOSIT}"]`).first()
    await expect(card).toBeInViewport({ timeout: 20_000 })
    await expect(card).not.toHaveClass(/org-thread-folded/)
    await treeKey(page).click()
    await expect(treeRow(page, DEPOSIT)).toHaveAttribute('aria-current', 'true')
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
