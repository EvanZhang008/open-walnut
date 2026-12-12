/**
 * A chat whose session streams while the page is hidden draws none of it, and shows all of it the
 * moment the page shows again, from what the page already holds (useSessionStream, session-cache.ts).
 *
 * 2026-12-12: the Mac app's page sat hidden on the Org page while three agents worked, and every
 * streamed delta drew the whole chat history for nobody (about 1,700 draws an hour a chat); its
 * process grew past 2 GB. Now the chat's stream stands aside while the page is hidden, the session
 * cache keeps taking the session's events, and the page shown again restores the cache, with no
 * server read when the socket stayed up.
 *
 * History and the WS are mocked (mock-session-harness.ts); the page is hidden the way WKWebView
 * hides it (visibilityState hidden, a visibilitychange event). The behaviour is the experiment
 * hidden_page_rests (src/core/experimental.ts); with it off, a hidden chat draws as before.
 */
import { test, expect, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness'

test.describe.configure({ timeout: 120_000 })

const at = (n: number) => new Date(Date.UTC(2026, 11, 12, 9, 0, n)).toISOString()
const delta = (text: string, msgId: string) => ({ sessionId: MOCK_SESSION_ID, taskId: 'pw-task-mock-session', delta: text, msgId })

async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
}

const historyDraws = (page: Page) => page.evaluate((sid) => (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts[`SessionChatHistory@${sid}`] ?? 0, MOCK_SESSION_ID)
/** The chat's draw count once it held for three seconds (a chat just opened draws on for a few). */
async function settledDraws(page: Page): Promise<number> {
  let last = -1
  let held = 0
  await expect.poll(async () => {
    const n = await historyDraws(page)
    held = n === last ? held + 1 : 0
    last = n
    return held
  }, { intervals: [1_000], timeout: 45_000 }).toBeGreaterThanOrEqual(3)
  return last
}
/** The page reads hidden_page_rests as `on`, whatever the fixture's config says. */
async function pageRests(page: Page, on: boolean): Promise<void> {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { config: { experimental?: Record<string, boolean> } }
    body.config.experimental = { ...(body.config.experimental ?? {}), hidden_page_rests: on }
    await route.fulfill({ response: res, json: body })
  })
}
/** A running chat opened and streaming, with the page's first draws settled; the page then hidden. */
async function openStreamingThenHide(page: Page, on: boolean) {
  await page.addInitScript(() => { (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts = {} })
  await pageRests(page, on)
  await mockSession(page, [{ role: 'user', text: 'HS_ASK write it out', timestamp: at(0), msgId: 'hs-u1' }], 'running', { blocks: [], isStreaming: true })
  const history = await open(page)
  await waitForWs(page)
  await waitForStream(page)
  await injectEvent(page, 'session:text-delta', delta('HS_BEFORE the words before the window hid. ', 'hs-a1'))
  await expect(history).toContainText('HS_BEFORE')
  await setHidden(page, true)
  // The page's own first draws settle before the count is taken (a just opened chat draws for a few seconds).
  const drawsHidden = await settledDraws(page)
  return { history, drawsHidden }
}
const subscribes = (page: Page) => page.evaluate(() => (window as unknown as { __mockStreamSubscribed?: number }).__mockStreamSubscribed ?? 0)

test('a chat streaming while the page is hidden draws nothing, and shows every word once shown', async ({ page }) => {
  const { history, drawsHidden } = await openStreamingThenHide(page, true)
  const subscribesHidden = await subscribes(page)
  for (let i = 0; i < 40; i += 1) await injectEvent(page, 'session:text-delta', delta(`HS_HIDDEN_${i} `, 'hs-a1'))
  await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, taskId: 'pw-task-mock-session', toolName: 'Bash', toolUseId: 'hs-tool-1', input: { command: 'echo HS_TOOL' }, msgId: 'hs-a1' })
  await injectEvent(page, 'session:tool-result', { sessionId: MOCK_SESSION_ID, taskId: 'pw-task-mock-session', toolUseId: 'hs-tool-1', result: 'HS_TOOL' })
  for (let i = 0; i < 20; i += 1) await injectEvent(page, 'session:text-delta', delta(`HS_LATER_${i} `, 'hs-a2'))
  // A negative: a chat that drew the deltas would do so within the stream's 150 ms flush.
  await page.waitForTimeout(1_000)
  expect(await historyDraws(page) - drawsHidden, 'chat history draws for 62 events while the page was hidden').toBe(0)
  await expect(history).not.toContainText('HS_HIDDEN_0')

  await setHidden(page, false)
  await expect(history).toContainText('HS_HIDDEN_39')
  await expect(history).toContainText('HS_LATER_19')
  // From what the page holds: the server's snapshot here is empty, and the socket stayed up, so the
  // only stream read is the one a live turn asks for its state (at most one).
  expect(await subscribes(page)).toBeLessThanOrEqual(subscribesHidden + 1)
  // And live again: the next delta draws as before.
  await injectEvent(page, 'session:text-delta', delta('HS_SHOWN again. ', 'hs-a2'))
  await expect(history).toContainText('HS_SHOWN')
})

test('with hidden_page_rests off, a hidden chat draws its stream as before', async ({ page }) => {
  const { history, drawsHidden } = await openStreamingThenHide(page, false)
  for (let i = 0; i < 10; i += 1) await injectEvent(page, 'session:text-delta', delta(`HS_OFF_${i} `, 'hs-a1'))
  // Today's behaviour: the words reach the hidden page's chat, and drawing them took draws.
  await expect(history).toContainText('HS_OFF_9')
  expect(await historyDraws(page)).toBeGreaterThan(drawsHidden)
})
