/**
 * A reply the turn-end reply-language check sent back (src/core/sessions/reply-language-stop.ts) leaves
 * no line of its note in any chat: not in the web chat (the Mac app draws the same page), not in the
 * "Hidden by Walnut" fold a developer can open, not in the phone's transcript route. 2026-11-30, Walnut
 * VP for the user: "不在他的聊天里留任何一行". The transcript has the shape a real Claude Code run
 * wrote (reply-language-fixture.ts), the server parses it for real.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { pinHiddenLines } from './hidden-lines-helpers'
import { RL_SESSION_ID, RL_TASK_ID } from './reply-language-fixture'

const SHOTS = path.join(process.env.WALNUT_TASK_DIR || '/tmp/wn-reply-language', 'reply-language-shots')
const MARK = 'Walnut note for you only'

// PW_PROOF_VIDEO=1 records each test (the proof video of a change).
test.use({ viewport: { width: 1280, height: 900 }, video: process.env.PW_PROOF_VIDEO ? 'on' : 'off' })
test.setTimeout(120_000)

async function openSession(page: Page) {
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
  await expect(hist).toContainText('RL_REWRITE', { timeout: 30_000 })
  return { panel, hist }
}

for (const shown of [false, true]) {
  test(`the note is in no chat row${shown ? ', the developer fold open' : ''}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await pinHiddenLines(page, shown)
    const { panel, hist } = await openSession(page)
    // The person's words and the rewrite show; the first reply sits in the turn's closed fold of steps.
    await expect(hist).toContainText('RL_ASK')
    await expect(hist).not.toContainText('RL_ORIGINAL')
    if (shown) {
      // Every fold open, the turn's steps and the developer's "Hidden by Walnut" ones too.
      for (let round = 0; round < 3; round++) {
        for (const closed of await hist.locator('[aria-expanded="false"]').all()) await closed.click({ timeout: 2_000 }).catch(() => {})
        for (const fold of await hist.getByRole('button', { name: 'Hidden by Walnut' }).all()) {
          if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click().catch(() => {})
        }
      }
      await expect(hist).toContainText('RL_ORIGINAL')
    }
    await expect(hist).not.toContainText(MARK)
    await expect(hist).not.toContainText('Stop hook')
    await expect(panel).not.toContainText(MARK)
    await page.screenshot({ path: path.join(SHOTS, `chat-${shown ? 'folds-open' : 'plain'}.png`), clip: (await panel.boundingBox())! })
    expect(errors).toEqual([])
  })
}

test('the phone\'s transcript and the history route carry no note either', async ({ page }) => {
  for (const url of [`/api/v1/sessions/${RL_SESSION_ID}/transcript`, `/api/sessions/${RL_SESSION_ID}/history`]) {
    const r = await page.request.get(url)
    expect(r.status(), url).toBe(200)
    const text = await r.text()
    expect(text, url).toContain('RL_REWRITE')
    expect(text, url).not.toContain(MARK)
    expect(text, url).not.toContain('Stop hook')
  }
})
