/**
 * A relative in the Tree of the Threads list (experiment threads_cards_tree;
 * web/src/components/org/thread-cards-tree-model.ts relativeIn, ThreadGroupHead.tsx GroupCount).
 *
 * The Tree keeps a family (a parent and its sub-threads) together, in the group of its first member,
 * so a group also draws members the List draws in another group. The head of Needs you counted its
 * own cards while the rows under it held those relatives too: a head that read 26 stood over 42
 * rows, and the two did not agree. Held here, on made-up threads, by real clicks after the first load:
 *  - each head says its own count, the List's number, then its relatives ("9 + 5 related"): the two
 *    numbers add up to the rows drawn under it, a relative being a row the List draws in another
 *    group; a head with no relative is the count alone;
 *  - a relative's row is a row like the others: no mark on it, its title in the colour of the
 *    group's own rows, as tall as they are, its state's word drawn (grey is for what he pressed, and
 *    he did not press these), and its Show still goes to its card, by a press and by the keyboard;
 *  - the List says "related" nowhere.
 * Stills of the Tree (1440 light and dark, 390) and of the List go to TREE_RELATIVES_SHOTS.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.TREE_RELATIVES_SHOTS ?? 'test-results/thread-tree-relatives-shots'
const made: string[] = []
const seeded: string[] = []

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
// A parent at work whose sub-threads need him: the parent leads its family into Needs you, as a relative.
const CATALOGUE = 'th-00000000a000'
const COVER = 'th-00000000a001'
const COSTS = 'th-00000000a002'
// A parent that needs him, with a sub-thread at work and one that waits: two relatives under it.
const LEASE = 'th-00000000a100'
const DEPOSIT = 'th-00000000a101'
const TERMS = 'th-00000000a102'
// Two that need him on their own.
const VENUE = 'th-00000000a200'
const BUDGET = 'th-00000000a300'
// A named parent, stored as an older release left it; the first write there makes it a thread that only groups, a row of its own
// (beforeAll writes once). Its first sub-thread has a result for him, the other waits.
const NAMED = 'tp-00000000c000'
const VAN = 'th-00000000c001'
const DESKS = 'th-00000000c002'
// A closed parent with an open sub-thread.
const TOUR = 'th-00000000d100'
const ROUTE = 'th-00000000d101'
// A family that needs nothing: a parent at work, its sub-thread waiting, a relative in Working.
const NEWS = 'th-00000000b000'
const MAILING = 'th-00000000b001'
/** The relatives the Tree draws under Needs you, and under Working. */
const RELATIVES = { needs: [CATALOGUE, DEPOSIT, TERMS, DESKS, TOUR].sort(), working: [MAILING] }

const LIST = '[data-testid="org-detail"] [data-testid="org-threads"]'
const TREE = `${LIST} [data-testid="org-threads-tree"]`
const treeKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-tree')
const treeRow = (page: Page, id: string) => page.locator(`${TREE} li[data-thread-id="${id}"]`)
const listCard = (page: Page, id: string) => page.locator(`${LIST} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()

/** A decision with choices that still stands: what makes a thread his to decide. */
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
    thread(CATALOGUE, 'Release the spring catalogue', 'working', 40),
    thread(COVER, 'Pick the cover photo', 'needs', 90, under(CATALOGUE)),
    thread(COSTS, 'Check the print costs', 'answered', 80, under(CATALOGUE)),
    thread(LEASE, 'Sign the lease for the new office', 'needs', 100),
    thread(DEPOSIT, 'Check the deposit terms', 'working', 60, under(LEASE)),
    thread(TERMS, 'Wait for the landlord\'s notice period', 'pending', 58, under(LEASE)),
    thread(VENUE, 'Choose the venue for the launch', 'needs', 85),
    thread(BUDGET, 'Approve the autumn budget', 'needs', 30),
    thread(VAN, 'Book the van', 'answered', 50, under(NAMED, 'Office move')),
    thread(DESKS, 'Measure the desks', 'pending', 45, under(NAMED, 'Office move')),
    thread(TOUR, 'Plan the spring tour', 'answered', 20, shut(25)),
    thread(ROUTE, 'Which route for the second day', 'answered', 95, under(TOUR)),
    thread(NEWS, 'Draft the newsletter', 'working', 35),
    thread(MAILING, 'Collect the mailing list', 'pending', 33, under(NEWS)),
    // Plain ones: results, at work, waiting, closed.
    ...Array.from({ length: 2 }, (_, i) => thread(`th-00000000e00${i + 1}`, `Order batch ${i + 1}: confirm the delivery window`, 'answered', 10 + i)),
    ...Array.from({ length: 2 }, (_, i) => thread(`th-00000000e10${i + 1}`, `Draft the ${['welcome', 'pricing'][i]} page`, 'working', 15 + i)),
    thread('th-00000000e301', 'Wait for the printer\'s quote', 'pending', 12),
    ...Array.from({ length: 2 }, (_, i) => thread(`th-00000000e20${i + 1}`, `Archive the ${['winter', 'autumn'][i]} photos`, 'answered', 5 + i, shut(8 + i))),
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
  seeded.push(lead)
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

interface DrawnRow { id: string; marked: boolean; word: string; colour: string; height: number }
interface DrawnGroup { group: string; count: string; related: string | null; rows: DrawnRow[] }
/** The state groups, never Watching or Pending triage. */
const STATE_GROUPS = ['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived']

/** Every state group the list draws, in order: what its head says and the rows under it, the same read for the List and the Tree. */
const drawn = (page: Page): Promise<DrawnGroup[]> => page.evaluate(({ list, groups }) => {
  const root = document.querySelector(list)!
  return Array.from(root.querySelectorAll<HTMLElement>('[data-testid="org-thread-group"]')).filter((s) => groups.includes(s.dataset.group ?? '')).map((section) => ({
    group: section.dataset.group ?? '',
    count: section.querySelector('[data-testid="org-thread-group-count"]')?.textContent?.trim() ?? '',
    related: section.querySelector('[data-testid="org-thread-group-related"]')?.textContent?.trim() ?? null,
    rows: Array.from(section.querySelectorAll<HTMLElement>('ul[data-testid="org-thread-list"] > li[data-thread-id]:not([data-copy])')).map((li) => ({
      id: li.dataset.threadId ?? '', marked: li.hasAttribute('data-relative'),
      word: (li.querySelector('[data-testid="org-thread-state"]')?.textContent ?? '').trim(),
      colour: getComputedStyle(li.querySelector('[data-testid="org-thread-title"]') ?? li).color,
      height: li.getBoundingClientRect().height,
    })),
  }))
}, { list: LIST, groups: STATE_GROUPS })

/** Opens every group that is folded, by its own head, until none is. */
async function openEveryGroup(page: Page): Promise<void> {
  const folded = page.locator(`${LIST} [data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]`)
  for (let i = 0; i < 12 && (await folded.count()) > 0; i++) {
    const before = await folded.count()
    await folded.first().click()
    await expect(folded).toHaveCount(before - 1)
  }
  await expect(folded).toHaveCount(0)
  // Every card past the list's first ones is drawn: none is a title only.
  await expect(page.locator(`${LIST} .is-soon`)).toHaveCount(0, { timeout: 30_000 })
}

/** The list back at its start, by the wheel over its own scroll box, as he scrolls it. */
async function toTop(page: Page): Promise<void> {
  /** The box the list scrolls in: how far it is scrolled, and a point inside it near its bottom edge. */
  const box = () => page.locator(LIST).evaluate((el) => {
    let at: HTMLElement | null = el.parentElement
    while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight + 1)) at = at.parentElement
    if (!at) return null
    const r = at.getBoundingClientRect()
    return { top: at.scrollTop, x: r.left + r.width / 2, y: r.bottom - 24 }
  })
  for (let i = 0; i < 12; i++) {
    const at = await box()
    if (!at || at.top < 0.5) break
    await page.mouse.move(at.x, at.y)
    await page.mouse.wheel(0, -at.top - 40)
    await framesDrawn(page, 6)
  }
  await expect.poll(async () => (await box())?.top ?? 0, { message: 'the list is at its start' }).toBeLessThan(1)
}

/** A still of the Threads list: the part of it in the window, at most 1280 px wide. */
async function still(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await framesDrawn(page, 6)
  const r = (await page.locator(LIST).boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}

const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true, threads_cards_tree: true, threads_conversation_status: true, brief_off: true,
  threads_ack_stays: true, threads_close_motion: true, threads_feed_stable: true, threads_fold_by_state: true, threads_sweep: true }
const PROJECTS = { light: `Tree relatives ${STAMP}`, dark: `Tree relatives dark ${STAMP}`, phone: `Tree relatives phone ${STAMP}` }

/** The named parent of each project, a thread once written. */
const office = new Map<string, string>()
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, { threads_pop_up: true, threads_conversation_status: true, threads_layers: true })
  for (const project of Object.values(PROJECTS)) {
    const threads = `/api/v1/tasks/${await seedLead(request, project)}/threads`
    for (const title of ['Measure the desks twice', 'Measure the desks']) expect((await request.patch(`${threads}/${DESKS}`, { data: { title } })).ok()).toBe(true)
    const { threads: now } = (await (await request.get(`${threads}?closed=all`)).json()) as { threads: Array<{ id: string; title: string }> }
    office.set(project, now.find((t) => t.title === 'Office move')!.id)
  }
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

/** The lead's list on a page with the user's switches, in `theme`. */
async function openList(page: Page, project: string, theme: 'light' | 'dark'): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'no-preference' })
  await page.addInitScript((theme) => { try { localStorage.setItem('open-walnut-theme', theme) } catch { /* storage blocked */ } }, theme)
  await pinPageFlags(page, HIS)
  await loadHome(page)
  await openLead(page, project)
  await expect(listCard(page, COVER)).toBeAttached({ timeout: 30_000 })
  return errors
}

/** The Tree with every group open: the List's groups read first (every group open there, so open here too). */
async function toTree(page: Page): Promise<{ list: DrawnGroup[]; tree: DrawnGroup[] }> {
  await openEveryGroup(page)
  const list = await drawn(page)
  const rows = list.flatMap((g) => g.rows).length
  await treeKey(page).click()
  await expect(page.locator(TREE)).toBeVisible()
  await expect.poll(async () => (await drawn(page)).flatMap((g) => g.rows).length, { message: 'every thread of the List has a row' }).toBe(rows)
  return { list, tree: await drawn(page) }
}

/** What the List says of relatives: nothing. */
async function listSaysNone(page: Page): Promise<void> {
  await expect(page.locator(`${LIST} [data-testid="org-thread-group-related"]`), 'no head of the List says "related"').toHaveCount(0)
  expect(await page.locator(LIST).evaluate((el) => /\brelated\b/.test(el.textContent ?? '')), 'the List says "related" nowhere').toBe(false)
}

/** Each head's two numbers are the rows under it: its own, the List's, and the relatives a family brought there. */
function numbersAddUp(list: DrawnGroup[], tree: DrawnGroup[], project: string): void {
  const listGroup = new Map(list.flatMap((g) => g.rows.map((r) => [r.id, g.group] as const)))
  expect(tree.map((g) => g.group), 'the Tree draws groups of the List').toEqual(expect.arrayContaining(['needs', 'working']))
  for (const g of tree) {
    const relatives = g.rows.filter((r) => listGroup.get(r.id) !== g.group).map((r) => r.id)
    expect.soft(g.related, `${g.group}: the head says its relatives after its count, or nothing with none`).toBe(relatives.length ? `+ ${relatives.length} related` : null)
    expect.soft(Number(g.count) + relatives.length, `${g.group}: "${g.count}${g.related ? ` ${g.related}` : ''}" over ${g.rows.length} rows`).toBe(g.rows.length)
  }
  const of = (groups: DrawnGroup[], g: string) => groups.find((x) => x.group === g)
  // Needs you says the List's number: the family members that need nothing are not in it.
  expect(of(tree, 'needs')?.count, 'Needs you says what the List says').toBe(of(list, 'needs')?.count)
  expect(of(tree, 'needs')!.rows.filter((r) => listGroup.get(r.id) !== 'needs').map((r) => r.id).sort(), 'the relatives under Needs you').toEqual([...RELATIVES.needs, office.get(project)!].sort())
  expect(of(tree, 'working')!.rows.filter((r) => listGroup.get(r.id) !== 'working').map((r) => r.id), 'the relative under Working').toEqual(RELATIVES.working)
}

/** A relative's row is a row like the others of its group: no mark, the same title colour, the same height, its own state's word. */
function rowsAsEver(list: DrawnGroup[], tree: DrawnGroup[], theme: string): void {
  const listGroup = new Map(list.flatMap((g) => g.rows.map((r) => [r.id, g.group] as const)))
  for (const g of tree) {
    expect(g.rows.filter((r) => r.marked).map((r) => r.id), `${g.group}: no row carries a mark (${theme})`).toEqual([])
    const own = g.rows.find((r) => listGroup.get(r.id) === g.group)
    for (const r of g.rows.filter((r) => listGroup.get(r.id) !== g.group)) {
      expect.soft(r.word, `${r.id} says its own state (${theme})`).not.toBe('')
      if (!own) continue
      expect.soft(r.colour, `${r.id}: its title is drawn as a title of the group's own rows (${theme})`).toBe(own.colour)
      expect.soft(r.height, `${r.id}: as tall as a row of the group's own (${theme})`).toBe(own.height)
    }
  }
}

test.describe('at 1440 wide', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('each head says its own count plus its relatives, the two add up to its rows; a relative is a row like the others and still opens its card; the List is as it was', async ({ page }) => {
    const errors = await openList(page, PROJECTS.light, 'light')
    await listSaysNone(page)
    const { list, tree } = await toTree(page)
    numbersAddUp(list, tree, PROJECTS.light)
    rowsAsEver(list, tree, 'light')
    await toTop(page)
    await still(page, 'tree-1440-light')

    // A relative is still his to open: a press on its Show goes to its card in the List.
    await expect(treeRow(page, CATALOGUE).getByTestId('org-thread-show')).toBeEnabled()
    await treeRow(page, CATALOGUE).getByTestId('org-thread-show').click()
    await expect(page.locator(TREE)).toHaveCount(0)
    await expect(listCard(page, CATALOGUE)).toBeVisible({ timeout: 20_000 })
    await listSaysNone(page)
    await toTop(page)
    await still(page, 'list-1440')

    // And by the keyboard: Enter on another relative's Show.
    await treeKey(page).click()
    await expect(page.locator(TREE)).toBeVisible()
    await treeRow(page, DEPOSIT).getByTestId('org-thread-show').focus()
    await page.keyboard.press('Enter')
    await expect(page.locator(TREE)).toHaveCount(0)
    await expect(listCard(page, DEPOSIT)).toBeVisible({ timeout: 20_000 })
    expect(errors).toEqual([])
  })

  test('in the dark theme the numbers are the same and a relative is a row like the others', async ({ page }) => {
    const errors = await openList(page, PROJECTS.dark, 'dark')
    // The page is dark: its ground is.
    const ground = await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--bg)'
      document.body.append(probe)
      const c = getComputedStyle(probe).color
      probe.remove()
      return c
    })
    expect((ground.match(/\d+/g) ?? []).slice(0, 3).map(Number).reduce((a, b) => a + b, 0), `the page's ground ${ground} is dark`).toBeLessThan(120)
    const { list, tree } = await toTree(page)
    numbersAddUp(list, tree, PROJECTS.dark)
    rowsAsEver(list, tree, 'dark')
    await toTop(page)
    await still(page, 'tree-1440-dark')
    expect(errors).toEqual([])
  })
})

test.describe('at 390 wide (a phone)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the head keeps its two numbers on its line, inside the pane, and nothing scrolls sideways', async ({ page }) => {
    const errors = await openList(page, PROJECTS.phone, 'light')
    const { list, tree } = await toTree(page)
    numbersAddUp(list, tree, PROJECTS.phone)
    rowsAsEver(list, tree, 'light at 390')
    const pane = (await page.locator(LIST).boundingBox())!
    for (const g of tree.filter((x) => x.related)) {
      const section = page.locator(`${LIST} [data-testid="org-thread-group"][data-group="${g.group}"]`)
      const count = (await section.getByTestId('org-thread-group-count').boundingBox())!
      const related = (await section.getByTestId('org-thread-group-related').boundingBox())!
      expect(related.x + related.width, `${g.group}: the second number is inside the pane`).toBeLessThanOrEqual(pane.x + pane.width + 1)
      expect(Math.abs((related.y + related.height / 2) - (count.y + count.height / 2)), `${g.group}: the two numbers share a line`).toBeLessThan(3)
      expect(related.x, `${g.group}: the second number follows the count`).toBeGreaterThanOrEqual(count.x + count.width)
    }
    expect(await page.locator(LIST).evaluate((el) => el.scrollWidth - el.clientWidth), 'the list is no wider than its pane').toBeLessThanOrEqual(1)
    await toTop(page)
    await still(page, 'tree-390')
    expect(errors).toEqual([])
  })
})
