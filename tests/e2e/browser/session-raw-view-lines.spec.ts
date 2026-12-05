/**
 * The session menu's "Raw input & output" shows a reply exactly as the session wrote it, the lines
 * Walnut hides from the chat included (the thread card line, the tasks line, a status report), while
 * the chat keeps hiding them (2026-12-04: the raw view dropped the card line a reply ends with,
 * although the transcript holds it). Against the fixture's REAL server and transcript
 * (test-server.ts, session `pw-rawview-session`):
 *  1. the chat draws the words of each reply and none of the lines;
 *  2. the history route leaves an assistant row's raw text off by default and serves it for `raw=1`;
 *  3. the raw view, opened by real clicks (kebab > Debug > Raw input & output), holds each reply
 *     word for word in a monospace block that keeps its line breaks; screenshot of the dialog.
 */
import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { openKebabGroup } from './kebab-group-helpers'

const SID = 'pw-rawview-session'
const SHOTS = process.env.RAWVIEW_SHOTS ?? 'test-results/rawview'
test.setTimeout(120_000)
test.use({ viewport: { width: 1280, height: 900 } })

const STORED = [
  'RAWVIEW_ANSWER_1 the beds are watered.\n<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>',
  'RAWVIEW_ANSWER_2 the shelf is painted.\n<walnut-about tasks="task-garden-1"/>\n<walnut-card thread="th-0f9e8d7c6b5a" state="done" title="Shelf paint"/>',
  'RAWVIEW_ANSWER_3 the seeds are sorted.\n\nFOR_USER_STATE: answered\nFOR_USER_NOW: seeds sorted',
]
const HIDDEN = ['walnut-card', 'walnut-about', 'FOR_USER_STATE', 'FOR_USER_NOW']

test('the raw view holds every reply word for word, the chat keeps hiding its internal lines', async ({ page, request }) => {
  await page.addInitScript((id) => {
    try { sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify([{ id, locked: false }])) } catch { /* ignore */ }
  }, SID)
  await page.goto('/')
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${SID}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })

  // 1. The chat: the words, none of Walnut's lines.
  for (let i = 1; i <= 3; i++) await expect(panel).toContainText(`RAWVIEW_ANSWER_${i}`, { timeout: 30_000 })
  const chat = (await panel.locator('.session-history').innerText())
  for (const hidden of HIDDEN) expect(chat, `the chat shows ${hidden}`).not.toContain(hidden)

  // 2. The route: assistant raw text only for the raw view; a user row's is untouched.
  const read = async (query: string) => (await (await request.get(`/api/sessions/${SID}/history?${query}`)).json()) as { messages: Array<{ role: string; text: string; rawText?: string }> }
  const plain = (await read('tail=40')).messages.filter((m) => m.role === 'assistant')
  expect(plain).toHaveLength(3)
  for (const m of plain) expect(m, 'an ordinary read carries the raw text').not.toHaveProperty('rawText')
  const raw = (await read('tail=40&raw=1')).messages.filter((m) => m.role === 'assistant')
  expect(raw.map((m) => m.rawText)).toEqual(STORED)

  // 3. The raw view.
  await panel.locator('.session-panel-header .task-kebab-btn').click()
  const debug = await openKebabGroup(page.locator('.task-kebab-menu'), 'session-kebab-debug')
  await debug.getByTestId('session-kebab-raw-view').click()
  const view = page.getByTestId('session-raw-view')
  await expect(view).toBeVisible()
  for (let i = 0; i < 3; i++) {
    const out = view.getByTestId('raw-turn-output').filter({ hasText: `RAWVIEW_ANSWER_${i + 1}` })
    await expect(out).toHaveCount(1, { timeout: 30_000 })
    const pre = out.locator('pre')
    expect(await pre.textContent(), `reply ${i + 1} as stored`).toBe(STORED[i])
    const style = await pre.evaluate((el) => { const c = getComputedStyle(el); return { ws: c.whiteSpace, ff: c.fontFamily } })
    expect(style.ws).toMatch(/^pre/)
    expect(style.ff.toLowerCase()).toMatch(/mono|courier|menlo|consolas/)
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  await view.screenshot({ path: `${SHOTS}/raw-view-dialog.png` })
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
  // The chat is as it was.
  expect(await panel.locator('.session-history').innerText()).not.toContain('walnut-card')
})
