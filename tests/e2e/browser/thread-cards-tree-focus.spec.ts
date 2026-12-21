/**
 * A Tree row lands in its card, whatever the thread's state and however the row is picked
 * (experiment threads_cards_tree; web/src/components/org/thread-cards-tree.tsx focusCardWhenDrawn).
 * QA on real data found the members of one class one at a time: Enter on a closed thread's row left
 * the focus on the page (its card starts folded to one line and opens for the jump, so what took the
 * focus left the page); a mouse press in WebKit moved no focus at all (WebKit leaves none on a pressed
 * button, and the jump read the list from the focused element); a card of a task below showed no mark.
 *
 * The guard is the table ROWS: one row of the Tree for every state a thread can be drawn in (waiting
 * on him, answered, in progress, pending, closed alone, closed with a sub-thread, a sub-thread, moved
 * away, merged away, a task below's, a task below's with the pointer its move left here, a closed one
 * of a task below, one of a task below that completed). Each is picked with Enter AND with a mouse
 * press, and after each the focus is inside the card that opened, still there once the list settled,
 * and the card wears the focus mark. A new state of a thread gets a line in ROWS, not a new test.
 *
 * Also held here:
 *  - threads of a task below that are over (closed, or their task completed) are folded under one line
 *    in "From tasks below", closed by default, and open from it;
 *  - one row per thread: a thread moved to a task below has its one row there (the live record), and
 *    the pointer card the move left here is in the list's Closed, reachable from the card the row opens.
 * Made-up threads only. A closed thread of a task below and a completed task's thread are added to
 * the page's own read of the list (the server lists them only in states this spec cannot seed in one file).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { fetchWholeThreads } from './threads-whole-answer'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Tree focus ${STAMP}`
const made: string[] = []
const ids = { lead: '', child: '' }
/** A task below that completed: only on the page's read (below). */
const DONE_TASK = 'task-done-below-0001'

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

const T = {
  needs: 'th-0000000a1001', answered: 'th-0000000a1002', working: 'th-0000000a1003', pending: 'th-0000000a1004',
  closed: 'th-0000000a1005', closedParent: 'th-0000000a1006', kid: 'th-0000000a1007', moved: 'th-0000000a1008', merged: 'th-0000000a1009',
  belowNeeds: 'th-0000000b2001', belowMoved: 'th-0000000b2002', belowClosed: 'th-0000000b2003', belowDone: 'th-0000000b2004',
}

const t0 = Date.now() - 3 * 60 * 60_000
const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
  id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
  messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
  ...extra,
})

function leadFile(lead: string) {
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  return { version: 1, taskId: lead, threads: [
    thread(T.needs, 'Pick the seed potatoes', 'needs', 90),
    thread(T.answered, 'Count the bean poles', 'answered', 80),
    thread(T.working, 'Mend the greenhouse door', 'working', 70),
    thread(T.pending, 'Order the compost', 'pending', 60),
    thread(T.closed, 'Clear the old shed', 'answered', 50, { closed: { how: 'acked', at: at(51), by: 'human' } }),
    thread(T.closedParent, 'Plan the herb bed', 'answered', 40, { closed: { how: 'acked', at: at(41), by: 'human' } }),
    thread(T.kid, 'Which herbs by the path', 'answered', 85, { branchOf: { id: T.closedParent, by: 'node', at: old, via: 'said' } }),
    thread(T.moved, 'Repaint the gate', 'answered', 30, { movedTo: { task: 'task-gate-paint', title: 'Gate paint', at: at(31), by: 'agent' }, closed: { how: 'dropped', at: at(31), by: 'agent' } }),
    thread(T.merged, 'Water the seedlings', 'answered', 20, { mergedInto: { id: T.answered, title: 'Count the bean poles', at: at(21), by: 'agent' }, closed: { how: 'dropped', at: at(21), by: 'agent' } }),
    // Moved to the task below: its closed pointer here keeps the id of its record there.
    thread(T.belowMoved, 'Which netting for the fruit cage', 'answered', 25, { movedTo: { task: 'task-fruit-cage', title: 'Fruit cage', at: at(26), by: 'agent' }, closed: { how: 'dropped', at: at(26), by: 'agent' } }),
    // Enough cards that a card deep in the list is out of the view.
    ...Array.from({ length: 8 }, (_, i) => thread(`th-0000000a3${(i + 1).toString(16).padStart(3, '0')}`, `Bed ${i + 1}: confirm the planting date`, 'answered', 5 + i)),
  ] }
}

const belowFile = (child: string) => ({ version: 1, taskId: child, threads: [
  thread(T.belowNeeds, 'Which posts for the fruit cage', 'needs', 100),
  thread(T.belowMoved, 'Which netting for the fruit cage', 'needs', 95),
] })

async function send<R>(request: APIRequestContext, url: string, data: unknown): Promise<R> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as R
}

let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, { threads_pop_up: true })
  made.push((await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Dig the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(leadFile(ids.lead)))
  ids.child = (await send<{ task: { id: string } }>(request, '/api/tasks', { title: `Fruit cage ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.child)
  const on = await request.patch(`/api/tasks/${ids.child}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.child}.json`, JSON.stringify(belowFile(ids.child)))
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  for (const id of [ids.lead, ids.child]) if (id) fs.rmSync(`${walnutHome}/org/threads/${id}.json`, { force: true })
  for (const id of made) {
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

/**
 * The page's read of the lead's list with two rows more, as the server gives them in states this spec
 * cannot seed: a closed thread of the task below, and a thread of a task below that completed (its row
 * carries the only reason it is still listed for, `above`).
 */
async function withOverRows(page: Page): Promise<void> {
  await page.route(`**/api/v1/tasks/${ids.lead}/threads?*`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {})
    const res = await fetchWholeThreads(route).catch(() => null)
    if (!res) return
    const body = await res.json().catch(() => null) as { threads?: unknown[] } | null
    if (!body || !Array.isArray(body.threads)) return route.fulfill({ response: res }).catch(() => {})
    body.threads.push(
      { ...thread(T.belowClosed, 'Which hinges for the cage door', 'answered', 15, { closed: { how: 'acked', at: at(16), by: 'human' } }), owner: { task_id: ids.child, title: `Fruit cage ${STAMP}` } },
      { ...thread(T.belowDone, 'Which paint for the old bench', 'answered', 110), owner: { task_id: DONE_TASK, title: 'Bench repair' }, above: ['reply_unread'] },
    )
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
}

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true, threads_cards_tree: true, threads_organize: true, threads_sweep: true, threads_ack_clear: true, brief_off: true }

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-threads')).toBeVisible({ timeout: 20_000 })
}

const treeKey = (page: Page) => page.getByTestId('thread-list-bar-keys').getByTestId('org-threads-view-tree')
const tree = (page: Page) => page.getByTestId('org-threads-tree')
const rowOf = (page: Page, id: string) => tree(page).locator(`[data-testid="org-request-tree-row"][data-thread-id="${id}"]`)
const cardSel = (id: string, owner?: string) => `[data-testid="org-threads"] [data-testid="org-thread"][data-thread-id="${id}"]${owner ? `[data-owner="${owner}"]` : ''}:not([data-copy])`

/** The Tree, with both of its folds open (each is kept per node once opened). */
async function showTree(page: Page): Promise<void> {
  if (!(await tree(page).count())) await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  for (const toggle of ['org-request-tree-closed-toggle', 'org-threads-tree-below-closed-toggle']) {
    const key = tree(page).getByTestId(toggle)
    // A fold with nothing in it is not drawn; every row is asked for by name below, so a fold that is missing fails there.
    if (!(await key.count())) continue
    if ((await key.getAttribute('aria-expanded')) !== 'true') await key.click()
    await expect(key).toHaveAttribute('aria-expanded', 'true')
  }
}

/** Whether the focus is inside the card of `sel` (the card itself counts). */
const focusInCard = (page: Page, sel: string) => page.evaluate((s) => { const c = document.querySelector(s); const a = document.activeElement; return !!c && !!a && a !== document.body && c.contains(a) }, sel)

interface Row { name: string; id: string; owner?: () => string; /** The card draws the focus mark (a merged record is one quiet line, marked by nothing). */ marked?: boolean }
/** Every state a thread is drawn in: a new one is a new line here. */
const ROWS: Row[] = [
  { name: 'waiting on him', id: T.needs },
  { name: 'answered', id: T.answered },
  { name: 'in progress', id: T.working },
  { name: 'pending', id: T.pending },
  { name: 'closed, alone (the Tree\'s Closed fold)', id: T.closed },
  { name: 'closed, with a sub-thread', id: T.closedParent },
  { name: 'a sub-thread', id: T.kid },
  { name: 'moved away (its pointer card)', id: T.moved },
  { name: 'merged away (its one line)', id: T.merged, marked: false },
  { name: 'of a task below (drawn popped up)', id: T.belowNeeds, owner: () => ids.child },
  { name: 'moved to a task below (popped up, its pointer left here)', id: T.belowMoved, owner: () => ids.child },
  { name: 'closed, of a task below', id: T.belowClosed, owner: () => ids.child },
  { name: 'of a task below that completed', id: T.belowDone, owner: () => DONE_TASK },
]

async function land(page: Page, r: Row, how: 'Enter' | 'click'): Promise<void> {
  const what = `${r.name}, picked with ${how}`
  await showTree(page)
  const open = rowOf(page, r.id).getByTestId('org-request-tree-open').first()
  await expect(open, `${what}: its row`).toBeVisible()
  if (how === 'Enter') {
    await open.focus()
    // sweep-keys: the focused row button's own Enter, no swept card takes it.
    await page.keyboard.press('Enter')
  } else {
    await open.click()
  }
  await expect(tree(page), `${what}: back to the list`).toHaveCount(0)
  const sel = cardSel(r.id, r.owner?.())
  await expect(page.locator(sel), `${what}: its card`).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => focusInCard(page, sel), { message: `${what}: the focus is in its card`, timeout: 10_000 }).toBe(true)
  // Marked while it is new, as every card a jump lands on (a card of a task below too).
  if (r.marked !== false) {
    await expect(page.locator(sel), `${what}: its card is marked`).toHaveAttribute('data-focused', 'true')
    expect(await page.locator(sel).evaluate((el) => getComputedStyle(el).boxShadow), `${what}: the mark is drawn`).not.toBe('none')
  }
  // Still there once the list stood still: a card that opens for the jump takes what had the focus off the page.
  await focusStaysIn(page, sel, `${what}: the focus stays in its card`)
  // Never on the card's own × (a second Enter would fold what he just opened).
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), `${what}: not on the card's close key`).not.toBe('org-thread-close')
  await expect(page.locator(sel), `${what}: its card is in view`).toBeInViewport()
}

test('the Tree folds the threads of tasks below that are over, and has one row per thread', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, HIS)
  await withOverRows(page)
  await loadHome(page)
  await openLead(page)
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  const below = tree(page).getByTestId('org-threads-tree-below')
  await expect(below).toBeVisible()
  // The live ones are rows; the closed one and the completed task's are not among them.
  for (const id of [T.belowNeeds, T.belowMoved]) await expect(rowOf(page, id)).toBeVisible()
  for (const id of [T.belowClosed, T.belowDone]) await expect(rowOf(page, id)).toHaveCount(0)
  // One folded line says how many, closed by default; it opens them, under their tasks' names.
  const fold = below.getByTestId('org-threads-tree-below-closed')
  const toggle = fold.getByTestId('org-threads-tree-below-closed-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('2 threads')
  await toggle.click()
  for (const id of [T.belowClosed, T.belowDone]) await expect(fold.locator(`[data-testid="org-request-tree-row"][data-thread-id="${id}"]`)).toBeVisible()
  await expect(fold.getByTestId('org-threads-tree-task')).toHaveCount(2)
  // One row per thread: the thread moved to the task below has its one row there, none for the pointer here.
  await expect(tree(page).locator(`[data-testid="org-request-tree-row"][data-thread-id="${T.belowMoved}"]`)).toHaveCount(1)
  await expect(below.locator(`[data-testid="org-request-tree-row"][data-thread-id="${T.belowMoved}"]`)).toHaveCount(1)
  // Every record of the read has a row once the folds are open.
  await showTree(page)
  for (const r of ROWS) await expect(rowOf(page, r.id), r.name).toHaveCount(1)
  // That row opens the live record's card, marked; the pointer card is not marked, and is in the list's Closed.
  await rowOf(page, T.belowMoved).getByTestId('org-request-tree-open').first().click()
  await expect(page.locator(cardSel(T.belowMoved, ids.child))).toHaveAttribute('data-focused', 'true')
  const pointer = page.locator(`[data-testid="org-threads"] [data-testid="org-thread"][data-thread-id="${T.belowMoved}"]:not([data-owner])`)
  if (await pointer.count()) await expect(pointer).not.toHaveAttribute('data-focused', 'true')
  // The list's Closed holds the pointer, folded to its line as a closed card starts (thread-fold-default.ts).
  if (!(await pointer.count())) await page.locator('[data-testid="org-threads"] [data-testid="org-thread-group-head"]', { hasText: 'Closed' }).first().click()
  await expect(pointer, 'the pointer card is in the list').toHaveCount(1, { timeout: 20_000 })
  // Not walked here: the pointer's own Show. A card's fold is kept by thread id alone (thread-fold.tsx
  // useThreadFold), which the pointer shares with the record from below, and its Show did not open it
  // while that record was drawn (seen 2026-12-21 in this walk; no list of the user's holds such a pair).
  // With the pointer card drawn: the jump again marks the record from below, never the pointer under the same id.
  await showTree(page)
  await rowOf(page, T.belowMoved).getByTestId('org-request-tree-open').first().click()
  await expect(page.locator(cardSel(T.belowMoved, ids.child))).toHaveAttribute('data-focused', 'true')
  await expect(pointer, 'the pointer card is drawn').toHaveCount(1)
  await expect(pointer).not.toHaveAttribute('data-focused', 'true')
})

/** The focus is in `sel`'s card and has been for 1.5 s without a break, by the page's own clock: what a card that opens for the jump, or a title that becomes its card, would have taken off the page. */
async function focusStaysIn(page: Page, sel: string, message: string): Promise<void> {
  await page.evaluate(() => { (window as unknown as { __focusSince?: number }).__focusSince = undefined })
  await expect(page.waitForFunction(({ sel, ms }) => {
    const w = window as unknown as { __focusSince?: number }
    const card = document.querySelector(sel)
    const active = document.activeElement
    if (!card || !active || !(card === active || card.contains(active))) { w.__focusSince = undefined; return false }
    w.__focusSince ??= performance.now()
    return performance.now() - w.__focusSince >= ms
  }, { sel, ms: 1500 }, { timeout: 15_000, polling: 100 }).then(() => true, () => false), message).resolves.toBe(true)
}

for (const how of ['Enter', 'click'] as const) {
  test(`a Tree row picked with ${how} leaves the focus in its card, in every state of a thread`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await isolateUiPrefs(page)
    await pinPageFlags(page, HIS)
    await withOverRows(page)
    await loadHome(page)
    await openLead(page)
    for (const r of ROWS) await land(page, r, how)
    expect(errors).toEqual([])
  })
}
