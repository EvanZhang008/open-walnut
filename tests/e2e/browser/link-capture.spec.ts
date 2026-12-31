import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs/promises'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { leadForPage, openSessionBoard, showCustomBoard } from './board-view-helpers'
import { leaveFullscreen } from './draft-helpers'
import { goToSessionFolder } from './todo-panel-helpers'
import { reservePort } from './fixture-port'
import { framesDrawn } from './thread-close-motion-helpers'
import type { PageModuleWindow } from './page-modules'

/**
 * Plugin link handlers (`walnut.ui.link`, web/src/plugins/link-handlers.ts and
 * LinkCaptureHost.tsx), as a user meets them.
 *
 * The fixture (link-capture-server.ts) links a plugin that opens
 * `https://*.chat.example.com/archives/*` in its own App, except a workspace it is not
 * signed into (its `accepts` says no) and one channel it cannot read (its `open`
 * returns false). One task carries those links in its description, its session's
 * messages and its Board.
 *
 * What it pins, in every surface: a plain click on a handled link opens the plugin's
 * App on that message (or the thread, for a reply) and never a browser tab; a link the
 * plugin refuses or declines, and a link nobody handles, opens in the default browser;
 * a modifier click goes to the browser; a right-click on a handled link shows Walnut's
 * menu (Open in Team Chat / Open in default browser / Copy link) and not the message's
 * own menu, each row works, and a link nobody handles keeps the browser's menu; the
 * Board frame forwards its clicks and right-clicks the same way.
 */

interface Fixture {
  port: number
  taskId: string
  sessionId: string
  links: { permalink: string; reply: string; unknownWorkspace: string; declined: string; plain: string }
}

const SHOTS = process.env.LINK_CAPTURE_SHOTS ?? '/tmp/link-capture'
const APP_PATH = '/apps/link-capture-fixture~main'
let fixture: Fixture
let child: ChildProcessWithoutNullStreams | null = null

test.setTimeout(240_000)
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 })

test.beforeAll(async () => {
  test.setTimeout(240_000)
  await fs.mkdir(SHOTS, { recursive: true })
  const port = await reservePort()
  let output = ''
  child = spawn(bunRuntime(), ['tests/e2e/browser/link-capture-server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PW_LINK_CAPTURE_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-20_000) })
  child.stderr.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-20_000) })
  fixture = await new Promise<Fixture>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Link capture fixture did not start\n${output.slice(-8000)}`)), 180_000)
    const timer = setInterval(() => {
      const match = /LINK_CAPTURE_READY (\{.*\})/.exec(output)
      if (match) { clearInterval(timer); clearTimeout(deadline); resolve(JSON.parse(match[1]!) as Fixture) }
      else if (child?.exitCode !== null) { clearInterval(timer); clearTimeout(deadline); reject(new Error(`Fixture exited\n${output.slice(-8000)}`)) }
    }, 200)
  })
})

test.afterAll(async () => {
  if (!child || child.exitCode !== null) return
  const exited = new Promise<void>((resolve) => child!.once('exit', () => resolve()))
  child.kill('SIGTERM')
  const graceful = await Promise.race([exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 20_000))])
  if (!graceful) child.kill('SIGKILL')
})

const base = () => `http://127.0.0.1:${fixture.port}`

/** Every outside site lands on a stub, and every window it opens is recorded. */
async function prepare(page: Page, keepTabs = false): Promise<{ errors: string[]; tabs: () => string[]; windows: () => number }> {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const context = page.context()
  await context.route(/^https:\/\/[^/]*example\.(com|org)\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<p>stub</p>' }))
  const opened: string[] = []
  let windows = 0
  context.on('page', (tab) => {
    windows += 1
    // A new tab starts on about:blank before it navigates to the link.
    void tab.waitForURL((url) => url.href !== 'about:blank', { timeout: 15_000 }).catch(() => undefined)
      .then(() => { opened.push(tab.url()); if (!keepTabs) void tab.close() })
  })
  await page.addInitScript(() => {
    try {
      localStorage.setItem('open-walnut-home-chat-visible', '0')
      sessionStorage.removeItem('open-walnut-home-session-columns')
      localStorage.removeItem('open-walnut-layout:home-columns')
    } catch { /* storage off */ }
    // Copy link goes through navigator.clipboard (no desktop bridge here): keep what it wrote.
    const w = window as unknown as { __copied: string[] }
    w.__copied = []
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => { w.__copied.push(text) }, readText: async () => w.__copied.at(-1) ?? '' },
      })
    } catch { /* keep the real one */ }
  })
  await page.goto(`${base()}/`)
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 60_000 })
  // The plugin's web module has loaded once its App is in the Sidebar.
  await expect(page.locator(`a[href="${APP_PATH}"]`).first()).toBeAttached({ timeout: 60_000 })
  return { errors, tabs: () => [...opened], windows: () => windows }
}

async function openDetails(page: Page): Promise<Locator> {
  const row = page.locator(`.todo-panel-item[data-task-id="${fixture.taskId}"]:visible`).first()
  await expect(async () => {
    await page.locator('.todo-search-input').fill('Link capture fixture')
    await expect(row).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 40_000 })
  await row.getByRole('button', { name: 'More actions' }).click()
  await page.locator('.task-kebab-menu:visible').getByText('Task details', { exact: true }).click()
  const modal = page.locator('.task-detail-modal')
  await expect(modal).toBeVisible()
  return modal
}

async function openColumn(page: Page): Promise<Locator> {
  const modal = await openDetails(page)
  await modal.locator(`.todo-detail-session-item[data-session-id="${fixture.sessionId}"]`).click()
  const col = page.locator(`.main-page-session-column[data-column-id="${fixture.sessionId}"]`)
  await expect(col).toBeVisible({ timeout: 30_000 })
  // The details close on the open (a task reference, useOpenTask).
  await expect(page.locator('.task-detail-modal')).toHaveCount(0)
  await expect(col.getByText('link capture answer').first()).toBeVisible({ timeout: 30_000 })
  return col
}

/** The plugin's App is showing this link, opened this way. */
async function expectOpenedInPlugin(page: Page, href: string, via: 'click' | 'menu'): Promise<void> {
  const app = page.getByTestId('link-fixture-app')
  await expect(app).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('link-fixture-href')).toHaveText(href)
  await expect(page.getByTestId('link-fixture-via')).toHaveText(via)
  // Nothing the link was in (a modal, a full-screen panel) is left on top of the App.
  expect(await page.getByTestId('link-fixture-href').evaluate((el) => {
    const box = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2))
  })).toBe(true)
  const at = new URL(await here(page))
  expect(at.pathname).toBe(APP_PATH)
  expect(at.searchParams.get('link')).toBe(href)
}

async function backHome(page: Page): Promise<void> {
  await page.goBack()
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  // Back returns to the screen the link was on, the task details included (the
  // address carries the open task); put them away for the next step.
  const modal = page.locator('.task-detail-modal')
  if (await modal.count()) {
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
  }
  // The Board's full-screen sheet comes back with it too (the details close on a session open
  // now, so nothing else stood over it): leave it, so the task list takes the next click.
  await leaveFullscreen(page)
}

/** The SPA's own address (Playwright's page.url() can trail a pushState). */
const here = (page: Page) => page.evaluate(() => window.location.href)

const linkMenu = (page: Page) => page.getByTestId('link-ctx-menu')

test('a handled link opens in its plugin from a task and a session; the rest go to the browser', async ({ page, browserName }) => {
  const { errors, tabs, windows } = await prepare(page)
  const { links } = fixture

  // ── Task details: the description's permalink opens the plugin on that message ──
  let modal = await openDetails(page)
  await modal.getByRole('link', { name: 'the permalink' }).click()
  await expectOpenedInPlugin(page, links.permalink, 'click')
  await expect(page.getByTestId('link-fixture-channel')).toHaveText('C0123ABCDEF')
  await expect(page.getByTestId('link-fixture-ts')).toHaveText('1700000000123456')
  await expect(page.getByTestId('link-fixture-thread')).toHaveText('')
  // The modal the link was in closed: it does not sit on top of the App.
  await expect(page.locator('.task-detail-modal')).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-1-plugin-from-task.png` })
  await backHome(page)

  // ── Session messages: the reply opens the thread; the bare URL and the user's own message too ──
  const col = await openColumn(page)
  const answer = col.locator('.session-msg-content', { hasText: 'link capture answer' }).last()
  for (let round = 0; round < 3; round++) {
    // Several rounds: the second click after a trip to the App must work like the first.
    await answer.getByRole('link', { name: 'the thread reply' }).click()
    await expectOpenedInPlugin(page, links.reply, 'click')
    await expect(page.getByTestId('link-fixture-thread')).toHaveText('1700000000.123456')
    await backHome(page)
  }
  await col.locator(`a[href="${links.reply}"]`).filter({ hasText: links.reply }).first().click()
  await expectOpenedInPlugin(page, links.reply, 'click')
  await backHome(page)
  // The keyboard: Enter on a focused link is the same click.
  await answer.getByRole('link', { name: 'the permalink' }).focus()
  await page.keyboard.press('Enter')
  await expectOpenedInPlugin(page, links.permalink, 'click')
  await backHome(page)
  await col.locator(`a[href="${links.permalink}"]`).filter({ hasText: links.permalink }).first().click()
  await expectOpenedInPlugin(page, links.permalink, 'click')
  await backHome(page)

  // ── Not the plugin's: another workspace, a declined channel, another site → the default browser ──
  for (const [name, href] of [['unknown workspace', links.unknownWorkspace], ['declined channel', links.declined], ['plain site', links.plain]] as const) {
    const before = tabs().length
    await answer.getByRole('link', { name }).click()
    await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([href])
    expect(new URL(await here(page)).pathname).toBe('/')
  }

  // ── A modifier click is the user asking for the browser ──
  const before = tabs().length
  const windowsBefore = windows()
  await answer.getByRole('link', { name: 'the permalink' }).click({ modifiers: ['ControlOrMeta'] })
  if (browserName === 'webkit') {
    // Walnut leaves this click to the browser, and Playwright's WebKit opens the new
    // page for a modifier click on a native anchor but never loads it (a bare
    // <a target=_blank> does the same). So here the proof is the new window itself.
    await expect.poll(windows, { timeout: 15_000 }).toBe(windowsBefore + 1)
  } else {
    await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.permalink])
  }
  expect(new URL(await here(page)).pathname).toBe('/')
  await expect(page.getByTestId('link-fixture-app')).toHaveCount(0)
  expect(errors).toEqual([])
})

/**
 * Chromium selects nothing on a right-press; WebKit (the Mac app) selects the word
 * under the pointer before `contextmenu` reaches the page, unless the press is inside
 * the selection. This does the same from a window capture listener, which runs before
 * the page's own, so the Chromium run meets the gesture the Mac app does.
 */
async function emulateWebKitRightPressSelect(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.addEventListener('contextmenu', (e) => {
      const sel = window.getSelection()
      const at = document.caretRangeFromPoint(e.clientX, e.clientY)
      if (!sel || !at || at.startContainer.nodeType !== Node.TEXT_NODE) return
      if (sel.rangeCount && !sel.isCollapsed && sel.getRangeAt(0).isPointInRange(at.startContainer, at.startOffset)) return
      const text = at.startContainer.textContent ?? ''
      let a = at.startOffset
      let b = at.startOffset
      while (a > 0 && /\w/.test(text[a - 1]!)) a--
      while (b < text.length && /\w/.test(text[b]!)) b++
      const word = document.createRange()
      word.setStart(at.startContainer, a)
      word.setEnd(at.startContainer, b)
      sel.removeAllRanges()
      sel.addRange(word)
    }, true)
  })
}

test('a right-click on a handled link offers the plugin, the browser and Copy link', async ({ page, browserName }) => {
  const { errors, tabs } = await prepare(page)
  if (browserName === 'chromium') await emulateWebKitRightPressSelect(page)
  const { links } = fixture
  const col = await openColumn(page)
  const answer = col.locator('.session-msg-content', { hasText: 'link capture answer' }).last()
  const permalink = answer.getByRole('link', { name: 'the permalink' })

  await permalink.click({ button: 'right' })
  const menu = linkMenu(page)
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText(['Open in Team Chat', 'Open in default browser', 'Copy link'])
  // Walnut's link menu, not the message's own row menu.
  await expect(page.getByTestId('session-msg-ctx-menu')).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-2-link-menu.png` })
  // Only the link's menu: no text selected under it, so no Pin / Quote / Copy bar
  // (WebKit selects the word under a right-press; link-menu-selection.ts undoes it).
  const selected = () => page.evaluate(() => window.getSelection()?.toString() ?? '')
  expect(await selected()).toBe('')
  await page.waitForTimeout(700) // past the selection bar's own settle delay
  await expect(page.getByTestId('quote-pin-pill')).toHaveCount(0)
  // Escape closes it and leaves everything where it was.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // A selection the user makes still gets its bar, and a right-click on a link inside
  // it keeps it.
  const item = answer.locator('li', { hasText: 'Message:' })
  const box = (await item.boundingBox())!
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByTestId('quote-pin-pill')).toBeVisible({ timeout: 5_000 })
  const own = await selected()
  expect(own).toContain('the permalink')
  await permalink.click({ button: 'right' })
  await expect(menu).toBeVisible()
  expect(await selected()).toBe(own)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await expect(page.getByTestId('quote-pin-pill')).toHaveCount(0)

  // Open in default browser
  let before = tabs().length
  await permalink.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Open in default browser' }).click()
  await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.permalink])
  await expect(menu).toHaveCount(0)
  expect(new URL(await here(page)).pathname).toBe('/')

  // Copy link
  await permalink.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Copy link' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([links.permalink])

  // Open in Team Chat
  before = tabs().length
  await permalink.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Open in Team Chat' }).click()
  await expectOpenedInPlugin(page, links.permalink, 'menu')
  expect(tabs().slice(before)).toEqual([])
  await backHome(page)

  // A link nobody handles keeps the browser's own menu: no Walnut link menu.
  // Last on purpose: Playwright's WebKit then holds its native menu open, and no
  // later click reaches the page (Escape does not close it).
  await answer.getByRole('link', { name: 'plain site' }).click({ button: 'right' })
  await expect(menu).toHaveCount(0)
  expect(errors).toEqual([])
})

test('the Board frame forwards its link clicks and right-clicks to the same handlers', async ({ page }) => {
  // The Board tab is a lead's: the fixture task gets an open subtask in this page's task list only.
  await leadForPage(page, fixture.taskId)
  const { errors, tabs } = await prepare(page)
  const { links } = fixture
  const html = `<h2>Links</h2><p><a class="perm" href="${links.permalink}">board permalink</a></p>`
    + `<p><a class="plain" href="${links.plain}">board plain</a></p>`
  const put = await fetch(`${base()}/api/v1/tasks/${fixture.taskId}/board`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html }),
  })
  expect(put.status, await put.text()).toBe(200)

  const openBoard = async () => {
    const col = await openColumn(page)
    const pane = await openSessionBoard(page, col)
    await showCustomBoard(pane)
    const frame = page.frameLocator('.task-board-frame')
    await expect(frame.locator('a.perm')).toBeVisible({ timeout: 15_000 })
    return frame
  }

  let frame = await openBoard()
  await frame.locator('a.perm').click()
  await expectOpenedInPlugin(page, links.permalink, 'click')
  await backHome(page)

  frame = await openBoard()
  // A script on the board cannot open a link: a synthetic click does nothing.
  let before = tabs().length
  await frame.locator('a.perm').evaluate((a) => (a as HTMLAnchorElement).click())
  await page.waitForTimeout(500)
  expect(new URL(await here(page)).pathname).toBe('/')
  expect(tabs().slice(before)).toEqual([])
  before = tabs().length
  await frame.locator('a.plain').click()
  await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.plain])
  before = tabs().length
  await frame.locator('a.perm').click({ modifiers: ['ControlOrMeta'] })
  await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.permalink])
  expect(new URL(await here(page)).pathname).toBe('/')

  // Right-click in the frame: the console's menu, at the link.
  const link = frame.locator('a.perm')
  await link.click({ button: 'right' })
  const menu = linkMenu(page)
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText(['Open in Team Chat', 'Open in default browser', 'Copy link'])
  const linkBox = (await page.locator('.task-board-frame').boundingBox())!
  const menuBox = (await menu.boundingBox())!
  expect(menuBox.x).toBeGreaterThanOrEqual(linkBox.x - 1)
  expect(menuBox.y).toBeGreaterThanOrEqual(linkBox.y - 1)
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-3-board-menu.png` })
  await menu.getByRole('menuitem', { name: 'Copy link' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([links.permalink])

  // A link nobody handles gets the menu without the plugin row.
  await frame.locator('a.plain').click({ button: 'right' })
  await expect(menu.getByRole('menuitem')).toHaveText(['Open in default browser', 'Copy link'])
  await page.keyboard.press('Escape')

  await link.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Open in Team Chat' }).click()
  await expectOpenedInPlugin(page, links.permalink, 'menu')
  expect(errors).toEqual([])
})

test('the notes editor opens a handled link in its plugin, once', async ({ page }) => {
  const { errors, tabs } = await prepare(page)
  const { links } = fixture
  await page.locator('.sidebar-nav a[href^="/notes"]').first().click()
  await page.locator('.notes-tree-file', { hasText: 'Chat links' }).first().click()
  const editor = page.locator('.notes-editor-pane .ProseMirror').first()
  await expect(editor.getByRole('link', { name: 'the thread reply' })).toBeVisible({ timeout: 30_000 })
  const before = tabs().length
  await editor.getByRole('link', { name: 'the thread reply' }).click()
  await expectOpenedInPlugin(page, links.reply, 'click')
  await expect(page.getByTestId('link-fixture-thread')).toHaveText('1700000000.123456')
  await page.goBack()
  await expect(editor.getByRole('link', { name: 'the permalink' })).toBeVisible({ timeout: 30_000 })
  // A right-click brings up the link's menu and opens nothing by itself.
  await editor.getByRole('link', { name: 'the permalink' }).click({ button: 'right' })
  await expect(linkMenu(page).getByRole('menuitem')).toHaveText(['Open in Team Chat', 'Open in default browser', 'Copy link'])
  await framesDrawn(page)
  await expect(linkMenu(page)).toBeVisible()
  expect(new URL(await here(page)).pathname).toMatch(/^\/notes/)
  await page.keyboard.press('Escape')
  // A modifier click in the editor goes to the browser, as everywhere else.
  await editor.getByRole('link', { name: 'the permalink' }).click({ modifiers: ['ControlOrMeta'] })
  await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.permalink])
  expect(new URL(await here(page)).pathname).toMatch(/^\/notes/)
  await editor.getByRole('link', { name: 'plain site' }).click()
  await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.permalink, links.plain])
  // The editor took the click; the page's own capture did not open it a second time.
  await page.waitForTimeout(500)
  expect(tabs().slice(before)).toEqual([links.permalink, links.plain])
  expect(errors).toEqual([])
})

test.describe('phone layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a link in the task details opens the plugin, and closing the details does not undo it', async ({ page }) => {
    const { errors, tabs } = await prepare(page)
    const { links } = fixture
    // A phone opens on the chat layer; its Back leads to the board.
    const back = page.locator('.phone-topbar').getByRole('button', { name: 'Back' })
    if (await back.isVisible().catch(() => false)) await back.click()
    const row = page.getByRole('button', { name: /Link capture fixture task/ }).first()
    await expect(row).toBeVisible({ timeout: 40_000 })
    await row.getByRole('button', { name: 'More actions' }).click()
    await page.locator('.task-kebab-menu:visible').getByText('Task details', { exact: true }).click()
    const modal = page.locator('.task-detail-modal')
    await expect(modal).toBeVisible()
    await modal.getByRole('link', { name: 'the permalink' }).click()
    await expectOpenedInPlugin(page, links.permalink, 'click')
    await expect(modal).toHaveCount(0)
    // The details' history back has landed; the App is still the page.
    await page.waitForTimeout(800)
    expect(new URL(await here(page)).pathname).toBe(APP_PATH)
    await expect(page.getByTestId('link-fixture-app')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-4-phone-plugin.png` })
    expect(tabs()).toEqual([])
    expect(errors).toEqual([])
  })
})

// Last on purpose: the column it opens stays open on the Files tab (the layout is kept).
test('the HTML preview\'s page hands its links to the same handlers: a click opens the plugin, a right-click its menu', async ({ page }) => {
  const { errors, tabs } = await prepare(page)
  const { links } = fixture
  const col = await openColumn(page)
  await col.getByRole('button', { name: 'Files' }).first().click()
  const explorer = col.locator('.session-file-explorer')
  await expect(explorer).toBeVisible({ timeout: 10_000 })
  // Files opens on the host's HOME; the report sits in the session's folder.
  await goToSessionFolder(explorer)
  await explorer.locator('.sfe-name', { hasText: 'links.html' }).click()
  const inner = col.frameLocator('iframe.fv-html-preview')
  await expect(inner.locator('h1')).toHaveText('Report links', { timeout: 15_000 })
  // The page runs in an origin of its own: the console's menu comes through its bridge.
  expect(await inner.locator('body').evaluate(() => self.origin)).toBe('null')
  const handled = inner.locator('#handled')
  await handled.hover()
  await page.waitForTimeout(300) // the page asks the console whether a plugin takes it
  await handled.click({ button: 'right' })
  const menu = linkMenu(page)
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText(['Open in Team Chat', 'Open in default browser', 'Copy link'])
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-4-preview-link-menu.png` })
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // A plain click opens the plugin, never a tab.
  const before = tabs().length
  await handled.click()
  await expectOpenedInPlugin(page, links.permalink, 'click')
  expect(tabs().slice(before)).toEqual([])
  expect(errors).toEqual([])
})

test('a link in an interactive block opens in its plugin, and a script cannot open one by itself', async ({ page }) => {
  const { errors, tabs } = await prepare(page)
  const { links } = fixture
  const col = await openColumn(page)
  const block = col.frameLocator('iframe.rich-island')
  await expect(block.locator('#handled')).toBeVisible({ timeout: 30_000 })
  // A script's own click: nothing opens.
  await block.locator('#handled').evaluate((a) => (a as HTMLAnchorElement).click())
  await framesDrawn(page)
  await expect(page.getByTestId('link-fixture-app')).toHaveCount(0)
  // Nor by saying a link was pressed while the user is busy elsewhere in the page: the frame holds no trace of the nonce.
  await col.locator('textarea').first().click()
  expect(await page.evaluate(() => navigator.userActivation.isActive)).toBe(true)
  await page.evaluate(() => {
    const w = window as unknown as { __said: number }
    w.__said = 0
    window.addEventListener('message', (e) => { if ((e.data as { t?: string } | null)?.t === 'wn-island-link') w.__said++ })
  })
  const said = await block.locator('body').evaluate((_, href) => {
    const page = document.documentElement.outerHTML
    const key = /var k="([^"]+)"/.exec(page)?.[1]
    window.parent.postMessage({ t: 'wn-island-link', k: key, n: key, href, menu: false, browser: false, x: 1, y: 1 }, '*')
    return { key, runtime: page.includes('wn-island-link') }
  }, links.permalink)
  expect(said).toEqual({ key: expect.any(String), runtime: false })
  // The page heard it, and did nothing.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __said: number }).__said)).toBe(1)
  await framesDrawn(page)
  await expect(page.getByTestId('link-fixture-app')).toHaveCount(0)
  await block.locator('#handled').click()
  await expectOpenedInPlugin(page, links.permalink, 'click')
  await backHome(page)
  // A site no plugin takes opens in the browser, and the block's page is still there.
  const before = tabs().length
  await block.locator('#plain').click()
  await expect.poll(() => tabs().slice(before), { timeout: 15_000 }).toEqual([links.plain])
  await expect(block.locator('#plain')).toBeVisible()
  // Right-click: the same link menu as on a link in the words.
  await block.locator('#handled').click({ button: 'right' })
  await expect(linkMenu(page).getByRole('menuitem')).toHaveText(['Open in Team Chat', 'Open in default browser', 'Copy link'])
  await linkMenu(page).getByRole('menuitem', { name: 'Open in Team Chat' }).click()
  await expectOpenedInPlugin(page, links.permalink, 'menu')
  expect(errors).toEqual([])
})

for (const deferred of [false, true]) {
  test(`a link in an HTML letter opens in its plugin, in the window the letter is in, deferred=${deferred}`, async ({ page, request, context }) => {
    const { permalink, plain, unknownWorkspace, declined } = fixture.links
    const subject = `HTML letter links ${deferred}`
    const html = `<p><a href="${permalink.replaceAll('&', '&amp;')}">the message</a></p><p>${permalink.replaceAll('&', '&amp;')}</p><p><a href="${unknownWorkspace}">elsewhere</a> <a href="${declined}">refused</a></p>`
      + `<p><a href="${plain}">a site</a></p>${deferred ? `<p>${'Long report. '.repeat(100_000)}</p>` : ''}`
    const sent = await request.post(`${base()}/api/v1/human-inbox`, { data: { subject, type: 'info', user_asked: true, text: 'Links', html } })
    expect(sent.ok(), await sent.text()).toBeTruthy()

    const { errors, tabs } = await prepare(page, true)
    const openLetter = async () => {
      await page.getByRole('button', { name: /^Notifications/ }).click()
      const center = page.locator('.notification-panel')
      await center.locator('.nfc-rail-btn').filter({ hasText: 'Inbox' }).click()
      await center.locator('.hib-row').filter({ hasText: subject }).locator('.hib-subject').click()
      const frame = page.frameLocator('.hib-reader .hib-html-frame')
      await expect(frame.getByText('the message', { exact: true })).toBeVisible({ timeout: 60_000 })
      return frame
    }
    // Twice, and the address in plain text once: each opens here, and the tab the press opened closes itself.
    for (const name of ['the message', 'the message', permalink]) {
      const frame = await openLetter()
      const link = frame.getByRole('link', { name, exact: true })
      if (name !== permalink) await expect(link).toHaveAttribute('title', permalink)
      if (name === permalink) await page.screenshot({ path: `${SHOTS}/letter-${deferred}.png` })
      await link.click()
      await expectOpenedInPlugin(page, permalink, 'click')
      await expect.poll(() => context.pages().length, { timeout: 15_000 }).toBe(1)
      await page.locator('a[href="/"]').first().click()
      await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 60_000 })
    }
    // A site nobody handles, a workspace the plugin is not signed in to and a link it refuses: the link itself, in the one tab the press opened.
    const frame = await openLetter()
    for (const [name, href] of [['a site', plain], ['elsewhere', unknownWorkspace], ['refused', declined]] as const) {
      const tab = context.waitForEvent('page')
      await frame.getByRole('link', { name, exact: true }).click()
      await (await tab).waitForURL(href, { timeout: 30_000 })
      expect(context.pages()).toHaveLength(2)
      await (await tab).close()
    }
    // The plugin goes away while the letter is open: the same link is the browser's again.
    await page.evaluate(async () => {
      const modules = (window as unknown as PageModuleWindow).__walnutPageModules
      const { removeLinkHandlersOf } = await modules['/src/plugins/link-handlers.ts']!() as { removeLinkHandlersOf(id: string): void }
      removeLinkHandlersOf('link-capture-fixture')
    })
    const link = page.frameLocator('.hib-reader .hib-html-frame').getByRole('link', { name: 'the message', exact: true })
    await expect(link).toHaveAttribute('href', permalink, { timeout: 60_000 })
    const tab = context.waitForEvent('page')
    await link.click()
    await (await tab).waitForURL(permalink, { timeout: 30_000 })
    expect(tabs().filter((one) => one.includes('/apps/'))).toEqual([])
    expect(errors).toEqual([])
  })
}
