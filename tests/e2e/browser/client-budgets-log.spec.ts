/**
 * The speed budgets reach the server log from real use (web/src/utils/client-budgets.ts):
 * typing in a chat's composer, Cmd+N, opening a chat from its task row and sending a message,
 * then leaving the page (pagehide sends the window by beacon). The fixture server's log must then
 * hold this tab's `client budgets` line (two when the minute's flush fell inside the steps) with
 * every budget (the clicks among the steps give the click budgets theirs), each with its numbers. The real-use hours take the same window: the
 * usage_watch report lists them under `budgets`; the Real Use page's read does not, yet.
 * The times themselves are judged elsewhere (app-responsiveness-budget.spec.ts): here only that
 * each one is measured at its entry point and reported.
 */
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs } from './todo-panel-helpers'
import { draftComposer, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { taskRowFromSearch } from './home-search-open'
import { budgetLines, tabOf } from './client-budget-lines'
import { idle } from './click-draws-page'

test.use({ viewport: { width: 1440, height: 900 } })

const CHAT = 'pw-threads-dense-session'
const NEW_TASK = process.platform === 'darwin' ? 'Meta+n' : 'Alt+n'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)

type UsageRow = { kind: string; name: string; calls: number }

/** The usage_watch report's speed budget rows (what an agent reads). */
async function reportBudgetRows(): Promise<UsageRow[]> {
  const res = await fetch(`http://localhost:${PORT}/api/v1/usage-watch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'report', range: '24h' }),
  })
  const body = await res.json() as { budgets?: UsageRow[] }
  return body.budgets ?? []
}

/** The Real Use page's rows: no budget rows yet (it has no table for them). */
async function pageRows(): Promise<UsageRow[]> {
  const body = await (await fetch(`http://localhost:${PORT}/api/v1/usage-watch?range=24h`)).json() as { rows?: UsageRow[] }
  return body.rows ?? []
}

test('typing, Cmd+N, a chat opening, a send and a page switch reach the server log as one client budgets line', async ({ page, browserName }) => {
  // The real-use hours are written once a minute: the report check waits for that.
  test.setTimeout(180_000)
  const { walnutHome } = await discoverBrowserFixture(PORT)
  if (!/^walnut-pw-\d+$/.test(path.basename(walnutHome))) throw new Error(`not an isolated fixture: ${walnutHome}`)
  await isolateUiPrefs(page)
  await seedColumns(page, [CHAT])
  await loadHome(page)
  const tab = await tabOf(page)
  expect(tab).toMatch(/^[a-z0-9]{1,16}$/)

  // Keys: typed into the open chat's composer.
  const box = page.locator(`${REAL_PANEL} textarea.chat-input-textarea`).first()
  await box.click()
  await page.keyboard.type('budget words', { delay: 30 })
  await expect(box).toHaveValue('budget words')

  // A send: Enter, and the server's answer (the message on screen in the chat).
  const words = `budget send ${Date.now()}`
  await box.fill(words)
  await box.press('Enter')
  await expect(page.locator(`${REAL_PANEL} .session-history`).first()).toContainText(words)

  // Cmd+N: the new-task composer opens with the caret in it.
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press(NEW_TASK)
  await expect(draftComposer(page)).toBeFocused()

  // A chat opened from its task row, to its first messages on screen.
  const row = await taskRowFromSearch(page, 'pw-vscode-session', 'pw-task-vscode')
  await row.locator('.todo-item-title').click()
  await expect(page.locator('.session-panel[data-session-id="pw-vscode-session"] .markdown-body').first()).toBeVisible({ timeout: 20_000 })
  // The open is recorded a drawn frame after its content shows.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  // A page switch: Home to Org from the sidebar, to the Org page on screen.
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  // A click settles once the page draws 150 ms with no long frame, and the next click or leaving
  // ends its measure without a settle time: on a slow machine each step above cut the one before it.
  // So one more click, on the page at rest, given its time to settle.
  await idle(page)
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await idle(page)

  // Leaving the page: pagehide sends the window by beacon.
  await page.goto('about:blank')

  const budget = { key: 50, newTask: 150, chatOpen: 1000, send: 200, pageSwitch: 300, click: 100, clickSettled: 300 }
  // Usually one line (the beacon at pagehide); on a slow runner the minute's flush can fall inside
  // the steps and split the window in two. Either way every budget is on a line.
  const seen = () => Object.keys(budget).filter((name) => budgetLines(walnutHome, tab).some((l) => l[name] !== undefined))
  await expect.poll(seen, { timeout: 20_000, message: `client budgets lines from tab ${tab}` }).toEqual(Object.keys(budget))
  const lines = budgetLines(walnutHome, tab)
  test.info().annotations.push({ type: 'client budgets lines', description: JSON.stringify(lines) })
  for (const line of lines) console.log('CLIENT BUDGETS ' + JSON.stringify(line))
  // A line per window, never one per key or action.
  expect(lines.length).toBeLessThanOrEqual(3)
  // Each names the engine that drew the page: a slow window says whether it was WebKit or Chrome's.
  const engine = { chromium: 'blink', webkit: 'webkit', firefox: 'gecko' }[browserName]
  for (const line of lines) expect(line).toMatchObject({ subsystem: 'browser', level: 'info', client: 'browser', engine, tab })
  let keys = 0
  for (const [name, ms] of Object.entries(budget)) {
    for (const line of lines) {
      const s = line[name] as Record<string, number> | undefined
      if (!s) continue
      expect(s.budget).toBe(ms)
      expect(s.n).toBeGreaterThan(0)
      expect(s.over).toBeGreaterThanOrEqual(0)
      expect(s.p50).toBeGreaterThan(0)
      expect(s.p95).toBeGreaterThanOrEqual(s.p50)
      expect(s.max).toBeGreaterThanOrEqual(s.p95)
      if (name === 'key') keys += s.n
    }
  }
  // Every key that changed the box counted (12 typed; a fill is no key).
  expect(keys).toBeGreaterThanOrEqual(12)

  // The same window in the real-use hours (written once a minute), read by the usage_watch report;
  // the Real Use page's own read leaves them out.
  await expect.poll(async () => (await reportBudgetRows()).map((r) => r.name).sort(), { timeout: 90_000, intervals: [2_000] })
    .toEqual(expect.arrayContaining(['chatOpen', 'key', 'newTask', 'pageSwitch', 'send']))
  expect((await pageRows()).filter((r) => r.kind === 'budget')).toEqual([])
})
