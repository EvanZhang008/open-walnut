/**
 * Switching a task's engine from the picker beside its message box, as a person does it: the line over the box
 * says what happens first and can be called off from its first moment; what waited for the switch comes back to the
 * box; each of two picks has its own button; a message sent meanwhile can be edited and deleted; and the panel goes
 * on to the new session with no empty pane and no empty bubble in between.
 *
 * The mock CLI writes the summary for as long as the hold file is there (test-server.ts MOCK_SIDE_ANSWER_HOLD_FILE).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, draftSend, openDraftOnCwd, showEnginesInPicker } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const SHOTS = process.env.PW_SHOTS_DIR
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
let fixtureRoot = ''
let walnutHome = ''
let holdFile = ''
test.describe.configure({ mode: 'serial', timeout: 150_000 })
test.use({ viewport: { width: 1280, height: 860 } })

test.beforeAll(async ({ request }) => {
  ;({ fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT))
  holdFile = path.join(walnutHome, 'mock-side-answer-hold')
  const res = await request.put('/api/config', { data: { experimental: { move_summary_first: true, move_writes_summary: true } } })
  expect(res.ok()).toBe(true)
})
test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await showEnginesInPicker(page, ['claude', 'codex', 'opencode', 'pi'])
})
test.afterEach(async () => { await fs.rm(holdFile, { force: true }) })
test.afterAll(async ({ request }) => { await request.put('/api/config', { data: { experimental: { move_summary_first: null, move_writes_summary: null } } }) })

const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }

/** A new task on Claude Code whose first message was answered. */
async function answeredTask(page: Page, words: string): Promise<Locator> {
  await page.goto('/')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 45_000 })
  const draft = await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  await draftComposer(page).fill(words)
  await draftSend(draft).click()
  const panel = page.locator(REAL_PANEL).first()
  await expect(panel.locator('.chat-input-textarea')).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.session-history .session-msg-assistant').filter({ hasText: words }).first()).toBeVisible({ timeout: 30_000 })
  return panel
}

const QUEUED = '.session-msg-queued, .session-msg-received'
const line = (panel: Locator) => panel.getByTestId('engine-switch-line')
const box = (panel: Locator) => panel.locator('.chat-input-textarea')

/** Picks an engine in the picker beside the box and closes it, which switches. */
async function pick(page: Page, panel: Locator, engine: string): Promise<void> {
  await panel.locator('.composer-model-pill').first().click()
  const picker = page.locator('body > .model-picker.model-picker-popout')
  const tab = picker.locator(`[data-provider="${engine}"]`)
  await expect(tab).toBeVisible({ timeout: 15_000 })
  await expect(tab).not.toHaveAttribute('aria-disabled', 'true')
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(picker.getByTestId('model-picker-loading')).toHaveCount(0, { timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
}

/** Sends words from the box; their bubble, with its Edit and Delete for as long as it waits. */
async function sayMeanwhile(panel: Locator, words: string): Promise<void> {
  await box(panel).fill(words)
  await box(panel).press('Enter')
  const waiting = panel.locator(QUEUED, { hasText: words }).first()
  await expect(waiting).toBeVisible()
  await expect(waiting.getByRole('button', { name: 'Edit' })).toBeAttached()
  await expect(waiting.getByRole('button', { name: 'Delete' })).toBeAttached()
}

/** Notes every moment the chat of the panel showed no conversation, or a queued bubble with no words in it. */
async function watchForHoles(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __holes: string[] }
    w.__holes = []
    const look = () => {
      for (const chat of document.querySelectorAll('.main-page-session-column .session-panel')) {
        const pane = chat.querySelector('.session-history-empty')
        if (pane) w.__holes.push(`${pane.getAttribute('data-testid') ?? 'pane'}: ${pane.textContent}`)
        for (const b of chat.querySelectorAll('.session-msg-queued, .session-msg-received, .session-msg-delivered')) if (!(b.textContent ?? '').replace(/Queued|Edit|Delete|Delivered|Received|\d+:\d+( [AP]M)?/g, '').trim()) w.__holes.push('empty bubble')
      }
    }
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  return () => page.evaluate(() => [...new Set((window as unknown as { __holes: string[] }).__holes)])
}

test('Cancel: no red, and what waited is back in the box, in front of what was typed', async ({ page }) => {
  const panel = await answeredTask(page, 'Water the ferns.')
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  // What happens first, with its Cancel, never an engine that "starts" before anything was read.
  await expect(line(panel)).toBeVisible()
  await expect(line(panel).getByRole('button', { name: 'Cancel' })).toBeVisible()
  expect(await line(panel).textContent()).not.toContain('Starting')
  await expect(line(panel)).toContainText('Writing a summary of this conversation. Then Codex goes on from it.', { timeout: 30_000 })
  // Said while it waits: in the chat with its words, to be changed or taken back.
  await sayMeanwhile(panel, 'Name a kite colour.')
  await sayMeanwhile(panel, 'And a rope length.')
  await box(panel).fill('Typed since.')
  await shot(page, 'cancel-1-before')
  await line(panel).getByRole('button', { name: 'Cancel' }).click()
  await expect(box(panel)).toHaveValue('Name a kite colour.\n\nAnd a rope length.\n\nTyped since.')
  await expect(line(panel)).toHaveCount(0)
  await expect(panel.locator('.engine-switch-line-error')).toHaveCount(0)
  await expect(panel.locator(QUEUED)).toHaveCount(0)
  await shot(page, 'cancel-2-after')
})

test('two picks: each has its own button, and the one left goes on with no hole in the chat', async ({ page }) => {
  const panel = await answeredTask(page, 'Feed the hens.')
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await pick(page, panel, 'opencode')
  await sayMeanwhile(panel, 'Name a boat.')
  await expect(line(panel).getByRole('button', { name: 'Cancel OpenCode' })).toBeVisible()
  await expect(line(panel).getByRole('button', { name: 'Cancel Codex' })).toBeVisible()
  await shot(page, 'two-picks-1')
  const holes = await watchForHoles(page)
  await line(panel).getByRole('button', { name: 'Cancel Codex' }).click()
  await expect(line(panel)).toContainText('OpenCode', { timeout: 30_000 })
  await expect(line(panel)).not.toContainText('Codex')
  await fs.rm(holdFile, { force: true })
  await expect(line(panel)).toHaveCount(0, { timeout: 60_000 })
  const now = page.locator(REAL_PANEL).first()
  await expect(now.locator('.composer-model-pill').first()).toContainText(/OpenCode|mock/i, { timeout: 30_000 })
  await expect(now.locator('.session-history')).toContainText('Name a boat.')
  // The part before it stands over it, folded.
  await expect(now.locator('.session-history')).toContainText('Claude session')
  await shot(page, 'two-picks-2-opencode')
  expect(await holes()).toEqual([])
})
