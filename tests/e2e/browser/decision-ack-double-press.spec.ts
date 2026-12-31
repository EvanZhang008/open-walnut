/**
 * A fast double press on Acknowledge is one press. At the first, something else comes under the pointer (the next question of the
 * list, the Undo, "Hide all"), and the second press must reach none of it. One slow Undo still takes the press back, also in the
 * toast of a phone, and the chat never shows the fixed text of the press as words of his. Home, the Org page and a task's own chat,
 * wide and on a phone's width. Real pointer clicks, real server, invented garden words.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { DECISION_ACK_TEXT } from '../../../src/core/org/decision-ack'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { gates, sayDirective } from './card-stream-helpers'
import { chatsOf, keepsHisLines } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { showTasks } from './org-view-helpers'
import { installEventStart, type EventStartPage } from './event-start'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { presetPanelDesign, setStatusSectionOpen } from './status-section-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_chat_cards: true, threads_one_card: true }
const SIZES = [[1568, 995], [390, 844]] as const
/** The time between the two presses of a hand; further apart than FAST_MS they are no fast double press (ack-grace.ts: 500). */
const HAND_MS = 120, FAST_MS = 400, DOUBLE_MS = 500
/** A press goes 10 seconds after it was made; the rest is a slow machine. */
const GOES = { timeout: 40_000 }

test.skip(({ browserName }) => browserName !== 'chromium', 'the two presses are timed through Chromium')

const made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(PORT)).walnutHome, FLAGS)
})
test.afterAll(async ({ request }) => { await release?.(request) })
test.afterEach(async ({ request }) => { for (const id of made.splice(0).reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.LOOK_SHOTS) await page.screenshot({ path: `${process.env.LOOK_SHOTS}/double-${name}.png` }) }

/** The page as he has it, with every Acknowledge it sends and the time the hand made every click. */
async function pageOf(page: Page, light: boolean) {
  const acks: string[] = []
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => { if (String(payload).includes(DECISION_ACK_TEXT)) acks.push(String(payload)) }))
  await installEventStart(page)
  await page.addInitScript(() => { const w = window as unknown as { __clicks: number[] }; w.__clicks = []; window.addEventListener('click', (e) => w.__clicks.push((window as unknown as EventStartPage).__walnutEventStart(e).t0), true) })
  await pinPageFlags(page, { ...FLAGS, threads_light_card: light }, [])
  await isolateUiPrefs(page)
  return acks
}

/**
 * Two fast presses, the pointer still. The second is made on the hand's time, never held back until the page is done with the first:
 * a page still busy drawing that one gets the second late, as it does from a real mouse.
 */
async function pressTwice(page: Page, key: Locator) {
  await key.click({ trial: true })
  const b = (await key.boundingBox())!, at = { x: b.x + b.width / 2, y: b.y + b.height / 2, button: 'left', clickCount: 1 } as const
  const mouse = await page.context().newCDPSession(page)
  const press = () => [mouse.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at }), mouse.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })]
  const first = press()
  await new Promise((r) => setTimeout(r, HAND_MS))
  await Promise.all([...first, ...press()])
  await mouse.detach()
  const clicks = await page.evaluate(() => (window as unknown as { __clicks: number[] }).__clicks.slice(-2))
  expect(clicks[1]! - clicks[0]!, 'the two presses were one fast double press').toBeLessThan(FAST_MS)
}

const keyOf = (of: Locator) => of.getByTestId('org-thread-decision-ack')
const undoOf = (of: Locator) => of.getByRole('button', { name: 'Undo', exact: true })
/** A press on Undo within half a second of the Acknowledge is the second one of a double press: it is pressed again. */
const takeBack = (undo: Locator) => expect(async () => {
  if (await undo.count()) await undo.click({ timeout: 1_000 })
  await expect(undo).toHaveCount(0, { timeout: 1_000 })
}).toPass({ timeout: 8_000 })

/** Two tasks of one project, each with a question that waits on him. */
async function twoQuestions(request: APIRequestContext, project: string) {
  const ids: string[] = []
  for (const tree of ['Pear', 'Plum']) {
    const { task } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${tree} tree ${STAMP}`, project, source: 'local' })
    made.push(task.id); ids.push(task.id)
    await startNode(request, task.id)
    await send(request, 'patch', `/api/tasks/${task.id}`, { phase: 'NEED_ACTION' })
    await send(request, 'put', `/api/v1/tasks/${task.id}/report`, { state: 'needs', ask: `Shall I prune the ${tree} tree?` })
  }
  return ids
}

const PLACES = {
  Home: { root: '.todo-panel', open: async (page: Page) => { await setStatusSectionOpen(page, 'needs', true) } },
  'the Org page': {
    root: '[data-testid="org-page"]',
    open: async (page: Page, project: string) => {
      await page.getByTestId('sidebar-org').click()
      await page.getByTestId('org-search').fill(project)
      await page.locator(`[data-testid="org-channel"][data-key="project:${project.toLowerCase()}"]`).click()
      await showTasks(page)
    },
  },
} as const

for (const [w, h] of SIZES) for (const [name, place] of Object.entries(PLACES)) test(`a fast double press acknowledges one question of ${name}, never the next one too, ${w}`, async ({ page, request }) => {
  test.setTimeout(240_000)
  const tag = `${name === 'Home' ? 'home' : 'org'}-${w}`, project = `Orchard ${tag} ${STAMP}`
  const acks = await pageOf(page, w < 500), ids = await twoQuestions(request, project)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  await presetPanelDesign(page, 'status')
  // Opened wide: the way to the Org page is in the sidebar, which a phone's width folds away.
  await page.setViewportSize({ width: 1568, height: 995 })
  await loadHome(page)
  await place.open(page, project)
  await page.setViewportSize({ width: w, height: h })

  const row = (id: string) => page.locator(`${place.root} :is([data-testid="thread-ask-card"][data-task-id="${id}"], [data-action-task="${id}"])`).first()
  for (const id of ids) await expect(keyOf(row(id))).toBeVisible({ timeout: 60_000 })
  const tops = await Promise.all(ids.map(async (id) => (await row(id).boundingBox())!.y))
  const [first, next] = tops[0]! < tops[1]! ? ids : [...ids].reverse()
  const toast = page.locator('.notification-toast').filter({ hasText: 'Acknowledged, nothing chosen' }), undo = undoOf(toast)
  const waits = async (id: string) => ((await (await request.get(`/api/tasks/${id}`)).json()) as { task: { user_status?: { state?: string } } }).task.user_status?.state === 'needs'
  await shot(page, `${tag}-0`)

  await pressTwice(page, keyOf(row(first!)))
  await expect(row(first!), 'the question he pressed leaves').toBeHidden()
  await expect(toast, 'one press, one toast').toHaveCount(1)
  await expect(keyOf(row(next!)), 'the next question still asks').toBeVisible()
  await shot(page, `${tag}-1-pressed`)
  // On a phone the toast is one row: its Undo stands in it, whole and big enough for a finger.
  const [t, u] = [(await toast.boundingBox())!, (await undo.boundingBox())!]
  expect(u.x >= t.x && u.x + u.width <= t.x + t.width, 'the Undo is inside its toast').toBe(true)
  if (w < 500) expect(u.height, 'the Undo is as high as a finger').toBeGreaterThanOrEqual(43)
  await takeBack(undo)
  await expect(keyOf(row(first!)), 'its Undo brings the question back').toBeVisible()
  await shot(page, `${tag}-2-undone`)

  // One after the other: each can be taken back while it waits, the newest first, though one toast stands at a time.
  // The next question comes under the pointer: a press on it within half a second is the second of a double one, so it is pressed again.
  for (const id of [first!, next!]) await expect(async () => {
    if (await row(id).isVisible()) await keyOf(row(id)).click({ timeout: 1_000 })
    await expect(row(id)).toBeHidden({ timeout: 1_000 })
  }).toPass({ timeout: 8_000 })
  await expect(toast).toHaveCount(1)
  for (const id of [next!, first!]) await expect(async () => {
    if (!(await keyOf(row(id)).isVisible())) await undo.click({ timeout: 1_000 })
    await expect(keyOf(row(id)), 'its Undo brings that question back').toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 8_000 })
  await expect(toast).toHaveCount(0)

  await pressTwice(page, keyOf(row(first!)))
  await expect(row(first!)).toBeHidden()
  await expect.poll(() => waits(first!), GOES).toBe(false)
  expect(acks, 'one Acknowledge went: neither the one taken back nor one for the next question').toHaveLength(1)
  expect(await waits(next!), 'the next question waits on him').toBe(true)
  await expect(keyOf(row(next!))).toBeVisible()
  await shot(page, `${tag}-3-gone`)
})

for (const [w, h] of SIZES) for (const look of ['plain', 'lighter']) test(`a fast double press acknowledges a question in a task's chat and keeps its Undo, ${look} card, ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const tag = `chat-${look}-${w}`, stamp = `${STAMP}${look}${w}`
  const acks = await pageOf(page, look === 'lighter')
  const { panel } = await chatsOf(stamp, made)(page, 'Hedge helper', ['The hedge is trimmed on the north side.'])
  const task = made.at(-1)!, ask = 'Do we cut the south side low?', words = 'The south side can be cut low or left high.'
  const threads = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; state: string; ask?: string }> }).threads

  // The task's own session asks him, as an agent does it: a card in its reply.
  const gate = await gates(stamp).make('ask'); fs.writeFileSync(gate, 'open')
  const field = panel.locator('.session-panel-input textarea:visible').first()
  await field.fill(`${sayDirective(['<walnut-card open="{thread}"/>', words, `<walnut-card thread="{thread}" state="needs" ask="${ask}" options="Cut it low; Leave it high" kind="user_own" why="Only he knows what he likes there" title="South hedge" latest="${words}"/>`], gate)} and the hedge?`)
  await field.press('Enter')
  let id = ''
  await expect.poll(async () => (id = (await threads()).find((t) => t.state === 'needs' && t.ask === ask)?.id ?? ''), { timeout: 90_000 }).not.toBe('')
  await page.setViewportSize({ width: w, height: h })
  const card = panel.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`).last(), key = keyOf(card)
  await expect(key).toBeVisible({ timeout: 40_000 })
  // Turned back by hand, the chat stays where he reads instead of following its end.
  await panel.hover()
  await page.mouse.wheel(0, -200)
  await shot(page, `${tag}-0`)

  await pressTwice(page, key)
  await expect(undoOf(card), 'it waits, with its Undo').toBeVisible()
  await expect(key).toHaveCount(0)
  await expect(card).toContainText('Acknowledged')
  await expect(card).not.toContainText('Replied')
  expect(acks, 'nothing went yet').toHaveLength(0)
  await shot(page, `${tag}-1-pressed`)
  await takeBack(undoOf(card))
  await expect(key, 'the question asks again').toBeVisible()
  await shot(page, `${tag}-2-undone`)

  // The key is back beside or where its Undo was: a press there within half a second is the second one of a double press on Undo.
  await page.waitForFunction((ms) => performance.now() - (window as unknown as { __clicks: number[] }).__clicks.at(-1)! > ms, DOUBLE_MS)
  await pressTwice(page, key)
  await expect(undoOf(card)).toBeVisible()
  await expect.poll(async () => (await threads()).find((t) => t.id === id)?.state, GOES).toBe('answered')
  expect(acks, 'one Acknowledge went, not the one taken back').toHaveLength(1)
  const his = panel.locator('.session-msg-user'), fixed = his.filter({ hasText: DECISION_ACK_TEXT.slice(0, 40) })
  await expect(panel.getByText(`I processed your message: ${DECISION_ACK_TEXT.slice(0, 40)}`).first(), 'the task was told').toBeVisible({ timeout: 30_000 })
  await expect(fixed, 'the fixed text is never drawn as his words').toHaveCount(0)
  await expect(card).toContainText('Acknowledged')
  await expect(card).not.toContainText('Replied')
  await shot(page, `${tag}-3-gone`)

  // The page draws the answer as it streams, the record holds it a moment later: read before that, nothing of the press is in it.
  const sid = await panel.getAttribute('data-session-id')
  await expect.poll(async () => (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).text(), { timeout: 30_000 }).toContain(`processed your message: ${DECISION_ACK_TEXT.slice(0, 40)}`)
  // Drawn anew from the session's record, where the press stands as a message of his (keepsHisLines: the mock CLI writes none).
  await keepsHisLines(page, id, [DECISION_ACK_TEXT])
  await page.reload()
  const row = his.filter({ hasText: 'Acknowledged, nothing chosen' })
  await expect(row, 'his row says what he did').toBeVisible({ timeout: 60_000 })
  await expect(fixed).toHaveCount(0)
  await expect(card).toContainText('Acknowledged')
  await expect(card).not.toContainText('Replied')
  await row.scrollIntoViewIfNeeded()
  await shot(page, `${tag}-4-reloaded`)
})
