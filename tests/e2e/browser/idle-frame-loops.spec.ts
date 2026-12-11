/**
 * A page left alone asks for no frame per frame: a frame loop stops once what it watches holds
 * still, and starts again when something moves.
 *
 * 2026-12-10 the Mac app's page on Org spent a quarter of its main thread in frame callbacks
 * that read layout (getBoundingClientRect, scrollHeight) while nothing moved, with 50 CSS
 * animations invalidating style each frame: a full style and layout of a 21k-node page per frame,
 * and the app felt slow. Two loops ran for as long as their view was up: the full-screen sheet's
 * width watch (SheetWidthEdges.tsx) and the streaming follower (SessionChatHistory.tsx). Each
 * frame callback is counted by wrapping requestAnimationFrame before the page loads.
 *
 * Harness: mock-session-harness.ts (mocked history, captured WebSocket).
 */
import { test, expect, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream } from './mock-session-harness'

const at = (i: number) => new Date(1700000000000 + i * 60_000).toISOString()

/** Frame callbacks run in a window of `ms`, after the page was left alone for a moment. */
async function framesWhileStill(page: Page, ms = 3000): Promise<number> {
  await page.waitForTimeout(1500)
  const before = await page.evaluate(() => (window as unknown as { __framesRun: number }).__framesRun)
  await page.waitForTimeout(ms)
  return (await page.evaluate(() => (window as unknown as { __framesRun: number }).__framesRun)) - before
}

test('a streaming session and its full-screen sheet ask for no frame while nothing moves', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __framesRun: number }
    w.__framesRun = 0
    const request = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (cb: FrameRequestCallback) => request((t) => { w.__framesRun++; cb(t) })
    // A width the reader dragged before: the sheet keeps it, so a move of the page area slides the
    // sheet without resizing it, which no observer on the panel sees.
    localStorage.setItem('walnut:session-sheet-width', '800')
  })
  const msgs: unknown[] = []
  for (let i = 0; i < 12; i++) {
    msgs.push({ role: 'user', text: `Question ${i}`, msgId: `u-${i}`, timestamp: at(i * 2) })
    msgs.push({ role: 'assistant', text: `Answer ${i}. `.repeat(40), msgId: `a-${i}`, timestamp: at(i * 2 + 1) })
  }
  // A turn under way: the panel opens mid-stream, and then the agent writes nothing (a tool runs).
  await mockSession(page, msgs, 'running', { blocks: [{ type: 'text', content: 'Working on it. ', msgId: 'live-1' }], isStreaming: true })
  const history = await open(page)
  await history.waitFor({ timeout: 60_000 })
  await waitForStream(page)
  await expect(page.getByText('Working on it.')).toBeVisible({ timeout: 30_000 })
  // The open's landing pin holds the bottom for up to 15 s and then ends (its own cap); wait it out.
  await page.waitForTimeout(15_000)

  // Streaming, nothing new: the follower's frames stop (before: one per frame for the whole turn).
  const streaming = await framesWhileStill(page)
  expect(streaming, `frame callbacks in 3 s of a quiet streaming turn: ${streaming}`).toBeLessThan(20)

  // New words after the quiet still pull the view down to them, at once, not on a half-second tick
  // (the view would be seen trailing the words).
  const scroller = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`)
  const gap = () => scroller.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
  for (let i = 0; i < 3; i++) {
    await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'More streamed words of the reply, line after line.\n\n'.repeat(4), msgId: 'live-1' })
    await expect.poll(gap, { timeout: 300, intervals: [20] }).toBeLessThanOrEqual(2)
    await page.waitForTimeout(1200)
  }

  // The same session full screen: the sheet's width watch reads nothing while it holds still.
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await panel.getByRole('button', { name: 'Expand session to full screen' }).click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  const sheet = await framesWhileStill(page)
  expect(sheet, `frame callbacks in 3 s of a still full-screen sheet: ${sheet}`).toBeLessThan(20)

  // The sheet moved over by no press or key (the page area's left edge on the sheet, as the
  // sidebar writes it): its edges still follow it.
  const edge = page.getByTestId('sheet-width-edge-left')
  const lefts = async () => ({
    panel: await panel.evaluate((el) => el.getBoundingClientRect().left),
    edge: await edge.evaluate((el) => el.getBoundingClientRect().left),
  })
  const before = await lefts()
  await panel.evaluate((el) => {
    const sheet = el as HTMLElement
    const was = parseFloat(getComputedStyle(sheet).getPropertyValue('--fullscreen-left')) || 0
    sheet.style.setProperty('--fullscreen-left', `${was + 120}px`)
  })
  await expect.poll(async () => (await lefts()).panel - before.panel, { timeout: 5_000 }).toBeGreaterThan(40)
  expect(await panel.evaluate((el) => Math.round(el.getBoundingClientRect().width)), 'the sheet slid, at its dragged width').toBe(800)
  await expect.poll(async () => { const now = await lefts(); return Math.round(Math.abs((now.edge - before.edge) - (now.panel - before.panel))) }, { timeout: 2_000 }).toBeLessThanOrEqual(1)
})
