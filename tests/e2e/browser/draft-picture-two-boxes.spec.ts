/**
 * One draft drawn in two boxes (a task in the dock, its session open in the column): the picture he pasted is in the
 * box he sends from. The dock's box took it when the column closed, the column opened again showed the words alone,
 * and the message went without it (2026-12-25).
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pastePicture } from './paste-picture'
import { removeTask, send, sessionOf } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = Date.now().toString(36)
const WORDS = 'Look at this bed'
let task = '', sid = ''

test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 1000 } })
test.beforeAll(async ({ request }) => {
  test.setTimeout(200_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks: run it on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bean row ${STAMP}`, source: 'local' })).task.id
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
  sid = await sessionOf(request, task, 90_000)
})
test.afterAll(async ({ request }) => { if (task) await removeTask(request, task) })

async function item(page: Page) {
  await page.locator('.todo-search-input').fill(task)
  const row = page.locator(`.todo-panel-item[data-task-id="${task}"]:visible`).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  return row
}

test('the column closed and opened again beside the dock has the picture, and sends it', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { localStorage.setItem('open-walnut-focus-dock-visible', 'true') })
  await loadHome(page)
  await (await item(page)).click()
  const column = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const dock = page.locator(`.dock-task-card[data-task-id="${task}"]`)
  await expect(column).toBeVisible({ timeout: 20_000 })
  const field = column.locator('textarea').last()
  await field.fill(WORDS)
  await pastePicture(field)
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('walnut.attachments:')))).toBe(true)
  await (await item(page)).getByRole('button', { name: 'More actions' }).click()
  await page.locator('.task-kebab-tier-btn[title="Focus"]').click()
  await expect(dock.locator('textarea')).toHaveValue(WORDS, { timeout: 15_000 })
  await page.keyboard.press('Escape')
  await column.getByRole('button', { name: /^Close/ }).first().click()
  await expect(column).toHaveCount(0)
  await expect(dock.locator('.chat-input-container img')).toHaveCount(1)
  await (await item(page)).click()
  await expect(column.locator('textarea').last()).toHaveValue(WORDS, { timeout: 20_000 })
  await expect(column.locator('.chat-input-container img')).toHaveCount(1)
  await expect(dock.locator('.chat-input-container img')).toHaveCount(0)
  await column.locator('textarea').last().press('Enter')
  await expect.poll(async () => {
    const said = await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).text(), at = said.lastIndexOf(WORDS)
    return at < 0 ? '' : said.slice(Math.max(0, at - 400), at + 600)
  }, { timeout: 60_000 }).toMatch(/\.(png|jpe?g|webp)/)
})
