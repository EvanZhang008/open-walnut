/**
 * Every thread card folds, and the quiet ones start folded (experiment threads_fold_by_state;
 * web/src/components/org/thread-fold-default.ts, thread-fold.tsx). On a node's Threads in their
 * groups (brief_off), with the reply as the card (threads_reply_is_card):
 *
 *  1. A Waiting card with a reply he has not read is drawn among the cards for him folded to its
 *     line: its word, its subject, its newest line and the unread dot; Show opens it; a reload keeps
 *     it open; its x folds it again, kept over a reload too.
 *  2. A Needs you card and a review card start open.
 *  3. A Waiting card that comes to need him opens by itself.
 *  4. A fold an older build stored (the signature alone) still folds its card.
 *  5. A folded group (Waiting) still starts folded; opened, its plain Waiting card is one line.
 *  6. The experiment off: every card is drawn whole until he folds it, the stored fold still folds.
 * Stills of the folded and the open list at 1440x900 and 800 wide. The threads are written into
 * the node's file before its first read; invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send, shotTo } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/cardfold/stills`
const shot = shotTo(SHOTS)
const FLAG = 'threads_fold_by_state'
// The reply card is in force only with its card lines and one matter on too; the groups need brief_off.
const BASE = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off']
const WHY = { user_kind: 'user_info', user_kind_why: 'It is his own choice of which gate goes first.' }
const made: string[] = []
let lead = ''
const T = { wait: 'th-00000000f001', move: 'th-00000000f002', needs: 'th-00000000f003', review: 'th-00000000f004', old: 'th-00000000f005', plain: 'th-00000000f006' }
const LATEST_WAIT = 'Asked the farm shop about hinge sizes'
const SUBSTANCE = 'The north gate needs two heavy hinges and the south gate a new latch. The farm shop has both in stock and delivers on Thursday, so I asked them to hold one set for us.'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  for (const title of [`Hinges ${STAMP}`, `Latches ${STAMP}`]) made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  // His question answered with words for him under a waiting line: drawn for him, reading Waiting.
  const waitingWithReply = (id: string, title: string, ask: string, min: number) => ({
    id, title, titled: true, state: 'pending', createdAt: at(min + 20), updatedAt: at(min),
    latest: LATEST_WAIT, latest_at: at(min),
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(min + 20), text: ask, via: 'chat', answer: { at: at(min), text: SUBSTANCE, part: true, interim: true } }],
  })
  const threads = [
    waitingWithReply(T.wait, `Gate hinges for the south field, the lane and the old orchard ${STAMP}`, 'Which gates need new hinges before the sheep move?', 30),
    waitingWithReply(T.move, `Gate latches ${STAMP}`, 'Can the south gate get a latch this week?', 35),
    {
      id: T.needs, title: `Order the hinges ${STAMP}`, titled: true, state: 'needs', createdAt: at(50), updatedAt: at(40),
      reply: 'Send the hinge order to the farm shop today? It arrives on Thursday.', replyAt: at(40),
      opener: { text: 'The hinge order is ready to send.', at: at(50), from: 'node', by: 'agent' }, messages: [],
    },
    {
      id: T.review, title: `Fence paint ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(45),
      messages: [{ id: 'tm-00000000f041', at: at(60), text: 'Did the fence paint come?', via: 'chat', answer: { at: at(45), text: 'Both tins came this morning, the green you picked.' } }],
    },
    {
      id: T.old, title: `Plant the pear trees ${STAMP}`, titled: true, state: 'needs', createdAt: at(70), updatedAt: at(55),
      reply: 'Plant the pear trees by the wall or by the pond?', replyAt: at(55),
      opener: { text: 'Two places for the pear trees.', at: at(70), from: 'node', by: 'agent' }, messages: [],
    },
    {
      id: T.plain, title: `Barn roof ${STAMP}`, titled: true, state: 'pending', createdAt: at(90), updatedAt: at(80),
      reply: 'The builder comes on Monday for the roof tiles.', replyAt: at(80),
      opener: { text: 'Two roof tiles slipped in the storm.', at: at(90), from: 'node', by: 'agent' }, messages: [],
    },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** An older build's fold of the pear trees card (the fold's value is its signature), stored once per tab. */
async function storeOldFold(page: Page): Promise<void> {
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('pw-old-fold')) return
    sessionStorage.setItem('pw-old-fold', '1')
    localStorage.setItem('open-walnut-view:ask-fold.org-thread', JSON.stringify([[id, 'needs||']]))
  }, T.old)
}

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

const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const folded = (c: Locator) => c.locator('[data-testid="org-thread-folded"]')
const head = (c: Locator) => c.getByTestId('org-thread-head')

/** The card's folded line scrolled to the middle of the list, every part of it wholly on screen. */
async function lineInView(page: Page, card: Locator): Promise<void> {
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const line = folded(card)
  await expect(line).toBeVisible()
  for (const id of ['org-thread-state', 'org-thread-show']) await expect(card.getByTestId(id)).toBeInViewport({ ratio: 1 })
  // The unread reply is the state mark's own red dot; its words are for a screen reader only (ThreadState.tsx `unread`).
  const mark = card.getByTestId('org-thread-state')
  await expect(mark).toHaveAttribute('data-unread', 'true')
  await expect(mark.locator('i')).toBeInViewport({ ratio: 1 })
  expect(await mark.locator('i').evaluate((i) => {
    const probe = i.ownerDocument.createElement('i')
    probe.style.background = 'var(--error, #FF3B30)'
    i.parentElement!.append(probe)
    const red = getComputedStyle(probe).backgroundColor
    probe.remove()
    return getComputedStyle(i).backgroundColor === red
  }), 'its dot is the red of what needs him').toBe(true)
  await expect(card.getByTestId('org-thread-latest')).toBeInViewport()
  const view = page.viewportSize()!
  const box = (await line.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
}

test('quiet cards start folded, his Show and x win and are kept, a card that needs him opens', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...BASE, FLAG])
  await storeOldFold(page)
  await loadHome(page)
  let rail = await openLead(page)

  // 1. The Waiting card with an unread reply: one line among the cards for him, with its news.
  const wait = cardIn(rail, T.wait)
  await expect(folded(wait)).toBeVisible({ timeout: 20_000 })
  await expect(wait).toHaveAttribute('data-fold-default', 'true')
  await expect(wait).toHaveAttribute('data-unread', 'true')
  await expect(wait.getByTestId('org-thread-state')).toHaveText('Waiting')
  await expect(wait.getByTestId('org-thread-latest')).toHaveText(LATEST_WAIT)
  await expect(wait.getByTestId('org-thread-folded-unread')).toHaveText('A reply you have not read')
  await expect(head(wait)).toHaveCount(0)
  // 2. Needs you and the review card: open. 4. The old fold: still one line, by his choice.
  await expect(head(cardIn(rail, T.needs))).toBeVisible()
  await expect(head(cardIn(rail, T.review))).toBeVisible()
  const old = cardIn(rail, T.old)
  await expect(folded(old)).toBeVisible()
  await expect(old).not.toHaveAttribute('data-fold-default', 'true')
  // The counts do not change: the Waiting cards with a reply still count among the cards for him.
  const forHim = rail.locator('section[data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread-group-count"]')
  const countBefore = await forHim.count() ? await forHim.textContent() : null
  await shot(rail, 'on-folded-1440')
  // The whole window, and the rail at 800 wide, with the folded Waiting lines in view: each part of
  // the line (its title, its newest words, its red mark, Show) is on screen, nothing cut off.
  await lineInView(page, cardIn(rail, T.wait))
  await page.screenshot({ path: `${SHOTS}/on-folded-window-1440-full.png` })
  await page.setViewportSize({ width: 800, height: 900 })
  await lineInView(page, cardIn(rail, T.wait))
  await shot(rail, 'on-folded-800')
  await page.setViewportSize({ width: 1440, height: 900 })

  // Show opens it, and a reload keeps it open.
  await cardIn(rail, T.wait).getByTestId('org-thread-show').click()
  await expect(head(cardIn(rail, T.wait))).toBeVisible()
  await shot(rail, 'on-open-1440')
  await page.reload()
  rail = await openLead(page)
  await expect(head(cardIn(rail, T.wait))).toBeVisible({ timeout: 20_000 })
  await expect(folded(cardIn(rail, T.move))).toBeVisible()
  // Its x folds it, kept over a reload too.
  await cardIn(rail, T.wait).getByTestId('org-thread-close').click()
  await expect(folded(cardIn(rail, T.wait))).toBeVisible()
  await expect(cardIn(rail, T.wait)).not.toHaveAttribute('data-fold-default', 'true')
  await page.reload()
  rail = await openLead(page)
  await expect(folded(cardIn(rail, T.wait))).toBeVisible({ timeout: 20_000 })
  await page.setViewportSize({ width: 800, height: 900 })
  await cardIn(rail, T.move).getByTestId('org-thread-show').click()
  await expect(head(cardIn(rail, T.move))).toBeVisible()
  await shot(rail, 'on-open-800')
  await cardIn(rail, T.move).getByTestId('org-thread-close').click()
  await expect(folded(cardIn(rail, T.move))).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  if (countBefore !== null) await expect(forHim).toHaveText(countBefore)

  // 3. The latches card comes to need him: it opens by itself (his fold was for Waiting).
  await send(request, 'patch', `/api/v1/tasks/${lead}/threads/${T.move}`, { state: 'needs', reply: 'Order the latch for the south gate now?', ...WHY })
  await expect(head(cardIn(rail, T.move))).toBeVisible({ timeout: 20_000 })
  await expect(cardIn(rail, T.move)).toHaveAttribute('data-group', 'needs')

  // 5. The Waiting group still starts folded; opened, its plain Waiting card is one line.
  const waitingGroup = rail.locator('section[data-testid="org-thread-group"][data-group="waiting"]')
  await expect(cardIn(waitingGroup, T.plain)).toHaveCount(0)
  await waitingGroup.getByTestId('org-thread-group-head').click()
  await expect(folded(cardIn(waitingGroup, T.plain))).toBeVisible()
  await expect(cardIn(waitingGroup, T.plain)).not.toHaveAttribute('data-unread', 'true')
  await cardIn(waitingGroup, T.plain).getByTestId('org-thread-show').click()
  await expect(head(cardIn(waitingGroup, T.plain))).toBeVisible()
  expect(errors).toEqual([])
})

test('the experiment off: every card is drawn whole until he folds it, a stored fold still folds', async ({ page }) => {
  // Its own browser context (each test's): nothing the first test stored.
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, BASE, [FLAG])
  await storeOldFold(page)
  await loadHome(page)
  const rail = await openLead(page)
  await expect(head(cardIn(rail, T.wait))).toBeVisible({ timeout: 20_000 })
  await expect(rail.locator('[data-fold-default], [data-testid="org-thread-folded-unread"]')).toHaveCount(0)
  await expect(head(cardIn(rail, T.needs))).toBeVisible()
  await expect(head(cardIn(rail, T.review))).toBeVisible()
  await expect(folded(cardIn(rail, T.old))).toBeVisible()
  // Its x folds it as before, Show opens it.
  await cardIn(rail, T.wait).getByTestId('org-thread-close').click()
  await expect(folded(cardIn(rail, T.wait))).toBeVisible()
  await expect(cardIn(rail, T.wait).getByTestId('org-thread-folded-unread')).toHaveCount(0)
  await cardIn(rail, T.wait).getByTestId('org-thread-show').click()
  await expect(head(cardIn(rail, T.wait))).toBeVisible()
  await shot(rail, 'off-1440')
  expect(errors).toEqual([])
})
