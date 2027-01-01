/**
 * One draft drawn in two boxes (a task in the dock, its session open in the column): the picture he pasted is in the
 * box he sends from. The dock's box took it when the column closed, the column opened again showed the words alone,
 * and the message went without it (2026-12-25). While it uploads it is in the box he pasted it in; once it is up it goes
 * by where he is then: never from under his caret, nor sent already, nor to a box with a picture of its own.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pastePicture } from './paste-picture'
import { framesDrawn } from './thread-close-motion-helpers'
import { removeTask, send, sessionOf } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = Date.now().toString(36)
interface Held { task: string; sid: string }
const made: string[] = []
let root = ''

test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 1000 } })
test.beforeAll(async () => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks: run it on a test server, never production')
  root = (await discoverBrowserFixture(TEST_PORT)).fixtureRoot
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

async function begun(request: APIRequestContext, title: string): Promise<Held> {
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${title} ${STAMP}`, source: 'local' })).task.id
  made.push(task)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${root}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
  return { task, sid: await sessionOf(request, task, 90_000) }
}
async function item(page: Page, h: Held) {
  await page.locator('.todo-search-input').fill(h.task)
  const row = page.locator(`.todo-panel-item[data-task-id="${h.task}"]:visible`).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  return row
}
const columnOf = (page: Page, h: Held) => page.locator(`.main-page-session-column .session-panel[data-session-id="${h.sid}"]`)
const dockOf = (page: Page, h: Held) => page.locator(`.dock-task-card[data-task-id="${h.task}"]`)
const pictures = (box: ReturnType<typeof columnOf>) => box.locator('.chat-input-container img')
const field = (box: ReturnType<typeof columnOf>) => box.locator('textarea').last()

/** Home with the task's session in the column. */
async function home(page: Page, h: Held): Promise<void> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { localStorage.setItem('open-walnut-focus-dock-visible', 'true') })
  await loadHome(page)
  await openColumn(page, h)
}
async function openColumn(page: Page, h: Held): Promise<void> {
  await (await item(page, h)).click()
  await expect(columnOf(page, h)).toBeVisible({ timeout: 20_000 })
}
async function toDock(page: Page, h: Held): Promise<void> {
  const order = async () => (await (await page.request.get('/api/focus/tasks')).json() as { pinned_tasks: string[] }).pinned_tasks
  await (await item(page, h)).getByRole('button', { name: 'More actions' }).click()
  await page.locator('.task-kebab-tier-btn[title="Focus"]').click()
  // The dock draws the first three Focus tasks (FocusDock.tsx), and the shared fixture may hold as many already: this one goes first.
  await expect.poll(order).toContain(h.task)
  const others = (await order()).filter((id) => id !== h.task)
  expect((await page.request.put('/api/focus/reorder', { data: { task_ids: [h.task, ...others] } })).ok()).toBe(true)
  await expect(dockOf(page, h)).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
}
async function closeColumn(page: Page, h: Held): Promise<void> {
  await columnOf(page, h).getByRole('button', { name: /^Close/ }).first().click()
  await expect(columnOf(page, h)).toHaveCount(0)
}
/** Every upload waits until `go`. */
async function slowUploads(page: Page): Promise<{ started: () => number; go: () => void }> {
  let go = () => {}, started = 0
  const gate = new Promise<void>((done) => { go = done })
  await page.route('**/api/images/upload', async (r) => { started++; await gate; await r.continue() })
  return { started: () => started, go }
}
/** The picture is up and kept whole (one still on its way is kept by name alone), and the page has drawn what that changed. */
async function uploaded(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('walnut.attachments:') && localStorage.getItem(k)!.includes('"status":"done"')))).toBe(true)
  await framesDrawn(page, 10)
}
/** The message of `words`, with the picture's file beside it. */
const sentWithPicture = (request: APIRequestContext, h: Held, words: string) => expect.poll(async () => {
  const said = await (await request.get(`/api/v1/sessions/${h.sid}/history?tail=80`)).text(), at = said.lastIndexOf(words)
  return at < 0 ? '' : said.slice(Math.max(0, at - 400), at + 600)
}, { timeout: 60_000 }).toMatch(/\.(png|jpe?g|webp)/)

test('the column closed and opened again beside the dock has the picture, and sends it', async ({ page, request }) => {
  const h = await begun(request, 'Bean row'), column = columnOf(page, h), dock = dockOf(page, h)
  await home(page, h)
  await field(column).fill('Look at this bed')
  await pastePicture(field(column))
  await uploaded(page)
  await toDock(page, h)
  await expect(field(dock)).toHaveValue('Look at this bed', { timeout: 15_000 })
  await closeColumn(page, h)
  await expect(pictures(dock)).toHaveCount(1)
  await openColumn(page, h)
  await expect(field(column)).toHaveValue('Look at this bed', { timeout: 20_000 })
  await expect(pictures(column)).toHaveCount(1)
  await expect(pictures(dock)).toHaveCount(0)
  await field(column).press('Enter')
  await sentWithPicture(request, h, 'Look at this bed')
})

test('a look into the dock\'s box while it uploads, and back: the picture stays under his caret and goes with the words', async ({ page, request }) => {
  const h = await begun(request, 'Bean slow'), column = columnOf(page, h), dock = dockOf(page, h)
  await home(page, h)
  await toDock(page, h)
  const up = await slowUploads(page)
  await field(column).click()
  await field(column).fill('Weed this bed')
  await pastePicture(field(column))
  await expect.poll(up.started).toBe(1)
  await field(dock).click()
  await field(column).click()
  up.go()
  await uploaded(page)
  await expect(pictures(column)).toHaveCount(1)
  await expect(pictures(dock)).toHaveCount(0)
  await field(column).press('Enter')
  await sentWithPicture(request, h, 'Weed this bed')
  await expect(pictures(column)).toHaveCount(0)
})

test('sent from the dock before it is up, the column opened meanwhile: it goes once, and stands in no box after', async ({ page, request }) => {
  const h = await begun(request, 'Bean wait'), column = columnOf(page, h), dock = dockOf(page, h)
  await home(page, h)
  await toDock(page, h)
  await closeColumn(page, h)
  const up = await slowUploads(page)
  await field(dock).click()
  await field(dock).fill('Water this bed')
  await pastePicture(field(dock))
  await expect.poll(up.started).toBe(1)
  await field(dock).press('Enter')
  await openColumn(page, h)
  await expect(field(column)).toBeVisible()
  up.go()
  await sentWithPicture(request, h, 'Water this bed')
  await expect(field(column)).toHaveValue('')
  await expect(pictures(column)).toHaveCount(0)
  await expect(pictures(dock)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('walnut.attachments:')))).toBe(false)
})

test('one picture in each box: the first is still in its own once it is up', async ({ page, request }) => {
  const h = await begun(request, 'Bean pair'), column = columnOf(page, h), dock = dockOf(page, h)
  await home(page, h)
  await toDock(page, h)
  const up = await slowUploads(page)
  await field(column).click()
  await field(column).fill('Two beds')
  await pastePicture(field(column))
  await expect.poll(up.started).toBe(1)
  await field(dock).click()
  await pastePicture(field(dock))
  await expect.poll(up.started).toBe(2)
  up.go()
  await uploaded(page)
  await expect(pictures(dock)).toHaveCount(1)
  await expect(pictures(column)).toHaveCount(1)
})
