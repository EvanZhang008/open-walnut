/**
 * Task lists show rows only (experiment task_list_cards_hidden; web/src/components/actions/RowAsks.tsx).
 * Until 2026-12-17 Home's list drew several open cards under one row, which cluttered it. Cards are
 * now hidden by default and shown only when the user turns them on.
 *
 *   1. On: the Needs you row draws no card under it. "Show thread cards" in the Display menu is off;
 *      on, the card is back under the row, and a reload keeps it. Flipped over and over, the list
 *      always matches the switch.
 *   2. On, with "Show task status line" on: the row says what it asks on its own line in the card's
 *      place, and steps it aside again once the cards are on.
 *   3. Off: every row shows its cards as before, and the menu has no such switch.
 * Real: the fixture server, the mock CLI's session, the task report route that shapes the ask. The
 * flag is pinned on each page only (page-flags.ts), never set on the shared server.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { closeDisplayMenu, displayMenu, openDisplayMenu } from './filter-bar-helpers'
import { pinPageFlags } from './page-flags'
import { presetPanelDesign, setStatusSectionOpen, showSectionCard } from './status-section-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
const PROJECT = `Seed trays ${STAMP}`
const ASK = `Which trays get the basil first ${STAMP}?`
const FLAG = 'task_list_cards_hidden'
const PROOF = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/list-cards-hidden`
const made: string[] = []
let taskId = ''
let sessionId = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 900 } })

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function historyText(request: APIRequestContext, sid: string): Promise<string> {
  const res = await request.get(`/api/v1/sessions/${sid}/history?tail=80`)
  if (!res.ok()) return ''
  const body = (await res.json()) as { messages?: Array<{ text?: string }> }
  return (body.messages ?? []).map((m) => m.text ?? '').join('\n')
}

const holder = (page: Page) => page.locator(`.todo-panel [data-asks-for="${taskId}"]`)
const cardsSwitch = (page: Page) => displayMenu(page).locator('[data-view-option="row-cards"] [role="switch"]')

/** Home in By status, Needs you open, the task's row drawn. */
async function openNeeds(page: Page, flags: { on?: string[]; off?: string[] }) {
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'status')
  await pinPageFlags(page, flags.on ?? [], flags.off ?? [])
  await loadHome(page)
  await setStatusSectionOpen(page, 'needs', true)
  return showSectionCard(page, 'needs', taskId)
}

async function setCards(page: Page, on: boolean): Promise<void> {
  await openDisplayMenu(page)
  const sw = cardsSwitch(page)
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', String(on))
  await closeDisplayMenu(page)
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes a task: run it on a test server, never production')
  fs.mkdirSync(PROOF, { recursive: true })
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Basil trays ${STAMP}`, project: PROJECT, source: 'local' })
  taskId = task.id
  made.push(taskId)
  ;({ sessionId } = await post<{ sessionId: string }>(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Trays ready ${STAMP}`, taskId }))
  await expect.poll(() => historyText(request, sessionId), { timeout: 60_000 }).toContain(`I processed your message: Trays ready ${STAMP}`)
  const res = await request.put(`/api/v1/tasks/${taskId}/report`, {
    data: { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: [{ id: 'south', label: 'South window' }, { id: 'shed', label: 'The shed' }] },
  })
  expect(res.ok(), await res.text()).toBe(true)
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${taskId}`)).json()).task?.user_status?.actions ?? []).length, { timeout: 30_000 }).toBeGreaterThan(0)
})

test.afterAll(async ({ request }) => {
  if (sessionId) await request.post(`/api/v1/sessions/${sessionId}/terminate`, { data: { force: true } })
  for (const id of made) {
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

test('on: a row shows no card until "Show thread cards" is on, which a reload keeps', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const row = await openNeeds(page, { on: [FLAG] })
  await expect(holder(page)).toHaveCount(0)
  await page.screenshot({ path: `${PROOF}/1-hidden.png` })

  await openDisplayMenu(page)
  await expect(displayMenu(page).locator('[data-view-option="row-cards"]')).toContainText('Show thread cards')
  await expect(cardsSwitch(page)).toHaveAttribute('aria-checked', 'false')
  await closeDisplayMenu(page)

  await setCards(page, true)
  await expect(holder(page)).toBeVisible()
  await expect(holder(page)).toContainText(ASK)
  await page.screenshot({ path: `${PROOF}/2-shown.png` })

  await page.reload()
  await setStatusSectionOpen(page, 'needs', true)
  await showSectionCard(page, 'needs', taskId)
  await expect(holder(page)).toBeVisible({ timeout: 30_000 })

  // Over and over, fast: the list always matches the switch.
  for (const on of [false, true, false, true, true, false]) {
    await setCards(page, on)
    await expect(holder(page)).toHaveCount(on ? 1 : 0)
  }
  await expect(row).toBeVisible()
  expect(errors).toEqual([])
})

test('on, with the status line: the row says what it asks on its line in the card\'s place', async ({ page }) => {
  const row = await openNeeds(page, { on: [FLAG] })
  await expect(holder(page)).toHaveCount(0)
  await openDisplayMenu(page)
  const lines = displayMenu(page).locator('[data-view-option="status-lines"] [role="switch"]')
  if ((await lines.getAttribute('aria-checked')) !== 'true') await lines.click()
  await expect(lines).toHaveAttribute('aria-checked', 'true')
  await closeDisplayMenu(page)
  await expect(row.getByTestId('status-card-needs-line')).toContainText(ASK)
  await page.screenshot({ path: `${PROOF}/3-status-line.png` })

  // Cards on: the card is back and the line steps aside for it, as before.
  await setCards(page, true)
  await expect(holder(page)).toBeVisible()
  await expect(row.getByTestId('status-card-needs-line')).toHaveCount(0)
})

test('off: every row shows its cards, and the menu has no such switch', async ({ page }) => {
  await openNeeds(page, { off: [FLAG] })
  await expect(holder(page)).toBeVisible({ timeout: 30_000 })
  await openDisplayMenu(page)
  await expect(displayMenu(page).locator('[data-view-option="row-cards"]')).toHaveCount(0)
  await closeDisplayMenu(page)
})
