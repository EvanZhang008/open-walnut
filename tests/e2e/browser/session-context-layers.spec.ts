/**
 * "What it reads" on a task session, and a Director's Memory & instructions (experiment
 * session_context_layers; 2026-12-11, the user: "能不能ui上面也能显示要不我都不知道是啥"). Against the
 * fixture's real server, with sessions started for real (its mock CLI answers; the worker's first
 * turn is a big-context-turn, so its transcript holds a real first request's usage):
 *  1. flag on, by keyboard: the session menu has "What it reads"; the dialog takes the focus; Tab
 *     reaches a fold's summary (the shared focus trap counts native summaries), Enter opens it, Tab
 *     reaches its reading box and the keys scroll it to its last line, which reads whole; the keys
 *     at its end go on scrolling the dialog; Tab goes on to the next group; Escape gives the focus
 *     back to the menu's button. "At its start" names its first launch and its time; every size
 *     has its unit; the foot is one line with the measured first request;
 *  2. a wheel reads a layer to its end and the next wheel goes on scrolling the dialog; "With its
 *     messages" is a preview of the next message: an ORG rule added after the start is due on it,
 *     and what only a message calls for is one named line;
 *  3. after a real compaction of the mock CLI, "After a compaction" says when, and still a preview;
 *  4. both flags on: the Director's Memory & instructions reads its own MEMORY.md only, takes the
 *     focus, reaches its fold by Tab, and is closed by its X;
 *  5. flag off: neither row is in the menus;
 *  6. a phone, by touch: the row is on the phone's session menu; a swipe reads a layer to its end and
 *     the next swipe from inside it goes on scrolling the dialog; the foot is one line;
 *  7. keyboard and touch in one walk on a desktop with touch (CONTEXT_LAYERS_VIDEO=1 records it, paced:
 *     the proof video).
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
const FIRST_REQUEST = 70_715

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

/** The whole window, the dialog over the session it reads. */
async function windowShot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

const focusIn = (page: Page, testId: string) => page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${id}"]`), testId)

/** Tab until the focus is on `target` (at most `max` presses): it is in the dialog's Tab order. */
async function tabTo(page: Page, target: Locator, max = 40): Promise<number> {
  const path: string[] = []
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((el) => el === document.activeElement)) return i
    path.push(await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      return a ? `${a.tagName.toLowerCase()}${a.dataset.testid ? `#${a.dataset.testid}` : ''}:${(a.textContent ?? '').trim().slice(0, 24)}` : 'none'
    }))
  }
  throw new Error(`not reached by Tab; the focus went: ${path.join(' > ')}`)
}

/** The reading box's last character, against the box: inside it and whole. */
async function lastLineFits(words: Locator): Promise<boolean> {
  return words.evaluate((el) => {
    const node = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).pop()!
    const text = node.textContent ?? ''
    const end = text.trimEnd().length
    const range = document.createRange()
    range.setStart(node, end - 1)
    range.setEnd(node, end)
    const r = range.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return r.bottom <= box.bottom + 0.5 && r.top >= box.top
  })
}

/**
 * A finger's swipe up from the part of `target` a person sees (inside the dialog, above its pinned
 * foot), as touch points the browser scrolls by, as a person's finger.
 */
async function swipeUp(page: Page, target: Locator, distance: number): Promise<void> {
  const at = await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const dlg = el.closest('[role="dialog"]')!.getBoundingClientRect()
    const foot = el.closest('[role="dialog"]')!.querySelector('.wn-dialog-foot')?.getBoundingClientRect()
    const top = Math.max(r.top, dlg.top)
    const bottom = Math.min(r.bottom, foot ? foot.top : dlg.bottom)
    return { x: r.left + r.width / 2, y: bottom - Math.min(40, (bottom - top) / 2) }
  })
  const cdp = await page.context().newCDPSession(page)
  const x = Math.round(at.x)
  const y0 = Math.round(at.y)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] })
  for (let i = 1; i <= 12; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.round(y0 - (distance * i) / 12) }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

const scrollTopOf = (el: Locator) => el.evaluate((n) => n.scrollTop)

const layersOf = async (request: import('@playwright/test').APIRequestContext, sid: string) =>
  (await (await request.get(`/api/context/layers?sessionId=${sid}`)).json()) as { start?: { split?: string }; compaction?: { lastAt?: string }; firstRequest?: { tokens: number } }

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
  // The worker's first turn reads 70,715 tokens and the mock files its usage in the transcript, as Claude Code does.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `big-context-turn:${FIRST_REQUEST}`, taskId: ids.worker })
  await expect.poll(async () => (ids.workerSid = (await (await request.get(`/api/tasks/${ids.worker}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  ids.directorSid = await startSession(request, ids.director, fixtureRoot)
  // The spawn recorded where each layer of its prompt begins.
  await expect.poll(async () => (await layersOf(request, ids.workerSid)).start?.split, { timeout: 60_000 }).toBe('recorded')
  // Its first request is in its transcript.
  await expect.poll(async () => (await layersOf(request, ids.workerSid)).firstRequest?.tokens, { timeout: 60_000 }).toBe(FIRST_REQUEST)
  // A rule added after the start: its next message is due to carry the change (the hint's on_change).
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'rule', text: LATE_RULE })
})

test.afterAll(async ({ request }) => {
  for (const id of [ids.worker, ids.director]) if (id) await removeTask(request, id)
})

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('flag on, by keyboard: Tab opens a layer, the keys read it to its last line, and the focus goes back', async ({ page }) => {
    await flags(page, true)
    const panel = await openColumns(page, ids.workerSid)
    const menu = await openMenu(panel)
    await openKebabGroup(menu, 'session-kebab-session')
    await expect(menu.getByTestId('session-kebab-context-layers')).toBeVisible()
    await shot(menu, '0-menu-flag-on')
    await menu.getByTestId('session-kebab-context-layers').click()
    const dialog = page.getByTestId('session-context-layers')
    await expect(dialog.getByTestId('scl-start')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => focusIn(page, 'session-context-layers')).toBe(true)
    const start = dialog.getByTestId('scl-start')
    // Every size has its unit, rows and group totals alike.
    for (const id of ['opening', 'place', 'charter']) await expect(start.getByTestId(`scl-layer-${id}`).locator('summary')).toContainText(/· \d+(\.\d)?k? characters$/)
    await expect(start.locator('.scl-group-head .am-count')).toHaveText(/^\d+(\.\d)?k characters$/)
    // Which start: its first launch, and when.
    await expect(start.getByTestId('scl-start-when')).toContainText('The prompt of its latest start: its first launch, ')
    await expect(start.getByTestId('scl-start-when')).toContainText('Split where Walnut built each part')
    await expect(start.locator('[data-testid^="scl-layer-unmatched-"]')).toHaveCount(0)
    // The foot: one line, the measured first request; what it counts opens under it.
    const foot = dialog.getByTestId('scl-first-request')
    await expect(foot).toHaveText('First request: 70,715 tokens, measured.')
    await shot(dialog, '1-what-it-reads')
    await windowShot(page, '9-desktop-window')

    // Tab reaches the How we work fold's summary (a native summary is in the trap's order); Enter opens it.
    const height = async () => (await dialog.boundingBox())!.height
    const before = await height()
    const charter = start.getByTestId('scl-layer-charter')
    await tabTo(page, charter.locator('summary'))
    await page.keyboard.press('Enter')
    await expect(charter).toHaveAttribute('open', '')
    const words = charter.getByTestId('scl-text')
    await expect(words).toContainText('## How we work')
    await expect(charter.getByTestId('scl-detail')).toContainText(/\d{1,3}(,\d{3})* characters\.$/)
    expect(Math.abs((await height()) - before)).toBeLessThan(1)
    const fits = await words.evaluate((el) => ({ scrolls: el.scrollHeight > el.clientHeight + 1, lh: parseFloat(getComputedStyle(el).lineHeight), top: parseFloat(getComputedStyle(el).paddingTop), h: el.clientHeight }))
    expect(fits.scrolls).toBe(true)
    // Cut at a whole line: the box is its top inset and a whole number of lines tall.
    const lines = (fits.h - fits.top) / fits.lh
    expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.05)
    await expect(charter.locator('.am-read')).toHaveAttribute('data-more-below', 'true')
    await shot(dialog, '2-how-we-work-open')
    // Tab into its reading box; the keys scroll it to its end, where the last line reads whole.
    await tabTo(page, words, 3)
    const outer = await scrollTopOf(dialog)
    for (let i = 0; i < 40 && await charter.locator('.am-read').getAttribute('data-more-below'); i++) await page.keyboard.press('PageDown')
    await expect(charter.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
    expect(await lastLineFits(words)).toBe(true)
    await shot(dialog, '3-how-we-work-end')
    // The keys at its end go on scrolling the dialog: no trap.
    await page.keyboard.press('PageDown')
    await expect.poll(() => scrollTopOf(dialog)).toBeGreaterThan(outer)
    // Tab goes on to the next group's rows.
    const messages = dialog.getByTestId('scl-messages')
    await tabTo(page, messages.locator('summary').first(), 12)

    // Escape closes it and gives the focus back to the menu's button.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.task-kebab-btn'))).toBe(true)
  })

  test('with its messages: a preview of the next message, and what only a message calls for, named', async ({ page }) => {
    await flags(page, true)
    const panel = await openColumns(page, ids.workerSid)
    const dialog = await openReads(page, panel)
    // A wheel over a reading box reads it to its end, and the next wheel goes on scrolling the dialog.
    const charter = dialog.getByTestId('scl-layer-charter')
    await charter.locator('summary').click()
    const words = charter.getByTestId('scl-text')
    const box = (await words.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 20 && await charter.locator('.am-read').getAttribute('data-more-below'); i++) await page.mouse.wheel(0, 200)
    await expect(charter.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
    const outer = await scrollTopOf(dialog)
    await expect.poll(async () => { await page.mouse.wheel(0, 200); return scrollTopOf(dialog) }).toBeGreaterThan(outer)
    await charter.locator('summary').click()
    const messages = dialog.getByTestId('scl-messages')
    await expect(messages.getByTestId('scl-messages-preview')).toContainText('Preview of the next message')
    await expect(messages.getByTestId('scl-conditional')).toContainText('Added only when a message calls for it: ')
    await expect(messages.getByTestId('scl-conditional')).toContainText('Changed default instructions')
    // The rule added after the start rides its next message.
    const rules = messages.getByTestId('scl-msg-hint-org-rules')
    await rules.scrollIntoViewIfNeeded()
    await rules.locator('summary').click()
    await expect(rules.getByTestId('scl-text')).toContainText(LATE_RULE)
    await rules.getByTestId('scl-text').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(dialog, '4-with-its-messages')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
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
    // It takes the focus, and Tab reaches its fold's summary (the shared trap).
    await expect.poll(() => focusIn(page, 'agent-memory-panel')).toBe(true)
    await tabTo(page, dlg.getByTestId('am-own-memory').locator('summary'), 6)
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

  test('the phone\'s session menu has What it reads; a swipe reads a layer to its end and the next goes on', async ({ page }) => {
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
    await expect.poll(() => focusIn(page, 'session-context-layers')).toBe(true)
    // The foot is one short line.
    const foot = dialog.getByTestId('scl-first-request')
    await expect(foot).toHaveText('First request: 70,715 tokens, measured.')
    // One line of text (the row itself is a phone's full touch height): its text's line boxes share one top.
    const lines = await foot.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size
    })
    expect(lines).toBe(1)
    const charter = dialog.getByTestId('scl-layer-charter')
    await charter.locator('summary').tap()
    const words = charter.getByTestId('scl-text')
    await expect(words).toContainText('## How we work')
    // Inside the screen, side to side.
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.viewport.width + 1)
    await shot(dialog, '8-phone')
    await windowShot(page, '10-phone-window')
    // A swipe inside the box reads it to its end, where the last line reads whole.
    await words.scrollIntoViewIfNeeded()
    // How we work is some 4,000 px of text at a phone's width: as many swipes as a person needs.
    for (let i = 0; i < 30 && await charter.locator('.am-read').getAttribute('data-more-below'); i++) await swipeUp(page, words, 400)
    await expect(charter.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
    expect(await lastLineFits(words)).toBe(true)
    // The next swipe from inside it goes on scrolling the dialog, toward the next group.
    const outer = await scrollTopOf(dialog)
    await swipeUp(page, words, 300)
    await expect.poll(() => scrollTopOf(dialog)).toBeGreaterThan(outer)
    // A tap while a swipe's glide still runs only stops the glide, as on a phone: tap once it rests.
    await expect.poll(async () => {
      const a = await scrollTopOf(dialog)
      await page.waitForTimeout(200)
      return a === await scrollTopOf(dialog)
    }).toBe(true)
    await dialog.getByRole('button', { name: 'Close' }).tap()
    await expect(dialog).toHaveCount(0)
  })
})

test.describe('keyboard and touch in one walk', () => {
  test('opens from the menu, reads a layer to its end by keyboard and by touch, goes on, closes with the focus back', async ({ browser }) => {
    const size = { width: 1280, height: 800 }
    // CONTEXT_LAYERS_VIDEO=1: the same walk, recorded and paced for a person to follow (the proof video).
    const video = !!process.env.CONTEXT_LAYERS_VIDEO
    const context = await browser.newContext({ viewport: size, hasTouch: true, ...(video ? { recordVideo: { dir: `${SHOTS}/video`, size } } : {}) })
    const page = await context.newPage()
    const beat = async () => { if (video) await page.waitForTimeout(700) }
    try {
      await flags(page, true)
      const panel = await openColumns(page, ids.workerSid)
      await beat()
      const menu = await openMenu(panel)
      await openKebabGroup(menu, 'session-kebab-session')
      await beat()
      await menu.getByTestId('session-kebab-context-layers').click()
      const dialog = page.getByTestId('session-context-layers')
      await expect(dialog.getByTestId('scl-first-request')).toHaveText('First request: 70,715 tokens, measured.', { timeout: 20_000 })
      await beat()
      // By keyboard: Tab to How we work, Enter, Tab into its box, the keys to its last line.
      const charter = dialog.getByTestId('scl-layer-charter')
      await tabTo(page, charter.locator('summary'))
      await beat()
      await page.keyboard.press('Enter')
      await beat()
      const words = charter.getByTestId('scl-text')
      await tabTo(page, words, 3)
      for (let i = 0; i < 40 && await charter.locator('.am-read').getAttribute('data-more-below'); i++) {
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        if (video) await page.waitForTimeout(120)
      }
      expect(await lastLineFits(words)).toBe(true)
      await beat()
      // By touch: USER.md's box read to its end, then the next swipe goes on to the next group.
      const user = dialog.getByTestId('scl-layer-user')
      await user.locator('summary').tap()
      const userWords = user.getByTestId('scl-text')
      await userWords.scrollIntoViewIfNeeded()
      await beat()
      for (let i = 0; i < 8 && await user.locator('.am-read').getAttribute('data-more-below'); i++) { await swipeUp(page, userWords, 250); await beat() }
      expect(await lastLineFits(userWords)).toBe(true)
      for (let i = 0; i < 3; i++) { await swipeUp(page, userWords, 250); await beat() }
      await expect(dialog.getByTestId('scl-messages')).toBeInViewport()
      await beat()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.task-kebab-btn'))).toBe(true)
      await beat()
    } finally {
      await context.close()
    }
  })
})
