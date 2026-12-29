/**
 * "What it reads" on a task session, and a Director's Memory & instructions (experiment
 * session_context_layers): the UI shows what a session reads, which is otherwise unknown. Against the
 * fixture's real server, with sessions started for real (its mock CLI answers; the worker's first
 * turn is a big-context-turn, so its transcript holds a real first request's usage):
 *  1. flag on, by keyboard: the session menu has "What it reads"; the dialog takes the focus and its
 *     pinned subtitle names the task; Tab reaches a fold's summary (the shared focus trap counts native
 *     summaries) with the shared disclosure ring, scrolled clear of the body's fades; Enter opens it,
 *     Tab reaches its reading box and the keys scroll it to its last line, which reads whole; the keys
 *     at its end go on scrolling the body (head and foot are outside it, its fades inside); Tab goes
 *     on to the next group; Escape gives the focus back to the menu's button. "Recorded start prompt"
 *     names its first launch and its time; every size has its unit, in one trailing column; the foot
 *     is one line with the measured first request's input tokens;
 *  2. a wheel reads a layer to its end and the next wheel goes on scrolling the body; "With its
 *     messages" is a preview of the next message read whole: an ORG rule added after the start is due
 *     on it, the changed-instructions notice is a row when due or "none due", and what only a message
 *     calls for is one named line;
 *  3. after a real compaction of the mock CLI, "After a compaction" says when, and still a preview;
 *  4. both flags on: the Director's Memory & instructions reads its own MEMORY.md only, in the shared
 *     reading box: Tab reaches its fold and its box, the keys read the long file to its end, and Escape
 *     gives the focus back to the menu's button;
 *  5. flag off: neither row is in the menus;
 *  6. a phone, by touch: the row is on the phone's session menu; a swipe reads a layer to its end and
 *     the next swipe from inside it goes on scrolling the body; the foot is one line; the Director's
 *     panel is a phone layer with 44 px targets;
 *  7. keyboard and touch in one walk on a desktop with emulated touch, and a touch walk at a phone's
 *     width (CONTEXT_LAYERS_VIDEO=1 records both, paced: the proof videos).
 * The fixture is shared: this file makes its own project and tasks, and pins the flags on its page only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { openKebabGroup } from './kebab-group-helpers'
import { removeTask, send, startSession } from './lead-threads-helpers'
import { pinPageFlags } from './page-flags'
import { PHONE, findSmallTargets } from './phone-helpers'
import { expectDialogTitleType } from './dialog-title'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden ${STAMP}`
const SHOTS = process.env.CONTEXT_LAYERS_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/context-inspector`
const RULE = `Water the seed trays before noon ${STAMP}.`
const LATE_RULE = `Label each tray with its sowing date ${STAMP}.`
const MEMORY = `Seed library notes ${STAMP}: the tomato seeds are on shelf 2.`
/** Long enough to scroll in its reading box: the Director's panel is read to its last line. */
const MEMORY_FILE = [MEMORY, ...Array.from({ length: 40 }, (_, i) => `- Tray ${i + 1}: sown in week ${(i % 12) + 1}, water every ${(i % 3) + 1} days.`), `Last line of the seed notes ${STAMP}.`].join('\n')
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
/** The dialog's scrolling body: its head and foot are outside it (MemoryFold.tsx ScrollBody). */
const bodyOf = (dialog: Locator) => dialog.locator('.am-body')

/** The focused element sits clear of the body's fades (24 px) at both edges, and the head is not over it. */
async function focusClearOfEdges(page: Page, dialog: Locator): Promise<{ clear: boolean; detail: string }> {
  return dialog.evaluate((dlg) => {
    const body = dlg.querySelector('.am-body')!.getBoundingClientRect()
    const head = dlg.querySelector('.am-head')!.getBoundingClientRect()
    const a = (document.activeElement as HTMLElement).getBoundingClientRect()
    const clear = a.top >= body.top + 24 - 0.5 && Math.min(a.bottom, a.top + 44) <= body.bottom - 24 + 0.5 && head.bottom <= body.top + 0.5
    return { clear, detail: JSON.stringify({ body: [body.top, body.bottom], head: head.bottom, focus: [a.top, a.bottom] }) }
  })
}

/** The shared disclosure ring (choice-controls.css .wn-disclosure:focus-visible), never the browser's outline. */
const ringOf = (page: Page) => page.evaluate(() => {
  const cs = getComputedStyle(document.activeElement as HTMLElement)
  return { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset }
})

const layersOf = async (request: import('@playwright/test').APIRequestContext, sid: string) =>
  (await (await request.get(`/api/context/layers?sessionId=${sid}`)).json()) as { start?: { split?: string }; compaction?: { lastAt?: string }; firstRequest?: { tokens: number } }

test.beforeAll(async ({ request }) => {
  test.setTimeout(200_000)
  ids.director = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Seed library ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  ids.worker = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sort the seed list ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.director })).task.id
  // The Director's own ORG rule and memory reach the session of the task below it.
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'rule', text: RULE })
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'memory', text: 'The greenhouse door sticks in the cold.', source: 'notes/greenhouse.md' })
  const put = await request.put(`/api/v1/tasks/${ids.director}/agent-memory`, { data: { content: MEMORY_FILE, mode: 'replace' } })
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
    // Its head has the task's name under the title: the close key stays level with the title.
    await expectDialogTitleType(dialog.locator('.am-head .app-modal-title'), 'What it reads')
    await expect.poll(() => focusIn(page, 'session-context-layers')).toBe(true)
    const start = dialog.getByTestId('scl-start')
    // The pinned subtitle names the session's task.
    await expect(dialog.getByTestId('scl-task')).toHaveText(`Sort the seed list ${STAMP}`)
    // Every size has its unit, rows and group totals alike, in one trailing column.
    for (const id of ['opening', 'place', 'charter']) await expect(start.getByTestId(`scl-layer-${id}`).locator('summary .scl-size')).toHaveText(/^\d+(\.\d)?k? characters$/)
    await expect(start.getByTestId('scl-recorded').locator('.am-count')).toHaveText(/^\d+(\.\d)?k characters$/)
    const rights = await start.locator('.scl-list > .am-fold > summary .scl-size').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().right)))
    expect(rights.length).toBeGreaterThan(2)
    expect(new Set(rights).size, rights.join(',')).toBe(1)
    // The recorded start prompt says where it is from: its first launch, and when.
    await expect(start.getByTestId('scl-recorded')).toContainText('Recorded start prompt')
    await expect(start.getByTestId('scl-start-when')).toHaveText(/^First launch, .+\. Split where Walnut built each part\.$/)
    await expect(start.locator('[data-testid^="scl-layer-unmatched-"]')).toHaveCount(0)
    // The foot: one line, the measured first request; what it counts opens under it.
    const foot = dialog.getByTestId('scl-first-request')
    await expect(foot).toHaveText('First request: 70,715 input tokens')
    await shot(dialog, '1-what-it-reads')
    await windowShot(page, '9-desktop-window')

    // Tab reaches the How we work fold's summary (a native summary is in the trap's order); Enter opens it.
    const height = async () => (await dialog.boundingBox())!.height
    const before = await height()
    const charter = start.getByTestId('scl-layer-charter')
    await tabTo(page, charter.locator('summary'))
    // The shared disclosure ring, and the focused row scrolled clear of the body's edges.
    expect(await ringOf(page)).toEqual({ style: 'solid', width: '2px', offset: '-2px' })
    const clear = await focusClearOfEdges(page, dialog)
    expect(clear.clear, clear.detail).toBe(true)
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
    const body = bodyOf(dialog)
    const outer = await scrollTopOf(body)
    for (let i = 0; i < 40 && await charter.locator('.am-read').getAttribute('data-more-below'); i++) await page.keyboard.press('PageDown')
    await expect(charter.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
    expect(await lastLineFits(words)).toBe(true)
    // The body has more above now: its fade is inside it, the heading is outside and untouched.
    await expect(dialog.locator('.am-body-wrap')).toHaveAttribute('data-more-above', 'true')
    await shot(dialog, '3-how-we-work-end')
    // The keys at its end go on scrolling the body: no trap.
    await page.keyboard.press('PageDown')
    await expect.poll(() => scrollTopOf(body)).toBeGreaterThan(outer)
    // Tab goes on to the next group's rows, each scrolled clear of the body's edges.
    const messages = dialog.getByTestId('scl-messages')
    await tabTo(page, messages.locator('summary').first(), 12)
    const next = await focusClearOfEdges(page, dialog)
    expect(next.clear, next.detail).toBe(true)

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
    const outer = await scrollTopOf(bodyOf(dialog))
    await expect.poll(async () => { await page.mouse.wheel(0, 200); return scrollTopOf(bodyOf(dialog)) }).toBeGreaterThan(outer)
    await charter.locator('summary').click()
    const messages = dialog.getByTestId('scl-messages')
    await expect(messages.getByTestId('scl-messages-preview')).toContainText('Preview of the next message')
    await expect(messages.getByTestId('scl-conditional')).toContainText('Added only when a message calls for it: ')
    // Read whole: no partial or unavailable line; the changed-instructions notice is its own row when due, else "none due".
    await expect(messages.getByTestId('scl-messages-state')).toHaveCount(0)
    await expect(messages.getByTestId('scl-notice-none').or(messages.getByTestId('scl-msg-notice'))).toBeVisible()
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
    await expect(compaction.getByTestId('scl-compaction-state')).toHaveCount(0)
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
    await expectDialogTitleType(dlg.locator('.am-head .app-modal-title'), 'a Director\'s Memory & instructions')
    const words = dlg.getByTestId('am-own-memory-text')
    await expect(words).toContainText(MEMORY)
    // No ORG rules editor inside it (its own menu row has them), and no footer: its X closes it.
    await expect(dlg.getByTestId('org-rules')).toHaveCount(0)
    await expect(dlg.getByRole('button', { name: 'Close' })).toHaveCount(1)
    await shot(dlg, '6-director-memory-both-flags')
    // By keyboard: it takes the focus, Tab reaches its fold's summary and then its reading box (the
    // shared ReadingArea), and the keys read the long file to its last line, which reads whole.
    await expect.poll(() => focusIn(page, 'agent-memory-panel')).toBe(true)
    await tabTo(page, dlg.getByTestId('am-own-memory').locator('summary'), 6)
    await tabTo(page, words, 3)
    const read = dlg.locator('.am-read')
    await expect(read).toHaveAttribute('data-more-below', 'true')
    for (let i = 0; i < 40 && await read.getAttribute('data-more-below'); i++) await page.keyboard.press('PageDown')
    await expect(read).not.toHaveAttribute('data-more-below', 'true')
    await expect(words).toContainText(`Last line of the seed notes ${STAMP}.`)
    expect(await lastLineFits(words)).toBe(true)
    await shot(dlg, '6b-director-memory-end')
    // Escape closes it and the focus goes back to the menu's button that opened it.
    await page.keyboard.press('Escape')
    await expect(dlg).toHaveCount(0)
    await expect.poll(() => page.evaluate((sid) => !!document.activeElement?.closest(`.session-panel[data-session-id="${sid}"] .task-kebab-btn`), ids.directorSid)).toBe(true)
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
    await expect(foot).toHaveText('First request: 70,715 input tokens')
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
    const body = bodyOf(dialog)
    const outer = await scrollTopOf(body)
    await swipeUp(page, words, 300)
    await expect.poll(() => scrollTopOf(body)).toBeGreaterThan(outer)
    // A tap while a swipe's glide still runs only stops the glide, as on a phone: tap once it rests.
    await expect.poll(async () => {
      const a = await scrollTopOf(body)
      await page.waitForTimeout(200)
      return a === await scrollTopOf(body)
    }).toBe(true)
    await dialog.getByRole('button', { name: 'Close' }).tap()
    await expect(dialog).toHaveCount(0)
  })
  test('both flags on, on a phone: the Director\'s panel is a phone layer, its fold a full touch row', async ({ page }) => {
    await flags(page, true, true)
    await page.goto(`/?s1=${ids.directorSid}`)
    const overlay = page.locator(`.main-page-session-column.is-mobile-active .session-panel[data-session-id="${ids.directorSid}"]`)
    await expect(overlay).toBeVisible({ timeout: 30_000 })
    await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).tap()
    const row = page.getByTestId('kebab-memory-instructions')
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.tap()
    const dlg = page.getByTestId('agent-memory-panel')
    await expect(dlg.getByTestId('am-own-memory-text')).toContainText(MEMORY)
    // The shared phone layer: its fold's summary and its X take the 44 px touch targets.
    await expect(page.locator('.app-modal-overlay.is-phone-layer').filter({ has: dlg })).toHaveCount(1)
    expect((await dlg.getByTestId('am-own-memory').locator('summary').boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect((await findSmallTargets(page, '[data-testid="agent-memory-panel"]')).map((t) => t.label)).toEqual([])
    await dlg.getByRole('button', { name: 'Close' }).tap()
    await expect(dlg).toHaveCount(0)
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
      await expect(dialog.getByTestId('scl-first-request')).toHaveText('First request: 70,715 input tokens', { timeout: 20_000 })
      await beat()
      // By keyboard: Tab to How we work, Enter, Tab into its box, the keys to its last line.
      const charter = dialog.getByTestId('scl-layer-charter')
      await tabTo(page, charter.locator('summary'))
      await beat()
      await page.keyboard.press('Enter')
      await beat()
      const words = charter.getByTestId('scl-text')
      await tabTo(page, words, 3)
      // Arrow keys scroll a line at a time and their smooth scrolls can merge when pressed fast: as many
      // presses as it takes, then the end is checked once the scroll has settled.
      for (let i = 0; i < 200 && await charter.locator('.am-read').getAttribute('data-more-below'); i++) {
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowDown')
        if (video) await page.waitForTimeout(120)
      }
      await expect(charter.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
      await expect.poll(() => lastLineFits(words)).toBe(true)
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

  test('a phone, by touch: opens from the phone menu, reads a layer to its end, goes on, closes', async ({ browser }) => {
    // CONTEXT_LAYERS_VIDEO=1: recorded at the phone's width and paced, under 30 s (the phone proof video).
    const video = !!process.env.CONTEXT_LAYERS_VIDEO
    const context = await browser.newContext({
      viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent,
      ...(video ? { recordVideo: { dir: `${SHOTS}/video-phone` } } : {}),
    })
    const page = await context.newPage()
    const beat = async () => { if (video) await page.waitForTimeout(600) }
    try {
      await flags(page, true)
      await page.goto(`/?s1=${ids.workerSid}`)
      await expect(page.locator(`.main-page-session-column.is-mobile-active .session-panel[data-session-id="${ids.workerSid}"]`)).toBeVisible({ timeout: 30_000 })
      await beat()
      await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).tap()
      await beat()
      await page.getByTestId('phone-row-context-layers').tap()
      const dialog = page.getByTestId('session-context-layers')
      await expect(dialog.getByTestId('scl-first-request')).toHaveText('First request: 70,715 input tokens', { timeout: 20_000 })
      await beat()
      const user = dialog.getByTestId('scl-layer-user')
      await user.locator('summary').tap()
      const words = user.getByTestId('scl-text')
      await words.scrollIntoViewIfNeeded()
      await beat()
      for (let i = 0; i < 10 && await user.locator('.am-read').getAttribute('data-more-below'); i++) { await swipeUp(page, words, 300); await beat() }
      await expect(user.locator('.am-read')).not.toHaveAttribute('data-more-below', 'true')
      expect(await lastLineFits(words)).toBe(true)
      // The next swipes from inside it go on scrolling the body, to the next group.
      for (let i = 0; i < 3 && !(await dialog.getByTestId('scl-messages').evaluate((el) => el.getBoundingClientRect().top < innerHeight * 0.6)); i++) { await swipeUp(page, words, 300); await beat() }
      await expect(dialog.getByTestId('scl-messages')).toBeInViewport()
      await beat()
      // A tap while a swipe's glide still runs only stops the glide: tap once it rests.
      const body = bodyOf(dialog)
      await expect.poll(async () => {
        const a = await scrollTopOf(body)
        await page.waitForTimeout(200)
        return a === await scrollTopOf(body)
      }).toBe(true)
      await dialog.getByRole('button', { name: 'Close' }).tap()
      await expect(dialog).toHaveCount(0)
      await beat()
    } finally {
      await context.close()
    }
  })
})
