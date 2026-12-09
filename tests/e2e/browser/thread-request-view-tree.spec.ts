/**
 * Sub-threads on the new Threads screen (experiment threads_request_view with threads_layers;
 * web/src/components/org/request-view-tree.tsx), walked with real clicks on the Org page's side panel
 * of a lead, on invented garden threads stored as threads_requests keeps them:
 *
 *   Garden plan   #91 his request with its answer A1, #92 a later request of his (Branch out target)
 *   Seed order    a sub-thread of Garden plan that started from #91 A1 (branchOf.from)
 *
 * Off (threads_request_view off): the side panel is the cards as before, the old "Parent:" line on
 * the sub-thread's card, no List / Tree bar. On: the sub-thread's header says "Parent: Garden plan",
 * which opens the parent's page; that page lists its sub-threads with their counts and, under #91,
 * "Sub-thread started here"; Tree shows the parent with its sub-thread under it, each row opening its
 * page, where "started from #91 · A1" opens the parent at #91; Branch out on #92 moves it into a new
 * sub-thread whose page opens; Branch out on A1 with his words greys the card "Branched out" and the
 * server makes a sub-thread starting at #91 A1. Never production.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { preparePage, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Seed beds ${STAMP}`
const V: View = { width: 1440, height: 900, theme: 'light' }
const STILLS = process.env.REQUEST_TREE_STILLS ?? 'test-results/request-view-tree'
const VIDEO = process.env.REQUEST_TREE_VIDEO === '1'
const PAGE_FLAGS = ['threads_one_card', 'threads_reply_is_card', 'threads_modes', 'threads_layers']
const OFF = ['threads_box_input', 'top_thread', 'threads_layers_auto']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', leadSid: '' }
const PLAN = 'th-e2d0000000a1'
const SEEDS = 'th-e2d0000000a2'

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height }, ...(VIDEO ? { video: 'on' } : {}) })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (name: string, minAgo: number, kind: string, text: string) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer' })
const pause = (page: Page) => page.waitForTimeout(VIDEO ? 1200 : 100)

function threadsFile(node: string) {
  return {
    version: 1, taskId: node, threads: [
      {
        id: PLAN, title: `Garden plan ${STAMP}`, titled: true, state: 'answered', tno: 10, createdAt: at(120), updatedAt: at(30),
        messages: [
          { id: 'tm-e2d00a01', at: at(120), text: 'Plan the vegetable beds for next spring.', via: 'chat', readsNothing: true, req: 91, round: 'A', replies: [reply('A1', 100, 'answer', 'Four beds: roots, brassicas, legumes, and a salad bed by the door.')] },
          { id: 'tm-e2d00a02', at: at(60), text: 'Should the salad bed get a cold frame?', via: 'chat', readsNothing: true, req: 92, round: 'B', replies: [reply('B1', 30, 'update', 'Looking at two frames that fit a 1.2 m bed.')] },
        ],
      },
      {
        id: SEEDS, title: `Seed order ${STAMP}`, titled: true, state: 'working', tno: 11, createdAt: at(90), updatedAt: at(20),
        branchOf: { id: PLAN, name: `Garden plan ${STAMP}`, by: 'human', at: at(90), via: 'split', from: { req: 91, name: 'A1' } },
        messages: [{ id: 'tm-e2d00b01', at: at(90), text: 'Which seed catalogue for the roots bed?', via: 'chat', readsNothing: true, req: 93, round: 'A', replies: [] }],
      },
    ],
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Spring sowing ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(task)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead)))
  // The lead's chat: his words from a card go there (a Branch out from a reply is a send).
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started. MOCK_PERSIST_TURNS', taskId: ids.lead })
  await expect.poll(async () => (ids.leadSid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_layers: true, threads_layers_auto: false, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_box_input: false, threads_modes: true, top_thread: false })
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function still(page: Page, name: string, el?: Locator): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  if (el) await el.screenshot({ path: `${STILLS}/${name}.png` })
  else await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: 0, y: 0, width: 1280, height: V.height } })
}

type Listed = { id: string; title: string; branchOf?: { id: string; from?: { req: number; name?: string } }; messages: Array<{ id: string; text: string }> }
async function threadsOf(request: APIRequestContext): Promise<Listed[]> {
  return ((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Listed[] }).threads ?? []
}

const listOf = (root: Locator) => root.locator('[data-testid="org-requests"][data-view="list"]')
const pageOf = (root: Locator, id: string) => root.locator(`[data-testid="org-requests"][data-view="thread"][data-thread-id="${id}"]`)

async function openLeadRail(page: Page): Promise<Locator> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  return page.getByTestId('org-rail')
}

test('off: the side panel is the cards as before, the old Parent line on the sub-thread\'s card, no List / Tree', async ({ page }) => {
  await preparePage(page, V, PAGE_FLAGS, [...OFF, 'threads_request_view'])
  const rail = await openLeadRail(page)
  await expect(rail.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  await expect(rail.getByTestId('org-requests')).toHaveCount(0)
  await expect(rail.getByTestId('org-request-bar')).toHaveCount(0)
  await expect(rail.locator(`[data-testid="org-thread"][data-thread-id="${SEEDS}"] [data-testid="org-thread-parent-line"]`).first()).toContainText('Garden plan')
  await still(page, 't0-off', rail)
})

test('on: Parent opens the parent, its page lists the sub-thread, the Tree opens each, started from opens #91', async ({ page }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  const list = listOf(rail)
  await expect(list).toBeVisible({ timeout: 30_000 })
  const seeds = list.locator(`[data-testid="org-request-thread"][data-thread-id="${SEEDS}"]`).first()
  await expect(seeds.getByTestId('org-request-parent')).toContainText(`Parent: Garden plan ${STAMP}`)
  await expect(seeds.getByTestId('org-request-started-from')).toHaveText('#91 · A1')
  await still(page, 't1-list-parent', rail)
  await pause(page)

  // Parent: its title opens the parent's page, which lists the sub-thread and where it started.
  await seeds.getByTestId('org-request-parent-link').click()
  const plan = pageOf(rail, PLAN)
  await expect(plan).toBeVisible()
  await expect(plan.getByTestId('org-request-subthread')).toHaveCount(1)
  await expect(plan.getByTestId('org-request-subthread')).toContainText(`T11 Seed order ${STAMP}`)
  await expect(plan.getByTestId('org-request-subthread')).toContainText('1 in progress')
  await expect(plan.locator('[data-testid="org-request"][data-no="91"] [data-testid="org-request-started-here"]')).toContainText('(from A1)')
  await expect(plan.getByTestId('org-request-parent')).toHaveCount(0)
  await still(page, 't2-parent-page', rail)
  await pause(page)

  // Back, then the Tree: the plan with Seed order under it; a row opens its page.
  await plan.getByTestId('org-request-back').click()
  await expect(list).toBeVisible()
  await rail.getByTestId('org-request-view-tree').click()
  const tree = rail.locator('[data-testid="org-requests"][data-view="tree"]')
  await expect(tree).toBeVisible()
  const top = tree.locator(`[data-testid="org-request-tree-row"][data-thread-id="${PLAN}"][data-depth="0"]`)
  await expect(top).toBeVisible()
  await expect(top.locator(`[data-testid="org-request-tree-row"][data-thread-id="${SEEDS}"][data-depth="1"]`)).toBeVisible()
  await still(page, 't3-tree', rail)
  await pause(page)
  await top.locator(`[data-testid="org-request-tree-row"][data-thread-id="${SEEDS}"] [data-testid="org-request-tree-open"]`).click()
  const sub = pageOf(rail, SEEDS)
  await expect(sub).toBeVisible()
  await expect(sub.getByTestId('org-request-parent')).toContainText('Garden plan')
  // "started from #91 · A1" opens the parent at #91.
  await sub.getByTestId('org-request-started-from').click()
  await expect(plan).toBeVisible()
  await expect(plan.locator('[data-testid="org-request"][data-no="91"] [data-testid="org-request-no"]')).toBeFocused()
  await still(page, 't4-started-from', rail)
  // Back on the list the Tree he chose is kept; List brings the groups back.
  await plan.getByTestId('org-request-back').click()
  await expect(tree).toBeVisible()
  await rail.getByTestId('org-request-view-list').click()
  await expect(list).toBeVisible()
})

test('on: Branch out on #92 moves it into a new sub-thread, whose page opens under Garden plan', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  const list = listOf(rail)
  await expect(list).toBeVisible({ timeout: 30_000 })
  await list.locator(`[data-testid="org-request-thread"][data-thread-id="${PLAN}"] [data-testid="org-request-thread-open"]`).first().click()
  const plan = pageOf(rail, PLAN)
  await expect(plan).toBeVisible()
  // The thread's first request is the thread: no Branch out there.
  await expect(plan.locator('[data-testid="org-request"][data-no="91"] [data-testid="org-request-branch"]')).toHaveCount(0)
  await still(page, 't5-before-branch', rail)
  await plan.locator('[data-testid="org-request"][data-no="92"] [data-testid="org-request-branch"]').click()
  let made92 = ''
  await expect.poll(async () => (made92 = (await threadsOf(request)).find((t) => t.messages.some((m) => m.id === 'tm-e2d00a02'))?.id ?? ''), { timeout: 15_000 }).not.toBe(PLAN)
  const sub = pageOf(rail, made92)
  await expect(sub).toBeVisible({ timeout: 15_000 })
  await expect(sub.getByTestId('org-request-parent')).toContainText('Garden plan')
  await expect(sub.locator('[data-testid="org-request"][data-no="92"]')).toBeVisible()
  await still(page, 't6-branched-request', rail)
  await pause(page)
  await sub.getByTestId('org-request-parent-link').click()
  await expect(plan).toBeVisible()
  await expect(plan.locator('[data-testid="org-request"][data-no="92"]')).toHaveCount(0)
  await expect(plan.getByTestId('org-request-subthread')).toHaveCount(2)
})

test('on: Branch out on A1 with his words greys the card and the server makes a sub-thread starting at #91 A1', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  const list = listOf(rail)
  await expect(list).toBeVisible({ timeout: 30_000 })
  await list.locator(`[data-testid="org-request-thread"][data-thread-id="${PLAN}"] [data-testid="org-request-thread-open"]`).first().click()
  const plan = pageOf(rail, PLAN)
  await expect(plan).toBeVisible()
  const a1 = plan.locator('[data-testid="org-request"][data-no="91"] [data-testid="org-request-card"][data-name="A1"]')
  await a1.scrollIntoViewIfNeeded()
  await a1.getByTestId('org-request-branch-reply').click()
  await expect(a1.getByTestId('org-request-branch-note')).toContainText('A new sub-thread from A1')
  const words = `Which crops for the salad bed? ${STAMP}`
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(words)
  await still(page, 't7-branch-reply-typed', rail)
  await page.keyboard.press('Enter')
  await expect(a1).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await expect(a1).toContainText('Branched out')
  let made = ''
  await expect.poll(async () => (made = (await threadsOf(request)).find((t) => t.messages.some((m) => m.text === words))?.id ?? ''), { timeout: 60_000 }).not.toBe('')
  const t = (await threadsOf(request)).find((x) => x.id === made)!
  expect(made).not.toBe(PLAN)
  expect(t.branchOf).toMatchObject({ id: PLAN, from: { req: 91, name: 'A1' } })
  await still(page, 't8-branch-reply-greyed', rail)
  // The parent's page lists it under #91 as started there.
  await expect(plan.locator('[data-testid="org-request"][data-no="91"] [data-testid="org-request-started-here-link"]')).toHaveCount(2, { timeout: 30_000 })
  await plan.locator(`[data-testid="org-request-started-here-link"][data-thread-id="${made}"]`).click()
  const sub = pageOf(rail, made)
  await expect(sub).toBeVisible()
  await expect(sub.getByTestId('org-request-started-from')).toHaveText('#91 · A1')
  await expect(sub.getByTestId('org-request-his-words')).toContainText(words)
  await still(page, 't9-branch-reply-page', rail)
})
