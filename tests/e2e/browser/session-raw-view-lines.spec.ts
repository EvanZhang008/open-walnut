/**
 * The session menu's "Raw input & output" shows a reply exactly as the session wrote it, the lines
 * Walnut hides from the chat included (the thread card line, the tasks line, a status report), while
 * the chat keeps hiding them (2026-12-04: the raw view dropped the card line a reply ends with,
 * although the transcript holds it). Against the fixture's REAL server and transcript
 * (test-server.ts, session `pw-rawview-session`):
 *  1. the chat draws the words of each reply and none of the lines;
 *  2. the history route leaves an assistant row's raw text off by default and serves it for `raw=1`, and
 *     no other read (the v1 history, the transcript) serves it;
 *  3. the raw view, opened by real clicks (kebab > Debug > Raw input & output), holds each reply
 *     word for word in a monospace block that keeps its line breaks; screenshot of the dialog.
 */
import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { openKebabGroup } from './kebab-group-helpers'
import { expectDialogTitleType } from './dialog-title'

const SID = 'pw-rawview-session'
const SHOTS = process.env.RAWVIEW_SHOTS ?? 'test-results/rawview'
test.setTimeout(120_000)
test.use({ viewport: { width: 1280, height: 900 } })

const STORED = [
  'RAWVIEW_ANSWER_1 the beds are watered.\n<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>',
  'RAWVIEW_ANSWER_2 the shelf is painted.\n<walnut-about tasks="task-garden-1"/>\n<walnut-card thread="th-0f9e8d7c6b5a" state="done" title="Shelf paint"/>',
  'RAWVIEW_ANSWER_3 the seeds are sorted.\n\nFOR_USER_STATE: answered\nFOR_USER_NOW: seeds sorted',
]
const SENT_BACK = 'RAWVIEW_ANSWER_4A the plan is ready.\n<walnut-card thread="th-1b2c3d4e5f60" state="answered"/>'
const HIDDEN = ['walnut-card', 'walnut-about', 'FOR_USER_STATE', 'FOR_USER_NOW']

test('the raw view holds every reply word for word, the chat keeps hiding its internal lines', async ({ page, request }) => {
  await page.addInitScript((id) => {
    try { sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify([{ id, locked: false }])) } catch { /* ignore */ }
  }, SID)
  await page.goto('/')
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${SID}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })

  // 1. The chat: the words, none of Walnut's lines.
  for (const i of ['1', '2', '3', '4B']) await expect(panel).toContainText(`RAWVIEW_ANSWER_${i}`, { timeout: 30_000 })
  const chat = (await panel.locator('.session-history').innerText())
  expect(chat, 'the chat shows the reply that was sent back').not.toContain('RAWVIEW_ANSWER_4A')
  for (const hidden of HIDDEN) expect(chat, `the chat shows ${hidden}`).not.toContain(hidden)

  // 2. The route: assistant raw text only for the raw view; a user row's is untouched.
  const read = async (query: string) => (await (await request.get(`/api/sessions/${SID}/history?${query}`)).json()) as { messages: Array<{ role: string; text: string; rawText?: string }> }
  const plain = (await read('tail=40')).messages.filter((m) => m.role === 'assistant')
  expect(plain).toHaveLength(4)
  for (const m of plain) {
    expect(m, 'an ordinary read carries the raw text').not.toHaveProperty('rawText')
    expect(m, 'an ordinary read carries the raw tail').not.toHaveProperty('rawTail')
  }
  const raw = (await read('tail=40&raw=1')).messages.filter((m) => m.role === 'assistant')
  expect(raw.slice(0, 3).map((m) => m.rawText)).toEqual(STORED)
  for (const m of raw) expect(m, 'the raw read folds the tail into the whole text').not.toHaveProperty('rawTail')

  // No other read serves it, even one that asks (raw=1 means the console's history read only).
  for (const url of [`/api/v1/sessions/${SID}/history?raw=1`, `/api/v1/sessions/${SID}/transcript?raw=1`, `/api/sessions/${SID}/history?tail=40&since=0`]) {
    const res = await request.get(url)
    expect(res.ok(), `${url}: ${res.status()}`).toBe(true)
    expect(await res.text(), `${url} carries the raw text`).not.toMatch(/"raw(Text|Tail)"/)
  }

  // 3. The raw view.
  await panel.locator('.session-panel-header .task-kebab-btn').click()
  const debug = await openKebabGroup(page.locator('.task-kebab-menu'), 'session-kebab-debug')
  await debug.getByTestId('session-kebab-raw-view').click()
  const view = page.getByTestId('session-raw-view')
  await expect(view).toBeVisible()
  await expectDialogTitleType(view.locator('.raw-view-bar .app-modal-title'), 'the raw view')
  for (let i = 0; i < 3; i++) {
    const out = view.getByTestId('raw-turn-output').filter({ hasText: `RAWVIEW_ANSWER_${i + 1}` })
    await expect(out).toHaveCount(1, { timeout: 30_000 })
    const pre = out.locator('pre')
    expect(await pre.textContent(), `reply ${i + 1} as stored`).toBe(STORED[i])
    const style = await pre.evaluate((el) => { const c = getComputedStyle(el); return { ws: c.whiteSpace, ff: c.fontFamily } })
    expect(style.ws).toMatch(/^pre/)
    expect(style.ff.toLowerCase()).toMatch(/mono|courier|menlo|consolas/)
  }
  // The reply sent back for its language is drawn first, then its rewrite; the chat shows only the rewrite.
  const turn4 = view.getByTestId('raw-turn').filter({ hasText: 'RAWVIEW_ASK_4' })
  const parts = turn4.getByTestId('raw-turn-output')
  await expect(parts).toHaveCount(2)
  await expect(parts.nth(0)).toContainText('sent back for its language')
  expect(await parts.nth(0).locator('pre').textContent()).toBe(SENT_BACK)
  expect(await parts.nth(1).locator('pre').textContent()).toBe('RAWVIEW_ANSWER_4B the plan is ready, rewritten.')
  fs.mkdirSync(SHOTS, { recursive: true })
  await view.screenshot({ path: `${SHOTS}/raw-view-dialog.png` })
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
  // The chat is as it was.
  expect(await panel.locator('.session-history').innerText()).not.toContain('walnut-card')
})
