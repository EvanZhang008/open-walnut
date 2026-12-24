/**
 * List or Tree on the Threads list (experiment threads_cards_tree, with threads_layers on;
 * web/src/components/org/thread-cards-tree.tsx). The new Threads screen had List / Tree on its bar;
 * the cards had none, so a node showed the switch on one screen and not the other. Real clicks only
 * after the first load, in a node's grouped Threads with his switches (Organize and the sweep on, so the
 * switch shares the bar with the Organize key and the sweep's count), at 1440x900, 800 wide and 390 wide:
 *  - the bar holds List / Tree beside the Organize key, List picked, the keys beside the count from the
 *    keys' threshold up (KEYS_BESIDE) and under it below; the cards as before;
 *  - Tree: the same list, every card as its one folded line, in the List's groups (Needs you first), each
 *    sub-thread under its parent one indent in, a named parent's name over its sub-threads, a closed
 *    thread with a sub-thread still with it; the threads of a task below (threads_pop_up) name that
 *    task; one row per id (a thread moved down to the task below keeps a pointer here with its id: its
 *    one row is the record from below);
 *  - a row opens its card: back to List, that card in view and marked; a task below's and a moved one's
 *    open theirs; a row picked with the keyboard leaves the focus in its card; in the flat layout the
 *    moved-down thread's row lands on its record from below, never opening Closed for the pointer the
 *    move left here;
 *  - the pick is kept: a reload comes back on the Tree;
 *  - twenty quick switches in a row (a fuzz of his clicks) end on what was last picked, no page error;
 *  - the switch off (or threads_layers off): no List / Tree, the cards drawn whatever was kept.
 *  - a parent says two things (thread-status5.ts statusTree): in the List, where each card stands alone, its own
 *    status, and it is grouped and counted by that one; in the Tree the most urgent of everything below it.
 * Made-up threads only, seeded per node; the page's switches are pinned on its own pages (page-flags.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { cardBefore, holdSweepMoment } from './thread-sweep-helpers'
import { KEYS_BESIDE, ONE_LINE, firstLineOf, firstLineSays, keysBesideFirstLine } from './thread-clear-all-top-helpers'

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
/** Nine order batches, the first under a sub-thread of P and each next one under the one before: down to the tenth level below P. */
const DEEP = Array.from({ length: 9 }, (_, i) => `th-00000000e00${i + 1}`)
const VAN = 'th-00000000c001'
const DESKS = 'th-00000000c002'
const TOUR = 'th-00000000d100'
const ROUTE = 'th-00000000d101'
const PLAIN = 'th-00000000d001'
/** Two threads answered in 2020, before the sweep's moment held at 2021 (thread-sweep-helpers.ts): its "older" line is drawn under its count. */
const OLD = ['th-00000000f001', 'th-00000000f002']
/** The threads of a task below that come up to the lead (threads_pop_up): two waiting on him. */
const BELOW = ['th-00000000b101', 'th-00000000b102']
/** A thread moved to another task: the list's Closed draws its card with its "Moved to" line. */
const MOVED = 'th-00000000f101'

/** What a thread that waits on his decision holds: a question with choices. */
const ASKS = { ask: 'Which one?', options: ['The first', 'The second'] }

function threadsFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: old, via: 'said' } })
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    ...(state === 'needs' ? ASKS : {}),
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
    ...Array.from({ length: 12 }, (_, i) => thread(`th-00000000e${(i + 1).toString(16).padStart(3, '0')}`, `Order batch ${i + 1}: confirm the delivery window`, 'answered', 10 + i, i < DEEP.length ? under(i ? DEEP[i - 1]! : P_KIDS[1]!) : {})),
    thread(PLAIN, 'Rename the phone tab', 'answered', 55),
    // With a result for him (answered), so they stand in an open group the sweep counts.
    ...OLD.map((id, i) => ({ ...cardBefore(STAMP, id, `Archive the ${i ? 'winter' : 'autumn'} photos`), state: 'answered' })),
    // The first thread of the task below was moved there from here: its closed pointer keeps the same id.
    thread(BELOW[0]!, 'Which paper weight for the cover', 'answered', 25, { movedTo: { task: 'task-paper-supply', title: 'Paper supply', at: at(26), by: 'agent' }, closed: { how: 'dropped', at: at(26), by: 'agent' } }),
    thread(MOVED, 'Reprint the price list', 'answered', 60, { movedTo: { task: 'task-price-list', title: 'Price list reprint', at: at(61), by: 'agent' }, closed: { how: 'dropped', at: at(61), by: 'agent' } }),
  ] }
}

/** The task below's own threads file: two threads waiting on him (what comes up to its leader). */
function belowFile(child: string) {
  const t0 = Date.now() - 2 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const thread = (id: string, title: string, state: string, min: number) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    ...(state === 'needs' ? ASKS : {}),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
  })
  return { version: 1, taskId: child, threads: [thread(BELOW[0]!, 'Which paper weight for the cover', 'needs', 30), thread(BELOW[1]!, 'Which of the two printer quotes', 'needs', 20)] }
}

async function send<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** Three parents, each with one thread below: one at work over a decision, one he closed and one he snoozed over an answer to read. */
const AT_WORK = { parent: 'th-00000000aa01', child: 'th-00000000aa02' }
const CLOSED = { parent: 'th-00000000aa03', child: 'th-00000000aa04' }
const SNOOZED = { parent: 'th-00000000aa05', child: 'th-00000000aa06' }
function parentsFile(lead: string, families: ReadonlyArray<{ parent: string }>) {
  const at = (min: number) => new Date(Date.now() - 3 * 60 * 60_000 + min * 60_000).toISOString()
  const under = (id: string) => ({ branchOf: { id, by: 'node', at: at(1), via: 'said' } })
  const thread = (id: string, title: string, state: string, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(20),
    ...(state === 'needs' ? ASKS : {}),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(2), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(20), text: `${title}: the answer is in.` } } : {}) }],
    ...extra,
  })
  const all = [
    thread(AT_WORK.parent, 'Print the seed packets', 'working'),
    thread(AT_WORK.child, 'Which paper for the packets', 'needs', under(AT_WORK.parent)),
    thread(CLOSED.parent, 'Order the labels', 'working', { closed: { how: 'acked', at: at(30), by: 'human' } }),
    thread(CLOSED.child, 'How many labels a roll holds', 'answered', under(CLOSED.parent)),
    thread(SNOOZED.parent, 'Pack the parcels', 'working', { snoozed: { until: at(48 * 60), at: at(30), by: 'human' } }),
    thread(SNOOZED.child, 'What the parcels weigh', 'answered', under(SNOOZED.parent)),
  ] as Array<{ id: string; branchOf?: { id: string } }>
  return { version: 1, taskId: lead, threads: all.filter((t) => families.some((f) => f.parent === t.id || f.parent === t.branchOf?.id)) }
}

async function seedLead(request: APIRequestContext, project: string, file: ((lead: string) => unknown) | null = null): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify((file ?? threadsFile)(lead)))
  if (file) return lead
  // A task below with Threads on and threads of its own: they come up to the lead's list as cards.
  const child = (await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Paper supply ${STAMP}`, project, source: 'local', parent_task_id: lead })).task.id
  made.push(child)
  const on = await request.patch(`/api/tasks/${child}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  fs.writeFileSync(`${walnutHome}/org/threads/${child}.json`, JSON.stringify(belowFile(child)))
  children.push(child)
  return lead
}
const children: string[] = []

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
const row = (page: Page, id: string) => page.locator(`[data-testid="org-threads-tree"] li[data-thread-id="${id}"]`)
/** Opens every group the Tree draws folded (the List's own folds): every thread of the list then has a row. */
async function openGroups(page: Page): Promise<void> {
  const folded = page.locator('[data-testid="org-threads-tree"] [data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]')
  for (let i = 0; i < 12 && (await folded.count()) > 0; i++) {
    const before = await folded.count()
    await folded.first().click()
    await expect(folded).toHaveCount(before - 1)
  }
}
const listKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-list')
const treeKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-tree')
const pressed = (el: ReturnType<Page['locator']>) => el.evaluate((e) => e.getAttribute('aria-checked') ?? e.getAttribute('aria-pressed') ?? e.getAttribute('aria-selected') ?? e.getAttribute('data-active'))

const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true, threads_cards_tree: true, threads_organize: true, threads_sweep: true, threads_ack_clear: true, brief_off: true }
const PROJECTS = { wide: `Tree wide ${STAMP}`, narrow: `Tree narrow ${STAMP}`, phone: `Tree phone ${STAMP}`, work: `Tree at work ${STAMP}`, aside: `Tree put aside ${STAMP}` }
const leads = { wide: '', narrow: '', phone: '', work: '', aside: '' }

let release: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
test.beforeAll(async ({ request }) => {
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // The server's switches: a task below's threads come up to its leader (thread-popup.ts), and the sweep is on, held with every spec that needs them.
  release = await holdServerFlags(request, walnutHome, { threads_pop_up: true, threads_sweep: true, threads_layers: true, threads_conversation_status: true })
  // The moment the sweep came on, held at 2021 as every sweep spec holds it: the threads answered in 2020 are older.
  releaseMoment = await holdSweepMoment(request, walnutHome)
  leads.wide = await seedLead(request, PROJECTS.wide)
  leads.narrow = await seedLead(request, PROJECTS.narrow)
  leads.phone = await seedLead(request, PROJECTS.phone)
  leads.work = await seedLead(request, PROJECTS.work, (lead) => parentsFile(lead, [AT_WORK]))
  leads.aside = await seedLead(request, PROJECTS.aside, (lead) => parentsFile(lead, [CLOSED, SNOOZED]))
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  await releaseMoment?.(request)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  for (const id of [...Object.values(leads), ...children]) if (id) fs.rmSync(`${walnutHome}/org/threads/${id}.json`, { force: true })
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
  // The task below's threads came up: the list draws a card for each.
  for (const id of BELOW) await expect(card(page, id)).toBeAttached({ timeout: 30_000 })
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  // The keys stay on one row, inside the pane.
  const bar = (await page.getByTestId('thread-list-bar-keys').boundingBox())!
  const pane = (await page.getByTestId('org-threads').boundingBox())!
  expect(bar.x + bar.width <= pane.x + pane.width + 1, 'the keys stay inside the list').toBe(true)
  // One row: no key wraps under another.
  const tops = await page.getByTestId('thread-list-bar-keys').evaluate((el) => Array.from(el.children).map((c) => { const r = c.getBoundingClientRect(); return [r.top, r.bottom] }))
  for (const [top] of tops) for (const [, bottom] of tops) expect(top < bottom, 'the keys stay on one row').toBe(true)
  // Every key of the row on its middle line.
  const mids = tops.map(([top, bottom]) => (top + bottom) / 2)
  for (const m of mids) expect(Math.abs(m - mids[0]!), 'the keys share one middle line').toBeLessThan(2)
  // The keys stand at the right of the row's first line from the keys' threshold up: the decisions
  // key's while a decision is open in a row under the one line's threshold (the count is the line
  // under it), else the count's (the one rule, read by firstLineOf); in a narrower row the count key
  // is on its own line above them (the row's width alone decides: thread-list-bar.css).
  const count = await page.getByTestId('thread-sweep-key').boundingBox()
  const keysTop = Math.min(...tops.map(([top]) => top))
  const inner = await page.getByTestId('thread-list-bar-keys').evaluate((el) => { const row = el.parentElement!; const cs = getComputedStyle(row); return row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) })
  // Soft from here: one layout run reports every rule of the row it breaks, not only the first.
  const first = await firstLineOf(page, '[data-testid="org-threads"]')
  if (count && keysBesideFirstLine(first)) expect.soft(first.apart, firstLineSays(first)).toBeLessThan(2)
  if (count && inner < KEYS_BESIDE) expect.soft(count.y + count.height, `a row ${inner} px wide: the count key stands on its own line above the keys`).toBeLessThanOrEqual(keysTop + 1)
  const seg = (await treeKey(page).boundingBox())!
  // On a phone too: a small switch keeps its drawing and takes a 44 px target about its middle
  // (choice-controls.css; the target is held by thread-list-bar-phone-keys.spec.ts).
  expect(seg.height <= 32, 'the switch is drawn at the keys\' height').toBe(true)
  const phone = (page.viewportSize()?.width ?? 1440) < 768
  // Nothing under the row's line stands beside the keys: the sweep's lines start below them.
  const under = await page.locator('.thread-sweep > :not(.thread-sweep-top)').first().boundingBox({ timeout: 2000 }).catch(() => null)
  const keysBottom = Math.max(...tops.map(([, bottom]) => bottom))
  if (under) expect.soft(under.y >= keysBottom - 1, 'the sweep\'s lines start below the keys').toBe(true)
  // The "older cards not marked" line (two threads answered in 2020) is drawn, and starts below the keys.
  const olderLine = page.getByTestId('thread-sweep-older')
  await expect(olderLine).toBeVisible()
  const ol = (await olderLine.boundingBox())!
  expect.soft(ol.y >= keysBottom - 1, 'the older line starts below the keys').toBe(true)
  // The decisions key on the count's line ("1 decision open": the fixture has a thread waiting on him, so
  // it is always drawn here) never stands over the keys: it is clear of their box. Where it stands is the
  // row's width alone (thread-list-bar.css): under the keys' threshold with the count, above the keys' own
  // line; from it up to the one-line width, a line of its own above the count key.
  const decisions = page.getByTestId('thread-sweep-open')
  await expect(decisions).toBeVisible()
  const d = (await decisions.boundingBox())!
  const keys = (await page.getByTestId('thread-list-bar-keys').boundingBox())!
  const clear = d.x + d.width <= keys.x + 1 || d.y >= keys.y + keys.height - 1 || d.y + d.height <= keys.y + 1
  expect.soft(clear, 'the decisions key is clear of the keys').toBe(true)
  if (inner < KEYS_BESIDE) expect.soft(d.y + d.height <= keysTop + 1, `a row ${inner} px wide: the decisions key stands on the count's line, above the keys`).toBe(true)
  if (count && inner >= KEYS_BESIDE && inner < ONE_LINE) expect.soft(count.y >= d.y + d.height - 1, `a row ${inner} px wide: the decisions key is a line of its own above the count key`).toBe(true)
  // A tap 20 px above or below the middle of Tree still lands on it (44 px each way on a phone).
  if (phone) {
    for (const dy of [-20, 20]) {
      const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid]')?.getAttribute('data-testid') ?? null, [seg.x + seg.width / 2, seg.y + seg.height / 2 + dy])
      expect(hit, `a tap ${dy} px off the middle lands on Tree`).toBe('org-threads-view-tree')
    }
  }
  await shot(page, 'list')

  // Tree: the same list, every card as its one folded line.
  await treeKey(page).click()
  const tree = page.getByTestId('org-threads-tree')
  await expect(tree).toBeVisible()
  await expect(page.locator('[data-testid="org-threads"] li.org-thread[data-thread-id]:not([data-copy])')).toHaveCount(0)
  // One line above the rows says what a row does.
  await expect(page.getByTestId('org-threads-tree-hint')).toHaveText('Pick a thread to go to its card in the list.')
  // What needs him is the first group, as in the List.
  await expect(tree.getByTestId('org-thread-group').first()).toHaveAttribute('data-group', 'needs')
  await openGroups(page)
  const order = await tree.locator('li[data-thread-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')!))
  // Each sub-thread right under its parent, one indent in; the parent stands with the sub-thread that needs him.
  await expect(row(page, P)).toHaveAttribute('data-depth', '0')
  for (const id of P_KIDS) await expect(row(page, id)).toHaveAttribute('data-depth', '1')
  expect(order.slice(order.indexOf(P) + 1, order.indexOf(P) + 1 + P_KIDS.length + DEEP.length).sort()).toEqual([...P_KIDS, ...DEEP].sort())
  // Every level stands at its real depth, right under the one above it, each further in, inside the pane, and its
  // title keeps room to be read at any of them: in a narrow pane the steps get smaller, never the title.
  const lefts: number[] = []
  const stateWide = async (id: string) => (await row(page, id).getByTestId('org-thread-state').boundingBox())!.width
  // The longest state a row says (the top one's, "Need you to decide"), so a deep row that says it keeps the room too.
  const longest = await stateWide(P)
  for (const [i, id] of [P, P_KIDS[1]!, ...DEEP].entries()) {
    await expect(row(page, id)).toHaveAttribute('data-depth', String(i))
    lefts.push((await row(page, id).boundingBox())!.x)
    // The room its title has: from where its words start to its Show, however short the title is.
    const room = (await row(page, id).getByTestId('org-thread-show').boundingBox())!.x - (await row(page, id).getByTestId('org-thread-title').boundingBox())!.x - 8 - (longest - await stateWide(id))
    expect.soft(room, `the title's room at level ${i}`).toBeGreaterThanOrEqual(140)
  }
  expect(lefts.every((x, i) => !i || x > lefts[i - 1]!), `each level further in: ${lefts.join(', ')}`).toBe(true)
  expect(order.slice(order.indexOf(P_KIDS[1]!), order.indexOf(P_KIDS[1]!) + 1 + DEEP.length)).toEqual([P_KIDS[1], ...DEEP])
  await expect(tree.locator('[data-testid="org-thread-group"][data-group="needs"]').locator(`li[data-thread-id="${P}"]`)).toHaveCount(1)
  // A parent says the most urgent of itself and everything below it: the one at work over a decision, the closed one over an unread answer.
  await expect(row(page, P).getByTestId('org-thread-state')).toHaveText('Need you to decide')
  await expect(row(page, P_KIDS[1]!).getByTestId('org-thread-state')).toHaveText('Need you to read')
  await expect(row(page, TOUR).getByTestId('org-thread-state')).toHaveText('Need you to read')
  // A named parent: its name over its sub-threads, which stand together.
  await expect(tree.getByTestId('org-thread-tree-name')).toHaveText('Office move')
  for (const id of [VAN, DESKS]) await expect(row(page, id)).toHaveAttribute('data-depth', '1')
  expect(Math.abs(order.indexOf(VAN) - order.indexOf(DESKS))).toBe(1)
  // A closed thread with a sub-thread stays with it.
  expect(order.indexOf(ROUTE)).toBe(order.indexOf(TOUR) + 1)
  await expect(row(page, ROUTE)).toHaveAttribute('data-depth', '1')
  // A row is the List's folded row: its state, its title, no number of its own.
  await expect(row(page, PLAIN).getByTestId('org-thread-state')).not.toBeEmpty()
  await expect(row(page, PLAIN).getByTestId('org-thread-title')).toHaveText('Rename the phone tab')
  // The threads of the task below are rows too, each naming its task as its card does.
  for (const id of BELOW) {
    await expect(row(page, id)).toBeVisible()
    await expect(row(page, id).getByTestId('org-thread-from')).toContainText('Paper supply')
  }
  // One row per id: the pointer the move left here (the same id, in the list's Closed) adds no second row.
  await expect(row(page, BELOW[0]!)).toHaveCount(1)
  expect(new Set(order).size, 'one row per thread').toBe(order.length)
  await row(page, MOVED).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(page, 'tree-closed')
  await tree.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot(page, 'tree')

  // A row opens its card: back to List, the card in view and marked.
  await row(page, P_KIDS[2]).getByTestId('org-thread-show').click()
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect(card(page, P_KIDS[2])).toHaveAttribute('data-focused', 'true')
  await expect(card(page, P_KIDS[2])).toBeInViewport()
  expect(String(await pressed(listKey(page)))).toBe('true')

  // A row four levels down opens its own card too.
  await treeKey(page).click()
  await openGroups(page)
  await row(page, DEEP.at(-1)!).getByTestId('org-thread-show').click()
  await expect(card(page, DEEP.at(-1)!)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, DEEP.at(-1)!)).toBeInViewport()

  // A row of the task below opens its card in the list, brought into view from wherever the list stood.
  await page.getByTestId('org-threads').evaluate((el) => { let s: HTMLElement | null = el; while (s && s.scrollHeight <= s.clientHeight) s = s.parentElement; s?.scrollTo({ top: s.scrollHeight }) })
  await expect(card(page, BELOW[1]!)).not.toBeInViewport()
  await treeKey(page).click()
  await row(page, BELOW[1]!).getByTestId('org-thread-show').click()
  // Its card is brought into view. (A task below's card, PoppedThreadCard.tsx, draws no focus mark for any
  // jump to it, a chat's thread line's either: only the place is checked here.)
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect(card(page, BELOW[1]!)).toBeInViewport()

  // A thread moved away (in the list's folded Closed) has its row in that group, which opens its card.
  await treeKey(page).click()
  await expect(row(page, MOVED)).toBeVisible()
  await row(page, MOVED).getByTestId('org-thread-show').click()
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect(card(page, MOVED)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, MOVED)).toBeInViewport()
  await expect(card(page, MOVED).getByTestId('org-thread-moved-to')).toBeVisible()

  // A sub-thread of a named parent opens its own card (the name is a heading: it opens nothing).
  await treeKey(page).click()
  await row(page, VAN).getByTestId('org-thread-show').click()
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
  // The read the page drew holds both records of the moved thread's id (its pointer here and its record
  // from below), so the Tree's one row for it above was a choice, not a read that held one.
  const read = (await (await page.request.get(`/api/v1/tasks/${leads.wide}/threads?closed=all`)).json()) as { threads: { id: string; owner?: unknown }[] }
  expect(read.threads.filter((t) => t.id === BELOW[0]).map((t) => !!t.owner).sort()).toEqual([false, true])
  // The keyboard: a row picked with Enter leaves the focus inside the card it opens, so Tab goes on from there.
  await treeKey(page).click()
  await row(page, P_KIDS[2]).getByTestId('org-thread-show').focus()
  // sweep-keys: the focused row button's own Enter, no swept card takes it.
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect.poll(() => page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="org-thread"][data-thread-id="${id}"]`), P_KIDS[2])).toBe(true)
  // The flat layout (the Brief on): the moved thread's row lands on its record from below. The id alone
  // picked the pointer the move left here, so the jump opened Closed for it (2026-12-19 review).
  await flags.set({ brief_off: false })
  await expect(page.getByTestId('org-thread-list-closed')).toHaveCount(0, { timeout: 20_000 })
  await treeKey(page).click()
  await row(page, BELOW[0]!).getByTestId('org-thread-show').click()
  await expect(page.getByTestId('org-threads-tree')).toHaveCount(0)
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${BELOW[0]}"][data-owner]`)).toBeInViewport()
  await expect(page.getByTestId('org-thread-list-closed')).toHaveCount(0)
  await flags.set({ brief_off: true })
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

test('a parent says its own status in the List and the most urgent below it in the Tree', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, HIS)
  await loadHome(page)
  const list = page.getByTestId('org-threads')
  const says = (at: ReturnType<typeof card>) => at.getByTestId('org-thread-state').first()
  const group = (g: string) => list.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
  const cardsIn = (g: string) => group(g).locator('[data-testid="org-thread"][data-thread-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')).sort())
  const openLists = async () => {
    for (const g of ['working', 'waiting', 'done']) {
      const head = group(g).getByTestId('org-thread-group-head')
      if (await head.count() && (await group(g).getAttribute('data-open')) === 'false') await head.click()
    }
  }
  const toTree = async () => {
    await treeKey(page).click()
    await expect(page.getByTestId('org-threads-tree')).toBeVisible()
    await openGroups(page)
  }

  // At work over a thread that waits for his decision. The List: that one alone is in Needs you, counted once; its parent is at work and says so.
  await openLead(page, PROJECTS.work)
  await expect(card(page, AT_WORK.child)).toBeVisible()
  await expect(group('needs').getByTestId('org-thread-group-count')).toHaveText('1')
  expect(await cardsIn('needs')).toEqual([AT_WORK.child])
  await expect(says(card(page, AT_WORK.child))).toHaveText('Need you to decide')
  await openLists()
  expect(await cardsIn('working')).toEqual([AT_WORK.parent])
  await expect(says(card(page, AT_WORK.parent))).toHaveText('WIP')
  await shot(page, 'parent-list')
  // The Tree: the parent stands over it, and says the decision.
  await toTree()
  await expect(says(row(page, AT_WORK.parent))).toHaveText('Need you to decide')
  await expect(says(row(page, AT_WORK.child))).toHaveText('Need you to decide')
  await shot(page, 'parent-tree')
  // Back in the List nothing of the Tree's word stays.
  await listKey(page).click()
  await openLists()
  await expect(says(card(page, AT_WORK.parent))).toHaveText('WIP')

  // One he closed and one he snoozed, each over an answer to read. The List: only the two answers are his; the snoozed parent waits, the closed one is Closed.
  await openLead(page, PROJECTS.aside)
  await expect(card(page, CLOSED.child)).toBeVisible()
  await expect(group('needs').getByTestId('org-thread-group-count')).toHaveText('2')
  expect(await cardsIn('needs')).toEqual([CLOSED.child, SNOOZED.child].sort())
  for (const x of [CLOSED, SNOOZED]) await expect(says(card(page, x.child))).toHaveText('Need you to read')
  await openLists()
  await expect(says(card(page, SNOOZED.parent))).toHaveText(/^Wait/)
  await shot(page, 'aside-list')
  // The Tree: the closed one says the answer below it; the snoozed one waits until its time, and the answer below it is his to read, as its group says.
  await toTree()
  for (const id of [CLOSED.parent, CLOSED.child, SNOOZED.child]) await expect(says(row(page, id))).toHaveText('Need you to read')
  await expect(says(row(page, SNOOZED.parent))).toHaveText(/^Wait/)
  await expect(group('needs').locator(`[data-thread-id="${SNOOZED.child}"]`)).toHaveCount(1)
  await shot(page, 'aside-tree')
})
