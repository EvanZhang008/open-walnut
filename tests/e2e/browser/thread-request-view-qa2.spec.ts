/**
 * The new Threads screen (threads_request_view) after the QA recheck of 2026-12-09, walked with real
 * clicks on invented garden threads:
 *
 *   1. Every title is drawn whole and WRAPS inside its card, never cut, never an ellipsis: the list's
 *      thread titles, the Watching rows and the thread page's title, at 1440 and 800 px (the Org side
 *      panel) and 390 px (Threads only), with a long title and one long unbroken word.
 *   2. A request a task opened says that task's NAME (the task parked in WAITING, as in the recheck);
 *      a task nobody can read says "From a task below"; never an id.
 *   3. At 800 and 390 px a Reply sent from a card moves nothing: neither the card nor what stands below it, at
 *      the send and after the server answered.
 *
 * Never production.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { preparePage } from './thread-leave-stay-helpers'
import { loadHome, seedColumns } from './draft-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Orchard ${STAMP}`
const STILLS = process.env.REQUEST_QA2_STILLS ?? 'test-results/request-view-qa2'
const PAGE_FLAGS = ['threads_one_card', 'threads_reply_is_card', 'threads_modes', 'threads_request_view']
const OFF = ['threads_box_input', 'top_thread']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', task: '', sid: '', parked: '' }
const LONG_TITLE = `Move the espaliered pear trees from the north wall to the sunny south border before the first hard frost ${STAMP}`
const LONG_WORD = `Greenhouse-polytunnel-coldframe-propagator-heatedbench-wateringcan-${STAMP}`
const PARKED_TASK = `Divide the rhubarb crowns ${STAMP}`
const GONE_ID = 'mx9gone-0b2c'
/** Per node: the long-titled threads (one watched), one a task opened, one a task nobody can read, one to Reply on, one below it. */
const T = { long: 'th-e4a0000000a1', word: 'th-e4a0000000a2', parked: 'th-e4a0000000a3', gone: 'th-e4a0000000a4', reply: 'th-e4a0000000a5', after: 'th-e4a0000000a6' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (name: string, minAgo: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more })

function threadsFile(node: string, tag: string, req: number, parked: string) {
  const asked = (id: string, title: string, ask: string, update: string, minAgo: number, no: number, more: Record<string, unknown> = {}) => ({
    id, title, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo), ...more,
    messages: [{ id: `tm-e4a${tag}${no}`, at: at(minAgo + 30), text: ask, via: 'chat', readsNothing: true, req: no, round: 'A', replies: [reply('A1', minAgo, 'update', update)] }],
  })
  const opened = (id: string, title: string, ref: string, update: string, minAgo: number, no: number) => ({
    id, title, titled: true, state: 'answered', createdAt: at(minAgo), updatedAt: at(minAgo),
    messages: [],
    opener: { text: update, at: at(minAgo), from: 'task', ref, req: no, round: 'A', replies: [reply('A1', minAgo, 'update', update, { from: 'opener' })] },
  })
  return {
    version: 1, taskId: node, threads: [
      asked(T.long, LONG_TITLE, 'When should the pear trees move?', 'After leaf fall, in November: the roots settle before the frost.', 20, req, { watched: { at: at(90), by: 'human' } }),
      asked(T.word, LONG_WORD, 'Which bench for the seedlings?', 'The heated bench: the seedlings need 18 degrees.', 25, req + 1),
      opened(T.parked, `Rhubarb crowns ${STAMP}`, parked, 'The crowns are ready to divide once the leaves die back.', 30, req + 2),
      opened(T.gone, `Old seed tin ${STAMP}`, GONE_ID, 'The old seed tin has two years of beans left in it.', 35, req + 3),
      asked(T.reply, `Apple pruning ${STAMP}`, 'How hard should the apple trees be pruned?', 'A third of the new growth, in winter, cutting to an outward bud.', 40, req + 4),
      asked(T.after, `Plum netting ${STAMP}`, 'Do the plums need a net?', 'Yes: the wasps came early last year.', 45, req + 5),
    ],
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  ids.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Fruit cage ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.task)
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_on: true, threads_only: true })
  // The task that opened a thread, parked (WAITING), as in the recheck: it exists and is read by its name.
  ids.parked = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: PARKED_TASK, project: PROJECT, source: 'local' })).task.id
  made.push(ids.parked)
  await send(request, 'patch', `/api/tasks/${ids.parked}`, { phase: 'WAITING' })
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead, 'a', 31, ids.parked)))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.task}.json`, JSON.stringify(threadsFile(ids.task, 'b', 41, ids.parked)))
  const cwd = `${fixtureRoot}/projects/walnut`
  for (const k of ['lead', 'task'] as const) {
    await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started. MOCK_PERSIST_TURNS', taskId: ids[k] })
    await expect.poll(async () => { const sid = (await (await request.get(`/api/tasks/${ids[k]}`)).json()).task?.session_id ?? ''; if (k === 'task') ids.sid = sid; return sid }, { timeout: 90_000 }).not.toBe('')
  }
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_box_input: false, threads_modes: true, top_thread: false })
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  await request.patch(`/api/tasks/${ids.task}`, { data: { threads_only: false } }).catch(() => undefined)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function still(name: string, el: Locator): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await el.screenshot({ path: `${STILLS}/${name}.png` })
}

const listOf = (root: Locator) => root.locator('[data-testid="org-requests"][data-view="list"]')
const pageOf = (root: Locator, id: string) => root.locator(`[data-testid="org-requests"][data-view="thread"][data-thread-id="${id}"]`)
const threadIn = (view: Locator, id: string) => view.locator(`[data-testid="org-request-group"] [data-testid="org-request-thread"][data-thread-id="${id}"]`).first()

async function openLeadRail(page: Page, width: number): Promise<Locator> {
  await preparePage(page, { width, height: 900, theme: 'light' }, PAGE_FLAGS, OFF)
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

/** The task's session in Threads only, at `width` px. */
async function openThreadsOnly(page: Page, width: number): Promise<Locator> {
  await preparePage(page, { width, height: 844, theme: 'light' }, PAGE_FLAGS, OFF)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const only = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`).getByTestId('threads-only-view')
  await expect(only).toBeVisible({ timeout: 30_000 })
  return only
}

/**
 * Every title in `root` that is drawn cut: wider than its own box (scrollWidth), past its card's edge,
 * set to cut (nowrap or an ellipsis). Each as "<testid> <thread>: <numbers>". Empty when all are whole.
 */
async function cutTitles(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const out: string[] = []
    for (const t of el.querySelectorAll<HTMLElement>('[data-testid=org-request-thread-open], [data-testid=org-request-page-title]')) {
      const card = t.closest<HTMLElement>('.org-request-thread, .org-request-watch, [data-testid=org-requests]')!
      const r = t.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const css = getComputedStyle(t)
      const id = t.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId ?? '?'
      if (t.scrollWidth > t.clientWidth + 1 || r.right > c.right + 0.5 || r.left < c.left - 0.5 || css.whiteSpace === 'nowrap' || css.textOverflow === 'ellipsis') {
        out.push(`${t.dataset.testid} ${id}: scroll ${t.scrollWidth} > box ${t.clientWidth}, right ${Math.round(r.right)} vs card ${Math.round(c.right)}, ${css.whiteSpace}/${css.textOverflow}`)
      }
    }
    return out
  })
}

/** How many lines the title of `thread` (an org-request-thread) takes: more than one, it wrapped. */
const linesOf = (thread: Locator) => thread.getByTestId('org-request-thread-open').evaluate((t) => Math.round(t.getBoundingClientRect().height / (parseFloat(getComputedStyle(t).lineHeight) || 20)))

async function titlesWhole(page: Page, root: Locator, width: number): Promise<void> {
  const view = listOf(root)
  await expect(threadIn(view, T.long)).toBeVisible({ timeout: 30_000 })
  // Watching's row of the long-titled thread too (it is watched).
  await expect(view.locator(`[data-testid="org-request-watch"][data-thread-id="${T.long}"]`)).toBeVisible()
  expect(await cutTitles(view), `no title is cut at ${width} px`).toEqual([])
  expect(await linesOf(threadIn(view, T.long)), 'the long title wraps').toBeGreaterThan(1)
  await threadIn(view, T.long).scrollIntoViewIfNeeded()
  await still(`1-titles-list-${width}`, threadIn(view, T.long))
  await threadIn(view, T.word).scrollIntoViewIfNeeded()
  await still(`1-titles-word-${width}`, threadIn(view, T.word))
  // The thread page: its title wraps inside the page.
  await threadIn(view, T.word).getByTestId('org-request-thread-open').click()
  const pg = pageOf(root, T.word)
  await expect(pg).toBeVisible()
  expect(await cutTitles(pg), `the page title is whole at ${width} px`).toEqual([])
  await root.getByTestId('org-request-back').click()
  await expect(view).toBeVisible()
}

/** The source line of a request a task opened: its name; a task nobody can read: "From a task below"; never an id. */
async function sourcesNamed(root: Locator): Promise<void> {
  const view = listOf(root)
  const parked = threadIn(view, T.parked).getByTestId('org-request-from')
  await expect(parked).toHaveText(`From ${PARKED_TASK}`, { timeout: 30_000 })
  await expect(parked).not.toContainText(ids.parked)
  const gone = threadIn(view, T.gone).getByTestId('org-request-from')
  await expect(gone).toHaveText('From a task below', { timeout: 30_000 })
  await expect(gone).not.toContainText(GONE_ID)
}

for (const width of [1440, 800]) {
  test(`on, the Org side panel at ${width} px: every title wraps whole; a task's request names the task`, async ({ page }) => {
    const rail = await openLeadRail(page, width)
    await titlesWhole(page, rail, width)
    await sourcesNamed(rail)
    await threadIn(listOf(rail), T.parked).scrollIntoViewIfNeeded()
    await still(`2-source-${width}`, threadIn(listOf(rail), T.parked))
  })
}

test('on, Threads only at 390 px: every title wraps whole; a task\'s request names the task', async ({ page }) => {
  const only = await openThreadsOnly(page, 390)
  await titlesWhole(page, only, 390)
  await sourcesNamed(only)
  await threadIn(listOf(only), T.parked).scrollIntoViewIfNeeded()
  await still('2-source-390', threadIn(listOf(only), T.parked))
})

type Msg = { text?: string }
async function hasMessage(request: APIRequestContext, node: string, id: string, words: string): Promise<boolean> {
  const list = ((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string; messages: Msg[] }> }).threads ?? []
  return !!list.find((x) => x.id === id)?.messages.some((m) => m.text === words)
}

/** The top of each of `els` on the page, in px. */
const tops = (els: Locator[]) => Promise.all(els.map(async (l) => Math.round((await l.boundingBox())!.y)))
/** Each top where it was, within 1 px (a fractional height rounds either way: thread-request-view.spec.ts holdsStill). */
async function holdsStill(now: number[], was: number[], when: string): Promise<void> {
  for (const [i, top] of now.entries()) expect(Math.abs(top - was[i]!), `${i ? 'what is below the card' : 'the card'} keeps its top ${when}`).toBeLessThanOrEqual(1)
}

/** Per width its own card to Reply on, and the thread below it. */
const REPLY_ON = { 800: { on: T.gone, below: T.reply }, 390: { on: T.reply, below: T.after } } as const
for (const width of [800, 390] as const) {
    test(`on, Threads only at ${width} px: a Reply sent from a card moves neither the card nor what is below it`, async ({ page, request }) => {
    const only = await openThreadsOnly(page, width)
    const view = listOf(only)
    const card = threadIn(view, REPLY_ON[width].on).locator('[data-testid="org-request-card"][data-name="A1"]')
    const below = threadIn(view, REPLY_ON[width].below)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await card.getByTestId('org-request-reply-key').click()
    const input = card.getByTestId('org-thread-box-follow-input')
    await input.click()
    // The recheck's 20 px at 390 px: its "before" was the empty box, and words that take a second line
    // grow the box as he types (the composer's own rule, every box). Words of two lines here, so the
    // send is measured on that case: from what stands as he presses Enter, nothing moves.
    const empty = await tops([card, below])
    const emptyH = Math.round((await input.boundingBox())!.height)
    const words = `${width}: Should the cordons be pruned in summer too, or only in winter? ${STAMP}`
    await page.keyboard.type(words)
    const grew = Math.round((await input.boundingBox())!.height) - emptyH
    if (width === 390) expect(grew, 'his words take a second line at 390 px').toBeGreaterThan(10)
    const was = await tops([card, below])
    expect(was[1]! - empty[1]!, 'only the box he types in grew, and by its own growth').toBeLessThanOrEqual(grew + 1)
    await page.keyboard.press('Enter')
    await expect(card).toHaveAttribute('data-ack-stay-box', '')
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveText('Replied')
    await holdsStill(await tops([card, below]), was, 'at the send')
    await still(`3-reply-sent-${width}`, threadIn(view, REPLY_ON[width].on))
    await expect.poll(() => hasMessage(request, ids.task, REPLY_ON[width].on, words), { timeout: 60_000 }).toBe(true)
    // The server's answer and the page's next reads (his words file a request of their own): still in place.
    await page.waitForTimeout(2000)
    await holdsStill(await tops([card, below]), was, 'after the server answered')
    await still(`3-reply-answered-${width}`, threadIn(view, REPLY_ON[width].on))
  })
}
