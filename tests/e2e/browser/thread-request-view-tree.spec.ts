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
 *   Mulch         put under Compost by Walnut (via walnut): with threads_layers_auto off drawn at the
 *                 top, yet a sub-thread by its stored parent, so no Branch out key on it
 *   Old trellis   a closed thread on its own: the Tree folds it under "Closed"
 *   Herb spiral   #104 A1, #105 B1, #106 C1, one per case: a card's Branch out under a slow or
 *                 dropped config read, with his Reply opened meanwhile, and the stay ending;
 *                 #107 D1, which he has read: a Branch out from it in the opened read fold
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
 * listing its sub-threads. A Branch out goes only to a server that says it makes a sub-thread now
 * (sendCapabilities thread-branch-v1, sub-threads on): else it says why and nothing is sent or moved.
 * After a card's Branch out its Reply opens a box at once; the page's own menu keeps Move under... and
 * Take out. A card's Branch out is locked from his press (a slow check shows it on its way with no box
 * to type a second one in), its answer closes only its own box (a Reply opened meanwhile stays, through
 * the stay's end too, the card kept among its request's cards till he closes it), a card he is busy on
 * in the read fold stays there through its Branch out and the stay (its line and his Reply box kept), a failure with his Reply open is said on the card; a new Sub-threads row comes
 * in above the card he uses without moving it; the thread page keeps List / Tree. Never production.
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
const MULCH = 'th-e2d0000000a7'
const TRELLIS = 'th-e2d0000000a8'
const HERBS = 'th-e2d0000000a9'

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
      {
        id: MULCH, title: `Mulch ${STAMP}`, titled: true, state: 'answered', tno: 16, createdAt: at(44), updatedAt: at(42),
        branchOf: { id: COMPOST, name: `Compost bins ${STAMP}`, by: 'walnut', at: at(44), via: 'walnut' },
        messages: [
          { id: 'tm-e2d01001', at: at(44), text: 'Bark or straw mulch?', via: 'chat', readsNothing: true, req: 101, round: 'A', replies: [reply('A1', 43, 'answer', 'Straw for the vegetables.')] },
          { id: 'tm-e2d01002', at: at(43), text: 'How thick a layer?', via: 'chat', readsNothing: true, req: 102, round: 'B', replies: [reply('B1', 42, 'answer', 'About 5 cm.')] },
        ],
      },
      {
        id: TRELLIS, title: `Old trellis ${STAMP}`, titled: true, state: 'answered', tno: 17, createdAt: at(200), updatedAt: at(150),
        closed: { how: 'acked', at: at(150), by: 'human' },
        messages: [{ id: 'tm-e2d01101', at: at(200), text: 'Take the old trellis down?', via: 'chat', readsNothing: true, req: 103, round: 'A', replies: [{ ...reply('A1', 160, 'answer', 'Done, it is in the shed.'), acted: { at: at(150), how: 'ack' } }] }],
      },
      {
        id: HERBS, title: `Herb spiral ${STAMP}`, titled: true, state: 'answered', tno: 18, createdAt: at(40), updatedAt: at(35),
        // One request per case: a Branch out reads its card, and a read card is folded.
        messages: [
          { id: 'tm-e2d01201', at: at(40), text: 'Which herbs for the spiral?', via: 'chat', readsNothing: true, req: 104, round: 'A', replies: [reply('A1', 35, 'answer', 'Thyme and sage at the top, mint at the foot.')] },
          { id: 'tm-e2d01202', at: at(34), text: 'Which side faces south?', via: 'chat', readsNothing: true, req: 105, round: 'B', replies: [reply('B1', 33, 'answer', 'The side with the thyme.')] },
          { id: 'tm-e2d01203', at: at(32), text: 'How tall should it be?', via: 'chat', readsNothing: true, req: 106, round: 'C', replies: [reply('C1', 31, 'answer', 'About 80 cm at the top.')] },
          { id: 'tm-e2d01204', at: at(30), text: 'Where does the water butt go?', via: 'chat', readsNothing: true, req: 107, round: 'D', replies: [{ ...reply('D1', 29, 'answer', 'At the foot, by the mint.'), acted: { at: at(28), how: 'ack' } }] },
        ],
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

/**
 * The page's config read with the flags the page pins (page-flags.ts) and `edit` over it: a server
 * that does not say it takes a Branch out, or one whose sub-threads read on at the page's check while
 * the server's write finds them off. Registered after preparePage, so it answers first.
 */
async function fakeConfig(page: Page, pinned: Record<string, boolean>, edit: (body: Record<string, unknown>) => void): Promise<void> {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch().catch(() => null)
    if (!res) return
    const body = await res.json().catch(() => ({})) as Record<string, unknown> & { config?: { experimental?: Record<string, boolean> } }
    body.config = { ...body.config, experimental: { ...body.config?.experimental, ...pinned } }
    edit(body)
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
}
/** How the page's next config reads go (heldConfig): held `delay` ms, then dropped, or saying the server takes no Branch out. */
type ConfigMode = { delay?: number; drop?: boolean; noBranch?: boolean }

/** The page's config read under the test's hand, the pinned flags kept as fakeConfig keeps them; returns the setter. */
async function heldConfig(page: Page, pinned: Record<string, boolean>): Promise<(m: ConfigMode) => void> {
  let mode: ConfigMode = {}
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const m = mode
    if (m.delay) await new Promise((r) => setTimeout(r, m.delay))
    if (m.drop) return route.abort('connectionreset').catch(() => {})
    const res = await route.fetch().catch(() => null)
    if (!res) return
    const body = await res.json().catch(() => ({})) as Record<string, unknown> & { config?: { experimental?: Record<string, boolean> } }
    body.config = { ...body.config, experimental: { ...body.config?.experimental, ...pinned } }
    if (m.noBranch) body.sendCapabilities = ((body.sendCapabilities as string[] | undefined) ?? []).filter((c) => c !== 'thread-branch-v1')
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
  return (m) => { mode = m }
}

/** Empty the focused composer (its words are a kept draft, which the next test's box would show). */
async function emptyBox(page: Page, box: Locator): Promise<void> {
  await box.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
}

const red = (l: Locator) => l.evaluate((el) => getComputedStyle(el).color)

const PINNED_ON: Record<string, boolean> = { ...Object.fromEntries([...PAGE_FLAGS, 'threads_request_view'].map((f) => [f, true])), ...Object.fromEntries(OFF.map((f) => [f, false])) }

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
  // The back key draws the one mark every back key of words draws: the left chevron, seated before its words.
  await expect(plan.getByTestId('org-request-back').locator('.wn-dir-mark.is-lead svg')).toHaveCount(1)
  await plan.getByTestId('org-request-back').click()
  await expect(list).toBeVisible()
  await rail.getByTestId('org-request-view-tree').click()
  const tree = rail.locator('[data-testid="org-requests"][data-view="tree"]')
  await expect(tree).toBeVisible()
  const top = tree.locator(`[data-testid="org-request-tree-row"][data-thread-id="${PLAN}"][data-depth="0"]`)
  await expect(top).toBeVisible()
  await expect(top.locator(`[data-testid="org-request-tree-row"][data-thread-id="${SEEDS}"][data-depth="1"]`)).toBeVisible()
  // A closed thread on its own is in the Tree too, folded under Closed.
  const trellis = tree.locator(`[data-testid="org-request-tree-row"][data-thread-id="${TRELLIS}"]`)
  await expect(trellis).toHaveCount(0)
  await expect(tree.getByTestId('org-request-tree-closed-toggle')).toContainText('Closed')
  await tree.getByTestId('org-request-tree-closed-toggle').click()
  await expect(trellis).toBeVisible()
  await still(page, 't3-tree', rail)
  await tree.getByTestId('org-request-tree-closed-toggle').click()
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

test('on: a server that does not say it makes a sub-thread gets no Branch out: the request and the card say so, nothing moves', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  await fakeConfig(page, PINNED_ON, (body) => { body.sendCapabilities = ((body.sendCapabilities as string[] | undefined) ?? []).filter((c) => c !== 'thread-branch-v1') })
  const rail = await openLeadRail(page)
  const list = listOf(rail)
  await expect(list).toBeVisible({ timeout: 30_000 })
  await list.locator(`[data-testid="org-request-thread"][data-thread-id="${PLAN}"] [data-testid="org-request-thread-open"]`).first().click()
  const plan = pageOf(rail, PLAN)
  await expect(plan).toBeVisible()
  await plan.locator('[data-testid="org-request"][data-no="92"] [data-testid="org-request-branch"]').click()
  const ask = plan.locator('[data-testid="org-request"][data-no="92"] [data-testid="org-request-branch-ask"]')
  await ask.getByTestId('org-request-branch-go').click()
  await expect(ask.getByTestId('org-request-branch-refused')).toContainText('Not branched out')
  await expect(ask.getByTestId('org-request-branch-go')).toBeEnabled()
  // A card's Branch out: refused before sending, his words still in the box.
  const a1 = plan.locator('[data-testid="org-request"][data-no="91"] [data-testid="org-request-card"][data-name="A1"]')
  await a1.getByTestId('org-request-branch-reply').click()
  const words = `Raised beds or flat? ${STAMP}`
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
  await expect(a1.getByTestId('org-thread-follow-failed')).toContainText('Not branched out')
  await expect(a1.getByTestId('org-thread-box-follow-input')).toHaveValue(words)
  await expect(a1.getByTestId('org-request-branch-sent')).toHaveCount(0)
  // Both refusals in one red.
  expect(await red(ask.getByTestId('org-request-branch-refused')), 'the request\'s refusal and the card\'s, one colour').toBe(await red(a1.getByTestId('org-thread-follow-failed')))
  const now = await threadsOf(request)
  expect(now.find((t) => t.id === PLAN)!.messages.map((m) => m.id), 'nothing moved, nothing filed').toEqual(['tm-e2d00a01', 'tm-e2d00a02'])
  expect(now.some((t) => t.messages.some((m) => m.text === words))).toBe(false)
  await still(page, 't5b-refused-old-server', rail)
  // His words stay in the box's draft: empty it, so the next test's box starts empty.
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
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
  // Its two keys stay side by side, however the note wraps.
  const goBox = (await ask.getByTestId('org-request-branch-go').boundingBox())!
  const cancelBox = (await ask.getByTestId('org-request-branch-cancel').boundingBox())!
  expect(Math.abs(goBox.y - cancelBox.y), 'Move and Cancel on one line').toBeLessThan(2)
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
  await expect(a1, 'no tick said it before the sub-thread was here').not.toContainText('Branching out')
  await expect(a1.getByTestId('org-thread-box-follow-input')).toHaveCount(0)
  // The page's Sub-threads lists the one the card links, during the stay too.
  await expect(plan.locator(`[data-testid="org-request-subthread"][data-thread-id="${made}"]`)).toBeVisible()
  await still(page, 't8-branch-reply-greyed', rail)
  // His Reply on the card opens its box at once, the Branch out's result kept beside it.
  await a1.getByTestId('org-request-reply-key').click()
  await expect(a1.getByTestId('org-thread-box-follow-input')).toBeVisible()
  await expect(a1.getByTestId('org-request-branch-sent')).toHaveAttribute('data-result', 'made')
  await still(page, 't8b-reply-after-branch', rail)
  await a1.getByTestId('org-request-reply-key').click()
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

test('on: with sub-threads off on the server a card\'s Branch out is not sent; when they go off between the check and the write only the reply went', async ({ page, request }) => {
  // The server keeps no sub-threads now (threads_layers off there), the page still draws them.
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
  const first = `Wooden or plastic bins? ${STAMP}`
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(first)
  await page.keyboard.press('Enter')
  await expect(a1.getByTestId('org-thread-follow-failed')).toContainText('sub-threads are turned off')
  await expect(a1.getByTestId('org-thread-box-follow-input')).toHaveValue(first)
  expect((await threadsOf(request)).some((t) => t.messages.some((m) => m.text === first)), 'nothing sent').toBe(false)
  await still(page, 't10-branch-refused-layers-off', rail)
})

test('on: when sub-threads go off between the page\'s check and the write, the card says only the reply went', async ({ page, request }) => {
  await releaseServer?.(request)
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_layers: false, threads_layers_auto: false, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_box_input: false, threads_modes: true, top_thread: false })
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  // The page's check reads them on; the server's write finds them off and files a Reply.
  await fakeConfig(page, PINNED_ON, (body) => { body.experimentalEffective = { ...(body.experimentalEffective as Record<string, boolean> | undefined), threads_layers: true } })
  const rail = await openLeadRail(page)
  await expect(listOf(rail)).toBeVisible({ timeout: 30_000 })
  await listOf(rail).locator(`[data-testid="org-request-thread"][data-thread-id="${COMPOST}"] [data-testid="org-request-thread-open"]`).first().click()
  const compost = pageOf(rail, COMPOST)
  await expect(compost).toBeVisible()
  const a1 = compost.locator('[data-testid="org-request"][data-no="95"] [data-testid="org-request-card"][data-name="A1"]')
  await a1.getByTestId('org-request-branch-reply').click()
  // The box keeps the draft the test before left: start from empty.
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  const words = `Is a tumbler better? ${STAMP}`
  await page.keyboard.type(words)
  const pressedAt = Date.now()
  await page.keyboard.press('Enter')
  await expect(a1.getByTestId('org-request-branch-sent')).toHaveAttribute('data-result', 'reply', { timeout: 60_000 })
  // Said only once the second write had its time (10 s after the send's answer): never a flash of it before the link.
  expect(Date.now() - pressedAt, 'no "Sent as a reply here" before the second write had its time').toBeGreaterThan(9_000)
  await expect(a1.getByTestId('org-request-branch-sent')).toContainText('Sent as a reply here')
  await expect(a1).not.toContainText('Branched out')
  expect((await threadsOf(request)).find((t) => t.messages.some((m) => m.text === words))?.id, 'his words stay in the thread').toBe(COMPOST)
  await still(page, 't10b-branch-reply-only', rail)
})

test('on: a thread Walnut put under a parent, drawn at the top with its auto placing off, offers no Branch out (the server would refuse)', async ({ page }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  await expect(listOf(rail)).toBeVisible({ timeout: 30_000 })
  const row = listOf(rail).locator(`[data-testid="org-request-thread"][data-thread-id="${MULCH}"]`).first()
  await expect(row.getByTestId('org-request-parent'), 'drawn at the top').toHaveCount(0)
  await row.getByTestId('org-request-thread-open').click()
  const mulch = pageOf(rail, MULCH)
  await expect(mulch).toBeVisible()
  await expect(mulch.locator('[data-testid="org-request"][data-no="102"]')).toBeVisible()
  await expect(mulch.getByTestId('org-request-branch')).toHaveCount(0)
  await expect(mulch.getByTestId('org-request-branch-reply')).toHaveCount(0)
  // It says why: Walnut put it under Compost, drawn there only with Walnut's placing on.
  await expect(mulch.getByTestId('org-request-placed-hidden')).toContainText(`Walnut put this thread under \u201cCompost bins ${STAMP}\u201d`)
  await expect(mulch.getByTestId('org-request-placed-hidden')).toContainText('no Branch out')
  await still(page, 't11-walnut-placed-no-branch', rail)
})

test('on: the new screen keeps the cards\' Move under... and Take out, on a thread\'s header and its page', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  const list = listOf(rail)
  await expect(list).toBeVisible({ timeout: 30_000 })
  const head = list.locator(`[data-testid="org-request-thread"][data-thread-id="${COMPOST}"]`).first()
  await head.getByTestId('org-thread-layer-menu-btn').click()
  // The menu shown, not the copy of a closed one fading out in its place (web/src/utils/overlay-exit.ts).
  const menu = page.locator('[data-testid="org-thread-layer-menu"]:not([data-overlay-exit])')
  await expect(menu).toContainText('Move under')
  await expect(menu).toContainText('Take out')
  await page.keyboard.press('Escape')
  await list.locator(`[data-testid="org-request-thread"][data-thread-id="${HEDGE}"] [data-testid="org-request-thread-open"]`).first().click()
  const hedge = pageOf(rail, HEDGE)
  await expect(hedge.getByTestId('org-request-parent')).toContainText('Boundary')
  await hedge.getByTestId('org-thread-layer-menu-btn').click()
  await expect(menu).toBeVisible()
  await still(page, 't12-layer-menu-on-page', rail)
  await menu.locator('[role^="menuitem"]', { hasText: 'Take out' }).click()
  await expect(hedge.getByTestId('org-request-parent'), 'taken out: no parent line').toHaveCount(0, { timeout: 15_000 })
  await expect.poll(async () => (await threadsOf(request)).find((t) => t.id === HEDGE)?.branchOf?.id ?? null, { timeout: 15_000 }).toBeNull()
})

test('on: the thread page keeps List / Tree: one click there opens the Tree, List the list', async ({ page }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  const list = listOf(rail)
  await expect(list).toBeVisible({ timeout: 30_000 })
  await list.locator(`[data-testid="org-request-thread"][data-thread-id="${PLAN}"] [data-testid="org-request-thread-open"]`).first().click()
  const plan = pageOf(rail, PLAN)
  await expect(plan.getByTestId('org-request-bar')).toBeVisible()
  await still(page, 't14-page-list-tree', rail)
  await plan.getByTestId('org-request-view-tree').click()
  const tree = rail.locator('[data-testid="org-requests"][data-view="tree"]')
  await expect(tree).toBeVisible()
  await tree.locator(`[data-testid="org-request-tree-row"][data-thread-id="${PLAN}"] > [data-testid="org-request-tree-open"]`).click()
  await expect(plan).toBeVisible()
  await plan.getByTestId('org-request-view-list').click()
  await expect(list).toBeVisible()
})

/** The Herb spiral page and the card of request `no` (each case its own: a Branch out reads its card). */
async function herbsCard(rail: Locator, no: number, name: string): Promise<{ herbs: Locator; a1: Locator }> {
  await expect(listOf(rail)).toBeVisible({ timeout: 30_000 })
  await listOf(rail).locator(`[data-testid="org-request-thread"][data-thread-id="${HERBS}"] [data-testid="org-request-thread-open"]`).first().click()
  const herbs = pageOf(rail, HERBS)
  await expect(herbs).toBeVisible()
  return { herbs, a1: herbs.locator(`[data-testid="org-request"][data-no="${no}"] [data-testid="org-request-card"][data-name="${name}"]`) }
}

test('on: a card\'s Branch out is locked from his press: a slow check shows it on its way with no box to type in, a second press sends nothing, the new Sub-threads row keeps the card in place', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const setConfig = await heldConfig(page, PINNED_ON)
  const rail = await openLeadRail(page)
  const { herbs, a1 } = await herbsCard(rail, 104, 'A1')
  await a1.getByTestId('org-request-branch-reply').click()
  const words = `Rosemary too? ${STAMP}`
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(words)
  setConfig({ delay: 4_000 })
  await page.keyboard.press('Enter')
  const sent = a1.getByTestId('org-request-branch-sent')
  // At once, while the server is still asked: on its way, no box, no second Branch out key.
  await expect(sent).toHaveAttribute('data-result', 'pending', { timeout: 1_000 })
  await expect(sent).toContainText('Creating the sub-thread')
  await expect(a1.getByTestId('org-thread-box-follow-input')).toBeHidden()
  await expect(a1.getByTestId('org-request-branch-reply')).toHaveCount(0)
  await still(page, 't15-branch-pending', rail)
  await page.keyboard.press('Enter')
  await page.keyboard.type('again')
  await page.keyboard.press('Enter')
  setConfig({})
  const y0 = (await a1.boundingBox())!.y
  await expect(sent).toHaveAttribute('data-result', 'made', { timeout: 30_000 })
  await expect(herbs.getByTestId('org-request-subthread')).toHaveCount(1)
  const y1 = (await a1.boundingBox())!.y
  expect(Math.abs(y1 - y0), 'the Sub-threads row came in above the card without moving it').toBeLessThan(2)
  await still(page, 't16-branch-made-card-kept', rail)
  const holding = (await threadsOf(request)).filter((t) => t.messages.some((m) => m.text.includes(words)))
  expect(holding, 'one Branch out went').toHaveLength(1)
  expect(holding[0]!.branchOf).toMatchObject({ id: HERBS, from: { req: 104, name: 'A1' } })
  expect((await threadsOf(request)).some((t) => t.messages.some((m) => m.text.includes('again'))), 'the second press sent nothing').toBe(false)
})

test('on: a Reply opened while a card\'s Branch out is on its way stays open when it is made, and through the stay\'s end', async ({ page }) => {
  await page.clock.install()
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const setConfig = await heldConfig(page, PINNED_ON)
  const rail = await openLeadRail(page)
  const { herbs, a1 } = await herbsCard(rail, 105, 'B1')
  await a1.getByTestId('org-request-branch-reply').click()
  // A box keeps what an earlier test left (a refused second press's words): start from empty.
  await emptyBox(page, a1.getByTestId('org-thread-box-follow-input'))
  await page.keyboard.type(`Basil in pots? ${STAMP}`)
  setConfig({ delay: 4_000 })
  await page.keyboard.press('Enter')
  const sent = a1.getByTestId('org-request-branch-sent')
  await expect(sent).toHaveAttribute('data-result', 'pending', { timeout: 1_000 })
  // His Reply, opened meanwhile: his own box, which the Branch out's answer never closes.
  await a1.getByTestId('org-request-reply-key').click()
  const box = a1.getByTestId('org-thread-box-follow-input')
  await expect(box).toBeVisible()
  await box.click()
  const mine = `Half the bed for lettuce ${STAMP}`
  await page.keyboard.type(mine)
  setConfig({})
  await expect(sent).toHaveAttribute('data-result', 'made', { timeout: 30_000 })
  await expect(box).toBeVisible()
  await expect(box).toHaveValue(mine)
  await still(page, 't17-reply-open-branch-made', rail)
  // The stay ends: his Branch out's line goes; the card, read by it, stays among #105's cards while his
  // Reply box is open and unsent, his words in it (stage2b/left4.md 1), never folded away under his hand.
  await page.clock.fastForward('05:30')
  await expect(sent).toHaveCount(0, { timeout: 15_000 })
  const req = herbs.locator('[data-testid="org-request"][data-no="105"]')
  await expect(req.locator('ol.org-request-cards:not(.is-read) > [data-testid="org-request-card"][data-name="B1"]')).toHaveCount(1)
  await expect(req.getByTestId('org-request-read')).toHaveCount(0)
  await expect(box).toBeVisible()
  await expect(box).toHaveValue(mine)
  await still(page, 't18-stay-ended-reply-kept', rail)
  // He closes it: the card goes where his read puts it, behind "1 read reply".
  await emptyBox(page, box)
  await a1.getByTestId('org-request-reply-key').click()
  await expect(req.getByTestId('org-request-read-toggle')).toHaveText(/1 read reply/, { timeout: 15_000 })
  await expect(a1).toBeHidden()
})

test('on: a Branch out from a reply he has read stays in the opened read fold: its line on its way, his Reply box, the result and the stay\'s end', async ({ page, request }) => {
  await page.clock.install()
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const setConfig = await heldConfig(page, PINNED_ON)
  const rail = await openLeadRail(page)
  const { herbs, a1: d1 } = await herbsCard(rail, 107, 'D1')
  const req = herbs.locator('[data-testid="org-request"][data-no="107"]')
  const inFold = req.locator('[data-testid="org-request-read"] [data-testid="org-request-card"][data-name="D1"]')
  await req.getByTestId('org-request-read-toggle').click()
  await expect(inFold).toBeVisible()
  await d1.getByTestId('org-request-branch-reply').click()
  await emptyBox(page, d1.getByTestId('org-thread-box-follow-input'))
  const words = `Lavender by the water butt? ${STAMP}`
  await page.keyboard.type(words)
  setConfig({ delay: 4_000 })
  await page.keyboard.press('Enter')
  const sent = d1.getByTestId('org-request-branch-sent')
  await expect(sent).toHaveAttribute('data-result', 'pending', { timeout: 1_000 })
  // His Reply, opened while it is on its way.
  await d1.getByTestId('org-request-reply-key').click()
  const box = d1.getByTestId('org-thread-box-follow-input')
  await expect(box).toBeVisible()
  await box.click()
  const mine = `Keep the path clear ${STAMP}`
  await page.keyboard.type(mine)
  setConfig({})
  // The press greys the card: it stays in the fold, never mounted anew among the cards in sight.
  await expect(d1).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await expect(sent).toHaveAttribute('data-result', 'made', { timeout: 30_000 })
  await expect(inFold).toHaveCount(1)
  await expect(req.locator('ol.org-request-cards:not(.is-read) > [data-testid="org-request-card"]')).toHaveCount(0)
  await expect(box).toBeVisible()
  await expect(box).toHaveValue(mine)
  await still(page, 't20-read-card-branch-made', rail)
  const made = (await threadsOf(request)).filter((t) => t.messages.some((m) => m.text.includes(words)))
  expect(made, 'one Branch out went').toHaveLength(1)
  expect(made[0]!.branchOf).toMatchObject({ id: HERBS, from: { req: 107, name: 'D1' } })
  // The stay ends: the line goes, the card and his open Reply box stay in the fold.
  await page.clock.fastForward('05:30')
  await expect(sent).toHaveCount(0, { timeout: 15_000 })
  await expect(inFold).toHaveCount(1)
  await expect(box).toHaveValue(mine)
  await still(page, 't21-read-card-stay-ended', rail)
  await emptyBox(page, box)
})

test('on: a card\'s Branch out that fails while his Reply is open says so on the card, his words kept for Branch out', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const setConfig = await heldConfig(page, PINNED_ON)
  const rail = await openLeadRail(page)
  const { a1 } = await herbsCard(rail, 106, 'C1')
  await a1.getByTestId('org-request-branch-reply').click()
  const words = `Chives by the path? ${STAMP}`
  await emptyBox(page, a1.getByTestId('org-thread-box-follow-input'))
  await page.keyboard.type(words)
  // The check is held, then dropped: Walnut could not be reached to check.
  setConfig({ delay: 4_000, drop: true })
  await page.keyboard.press('Enter')
  const sent = a1.getByTestId('org-request-branch-sent')
  await expect(sent).toHaveAttribute('data-result', 'pending', { timeout: 1_000 })
  await a1.getByTestId('org-request-reply-key').click()
  const box = a1.getByTestId('org-thread-box-follow-input')
  await expect(box).toBeVisible()
  await box.click()
  const mine = `Parsley as well ${STAMP}`
  await page.keyboard.type(mine)
  await expect(sent).toHaveAttribute('data-result', 'failed', { timeout: 30_000 })
  setConfig({})
  await expect(sent).toContainText('could not be reached to check')
  await expect(sent, 'not said as an update').not.toContainText('updating')
  await expect(box).toBeVisible()
  await expect(box).toHaveValue(mine)
  await still(page, 't19-branch-failed-reply-open', rail)
  expect((await threadsOf(request)).some((t) => t.messages.some((m) => m.text.includes(words))), 'nothing sent').toBe(false)
  // Branch out again: his words are in its box.
  await emptyBox(page, box)
  await a1.getByTestId('org-request-branch-reply').click()
  await expect(sent).toHaveCount(0)
  await expect(a1.getByTestId('org-thread-box-follow-input')).toHaveValue(words)
  await emptyBox(page, a1.getByTestId('org-thread-box-follow-input'))
})
