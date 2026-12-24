/**
 * Working through many sessions from the keyboard (web/src/pages/useHomeKeyboard.ts and
 * web/src/undo/): mod+1..9 and mod+shift+[ / ] move the caret between the columns, mod+i puts
 * it in the current one, holding the modifier shows each column's number, mod+shift+D
 * completes the current task and moves the caret on to the next one that needs the person (its
 * column when it is already on the strip, else its row in the list: a completion never opens a
 * column, advance-after-complete.ts), and every
 * complete, snooze, pin and delete has an Undo for 5 seconds on mod+z, and on a toast when it takes
 * its task out of sight (a complete, a snooze, a delete; a pin shows where it was made, so no toast).
 *
 * The page runs as the Mac app does (a Mac platform and the app's message handlers), so the
 * keys are the app's: Cmd for everything. One test runs as a browser elsewhere (Alt).
 * Real UI throughout: the fixture's long-transcript columns, the real toasts, the real server.
 */
import { test, expect, request, type Page, type Request as SentRequest, type Route } from '@playwright/test'
import { homeColumns, loadHome, presetPanelMode, seedColumns, setPanelMode } from './draft-helpers'
import { isolateUiPrefs, showEverything } from './todo-panel-helpers'
import { presetPanelDesign } from './status-section-helpers'
import { holdPanelCountLock } from './panel-count-lock'
import { watchColumnFades } from './column-fade-watch'
import { BOTTOM_LEFT, stackPlace } from './corner-stack-place'
import { pausePageClock, reloadAwayFor } from './page-clock'
import { MIN_REVIVE_LEFT_MS, RETURN_WITHIN_MS } from '../../../web/src/undo/undo-persist'
import { UNDO_WINDOW_MS } from '../../../web/src/undo/undo-stack'

const KEYS = ['a', 'b', 'c', 'd', 'e'] as const
type Key = (typeof KEYS)[number]
const SID = (k: Key) => `pw-kbd-${k}-session`
const TID = (k: Key) => `pw-task-kbd-${k}`
const TITLE = (k: Key) => `Keyboard fixture ${k.toUpperCase()}`
const SHOTS = process.env.KBD_SHOTS ?? '/tmp/keyboard-triage'
/** Wall time each reloadAwayFor keeps the new page back: set it to prove a slow reload costs nothing. */
const SLOW_RELOAD_MS = Number(process.env.KBD_SLOW_RELOAD_MS ?? 0)

test.describe.configure({ mode: 'default' })
// A proof run's held reloads (KBD_SLOW_RELOAD_MS, at most two a test) come on top; 0 in every other run.
test.setTimeout(180_000 + 2 * SLOW_RELOAD_MS)
holdPanelCountLock('test')

const col = (page: Page, k: Key) => page.locator(`.main-page-session-column[data-column-id="${SID(k)}"]`)
const composer = (page: Page, k: Key) => col(page, k).locator('textarea.chat-input-textarea').first()
const chip = (page: Page, k: Key) => page.locator(`.session-taskbar-chip[data-session-id="${SID(k)}"]`)
const toast = (page: Page, title: string) => page.locator('.notification-toast', { has: page.locator('.notification-toast-title', { hasText: title }) })

async function asMacApp(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel', configurable: true })
    // Chromium's userAgentData names the runner's own system and is read first (isMacPlatform).
    if ('userAgentData' in Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'macOS', mobile: false, brands: [] }), configurable: true })
    }
    const w = window as unknown as { webkit?: { messageHandlers?: Record<string, unknown> } }
    const handlers = { walnutChrome: { postMessage: () => {} } }
    try { Object.defineProperty(window, 'webkit', { value: { messageHandlers: handlers }, configurable: true }) } catch {
      if (w.webkit) w.webkit.messageHandlers = { ...(w.webkit.messageHandlers ?? {}), ...handlers }
    }
  })
}

/**
 * The Undo window is 5 s of wall clock. A test that reads what the toast says, where it sits and
 * where the columns went before it presses Undo spends longer than that on a loaded runner: the
 * toast was gone when it was read, and Cmd+Z found nothing left to take back (2026-11-13, CI
 * shard 6 and clouddev at 4 CPUs). openColumns stretches the window for its tests; a test about
 * the window's end (the Undo gone, a delete refused when it ends) keeps the real one
 * (`{ undoWindow: 'real' }`).
 */
async function stretchUndoWindow(page: Page) {
  await page.addInitScript(() => {
    const original = window.setTimeout.bind(window)
    window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      original(fn, delay === 5000 ? 120_000 : delay, ...args)) as typeof window.setTimeout
  })
}

async function phase(page: Page, k: Key): Promise<string | undefined> {
  const res = await page.request.get(`/api/tasks/${TID(k)}`)
  if (!res.ok()) return undefined
  return ((await res.json()) as { task?: { phase?: string } }).task?.phase
}
async function setPhases(page: Page, phases: Partial<Record<Key, string>>, order: Key[]) {
  // One after another, a beat apart: the Needs you queue is newest activity first.
  for (const k of order) {
    if (!phases[k]) continue
    await page.request.patch(`/api/tasks/${TID(k)}`, { data: { phase: phases[k] } })
    await page.waitForTimeout(40)
  }
}
async function resetTasks(page: Page) {
  for (const k of KEYS) {
    await page.request.patch(`/api/tasks/${TID(k)}`, { data: { phase: 'IN_PROGRESS', start_date: '' } }).catch(() => {})
  }
}
async function caretColumn(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el.tagName !== 'TEXTAREA') return null
    return el.closest('.main-page-session-column')?.getAttribute('data-column-id') ?? null
  })
}
/** The strip's column ids, left to right. */
// On screen, left to right: a column keeps its place in the document when it changes sides (sessionColumns.ts columnDomOrder).
const stripIds = (page: Page) => homeColumns(page).evaluateAll((els) => els.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((el) => el.getAttribute('data-column-id')))
/** The task row in the list that holds the caret (a row, not a box in a column), if any. */
async function caretRow(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el.closest('.main-page-session-column')) return null
    return el.closest('[data-task-id]')?.getAttribute('data-task-id') ?? null
  })
}
async function openColumns(page: Page, keys: Key[], opts: { undoWindow?: 'real' } = {}) {
  if (opts.undoWindow !== 'real') await stretchUndoWindow(page)
  await presetPanelMode(page, '3')
  await seedColumns(page, keys.map(SID))
  await loadHome(page)
  await expect(homeColumns(page)).toHaveCount(keys.length, { timeout: 30_000 })
  for (const k of keys) await expect(col(page, k).getByText(`kbd ${k} answer 45`)).toBeVisible({ timeout: 30_000 })
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.addInitScript(() => {
    try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* off */ }
  })
})
// A fixture task a test deleted stays held while the page is open (its Undo) and on the server
// for its window after: a test that failed inside that window would leave it to be deleted, and
// every later test of the file found no such task (2026-11-13, clouddev at 4 CPUs: from the
// delete test on, ten tests failed on a missing row). The hold is taken back before the page goes.
test.afterEach(async ({ page }) => {
  await page.request.post('/api/tasks/batch/delete/cancel', { data: { task_ids: KEYS.map(TID) } }).catch(() => {})
  await resetTasks(page)
})

test('Cmd+1..3 and Cmd+Shift+[ ] move the caret between columns; Cmd+I puts it back in the current one', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b', 'c'])

  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+3')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))

  // Next and previous wrap around the strip.
  await page.keyboard.press('Meta+Shift+BracketLeft')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await page.keyboard.press('Meta+Shift+BracketRight')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.press('Meta+Shift+BracketRight')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))

  // A number past the strip does nothing; 9 is the last column.
  await page.keyboard.press('Meta+7')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+9')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  // The column the keys act on wears the accent line (is-current); there is one.
  await expect(col(page, 'c')).toHaveClass(/\bis-current\b/)
  await expect(page.locator('.main-page-session-column.is-current')).toHaveCount(1)
  // A click right after a jump is where the person is: the mark (and the keys) follow it.
  await page.keyboard.press('Meta+2')
  await col(page, 'a').getByText('kbd a answer 44').click()
  await expect(col(page, 'a')).toHaveClass(/\bis-current\b/)
  await expect(page.locator('.main-page-session-column.is-current')).toHaveCount(1)
  // A press in the task panel leaves every column: no mark (the keys act on the list's task).
  // (An empty spot under the list: a row would open its own session's column.)
  await page.mouse.click(200, 860)
  await expect(page.locator('.main-page-session-column.is-current')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+9')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))

  // Keys pressed faster than the caret moves stack up: two quick "next" go two columns on.
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.press('Meta+Shift+BracketRight')
  await page.keyboard.press('Meta+Shift+BracketRight')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await page.keyboard.press('Meta+Shift+BracketRight')
  await page.keyboard.press('Meta+Shift+BracketRight')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  // What is typed right after a jump lands in the column jumped to.
  await page.keyboard.press('Meta+1')
  await page.keyboard.type('xyz')
  await expect(composer(page, 'a')).toHaveValue('xyz')
  await expect(composer(page, 'b')).toHaveValue('')
  await composer(page, 'a').fill('')
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))

  // Reading a transcript focuses nothing; Cmd+I takes the caret into that column's composer.
  await col(page, 'c').getByText('kbd c answer 44').click()
  await expect.poll(() => caretColumn(page)).toBe(null)
  await page.keyboard.press('Meta+i')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))

  // Typing in the composer is untouched by all of it.
  await page.keyboard.type('still mine')
  await expect(composer(page, 'c')).toHaveValue('still mine')
  await composer(page, 'c').fill('')
})

test('jumping away and back keeps the caret where the person left it in the box', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b'])
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.type('hello world')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.type('Z')
  await expect(composer(page, 'a')).toHaveValue('hello worZld')
  await composer(page, 'a').fill('')
})

test('holding Cmd shows each column its number', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b', 'c'])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.down('Meta')
  const badges = page.locator('.session-jump-badge')
  await expect(badges).toHaveCount(3, { timeout: 3_000 })
  await expect(col(page, 'a').locator('.session-jump-badge')).toHaveText('\u23181')
  await expect(col(page, 'c').locator('.session-jump-badge kbd').first()).toHaveText('\u23183')
  // The last column is also Cmd+9's.
  await expect(col(page, 'c').locator('.session-jump-badge-last')).toHaveText('\u23189')
  await expect(page.locator('.session-jump-badge-last')).toHaveCount(1)
  // Just under the header, over none of the header's buttons.
  for (const k of ['a', 'b', 'c'] as const) {
    const badge = (await col(page, k).locator('.session-jump-badge').boundingBox())!
    const header = (await col(page, k).locator('.session-panel-header').first().boundingBox())!
    expect(badge.y, `${k} badge`).toBeGreaterThanOrEqual(header.y + header.height)
    expect(badge.y, `${k} badge`).toBeLessThan(header.y + header.height + 20)
    const buttons = await col(page, k).locator('.session-panel-header button:visible').evaluateAll((els) =>
      els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, name: el.getAttribute('aria-label') ?? el.textContent ?? '' } }))
    for (const b of buttons.filter((b) => b.w > 0 && b.h > 0)) {
      const overlaps = badge.x < b.x + b.w && b.x < badge.x + badge.width && badge.y < b.y + b.h && b.y < badge.y + badge.height
      expect(overlaps, `${k} badge over the "${b.name}" button`).toBe(false)
    }
  }
  await page.screenshot({ path: `${SHOTS}/jump-badges.png`, clip: { x: 300, y: 0, width: 1300, height: 220 } })
  // Cmd still held: hop 2 then 3 while reading the numbers; they stay up the whole time.
  await page.keyboard.press('2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await expect(badges).toHaveCount(3)
  await page.keyboard.press('3')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await expect(badges).toHaveCount(3)
  await page.keyboard.up('Meta')
  await expect(badges).toHaveCount(0)
})

test('? and Cmd+/ open the shortcuts sheet; ? typed in a text box is just a character', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a'])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Shift+Slash')
  const sheet = page.locator('.shortcuts-help[role="dialog"]')
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('[data-shortcut="session.jump"] kbd').first()).toHaveText('\u2318')
  await expect(sheet.locator('[data-shortcut="task.completeNext"]')).toContainText('Complete the current task')
  await expect(sheet.locator('.shortcuts-help-note')).toHaveCount(0)
  await sheet.screenshot({ path: `${SHOTS}/shortcuts-sheet.png` })
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  // Cmd+/ from the page itself (nothing focused) opens it too, and again closes it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+Slash')
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Meta+Slash')
  await expect(sheet).toHaveCount(0)
  await expect(page.locator('.todo-search-bar input:focus')).toHaveCount(0)

  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.type('why?')
  await expect(composer(page, 'a')).toHaveValue('why?')
  await expect(sheet).toHaveCount(0)
  await page.keyboard.press('Meta+Slash')
  await expect(sheet).toBeVisible()
  await sheet.locator('.shortcuts-help-close').click()
  await expect(sheet).toHaveCount(0)
  await composer(page, 'a').fill('')
})

test('Cmd+Shift+D completes the task and closes its column, opens no other, puts the caret on the next task\'s row, and Cmd+Z takes it back', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // Queue, newest first: A, B, C (D, E stay in progress). C has no column.
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION', a: 'NEED_ACTION' }, ['c', 'b', 'a'])
  await openColumns(page, ['a', 'b'])
  await showEverything(page)

  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+Shift+D')

  await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
  // B is gone and nothing takes its place (the user, 2026-11-24: "it shoud be gone rigth why
  // another task in middel appear"): C's column does not open, the strip is one shorter.
  await expect.poll(() => stripIds(page)).toEqual([SID('a')])
  // The keys go on from C's row in the list, which the list selects.
  await expect.poll(() => caretRow(page), { timeout: 10_000 }).toBe(TID('c'))
  await expect(page.locator('.task-focused')).toContainText(TITLE('c'))
  await expect(col(page, 'c')).toHaveCount(0)
  const done = toast(page, 'Task completed')
  await expect(done).toContainText(TITLE('b'))
  await expect(done).toContainText(`Next: ${TITLE('c')}`)
  // The Undo's line names its task.
  await expect(done.locator('.notification-toast-body')).toBeVisible()
  await expect(done.locator('.notification-toast-kbd')).toHaveText('\u2318Z')
  await expect.poll(() => phase(page, 'b')).toBe('COMPLETE')
  // The Undo sits in the one notice stack at the bottom left, beside the rail, floating over the
  // page: nothing reserves room for it, so its corner may lie over the first column's composer
  // edge (at 1600x900 a few pixels of it do).
  await expect.poll(() => stackPlace(page)).toBe(BOTTOM_LEFT)
  const box = (await done.boundingBox())!
  const rail = (await page.locator('.app-shell > .sidebar').boundingBox())!
  expect(Math.round(box.x - (rail.x + rail.width)), 'the Undo sits 16px right of the rail').toBe(16)
  expect(box.y + box.height, 'the Undo sits at the bottom').toBeGreaterThan(page.viewportSize()!.height / 2)
  await page.screenshot({ path: `${SHOTS}/complete-next.png` })
  // A completed column was closed, not minimized: it never becomes a taskbar chip.
  await expect(chip(page, 'b')).toHaveCount(0)
  expect(await stripIds(page)).toEqual([SID('a')])

  // The caret sits on C's row, in no text box: Cmd+Z is the task undo there.
  await page.keyboard.press('Meta+z')
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
  await expect(done).toHaveCount(0)
  await expect.poll(() => phase(page, 'b')).toBe('NEED_ACTION')
  // The column is back where it was, and nothing else came or went with it.
  await expect.poll(() => stripIds(page)).toEqual([SID('a'), SID('b')])
  await expect(col(page, 'c')).toHaveCount(0)
  await expect(chip(page, 'c')).toHaveCount(0)
  await expect(chip(page, 'b')).toHaveCount(0)
})

test('completing from the column header goes on too, and the Undo is gone after 5 seconds', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { b: 'NEED_ACTION', a: 'NEED_ACTION' }, ['b', 'a'])
  await openColumns(page, ['a', 'b'], { undoWindow: 'real' })

  await col(page, 'a').locator('.task-quick-phase-btn').click()
  await expect(col(page, 'a')).toHaveCount(0, { timeout: 15_000 })
  // B was open already: it keeps its place and takes the caret.
  await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('b'))
  await expect.poll(() => stripIds(page)).toEqual([SID('b')])
  const done = toast(page, 'Task completed')
  await expect(done).toContainText(`Next: ${TITLE('b')}`)
  await expect(done.locator('.notification-toast-timer-bar')).toHaveCount(1)

  await expect(done).toHaveCount(0, { timeout: 7_000 })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  await expect(col(page, 'a')).toHaveCount(0)
  expect(await phase(page, 'a')).toBe('COMPLETE')
})

test('completing a task that was not under Needs you closes its column, and the toast Undo brings it back', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // D is in progress, not under Needs you; whatever the fixture has under Needs you is next,
  // and none of it opens: the caret goes to its row, the strip is left empty.
  await openColumns(page, ['d'])
  await page.keyboard.press('Meta+1')
  await page.keyboard.press('Meta+Shift+D')
  await expect(col(page, 'd')).toHaveCount(0, { timeout: 15_000 })
  const done = toast(page, 'Task completed')
  await expect(done).toContainText(TITLE('d'))
  await expect.poll(() => phase(page, 'd')).toBe('COMPLETE')
  await page.waitForTimeout(1_000)
  await expect(homeColumns(page)).toHaveCount(0)
  await done.locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await expect(col(page, 'd')).toHaveCount(1, { timeout: 15_000 })
  await expect.poll(() => phase(page, 'd')).toBe('IN_PROGRESS')
  // The strip is as it was: D alone.
  await expect.poll(() => stripIds(page)).toEqual([SID('d')])
})

test('Cmd+Shift+D in a column with no task says so and changes nothing', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a'])
  // A draft column has no task.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(homeColumns(page)).toHaveCount(2, { timeout: 15_000 })
  await page.keyboard.press('Meta+1')
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-draft-id]'))).toBe(true)
  await page.keyboard.press('Meta+Shift+D')
  await expect(toast(page, 'This column has no task to complete.')).toBeVisible()
  await expect(homeColumns(page)).toHaveCount(2)
  expect(await phase(page, 'a')).toBe('IN_PROGRESS')
})

async function taskRow(page: Page, k: Key): Promise<{ pinned?: boolean; start_date?: string; focus_tier?: string }> {
  const res = await page.request.get(`/api/tasks/${TID(k)}`)
  return ((await res.json()) as { task: { pinned?: boolean; start_date?: string; focus_tier?: string } }).task
}
async function columnKebab(page: Page, k: Key, row: string) {
  await col(page, k).locator('.session-panel-header .task-kebab-btn').click()
  const menu = page.locator('.task-kebab-menu')
  await expect(menu).toBeVisible()
  await menu.getByText(row, { exact: true }).click()
}

test('pin to a group takes one Undo on Cmd+Z with no toast; a snooze has its Undo on the toast and on Cmd+Z', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await page.request.delete(`/api/focus/tasks/${TID('d')}`).catch(() => {})
  await openColumns(page, ['d'])

  // Pin to Focus is a pin and then a group: no toast (the pin shows where it was made, the UI
  // standard's toast rule), and one Cmd+Z unpins.
  await columnKebab(page, 'd', 'Pin to')
  await page.getByTestId('kebab-pin-focus').click()
  await expect.poll(async () => (await taskRow(page, 'd')).pinned).toBe(true)
  await expect(page.locator('.notification-toast', { hasText: 'Pinned' })).toHaveCount(0)
  // A menu open over the page owns the key: nothing is undone behind it.
  await col(page, 'd').locator('.session-panel-header .task-kebab-btn').click()
  await expect(page.locator('.task-kebab-menu')).toBeVisible()
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(500)
  expect((await taskRow(page, 'd')).pinned).toBe(true)
  await page.keyboard.press('Escape')
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await expect.poll(async () => (await taskRow(page, 'd')).pinned ?? false).toBe(false)
  // What came back is on screen: no "Undone" line (its redo is Cmd+Shift+Z).
  await expect(toast(page, 'Undone')).toHaveCount(0)

  // Pinned to Focus, then moved to Satellite: the Undo of the move puts it back in Focus, pinned.
  await columnKebab(page, 'd', 'Pin to')
  await page.getByTestId('kebab-pin-focus').click()
  await expect.poll(async () => (await taskRow(page, 'd')).focus_tier).toBe('focus')
  await page.waitForTimeout(2_000)
  await columnKebab(page, 'd', 'Pin to')
  await page.getByTestId('kebab-pin-satellite').click()
  await expect(toast(page, 'Moved to Satellite')).toHaveCount(0)
  // Satellite is the default group: stored as no focus_tier on a pinned task.
  await expect.poll(async () => { const t = await taskRow(page, 'd'); return t.pinned ? (t.focus_tier ?? 'satellite') : 'unpinned' }).toBe('satellite')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await expect.poll(async () => (await taskRow(page, 'd')).focus_tier).toBe('focus')
  expect((await taskRow(page, 'd')).pinned).toBe(true)
  await page.request.delete(`/api/focus/tasks/${TID('d')}`).catch(() => {})
  await expect.poll(async () => (await taskRow(page, 'd')).pinned ?? false).toBe(false)

  // Snoozed, a task under Needs you leaves it at once, and its Undo brings it back at once
  // (not after the server's next status pass).
  await page.request.patch(`/api/tasks/${TID('d')}`, { data: { phase: 'NEED_ACTION' } })
  // The Flat layout, where Needs you is a section with its count (this page's prefs only).
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'status')
  await loadHome(page)
  const needsCount = page.getByTestId('status-section-needs-count')
  await expect.poll(async () => (await taskRow(page, 'd')) && (await needsCount.textContent()) !== null).toBe(true)
  await page.waitForTimeout(2_500)
  const needsBefore = Number((await needsCount.textContent())?.replace('+', ''))
  await columnKebab(page, 'd', 'Snooze until')
  await page.locator('.dp-pill', { hasText: '2h' }).first().click()
  await expect.poll(async () => Number((await needsCount.textContent())?.replace('+', '')), { timeout: 600, intervals: [50] }).toBe(needsBefore - 1)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await expect.poll(async () => Number((await needsCount.textContent())?.replace('+', '')), { timeout: 600, intervals: [50] }).toBe(needsBefore)
  await expect.poll(async () => (await taskRow(page, 'd')).start_date ?? '').toBe('')
  // And it stays back: the server's later pass does not flick it to Waiting and back.
  for (let i = 0; i < 10; i++) {
    expect(Number((await needsCount.textContent())?.replace('+', ''))).toBe(needsBefore)
    await page.waitForTimeout(250)
  }
  await page.request.patch(`/api/tasks/${TID('d')}`, { data: { phase: 'IN_PROGRESS' } })

  // Snooze for 2 hours, then the toast's Undo clears it again.
  await columnKebab(page, 'd', 'Snooze until')
  await page.locator('.dp-pill', { hasText: '2h' }).first().click()
  const snoozed = page.locator('.notification-toast', { has: page.locator('.notification-toast-title', { hasText: /^Snoozed until / }) })
  await expect(snoozed).toBeVisible()
  await expect.poll(async () => (await taskRow(page, 'd')).start_date ?? '').not.toBe('')
  await page.screenshot({ path: `${SHOTS}/snooze-toast.png` })
  await snoozed.locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await expect.poll(async () => (await taskRow(page, 'd')).start_date ?? '').toBe('')
})

/** The task list's own row for a title (not the project group around it). A row under Needs
 *  you is named with its status first ("Needs your action Mark complete ..."). */
const taskListRow = (page: Page, title: string) =>
  // Titles here are letters, digits, spaces and dashes: safe in a pattern as they are.
  page.getByRole('button', { name: new RegExp(`^(?:Needs your action )?Mark complete ${title}`) })

test('complete and delete from the task details popup each get an Undo, and the delete asks no confirm', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  const title = `Details undo ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const id = ((await (await page.request.post('/api/tasks', { data: { title, project: 'Walnut', source: 'local', pinned: false } })).json()) as { task: { id: string } }).task.id
  const phaseOf = async () => ((await (await page.request.get(`/api/tasks/${id}`)).json()) as { task: { phase: string } }).task.phase
  try {
    await loadHome(page)
    await showEverything(page)
    const row = taskListRow(page, title)
    const openDetails = async () => {
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.hover()
      await row.getByRole('button', { name: 'More actions' }).click({ timeout: 15_000 })
      await page.locator('.task-kebab-menu:visible').getByText('Task details', { exact: true }).click()
      const modal = page.locator('.task-detail-modal')
      await expect(modal).toBeVisible()
      return modal
    }

    // Complete: the toast and Cmd+Z, as from any other place.
    let modal = await openDetails()
    await modal.getByTestId('task-detail-complete').click()
    await expect.poll(phaseOf).toBe('COMPLETE')
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(toast(page, 'Task completed')).toContainText(title)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Meta+z')
    await expect.poll(phaseOf).not.toBe('COMPLETE')

    // Delete: no "cannot be undone" confirm; held, with an Undo that keeps the task.
    await page.waitForTimeout(2_500)
    modal = await openDetails()
    await modal.getByTestId('task-detail-delete').click()
    await expect(page.getByText('This cannot be undone.')).toHaveCount(0)
    await expect(modal).toHaveCount(0)
    const gone = toast(page, 'Task deleted')
    await expect(gone).toContainText(title)
    await gone.locator('.notification-toast-action', { hasText: 'Undo' }).click()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(6_000)
    expect((await page.request.get(`/api/tasks/${id}`)).ok()).toBe(true)
  } finally {
    await page.request.delete(`/api/tasks/${id}?force=true`).catch(() => {})
  }
})

test('delete waits out its Undo: nothing reaches the server until the 5 seconds end', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // A task of this test's own (it really goes at the end), in the task list.
  const title = `Delete me ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const created = await page.request.post('/api/tasks', { data: { title, project: 'Walnut', source: 'local', pinned: false } })
  const id = ((await created.json()) as { task: { id: string } }).task.id
  const exists = async () => (await page.request.get(`/api/tasks/${id}`)).ok()
  const deletes: string[] = []
  page.on('request', (r) => { if (r.method() === 'DELETE' && r.url().includes(`/api/tasks/${id}`)) deletes.push(r.url()) })
  await loadHome(page)
  await showEverything(page)
  const row = taskListRow(page, title)

  const deleteFromMenu = async () => {
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.hover()
    await row.getByRole('button', { name: 'More actions' }).click({ timeout: 15_000 })
    const menu = page.locator('.task-kebab-menu')
    await expect(menu).toBeVisible()
    await menu.locator('.task-kebab-item-danger', { hasText: 'Delete' }).click()
    await expect(row).toHaveCount(0)
  }

  // Undo from the toast: the row comes back, nothing was sent.
  await deleteFromMenu()
  const gone = toast(page, 'Task deleted')
  await expect(gone).toContainText(title)
  await page.screenshot({ path: `${SHOTS}/delete-undo-toast.png` })
  await gone.locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await expect(gone).toHaveCount(0)
  await expect(row).toBeVisible()
  await page.waitForTimeout(6_000)
  expect(deletes).toEqual([])
  expect(await exists()).toBe(true)

  // Undo with Cmd+Z (the caret is nowhere).
  await deleteFromMenu()
  await expect(gone).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await expect(gone).toHaveCount(0)
  await expect(row).toBeVisible()
  await page.waitForTimeout(6_000)
  expect(deletes).toEqual([])

  // Left alone, the delete goes out once, when the window ends.
  await deleteFromMenu()
  await expect(gone).toBeVisible()
  await page.waitForTimeout(2_000)
  expect(deletes).toEqual([])
  await expect.poll(() => deletes.length, { timeout: 10_000 }).toBe(1)
  await expect.poll(exists, { timeout: 10_000 }).toBe(false)
  await page.waitForTimeout(1_000)
  expect(deletes.length).toBe(1)
  await expect(row).toHaveCount(0)
})

/**
 * The server holds a delete on its own wall clock (the window plus the 30 s a reload may take,
 * from when the page hands it over), which a page clock cannot stop: on a slow runner it ran out
 * before the page was back (2026-12-14, clouddev at load 80 to 110: 38 to 59 s from the page going
 * to its first task list read, the hold deleted the task at 34 s). So the page's scheduled deletes
 * are answered at the route, and the spec hands each to the server once the page is back
 * (letGo): the server's hold starts then, as long as it always is. A delete sent at once (no
 * delay_ms) goes straight through.
 *
 * Each is read as the page sends it (the page's request event), never at the route. The going
 * page sends its hand-over in pagehide (keepalive), and the reload ends a request at this spec's
 * route, at times before the route's handler has run: the handler never sees it, and the server
 * never gets it (2026-12-15, clouddev: in 5 of 10 runs the hand-over reached neither the route's
 * handler nor the server, so the Undo cancelled nothing; the request event saw it in every run).
 */
async function holdScheduledDeletes(page: Page): Promise<{ letGo: () => Promise<void>; delays: number[] }> {
  /** Each scheduled delete the page sent, in the order it sent them. */
  const sent: Array<{ delay_ms: number; [k: string]: unknown }> = []
  const delays: number[] = []
  const scheduledIn = (r: SentRequest): { delay_ms: number; [k: string]: unknown } | null => {
    if (r.method() !== 'POST' || new URL(r.url()).pathname !== '/api/tasks/batch/delete') return null
    const body = r.postDataJSON() as { delay_ms?: unknown } | null
    return typeof body?.delay_ms === 'number' ? body as { delay_ms: number } : null
  }
  const note = (r: SentRequest) => {
    const body = scheduledIn(r)
    if (body) { sent.push(body); delays.push(body.delay_ms) }
  }
  const answer = async (route: Route) => {
    const body = scheduledIn(route.request())
    if (!body) return route.fallback()
    // As the server answers a schedule. A page already gone has nothing to answer.
    await route.fulfill({ status: 202, json: { scheduled: body.task_ids } }).catch(() => {})
  }
  page.on('request', note)
  await page.route('**/api/tasks/batch/delete', answer)
  return {
    delays,
    letGo: async () => {
      page.off('request', note)
      await page.unroute('**/api/tasks/batch/delete', answer)
      for (const body of sent.splice(0)) {
        const res = await page.request.post('/api/tasks/batch/delete', { data: body })
        expect(res.status(), 'the server takes the hold the page asked for').toBe(202)
      }
    },
  }
}

/** The page's own time now (its clock as the spec stands it). */
const pageNow = (page: Page) => page.evaluate(() => Date.now())

/** Run the page's standing clock 50 ms at a time until `ok` holds: the page's time moves only as the spec moves it. */
async function runPageUntil(page: Page, ok: () => Promise<boolean>, message: string): Promise<void> {
  await expect.poll(async () => {
    if (await ok()) return true
    await page.clock.runFor(50)
    return false
  }, { message, timeout: 20_000, intervals: [50] }).toBe(true)
}


test('a reload inside the window keeps a delete held: its Undo comes back, and left alone it goes at the end', async ({ page }) => {
  // The page's clock is the spec's from the first load: the reloads below are away AWAY_MS by
  // the page's clock however long they take on the runner (reloadAwayFor). On the runner's wall
  // clock a slow reload (32 and 57 s on clouddev, 2026-12-14) was past the 30 s a page may be away,
  // and past the server's hold too (holdScheduledDeletes).
  await page.clock.install()
  const AWAY_MS = 20_000
  await asMacApp(page)
  await resetTasks(page)
  const make = async (title: string) => ((await (await page.request.post('/api/tasks', { data: { title, project: 'Walnut', source: 'local', pinned: false } })).json()) as { task: { id: string } }).task.id
  const exists = async (id: string) => (await page.request.get(`/api/tasks/${id}`)).ok()
  const deleteRow = async (title: string) => {
    const row = taskListRow(page, title)
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.hover()
    await row.getByRole('button', { name: 'More actions' }).click({ timeout: 15_000 })
    const del = page.locator('.task-kebab-menu .task-kebab-item-danger', { hasText: 'Delete' })
    await expect(del).toBeVisible({ timeout: 15_000 })
    // The window starts standing still: a runner slow to look does not spend it before the reload.
    const at = await pausePageClock(page, { leadMs: 1 })
    await del.click()
    await expect(toast(page, 'Task deleted')).toBeVisible()
    return at
  }
  /** What the server is asked to hold, as the page goes: the window left, plus the 30 s a reload may take. */
  const expectHeldFor = async (delays: number[], deletedAt: number, leftAt: number) => {
    const left = deletedAt + UNDO_WINDOW_MS - leftAt
    expect(left, 'the Undo was still live when the page went').toBeGreaterThanOrEqual(MIN_REVIVE_LEFT_MS)
    await expect.poll(() => delays.at(-1), { message: 'the hold the going page hands over' }).toBe(left + RETURN_WITHIN_MS)
    for (const d of delays) expect(d).toBeGreaterThanOrEqual(left + RETURN_WITHIN_MS)
  }
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const kept = `Reload keep ${suffix}`
  const gone = `Reload gone ${suffix}`
  const keptId = await make(kept)
  const goneId = await make(gone)
  await loadHome(page)
  await showEverything(page)

  // Undo after the reload: nothing is deleted, the row is back.
  let holds = await holdScheduledDeletes(page)
  const keptAt = await deleteRow(kept)
  const first = await reloadAwayFor(page, AWAY_MS, { holdWallMs: SLOW_RELOAD_MS })
  // The toast comes back for the time it had left (about 5 s, the page's clock stands): take it back.
  const back = toast(page, 'Task deleted')
  await expect(back).toContainText(kept, { timeout: 10_000 })
  await expectHeldFor(holds.delays, keptAt, first.leftAt)
  await holds.letGo()
  // The server holds the delete for the page (about 34 s): the Undo has to take it back there.
  const cancelled = page.waitForResponse((r) => r.url().includes('/api/tasks/batch/delete/cancel'))
  await back.locator('.notification-toast-action', { hasText: 'Undo' }).click()
  expect(((await (await cancelled).json()) as { cancelled: string[] }).cancelled).toEqual([keptId])
  await page.clock.resume()
  await showEverything(page)
  await expect(taskListRow(page, kept)).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(6_000)
  expect(await exists(keptId)).toBe(true)

  // Left alone after the reload: it goes when its window ends, not at the reload.
  holds = await holdScheduledDeletes(page)
  const goneAt = await deleteRow(gone)
  const second = await reloadAwayFor(page, AWAY_MS, { holdWallMs: SLOW_RELOAD_MS })
  expect(await exists(goneId)).toBe(true)
  await expect(toast(page, 'Task deleted')).toContainText(gone, { timeout: 10_000 })
  await expectHeldFor(holds.delays, goneAt, second.leftAt)
  await holds.letGo()
  // The rest of its window, by the page's clock: then the page sends the delete itself.
  await page.clock.runFor(5_000)
  await expect.poll(() => exists(goneId), { timeout: 15_000 }).toBe(false)
  await page.clock.resume()
  await showEverything(page)
  await expect(taskListRow(page, gone)).toHaveCount(0)
})

test('a page away longer than 30 s brings no Undo back, even from a reload inside the window', async ({ page }) => {
  // RETURN_WITHIN_MS (web/src/undo/undo-persist.ts), by the page's clock: a second past it.
  await page.clock.install()
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  // The window starts standing still, so the Undo is surely live when the page goes: what keeps
  // it from coming back is the time away, not a window that ran out before the reload.
  const completedAt = await pausePageClock(page, { leadMs: 1 })
  await page.keyboard.press('Meta+Shift+D')
  await runPageUntil(page, async () => (await phase(page, 'b')) === 'COMPLETE', 'B is completed')
  await runPageUntil(page, async () => (await toast(page, 'Task completed').count()) === 1, 'its Undo shows')
  // B's column has gone and the address says so: the reload brings back the strip as it is now.
  await runPageUntil(page, async () => (await col(page, 'b').count()) === 0, 'B\'s column closes')
  await runPageUntil(page, async () => new URL(page.url()).searchParams.get('s2') === null, 'the address drops B')
  expect(UNDO_WINDOW_MS - (await pageNow(page) - completedAt), 'the Undo is live as the page goes').toBeGreaterThanOrEqual(MIN_REVIVE_LEFT_MS)
  await reloadAwayFor(page, RETURN_WITHIN_MS + 1_000, { holdWallMs: SLOW_RELOAD_MS })
  // Its saved Undos were judged as the page started, 31 s after it went: the clock may run again.
  await page.clock.resume()
  // The page is up (its columns are back): no Undo came with it.
  await expect(homeColumns(page)).toHaveCount(1, { timeout: 30_000 })
  await expect(toast(page, 'Task completed')).toHaveCount(0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.notification-toast', { hasText: 'Nothing to undo' })).toBeVisible()
  expect(await phase(page, 'b')).toBe('COMPLETE')
})

test('a browser that quits inside the window still has the task deleted, a while later', async ({ browser }) => {
  // Its own browser context, closed whole (no page left to say goodbye): the server already
  // holds the delete from the moment it was asked.
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  await asMacApp(page)
  await resetTasks(page)
  const title = `Closed tab delete ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const id = ((await (await page.request.post('/api/tasks', { data: { title, project: 'Walnut', source: 'local', pinned: false } })).json()) as { task: { id: string } }).task.id
  await loadHome(page)
  await showEverything(page)
  const row = taskListRow(page, title)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.hover()
  await row.getByRole('button', { name: 'More actions' }).click({ timeout: 15_000 })
  const held = page.waitForRequest((r) => r.url().includes('/api/tasks/batch/delete') && !r.url().includes('cancel')
    && (r.postDataJSON() as { delay_ms?: number; task_ids?: string[] } | null)?.task_ids?.includes(id) === true)
  await page.locator('.task-kebab-menu .task-kebab-item-danger', { hasText: 'Delete' }).click()
  await expect(toast(page, 'Task deleted')).toBeVisible()
  expect(((await held).postDataJSON() as { delay_ms?: number }).delay_ms).toBeGreaterThan(5_000)
  const ask = await request.newContext({ baseURL: new URL(page.url()).origin })
  await context.close()
  expect((await ask.get(`/api/tasks/${id}`)).ok()).toBe(true)
  await expect.poll(async () => (await ask.get(`/api/tasks/${id}`)).ok(), { timeout: 60_000, intervals: [2_000] }).toBe(false)
  await ask.dispose()
})

test('in a browser elsewhere, session switching uses Alt, the task keys Ctrl, and the sheet says why', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Linux x86_64', configurable: true })
    if ('userAgentData' in Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'Linux', mobile: false, brands: [] }), configurable: true })
    }
  })
  await resetTasks(page)
  await openColumns(page, ['a', 'b'])
  await page.keyboard.press('Alt+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Control+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Alt+Shift+BracketRight')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  // Alt+I sits with Alt+1..9: back into the current column after reading elsewhere.
  await col(page, 'a').getByText('kbd a answer 44').click()
  await expect.poll(() => caretColumn(page)).toBe(null)
  await page.keyboard.press('Alt+i')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))

  // Ctrl+/ from the page itself opens the sheet (not the task search).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Control+Slash')
  const sheet = page.locator('.shortcuts-help[role="dialog"]')
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('.shortcuts-help-note')).toContainText('Alt')
  await expect(sheet.locator('[data-shortcut="session.jump"] kbd').first()).toHaveText('Alt')
  await expect(sheet.locator('[data-shortcut="task.completeNext"] kbd').first()).toHaveText('Ctrl')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  // Ctrl+Shift+D completes the current column's task (as a real keyboard sends it: key "D").
  await page.keyboard.press('Alt+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.press('Control+Shift+D')
  await expect.poll(() => phase(page, 'a')).toBe('COMPLETE')
  const done = toast(page, 'Task completed')
  await expect(done.locator('.notification-toast-kbd')).toHaveText('Ctrl+Z')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Control+z')
  await expect.poll(() => phase(page, 'a')).toBe('IN_PROGRESS')
  await expect(col(page, 'a')).toHaveCount(1, { timeout: 15_000 })
})

/** Settings > Tasks' "Go to the next task" switch, through the real Settings page. */
// Walks the Settings page from the app, so its tests set the panel count with setPanelMode (which
// loads the app first) rather than presetPanelMode.
async function setGoingOn(page: Page, on: boolean) {
  await page.locator('.sidebar a[href^="/settings"]').click()
  const toggle = page.locator('#settings-next-after-complete')
  if (!(await toggle.isVisible().catch(() => false))) {
    await page.locator('.settings-nav-item', { hasText: /^Tasks/ }).first().click()
  }
  await expect(toggle).toBeVisible({ timeout: 20_000 })
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', String(on))
  await expect.poll(async () => ((await (await page.request.get('/api/config')).json()) as { config?: { ui?: { next_after_complete?: boolean } } })
    .config?.ui?.next_after_complete ?? true, { timeout: 20_000 }).toBe(on)
}

test('with going on off, the caret moves to the neighbour column; two Undos, the older by its button; a refused complete takes its toast down', async ({ page }) => {
  await asMacApp(page)
  // B's Undo waits behind C's for several slow steps: its 5 second window is stretched here.
  await stretchUndoWindow(page)
  await resetTasks(page)
  await setPanelMode(page, '3')
  await setGoingOn(page, false)
  try {
    await seedColumns(page, ['a', 'b', 'c'].map((k) => SID(k as Key)))
    await loadHome(page)
    await expect(homeColumns(page)).toHaveCount(3, { timeout: 30_000 })

    // B goes; nothing opens; the caret is in C, which took B's place. Then C goes: the caret is in A.
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('c'))
    // The person has seen C before completing it (the key rests until then).
    await page.waitForTimeout(1_200)
    await page.keyboard.press('Meta+Shift+D')
    await expect(col(page, 'c')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('a'))
    await expect(homeColumns(page)).toHaveCount(1)

    // Two Undos, both in reach; only the newest (C's) shows the key. The key takes back C, and
    // B's own toast keeps its button.
    const both = toast(page, 'Task completed')
    await expect(both).toHaveCount(2)
    await expect(both.filter({ hasText: TITLE('c') }).locator('.notification-toast-kbd')).toHaveCount(1)
    await expect(both.filter({ hasText: TITLE('b') }).locator('.notification-toast-kbd')).toHaveCount(0)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    // The key takes C's toast down and B's moves into its place, the pointer nowhere near: B's
    // toast is never held for the click that comes for it. The click comes the moment B's toast
    // moved, the order that dropped it (useShiftClickGuard held every toast that moved, so the Undo
    // did nothing, about one run in three).
    const older = toast(page, 'Task completed').filter({ hasText: TITLE('b') })
    await expect(older).not.toHaveAttribute('data-settling')
    await watchToastPlace(page, TITLE('b'))
    await page.keyboard.press('Meta+z')
    await page.waitForFunction(() => (window as unknown as { __toastPlace?: { moved: () => boolean } }).__toastPlace?.moved(), null, { polling: 'raf', timeout: 15_000 })
    expect(await toastHeld(page), "B's toast moved with the pointer away: it is not held").toBe(false)
    await older.locator('.notification-toast-action', { hasText: 'Undo' }).click({ timeout: 10_000 })
    await expect(col(page, 'c')).toHaveCount(1, { timeout: 15_000 })
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
    await expect(both).toHaveCount(0)
    await expect.poll(() => phase(page, 'b')).toBe('IN_PROGRESS')
    await expect.poll(() => phase(page, 'c')).toBe('IN_PROGRESS')

    // The server refuses E's completion from the list: no "completed" toast is left behind.
    await page.route(`**/api/tasks/${TID('e')}`, (route) => (route.request().method() === 'PATCH' || route.request().method() === 'PUT')
      ? route.fulfill({ status: 500, json: { error: 'refused for the test' } })
      : route.fallback())
    await page.route(`**/api/tasks/${TID('e')}/complete`, (route) => route.fulfill({ status: 500, json: { error: 'refused for the test' } }))
    await showEverything(page)
    const rowE = taskListRow(page, TITLE('e'))
    await expect(rowE).toBeVisible({ timeout: 15_000 })
    await rowE.getByRole('button', { name: 'Mark complete', exact: true }).click()
    const refused = toast(page, 'Task completed').filter({ hasText: TITLE('e') })
    await expect(refused).toBeVisible()
    // Gone once the write's retries fail. This test's windows are stretched (stretchUndoWindow), so
    // the toast going at all is the refusal taking it down: the 4.5 s bound it had stood for the
    // real 5 s window, and on a loaded runner the retries alone ran past it (2026-11-13, 4 CPUs).
    await expect(refused).toHaveCount(0, { timeout: 30_000 })
    expect(await phase(page, 'e')).toBe('IN_PROGRESS')
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
    await setGoingOn(page, true)
  }
})

/**
 * Watch the toast that says `text` from now on: whether it moved (its layout place, as the click
 * guard reads it) and whether it was ever held for clicks (`data-settling`, useShiftClickGuard.ts).
 */
async function watchToastPlace(page: Page, text: string) {
  await page.evaluate((text) => {
    const w = window as unknown as { __toastPlace?: { moved: () => boolean; held: boolean }; __toastPlaceObs?: MutationObserver }
    const el = [...document.querySelectorAll<HTMLElement>('.notification-toast')].find((t) => t.textContent?.includes(text))
    if (!el) throw new Error(`no toast says ${text}`)
    const top = () => { let y = 0; for (let at: HTMLElement | null = el; at; at = at.offsetParent as HTMLElement | null) y += at.offsetTop; return y }
    const start = top()
    const place = { moved: () => top() !== start, held: false }
    w.__toastPlace = place
    w.__toastPlaceObs?.disconnect()
    const obs = new MutationObserver(() => { if (el.hasAttribute('data-settling')) place.held = true })
    obs.observe(el, { attributes: true, attributeFilter: ['data-settling'] })
    w.__toastPlaceObs = obs
  }, text)
}
const toastHeld = (page: Page) => page.evaluate(() => (window as unknown as { __toastPlace?: { held: boolean } }).__toastPlace?.held ?? true)

/** The task's row in the task list (the row is a button named for its complete control and title). */
const listRow = (page: Page, k: Key) => taskListRow(page, TITLE(k)).first()
const listRowTitle = (page: Page, k: Key) => listRow(page, k).getByText(TITLE(k), { exact: true })

/**
 * Record every column id the strip shows from now on, at every change of the DOM (a column that
 * came for one frame included), so a test can tell that no column it did not have ever appeared.
 * A new call starts a new record (one per completion).
 */
async function watchSeenColumns(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __seenCols?: Set<string>; __seenObs?: MutationObserver }
    w.__seenObs?.disconnect()
    const seen = new Set<string>()
    const read = () => document.querySelectorAll('.main-page-sessions-area > .main-page-session-column[data-column-id]')
      .forEach((el) => seen.add(el.getAttribute('data-column-id') ?? ''))
    read()
    const obs = new MutationObserver(read)
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-column-id'] })
    w.__seenCols = seen
    w.__seenObs = obs
  })
  return () => page.evaluate(() => [...((window as unknown as { __seenCols?: Set<string> }).__seenCols ?? [])])
}

/** After a completion of `done`'s column: the strip settles to `before` without it, and for
 *  3 s after no column comes that was not there before (none ever did, by watchSeenColumns). */
async function expectStripOnlyLoses(page: Page, before: string[], done: Key, seen: () => Promise<string[]>) {
  const left = before.filter((id) => id !== SID(done))
  await expect.poll(() => stripIds(page), { timeout: 15_000 }).toEqual(left)
  for (const until = Date.now() + 3_000; Date.now() < until;) {
    expect(await stripIds(page)).toEqual(left)
    await page.waitForTimeout(150)
  }
  expect((await seen()).filter((id) => !before.includes(id)), 'a column that was not on the strip appeared').toEqual([])
}

test('a completion never opens a column: header ring, kebab menu, Cmd+Shift+D in a column and on a list row', async ({ page }) => {
  // The class of the bug (2026-11-24): every way to complete a column's task once opened the
  // next task's session in its place. Each road in turn here, with the next task's column off
  // the strip (E) or on it (C, D): the strip only ever loses the completed column.
  await asMacApp(page)
  await resetTasks(page)
  // Needs you, newest first: A, E, B, C, D. E's session is not on the strip.
  await setPhases(page, { d: 'NEED_ACTION', c: 'NEED_ACTION', b: 'NEED_ACTION', e: 'NEED_ACTION', a: 'NEED_ACTION' }, ['d', 'c', 'b', 'e', 'a'])
  await presetPanelMode(page, '4')
  await stretchUndoWindow(page)
  await seedColumns(page, ['a', 'b', 'c', 'd'].map((k) => SID(k as Key)))
  await loadHome(page)
  await expect(homeColumns(page)).toHaveCount(4, { timeout: 30_000 })
  for (const k of ['a', 'b', 'c', 'd'] as const) await expect(col(page, k).getByText(`kbd ${k} answer 45`)).toBeVisible({ timeout: 30_000 })
  await showEverything(page)

  // 1. The header's Complete ring on A: next is E, whose column does not open; its row has the caret.
  let before = await stripIds(page) as string[]
  let seen = await watchSeenColumns(page)
  await col(page, 'a').locator('.task-quick-phase-btn').click()
  await expect.poll(() => phase(page, 'a')).toBe('COMPLETE')
  await expectStripOnlyLoses(page, before, 'a', seen)
  await expect(col(page, 'e')).toHaveCount(0)
  await expect.poll(() => caretRow(page), { timeout: 10_000 }).toBe(TID('e'))
  await expect(toast(page, 'Task completed').filter({ hasText: TITLE('a') })).toContainText(`Next: ${TITLE('e')}`)

  // 2. The kebab's status menu on B: next is C, already on the strip, which takes the caret.
  before = await stripIds(page) as string[]
  seen = await watchSeenColumns(page)
  await col(page, 'b').locator('.session-panel-header .task-kebab-btn').click()
  await page.locator('[data-testid="task-status-toggle"]').click()
  await page.locator('.task-status-pill[data-phase="COMPLETE"]').click()
  await expect.poll(() => phase(page, 'b'), { timeout: 15_000 }).toBe('COMPLETE')
  await expectStripOnlyLoses(page, before, 'b', seen)
  await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('c'))
  await expect(col(page, 'e')).toHaveCount(0)

  // 3. Cmd+Shift+D in C's column: next is D, on the strip too.
  before = await stripIds(page) as string[]
  seen = await watchSeenColumns(page)
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  // The person has seen C before completing it (the key rests until then).
  await page.waitForTimeout(1_200)
  await page.keyboard.press('Meta+Shift+D')
  await expect.poll(() => phase(page, 'c')).toBe('COMPLETE')
  await expectStripOnlyLoses(page, before, 'c', seen)
  await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('d'))
  await expect(col(page, 'e')).toHaveCount(0)

  // 4. Cmd+Shift+D on D's row picked in the list (its column is open): next wraps to E (or a
  // task of the fixture's own under Needs you); no column opens for it.
  before = await stripIds(page) as string[]
  seen = await watchSeenColumns(page)
  // The list already selects D (it followed the caret into D's column), and a click on a
  // selected row's title renames it: the row is picked by its status mark instead.
  const markD = listRow(page, 'd').getByRole('img', { name: 'Needs your action' })
  await expect(markD).toBeVisible({ timeout: 15_000 })
  await markD.click()
  await expect(page.locator('.main-page-session-column.is-current')).toHaveCount(0)
  await expect(page.locator('.todo-item-title.editing')).toHaveCount(0)
  await page.waitForTimeout(1_200)
  await page.keyboard.press('Meta+Shift+D')
  await expect.poll(() => phase(page, 'd')).toBe('COMPLETE')
  await expectStripOnlyLoses(page, before, 'd', seen)
  expect(await stripIds(page)).toEqual([])
  await expect(col(page, 'e')).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/complete-never-opens.png` })
})

test('two completions in a row leave no column drawn over the strip and open none', async ({ page }) => {
  // Was: a column still fading out when the next one swapped in was left drawn over the strip.
  // Nothing swaps in now; what stays to guard is two closes back to back, one whose next task's
  // column is open (C's next, B) and one whose is not (A's next, E).
  await asMacApp(page)
  await resetTasks(page)
  // Needs you, newest first: C, B, A, E.
  await setPhases(page, { e: 'NEED_ACTION', a: 'NEED_ACTION', b: 'NEED_ACTION', c: 'NEED_ACTION' }, ['e', 'a', 'b', 'c'])
  await presetPanelMode(page, '4')
  await seedColumns(page, ['a', 'b', 'c', 'd'].map((k) => SID(k as Key)))
  await loadHome(page)
  await expect(homeColumns(page)).toHaveCount(4, { timeout: 30_000 })

  const ghosts = () => page.evaluate(() => [...document.querySelectorAll('.main-page-session-column')]
    .filter((el) => '__aa_del' in el || el.classList.contains('is-closing')).length)
  const fades = await watchColumnFades(page)
  await page.keyboard.press('Meta+3')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await page.keyboard.press('Meta+Shift+D')
  // C fades where it stands (B was open, so it only takes the caret), then is gone whole.
  await expect.poll(async () => (await fades()).map((f) => f.id), { timeout: 15_000 }).toEqual([SID('c')])
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.press('Meta+Shift+D')
  // A goes too, E does not open; nothing of C or A is left drawn over the strip.
  await expect(col(page, 'a')).toHaveCount(0, { timeout: 15_000 })
  await expect(col(page, 'c')).toHaveCount(0)
  await page.waitForTimeout(1_500)
  expect(await ghosts()).toBe(0)
  await expect(col(page, 'e')).toHaveCount(0)
  await expect.poll(() => stripIds(page)).toEqual([SID('b'), SID('d')])
})

test('a jump during the tick keeps the caret where the person went, and the next task opens nothing', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { d: 'NEED_ACTION', c: 'NEED_ACTION' }, ['d', 'c'])
  await openColumns(page, ['a', 'b', 'c'])

  await page.keyboard.press('Meta+3')
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await page.keyboard.press('Meta+Shift+D')
  await page.keyboard.press('Meta+1')
  await expect(col(page, 'c')).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => stripIds(page)).toEqual([SID('a'), SID('b')])
  // D (next) neither opens nor takes the caret: it stays in A, and so does the mark.
  for (let i = 0; i < 6; i++) {
    expect(await caretColumn(page)).toBe(SID('a'))
    await page.waitForTimeout(250)
  }
  await expect(col(page, 'd')).toHaveCount(0)
  await expect(col(page, 'a')).toHaveClass(/\bis-current\b/)
})

test('Cmd+Shift+D on a task picked in the list whose column is open completes it the column way, and nothing opens in its place', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // A is in progress (its row sits in its project's list).
  await setPhases(page, { d: 'NEED_ACTION' }, ['d'])
  await openColumns(page, ['a', 'b', 'c'])

  await showEverything(page)
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await expect(listRowTitle(page, 'a')).toBeVisible({ timeout: 15_000 })
  await listRowTitle(page, 'a').click()
  await expect(page.locator('.main-page-session-column.is-current')).toHaveCount(0)
  await page.keyboard.press('Meta+Shift+D')
  // A's own column closes, with its Undo; the next task that needs the person (D, the newest of
  // the queue: A was not in it) does not open in its place.
  await expect(col(page, 'a')).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => stripIds(page), { timeout: 15_000 }).toEqual([SID('b'), SID('c')])
  await expect(toast(page, 'Task completed').filter({ hasText: TITLE('a') })).toBeVisible()
  await expect.poll(() => phase(page, 'a')).toBe('COMPLETE')
  await page.waitForTimeout(1_000)
  await expect(col(page, 'd')).toHaveCount(0)
  expect(await stripIds(page)).toEqual([SID('b'), SID('c')])
  expect(await phase(page, 'b')).toBe('IN_PROGRESS')
})

test('Undo of a completion puts back what the session said, not "set to need you by hand"', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // Needs you set by a session (a caller header): not the person's own ask.
  await page.request.patch(`/api/tasks/${TID('a')}`, { data: { phase: 'NEED_ACTION' }, headers: { 'x-walnut-caller-sid': '99999999-2222-4333-8444-555555555555' } })
  await page.request.patch(`/api/tasks/${TID('a')}`, { data: { unread: false } })
  const marked = async () => {
    const task = ((await (await page.request.get(`/api/tasks/${TID('a')}`)).json()) as { task: { phase: string; needs_marked_at?: string; phase_changed_at?: string } }).task
    const mark = Date.parse(task.needs_marked_at ?? '')
    return { phase: task.phase, byPerson: Number.isFinite(mark) && mark >= (Date.parse(task.phase_changed_at ?? '') || 0) }
  }
  expect(await marked()).toEqual({ phase: 'NEED_ACTION', byPerson: false })
  await openColumns(page, ['a', 'b'])

  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.press('Meta+Shift+D')
  await expect(col(page, 'a')).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => phase(page, 'a')).toBe('COMPLETE')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await expect(col(page, 'a')).toHaveCount(1, { timeout: 15_000 })
  await expect.poll(marked).toEqual({ phase: 'NEED_ACTION', byPerson: false })
  // Read before, read after: the Undo does not light the unread dot.
  expect(((await (await page.request.get(`/api/tasks/${TID('a')}`)).json()) as { task: { unread?: boolean } }).task.unread ?? false).toBe(false)
  await expect(col(page, 'a').locator('.session-panel')).not.toHaveClass(/session-panel-unread/)
  // The list selects the task that came back, and the address says so.
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(TID('a'))
})

test('a refusal after the column went takes the advance back: the column returns in its place, with the caret', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])
  await page.route(`**/api/tasks/${TID('b')}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'refused late, for the test' }) })
      return
    }
    await route.fallback()
  })
  try {
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    // B goes; C (next, not on the strip) does not open in its place.
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => stripIds(page)).toEqual([SID('a')])

    await expect(col(page, 'b')).toHaveCount(1, { timeout: 30_000 })
    await expect.poll(() => stripIds(page)).toEqual([SID('a'), SID('b')])
    await expect(col(page, 'c')).toHaveCount(0)
    await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('b'))
    await expect(toast(page, 'Task completed')).toHaveCount(0)
    expect(await phase(page, 'b')).toBe('NEED_ACTION')
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
  }
})

test('a reload inside the window keeps the Undo: Cmd+Z after it brings the task and its column back', async ({ page }) => {
  // Away by the page's clock, not the runner's (reloadAwayFor): a slow reload is no longer away.
  await page.clock.install()
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])

  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  // The window starts standing still: the close below takes the page's time only as the spec moves it.
  const completedAt = await pausePageClock(page, { leadMs: 1 })
  await page.keyboard.press('Meta+Shift+D')
  await runPageUntil(page, async () => (await col(page, 'b').count()) === 0, 'B\'s column closes')
  // Nothing took B's place, and the address says so: the reload brings back the strip as it is now.
  await runPageUntil(page, async () => new URL(page.url()).searchParams.get('s2') === null, 'the address drops B')
  await expect(col(page, 'c')).toHaveCount(0)
  expect(UNDO_WINDOW_MS - (await pageNow(page) - completedAt), 'the Undo is live as the page goes').toBeGreaterThanOrEqual(MIN_REVIVE_LEFT_MS)
  await reloadAwayFor(page, 20_000, { holdWallMs: SLOW_RELOAD_MS })
  // The Undo is back as soon as the page is, for the time it had left; the columns load after it.
  // Waiting for them first outlasted that time: at one CPU the Undo showed 1 s after the reload
  // with about 3 s left, and the columns came 5.6 s later (2026-11-11, CI: no toast, both tries).
  // So it is read and used at once, with the page's clock standing, and the columns are checked after.
  const done = toast(page, 'Task completed')
  await expect(done).toBeVisible({ timeout: 30_000 })
  await expect(done).toContainText(TITLE('b'))
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Meta+z')
  await page.clock.resume()
  await expect.poll(() => phase(page, 'b')).toBe('NEED_ACTION')
  await expect(homeColumns(page)).toHaveCount(2, { timeout: 30_000 })
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
  await expect(col(page, 'c')).toHaveCount(0, { timeout: 15_000 })
  // Used once: another reload brings nothing back.
  await page.reload()
  await expect(homeColumns(page)).toHaveCount(2, { timeout: 30_000 })
  await page.waitForTimeout(1_000)
  await expect(done).toHaveCount(0)
})

test('deleting a task closes its open column, and the Undo puts the column back', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b', 'c'])
  await showEverything(page)
  const row = listRow(page, 'b')
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.hover()
  await row.getByRole('button', { name: 'More actions' }).click()
  await page.locator('.task-kebab-menu .task-kebab-item-danger', { hasText: 'Delete' }).click()
  const gone = toast(page, 'Task deleted')
  await expect(gone).toBeVisible()
  await expect(col(page, 'b')).toHaveCount(0, { timeout: 10_000 })
  await gone.locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(() => stripIds(page)).toEqual([SID('a'), SID('b'), SID('c')])
  await page.waitForTimeout(6_000)
  expect((await page.request.get(`/api/tasks/${TID('b')}`)).ok()).toBe(true)
})

test('a delete the server refuses gives the row and its column back', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b', 'c'], { undoWindow: 'real' })
  await page.route(`**/api/tasks/${TID('b')}*`, (route) => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'its session is live, for the test' }) })
    : route.fallback())
  try {
    await showEverything(page)
    const row = listRow(page, 'b')
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.hover()
    await row.getByRole('button', { name: 'More actions' }).click()
    await page.locator('.task-kebab-menu .task-kebab-item-danger', { hasText: 'Delete' }).click()
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 10_000 })
    // The window ends, the DELETE is refused: the column is back where it stood.
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 30_000 })
    await expect.poll(() => stripIds(page)).toEqual([SID('a'), SID('b'), SID('c')])
    await expect(listRow(page, 'b')).toBeVisible({ timeout: 15_000 })
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
  }
})

test('a refusal that lands while the person types in the next task leaves that task alone', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  // C's column is open, so the caret goes on into its box.
  await openColumns(page, ['a', 'b', 'c'])
  await page.route(`**/api/tasks/${TID('b')}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'refused late, for the test' }) })
      return
    }
    await route.fallback()
  })
  try {
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    await expect.poll(() => caretColumn(page), { timeout: 15_000 }).toBe(SID('c'))
    await page.keyboard.type('half a reply')
    // B comes back (refused), and C, where the person is typing, stays with the caret and text.
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1_000)
    await expect(col(page, 'c')).toHaveCount(1)
    expect(await caretColumn(page)).toBe(SID('c'))
    await expect(composer(page, 'c')).toHaveValue('half a reply')
    await composer(page, 'c').fill('')
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
  }
})

test('a double click on the ring takes the completion back to Needs you, with no Undo left over', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { b: 'NEED_ACTION' }, ['b'])
  await openColumns(page, ['a', 'b', 'c'])
  await col(page, 'b').locator('.task-quick-phase-btn').dblclick()
  await page.waitForTimeout(2_000)
  await expect(col(page, 'b')).toHaveCount(1)
  await expect.poll(() => phase(page, 'b')).toBe('NEED_ACTION')
  await expect(toast(page, 'Task reopened')).toHaveCount(0)
  await expect(toast(page, 'Task completed')).toHaveCount(0)
})

test('a next task with no session is landed on, not passed over: its row takes the caret and the toast says it has none yet', async ({ page }) => {
  // It used to be skipped for the next one with a session, which then opened in the closed
  // column's place. Nothing opens now, so nothing is skipped: the next in line is the next.
  await asMacApp(page)
  await resetTasks(page)
  const title = `No session next ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const id = ((await (await page.request.post('/api/tasks', { data: { title, project: 'Walnut', source: 'local', pinned: false } })).json()) as { task: { id: string } }).task.id
  // Newest first: B, then the session-less task, then C.
  await setPhases(page, { c: 'NEED_ACTION' }, ['c'])
  await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION' } })
  await page.waitForTimeout(40)
  await setPhases(page, { b: 'NEED_ACTION' }, ['b'])
  try {
    await openColumns(page, ['a', 'b'])
    await showEverything(page)
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => caretRow(page), { timeout: 10_000 }).toBe(id)
    const done = toast(page, 'Task completed')
    await expect(done).toContainText(`Next: ${title} (no session yet)`)
    await expect(done).not.toContainText('skipped')
    // Read to its end, not cut by an ellipsis.
    const body = done.locator('.notification-toast-body')
    expect(await body.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    // C, the one after it, is not opened either.
    await page.waitForTimeout(1_000)
    await expect(col(page, 'c')).toHaveCount(0)
    expect(await stripIds(page)).toEqual([SID('a')])
    expect(((await (await page.request.get(`/api/tasks/${id}`)).json()) as { task: { phase: string } }).task.phase).toBe('NEED_ACTION')
  } finally {
    await page.request.delete(`/api/tasks/${id}?force=true`).catch(() => {})
  }
})

test('what is typed right after Cmd+Shift+D, with the next task\'s column not open, lands in no box', async ({ page }) => {
  // The next task (C) gets its row, not a box: the keys kept during the close are dropped, none
  // of them in the box that goes (B's, back with its Undo) or in another column's (A's).
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])
  await showEverything(page)
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+Shift+D')
  await page.waitForTimeout(150)
  // No space or Enter: on the row the caret goes to, those would press it.
  await page.keyboard.type('quickreply')
  await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => caretRow(page), { timeout: 10_000 }).toBe(TID('c'))
  await expect(col(page, 'c')).toHaveCount(0)
  await expect(composer(page, 'a')).toHaveValue('')
  // B's draft, back with its Undo, holds none of it.
  await page.keyboard.press('Meta+z')
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
  await expect(composer(page, 'b')).toHaveValue('')
  await expect(composer(page, 'a')).toHaveValue('')
})

test('Cmd+Shift+D on a column whose task is already complete says so', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b'])
  await showEverything(page)
  const row = listRow(page, 'b')
  await expect(row).toBeVisible({ timeout: 15_000 })
  // Completed from the list: its column stays.
  await row.getByRole('button', { name: 'Mark complete', exact: true }).click()
  await expect.poll(() => phase(page, 'b')).toBe('COMPLETE')
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.waitForTimeout(1_500)
  await page.keyboard.press('Meta+Shift+D')
  await expect(page.locator('.notification-toast', { hasText: 'This task is already complete.' })).toHaveCount(1)
  await expect(col(page, 'b')).toHaveCount(1)
})

test('one column is still marked as the one the keys act on', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a'])
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await expect(col(page, 'a')).toHaveClass(/\bis-current\b/)
})

test('a completed column fades where it stands: its neighbours keep their width until it is gone', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // Going on off: the caret moves to no other task, so C's own fade is all that moves.
  await setPanelMode(page, '3')
  await setGoingOn(page, false)
  try {
    await seedColumns(page, ['a', 'b', 'c'].map((k) => SID(k as Key)))
    await loadHome(page)
    await expect(homeColumns(page)).toHaveCount(3, { timeout: 30_000 })
    const widthOf = async (k: Key) => (await col(page, k).boundingBox())!.width
    const aBefore = await widthOf('a')
    const fades = await watchColumnFades(page)
    await page.keyboard.press('Meta+3')
    await expect.poll(() => caretColumn(page)).toBe(SID('c'))
    await page.keyboard.press('Meta+Shift+D')
    await expect(col(page, 'c')).toHaveCount(0, { timeout: 5_000 })
    // It faded first, and while it did nothing moved under it.
    const [fade] = await fades()
    expect(fade?.id).toBe(SID('c'))
    expect(fade.drift[SID('a')]).toBeLessThan(2)
    expect(fade.drift[SID('b')]).toBeLessThan(2)
    await expect(page.locator('.main-page-session-column.is-closing')).toHaveCount(0)
    await expect.poll(() => widthOf('a')).toBeGreaterThan(aBefore + 50)
    await page.keyboard.press('Meta+z')
    await expect(col(page, 'c')).toHaveCount(1, { timeout: 15_000 })
  } finally {
    await setGoingOn(page, true)
  }
})

test('Cmd+Z in a box typed in and emptied again is the task undo, as in any empty box', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+Shift+D')
  await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
  await page.keyboard.press('Meta+1')
  await expect.poll(() => caretColumn(page)).toBe(SID('a'))
  await page.keyboard.type('ab')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  await expect(composer(page, 'a')).toHaveValue('')
  await page.keyboard.press('Meta+z')
  await expect.poll(() => phase(page, 'b')).toBe('NEED_ACTION')
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
})

test('Cmd+Shift+D pressed again while the strip moves on completes nothing the person has not seen, and leaves the Undo in sight', async ({ page }) => {
  // The page's clock is the spec's from the first load (it runs on its own until paused below): one
  // installed later starts performance.now() again from zero, under the stamps the page already holds.
  await page.clock.install()
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  // C's column is open: it takes the caret, and the presses that follow land on it.
  await openColumns(page, ['a', 'b', 'c'])
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  // From here the page's clock moves only as the spec moves it. The key rests by the PAGE's time
  // (until the caret has been at the next task SEEN_MS, useHomeKeyboard.ts), and a runner that
  // looks late spends it: 2026-12-14 on clouddev (load 80 to 90) the caret came to C, the spec saw
  // it there 0.98 s later and pressed at 1.04 s, a look at C by the page's clock, and C was
  // completed (2 runs of 2). tests/core/browser-own-clock-wait-guard.test.ts keeps a double tap
  // from being paced by the runner's own sleeps.
  await pausePageClock(page)
  await pressSeen(page, 'Meta+Shift+D')
  await page.clock.runFor(150)
  await pressSeen(page, 'Meta+Shift+D')
  await page.clock.runFor(60)
  await pressSeen(page, 'Meta+Shift+D')
  // The caret comes to C (after the close's own tick and the strip's move), the page's clock
  // moved 50 ms at a time.
  await expect.poll(async () => {
    const at = await caretColumn(page)
    if (at !== SID('c')) await page.clock.runFor(50)
    return at
  }, { timeout: 20_000, intervals: [50] }).toBe(SID('c'))
  // The caret has only just come to C (50 ms ago at most, by the page's clock): a press now is
  // still the double tap, not a look at C.
  await pressSeen(page, 'Meta+Shift+D')
  // Then the page's time runs on, so whatever that press did plays out.
  await expect.poll(async () => { await page.clock.runFor(100); return col(page, 'b').count() }, { timeout: 15_000 }).toBe(0)
  await page.clock.runFor(1_000)
  await expect(col(page, 'c')).toHaveCount(1)
  expect(await stripIds(page)).toEqual([SID('a'), SID('c')])
  // The corner shows the completion and its Undo, naming where it went; no hint over it.
  const done = toast(page, 'Task completed')
  await expect(done).toBeVisible()
  await expect(done).toContainText(`Next: ${TITLE('c')}`)
  await expect(page.locator('.notification-toast', { hasText: 'no task to complete' })).toHaveCount(0)
  await expect(page.locator('.notification-toast', { hasText: 'Select a task' })).toHaveCount(0)
  await expect(page.getByTestId('notification-toaster-more')).toHaveCount(0)
  expect(await phase(page, 'c')).toBe('NEED_ACTION')
})

test('the list follows the column a jump lands on, without opening a detail or a fold', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['a', 'b', 'c'])
  await showEverything(page)
  const focused = page.locator('.task-focused')
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await expect(focused).toHaveCount(1)
  await expect(focused).toContainText(TITLE('b'))
  await page.keyboard.press('Meta+3')
  await expect(focused).toContainText(TITLE('c'))
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await expect(homeColumns(page)).toHaveCount(3)
  await expect(page.locator('.task-detail-modal')).toHaveCount(0)
})

test('To do picked from the menu right after a completion is written as To do, not taken back to what it was', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // B is In progress: taking the completion back would put In progress, not the To do picked.
  await openColumns(page, ['a', 'b'])
  await showEverything(page)
  const row = listRow(page, 'b')
  await expect(row).toBeVisible({ timeout: 15_000 })
  // Completed from the list, its column stays (that close is the column's own).
  await row.getByRole('button', { name: 'Mark complete', exact: true }).click()
  await expect.poll(() => phase(page, 'b')).toBe('COMPLETE')
  await col(page, 'b').locator('.session-panel-header .task-kebab-btn').click()
  await page.locator('[data-testid="task-status-toggle"]').click()
  await page.locator('.task-status-pill-todo').click()
  await expect.poll(() => phase(page, 'b')).toBe('TODO')
  await page.waitForTimeout(1_000)
  expect(await phase(page, 'b')).toBe('TODO')
})

test('an Undo pressed while the completed column still fades brings it back to stay', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+Shift+D')
  // At once, the moment the column starts to go.
  await expect(toast(page, 'Task completed')).toHaveCount(1, { timeout: 5_000 })
  await page.keyboard.press('Meta+z')
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
  await page.waitForTimeout(1_500)
  await expect(col(page, 'b')).toHaveCount(1)
  await expect(col(page, 'b')).not.toHaveClass(/\bis-closing\b/)
  await expect(col(page, 'c')).toHaveCount(0)
  await expect.poll(() => phase(page, 'b')).toBe('NEED_ACTION')
})

/**
 * Cmd+Shift+D and then `text`, as one burst of real key events: in Chromium each event goes out
 * over CDP without waiting for the one before, so the text is typed within the completion's
 * 400 ms tick (hold-strip-animation.ts CLOSE_TICK_MS) however slowly the host answers each key.
 * page.keyboard waits for each key's answer: on a loaded host the chord alone took 0.87 s, the
 * text came after the column had closed, and keys typed with no box to take them are the page's
 * by design (2026-12-13, clouddev). WebKit has no CDP: page.keyboard there.
 */
async function completeThenType(page: Page, text: string): Promise<void> {
  if (page.context().browser()?.browserType().name() !== 'chromium') {
    await page.keyboard.press('Meta+Shift+D')
    await page.keyboard.type(text)
    return
  }
  const cdp = await page.context().newCDPSession(page)
  const meta = { key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91 }
  const shift = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 }
  const d = { key: 'D', code: 'KeyD', windowsVirtualKeyCode: 68 }
  const events: Array<Record<string, unknown>> = [
    { type: 'rawKeyDown', ...meta, modifiers: 4 },
    { type: 'rawKeyDown', ...shift, modifiers: 12 },
    { type: 'rawKeyDown', ...d, modifiers: 12 },
    { type: 'keyUp', ...d, modifiers: 12 },
    { type: 'keyUp', ...shift, modifiers: 4 },
    { type: 'keyUp', ...meta, modifiers: 0 },
  ]
  for (const ch of text) {
    const key = { key: ch, code: ch === ' ' ? 'Space' : `Key${ch.toUpperCase()}`, windowsVirtualKeyCode: ch === ' ' ? 32 : ch.toUpperCase().charCodeAt(0) }
    events.push({ type: 'keyDown', ...key, text: ch, unmodifiedText: ch }, { type: 'keyUp', ...key })
  }
  await Promise.all(events.map((e) => cdp.send('Input.dispatchKeyEvent', e as never)))
  await cdp.detach()
}

test('a completion refused at once gives what was typed after the key back to its own box', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b'])
  await page.route(`**/api/tasks/${TID('b')}`, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'refused for the test' }) })
    : route.fallback())
  try {
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await completeThenType(page, 'still mine')
    await expect(composer(page, 'b')).toHaveValue('still mine', { timeout: 10_000 })
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await expect(col(page, 'c')).toHaveCount(0)
    expect(await phase(page, 'b')).toBe('NEED_ACTION')
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
  }
})

test('a completion refused after its column went takes the caret back from the next task, and the typed text with it', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  // C's column is open, so what is typed after the key goes into its box.
  await openColumns(page, ['a', 'b', 'c'])
  // The refusal comes back after the close tick: B has gone and C's box has the caret.
  await page.route(`**/api/tasks/${TID('b')}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    await new Promise((r) => setTimeout(r, 900))
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'refused for the test' }) })
  })
  try {
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    await page.keyboard.type('still mine')
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
    await expect(composer(page, 'b')).toHaveValue('still mine', { timeout: 10_000 })
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    expect(await phase(page, 'b')).toBe('NEED_ACTION')
    // B is back in its place, C stays where it was, and C's box keeps nothing of B's text.
    await expect.poll(() => stripIds(page)).toEqual([SID('a'), SID('b'), SID('c')])
    await expect(composer(page, 'c')).toHaveValue('')
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
  }
})

test('with no next task and no other column, the keys work again as soon as the column goes', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // Going on off (the fixture holds other tasks that need the person): nowhere to go next.
  await setPanelMode(page, '3')
  await setGoingOn(page, false)
  try {
    await seedColumns(page, [SID('a')])
    await loadHome(page)
    await expect(col(page, 'a').getByText('kbd a answer 45')).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press('Meta+1')
    await expect.poll(() => caretColumn(page)).toBe(SID('a'))
    await page.keyboard.press('Meta+Shift+D')
    await expect(col(page, 'a')).toHaveCount(0, { timeout: 10_000 })
    // Well inside the 3 s a carry would hold the keys: ? opens the sheet.
    await page.keyboard.press('?')
    await expect(page.locator('.shortcuts-help[role="dialog"]')).toBeVisible({ timeout: 2_000 })
    await page.keyboard.press('Escape')
  } finally {
    await setGoingOn(page, true)
  }
})

test('an Undo whose cancel failed, then a reload at once, still keeps the task', async ({ page }) => {
  test.setTimeout(240_000)
  await asMacApp(page)
  await resetTasks(page)
  const title = `Undo then reload ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const id = ((await (await page.request.post('/api/tasks', { data: { title, project: 'Walnut', source: 'local', pinned: false } })).json()) as { task: { id: string } }).task.id
  await loadHome(page)
  await showEverything(page)
  const row = taskListRow(page, title)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.hover()
  await row.getByRole('button', { name: 'More actions' }).click({ timeout: 15_000 })
  const held = page.waitForResponse((r) => r.url().includes('/api/tasks/batch/delete') && !r.url().includes('cancel'))
  await page.locator('.task-kebab-menu .task-kebab-item-danger', { hasText: 'Delete' }).click({ timeout: 15_000 })
  await held
  // The first cancel does not get through; the page goes before its retry.
  let failed = false
  await page.route('**/api/tasks/batch/delete/cancel', (route) => {
    if (failed) return route.fallback()
    failed = true
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'down for the test' }) })
  })
  const first = page.waitForResponse((r) => r.url().includes('/api/tasks/batch/delete/cancel') && r.status() === 500)
  await toast(page, 'Task deleted').locator('.notification-toast-action', { hasText: 'Undo' }).click()
  await first
  await page.reload()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await isolateUiPrefs(page)
  // Past the server's hold (the window plus the time a reload takes): still there.
  await page.waitForTimeout(40_000)
  expect((await page.request.get(`/api/tasks/${id}`)).ok()).toBe(true)
  await page.request.delete(`/api/tasks/${id}?force=true`).catch(() => {})
})

test('two actions on the same task stack: each Cmd+Z steps back one', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await page.request.delete(`/api/focus/tasks/${TID('d')}`).catch(() => {})
  await openColumns(page, ['d'])
  try {
    await columnKebab(page, 'd', 'Pin to')
    await page.getByTestId('kebab-pin-focus').click()
    await expect.poll(async () => (await taskRow(page, 'd')).focus_tier).toBe('focus')
    await columnKebab(page, 'd', 'Pin to')
    await page.getByTestId('kebab-pin-satellite').click()
    await expect(toast(page, 'Moved to Satellite')).toHaveCount(0)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Meta+z')
    await expect.poll(async () => (await taskRow(page, 'd')).focus_tier).toBe('focus')
    await page.keyboard.press('Meta+z')
    await expect.poll(async () => (await taskRow(page, 'd')).pinned ?? false).toBe(false)
  } finally {
    await page.request.delete(`/api/focus/tasks/${TID('d')}`).catch(() => {})
  }
})

test('with going on off, completing another column from its checkbox leaves the caret where the person types', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPanelMode(page, '3')
  await setGoingOn(page, false)
  try {
    await seedColumns(page, ['c', 'b', 'a'].map((k) => SID(k as Key)))
    await loadHome(page)
    for (const k of ['c', 'b', 'a'] as const) await expect(col(page, k).getByText(`kbd ${k} answer 45`)).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press('Meta+1')
    await expect.poll(() => caretColumn(page)).toBe(SID('c'))
    await page.keyboard.type('mid sentence')
    await col(page, 'b').locator('.task-quick-phase-btn').click()
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(800)
    expect(await caretColumn(page)).toBe(SID('c'))
    await expect(composer(page, 'c')).toHaveValue('mid sentence')
    await expect(col(page, 'c')).toHaveClass(/\bis-current\b/)
    await expect(page.locator('.main-page-session-column.is-current')).toHaveCount(1)
    await composer(page, 'c').fill('')
  } finally {
    await setGoingOn(page, true)
  }
})

test('deleting the task of the column the person is in moves the caret on, and its Undo brings it back', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  // The server holds the delete far longer than the window, so a failed run never deletes B
  // for the tests after it; the Undo must still take the hold back itself.
  await page.route('**/api/tasks/batch/delete', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    await route.continue({ postData: JSON.stringify({ ...body, delay_ms: 600_000 }) })
  })
  try {
    await openColumns(page, ['c', 'b', 'a'])
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.type('keep this draft')
    await columnKebab(page, 'b', 'Delete task')
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('a'))
    const takenBack = page.waitForRequest((r) => r.url().endsWith('/api/tasks/batch/delete/cancel')
      && (JSON.parse(r.postData() ?? '{}').task_ids ?? []).includes(TID('b')))
    await page.keyboard.press('Meta+z')
    await takenBack
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
    await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('b'))
    await expect(composer(page, 'b')).toHaveValue('keep this draft')
    await composer(page, 'b').fill('')
  } finally {
    await page.route('**/api/tasks/batch/delete', (route) => route.abort()).catch(() => {})
    await page.request.post('/api/tasks/batch/delete/cancel', { data: { task_ids: [TID('b')] } }).catch(() => {})
  }
  expect((await page.request.get(`/api/tasks/${TID('b')}`)).ok()).toBe(true)
})

test('an Undo toast out of sight behind a newer one keeps its time, and comes back with it', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  for (const k of ['a', 'b'] as const) await page.request.delete(`/api/focus/tasks/${TID(k)}`).catch(() => {})
  // A short window: the stack shows one toast, so a newer one hides the older.
  await page.setViewportSize({ width: 1600, height: 700 })
  await openColumns(page, ['a', 'b'], { undoWindow: 'real' })
  await recordToastTimes(page, 'Snoozed until', TITLE('a'))
  try {
    // A snooze, whose task leaves the list, so its Undo is on a toast (a pin has none).
    await columnKebab(page, 'a', 'Snooze until')
    await page.locator('.dp-pill', { hasText: '2h' }).first().click()
    const first = toast(page, 'Snoozed until').filter({ hasText: TITLE('a') })
    await expect(first).toBeVisible()
    // The second Undo from the keyboard, so a slow menu does not eat A's time first.
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    const second = toast(page, 'Task completed').filter({ hasText: TITLE('b') })
    await expect(second).toBeVisible()
    // A's waits behind B's, its clock standing still.
    await expect(first).toHaveCount(0)
    await expect(page.getByTestId('notification-toaster-more')).toBeVisible()
    await expect(second).toHaveCount(0, { timeout: 8_000 })
    await expect(first).toBeVisible()
    const [shown, hid, back] = await toastTimes(page)
    expect([shown?.on, hid?.on, back?.on]).toEqual([true, false, true])
    // What A had left as it went out of sight: the time its bar was drawn with, less the time it
    // was on screen.
    const leftAtHide = shown.ms - (hid.at - shown.at)
    expect(leftAtHide).toBeGreaterThan(1_500)
    // Out of sight for longer than that: a clock that ran meanwhile would have ended it.
    expect(back.at - hid.at).toBeGreaterThan(leftAtHide)
    // Back with the time it had left (its bar is drawn with the stack's own time left), never a
    // fresh window: at most what it had when the key that hid it was pressed. Its clock ran at least
    // from its first draw (no later than the page saw it) to that key (no later than the clock
    // stopped), so this holds however slow the page is; the page sees it go only later.
    const pressedAt = Math.max(...(await keysAt(page)).filter((at) => at <= hid.at))
    expect(back.ms).toBeLessThanOrEqual(shown.ms - (pressedAt - shown.at)) // wall-clock-ok: no fixed number; page stamps on both sides, true at any speed
    expect(back.ms).toBeGreaterThan(leftAtHide - 800)
    // And its Undo is the live one again.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Meta+z')
    await expect.poll(async () => (await taskRow(page, 'a')).start_date ?? '').toBe('')
  } finally {
    for (const k of ['a', 'b'] as const) await page.request.delete(`/api/focus/tasks/${TID(k)}`).catch(() => {})
    await page.request.patch(`/api/tasks/${TID('a')}`, { data: { start_date: '' } }).catch(() => {})
  }
})

/**
 * Each time a toast (by its title and text) comes on screen or goes, by the page's own clock, with
 * the time its timer bar was drawn with (NotificationToaster ToastTimer: the stack's own time left).
 * A test that measures a toast's time from when it saw the toast is late by however long the
 * runner took to look: on a loaded host it saw a toast back 0.8 s after it came, and its waits ran
 * past the toast's end (2026-12-13, clouddev at load 80).
 */
async function recordToastTimes(page: Page, title: string, text: string): Promise<void> {
  await page.evaluate(({ title, text }) => {
    const w = window as unknown as { __toastTimes: Array<{ at: number; on: boolean; ms: number }>; __keysAt: number[] }
    w.__toastTimes = []
    w.__keysAt = []
    // Each key as it reaches the page, before the app's own handlers (capture).
    window.addEventListener('keydown', () => { w.__keysAt.push(Date.now()) }, true)
    const find = () => [...document.querySelectorAll('.notification-toast')].find((el) =>
      (el.querySelector('.notification-toast-title')?.textContent ?? '').includes(title) && (el.textContent ?? '').includes(text)) ?? null
    let on = false
    new MutationObserver(() => {
      const el = find()
      if (!!el === on) return
      on = !!el
      const bar = el?.querySelector<HTMLElement>('.notification-toast-timer-bar')
      w.__toastTimes.push({ at: Date.now(), on: !!el, ms: bar ? parseFloat(bar.style.animationDuration) : NaN })
    }).observe(document.body, { childList: true, subtree: true })
  }, { title, text })
}
/** Press a key and wait until the page itself has run its keydown, before the spec moves its clock. */
async function pressSeen(page: Page, key: string): Promise<void> {
  type Counted = Window & { __walnutKeysSeen?: number }
  const before = await page.evaluate(() => {
    const w = window as Counted
    if (w.__walnutKeysSeen === undefined) {
      w.__walnutKeysSeen = 0
      window.addEventListener('keydown', () => { w.__walnutKeysSeen = (w.__walnutKeysSeen ?? 0) + 1 }, true)
    }
    return w.__walnutKeysSeen
  })
  await page.keyboard.press(key)
  await expect.poll(() => page.evaluate(() => (window as Counted).__walnutKeysSeen ?? 0), { message: 'the page saw the key' }).toBeGreaterThan(before)
}
async function toastTimes(page: Page): Promise<Array<{ at: number; on: boolean; ms: number }>> {
  return page.evaluate(() => (window as unknown as { __toastTimes: Array<{ at: number; on: boolean; ms: number }> }).__toastTimes)
}
/** When each key reached the page since recordToastTimes, by the page's own clock. */
async function keysAt(page: Page): Promise<number[]> {
  return page.evaluate(() => (window as unknown as { __keysAt: number[] }).__keysAt)
}

test('what is typed after Cmd+Shift+D goes to the next task box when its column is already open', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await setPhases(page, { c: 'NEED_ACTION', b: 'NEED_ACTION' }, ['c', 'b'])
  await openColumns(page, ['a', 'b', 'c'])
  await page.keyboard.press('Meta+2')
  await expect.poll(() => caretColumn(page)).toBe(SID('b'))
  await page.keyboard.press('Meta+Shift+D')
  await page.waitForTimeout(150)
  await page.keyboard.type('to the open one')
  await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
  await expect(composer(page, 'c')).toHaveValue('to the open one', { timeout: 10_000 })
  await expect.poll(() => caretColumn(page)).toBe(SID('c'))
  await composer(page, 'c').fill('')
  await page.keyboard.press('Meta+z')
  await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
})

test('a delete the server refuses seconds later puts the column back but leaves the caret where the person is', async ({ page }) => {
  await asMacApp(page)
  await resetTasks(page)
  await openColumns(page, ['c', 'b', 'a'], { undoWindow: 'real' })
  await page.route(`**/api/tasks/${TID('b')}*`, (route) => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'its session is live, for the test' }) })
    : route.fallback())
  // As above: the server's hold outlasts any failed run, and the refusal must take it back.
  await page.route('**/api/tasks/batch/delete', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    await route.continue({ postData: JSON.stringify({ ...body, delay_ms: 600_000 }) })
  })
  try {
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    const takenBack = page.waitForRequest((r) => r.url().endsWith('/api/tasks/batch/delete/cancel')
      && (JSON.parse(r.postData() ?? '{}').task_ids ?? []).includes(TID('b')), { timeout: 60_000 })
    await columnKebab(page, 'b', 'Delete task')
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(() => caretColumn(page), { timeout: 10_000 }).toBe(SID('a'))
    await page.keyboard.type('writing in A')
    // The window ends, the DELETE is refused: B is back, the caret and the text stay in A.
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1_000)
    expect(await caretColumn(page)).toBe(SID('a'))
    await expect(composer(page, 'a')).toHaveValue('writing in A')
    await takenBack
    await composer(page, 'a').fill('')
  } finally {
    await page.route('**/api/tasks/batch/delete', (route) => route.abort()).catch(() => {})
    await page.request.post('/api/tasks/batch/delete/cancel', { data: { task_ids: [TID('b')] } }).catch(() => {})
  }
  expect((await page.request.get(`/api/tasks/${TID('b')}`)).ok()).toBe(true)
})

test('Cmd+Shift+D before the board has its list completes the column task, as its header Complete does', async ({ page }) => {
  // A slow load (2026-11-10, CI and a loaded dev host): the columns are up and take the caret
  // before the board's first task list has come. The key read only that list and said "This
  // column has no task to complete" under a column showing its task; it now reads the column's
  // own copy until the list comes, as the header's Complete does.
  await asMacApp(page)
  await resetTasks(page)
  await presetPanelMode(page, '3')
  await seedColumns(page, ['a', 'b', 'c'].map((k) => SID(k as Key)))
  let releaseList!: () => void
  const listHeld = new Promise<void>((resolve) => { releaseList = resolve })
  await page.route(/\/api\/tasks\?/, async (route) => {
    if (new URL(route.request().url()).searchParams.get('fields') === 'list') await listHeld
    await route.fallback()
  })
  try {
    await page.goto('/')
    await expect(homeColumns(page)).toHaveCount(3, { timeout: 30_000 })
    // The column knows its task (its header shows it) while the list is still held.
    await expect(col(page, 'b').getByText(TITLE('b')).first()).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press('Meta+2')
    await expect.poll(() => caretColumn(page)).toBe(SID('b'))
    await page.keyboard.press('Meta+Shift+D')
    await expect(col(page, 'b')).toHaveCount(0, { timeout: 15_000 })
    const done = toast(page, 'Task completed').filter({ hasText: TITLE('b') })
    await expect(done).toBeVisible()
    await expect(toast(page, 'This column has no task to complete.')).toHaveCount(0)
    await expect.poll(() => phase(page, 'b'), { timeout: 10_000 }).toBe('COMPLETE')
    // The list the board asked for before the key lands now: the column stays closed.
    releaseList()
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1_500)
    await expect(col(page, 'b')).toHaveCount(0)
    // And its Undo brings it back.
    await done.locator('.notification-toast-action', { hasText: 'Undo' }).click({ timeout: 10_000 })
    await expect(col(page, 'b')).toHaveCount(1, { timeout: 15_000 })
    await expect.poll(() => phase(page, 'b')).toBe('IN_PROGRESS')
  } finally {
    releaseList()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await isolateUiPrefs(page)
  }
})
