/**
 * Sub-threads on the new Threads screen (experiment threads_request_view with threads_layers;
 * web/src/components/org/request-view-tree.tsx), walked with real clicks on the Org page's side panel
 * of a lead, on invented garden threads stored as threads_requests keeps them:
 *
 *   Garden plan   #91 his request with its answer A1, #92 a later request of his (Branch out target)
 *   Seed order    a sub-thread of Garden plan that started from #91 A1 (branchOf.from)
 *   Compost       #95 with its answer A1 (a Branch out whose second write the server refuses)
 *   Hedge         a thread under a named parent "Boundary" (tp-...), which has a page of its own
 *   Pond / Fish   Fish started from Pond's #97 A1, which he has read (folded on Pond's page)
 *
 * Off (threads_request_view off): the side panel is the cards as before, the old "Parent:" line on
 * the sub-thread's card, no List / Tree bar. On: the sub-thread's header says "Parent: Garden plan",
 * which opens the parent's page; that page lists its sub-threads with their counts and, under #91,
 * "Sub-thread started here"; Tree shows the parent with its sub-thread under it, each row opening its
 * page, where "started from #91 · A1" opens the parent with A1 focused (unfolded when he has read
 * it); Branch out on #92 says what it moves, moves it once however often he clicks, opens the new
 * sub-thread (no Branch out inside it) and leaves "#92 branched out into" on the parent; Branch out
 * on A1 with his words says "Branched out into T.." with a link once the sub-thread is made, or that
 * only the reply went when the server refuses the second write; a named parent's row opens its page,
 * listing its sub-threads. Never production.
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
const COMPOST = 'th-e2d0000000a3'
const HEDGE = 'th-e2d0000000a4'
const BOUNDARY = 'tp-e2d0000000b1'
const POND = 'th-e2d0000000a5'
const FISH = 'th-e2d0000000a6'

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
      {
        id: COMPOST, title: `Compost bins ${STAMP}`, titled: true, state: 'answered', tno: 12, createdAt: at(80), updatedAt: at(40),
        messages: [{ id: 'tm-e2d00c01', at: at(80), text: 'Where should the compost bins go?', via: 'chat', readsNothing: true, req: 95, round: 'A', replies: [reply('A1', 50, 'answer', 'Behind the shed, out of the sun.')] }],
      },
      {
        id: HEDGE, title: `Hedge height ${STAMP}`, titled: true, state: 'working', tno: 13, createdAt: at(70), updatedAt: at(45),
        branchOf: { id: BOUNDARY, name: `Boundary ${STAMP}`, by: 'agent', at: at(70), via: 'said' },
        messages: [{ id: 'tm-e2d00d01', at: at(70), text: 'How tall may the hedge grow?', via: 'chat', readsNothing: true, req: 96, round: 'A', replies: [] }],
      },
      {
        id: POND, title: `Pond liner ${STAMP}`, titled: true, state: 'answered', tno: 14, createdAt: at(66), updatedAt: at(46),
        messages: [{ id: 'tm-e2d00e01', at: at(66), text: 'Which liner for a small pond?', via: 'chat', readsNothing: true, req: 97, round: 'A', replies: [{ ...reply('A1', 48, 'answer', 'EPDM rubber, 1 mm.'), acted: { at: at(47), how: 'ack' } }] }],
      },
      {
        id: FISH, title: `Pond fish ${STAMP}`, titled: true, state: 'working', tno: 15, createdAt: at(46), updatedAt: at(44),
        branchOf: { id: POND, name: `Pond liner ${STAMP}`, by: 'human', at: at(46), via: 'split', from: { req: 97, name: 'A1' } },
        messages: [{ id: 'tm-e2d00f01', at: at(46), text: 'Which fish suit an EPDM pond?', via: 'chat', readsNothing: true, req: 98, round: 'A', replies: [] }],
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
  // "started from #91 · A1" opens the parent with A1 itself focused.
  await sub.getByTestId('org-request-started-from').click()
  await expect(plan).toBeVisible()
  await expect(plan.locator('[data-testid="org-request"][data-no="91"] [data-name="A1"]').first()).toBeFocused()
  await still(page, 't4-started-from', rail)
  // Back on the list the Tree he chose is kept, its row of the page he left focused; List brings the groups back.
  await plan.getByTestId('org-request-back').click()
  await expect(tree).toBeVisible()
  await expect(top.locator(':scope > [data-testid="org-request-tree-open"]')).toBeFocused()
  await rail.getByTestId('org-request-view-list').click()
  await expect(list).toBeVisible()
})

test('on: a named parent\'s row in the Tree opens its page, listing its sub-threads; a sub-thread\'s Parent opens it again', async ({ page }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  await expect(listOf(rail)).toBeVisible({ timeout: 30_000 })
  await rail.getByTestId('org-request-view-tree').click()
  const tree = rail.locator('[data-testid="org-requests"][data-view="tree"]')
  const boundary = tree.locator(`[data-testid="org-request-tree-row"][data-thread-id="${BOUNDARY}"][data-depth="0"]`)
  await expect(boundary).toBeVisible()
  await boundary.locator(':scope > [data-testid="org-request-tree-open"]').click()
  const parentPage = rail.locator(`[data-testid="org-requests"][data-view="parent"][data-thread-id="${BOUNDARY}"]`)
  await expect(parentPage).toBeVisible()
  await expect(parentPage.getByTestId('org-request-page-title')).toHaveText(`Boundary ${STAMP}`)
  await expect(parentPage.getByTestId('org-request-subthread')).toHaveCount(1)
  await still(page, 't3b-named-parent-page', rail)
  await parentPage.getByTestId('org-request-subthread-open').click()
  const hedge = pageOf(rail, HEDGE)
  await expect(hedge).toBeVisible()
  await hedge.getByTestId('org-request-parent-link').click()
  await expect(parentPage).toBeVisible()
  await parentPage.getByTestId('org-request-back').click()
  await expect(tree).toBeVisible()
  await rail.getByTestId('org-request-view-list').click()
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
  // It says what it moves before it moves it; a second click while it works does nothing.
  const ask = plan.locator('[data-testid="org-request"][data-no="92"] [data-testid="org-request-branch-ask"]')
  await expect(ask).toContainText('Moves #92 and its follow-ups into a new sub-thread')
  await ask.getByTestId('org-request-branch-go').dblclick()
  let made92 = ''
  await expect.poll(async () => (made92 = (await threadsOf(request)).find((t) => t.messages.some((m) => m.id === 'tm-e2d00a02'))?.id ?? ''), { timeout: 15_000 }).not.toBe(PLAN)
  const sub = pageOf(rail, made92)
  await expect(sub).toBeVisible({ timeout: 15_000 })
  await expect(sub.getByTestId('org-request-parent')).toContainText('Garden plan')
  await expect(sub.locator('[data-testid="org-request"][data-no="92"]')).toBeVisible()
  await expect(sub.getByTestId('org-request-page-title')).toBeFocused()
  await expect(sub.getByTestId('org-thread-write-failed'), 'the second click wrote nothing and said nothing').toHaveCount(0)
  expect((await threadsOf(request)).filter((t) => t.branchOf?.id === PLAN && !t.branchOf.from), 'one sub-thread made').toHaveLength(1)
  // One level is stored: nothing branches out inside a sub-thread.
  await expect(sub.getByTestId('org-request-branch')).toHaveCount(0)
  await expect(sub.getByTestId('org-request-branch-reply')).toHaveCount(0)
  await still(page, 't6-branched-request', rail)
  await pause(page)
  await sub.getByTestId('org-request-parent-link').click()
  await expect(plan).toBeVisible()
  await expect(plan.locator('[data-testid="org-request"][data-no="92"]')).toHaveCount(0)
  await expect(plan.getByTestId('org-request-subthread')).toHaveCount(2)
  // Where #92 stood, a line to the sub-thread it is in now.
  const movedLine = plan.locator('[data-testid="org-request-moved-out"][data-no="92"]')
  await expect(movedLine).toContainText('#92 branched out into')
  await still(page, 't6b-moved-out-line', rail)
  await movedLine.getByTestId('org-request-moved-out-link').click()
  await expect(sub).toBeVisible()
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
  await expect(a1.getByTestId('org-request-branch-note')).toContainText('Starts a new sub-thread from A1')
  const words = `Which crops for the salad bed? ${STAMP}`
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(words)
  await still(page, 't7-branch-reply-typed', rail)
  await page.keyboard.press('Enter')
  await expect(a1).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  let made = ''
  await expect.poll(async () => (made = (await threadsOf(request)).find((t) => t.messages.some((m) => m.text === words))?.id ?? ''), { timeout: 60_000 }).not.toBe('')
  const t = (await threadsOf(request)).find((x) => x.id === made)!
  expect(made).not.toBe(PLAN)
  expect(t.branchOf).toMatchObject({ id: PLAN, from: { req: 91, name: 'A1' } })
  // "Branched out" once the sub-thread is here, with a link to it, where the field was.
  const sent = a1.getByTestId('org-request-branch-sent')
  await expect(sent).toHaveAttribute('data-result', 'made', { timeout: 30_000 })
  await expect(a1.getByTestId('org-request-branch-made')).toHaveAttribute('data-thread-id', made)
  await expect(a1).toContainText('Branched out')
  await expect(a1.getByTestId('org-thread-box-follow-input')).toHaveCount(0)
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

test('on: started from a reply he has read unfolds it on the parent and focuses it', async ({ page }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  await expect(listOf(rail)).toBeVisible({ timeout: 30_000 })
  await listOf(rail).locator(`[data-testid="org-request-thread"][data-thread-id="${FISH}"] [data-testid="org-request-thread-open"]`).first().click()
  const fish = pageOf(rail, FISH)
  await expect(fish).toBeVisible()
  await expect(fish.getByTestId('org-request-started-from')).toHaveText('#97 · A1')
  await fish.getByTestId('org-request-started-from').click()
  const pond = pageOf(rail, POND)
  await expect(pond).toBeVisible()
  const folded = pond.locator('[data-testid="org-request"][data-no="97"] [data-testid="org-request-read"]')
  await expect(folded.getByTestId('org-request-read-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(folded.locator('[data-name="A1"]').first()).toBeFocused()
  await still(page, 't9b-jump-to-read-a1', rail)
})

test('on: a Branch out from a card whose second write the server refuses says only the reply went', async ({ page, request }) => {
  // The server keeps no sub-threads now (threads_layers off there), the page still offers Branch out.
  await releaseServer?.(request)
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_layers: false, threads_layers_auto: false, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_box_input: false, threads_modes: true, top_thread: false })
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  await expect(listOf(rail)).toBeVisible({ timeout: 30_000 })
  await listOf(rail).locator(`[data-testid="org-request-thread"][data-thread-id="${COMPOST}"] [data-testid="org-request-thread-open"]`).first().click()
  const compost = pageOf(rail, COMPOST)
  await expect(compost).toBeVisible()
  const a1 = compost.locator('[data-testid="org-request"][data-no="95"] [data-testid="org-request-card"][data-name="A1"]')
  await a1.getByTestId('org-request-branch-reply').click()
  const words = `Is a tumbler better? ${STAMP}`
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
  await expect(a1.getByTestId('org-request-branch-sent')).toHaveAttribute('data-result', 'reply', { timeout: 60_000 })
  await expect(a1.getByTestId('org-request-branch-sent')).toContainText('Sent as a reply here')
  await expect(a1).not.toContainText('Branched out')
  expect((await threadsOf(request)).find((t) => t.messages.some((m) => m.text === words))?.id, 'his words stay in the thread').toBe(COMPOST)
  await still(page, 't10-branch-reply-only', rail)
})
