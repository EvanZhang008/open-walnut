/**
 * The new Threads screen (threads_request_view) after the QA walk of 2026-12-09 on a copy of real
 * data, walked with real clicks on invented garden threads of a lead:
 *
 *   T21 Shed roof     handed to a roofer (pending), his read of its answer: In progress, never Done
 *   T22 Council bins  a quiet thread handed on, its first post unread: In progress, not For your information
 *   T23 Bed layout    the lead's own decision with two choices: a decision card in Needs you
 *   T24 Hose reel     an update unread: For your information, its Acknowledge's Undo there at once
 *                     (and given again after the server refused it)
 *
 * and two threads of tasks below drawn with their old card (one of a task the server cannot read):
 * at 800 and 390 px the section's head keeps its count whole, the card says "From <task>" with the
 * name legible (a task it cannot read: "From a task below", never an id, no link), and the section
 * comes after Needs you so the groups that need him come first. With threads_ack_clear on, a greyed
 * card keeps its live Reply and Change answer whole (no Clear all over them); stills at 1280.
 * Never production.
 */
import { fetchWholeThreads } from './threads-whole-answer'
import { expect, test, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { preparePage, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { framesDrawn } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Allotment ${STAMP}`
const WIDE: View = { width: 1280, height: 900, theme: 'light' }
const STILLS = process.env.REQUEST_QA_STILLS ?? 'test-results/request-view-qa'
const PAGE_FLAGS = ['threads_one_card', 'threads_reply_is_card']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '' }
const SHED = 'th-e3c0000000a1'
const BINS = 'th-e3c0000000a2'
const LAYOUT = 'th-e3c0000000a3'
const HOSE = 'th-e3c0000000a4'
const BELOW = 'th-e3c0000000b1'
const GONE = 'th-e3c0000000b2'
const LONG_TASK = `Rebuild the compost bays behind the greenhouse ${STAMP}`

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (name: string, minAgo: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more })
const read = { acted: { at: at(20), how: 'ack' } }

function threadsFile(lead: string) {
  const shed = {
    id: SHED, title: `Shed roof ${STAMP}`, titled: true, state: 'pending', tno: 21, createdAt: at(300), updatedAt: at(30),
    messages: [{ id: 'tm-e3c00001', at: at(300), text: 'Can the shed roof wait till spring?', via: 'chat', readsNothing: true, req: 91, round: 'A',
      replies: [reply('A1', 60, 'answer', 'No: the felt is torn. I asked the roofer; he comes on Friday.', read)] }],
  }
  const bins = {
    id: BINS, title: `Council bins ${STAMP}`, titled: true, state: 'pending', tno: 22, createdAt: at(200), updatedAt: at(40),
    messages: [],
    opener: { text: 'The council now collects green waste on Mondays; I passed it to the house task.', at: at(200), from: 'node', req: 92, round: 'A',
      replies: [reply('A1', 200, 'update', 'The council now collects green waste on Mondays; I passed it to the house task.', { from: 'opener' })] },
  }
  const layout = {
    id: LAYOUT, title: `Bed layout ${STAMP}`, titled: true, state: 'needs', tno: 23, createdAt: at(50), updatedAt: at(5), needsAt: at(5), askId: 'ak-e3c0000001',
    ask: 'Raised beds or container rows?', options: [{ id: 'o-raised', label: 'Raised beds', recommended: true }, { id: 'o-rows', label: 'Container rows' }],
    messages: [{ id: 'tm-e3c00003', at: at(50), text: 'How should the new vegetable plot be laid out?', via: 'chat', readsNothing: true, req: 93, round: 'A',
      replies: [reply('A1', 5, 'ask', 'Raised beds drain the clay; container rows cost less.', { from: 'ask', ask: 'Raised beds or container rows?', options: ['Raised beds', 'Container rows'], askId: 'ak-e3c0000001' })] }],
  }
  const hose = {
    id: HOSE, title: `Hose reel ${STAMP}`, titled: true, state: 'answered', tno: 24, createdAt: at(40), updatedAt: at(8),
    messages: [{ id: 'tm-e3c00004', at: at(40), text: 'Does the hose reel reach the far beds?', via: 'chat', readsNothing: true, req: 94, round: 'A',
      replies: [reply('A1', 8, 'update', 'It reaches with the 10 m extension from the shed.')] }],
  }
  return { version: 1, taskId: lead, threads: [shed, bins, layout, hose] }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: LONG_TASK, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead)))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true })
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLeadThreads(page: Page): Promise<Locator> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const view = page.getByTestId('org-rail').locator('[data-testid="org-requests"][data-view="list"]')
  await expect(view).toBeVisible({ timeout: 30_000 })
  return view
}

async function still(page: Page, name: string, el?: Locator): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  if (el) await el.screenshot({ path: `${STILLS}/${name}.png` })
  else await page.screenshot({ path: `${STILLS}/${name}.png` })
}

const group = (view: Locator, g: string) => view.locator(`[data-testid="org-request-group"][data-group="${g}"]`)
const rowIn = (view: Locator, g: string, id: string) => group(view, g).locator(`[data-testid="org-request-thread"][data-thread-id="${id}"]`)

type Msg = { req?: number; replies?: Array<{ name: string; acted?: { how: string } }>; opener?: unknown }
async function actedOf(request: import('@playwright/test').APIRequestContext, id: string, req: number): Promise<Array<[string, string | null]>> {
  const list = ((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Array<{ id: string; messages: Msg[] }> }).threads ?? []
  const t = list.find((x) => x.id === id)
  return (t?.messages.find((m) => m.req === req && m.replies)?.replies ?? []).map((r) => [r.name, r.acted?.how ?? null])
}

test('on: a thread handed on reads In progress, never Done, and its first post is no news; the lead\'s own decision is a decision card', async ({ page }) => {
  await preparePage(page, WIDE, [...PAGE_FLAGS, 'threads_request_view'], ['threads_box_input'])
  const view = await openLeadThreads(page)
  await expect(rowIn(view, 'needs', LAYOUT)).toBeVisible({ timeout: 30_000 })
  // The QA walk: an open thread waiting on someone else landed in the folded Done; a quiet one handed on in For your information.
  await expect(rowIn(view, 'working', SHED), 'handed to the roofer, his read of its answer: In progress').toBeVisible()
  await expect(rowIn(view, 'working', BINS), 'a quiet thread handed on: In progress').toBeVisible()
  await expect(group(view, 'done'), 'nothing open is folded into Done').toHaveCount(0)
  await expect(rowIn(view, 'fyi', BINS)).toHaveCount(0)
  await expect(rowIn(view, 'fyi', HOSE)).toBeVisible()
  // Its own thread in Needs you with its choices: the new screen's decision card (Choice, Change answer and Snooze walk here).
  const decision = rowIn(view, 'needs', LAYOUT).getByTestId('org-request-decision')
  await expect(decision).toBeVisible()
  await expect(decision.getByTestId('org-answer-option').filter({ hasText: 'Raised beds' })).toBeVisible()
  await still(page, '1-handed-in-progress', view)
  await group(view, 'working').scrollIntoViewIfNeeded()
  await still(page, '1b-in-progress-group', group(view, 'working'))
})

test('on: the Acknowledge\'s Undo shows at the press, before the server answers, and still takes it back when the answer comes', async ({ page, request }) => {
  await preparePage(page, WIDE, [...PAGE_FLAGS, 'threads_request_view'], ['threads_box_input'])
  // The server's answer to his press comes 2.5 s late (the walk measured about 1.5 s).
  let held = 0
  await page.route(`**/api/v1/tasks/*/threads/${HOSE}`, async (route) => {
    if (route.request().method() !== 'PATCH' || !(route.request().postData() ?? '').includes('ack_replies')) return route.continue()
    held++
    await new Promise((r) => setTimeout(r, 2500))
    return route.continue()
  })
  const view = await openLeadThreads(page)
  const card = rowIn(view, 'fyi', HOSE).locator('[data-testid="org-request-card"][data-name="A1"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByTestId('org-request-ack').click()
  await expect(card).toHaveAttribute('data-ack-stay-box', '')
  const undo = card.getByTestId('thread-ack-stay-undo')
  // At once: well before the server's answer.
  await expect(undo).toBeVisible({ timeout: 400 })
  await still(page, '6-undo-at-press', rowIn(view, 'fyi', HOSE))
  expect(held, 'the press is still on its way').toBe(1)
  await undo.click()
  // When the answer comes, the Undo is written: the server holds A1 unread again, and the card is drawn unread.
  await expect.poll(() => actedOf(request, HOSE, 94), { timeout: 30_000 }).toEqual([['A1', null]])
  await expect(card).not.toHaveAttribute('data-ack-stay-box', '', { timeout: 15_000 })
  await expect(card).toHaveClass(/is-unread/)
  await expect(card.getByTestId('org-request-ack')).toBeVisible()
})

test('on: a refused Acknowledge takes its grey and its early Undo off', async ({ page, request }) => {
  await preparePage(page, WIDE, [...PAGE_FLAGS, 'threads_request_view'], ['threads_box_input'])
  await page.route(`**/api/v1/tasks/*/threads/${HOSE}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    await new Promise((r) => setTimeout(r, 800))
    return route.fulfill({ status: 500, json: { error: 'internal', message: 'The garden shed is locked' } })
  })
  const view = await openLeadThreads(page)
  const card = rowIn(view, 'fyi', HOSE).locator('[data-testid="org-request-card"][data-name="A1"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByTestId('org-request-ack').click()
  await expect(card.getByTestId('thread-ack-stay-undo')).toBeVisible({ timeout: 400 })
  await expect(card).not.toHaveAttribute('data-ack-stay-box', '', { timeout: 15_000 })
  await expect(card.getByTestId('thread-ack-stay-undo')).toHaveCount(0)
  await expect(card.getByTestId('org-request-ack')).toBeVisible()
  expect(await actedOf(request, HOSE, 94)).toEqual([['A1', null]])
})

test('on: an early Undo the server refuses can be given again, and then takes the Acknowledge back', async ({ page, request }) => {
  await preparePage(page, WIDE, [...PAGE_FLAGS, 'threads_request_view'], ['threads_box_input'])
  // His press is answered 1.5 s late; the first Undo is refused, the second goes through.
  let undos = 0
  await page.route(`**/api/v1/tasks/*/threads/${HOSE}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    const body = route.request().postData() ?? ''
    if (body.includes('ack_replies')) {
      await new Promise((r) => setTimeout(r, 1500))
      return route.continue()
    }
    if (body.includes('unack') && undos++ === 0) return route.fulfill({ status: 500, json: { error: 'internal', message: 'The garden shed is locked' } })
    return route.continue()
  })
  const view = await openLeadThreads(page)
  const card = rowIn(view, 'fyi', HOSE).locator('[data-testid="org-request-card"][data-name="A1"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByTestId('org-request-ack').click()
  const undo = card.getByTestId('thread-ack-stay-undo')
  await expect(undo).toBeVisible({ timeout: 400 })
  await undo.click()
  // The answer came, the Undo was refused: the card stays greyed with its Undo, the server holds A1 read.
  await expect.poll(() => undos, { timeout: 15_000 }).toBe(1)
  await expect.poll(() => actedOf(request, HOSE, 94), { timeout: 15_000 }).not.toEqual([['A1', null]])
  await expect(card).toHaveAttribute('data-ack-stay-box', '')
  await expect(undo).toBeVisible()
  await undo.click()
  await expect.poll(() => actedOf(request, HOSE, 94), { timeout: 30_000 }).toEqual([['A1', null]])
  expect(undos).toBe(2)
  await expect(card).not.toHaveAttribute('data-ack-stay-box', '', { timeout: 15_000 })
  await expect(card.getByTestId('org-request-ack')).toBeVisible()
})

for (const width of [800, 390]) {
  test(`on, ${width} px: the old cards come after Needs you, their head keeps its count, each says which task it is from, never an id`, async ({ page }) => {
    // The lead's Threads as the server sends them, with two threads of tasks below popped up here: one of a
    // task with a long name, one of a task the server could not read (its id comes as its title: thread-popup.ts poppedOne).
    // Their times are read once: times taken anew in each answer are news on them every time (their needsAt moves on).
    const popped = (id: string, owner: { task_id: string; title: string }, title: string, ask: string) => ({
      id, title: `${title} ${STAMP}`, titled: true, state: 'needs', createdAt: at(15), updatedAt: at(2), needsAt: at(2), owner,
      reply: ask, ask, options: [{ id: 'o-yes', label: 'Yes', recommended: true }, { id: 'o-no', label: 'No' }],
      messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(15), text: `${title}?`, via: 'chat' }],
    })
    const below = [
      popped(BELOW, { task_id: made[0]!, title: LONG_TASK }, 'Pallet wood', 'Use the pallet wood for the bays?'),
      popped(GONE, { task_id: 'mx9gone-0001', title: 'mx9gone-0001' }, 'Old seed list', 'Keep the old seed list?')]
    await page.route(`**/api/v1/tasks/${ids.lead}/threads*`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const res = await fetchWholeThreads(route)
      const body = await res.json() as { threads?: unknown[] }
      const threads = [...(body.threads ?? []), ...below]
      return route.fulfill({ response: res, json: { ...body, threads } })
    })
    // A phone has no sidebar: the Org page is opened wide, then the window narrowed (thread-ack-stays.spec.ts does the same).
    await preparePage(page, { width: Math.max(width, 800), height: 844, theme: 'light' }, [...PAGE_FLAGS, 'threads_request_view', 'threads_pop_up'], ['threads_box_input'])
    const view = await openLeadThreads(page)
    if (width < 800) await page.setViewportSize({ width, height: 844 })
    const old = view.getByTestId('org-request-old')
    await expect(old.locator(`[data-testid="org-thread"][data-thread-id="${BELOW}"]`)).toBeVisible({ timeout: 30_000 })
    // Needs you first, then the old cards (two wait on him), then the rest.
    const order = await view.evaluate((el) => [...el.querySelectorAll<HTMLElement>(':scope > section')].map((s) => s.dataset.group))
    expect(order.indexOf('needs'), `${order}`).toBe(order.findIndex((g) => g !== 'watching'))
    expect(order.indexOf('old')).toBe(order.indexOf('needs') + 1)
    // The head keeps its count whole: nothing cut ("1 thre" at 800 px).
    const head = old.locator('h4')
    await expect(old.getByTestId('org-request-old-count')).toHaveText('2 threads')
    const cut = await head.evaluate((h) => { const c = h.querySelector('[data-testid=org-request-old-count]')!.getBoundingClientRect(); const box = h.closest('.org-requests')!.getBoundingClientRect(); return c.right > box.right + 0.5 || h.scrollWidth > h.clientWidth + 0.5 })
    expect(cut, 'the count is drawn whole inside the list').toBe(false)
    // "From <task>": the name legible, letter by letter if it must give way.
    const owner = old.locator(`[data-testid="org-thread"][data-thread-id="${BELOW}"] [data-testid="org-thread-owner"]`)
    const shown = await owner.evaluate((el) => { const r = el.getBoundingClientRect(); const from = el.closest('.org-thread-from')!.getBoundingClientRect(); return Math.min(r.right, from.right) - Math.max(r.left, from.left) })
    expect(shown, 'some of the task name is drawn').toBeGreaterThan(40)
    // A task the server cannot read: "From a task below", no id, no link.
    const gone = old.locator(`[data-testid="org-thread"][data-thread-id="${GONE}"] [data-testid="org-thread-from"]`)
    await expect(gone).toHaveText(/^From a task below/)
    await expect(gone).not.toContainText('mx9gone')
    await expect(gone.locator('button')).toHaveCount(0)
    await old.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `3-4-old-cards-${width}`, old)
    await view.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `5-first-screen-${width}`)
  })
}

// Last: it reads T24's A1 and answers T23 on the server. Clear all (threads_ack_clear) on the new
// screen: a reply card whose Reply stays live and a decision whose Change answer stays live have no
// room for it in their row at the rail's width (tests/web/ack-clear-guard.test.ts EXEMPT): it is not
// drawn there, and every live key stays whole inside its card. Stills at 1280 light and dark.
test('on: with Clear all on, a greyed card of the new screen keeps its live Reply and Change answer whole', async ({ page }) => {
  await preparePage(page, WIDE, [...PAGE_FLAGS, 'threads_request_view', 'threads_ack_clear'], ['threads_box_input'])
  const view = await openLeadThreads(page)
  const card = rowIn(view, 'fyi', HOSE).locator('[data-testid="org-request-card"][data-name="A1"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(HOSE), { timeout: 30_000 })
  await card.getByTestId('org-request-ack').click()
  expect((await answered).status()).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay-box', '')
  await expect(card.getByTestId('thread-ack-stay-undo')).toBeVisible()
  const decision = rowIn(view, 'needs', LAYOUT).getByTestId('org-request-decision')
  await decision.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await decision.getByTestId('org-answer-option').filter({ hasText: 'Raised beds' }).click()
  await expect(decision).toHaveAttribute('data-ack-stay-box', '')
  await expect(view.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
  for (const [box, key] of [[card, 'org-request-reply-key'], [decision, 'org-request-change']] as const) {
    const whole = await box.evaluate((el, k) => { const r = el.getBoundingClientRect(), b = el.querySelector(`[data-testid="${k}"]`)!.getBoundingClientRect(); return b.left >= r.left && b.right <= r.right }, key)
    expect(whole, `${key} stays whole inside its card`).toBe(true)
  }
  await page.mouse.move(0, 0)
  await still(page, 'clear-1280-light', view)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await framesDrawn(page, 4)
  await still(page, 'clear-1280-dark', view)
})
