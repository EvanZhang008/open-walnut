/**
 * A completed task's answered threads close into Done by themselves (experiment
 * threads_complete_task_closes, src/core/org/thread-complete-close.ts), in the task's Threads pane.
 *
 * The task (complete-task-close-fixture.ts) completed three days ago; its cards are two days quiet.
 *  1. With the switch off his answered card stands in For your information; the switch turned on
 *     closes it with no click of his: it leaves For your information and stands in Done, reading
 *     "Closed by Walnut: Its task was completed." with Reopen. His decision card stays in
 *     Needs you. Nothing of his is marked read.
 *  2. Five answered cards closed in one go leave one "5 moved to Done" line, not five.
 * Pictured at 1280x800. This file writes only its own task's Threads and puts its switches back.
 *
 * Needs its own config, which seeds the task and lets the closes run (the shared fixture has neither):
 *   bun x playwright test --config tests/e2e/browser/complete-task-close.config.ts --project chromium --retries=0
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { FOR_INFO_LABEL } from '../../../src/core/org/thread-group-label'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { CT_SESSION_ID, CT_TASK_ID } from './complete-task-close-fixture'
import { COMPLETE_CLOSE_WHY } from '../../../src/core/org/thread-complete-close'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SHOTS = process.env.COMPLETE_CLOSES_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/complete-closes`
const FLAGS = { threads_one_card: true, threads_close_settled: true, threads_done_group: true, threads_fold_by_state: true, threads_node_closes_finished: true }
const SWITCH = 'threads_complete_task_closes'
const DAY = 24 * 3600_000
let release: RestoreServerFlags | null = null
// The switch under test, held on only from the moment a test turns it on until that test ends.
let switchOn: RestoreServerFlags | null = null
let home = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const th = (n: number) => `th-c${String(n).padStart(10, '0')}`
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const BEDS = [2, 3, 4, 5, 6]

/** An answered card of his, two days quiet, its own words. */
const answered = (n: number, bed: string) => ({
  id: th(n), title: `Mulch for the ${bed}`, titled: true, state: 'answered', createdAt: ago(2 * DAY + 60_000), updatedAt: ago(2 * DAY), reply: `The ${bed} is mulched with straw.`, replyAt: ago(2 * DAY),
  messages: [{ id: `tm-c${String(n).padStart(10, '0')}`, at: ago(2 * DAY + 60_000), text: `Should the ${bed} get mulch?`, via: 'chat', answer: { at: ago(2 * DAY), text: `The ${bed} is mulched with straw.` } }],
})

function writeThreads(threads: unknown[]): void {
  const dir = `${home}/org/threads`
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(`${dir}/${CT_TASK_ID}.json`, JSON.stringify({ version: 1, taskId: CT_TASK_ID, threads }))
}

const pane = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${CT_SESSION_ID}"]`).getByTestId('session-threads-pane')
const group = (root: Locator, g: string) => root.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)

async function openPane(page: Page): Promise<Locator> {
  await pinPageFlags(page, FLAGS)
  await isolateUiPrefs(page)
  await seedColumns(page, [CT_SESSION_ID])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${CT_SESSION_ID}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const root = pane(page)
  await expect(root.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return root
}

async function shot(page: Page, name: string, at: Locator): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await at.evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** Turns the switch on (held, so it is put back as it was): the closes run with no click of his. */
async function turnOn(request: APIRequestContext): Promise<void> {
  switchOn = await holdServerFlags(request, home, { [SWITCH]: true })
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  release = await holdServerFlags(request, home, FLAGS)
})

test.afterEach(async ({ request }) => {
  await switchOn?.(request)
  switchOn = null
})

test.afterAll(async ({ request }) => {
  await release?.(request)
})

test('the switch on: his answered card leaves For your information for Done, "Closed by Walnut" with Reopen, nothing of his read', async ({ page, request }) => {
  writeThreads([
    answered(1, 'tomato bed'),
    { id: th(9), title: 'Rosemary: bed or pot', titled: true, state: 'needs', needsAt: ago(2 * DAY), createdAt: ago(2 * DAY + 60_000), updatedAt: ago(2 * DAY), ask: 'A pot or the bed for the rosemary?',
      reply: 'Pick where the rosemary goes. I recommend a pot.', replyAt: ago(2 * DAY), options: [{ id: 'pot', label: 'A pot', recommended: true }, { id: 'bed', label: 'The bed' }],
      messages: [{ id: 'tm-c0000000009', at: ago(2 * DAY + 60_000), text: 'Where should the rosemary go?', via: 'chat' }] },
  ])
  const root = await openPane(page)
  const read = group(root, 'read')
  await expect(read.getByTestId('org-thread-group-head')).toContainText(FOR_INFO_LABEL, { timeout: 15_000 })
  await expect(read.locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(1)
  await shot(page, '1-before', root)

  await turnOn(request)
  // No click of his: the page hears the close and the card moves.
  await expect(read.locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(0, { timeout: 30_000 })
  const done = group(root, 'finished')
  await expect(done.getByTestId('org-thread-group-head')).toContainText('Done')
  if ((await done.getAttribute('data-open')) !== 'true') await done.getByTestId('org-thread-group-head').click()
  const card = done.locator(`[data-testid="org-thread"][data-thread-id="${th(1)}"]`)
  await expect(card).toHaveCount(1)
  const listed = await (await request.get(`/api/v1/tasks/${CT_TASK_ID}/threads`)).json() as { threads: Array<{ id: string; known?: unknown; closed?: { why?: string }; messages: Array<{ readAt?: string }> }> }
  const t1 = listed.threads.find((t) => t.id === th(1))!
  expect(t1.closed?.why).toBe(COMPLETE_CLOSE_WHY)
  // A folded group draws a row per card: Show opens it whole.
  const show = card.getByRole('button', { name: 'Show', exact: true })
  if (await show.count()) await show.click()
  await expect(card.getByTestId('org-thread-closed')).toContainText(`Closed by Walnut: ${t1.closed!.why}`)
  await expect(card.getByTestId('org-thread-reopen')).toBeVisible()
  // Nothing of his marked read.
  expect(t1.known).toBeUndefined()
  expect(t1.messages.every((m) => m.readAt === undefined)).toBe(true)
  // His decision stays where it waits for him.
  await expect(group(root, 'needs').locator(`[data-thread-id="${th(9)}"]`)).toHaveCount(1)
  expect(listed.threads.find((t) => t.id === th(9))?.closed).toBeUndefined()
  await shot(page, '2-in-done', card)
})

test('five answered cards closed in one go leave one "5 moved to Done" line', async ({ page, request }) => {
  writeThreads(BEDS.map((n, i) => answered(n, ['mint bed', 'sage bed', 'basil bed', 'chive bed', 'dill bed'][i]!)))
  const root = await openPane(page)
  const read = group(root, 'read')
  for (const n of BEDS) await expect(read.locator(`[data-thread-id="${th(n)}"]`)).toHaveCount(1, { timeout: 15_000 })
  await turnOn(request)
  for (const n of BEDS) await expect(read.locator(`[data-thread-id="${th(n)}"]`)).toHaveCount(0, { timeout: 30_000 })
  const notes = read.getByTestId('org-thread-move-note')
  await expect(notes).toHaveCount(1)
  await expect(notes).toHaveAttribute('data-count', '5')
  await expect(notes).toContainText('5 moved to Done')
  await shot(page, '3-folded-moves', root)
})
