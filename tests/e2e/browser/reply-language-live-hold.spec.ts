/**
 * A reply the turn-end reply-language check sends back leaves the user's OPEN chat at once, while
 * its rewrite is still being written (src/core/sessions/reply-sent-back.ts). 2026-12-02, CEO for
 * the user: when the reply is held, he sees nothing of it. The live case: the English reply streams,
 * the server's `session:reply-sent-back` names it, the rewrite in his language streams and the turn
 * ends; the saved history is the server's real parse of the same turn (reply-language-fixture.ts),
 * which keeps the held reply only in the developer's fold of the rewrite.
 *
 * The session's events are injected on the page's own socket (the captured-WS harness of
 * turn-end-tail-visible.spec.ts); the history route serves only the person's question until the
 * turn ends, then the real answer. PW_PROOF_VIDEO=1 records it.
 *
 * The reply is not drawn while it streams either (src/lib/reply-language-live.ts, stream/sent-back.ts
 * heldTail): it does not read in his language, so the check may send it back; it would show once a
 * tool followed it or the turn ended. The user's script is served as the gate's route answers it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { pinHiddenLines } from './hidden-lines-helpers'
import { RL_ORIGINAL, RL_REWRITE, RL_SESSION_ID, RL_TASK_ID } from './reply-language-fixture'

const SHOTS = path.join(process.env.WALNUT_TASK_DIR || '/tmp/wn-reply-language', 'proof')
const HELD_TOKEN = 'RL_ORIGINAL'

test.use({ viewport: { width: 1280, height: 900 }, video: process.env.PW_PROOF_VIDEO ? 'on' : 'off' })
test.setTimeout(150_000)

async function injectEvent(page: Page, name: string, data: unknown) {
  await page.evaluate(({ name, data }) => {
    const ws = (window as unknown as { __capturedWs?: WebSocket }).__capturedWs
    if (!ws) throw new Error('No captured WebSocket')
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, data, seq: Date.now() }) }))
  }, { name, data })
}

/** Stream-sized pieces (about 24 characters, on word ends). */
function deltasOf(text: string): string[] {
  const out: string[] = []
  let buf = ''
  for (const word of text.split(/(?<=\s)/)) {
    buf += word
    if (buf.length >= 24) { out.push(buf); buf = '' }
  }
  if (buf) out.push(buf)
  return out
}

/** The gate's answer: his setting asks for Chinese, with the `reply_language_gate` experiment on. */
async function routeReplyLanguage(page: Page) {
  await page.route('**/api/v1/me/reply-language', (route) => route.fulfill({ json: { rule: 'Talk to the user in Chinese.', script: 'han', on: true, outward: null } }))
}

/** Counts every moment `token` is on screen in the chat, from now on. */
async function watchFor(page: Page, hist: ReturnType<Page['locator']>, token: string) {
  await hist.evaluate((el, token) => {
    const w = window as unknown as { __heldSeen?: number }
    w.__heldSeen = 0
    const check = () => { if ((el.textContent || '').includes(token)) w.__heldSeen = (w.__heldSeen ?? 0) + 1 }
    new MutationObserver(check).observe(el, { subtree: true, childList: true, characterData: true })
    setInterval(check, 30)
  }, token)
}
const heldSeen = (page: Page) => page.evaluate(() => (window as unknown as { __heldSeen?: number }).__heldSeen)

async function stream(page: Page, text: string, msgId: string, pauseMs: number) {
  for (const delta of deltasOf(text)) {
    await injectEvent(page, 'session:text-delta', { sessionId: RL_SESSION_ID, taskId: RL_TASK_ID, delta, msgId })
    await page.waitForTimeout(pauseMs)
  }
}

test.beforeEach(async ({ page }) => {
  // Keep the page's own socket so the test can hand it the session's events.
  await page.addInitScript(() => {
    const Orig = window.WebSocket
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const w = window as unknown as { __capturedWs?: WebSocket }
        if (new URL(String(url), window.location.href).pathname === '/ws' && !w.__capturedWs) w.__capturedWs = this
      }
    } as typeof WebSocket
  })
})

test('a held reply leaves the open chat at once, and only its rewrite shows', async ({ page }) => {
  fs.mkdirSync(SHOTS, { recursive: true })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinHiddenLines(page, false)
  await routeReplyLanguage(page)

  // History: the question alone while the turn runs, the server's real parse once it ended.
  let turnDone = false
  let realCount = 0
  await page.route(`**/api/sessions/${RL_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    const since = url.searchParams.get('since')
    url.searchParams.delete('since')
    const res = await route.fetch({ url: url.toString() })
    const body = await res.json() as { messages: Array<{ role: string }>; cursor?: number } & Record<string, unknown>
    realCount = body.messages.length
    const messages = turnDone ? body.messages : body.messages.slice(0, 1)
    if (since !== null) {
      const from = Number(since)
      await route.fulfill({ response: res, json: { ...body, messages: messages.slice(from), cursor: messages.length, delta: true } })
      return
    }
    await route.fulfill({ response: res, json: { ...body, messages, cursor: messages.length } })
  })

  await page.goto('/')
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  const row = page.locator(`.todo-panel-item[data-task-id="${RL_TASK_ID}"]`)
  await expect(async () => {
    await page.locator('.todo-search-input').fill(RL_TASK_ID)
    await expect(row).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  const panel = page.locator(`.session-panel[data-session-id="${RL_SESSION_ID}"]`)
  const hist = panel.locator('.session-history')
  await expect(hist).toContainText('RL_ASK', { timeout: 30_000 })
  await expect(hist).not.toContainText('RL_REWRITE')
  await page.waitForFunction(() => (window as unknown as { __capturedWs?: WebSocket }).__capturedWs?.readyState === WebSocket.OPEN, null, { timeout: 30_000 })
  await page.waitForTimeout(800)

  // 1. The English reply streams, as Claude Code writes it before the Stop hook runs: it does not read
  // in his language, so no frame shows it while it streams.
  await watchFor(page, hist, HELD_TOKEN)
  await stream(page, RL_ORIGINAL, 'msg_rl_1', 90)
  await page.waitForTimeout(600)
  await expect(hist).not.toContainText(HELD_TOKEN)
  await page.screenshot({ path: path.join(SHOTS, 'live-1-before-hold.png'), clip: (await panel.boundingBox())! })

  // 2. The server sends it back: it never shows.
  await injectEvent(page, 'session:reply-sent-back', { sessionId: RL_SESSION_ID, msgIds: ['msg_rl_1'] })
  await page.waitForTimeout(300)
  await expect(hist).not.toContainText(HELD_TOKEN)

  // 3. A late piece of the held reply (it raced the hook's call) stays hidden, then the rewrite streams.
  await injectEvent(page, 'session:text-delta', { sessionId: RL_SESSION_ID, taskId: RL_TASK_ID, delta: ` ${HELD_TOKEN} a late tail.`, msgId: 'msg_rl_1' })
  await page.waitForTimeout(400)
  // The rewrite: a few words of his language around the English answer he asked for. Too few words
  // to be sure of while it streams, so it shows by the turn's end at the latest.
  await stream(page, RL_REWRITE, 'msg_rl_2', 90)
  await page.waitForTimeout(600)
  await page.screenshot({ path: path.join(SHOTS, 'live-2-rewrite-streamed.png'), clip: (await panel.boundingBox())! })

  // 4. The turn ends and the saved history takes over: the rewrite alone, from the server's parse.
  turnDone = true
  await injectEvent(page, 'session:result', { sessionId: RL_SESSION_ID, taskId: RL_TASK_ID, result: RL_REWRITE, isError: false })
  await expect(hist.locator('[data-msg-ts]:not([data-stream-reply])').filter({ hasText: 'RL_REWRITE' })).toHaveCount(1, { timeout: 15_000 })
  expect(realCount).toBeGreaterThanOrEqual(2)
  await page.waitForTimeout(1_500)
  await expect(hist).toContainText('RL_REWRITE')
  await expect(hist).not.toContainText(HELD_TOKEN)
  await page.screenshot({ path: path.join(SHOTS, 'live-3-turn-ended.png'), clip: (await panel.boundingBox())! })

  expect(await heldSeen(page)).toBe(0)
  expect(errors).toEqual([])
})

// 2026-12-02: a progress line in another language never shows (his setting names progress lines too);
// one in his language shows once its tool starts.
test('words before a tool show once the tool starts in his language, never in another', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinHiddenLines(page, false)
  await routeReplyLanguage(page)
  // History: the question alone (the turn runs for the whole test).
  await page.route(`**/api/sessions/${RL_SESSION_ID}/history**`, async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { messages: unknown[] } & Record<string, unknown>
    await route.fulfill({ response: res, json: { ...body, messages: body.messages.slice(0, 1), cursor: 1 } })
  })
  await page.goto('/')
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  const row = page.locator(`.todo-panel-item[data-task-id="${RL_TASK_ID}"]`)
  await expect(async () => {
    await page.locator('.todo-search-input').fill(RL_TASK_ID)
    await expect(row).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  const hist = page.locator(`.session-panel[data-session-id="${RL_SESSION_ID}"] .session-history`)
  await expect(hist).toContainText('RL_ASK', { timeout: 30_000 })
  await page.waitForFunction(() => (window as unknown as { __capturedWs?: WebSocket }).__capturedWs?.readyState === WebSocket.OPEN, null, { timeout: 30_000 })
  await page.waitForTimeout(800)

  await stream(page, 'RL_INTERIM Let me read the rebase log first, and then I will explain what it did.', 'msg_rl_interim', 60)
  await page.waitForTimeout(400)
  await expect(hist).not.toContainText('RL_INTERIM')
  await injectEvent(page, 'session:tool-use', { sessionId: RL_SESSION_ID, taskId: RL_TASK_ID, toolName: 'Bash', toolUseId: 'toolu_rl_1', input: { command: 'git log --oneline -3', description: 'Read the log' }, msgId: 'msg_rl_interim' })
  // "First I read the log, then I explain." in the user's script.
  const zh = 'RL_STEP_ZH \u5148\u8bfb\u4e00\u4e0b\u65e5\u5fd7\uff0c\u518d\u544a\u8bc9\u4f60\u5b83\u505a\u4e86\u4ec0\u4e48\u3002'
  await stream(page, zh, 'msg_rl_step_zh', 60)
  await injectEvent(page, 'session:tool-use', { sessionId: RL_SESSION_ID, taskId: RL_TASK_ID, toolName: 'Bash', toolUseId: 'toolu_rl_2', input: { command: 'git status', description: 'Read the status' }, msgId: 'msg_rl_step_zh' })
  // The running turn folds its steps ("Ran 2 tools"): the words sit in that fold, as any step's words do.
  await hist.getByText(/Ran 2 tools/).click()
  await expect(hist).toContainText('RL_STEP_ZH', { timeout: 3_000 })
  await page.waitForTimeout(600)
  await expect(hist).not.toContainText('RL_INTERIM')
  expect(errors).toEqual([])
})

// 2026-12-02, Walnut VP for the user: a progress line in another language shows translated once its
// translation is here (web/src/stream/step-translate.ts), never as written.
test('a progress line in another language shows translated once its translation comes', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinHiddenLines(page, false)
  await routeReplyLanguage(page)
  const EN_STEP = 'RL_STEP_EN Let me read the rebase log first, and then I will explain what it did.'
  // "First I read the rebase log, then I explain." in the user's script.
  const ZH_STEP = 'RL_STEP_TR \u5148\u8bfb\u4e00\u4e0b rebase \u65e5\u5fd7\uff0c\u518d\u8bf4\u660e\u5b83\u505a\u4e86\u4ec0\u4e48\u3002'
  let asked: string[] = []
  await page.route('**/api/v1/progress-lines/translate', async (route) => {
    asked = (route.request().postDataJSON() as { texts: string[] }).texts
    // The translation comes a moment later, as a model's does.
    await new Promise((r) => setTimeout(r, 800))
    await route.fulfill({ json: { translations: Object.fromEntries(asked.map((t) => [t, ZH_STEP])) } })
  })
  await page.route(`**/api/sessions/${RL_SESSION_ID}/history**`, async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { messages: unknown[] } & Record<string, unknown>
    await route.fulfill({ response: res, json: { ...body, messages: body.messages.slice(0, 1), cursor: 1 } })
  })
  await page.goto('/')
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  const row = page.locator(`.todo-panel-item[data-task-id="${RL_TASK_ID}"]`)
  await expect(async () => {
    await page.locator('.todo-search-input').fill(RL_TASK_ID)
    await expect(row).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  const hist = page.locator(`.session-panel[data-session-id="${RL_SESSION_ID}"] .session-history`)
  await expect(hist).toContainText('RL_ASK', { timeout: 30_000 })
  await page.waitForFunction(() => (window as unknown as { __capturedWs?: WebSocket }).__capturedWs?.readyState === WebSocket.OPEN, null, { timeout: 30_000 })
  await page.waitForTimeout(800)
  await watchFor(page, hist, 'RL_STEP_EN')

  await stream(page, EN_STEP, 'msg_rl_step_en', 60)
  await injectEvent(page, 'session:tool-use', { sessionId: RL_SESSION_ID, taskId: RL_TASK_ID, toolName: 'Bash', toolUseId: 'toolu_rl_tr', input: { command: 'git log --oneline -3', description: 'Read the log' }, msgId: 'msg_rl_step_en' })
  await hist.getByText(/Ran 1 tool/).click()
  await expect(hist).toContainText('RL_STEP_TR', { timeout: 10_000 })
  expect(asked).toEqual([EN_STEP])
  // The line as written was never on screen, before or after its translation.
  expect(await heldSeen(page)).toBe(0)
  expect(errors).toEqual([])
})

