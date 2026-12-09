/**
 * The three places the switch threads_request_view puts the new Threads screen
 * (web/src/components/org/OrgRequestView.tsx), walked with real clicks on invented garden threads:
 *
 *   1. The Org page's side panel of a lead.
 *   2. A task's Threads panel beside its chat.
 *   3. The same task in Threads only (Task.threads_only), its chat shown from the menu.
 *
 * In each, with the switch on: the list opens with Watching first, his two watched threads in the
 * order he watched them (oldest first), each also standing in its own status group; a title in
 * Watching opens that thread's page. On the side panel a drag by the grip puts the second first and
 * the server keeps that order (`watched.at`). His Reply on a card names its thread in the chat
 * (reply_thread_line), and a click on that line, with the Threads out of sight, opens that thread's
 * page in the new screen. With the switch off the side panel is the cards as before, Watching
 * included. Never production.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { preparePage, type View } from './thread-leave-stay-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { showTasks } from './org-view-helpers'
import { openSessionKebab } from './session-kebab-helpers'
import { openKebabGroup } from './kebab-group-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Bean rows ${STAMP}`
const V: View = { width: 1440, height: 900, theme: 'light' }
const STILLS = process.env.REQUEST_ENTRIES_STILLS ?? 'test-results/request-view-entries'
const PAGE_FLAGS = ['threads_one_card', 'threads_reply_is_card', 'reply_thread_line', 'threads_modes']
const OFF = ['threads_box_input', 'top_thread']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', leadSid: '', task: '', sid: '' }
/** Per node: two watched threads (stakes watched first) and one he does not watch. */
const LEAD = { stakes: 'th-e2b0000000b1', poles: 'th-e2b0000000b2', net: 'th-e2b0000000b3' }
const TASK = { stakes: 'th-e2b0000000c1', poles: 'th-e2b0000000c2', net: 'th-e2b0000000c3' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (name: string, minAgo: number, kind: string, text: string) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer' })

function threadsFile(node: string, t: typeof LEAD, tag: string, req: number) {
  const one = (id: string, title: string, ask: string, update: string, minAgo: number, no: number, watchedAgo?: number) => ({
    id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo),
    ...(watchedAgo !== undefined ? { watched: { at: at(watchedAgo), by: 'human' } } : {}),
    messages: [{ id: `tm-e2b${tag}${no}`, at: at(minAgo + 30), text: ask, via: 'chat', readsNothing: true, req: no, round: 'A', replies: [reply('A1', minAgo, 'update', update)] }],
  })
  return {
    version: 1, taskId: node, threads: [
      one(t.stakes, 'Tomato stakes', 'Are the bamboo stakes long enough for the cordons?', 'They are 1.8 m: enough for the cordons, not for the climbing beans.', 50, req, 120),
      one(t.poles, 'Bean poles', 'How many poles for the runner beans?', 'Twenty four poles: two rows of six wigwams.', 40, req + 1, 60),
      one(t.net, 'Pea netting', 'Do the peas need a net this year?', 'Yes: the pigeons took the shoots last spring.', 30, req + 2),
    ],
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  // The task first: a project with a task gets its lead.
  ids.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Runner beans ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.task)
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_on: true })
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead, LEAD, 'a', 71)))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.task}.json`, JSON.stringify(threadsFile(ids.task, TASK, 'b', 81)))
  // MOCK_PERSIST_TURNS: each later turn is kept as the session's record, so his bubbles come back with their lines.
  const cwd = `${fixtureRoot}/projects/walnut`
  for (const [k, sk] of [['lead', 'leadSid'], ['task', 'sid']] as const) {
    await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started. MOCK_PERSIST_TURNS', taskId: ids[k] })
    await expect.poll(async () => (ids[sk] = (await (await request.get(`/api/tasks/${ids[k]}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_box_input: false, reply_thread_line: true, threads_modes: true, top_thread: false })
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  await request.patch(`/api/tasks/${ids.task}`, { data: { threads_only: false } }).catch(() => undefined)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function still(page: Page, name: string, el?: Locator): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  if (el) await el.screenshot({ path: `${STILLS}/${name}.png` })
  else await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: 0, y: 0, width: 1280, height: V.height } })
}

async function watchedAt(request: APIRequestContext, node: string, id: string): Promise<string> {
  const list = ((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string; watched?: { at: string } }> }).threads ?? []
  return list.find((x) => x.id === id)?.watched?.at ?? ''
}

const listOf = (root: Locator) => root.locator('[data-testid="org-requests"][data-view="list"]')
const pageOf = (root: Locator, id: string) => root.locator(`[data-testid="org-requests"][data-view="thread"][data-thread-id="${id}"]`)
const watchRows = (view: Locator) => view.locator('[data-testid="org-thread-group"][data-group="watching"] [data-testid="org-request-watch"]')
const watchOrder = (view: Locator) => watchRows(view).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId))

/** The list opens with Watching first, oldest watch first, each watched thread also in its own group; a title in Watching opens its page. */
async function checkWatching(view: Locator, root: Locator, t: typeof LEAD): Promise<void> {
  await expect(watchRows(view)).toHaveCount(2, { timeout: 30_000 })
  await expect.poll(() => watchOrder(view)).toEqual([t.stakes, t.poles])
  const first = await view.evaluate((el) => (el.querySelector(':scope > section') as HTMLElement | null)?.dataset.group ?? null)
  expect(first, 'Watching is the first group').toBe('watching')
  for (const id of [t.stakes, t.poles]) await expect(view.locator(`[data-testid="org-request-group"] [data-testid="org-request-thread"][data-thread-id="${id}"]`), 'a watched thread stands in its own group too').toHaveCount(1)
  await expect(watchRows(view).first().getByTestId('org-request-watch-counts')).toHaveText('1 for your information')
  await watchRows(view).filter({ hasText: 'Bean poles' }).getByTestId('org-request-thread-open').click()
  await expect(pageOf(root, t.poles)).toBeVisible()
  await root.getByTestId('org-request-back').click()
  await expect(listOf(root)).toBeVisible()
}

/** His Reply on the A1 card of thread `id`: filed on that thread, so the chat names it under his bubble. */
async function replyOn(page: Page, view: Locator, chat: Locator, id: string, words: string): Promise<Locator> {
  const a1 = view.locator(`[data-testid="org-request-thread"][data-thread-id="${id}"] [data-testid="org-request-card"][data-name="A1"]`)
  await a1.scrollIntoViewIfNeeded()
  await a1.getByTestId('org-request-reply-key').click()
  await a1.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
  const line = chat.locator('.session-msg-user').filter({ hasText: words }).last().locator('xpath=following-sibling::*[1][@data-testid="msg-reply-thread"]')
  await expect(line).toHaveAttribute('data-thread-id', id, { timeout: 60_000 })
  return line
}

/** A click on the chat's line opens that thread's page in the new screen, marked a moment, its title in view. */
async function lineOpensPage(line: Locator, root: Locator, id: string): Promise<void> {
  await line.getByTestId('msg-reply-thread-open').click()
  const pg = pageOf(root, id)
  await expect(pg).toBeVisible({ timeout: 15_000 })
  await expect(pg).toHaveAttribute('data-focused', 'true')
  await expect(pg.getByTestId('org-request-page-title')).toContainText('Pea netting')
  await expect(pg.getByTestId('org-request-page-title')).toBeInViewport()
}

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

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)

async function openTaskPanel(page: Page, request: APIRequestContext, only: boolean): Promise<Locator> {
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: only })
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = panelOf(page)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

test('off: the side panel is the cards as before, Watching included', async ({ page }) => {
  await preparePage(page, V, PAGE_FLAGS, [...OFF, 'threads_request_view'])
  const rail = await openLeadRail(page)
  const copies = rail.locator('[data-testid="org-thread-group"][data-group="watching"] [data-testid="org-thread"][data-copy="watching"]')
  await expect(copies).toHaveCount(2, { timeout: 30_000 })
  await expect(rail.getByTestId('org-threads')).toBeVisible()
  await expect(rail.getByTestId('org-requests')).toHaveCount(0)
  await expect.poll(() => copies.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId))).toEqual([LEAD.stakes, LEAD.poles])
  await still(page, 'e0-off-rail', rail)
})

test('on, the Org side panel: Watching with its order and drag, and the chat line opens the thread page', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const rail = await openLeadRail(page)
  const view = listOf(rail)
  await expect(view).toBeVisible({ timeout: 30_000 })
  await checkWatching(view, rail, LEAD)
  await still(page, 'e1-rail-watching', rail)

  // His drag by the grip puts Bean poles first; the server keeps that order.
  const grip = watchRows(view).nth(1).getByTestId('org-thread-watch-grip')
  const to = (await watchRows(view).first().boundingBox())!
  const from = (await grip.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, to.y + 4, { steps: 12 })
  await page.mouse.up()
  await expect.poll(() => watchOrder(view)).toEqual([LEAD.poles, LEAD.stakes])
  await expect.poll(async () => (await watchedAt(request, ids.lead, LEAD.poles)) < (await watchedAt(request, ids.lead, LEAD.stakes)), { timeout: 15_000 }).toBe(true)

  // The chat line: his Reply names the thread; with the panel on Tasks, a click brings the Threads back on that thread's page.
  const chat = page.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
  const line = await replyOn(page, view, chat, LEAD.net, `Fine netting or the old one? ${STAMP}`)
  await showTasks(page.getByTestId('org-detail'))
  await lineOpensPage(line, rail, LEAD.net)
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await still(page, 'e2-rail-located', rail)
})

test('on, a task\'s Threads panel: Watching, and the chat line opens the thread page', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const panel = await openTaskPanel(page, request, false)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  const view = listOf(pane)
  await expect(view).toBeVisible({ timeout: 30_000 })
  await checkWatching(view, pane, TASK)
  await still(page, 'e3-pane-watching', pane)
  const line = await replyOn(page, view, panel, TASK.net, `Pea sticks instead of a net? ${STAMP}`)
  // The pane closed: the line opens it again, on that thread's page.
  await chip.click()
  await expect(pane).toHaveCount(0)
  await lineOpensPage(line, pane, TASK.net)
  await still(page, 'e4-pane-located', pane)
})

test('on, Threads only: Watching, and the chat line opens the thread page', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], OFF)
  const panel = await openTaskPanel(page, request, true)
  const only = panel.getByTestId('threads-only-view')
  const view = listOf(only)
  await expect(view).toBeVisible({ timeout: 30_000 })
  await checkWatching(view, only, TASK)
  await still(page, 'e5-only-watching', only)
  // Its chat shown beside it from the menu; the line of the Reply the pane sent opens the page here.
  await (await openKebabGroup(await openSessionKebab(panel), 'session-kebab-open')).getByTestId('session-menu-show-chat').click()
  const line = panel.locator('.session-msg-user').filter({ hasText: `Pea sticks instead of a net? ${STAMP}` }).last().locator('xpath=following-sibling::*[1][@data-testid="msg-reply-thread"]')
  await expect(line).toHaveAttribute('data-thread-id', TASK.net, { timeout: 30_000 })
  await expect(view).toBeVisible()
  await lineOpensPage(line, only, TASK.net)
  await still(page, 'e6-only-located', panel)
})
