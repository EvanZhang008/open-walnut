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
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { openKebabGroup } from './kebab-group-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const SHOTS = process.env.PW_SHOTS_DIR
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
let fixtureRoot = ''
let walnutHome = ''
let holdFile = ''
let letGo: RestoreServerFlags | undefined
test.describe.configure({ mode: 'serial', timeout: 150_000 })
test.use({ viewport: { width: 1280, height: 860 } })

test.beforeAll(async ({ request }) => {
  ;({ fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT))
  holdFile = path.join(walnutHome, 'mock-side-answer-hold')
  letGo = await holdServerFlags(request, walnutHome, { move_summary_first: true, move_writes_summary: true })
})
test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await showEnginesInPicker(page, ['claude', 'codex', 'opencode', 'pi'])
})
test.afterEach(async () => { await fs.rm(holdFile, { force: true }) })
test.afterAll(async ({ request }) => { await letGo?.(request) })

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

/** Opens the Transfer window of a panel's task and picks in it, up to the press of Transfer. */
async function openTransfer(page: Page, panel: Locator, engine: string, carry = false): Promise<Locator> {
  await panel.locator('.session-panel-title-meta .task-kebab-btn').click()
  await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'kebab-group-move')
  await page.locator('.task-kebab-menu:visible [data-testid="task-kebab-transfer"]').click()
  const dialog = page.getByTestId('transfer-dialog')
  await dialog.getByTestId(`xfer-engine-${engine}`).click()
  if (carry) await dialog.getByTestId('xfer-mode-carry').click()
  return dialog
}

/** The task of every column, left to right (the mock may name a task anew, as `Side title: <its words>`). */
const columnTitles = async (page: Page) => (await page.locator('.main-page-session-column .session-panel-title').allInnerTexts()).map((t) => t.trim().replace(/^Side title: /, ''))

/** A task's row in the task panel. */
const inList = (page: Page, title: string) => page.locator('#home-task-navigation').getByText(title).first()

/** Scrolls a panel's chat up, off its end. */
async function readUp(page: Page, panel: Locator): Promise<void> {
  await panel.locator('.session-history').hover()
  await page.mouse.wheel(0, -1500)
  await expect(panel.getByRole('button', { name: /Scroll to bottom/ })).toBeVisible()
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
  // Held for the first: both keep their turn.
  await sayMeanwhile(panel, 'Name a boat.')
  await pick(page, panel, 'opencode')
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

test('picking the engine the task is on, while it leaves it, calls the switch off', async ({ page }) => {
  const panel = await answeredTask(page, 'Oil the hinge.')
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await sayMeanwhile(panel, 'Name a hinge.')
  await panel.locator('.composer-model-pill').first().click()
  const picker = page.locator('body > .model-picker.model-picker-popout')
  await expect(picker.getByTestId('model-picker-switch-note')).toHaveText('This task is switching to Codex. Pick Claude Code to stay on it.')
  await shot(page, 'stay-1-picker')
  await picker.locator('[data-provider="claude"]').click()
  await expect(picker.getByTestId('model-picker-switch-note')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(line(panel)).toHaveCount(0)
  await expect(box(panel)).toHaveValue('Name a hinge.')
  await shot(page, 'stay-2-after')
})

test('a transfer: the window goes once it runs, a cancel brings none back, and the task beside it stays', async ({ page }) => {
  await answeredTask(page, 'Sort the seeds.')
  const panel = await answeredTask(page, 'Mend the gate.')
  await expect(page.locator('.main-page-session-column')).toHaveCount(2)
  const order = await columnTitles(page)
  const transfer = async () => {
    const dialog = await openTransfer(page, page.locator(REAL_PANEL).first(), 'codex')
    await dialog.getByTestId('xfer-submit').click()
    return dialog
  }
  await fs.writeFile(holdFile, '')
  const dialog = await transfer()
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await shot(page, 'transfer-1-runs')
  await line(panel).getByRole('button', { name: 'Cancel' }).click()
  await expect(line(panel)).toHaveCount(0)
  // The window's own request ends a moment after the switch does.
  const heard = page.waitForResponse((r) => r.url().includes('/api/v1/transfers/') && r.status() === 409, { timeout: 15_000 })
  await heard
  await expect(dialog).toHaveCount(0)
  await fs.rm(holdFile, { force: true })
  await transfer()
  await expect(page.locator(REAL_PANEL).first().locator('.session-history')).toContainText('Claude session', { timeout: 60_000 })
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.main-page-session-column')).toHaveCount(2)
  expect(await columnTitles(page)).toEqual(order)
  await shot(page, 'transfer-2-done')
})

test('a reader further up keeps the page when the switch is done, and goes on when ready', async ({ page }) => {
  const long = Array.from({ length: 120 }, (_, i) => `Row ${i + 1} of the seed list.`).join('\n')
  const panel = await answeredTask(page, 'Count the pots.')
  await box(panel).fill(long)
  await box(panel).press('Enter')
  await expect(panel.locator('.session-history .session-msg-assistant').filter({ hasText: 'Row 120' }).first()).toBeVisible({ timeout: 30_000 })
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await panel.locator('.session-history').hover()
  await page.mouse.wheel(0, -1500)
  await expect(panel.getByRole('button', { name: /Scroll to bottom/ })).toBeVisible()
  /** Where the long message stands on screen: what is read keeps its place, whatever grows above it. */
  const top = () => panel.locator('.session-history .session-msg-assistant').filter({ hasText: 'Row 120' }).first().evaluate((el) => Math.round(el.getBoundingClientRect().top))
  let at = await top()
  await expect(async () => { const was = at; at = await top(); expect(at).toBe(was) }).toPass()
  await fs.rm(holdFile, { force: true })
  await expect(line(panel)).toHaveAttribute('data-state', 'ready', { timeout: 60_000 })
  expect(Math.abs(await top() - at)).toBeLessThanOrEqual(2)
  await shot(page, 'reader-1-held')
  await line(panel).getByRole('button', { name: 'Go on there' }).click()
  await expect(page.locator(REAL_PANEL).first().locator('.session-history')).toContainText('Claude session', { timeout: 30_000 })
  await shot(page, 'reader-2-new')
})

test('after a switch the last answer is still on screen, and stays when the next message goes; a reload folds it', async ({ page }) => {
  // Longer than the pane, so its end is on screen only when the chat stands at it.
  const words = `Which colour for the shed door? ${'It faces the quay and gets the evening sun. '.repeat(90)}It was green.`
  const panel = await answeredTask(page, words)
  await pick(page, panel, 'codex')
  const now = page.locator(REAL_PANEL).first()
  await expect(now.getByTestId('session-switch-ready')).toBeVisible({ timeout: 60_000 })
  const part = now.getByTestId('task-earlier-session')
  const answer = part.locator('.session-msg-assistant').last()
  await expect(answer).toContainText('It was green.', { timeout: 20_000 })
  const endShows = () => answer.evaluate((el) => {
    const chat = el.closest('.session-history')!.getBoundingClientRect()
    const { bottom } = el.getBoundingClientRect()
    return bottom > chat.top && bottom <= chat.bottom
  })
  await expect.poll(endShows).toBe(true)
  await shot(page, 'last-answer-1-after-switch')
  await box(now).fill('Blue, then.')
  await box(now).press('Enter')
  await expect(now.locator('.session-msg-assistant').filter({ hasText: 'Blue, then.' }).first()).toBeVisible({ timeout: 60_000 })
  await expect(answer).toContainText('It was green.')
  await shot(page, 'last-answer-2-next-message')
  await page.reload()
  await expect(now.locator('.session-msg-user').filter({ hasText: 'Blue, then.' })).toBeVisible({ timeout: 45_000 })
  await expect(part).toHaveCount(1, { timeout: 30_000 })
  await expect(part.locator('.task-earlier-toggle')).toHaveAttribute('aria-expanded', 'false')
  await shot(page, 'last-answer-3-reload')
})

test('a waiting message whose editor is open is not sent: the editor goes on in the new session, and the saved words go once', async ({ page }) => {
  const panel = await answeredTask(page, 'Rake the leaves.')
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await sayMeanwhile(panel, 'Name a boat.')
  await sayMeanwhile(panel, 'Name a lake.')
  const was = await panel.getAttribute('data-session-id')
  const waiting = panel.locator(QUEUED, { hasText: 'Name a boat.' }).first()
  await waiting.hover()
  await waiting.getByRole('button', { name: 'Edit' }).click()
  const editor = panel.locator('.session-msg-edit textarea')
  await expect(editor).toBeFocused()
  await editor.press('End')
  await page.keyboard.type(' And paint', { delay: 20 })
  await shot(page, 'edit-1-before')
  // The new session opens under the person's hands.
  await fs.rm(holdFile, { force: true })
  await expect.poll(() => panel.getAttribute('data-session-id'), { timeout: 60_000 }).not.toBe(was)
  await expect(editor).toHaveValue('Name a boat. And paint', { timeout: 15_000 })
  await expect(editor).toBeFocused()
  await page.keyboard.type(' it green.', { delay: 20 })
  await expect(editor).toHaveValue('Name a boat. And paint it green.')
  await expect(box(panel)).toHaveValue('')
  // The other one went meanwhile, and was answered; this one was not.
  const answers = panel.locator('.session-history .session-msg-assistant')
  await expect(answers.filter({ hasText: 'Name a lake.' }).first()).toBeVisible({ timeout: 30_000 })
  await expect(answers.filter({ hasText: 'Name a boat.' })).toHaveCount(0)
  await shot(page, 'edit-2-in-the-new-session')
  await editor.press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(answers.filter({ hasText: 'Name a boat. And paint it green.' }).first()).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.session-msg-user').filter({ hasText: 'Name a boat.' })).toHaveCount(1)
  await expect(box(panel)).toHaveValue('')
  await shot(page, 'edit-3-saved')
})

test('a waiting message left with changed words waits through a reload: its editor opens on them again, and Cancel lets it go as it was', async ({ page }) => {
  const panel = await answeredTask(page, 'Rake the leaves.')
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await sayMeanwhile(panel, 'Name a boat.')
  await sayMeanwhile(panel, 'Name a lake.')
  const was = await panel.getAttribute('data-session-id')
  const waiting = panel.locator(QUEUED, { hasText: 'Name a boat.' }).first()
  await waiting.hover()
  await waiting.getByRole('button', { name: 'Edit' }).click()
  const editor = panel.locator('.session-msg-edit textarea')
  await expect(editor).toBeFocused()
  await editor.press('End')
  await page.keyboard.type(' And paint it green.', { delay: 20 })
  await expect(editor).toHaveValue('Name a boat. And paint it green.')
  await page.reload()
  await expect(editor).toHaveValue('Name a boat. And paint it green.', { timeout: 30_000 })
  await fs.rm(holdFile, { force: true })
  await expect.poll(() => panel.getAttribute('data-session-id'), { timeout: 60_000 }).not.toBe(was)
  const answers = panel.locator('.session-history .session-msg-assistant')
  await expect(answers.filter({ hasText: 'Name a lake.' }).first()).toBeVisible({ timeout: 30_000 })
  await expect(answers.filter({ hasText: 'Name a boat.' })).toHaveCount(0)
  await expect(editor).toHaveValue('Name a boat. And paint it green.')
  await shot(page, 'edit-4-after-a-reload')
  await panel.locator('.session-msg-edit').getByRole('button', { name: 'Cancel' }).click()
  await expect(editor).toHaveCount(0)
  await expect(answers.filter({ hasText: 'Name a boat.' }).first()).toBeVisible({ timeout: 30_000 })
  await expect(answers.filter({ hasText: 'paint it green' })).toHaveCount(0)
})

test('nothing was sent to the first pick: the second takes its place, with one Cancel, and the task never goes through it', async ({ page }) => {
  const panel = await answeredTask(page, 'Oil the gate.')
  await fs.writeFile(holdFile, '')
  await pick(page, panel, 'codex')
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await pick(page, panel, 'opencode')
  await expect(line(panel)).toContainText('OpenCode goes on from it', { timeout: 30_000 })
  await expect(line(panel)).not.toContainText('Codex')
  await expect(line(panel).getByRole('button', { name: /^Cancel/ })).toHaveCount(1)
  await shot(page, 'mind-1-one-cancel')
  await fs.rm(holdFile, { force: true })
  await expect(panel.getByTestId('session-switch-ready')).toBeVisible({ timeout: 60_000 })
  await expect(panel.locator('.session-history')).toContainText('OpenCode')
  await expect(panel.locator('.session-history')).not.toContainText('Codex')
  await shot(page, 'mind-2-done')
})

for (const at of ['left', 'right'] as const) {
  test(`two transfers of the ${at} task while its reader is further up: both tasks keep their columns`, async ({ page }) => {
    const long = Array.from({ length: 90 }, (_, i) => `Row ${i + 1} of the ${at} list.`).join('\n')
    await answeredTask(page, `The ${at} neighbour.`)
    const made = await answeredTask(page, `The ${at} mover.`)
    await box(made).fill(long)
    await box(made).press('Enter')
    await expect(made.locator('.session-history .session-msg-assistant').filter({ hasText: 'Row 90' }).first()).toBeVisible({ timeout: 30_000 })
    if (at === 'right') {
      // The neighbour opened again comes to the left.
      await page.locator(REAL_PANEL).nth(1).getByRole('button', { name: 'Close session panel' }).first().click()
      await expect(page.locator('.main-page-session-column')).toHaveCount(1)
      await inList(page, 'The right neighbour.').click()
    }
    await expect(page.locator('.main-page-session-column')).toHaveCount(2)
    const order = await columnTitles(page)
    const panel = page.locator(REAL_PANEL).nth(at === 'left' ? 0 : 1)
    await expect(panel.locator('.session-history')).toContainText('Row 90')
    await readUp(page, panel)
    let dialog = await openTransfer(page, panel, 'opencode', true)
    await dialog.getByTestId('xfer-submit').click()
    await expect(line(panel)).toHaveAttribute('data-state', 'ready', { timeout: 60_000 })
    await expect(line(panel)).toContainText('OpenCode has taken this task over.')
    await expect(dialog).toHaveCount(0)
    expect(await columnTitles(page)).toEqual(order)
    await shot(page, `columns-${at}-1-held`)
    dialog = await openTransfer(page, panel, 'claude')
    await dialog.getByTestId('xfer-submit').click()
    await expect(dialog).toHaveCount(0, { timeout: 30_000 })
    // Back on the session this very panel shows: nothing to go on to, and nothing to say.
    await expect(line(panel)).toHaveCount(0, { timeout: 60_000 })
    expect(await columnTitles(page)).toEqual(order)
    await shot(page, `columns-${at}-2-back`)
    dialog = await openTransfer(page, panel, 'codex', true)
    await dialog.getByTestId('xfer-submit').click()
    await expect(line(panel)).toContainText('Codex has taken this task over.', { timeout: 60_000 })
    // The task clicked in the list while its column waits for the reader: it goes on there, in the same place.
    await inList(page, `The ${at} mover.`).click()
    await expect(line(panel)).toHaveCount(0, { timeout: 30_000 })
    await expect(panel.locator('.session-history')).toContainText('Claude session', { timeout: 30_000 })
    expect(await columnTitles(page)).toEqual(order)
    await shot(page, `columns-${at}-3-clicked`)
  })
}

test('Walnut goes away after it took a transfer: no window comes back over the edit being typed, and the line says how it ended', async ({ page }) => {
  const panel = await answeredTask(page, 'Trim the hedge.')
  await fs.writeFile(holdFile, '')
  const dialog = await openTransfer(page, panel, 'codex')
  // What a restart leaves: no answer for a while, then a server that never heard of this transfer.
  let asked = 0
  await page.route('**/api/v1/transfers/**', (route) => (++asked <= 2 ? route.abort()
    : route.fulfill({ status: 404, json: { error: 'No such transfer on this server', code: 'transfer_not_found' } })))
  await dialog.getByTestId('xfer-submit').click()
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  await expect(line(panel)).toContainText('Writing a summary', { timeout: 30_000 })
  await sayMeanwhile(panel, 'Name a boat.')
  const waiting = panel.locator(QUEUED, { hasText: 'Name a boat.' }).first()
  // One short text says it waits.
  await expect(waiting.locator('..').locator('.thread-queue-note')).toHaveCount(0)
  await expect(waiting.locator('..').getByText('Queued', { exact: true })).toBeVisible()
  await shot(page, 'away-1-waits')
  await waiting.hover()
  await waiting.getByRole('button', { name: 'Edit' }).click()
  const editor = panel.locator('.session-msg-edit textarea')
  await expect(editor).toBeFocused()
  await editor.press('End')
  let typed = 'Name a boat.'
  // Typed through the whole of it.
  while (asked < 3) { await page.keyboard.type(' and', { delay: 60 }); typed += ' and' }
  await page.keyboard.type(' paint it green, with a white rail along the side and a name that reads well from the quay.')
  typed += ' paint it green, with a white rail along the side and a name that reads well from the quay.'
  await expect(editor).toHaveValue(typed)
  await expect(dialog).toHaveCount(0)
  // As tall as its words (here under its limit of a dozen lines).
  expect(await editor.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
  await expect(line(panel)).toContainText('Writing a summary')
  await shot(page, 'away-2-typing')
  // The switch ends while the person types on: the line has nothing to cancel from then on.
  await fs.rm(holdFile, { force: true })
  const was = await panel.getAttribute('data-session-id')
  const offered = await page.evaluateHandle(() => {
    const seen: string[] = []
    const t = setInterval(() => { const el = document.querySelector('[data-testid="engine-switch-line"]'); const now = el ? `${el.getAttribute('data-state')}:${!!el.querySelector('button')}` : ''; if (seen.at(-1) !== now) seen.push(now) }, 50)
    return { seen, stop: () => clearInterval(t) }
  })
  for (let i = 0; i < 40 && await panel.getAttribute('data-session-id') === was; i++) { await page.keyboard.type(' so', { delay: 60 }); typed += ' so' }
  await expect.poll(() => panel.getAttribute('data-session-id'), { timeout: 60_000 }).not.toBe(was)
  await expect(editor).toHaveValue(typed, { timeout: 15_000 })
  const seen = await offered.evaluate((o) => { o.stop(); return o.seen })
  expect(seen.join(' ')).toContain('switching:false')
  await expect(dialog).toHaveCount(0)
  await shot(page, 'away-3-moved')
})

test('the Transfer window says it stops the running answer, and an earlier session says where its words go', async ({ page }) => {
  const panel = await answeredTask(page, 'Paint the sign.')
  await box(panel).fill('slow:60000 Say a long poem.')
  await box(panel).press('Enter')
  const dialog = await openTransfer(page, panel, 'codex')
  await expect(dialog.getByTestId('xfer-stops')).toHaveText('Transfer stops the running turn.', { timeout: 20_000 })
  await shot(page, 'window-1-stops')
  await dialog.getByTestId('xfer-submit').click()
  await expect(panel.locator('.session-history')).toContainText('Claude session', { timeout: 60_000 })
  const part = panel.getByTestId('task-earlier-session').first()
  await part.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator('.main-page-session-column')).toHaveCount(2)
  const earlier = page.locator('[data-testid="engine-switch-line"][data-state="earlier"]')
  await expect(earlier).toHaveText('Earlier session. What you send goes to the current one, Codex.')
  await shot(page, 'earlier-1-open')
})
