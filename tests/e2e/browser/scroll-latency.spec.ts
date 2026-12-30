/**
 * A scroll by the reader's wheel is timed in the running page and reaches the server log
 * (web/src/utils/scroll-latency.ts): the main thread held for 120 ms in the middle of a scroll is
 * its longest frame, and a scroll nothing holds has no frame over the budget.
 *
 * Each case is a page of its own, so its `client budgets` line holds its scrolls alone.
 */
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { budgetLines, tabOf } from './client-budget-lines'

test.use({ viewport: { width: 1440, height: 900 } })

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
/** A long chat: 30 questions with long answers (threads-fixture.ts). */
const CHAT = 'pw-threads-dense-session'
const HOLD_MS = 120

interface Boxes { n: number; over: number; max: number; longFrames: number; frames: number; ms: number }

/** Scrolls the long chat up by the wheel, holding the main thread once on the way when asked; answers what the log says of it. */
async function scrolled(page: Page, holdMs: number): Promise<{ budget: Record<string, number>; chat: Boxes; boxes: string[] }> {
  const { walnutHome } = await discoverBrowserFixture(PORT)
  if (!/^walnut-pw-\d+$/.test(path.basename(walnutHome))) throw new Error(`not an isolated fixture: ${walnutHome}`)
  await isolateUiPrefs(page)
  await seedColumns(page, [CHAT])
  await loadHome(page)
  const tab = await tabOf(page)
  const history = page.locator(`${REAL_PANEL} .session-history`).first()
  await expect(history.locator('.markdown-body').first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => history.evaluate((h) => h.scrollHeight - h.clientHeight)).toBeGreaterThan(3_000)
  await history.hover()
  await history.evaluate((h, ms) => {
    if (!ms) return
    let events = 0
    h.addEventListener('scroll', () => {
      if (++events !== 5) return
      setTimeout(() => { const until = performance.now() + ms; while (performance.now() < until) { /* the main thread held */ } }, 0)
    }, { passive: true })
  }, holdMs)
  const from = await history.evaluate((h) => h.scrollTop)
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -60)
  await expect.poll(() => history.evaluate((h) => h.scrollTop)).toBeLessThan(from - 1_000)
  // The scroll is over once its quiet passed in drawn frames.
  await page.evaluate(() => new Promise<void>((done) => {
    const start = performance.now()
    const look = () => { if (performance.now() - start > 600) done(); else requestAnimationFrame(look) }
    requestAnimationFrame(look)
  }))
  // Leaving the page sends its window.
  await page.goto('about:blank')
  await expect.poll(() => budgetLines(walnutHome, tab).filter((l) => l.scroll).length, { timeout: 20_000 }).toBeGreaterThan(0)
  const lines = budgetLines(walnutHome, tab).filter((l) => l.scroll)
  for (const line of lines) console.log('SCROLL LINE ' + JSON.stringify(line))
  expect(lines, 'the scroll and its end fall in one window').toHaveLength(1)
  const boxes = lines[0]!.scrollBoxes as Record<string, Boxes>
  return { budget: lines[0]!.scroll as Record<string, number>, chat: boxes.chat!, boxes: Object.keys(boxes) }
}

test('the main thread held in the middle of a scroll is its longest frame', async ({ page }) => {
  const { budget, chat, boxes } = await scrolled(page, HOLD_MS)
  expect(boxes).toEqual(['chat'])
  expect(budget.budget).toBe(50)
  expect(budget.max).toBeGreaterThanOrEqual(HOLD_MS)
  expect(chat.max).toBe(budget.max)
  expect(chat.over).toBeGreaterThanOrEqual(1)
  expect(chat.longFrames).toBeGreaterThanOrEqual(1)
  expect(chat.frames).toBeGreaterThan(chat.longFrames)
})

test('a scroll nothing holds has no frame over the budget', async ({ page }) => {
  const { budget, chat } = await scrolled(page, 0)
  expect(budget.n).toBeGreaterThanOrEqual(1)
  expect(chat.frames).toBeGreaterThan(5)
  expect({ max: chat.max, longFrames: chat.longFrames }, 'the longest frame, ms').toEqual({ max: expect.any(Number), longFrames: 0 })
  expect(chat.max).toBeLessThanOrEqual(50)
})
