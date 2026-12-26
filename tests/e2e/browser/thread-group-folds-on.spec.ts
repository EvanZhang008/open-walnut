/**
 * The groups of a node's Threads fold as cards do (experiment threads_fold_by_state; groups by state,
 * brief_off; web/src/components/org/thread-group-folds.ts, useThreadListFolds.ts):
 *
 *  1. By default Needs you shows its cards, decisions and results in one list; Watching, Working, Waiting and Closed
 *     follow, each one line with its count; Pending triage comes last, one line with its count. A
 *     folded head with something for him in it carries the one unread dot (Watching here: its card
 *     has a reply he has not read).
 *  2. Every head folds and opens, Needs you too: every group opened, then Needs you
 *     folded by his click, still folded after a reload (with its count and dot), and the groups he
 *     opened still open.
 *  3. The heads line up: every head starts at the same left edge, its chevron, word and count on one
 *     line, nothing cut.
 * Stills at 1440x900 and 800x600, light and dark. The threads are written into the node's file before
 * its first read; invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { firstTurnOver, removeTask, send, shotTo } from './thread-reply-card-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/threadlist/stills-c`
const shot = shotTo(SHOTS)
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group']
const made: string[] = []
let lead = ''
const T = {
  needs1: 'th-00000000e001', needs2: 'th-00000000e002', read1: 'th-00000000e003', read2: 'th-00000000e004',
  working: 'th-00000000e005', waiting: 'th-00000000e006', closed: 'th-00000000e007', watched: 'th-00000000e008', triage: 'th-00000000e009',
}
const ORDER = ['needs', 'watching', 'working', 'waiting', 'done', 'triage']

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  for (const title of [`Beans ${STAMP}`, `Leeks ${STAMP}`]) made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // The lead has had its first turn: the one his visit starts would place the message below at its end.
  await firstTurnOver(request, walnutHome, lead)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const needs = (id: string, title: string, ask: string, min: number) => ({
    id, title, titled: true, state: 'needs', createdAt: at(min + 10), updatedAt: at(min), reply: ask, replyAt: at(min),
    opener: { text: 'Two ways to go.', at: at(min + 10), from: 'node', by: 'agent' }, messages: [],
  })
  const answered = (id: string, title: string, q: string, a: string, min: number) => ({
    id, title, titled: true, state: 'answered', createdAt: at(min + 10), updatedAt: at(min),
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(min + 10), text: q, via: 'chat', answer: { at: at(min), text: a } }],
  })
  const quiet = (id: string, title: string, state: string, words: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, createdAt: at(min + 10), updatedAt: at(min), reply: words, replyAt: at(min),
    opener: { text: words, at: at(min + 10), from: 'node', by: 'agent' }, messages: [], ...extra,
  })
  const threads = [
    needs(T.needs1, `Plant the leeks in the north bed or the south bed ${STAMP}`, 'North gets the morning sun, south stays wetter. Which bed?', 20),
    needs(T.needs2, `Buy a second water butt ${STAMP}`, 'A second butt costs forty and fills in one storm. Buy it?', 25),
    answered(T.read1, `Seed order ${STAMP}`, 'Did the bean seeds come?', 'Both packets came this morning, the runner beans and the broad beans.', 30),
    answered(T.read2, `Shed key ${STAMP}`, 'Where is the shed key?', 'Under the blue pot by the gate, as before.', 35),
    quiet(T.working, `Mend the fence by the compost ${STAMP}`, 'working', 'Cutting the new posts now.', 40),
    quiet(T.waiting, `Manure delivery ${STAMP}`, 'pending', 'The farm delivers on Friday.', 45),
    quiet(T.closed, `Cut the hedge ${STAMP}`, 'answered', 'The hedge is cut.', 50, { closed: { how: 'acked', at: at(5), by: 'human' } }),
    // Watched by him and answered under a waiting line he has not read: in Watching with a reply for him.
    {
      id: T.watched, title: `Slug traps ${STAMP}`, titled: true, state: 'pending', createdAt: at(70), updatedAt: at(15),
      watched: { at: at(60), by: 'human' }, latest: 'Asked the shop about beer traps', latest_at: at(15),
      messages: [{ id: 'tm-00000000e081', at: at(70), text: 'What keeps the slugs off the lettuce?', via: 'chat', answer: { at: at(15), text: 'Beer traps every two metres along the lettuce rows, emptied each morning, and a ring of copper tape round the raised bed. The shop has both, so I asked them to keep a roll of tape for us.', part: true, interim: true } }],
    },
    // His message the agent has not placed yet: Pending triage.
    {
      id: T.triage, title: `Rhubarb forcing pots ${STAMP}`, titled: true, state: 'new', createdAt: at(1), updatedAt: at(1), forNow: at(1),
      messages: [{ id: 'tm-00000000e091', at: at(1), text: 'Do we have forcing pots for the rhubarb?', via: 'chat' }],
    },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page): Promise<Locator> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  return rail
}

/** The groups drawn, top to bottom: id, open, count, dot, and how many cards each shows. */
const drawn = (rail: Locator) => rail.getByTestId('org-thread-groups').evaluate((root) => [...root.querySelectorAll<HTMLElement>('section[data-testid="org-thread-group"]')].map((s) => ({
  group: s.dataset.group!,
  open: s.dataset.open === 'true',
  count: s.querySelector('[data-testid="org-thread-group-count"]')?.textContent ?? '',
  dot: !!s.querySelector('[data-testid="org-thread-group-unread"]'),
  cards: s.querySelectorAll('[data-testid="org-thread"]').length,
})))
const head = (rail: Locator, g: string) => rail.locator(`section[data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread-group-head"]`)

/** Every head's left edge, its height, and whether its word and count sit inside it on one line. */
const headBoxes = (rail: Locator) => rail.getByTestId('org-thread-groups').evaluate((root) => [...root.querySelectorAll<HTMLElement>('[data-testid="org-thread-group-head"]')].map((h) => {
  const b = h.getBoundingClientRect()
  const label = h.querySelector<HTMLElement>('.org-thread-group-label')!.getBoundingClientRect()
  const count = h.querySelector<HTMLElement>('[data-testid="org-thread-group-count"]')!.getBoundingClientRect()
  const word = h.querySelector<HTMLElement>('.org-thread-group-label')!
  return {
    left: Math.round(b.left), height: Math.round(b.height),
    oneLine: Math.abs(label.top - count.top) < 6 && label.right <= count.left + 1 && count.right <= b.right + 0.5,
    cut: word.scrollWidth > word.clientWidth + 1,
  }
}))

async function checkHeads(rail: Locator): Promise<void> {
  const boxes = await headBoxes(rail)
  expect(boxes.length).toBe(ORDER.length)
  for (const b of boxes) {
    expect(b.left, 'every head starts at the same edge').toBe(boxes[0]!.left)
    expect(b.oneLine, 'word and count on one line, inside the head').toBe(true)
    expect(b.cut, 'no word cut').toBe(false)
    expect(b.height).toBeLessThan(40)
  }
}

for (const look of [{ name: 'w1440-light', width: 1440, height: 900, dark: false }, { name: 'w800-dark', width: 800, height: 600, dark: true }, { name: 'w1440-dark', width: 1440, height: 900, dark: true }, { name: 'w800-light', width: 800, height: 600, dark: false }]) {
  test(`every group folds, the two for him open, Pending triage last (${look.name})`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.setViewportSize({ width: look.width, height: look.height })
    if (look.dark) await page.emulateMedia({ colorScheme: 'dark' })
    await isolateUiPrefs(page)
    await pinPageFlags(page, FLAGS)
    await loadHome(page)
    let rail = await openLead(page)
    await expect.poll(async () => (await drawn(rail)).map((g) => g.group), { timeout: 20_000 }).toEqual(ORDER)

    // 1. The default: Needs you open, the rest one line with its count, Pending triage last.
    expect(await drawn(rail)).toEqual([
      // Two decisions and three to read; the watched thread's reply for him draws it here too (thread-groups.ts unread_reply).
      { group: 'needs', open: true, count: '5', dot: false, cards: 5 },
      { group: 'watching', open: false, count: '1', dot: true, cards: 0 },
      { group: 'working', open: false, count: '1', dot: false, cards: 0 },
      { group: 'waiting', open: false, count: '1', dot: false, cards: 0 },
      { group: 'done', open: false, count: '1', dot: false, cards: 0 },
      { group: 'triage', open: false, count: '1', dot: false, cards: 0 },
    ])
    await expect(head(rail, 'needs')).toContainText('Needs you')
    await checkHeads(rail)
    await shot(rail, `1-default-${look.name}`)
    await head(rail, 'triage').scrollIntoViewIfNeeded()
    await shot(rail, `1-default-bottom-${look.name}`)

    // 2. Every group opened; the heads are buttons, Needs you too.
    for (const g of ORDER.slice(1)) {
      await head(rail, g).click()
      await expect(head(rail, g)).toHaveAttribute('aria-expanded', 'true')
    }
    expect((await drawn(rail)).map((g) => [g.group, g.open, g.cards > 0])).toEqual(ORDER.map((g) => [g, true, true]))
    expect((await drawn(rail)).some((g) => g.dot), 'no dot on an open head').toBe(false)
    await checkHeads(rail)
    await head(rail, 'watching').scrollIntoViewIfNeeded()
    await shot(rail, `2-all-open-${look.name}`)

    // Needs you folded by his click: its count and dot stay; a reload keeps it, and the ones he opened.
    await head(rail, 'needs').scrollIntoViewIfNeeded()
    await head(rail, 'needs').click()
    await expect(head(rail, 'needs')).toHaveAttribute('aria-expanded', 'false')
    await loadHome(page)
    rail = await openLead(page)
    await expect.poll(async () => (await drawn(rail)).map((g) => `${g.group}:${g.open}`), { timeout: 20_000 }).toEqual(ORDER.map((g) => `${g}:${g !== 'needs'}`))
    expect((await drawn(rail))[0]).toEqual({ group: 'needs', open: false, count: '5', dot: true, cards: 0 })
    await checkHeads(rail)
    await rail.getByTestId('org-thread-groups').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await shot(rail, `3-needs-folded-after-reload-${look.name}`)
    // Put back for the next look: every group to its default.
    for (const g of ORDER) {
      const want = g === 'needs'
      if ((await head(rail, g).getAttribute('aria-expanded')) !== String(want)) await head(rail, g).click()
    }
    expect(errors).toEqual([])
  })
}
