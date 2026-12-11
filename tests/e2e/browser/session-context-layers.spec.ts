/**
 * "What it reads" on a task session, and a Director's Memory & instructions (experiment
 * session_context_layers; 2026-12-11, the user: "能不能ui上面也能显示要不我都不知道是啥"). Against the
 * fixture's real server, with sessions started for real (its mock CLI answers):
 *  1. flag on: the session menu has "What it reads"; the dialog takes the focus and keeps Tab inside;
 *     "At its start" lists the start prompt's layers, split where the spawn recorded them, each with
 *     its size on the row; a long layer reads in its own box, the dialog keeps its height, and the
 *     box's last line reads whole at its end; Escape gives the focus back to the menu's button;
 *  2. "With its messages" is a preview: an ORG rule added after the start is due on its next message;
 *  3. after a real compaction of the mock CLI, "After a compaction" says when, and still a preview;
 *  4. both flags on: the Director's Memory & instructions reads its own MEMORY.md only, closed by its X;
 *  5. flag off: neither row is in the menus;
 *  6. a phone: the row is on the phone's session menu, by touch, and its X closes the dialog.
 * The fixture is shared: this file makes its own project and tasks, and pins the flags on its page only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { openKebabGroup } from './kebab-group-helpers'
import { removeTask, send, startSession } from './lead-threads-helpers'
import { pinPageFlags } from './page-flags'
import { PHONE } from './phone-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden ${STAMP}`
const SHOTS = process.env.CONTEXT_LAYERS_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/context-inspector`
const RULE = `Water the seed trays before noon ${STAMP}.`
const LATE_RULE = `Label each tray with its sowing date ${STAMP}.`
const MEMORY = `Seed library notes ${STAMP}: the tomato seeds are on shelf 2.`
const ids = { director: '', worker: '', directorSid: '', workerSid: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

/** The flags only choose what the page draws: pinned on the page, never set on the shared server (page-flags.ts). */
async function flags(page: Page, on: boolean, rules = false): Promise<void> {
  await pinPageFlags(page, { session_context_layers: on, org_rules_panel: rules })
}

/** Home with these sessions as its columns, and the panel of `sid`. */
async function openColumns(page: Page, sid: string): Promise<Locator> {
  await page.addInitScript((cols) => {
    try { sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(cols.map((id) => ({ id, locked: false })))) } catch { /* ignore */ }
  }, [ids.workerSid, ids.directorSid])
  await page.goto('/')
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

async function openMenu(panel: Locator): Promise<Locator> {
  await panel.locator('.session-panel-header .task-kebab-btn').click()
  const menu = panel.page().locator('.task-kebab-menu')
  await expect(menu).toBeVisible()
  return menu
}

async function openReads(page: Page, panel: Locator): Promise<Locator> {
  const menu = await openMenu(panel)
  await openKebabGroup(menu, 'session-kebab-session')
  await menu.getByTestId('session-kebab-context-layers').click()
  const dialog = page.getByTestId('session-context-layers')
  await expect(dialog.getByTestId('scl-start')).toBeVisible({ timeout: 20_000 })
  return dialog
}

async function shot(target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

const layersOf = async (request: import('@playwright/test').APIRequestContext, sid: string) =>
  (await (await request.get(`/api/context/layers?sessionId=${sid}`)).json()) as { start?: { split?: string }; compaction?: { lastAt?: string } }

test.beforeAll(async ({ request }) => {
  test.setTimeout(200_000)
  ids.director = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Seed library ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  ids.worker = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sort the seed list ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.director })).task.id
  // The Director's own ORG rule and memory reach the session of the task below it.
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'rule', text: RULE })
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'memory', text: 'The greenhouse door sticks in the cold.', source: 'notes/greenhouse.md' })
  const put = await request.put(`/api/v1/tasks/${ids.director}/agent-memory`, { data: { content: MEMORY, mode: 'replace' } })
  expect(put.ok(), await put.text()).toBe(true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  ids.workerSid = await startSession(request, ids.worker, fixtureRoot)
  ids.directorSid = await startSession(request, ids.director, fixtureRoot)
  // The spawn recorded where each layer of its prompt begins.
  await expect.poll(async () => (await layersOf(request, ids.workerSid)).start?.split, { timeout: 60_000 }).toBe('recorded')
  // A rule added after the start: its next message is due to carry the change (the hint's on_change).
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'rule', text: LATE_RULE })
})

test.afterAll(async ({ request }) => {
  for (const id of [ids.worker, ids.director]) if (id) await removeTask(request, id)
})

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('flag on: What it reads lists each layer, reads a long one in its own box, and keeps the focus', async ({ page }) => {
    await flags(page, true)
    const panel = await openColumns(page, ids.workerSid)
    const menu = await openMenu(panel)
    await openKebabGroup(menu, 'session-kebab-session')
    await expect(menu.getByTestId('session-kebab-context-layers')).toBeVisible()
    await shot(menu, '0-menu-flag-on')
    await menu.getByTestId('session-kebab-context-layers').click()
    const dialog = page.getByTestId('session-context-layers')
    await expect(dialog.getByTestId('scl-start')).toBeVisible({ timeout: 20_000 })
    // The focus moved in.
    const focusInside = () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="session-context-layers"]'))
    await expect.poll(focusInside).toBe(true)
    const start = dialog.getByTestId('scl-start')
    for (const id of ['opening', 'place', 'charter']) await expect(start.getByTestId(`scl-layer-${id}`)).toContainText(/· [\d.]+k?/)
    await expect(start).toContainText('split where Walnut built each part')
    await expect(start.locator('[data-testid^="scl-layer-unmatched-"]')).toHaveCount(0)
    await shot(dialog, '1-what-it-reads')
    // Tab stays inside.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      expect(await focusInside(), `Tab ${i + 1}`).toBe(true)
    }

    // A long layer reads in its own box; the dialog keeps its height.
    const height = async () => (await dialog.boundingBox())!.height
    const before = await height()
    const charter = start.getByTestId('scl-layer-charter')
    await charter.locator('summary').click()
    const words = charter.getByTestId('scl-text')
    await expect(words).toContainText('## How we work')
    expect(Math.abs((await height()) - before)).toBeLessThan(1)
    const fits = await words.evaluate((el) => ({ scrolls: el.scrollHeight > el.clientHeight + 1, lh: parseFloat(getComputedStyle(el).lineHeight), top: parseFloat(getComputedStyle(el).paddingTop), h: el.clientHeight }))
    expect(fits.scrolls).toBe(true)
    // Cut at a whole line: the box is its top inset and a whole number of lines tall.
    const lines = (fits.h - fits.top) / fits.lh
    expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.05)
    await expect(charter.locator('.am-read')).toHaveAttribute('data-more-below', 'true')
    await shot(dialog, '2-how-we-work-open')
    // At its end the last character reads whole, inside the box, and no fade is left below.
    await words.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await expect(charter.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
    const last = await words.evaluate((el) => {
      const node = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).pop()!
      const text = node.textContent ?? ''
      const end = text.trimEnd().length
      const range = document.createRange()
      range.setStart(node, end - 1)
      range.setEnd(node, end)
      const r = range.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return { bottom: r.bottom, boxBottom: box.bottom, top: r.top, boxTop: box.top }
    })
    expect(last.bottom).toBeLessThanOrEqual(last.boxBottom + 0.5)
    expect(last.top).toBeGreaterThanOrEqual(last.boxTop)
    await shot(dialog, '3-how-we-work-end')
    await charter.locator('summary').click()

    // With its messages: a preview. The rule added after the start rides its next message.
    const messages = dialog.getByTestId('scl-messages')
    await expect(messages.getByTestId('scl-messages-preview')).toContainText('Sent with messages now')
    const rules = messages.getByTestId('scl-msg-hint-org-rules')
    await rules.scrollIntoViewIfNeeded()
    await rules.locator('summary').click()
    await expect(rules.getByTestId('scl-text')).toContainText(LATE_RULE)
    await rules.getByTestId('scl-text').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(dialog, '4-with-its-messages')
    await rules.locator('summary').click()

    // Escape closes it and gives the focus back to the menu's button.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.task-kebab-btn'))).toBe(true)
  })

  test('after a real compaction: when it was, and what Walnut would add now, said as a preview', async ({ page, request }) => {
    await flags(page, true)
    const panel = await openColumns(page, ids.workerSid)
    // The mock CLI compacts as the real one streams it (tests/providers/mock-claude.mjs compaction-test).
    await panel.locator('.chat-input-textarea').click()
    await page.keyboard.type('compaction-test:1:10')
    await page.keyboard.press('Enter')
    await expect.poll(async () => !!(await layersOf(request, ids.workerSid)).compaction?.lastAt, { timeout: 90_000 }).toBe(true)
    const dialog = await openReads(page, panel)
    const compaction = dialog.getByTestId('scl-compaction')
    await expect(compaction.getByTestId('scl-compaction-preview')).toContainText('Last compacted')
    await expect(compaction.getByTestId('scl-compaction-preview')).toContainText('If it compacted now')
    const note = compaction.getByTestId('scl-compact-hook')
    await note.scrollIntoViewIfNeeded()
    await note.locator('summary').click()
    await expect(note.getByTestId('scl-text')).toContainText(RULE)
    await note.getByTestId('scl-text').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(dialog, '5-after-a-compaction')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
  })

  test('both flags on: a Director\'s Memory & instructions reads its own MEMORY.md only', async ({ page }) => {
    await flags(page, true, true)
    const panel = await openColumns(page, ids.directorSid)
    const menu = await openMenu(panel)
    const row = menu.getByTestId('kebab-memory-instructions')
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.click()
    const dlg = page.getByTestId('agent-memory-panel')
    await expect(dlg).toHaveAttribute('data-director', 'true')
    await expect(dlg.getByTestId('am-own-memory-text')).toContainText(MEMORY)
    // No ORG rules editor inside it (its own menu row has them), and no footer: its X closes it.
    await expect(dlg.getByTestId('org-rules')).toHaveCount(0)
    await expect(dlg.getByRole('button', { name: 'Close' })).toHaveCount(1)
    await shot(dlg, '6-director-memory-both-flags')
    await dlg.getByRole('button', { name: 'Close' }).click()
    await expect(dlg).toHaveCount(0)
  })

  test('flag off: neither row is in the menus', async ({ page }) => {
    await flags(page, false)
    const worker = await openColumns(page, ids.workerSid)
    let menu = await openMenu(worker)
    await openKebabGroup(menu, 'session-kebab-session')
    await expect(menu.getByTestId('session-kebab-details')).toBeVisible()
    await expect(menu.getByTestId('session-kebab-context-layers')).toHaveCount(0)
    await shot(menu, '7-flag-off-menu')
    // The same button closes its menu.
    await worker.locator('.session-panel-header .task-kebab-btn').click()
    await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
    const director = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.directorSid}"]`)
    menu = await openMenu(director)
    // The task half loads with the task: its Watch row says it is there.
    await expect(menu.getByTestId('task-kebab-watch').or(menu.getByTestId('kebab-group-dates')).first()).toBeVisible({ timeout: 30_000 })
    await expect(menu.getByTestId('kebab-memory-instructions')).toHaveCount(0)
  })
})

test.describe('phone', () => {
  test.use({ viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent })

  test('the phone\'s session menu has What it reads, by touch; its X closes it', async ({ page }) => {
    await flags(page, true)
    await page.goto(`/?s1=${ids.workerSid}`)
    const overlay = page.locator(`.main-page-session-column.is-mobile-active .session-panel[data-session-id="${ids.workerSid}"]`)
    await expect(overlay).toBeVisible({ timeout: 30_000 })
    await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).tap()
    const row = page.getByTestId('phone-row-context-layers')
    await expect(row).toBeVisible()
    await row.tap()
    const dialog = page.getByTestId('session-context-layers')
    await expect(dialog.getByTestId('scl-start')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="session-context-layers"]'))).toBe(true)
    const charter = dialog.getByTestId('scl-layer-charter')
    await charter.locator('summary').tap()
    await expect(charter.getByTestId('scl-text')).toContainText('## How we work')
    // Inside the screen, side to side.
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.viewport.width + 1)
    await shot(dialog, '8-phone')
    await dialog.getByRole('button', { name: 'Close' }).tap()
    await expect(dialog).toHaveCount(0)
  })
})
