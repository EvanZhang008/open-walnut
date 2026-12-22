import { bunRuntime } from '../../helpers/bun-runtime.js'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from './shortcut-test-fixture'
import { type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { openChatOnLoad } from './draft-helpers'
import { backToApps, openPluginDetail } from './apps-store-helpers'
import { withCssColor } from './css-color'
// The first wait on this spec's own server allows for its cold Vite boot (COLD_SHELL_MS).
import { expandSidebar } from './plugin-update-fixture'
import { reservePort } from './fixture-port'

const SCREENSHOT_DIR = '/tmp/walnut-plugin-demo'
/** Where the update-status design shots land (light, dark, narrow); read by the reviewers. */
const UPDATE_SHOT_DIR = '/tmp/plugin-update-ux/after'
const execFileAsync = promisify(execFile)
/** The header after a clean check: the age of the check, said in a sentence (timeAgo long). */
const CHECKED_AT = /^Checked (just now|\d+ min ago)$/
let child: ChildProcessWithoutNullStreams | null = null
let fixturePort = 0
let fixtureHome = ''
let output = ''

test.setTimeout(240_000)
test.describe.configure({ mode: 'serial' })

/**
 * An App draws only inside its own box (web/src/plugins/plugin-bounds.ts): a fixed overlay, a
 * modal dialog and a popover it opens never cover the sidebar, and fullscreen is refused. The
 * report: an App's pause screen covered the whole window, the sidebar included. A menu placed in
 * window coordinates (how Walnut's own context menus inside an App are placed) stays where it was
 * put, the box scrolled or not.
 */
async function expectAppStaysInItsBox(page: Page): Promise<void> {
  const seen = await page.getByTestId('app-host-native').evaluate(async (box) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
    }
    const b = box.getBoundingClientRect()
    const outside = { x: Math.round(b.left / 2), y: Math.round(b.top + b.height / 2) }
    const inside = { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }

    // A full-window overlay at the top z-index: drawn and clicked only inside the box.
    const fixed = document.createElement('div')
    Object.assign(fixed.style, { position: 'fixed', inset: '0', zIndex: '2147483647', background: 'rgba(255,0,0,0.2)' })
    box.appendChild(fixed)
    await frame()
    const outsideHit = document.elementFromPoint(outside.x, outside.y)
    const overlay = { sidebarHit: !!outsideHit && !box.contains(outsideHit), boxHit: document.elementFromPoint(inside.x, inside.y) === fixed }
    fixed.remove()

    // A menu at a point in the window, the way Walnut places its own at the pointer: still there
    // once the box has scrolled.
    const spacer = document.createElement('div')
    spacer.style.height = `${Math.round(b.height * 3)}px`
    box.appendChild(spacer)
    const at = { x: Math.round(b.left + 40), y: Math.round(b.top + 40) }
    const pinned = document.createElement('div')
    Object.assign(pinned.style, { position: 'fixed', left: `${at.x}px`, top: `${at.y}px`, width: '120px', height: '60px', zIndex: '10' })
    box.appendChild(pinned)
    box.scrollTop = Math.round(b.height)
    await frame()
    const scrolled = box.scrollTop > 0
    const pinnedAt = rect(pinned)
    pinned.remove()
    spacer.remove()
    box.scrollTop = 0

    const dialog = document.createElement('dialog')
    Object.assign(dialog.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', maxWidth: 'none', maxHeight: 'none', margin: '0' })
    box.appendChild(dialog)
    dialog.showModal()
    await frame()
    // Its backdrop covers the box alone.
    const backdrop = getComputedStyle(dialog, '::backdrop')
    const modal = { rect: rect(dialog), backdrop: [backdrop.left, backdrop.top].map((v) => Math.round(parseFloat(v))) }
    // What it holds stops at the box too: a full-window child of its own leaves the sidebar alone.
    const child = document.createElement('div')
    Object.assign(child.style, { position: 'fixed', inset: '0', background: 'rgba(0,0,255,0.2)' })
    dialog.appendChild(child)
    await frame()
    const childHit = document.elementFromPoint(outside.x, outside.y)
    const childStays = childHit !== child
    dialog.close()
    await frame()
    const released = dialog.style.translate
    dialog.remove()

    // A small dialog the plugin centres itself with translate, already inside the box: left as it is.
    const centred = document.createElement('dialog')
    Object.assign(centred.style, { position: 'fixed', inset: 'auto', left: `${Math.round(b.left + b.width / 2)}px`, top: '50%', translate: '-50% -50%', width: '200px', height: '100px', margin: '0' })
    box.appendChild(centred)
    const centredOwn = centred.style.translate
    centred.showModal()
    await frame()
    const centredSeen = { rect: rect(centred), translate: centred.style.translate, own: centredOwn }
    centred.close()
    centred.remove()

    const pop = document.createElement('div')
    pop.setAttribute('popover', 'manual')
    Object.assign(pop.style, { position: 'fixed', inset: 'auto', left: `${Math.round(b.left - 100)}px`, top: '100px', width: '200px', height: '120px', margin: '0' })
    box.appendChild(pop)
    pop.showPopover()
    await frame()
    const menu = rect(pop)
    pop.hidePopover()
    pop.remove()

    // One the plugin centres on a point by the edge: moved in on top of its own translate.
    const tip = document.createElement('div')
    tip.setAttribute('popover', 'manual')
    Object.assign(tip.style, { position: 'fixed', inset: 'auto', left: `${Math.round(b.left)}px`, top: '100px', translate: '-50% 0', width: '160px', height: '40px', margin: '0' })
    box.appendChild(tip)
    const tipOwn = tip.style.translate
    tip.showPopover()
    await frame()
    const tipAt = rect(tip)
    tip.hidePopover()
    await frame()
    const tipReleased = tip.style.translate === tipOwn
    tip.remove()

    // One the plugin moves after it opened (a drag, a tip following the pointer), and one that
    // animates every change it gets (`transition: all`): both end inside the box.
    const moving = document.createElement('div')
    moving.setAttribute('popover', 'manual')
    Object.assign(moving.style, { position: 'fixed', inset: 'auto', left: `${Math.round(b.left + 200)}px`, top: '200px', width: '150px', height: '50px', margin: '0', transition: 'all 0.3s' })
    box.appendChild(moving)
    moving.showPopover()
    await frame()
    moving.style.left = `${Math.round(b.left - 120)}px`
    await new Promise((resolve) => setTimeout(resolve, 700))
    const movedAt = rect(moving)
    moving.hidePopover()
    moving.remove()

    let fullscreen = 'refused'
    const target = document.createElement('div')
    box.appendChild(target)
    try {
      await target.requestFullscreen()
      await frame()
      await new Promise((resolve) => setTimeout(resolve, 300))
      if (document.fullscreenElement) fullscreen = 'kept'
    } catch {
      // A headless browser may refuse fullscreen itself: then this run cannot tell ours apart.
      fullscreen = 'unavailable'
    }
    target.remove()
    return { box: rect(box), at, scrolled, pinnedAt, overlay, modal, childStays, released, centred: centredSeen, menu, tipAt, tipReleased, movedAt, fullscreen }
  })
  expect(seen.box.x, 'the App starts right of the sidebar').toBeGreaterThan(20)
  expect(seen.overlay.sidebarHit, 'a fixed overlay at the top z-index leaves the sidebar clickable').toBe(true)
  expect(seen.overlay.boxHit, 'and still covers the App').toBe(true)
  expect(seen.scrolled, 'the App box scrolled').toBe(true)
  expect([seen.pinnedAt.x, seen.pinnedAt.y], 'a menu at a window point stays at that point').toEqual([seen.at.x, seen.at.y])
  // Inside the box, and all of it but a scrollbar the box may show (WebKit draws one in its padding box).
  const r = seen.modal.rect
  expect([r.x, r.y], 'a full-window modal dialog: top left').toEqual([seen.box.x, seen.box.y])
  expect(r.w).toBeLessThanOrEqual(seen.box.w)
  expect(r.w).toBeGreaterThanOrEqual(seen.box.w - 20)
  expect(r.h).toBeLessThanOrEqual(seen.box.h)
  expect(r.h).toBeGreaterThanOrEqual(seen.box.h - 20)
  expect(seen.modal.backdrop, 'its backdrop starts at the box').toEqual([seen.box.x, seen.box.y])
  expect(seen.childStays, 'a fixed child of the dialog stays off the sidebar').toBe(true)
  expect(seen.released, 'closed: the dialog is the plugin\'s own again').toBe('')
  expect(seen.centred.translate, 'a centred dialog inside the box keeps its own translate').toBe(seen.centred.own)
  expect(Math.abs(seen.centred.rect.x + seen.centred.rect.w / 2 - (seen.box.x + seen.box.w / 2)), 'and its place').toBeLessThanOrEqual(1)
  expect(seen.menu.x, 'a menu half over the sidebar slides into the App').toBe(seen.box.x)
  expect(seen.tipAt.x, 'a centred tip by the edge slides in on top of its own translate').toBe(seen.box.x)
  expect(seen.tipReleased, 'closed: its own translate is back').toBe(true)
  expect(seen.movedAt.x, 'a popover the plugin moves out after opening, with a transition on everything, ends in the App').toBe(seen.box.x)
  if (seen.fullscreen === 'unavailable') test.info().annotations.push({ type: 'note', description: 'this browser offers no fullscreen: the refusal went unchecked' })
  else expect(seen.fullscreen, 'fullscreen asked for inside the App is left at once').toBe('refused')
}

async function waitForServer(port: number): Promise<void> {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (child?.exitCode !== null) {
      throw new Error(`Plugin App fixture exited early (${child?.exitCode})\n${output.slice(-12_000)}`)
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/dashboard`)
      if (response.ok) return
    } catch {
      // Startup is still in progress.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for Plugin App fixture\n${output.slice(-12_000)}`)
}

async function stopChild(): Promise<void> {
  if (!child || child.exitCode !== null) return
  const stopped = new Promise<void>((resolve) => child?.once('exit', () => resolve()))
  child.kill('SIGTERM')
  let timer: ReturnType<typeof setTimeout> | undefined
  const graceful = await Promise.race([
    stopped.then(() => true),
    new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 20_000) }),
  ])
  if (timer) clearTimeout(timer)
  if (graceful) return
  child.kill('SIGKILL')
  await Promise.race([
    stopped,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Plugin App fixture did not stop')), 5_000)),
  ])
}

async function openSettings(page: Page): Promise<void> {
  await expandSidebar(page)
  await page.getByTestId('sidebar-core-app-settings').click()
  // The link returns to the last pane Settings showed, so a pane hash may follow.
  await expect(page).toHaveURL(/\/settings(#[\w-]+)?$/)
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible({ timeout: 30_000 })
}

async function openDemo(page: Page): Promise<void> {
  await expandSidebar(page)
  await page.getByTestId('sidebar-app-walnut-demo:main').click()
  await expect(page).toHaveURL(/\/apps\/walnut-demo~main$/)
  await expect(page.getByTestId('plugin-demo-app')).toBeVisible({ timeout: 30_000 })
}

/** The Apps page, from anywhere in the console: the sidebar's Apps entry (never a goto). */
async function openPlugins(page: Page): Promise<void> {
  await expandSidebar(page)
  await page.getByTestId('sidebar-core-app-apps').click()
  await expect(page).toHaveURL(/\/apps$/)
  await expect(page.getByTestId('apps-page')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('plugin-store-installed')).toBeVisible({ timeout: 30_000 })
}

/**
 * A plugin's detail page, from the card grid or from another plugin's page. Chips, Update
 * and the switch live there now; the grid only holds the cards and the Updates header.
 */
async function showPlugin(page: Page, id: string): Promise<void> {
  const detail = page.getByTestId('plugin-detail')
  if (await detail.count()) {
    if (await detail.getAttribute('data-plugin-id') === id) return
    await backToApps(page)
  }
  await openPluginDetail(page, id)
}

/** The card grid (with the Updates header, Check now and Sources), from a detail page or the grid. */
async function showGrid(page: Page): Promise<void> {
  if (await page.getByTestId('plugin-detail').count()) await backToApps(page)
}

/** The free-form install form under Get more, hidden until "Add from a git or npm link" opens it. */
async function openAddForm(page: Page): Promise<void> {
  await showGrid(page)
  const url = page.locator('#plugin-store #plugin-source-url')
  if (await url.count()) return
  await page.getByTestId('apps-add-from-link').click()
  await expect(url).toBeVisible()
}

/** The fixture git source, installed through the UI unless an earlier test already did. */
async function ensureSourceInstalled(page: Page): Promise<void> {
  // The Sources group renders with the registry: wait for it before deciding the source is absent.
  await expect(page.getByTestId('apps-plugins-count')).toHaveText(/installed/, { timeout: 30_000 })
  if (await page.getByTestId('plugin-source-native-plugin-repo').count()) return
  await openAddForm(page)
  const pluginStore = page.locator('#plugin-store')
  await pluginStore.locator('#plugin-source-url').fill(pathToFileURL(path.join(fixtureHome, 'native-plugin-repo')).href)
  await pluginStore.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(page.getByTestId('plugin-source-native-plugin-repo')).toBeVisible({ timeout: 30_000 })
}

/** git in a repo the fixture created under the OS temp dir; identity pinned, never the user's. */
function git(cwd: string, ...args: string[]) {
  return execFileAsync(
    'git',
    ['-c', 'user.name=Walnut Test', '-c', 'user.email=walnut-test@example.invalid', ...args],
    { cwd },
  )
}

/** Stage everything and commit, so a test does not depend on which files an earlier test left tracked. */
async function commitAll(cwd: string, message: string): Promise<void> {
  await git(cwd, 'add', '-A')
  await git(cwd, 'commit', '-m', message)
}

/** Same helper as mail-app-design.spec.ts, landing back on the Apps page. */
async function pickTheme(page: Page, label: 'Light' | 'Dark'): Promise<void> {
  // The theme lives on Settings' General pane: one nav click away, never a scroll.
  await openSettings(page)
  await page.getByTestId('settings-nav-general').click()
  const option = page.getByTestId(`settings-theme-${label.toLowerCase()}`)
  await expect(option).toBeVisible({ timeout: 30_000 })
  await option.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', label.toLowerCase(), { timeout: 15_000 })
  await openPlugins(page)
  // The Apps page mounts again, so the update status comes back with it: wait until the
  // batch carries an answer again before measuring the chips on the detail pages.
  await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /, { timeout: 30_000 })
  await showPlugin(page, 'walnut-demo')
  await expect(page.getByTestId('update-chip-walnut-demo')).toHaveAttribute('data-update-kind', /^(current|available|dirty|diverged|unreachable)$/, { timeout: 30_000 })
}

/**
 * Records every `data-update-kind` a chip ever carries, from document start, so a test
 * can prove a chip never PASSED THROUGH `unchecked` (a plain poll could miss the flash).
 */
const CHIP_KIND_RECORDER = `
  window.__chipKinds = {};
  const note = (el) => {
    const id = el.getAttribute('data-testid'); const kind = el.getAttribute('data-update-kind');
    if (!id || !id.startsWith('update-chip-') || !kind) return;
    (window.__chipKinds[id] ||= []).push(kind);
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') note(r.target);
      r.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        note(n); n.querySelectorAll('[data-update-kind]').forEach(note);
      });
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-update-kind'] });
`

/** Every kind ever seen on one chip, oldest first. */
function kindsSeen(page: Page, rowId: string): Promise<string[]> {
  return page.evaluate((id) => ((window as unknown as { __chipKinds: Record<string, string[]> }).__chipKinds ?? {})[id] ?? [], `update-chip-${rowId}`)
}

/** Text glyphs the design bans from chips and triggers (they render as emoji or mismatched fallbacks). */
const BANNED_GLYPHS = /[\u26A0\u2713\u270E\u21C5\u2205\u25CB\u25CC\u24D8]/

/** WCAG contrast of an element's text colour against the card it sits on. */
async function contrastAgainstCard(target: Locator): Promise<number> {
  return target.evaluate(withCssColor((toRgba) => (el: Element) => {
    const parse = (c: string) => {
      const [r, g, b, a] = toRgba(c)
      return { r, g, b, a }
    }
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
    }
    const fg = parse(getComputedStyle(el).color)
    // A translucent fill (a badge's tint) is laid over what is under it, down to the first opaque one.
    const layers: Array<{ r: number; g: number; b: number; a: number }> = []
    let node: HTMLElement | null = el as HTMLElement
    while (node && !(layers.length && layers[layers.length - 1].a >= 1)) {
      const c = parse(getComputedStyle(node).backgroundColor)
      if (c && c.a > 0) layers.push(c)
      node = node.parentElement
    }
    let bg = layers.length && layers[layers.length - 1].a >= 1 ? layers.pop()! : null
    while (bg && layers.length) {
      const top = layers.pop()!
      bg = { r: top.r * top.a + bg.r * (1 - top.a), g: top.g * top.a + bg.g * (1 - top.a), b: top.b * top.a + bg.b * (1 - top.a), a: 1 }
    }
    if (!fg || !bg) return 0
    const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a)
    return (l1 + 0.05) / (l2 + 0.05)
  }))
}

test.beforeAll(async () => {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
  fixturePort = await reservePort()
  child = spawn(bunRuntime(), ['tests/e2e/browser/test-server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PW_TEST_PORT: String(fixturePort),
      PW_NATIVE_PLUGIN_FIXTURE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-20_000) })
  child.stderr.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-20_000) })
  await waitForServer(fixturePort)
  ;({ walnutHome: fixtureHome } = await discoverBrowserFixture(fixturePort))
})

test.afterAll(async () => {
  await stopChild()
})

test('installs a first-class Plugin App and exercises its real capabilities', async ({ page, context }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  // The plugin's command runs from the Ask Walnut composer, which starts hidden until opened.
  await openChatOnLoad(page)
  await page.goto(`http://127.0.0.1:${fixturePort}/`)
  await openPlugins(page)
  // The free-form install sits behind "Add from a git or npm link" under Get more.
  await expect(page.locator('#plugin-store #plugin-source-url')).toHaveCount(0)
  await openAddForm(page)
  const pluginStore = page.locator('#plugin-store')
  await pluginStore.locator('#plugin-source-url').fill(
    pathToFileURL(path.join(fixtureHome, 'native-plugin-repo')).href,
  )
  const addButton = pluginStore.getByRole('button', { name: 'Install', exact: true })
  await expect(addButton).toBeEnabled()
  await addButton.click()
  await expect(page.getByText(/Added.*found 1 plugin/)).toBeVisible({ timeout: 30_000 })
  // The Apps page groups plugins by source: the source's section holds its head and the
  // plugin's own card, which says it is on.
  const section = page.getByTestId('apps-source-native-plugin-repo')
  await expect(section.getByTestId('plugin-source-native-plugin-repo')).toBeVisible()
  const demoCard = section.getByTestId('plugin-card-walnut-demo')
  await expect(demoCard).toContainText('Walnut Plugin Demo')
  await expect(demoCard).toContainText('On')
  const skillsResponse = await page.request.get(`http://127.0.0.1:${fixturePort}/api/skills`)
  if (!skillsResponse.ok()) throw new Error(`Skills catalogue failed: ${await skillsResponse.text()}`)
  const skills = await skillsResponse.json() as { skills: Array<{ dirName: string }> }
  expect(skills.skills.some((skill) => skill.dirName === 'walnut-demo')).toBe(true)

  await page.goto(`http://127.0.0.1:${fixturePort}/apps/walnut-demo~main`)
  await expect(page.getByTestId('plugin-demo-app')).toBeVisible({ timeout: 30_000 })
  await expectAppStaysInItsBox(page)

  await expandSidebar(page)
  await page.getByTestId('sidebar-core-app-home').click()
  const composer = page.locator('.main-page-chat .chat-input-textarea')
  await composer.fill('/app:walnut-demo')
  const appCommand = page.locator('.command-palette-item', { hasText: 'app:walnut-demo:main' })
  await expect(appCommand.locator('.command-palette-source-app')).toHaveText('App')
  await appCommand.click()
  await expect(page).toHaveURL(/\/apps\/walnut-demo~main$/)
  await expect(page.getByTestId('plugin-demo-app')).toBeVisible({ timeout: 30_000 })

  const app = page.getByTestId('plugin-demo-app')
  await expect(page.getByTestId('app-host-native')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(page.locator('[data-testid="plugin-dashboard"]')).toHaveCount(0)

  await app.getByTestId('plugin-demo-action-react-count').click()
  await app.getByTestId('plugin-demo-action-react-count').click()
  await expect(app.getByTestId('plugin-demo-action-react-count')).toContainText('2')

  const demoNav = page.getByTestId('sidebar-app-walnut-demo:main')
  await app.getByTestId('plugin-demo-action-badge-count').click()
  const countBadge = demoNav.locator('.notification-badge-count')
  await expect(countBadge).toHaveText('3')
  const [navBounds, badgeBounds] = await Promise.all([demoNav.boundingBox(), countBadge.boundingBox()])
  expect(navBounds).not.toBeNull()
  expect(badgeBounds).not.toBeNull()
  expect(badgeBounds!.x).toBeGreaterThanOrEqual(navBounds!.x)
  expect(badgeBounds!.y).toBeGreaterThanOrEqual(navBounds!.y)
  expect(badgeBounds!.x + badgeBounds!.width).toBeLessThanOrEqual(navBounds!.x + navBounds!.width)
  expect(badgeBounds!.y + badgeBounds!.height).toBeLessThanOrEqual(navBounds!.y + navBounds!.height)
  await app.getByTestId('plugin-demo-action-badge-dot').click()
  await expect(demoNav.locator('.notification-badge-dot')).toBeVisible()
  await app.getByTestId('plugin-demo-action-badge-clear').click()
  await expect(demoNav.locator('.notification-badge-count, .notification-badge-dot')).toHaveCount(0)

  await app.getByTestId('plugin-demo-open-auxiliary-page').click()
  await expect(page).toHaveURL(/\/plugin-demo-about$/)
  await expect(page.getByTestId('plugin-demo-auxiliary-page')).toBeVisible()
  await expect(page.getByTestId('sidebar-app-walnut-demo:main')).toHaveCount(1)
  await openDemo(page)

  await app.getByTestId('plugin-demo-tab-web').click()
  for (const action of ['refresh-status', 'event-echo', 'web-event-emit', 'web-ops-call']) {
    await app.getByTestId(`plugin-demo-action-${action}`).click()
    await expect(app.getByTestId(`plugin-demo-receipt-${action}`)).toHaveAttribute('data-ok', 'true', {
      timeout: 30_000,
    })
  }

  await app.getByTestId('plugin-demo-tab-server').click()
  for (const action of [
    'task-create',
    'task-get',
    'task-list',
    'task-query',
    'task-children',
    'task-update',
    'task-note',
    'task-log',
    'task-complete',
    'config-read',
    'config-patch',
    'storage-roundtrip',
    'sqlite-roundtrip',
    'storage-list',
    'storage-delete',
    'secret-roundtrip',
    'timer-timeout',
    'timer-interval-start',
    'timer-interval-stop',
    'notify',
    'notify-error',
    'notify-recover',
    'ops-catalogue',
    'ops-selftest',
    'unsafe-inspect',
  ]) {
    await app.getByTestId(`plugin-demo-action-${action}`).click()
    await expect(app.getByTestId(`plugin-demo-receipt-${action}`)).toHaveAttribute('data-ok', 'true', {
      timeout: 30_000,
    })
  }
  await expect(app.getByTestId('plugin-demo-receipt-task-list')).not.toContainText('Playwright test task')
  await expect(app.getByTestId('plugin-demo-receipt-task-query')).not.toContainText('pw-task-001')
  await expect(app.getByTestId('plugin-demo-receipt-secret-roundtrip')).not.toContainText('demo-value')
  await expect(app.getByTestId('plugin-demo-receipt-ops-selftest')).toContainText('"valuesReported": false')
  await app.getByTestId('plugin-demo-probe-url').fill('http://127.0.0.1/private')
  await app.getByTestId('plugin-demo-action-http-probe').click()
  await expect(app.getByTestId('plugin-demo-receipt-http-probe')).toContainText('only fetches the fixed URL')
  await app.getByTestId('plugin-demo-action-secret-delete').click()
  await app.getByTestId('plugin-demo-action-task-cleanup').click()
  await expect(app.getByTestId('plugin-demo-receipt-task-cleanup')).toHaveAttribute('data-ok', 'true', {
    timeout: 30_000,
  })

  await app.getByTestId('plugin-demo-tab-registry').click()
  for (const action of ['tool-handler-probe', 'cron-handler-probe', 'provider-adapter-probe', 'sync-adapter-probe', 'registry-list']) {
    await app.getByTestId(`plugin-demo-action-${action}`).click()
    await expect(app.getByTestId(`plugin-demo-receipt-${action}`)).toHaveAttribute('data-ok', 'true', {
      timeout: 30_000,
    })
  }

  await app.getByTestId('plugin-demo-tab-views').click()
  await app.getByTestId('plugin-demo-view-task').click()
  await expect(app.getByTestId('plugin-demo-active-view').getByTestId('plugin-task-view')).toBeVisible({ timeout: 30_000 })
  // The view's filter is the product's one search field, small as the Tasks page's own.
  const taskFilter = app.getByTestId('plugin-task-view').locator('.plugin-task-search')
  await expect(taskFilter).toHaveClass(/\bwn-field\b/)
  await expect(taskFilter).toHaveClass(/\bis-sm\b/)
  await expect(taskFilter.locator('.wn-field-icon')).toBeVisible()
  await taskFilter.getByLabel('Filter Plugin tasks').fill('zz no such task')
  await taskFilter.getByRole('button', { name: 'Clear search', exact: true }).click()
  await expect(taskFilter.getByLabel('Filter Plugin tasks')).toHaveValue('')
  await app.getByTestId('plugin-demo-view-calendar').click()
  await expect(app.getByTestId('plugin-demo-active-view')).toBeVisible()

  const deepLinkPage = await context.newPage()
  await deepLinkPage.goto(`http://127.0.0.1:${fixturePort}/apps/walnut-demo~main/views`)
  await expect(deepLinkPage.getByTestId('plugin-demo-app')).toBeVisible({ timeout: 30_000 })
  await expect(deepLinkPage.getByTestId('plugin-demo-section-views')).toBeVisible()
  await deepLinkPage.close()

  await app.getByTestId('plugin-demo-tab-platform').click()
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop.png'), fullPage: true })
  await app.getByTestId('plugin-demo-tab-server').click()
  await app.getByTestId('plugin-demo-section-server').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'capabilities.png'), fullPage: true })

  // The app's entry is managed in the App section of its plugin's page on Apps.
  await openPlugins(page)
  await openPluginDetail(page, 'walnut-demo')
  // Its settings panel, registered through the old `walnut.ui.settings` call unchanged, is
  // on this page under Settings, and Settings itself has no row or pane for it.
  const demoPanel = page.getByTestId('plugin-settings-walnut-demo').getByTestId('plugin-panel-walnut-demo:demo')
  await expect(demoPanel).toBeVisible({ timeout: 30_000 })
  await expect(demoPanel.getByTestId('plugin-demo-settings')).toBeVisible()
  // An old link to the panel's Settings pane opens this page at the panel.
  const oldLinkPage = await context.newPage()
  await oldLinkPage.goto(`http://127.0.0.1:${fixturePort}/settings#walnut-demo:demo`)
  await expect(oldLinkPage).toHaveURL(new RegExp(`/apps\\?plugin=walnut-demo&panel=demo$`), { timeout: 30_000 })
  await expect(oldLinkPage.getByTestId('plugin-panel-walnut-demo:demo').getByTestId('plugin-demo-settings')).toBeVisible({ timeout: 30_000 })
  await oldLinkPage.close()
  const appTile = page.getByTestId('plugin-apps-walnut-demo').getByTestId('apps-app-walnut-demo:main')
  await expect(appTile).toBeVisible()
  await expect(appTile).toHaveAttribute('data-shown', 'true')
  await page.getByTestId('apps-app-toggle-walnut-demo:main').click()
  await expect(demoNav).toHaveCount(0)
  await expect(appTile).toHaveAttribute('data-shown', 'false')
  // Off the Sidebar it lives on the Apps page: Open still lands on the app.
  await page.getByTestId('apps-app-open-walnut-demo:main').click()
  await expect(page).toHaveURL(/\/apps\/walnut-demo~main$/)
  await expect(page.getByTestId('plugin-demo-app')).toBeVisible()
  await expect(demoNav).toHaveCount(0)
  await page.getByTestId('sidebar-core-app-home').click()
  const offComposer = page.locator('.main-page-chat .chat-input-textarea')
  await offComposer.click()
  // Typed, not filled: the palette opens off the CARET. An App off the Sidebar keeps its
  // palette entry; only the Sidebar's own Hide takes it out of there.
  await offComposer.pressSequentially('/app:', { delay: 15 })
  await expect(page.locator('.command-palette-item', { hasText: 'app:core:tasks' }))
    .toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.command-palette-item', { hasText: 'app:walnut-demo:main' })).toBeVisible()
  await page.keyboard.press('Escape')
  await offComposer.fill('')
  await openPlugins(page)
  await openPluginDetail(page, 'walnut-demo')
  await expect(appTile).toHaveAttribute('data-shown', 'false')
  await page.getByTestId('apps-app-toggle-walnut-demo:main').click()
  await expect(demoNav).toBeVisible()

  // Reload keeps /apps?plugin=walnut-demo, so the detail page comes back with its App row.
  await page.reload()
  await expect(page.getByTestId('plugin-detail')).toHaveAttribute('data-plugin-id', 'walnut-demo', { timeout: 30_000 })
  await expect(page.getByTestId('apps-app-walnut-demo:main')).toHaveAttribute('data-shown', 'true', { timeout: 30_000 })
  await expect(demoNav).toBeVisible()
  expect(pageErrors).toEqual([])
})

/**
 * Update status (spec /tmp/plugin-update-ux/spec.md section 9). Serial, on the same fixture:
 * two linked siblings (`acme-tracker`, `acme-notes`) from one checkout plus the git source
 * installed above. Every git command here runs in a repo the fixture created under the OS
 * temp dir, never in the Walnut checkout.
 */
test.describe('update status', () => {
  const UPDATABLE = ['acme-tracker', 'acme-notes', 'walnut-demo']

  test('(a) chips on every updatable row without a click; one batch GET, no per-row POST', async ({ page }) => {
    await page.addInitScript(CHIP_KIND_RECORDER)
    const updateGets: string[] = []
    const checkPosts: string[] = []
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.pathname === '/api/plugin-updates' && req.method() === 'GET') updateGets.push(url.search)
      if (req.method() === 'POST' && /\/(linked\/check|plugin-sources\/[^/]+\/check)$/.test(url.pathname)) checkPosts.push(url.pathname)
    })
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    // Warm-up: a cold server cache answers `refreshing` and the client polls until the
    // batch lands; the strict request count below is taken on the warm second visit. A
    // chip lives on its plugin's detail page, so each page is opened from its card.
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      await expect(page.getByTestId(`update-chip-${id}`)).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    }
    await showGrid(page)
    // Built-in plugins and the hand-copied folder: no chip, no Update, and no Check anywhere
    // on their pages, and no Check on the grid any more.
    const installed = page.getByTestId('plugin-store-installed')
    const rowIds = await installed.locator('[data-testid^="plugin-card-"][data-card-tone]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.slice('plugin-card-'.length)))
    expect(rowIds.length).toBeGreaterThan(UPDATABLE.length)
    expect(rowIds).toContain('acme-copied')
    // The grid has no chips at all: "is it current?" is a detail-page question.
    await expect(installed.locator('[data-testid^="update-chip-"]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Check', exact: true })).toHaveCount(0)
    // A folder copied in by hand is exactly that: it says so instead of pretending to be a
    // git install with a chip whose click could never answer. The card names the origin in
    // its corner; the page says what that means.
    await expect(page.getByTestId('plugin-card-acme-copied').locator('.apps-card-kind')).toHaveText('Local folder')
    // The origin label names the source only; what the plugin adds comes from its manifest.
    // These fixtures add nothing, so a label that baked in "sync" would show here (and
    // doubled on a real sync plugin).
    await expect(page.getByTestId('plugin-card-acme-tracker').locator('.apps-card-kind')).toHaveText('Git checkout')
    await expect(page.getByTestId('plugin-updates-check-now')).toBeVisible()
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /)
    for (const id of rowIds.filter((id) => !UPDATABLE.includes(id))) {
      await showPlugin(page, id)
      const detail = page.getByTestId('plugin-detail')
      await expect(detail.locator('[data-testid^="update-chip-"]')).toHaveCount(0)
      await expect(detail.getByRole('button', { name: /^(Update|Restore|Check|Check again)$/ })).toHaveCount(0)
      if (id === 'acme-copied') {
        await expect(page.getByTestId('plugin-row-acme-copied').locator('.settings-tag').filter({ hasText: /^Local folder$/ })).toBeVisible()
        const note = page.getByTestId('plugin-source-note-acme-copied')
        await expect(note).toContainText('Local folder')
        await expect(note).toContainText('cannot check for or install updates')
      }
    }
    await showPlugin(page, 'acme-tracker')
    const linkedFrom = page.getByTestId('plugin-source-acme-tracker').locator('[data-fact="Comes from"]')
    await expect(linkedFrom).toContainText('A git checkout on this computer, linked into Walnut')
    await expect(linkedFrom).not.toContainText(/sync/i)
    await expect(page.getByTestId('plugin-row-acme-tracker').locator('.plugin-store-origin')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Check', exact: true })).toHaveCount(0)
    await showGrid(page)

    updateGets.length = 0
    checkPosts.length = 0
    await page.reload()
    await expect(installed).toBeVisible({ timeout: 30_000 })
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      await expect(page.getByTestId(`update-chip-${id}`)).toHaveAttribute('data-update-kind', 'current', { timeout: 10_000 })
      const kinds = await kindsSeen(page, id)
      expect(kinds, `${id} must start pending or current, never unchecked`).not.toContain('unchecked')
      expect(['pending', 'current', 'checking']).toContain(kinds[0])
      // At rest the Version section carries no feedback line.
      await expect(page.getByTestId(`plugin-version-${id}`).locator('.plugin-update-feedback')).toHaveCount(0)
    }
    // Opening the pages asked for nothing: the grid's one batch GET answers them all.
    expect(updateGets.filter((q) => !q.includes('refresh=1'))).toHaveLength(1)
    expect(checkPosts).toEqual([])
    // "Up to date" is the click-to-check control: a button with a pointer cursor and a hover
    // you can see (N12).
    await showPlugin(page, 'acme-tracker')
    const current = page.getByTestId('update-chip-acme-tracker')
    expect(await current.evaluate((el) => el.tagName)).toBe('BUTTON')
    expect(await current.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer')
    const restBorder = await current.evaluate((el) => getComputedStyle(el).borderTopColor)
    await current.hover()
    await expect.poll(() => current.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toBe(restBorder)
    await page.mouse.move(0, 0)
  })

  test('(g) a slow first GET keeps chips pending and never shows Not checked', async ({ page }) => {
    await page.addInitScript(CHIP_KIND_RECORDER)
    // Held 4 s (not 2): the chip is one card click away now, and that click has to land
    // while the first GET is still out.
    await page.route('**/api/plugin-updates*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4_000))
      await route.continue()
    })
    try {
      await page.goto(`http://127.0.0.1:${fixturePort}/`)
      await openPlugins(page)
      // The header says nothing while the first GET is out: "Not checked yet" is the server's
      // answer, not the client's not-having-asked (N8).
      await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText('')
      await openPluginDetail(page, 'acme-tracker')
      const chip = page.getByTestId('update-chip-acme-tracker')
      await expect(chip).toHaveAttribute('data-update-kind', 'pending')
      await expect(chip).toHaveAttribute('aria-busy', 'true')
      await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 15_000 })
      await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /)
      expect(await kindsSeen(page, 'acme-tracker')).not.toContain('unchecked')
    } finally {
      await page.unroute('**/api/plugin-updates*')
    }
  })

  test('(b)(c)(l) Check now finds an upstream commit; Update takes it, the row keeps its width, feedback stays', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'walnut-demo')
    const chip = page.getByTestId('update-chip-walnut-demo')
    await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    // The source was installed from file://<fixtureHome>/native-plugin-repo, so a commit
    // THERE is an upstream change for the clone Walnut runs.
    const origin = path.join(fixtureHome, 'native-plugin-repo')
    await fs.writeFile(path.join(origin, 'FIXTURE-NOTES.md'), 'An upstream change.\n')
    await commitAll(origin, 'Upstream change one')
    // Check now is the grid's Updates header.
    await showGrid(page)
    const checkedAt = page.getByTestId('plugin-updates-checked-at')
    const checkNow = page.getByTestId('plugin-updates-check-now')
    await checkNow.click()
    // The key that started the check says so; the line beside it shows no time it knew before.
    await expect(checkNow).toHaveText('Checking...')
    await expect(checkedAt).not.toHaveText(/\d/)
    await expect(checkedAt).toHaveText(CHECKED_AT, { timeout: 30_000 })
    // The card says it too, so the grid shows what is behind without opening anything.
    await expect(page.getByTestId('plugin-card-walnut-demo-status')).toHaveText('Update available')
    await showPlugin(page, 'walnut-demo')
    await expect(chip).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await expect(chip).toContainText('1 commit behind')
    // A git source names the commit Update would move to, like a linked checkout does (N19).
    expect(await chip.getAttribute('title')).toMatch(/Update moves this plugin to [0-9a-f]{7}\./)
    const row = page.getByTestId('plugin-row-walnut-demo')
    const version = page.getByTestId('plugin-version-walnut-demo')
    const update = page.getByTestId('plugin-update-walnut-demo')
    await expect(update).toHaveClass(/btn-primary/)
    await expect(update).toBeEnabled()
    // One primary at most where Update sits, and never two grey verbs side by side.
    expect(await version.locator('.btn-primary').count()).toBe(1)
    await expect(version.getByRole('button', { name: 'Check', exact: true })).toHaveCount(0)
    // Every control on the page is one height: Update and Remove both 28px (N14).
    const updateBox = (await update.boundingBox())!
    const removeBox = (await page.getByTestId('plugin-remove-walnut-demo').boundingBox())!
    expect(Math.abs(updateBox.height - removeBox.height)).toBeLessThanOrEqual(1)
    expect(removeBox.height).toBeLessThanOrEqual(29)
    // The Update row's controls (chip, Check again, Update) keep their width through the update.
    const actions = version.locator('.settings-row-actions').filter({ has: chip })
    const before = (await actions.boundingBox())!
    await update.click()
    const feedback = page.getByTestId('plugin-update-feedback-walnut-demo')
    await expect(feedback).toContainText('Updated to', { timeout: 60_000 })
    await expect(feedback).toHaveAttribute('role', 'status')
    await expect(page.getByRole('status').filter({ hasText: 'Updated to' })).toHaveCount(1)
    await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 5_000 })
    await expect(update).toHaveCount(0)
    const after = (await actions.boundingBox())!
    expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1)
    // The plugin was loaded when its files changed, so until a restart the page's header and the
    // Sources card both read RESTART TO ACTIVATE, and the switch stays on: the old code still
    // runs (N7).
    await expect(row.locator('.settings-tag').filter({ hasText: /^restart to activate$/i })).toBeVisible()
    await expect(row.locator('.settings-tag').filter({ hasText: /^on$/i })).toHaveCount(0)
    await expect(page.locator('#plugin-toggle-walnut-demo')).toBeChecked()
    await expect(page.getByTestId('plugin-source-status-native-plugin-repo')).toHaveText(/restart to activate/i)
    // The header and the Version section never carry a path, a host or a git command.
    for (const text of [await row.innerText(), await version.innerText()]) {
      expect(text).not.toMatch(/(^|\s)\/(Users|home|private|var|tmp|opt)\//)
      expect(text).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i)
      expect(text).not.toMatch(/\bgit (fetch|pull|status|rev-parse|merge|rebase)\b/)
    }
    // No page banner for an update: the page said "restart" once if it needed to.
    await expect(page.locator('.plugin-store-banner-restart')).toHaveCount(0)
    await expect(page.locator('.settings-notice').filter({ hasText: /Restart Walnut to apply/ })).toHaveCount(0)
    // The feedback line never expires on a timer.
    await page.waitForTimeout(15_000)
    await expect(feedback).toBeVisible()
    await expect(feedback).toContainText('Updated to')
  })

  test('(d) an unreachable remote keeps the last known answer, marked stale', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'walnut-demo')
    const chip = page.getByTestId('update-chip-walnut-demo')
    await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    const origin = path.join(fixtureHome, 'native-plugin-repo')
    await fs.rename(origin, `${origin}.away`)
    try {
      await showGrid(page)
      await page.getByTestId('plugin-updates-check-now').click()
      // Partial failure: the linked origin is still there, so the header counts, not folds.
      await expect(page.getByTestId('plugin-updates-checked-at')).toContainText('could not be reached', { timeout: 30_000 })
      await showPlugin(page, 'walnut-demo')
      await expect(chip).toHaveAttribute('data-update-kind', 'unreachable', { timeout: 30_000 })
      await expect(chip).toHaveClass(/plugin-update-chip--stale/)
      await expect(chip).toContainText('Up to date')
      expect(await chip.getAttribute('title')).toContain('Last checked')
      // The "remote unreachable" mark sits INSIDE the pill after the words, 12px, not a 9px
      // badge notching the outline (N13).
      const mark = chip.locator('.plugin-update-chip-stale-mark')
      await expect(mark).toBeVisible()
      const [pill, markBox] = await Promise.all([chip.boundingBox(), mark.boundingBox()])
      expect(markBox!.width).toBeGreaterThanOrEqual(11) // a badge's icon size
      expect(markBox!.x).toBeGreaterThanOrEqual(pill!.x)
      expect(markBox!.x + markBox!.width).toBeLessThanOrEqual(pill!.x + pill!.width + 0.5)
      expect(markBox!.y).toBeGreaterThanOrEqual(pill!.y - 0.5)
      expect(markBox!.y + markBox!.height).toBeLessThanOrEqual(pill!.y + pill!.height + 0.5)
      // Stale never dims the words below the contrast floor.
      expect(await contrastAgainstCard(chip)).toBeGreaterThanOrEqual(4.5)
      // Last known was current, so there is nothing to press.
      await expect(page.getByTestId('plugin-update-walnut-demo')).toHaveCount(0)
      const text = await page.getByTestId('plugin-row-walnut-demo').innerText()
      expect(text).not.toMatch(/(^|\s)\/(Users|home|private|var|tmp|opt)\//)
    } finally {
      await fs.rename(`${origin}.away`, origin)
    }
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(CHECKED_AT, { timeout: 30_000 })
    await showPlugin(page, 'walnut-demo')
    await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
  })

  test('(i)(j) linked siblings share one state: local changes block Update, one Update flips both', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    const tracker = page.getByTestId('update-chip-acme-tracker')
    const notes = page.getByTestId('update-chip-acme-notes')
    const demo = page.getByTestId('update-chip-walnut-demo')
    // Each chip is on its own plugin's page.
    for (const [id, chip] of [['acme-tracker', tracker], ['acme-notes', notes], ['walnut-demo', demo]] as const) {
      await showPlugin(page, id)
      await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    }
    const work = path.join(fixtureHome, 'linked-work')
    const scratch = path.join(work, 'acme-tracker', 'scratch.txt')
    const posts: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/(linked\/check|plugin-sources\/[^/]+\/check)$/.test(new URL(req.url()).pathname)) posts.push(new URL(req.url()).pathname)
    })
    await fs.writeFile(scratch, 'uncommitted\n')
    try {
      // A chip click re-checks THIS plugin only: one POST, the git source's chip untouched.
      await showPlugin(page, 'acme-tracker')
      await tracker.click()
      await expect(tracker).toHaveAttribute('data-update-kind', 'dirty', { timeout: 30_000 })
      expect(posts).toEqual(['/api/plugin-runtime/acme-tracker/linked/check'])
      await expect(tracker).toContainText('Local changes')
      const wrap = page.getByTestId('plugin-update-wrap-acme-tracker')
      // Hover says what pressing would do; the focus tip keeps the full reason.
      await expect(wrap).toHaveAttribute('title', 'Local changes would be overwritten.')
      await expect(page.getByTestId('plugin-update-acme-tracker')).toBeDisabled()
      // WebKit shows no title on a disabled button and no browser shows one on focus, so the
      // reason also appears as a tip under the button while the wrapper has focus.
      const version = page.getByTestId('plugin-version-acme-tracker')
      const updateRow = version.locator('.settings-row').filter({ has: tracker })
      const updateBefore = (await page.getByTestId('plugin-update-acme-tracker').boundingBox())!
      const rowBefore = (await updateRow.boundingBox())!
      const sectionBefore = (await version.boundingBox())!
      await wrap.focus()
      const reason = page.getByTestId('plugin-update-reason-acme-tracker')
      await expect(reason).toBeVisible()
      await expect(reason).toHaveText('Commit or stash your changes in the checkout first.')
      await expect(reason).toHaveClass(/plugin-update-reason/)
      await expect(reason).toHaveId('plugin-update-reason-acme-tracker')
      // The tip is an overlay (N3-14): nothing on the page moves, not the button, not its row,
      // not what follows it; it hangs under the button, inside the viewport; and it reads at 4.5:1 (N20).
      const updateAfter = (await page.getByTestId('plugin-update-acme-tracker').boundingBox())!
      const rowAfter = (await updateRow.boundingBox())!
      const sectionAfter = (await version.boundingBox())!
      expect(Math.abs(updateAfter.y - updateBefore.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(rowAfter.height - rowBefore.height), 'row height on focus').toBeLessThanOrEqual(1)
      expect(Math.abs(sectionAfter.height - sectionBefore.height), 'Version section height on focus').toBeLessThanOrEqual(1)
      const tipBox = (await reason.boundingBox())!
      expect(tipBox.y).toBeGreaterThanOrEqual(updateBefore.y + updateBefore.height - 1)
      expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(updateBefore.x + updateBefore.width + 1)
      const viewport = page.viewportSize()!
      expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(viewport.width)
      expect(tipBox.y + tipBox.height).toBeLessThanOrEqual(viewport.height)
      expect(await contrastAgainstCard(reason)).toBeGreaterThanOrEqual(4.5)
      // A click on the disabled area shows the same tip, and the page still does not move.
      // (Focus goes to Back to close the tip: the header's Check now is on the grid.)
      await page.getByTestId('plugin-detail-back').focus()
      await expect(reason).toHaveCount(0)
      await wrap.click()
      await expect(reason).toBeVisible()
      expect(Math.abs((await version.boundingBox())!.height - sectionBefore.height)).toBeLessThanOrEqual(1)
      await page.getByTestId('plugin-detail-back').focus()
      await expect(reason).toHaveCount(0)
      // Remove and the switch are not locked by an update state; Configure would be while updating.
      await expect(page.locator('#plugin-toggle-acme-tracker')).toBeEnabled()
      // The git source's chip was not touched, and the sibling shares the checkout, so it
      // shares the answer.
      await showPlugin(page, 'walnut-demo')
      await expect(demo).toHaveAttribute('data-update-kind', 'current')
      await showPlugin(page, 'acme-notes')
      await expect(notes).toHaveAttribute('data-update-kind', 'dirty')
      expect(posts).toEqual(['/api/plugin-runtime/acme-tracker/linked/check'])
    } finally {
      await fs.rm(scratch, { force: true })
    }
    // A commit pushed from the publisher clone puts the checkout behind: both chips say so.
    const publisher = path.join(fixtureHome, 'linked-publisher')
    await fs.writeFile(path.join(publisher, 'acme-tracker', 'CHANGES.md'), 'upstream\n')
    await commitAll(publisher, 'Publisher change one')
    await git(publisher, 'push', 'origin', 'main')
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(CHECKED_AT, { timeout: 30_000 })
    await showPlugin(page, 'acme-notes')
    await expect(notes).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await expect(page.getByTestId('plugin-update-acme-notes')).toHaveClass(/btn-primary/)
    await showPlugin(page, 'acme-tracker')
    await expect(tracker).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await expect(tracker).toContainText('1 commit behind')
    await page.getByTestId('plugin-update-acme-tracker').click()
    const feedback = page.getByTestId('plugin-update-feedback-acme-tracker')
    await expect(feedback).toContainText('Updated to', { timeout: 60_000 })
    await expect(feedback).toContainText('reloaded Acme Tracker and 1 more')
    await expect(feedback).not.toContainText('acme-')
    await expect(tracker).toHaveAttribute('data-update-kind', 'current', { timeout: 5_000 })
    await expect(page.getByTestId('plugin-update-acme-tracker')).toHaveCount(0)
    // The sibling flipped with it, and the feedback stayed on the plugin that was pressed.
    await showPlugin(page, 'acme-notes')
    await expect(page.getByTestId('plugin-update-feedback-acme-notes')).toHaveCount(0)
    await expect(notes).toHaveAttribute('data-update-kind', 'current')
    await expect(page.getByTestId('plugin-update-acme-notes')).toHaveCount(0)
  })

  test('(C57) two Updates in flight keep their own Updating label and their own feedback', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    const tracker = page.getByTestId('update-chip-acme-tracker')
    const demo = page.getByTestId('update-chip-walnut-demo')
    for (const [id, chip] of [['acme-tracker', tracker], ['walnut-demo', demo]] as const) {
      await showPlugin(page, id)
      await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    }
    const origin = path.join(fixtureHome, 'native-plugin-repo')
    await fs.writeFile(path.join(origin, 'FIXTURE-NOTES.md'), 'A second upstream change.\n')
    await commitAll(origin, 'Upstream change two')
    const publisher = path.join(fixtureHome, 'linked-publisher')
    await fs.writeFile(path.join(publisher, 'acme-tracker', 'CHANGES.md'), 'upstream two\n')
    await commitAll(publisher, 'Publisher change two')
    await git(publisher, 'push', 'origin', 'main')
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(CHECKED_AT, { timeout: 30_000 })
    for (const [id, chip] of [['acme-tracker', tracker], ['walnut-demo', demo]] as const) {
      await showPlugin(page, id)
      await expect(chip).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    }
    // The linked update is held 15 s, the source update 1 s: the fast one finishing must
    // not touch the slow one's label or button. (15 s, not 4: each Update is on its own
    // page now, and the slow one is still checked after two page switches.)
    await page.route('**/api/plugin-runtime/acme-tracker/linked/update', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 15_000))
      await route.continue()
    })
    await page.route('**/api/plugin-sources/native-plugin-repo/update', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      await route.continue()
    })
    try {
      const trackerUpdate = page.getByTestId('plugin-update-acme-tracker')
      await showPlugin(page, 'acme-tracker')
      await trackerUpdate.click()
      await expect(trackerUpdate).toHaveText('Updating...')
      // The sibling shares the row key, so its Update is locked too, but only the PRESSED
      // plugin says Updating… (N10).
      await showPlugin(page, 'acme-notes')
      await expect(page.getByTestId('plugin-update-acme-notes')).toHaveText('Update')
      await expect(page.getByTestId('plugin-update-acme-notes')).toBeDisabled()
      await showPlugin(page, 'walnut-demo')
      await page.getByTestId('plugin-update-walnut-demo').click()
      await expect(page.getByTestId('plugin-update-walnut-demo')).toHaveText('Updating...')
      const demoFeedback = page.getByTestId('plugin-update-feedback-walnut-demo')
      await expect(demoFeedback).toContainText('Updated to', { timeout: 60_000 })
      await expect(demoFeedback).not.toContainText('Acme Tracker')
      await expect(demo).toHaveAttribute('data-update-kind', 'current')
      await showPlugin(page, 'acme-tracker')
      await expect(trackerUpdate).toHaveText('Updating...')
      await expect(trackerUpdate).toBeDisabled()
      const trackerFeedback = page.getByTestId('plugin-update-feedback-acme-tracker')
      await expect(trackerFeedback).toContainText('Updated to', { timeout: 60_000 })
      await expect(trackerFeedback).toContainText('Acme Tracker')
      await expect(tracker).toHaveAttribute('data-update-kind', 'current')
      // The demo's own feedback is still its own once the slow one landed.
      await showPlugin(page, 'walnut-demo')
      await expect(demoFeedback).toContainText('Updated to')
      await expect(demoFeedback).not.toContainText('Acme Tracker')
      await expect(demo).toHaveAttribute('data-update-kind', 'current')
    } finally {
      await page.unroute('**/api/plugin-runtime/acme-tracker/linked/update')
      await page.unroute('**/api/plugin-sources/native-plugin-repo/update')
    }
  })

  test('(m)(C48) the Sources card mirrors the plugin page: same chip kind, one Update per slug, no bare URL', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    const rowChip = page.getByTestId('update-chip-walnut-demo')
    const cardChip = page.getByTestId('update-chip-source-native-plugin-repo')
    await expect(cardChip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    const card = page.getByTestId('plugin-source-native-plugin-repo')
    // The Apps page groups plugins by source (f7a70a356): the source's head carries where it comes
    // from and its verbs, and its one plugin is the card under it, in the same section. The name
    // and the plugin's state are the card's, never repeated on the head (N16).
    const section = page.getByTestId('apps-source-native-plugin-repo')
    await expect(section.getByTestId('plugin-card-walnut-demo')).toContainText('Walnut Plugin Demo')
    await expect(card.locator('li')).toHaveCount(0)
    await expect(card.getByTestId('plugin-source-status-native-plugin-repo')).toHaveCount(0)
    expect(await card.innerText()).not.toContain('Walnut Plugin Demo')
    expect((await section.innerText()).split('Walnut Plugin Demo').length - 1).toBe(1)
    const cardText = await card.innerText()
    expect(cardText).not.toMatch(/https?:\/\/|git@|file:\/\/|@ [0-9a-f]{7}|sha(256|512)-/)
    expect(cardText).toMatch(/git, /)
    expect(cardText).not.toContain('not installed on this machine')
    await showPlugin(page, 'walnut-demo')
    await expect(rowChip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    expect(await cardChip.getAttribute('data-update-kind')).toBe(await rowChip.getAttribute('data-update-kind'))
    // The plugin's page owns the verb: with an update available there is exactly ONE
    // Update for this slug in the whole page, and it is on the plugin's page.
    const origin = path.join(fixtureHome, 'native-plugin-repo')
    await fs.writeFile(path.join(origin, 'FIXTURE-NOTES.md'), 'A third upstream change.\n')
    await commitAll(origin, 'Upstream change three')
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await expect(cardChip).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await showPlugin(page, 'walnut-demo')
    await expect(rowChip).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await expect(page.locator('[data-testid="plugin-update-walnut-demo"], [data-testid="plugin-update-source-native-plugin-repo"]')).toHaveCount(1)
    await expect(page.getByTestId('plugin-update-walnut-demo')).toBeVisible()
    await page.getByTestId('plugin-update-walnut-demo').click()
    await expect(page.getByTestId('plugin-update-feedback-walnut-demo')).toContainText('Updated to', { timeout: 60_000 })
    await expect(cardChip).toHaveAttribute('data-update-kind', 'current', { timeout: 5_000 })
    await expect(page.getByTestId('plugin-update-feedback-source-native-plugin-repo')).toHaveCount(0)
  })

  test('(h) offline: header says Offline, Check now is disabled, nothing is requested; back online checks once', async ({ page, context, browserName }) => {
    test.skip(browserName === 'webkit', 'WebKit does not flip navigator.onLine under setOffline')
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'walnut-demo')
    await expect(page.getByTestId('update-chip-walnut-demo')).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    await showGrid(page)
    const gets: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/plugin-updates') gets.push(req.url())
    })
    await context.setOffline(true)
    try {
      const checkedAt = page.getByTestId('plugin-updates-checked-at')
      await expect(checkedAt).toHaveText(/^Offline, last checked /)
      const checkNow = page.getByTestId('plugin-updates-check-now')
      await expect(checkNow).toBeDisabled()
      await expect(checkNow).toHaveAttribute('title', 'You are offline. Check again when you are back online.')
      await page.waitForTimeout(1_500)
      expect(gets).toEqual([])
      // Chips keep what they knew, marked stale (C49); no wall of warnings. Opening the
      // plugin's page asks for nothing either.
      await showPlugin(page, 'walnut-demo')
      await expect(page.getByTestId('update-chip-walnut-demo')).toContainText('Up to date')
      await expect(page.getByTestId('update-chip-walnut-demo')).toHaveClass(/plugin-update-chip--stale/)
      expect(gets).toEqual([])
      // Two passive GETs closer than 5 s collapse (online + the WS reconnect that follows it),
      // so the network comes back more than 5 s after the GET that opened the section.
      await page.waitForTimeout(4_500)
    } finally {
      await context.setOffline(false)
    }
    await expect.poll(() => gets.length, { timeout: 15_000 }).toBe(1)
    await expect(page.getByTestId('update-chip-walnut-demo')).not.toHaveClass(/plugin-update-chip--stale/)
    await showGrid(page)
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /, { timeout: 15_000 })
    await expect(page.getByTestId('plugin-updates-check-now')).toBeEnabled()
  })

  test('(C28) a failing status GET shows Could not check with Retry; plugins keep their chips', async ({ page }) => {
    await page.route('**/api/plugin-updates*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }))
    try {
      await page.goto(`http://127.0.0.1:${fixturePort}/`)
      await openPlugins(page)
      const checkedAt = page.getByTestId('plugin-updates-checked-at')
      await expect(checkedAt).toHaveText('Could not check', { timeout: 30_000 })
      await expect(page.getByTestId('plugin-updates-retry')).toBeVisible()
      // ONE verb after a failed GET: Retry replaces Check now, never both (N9).
      await expect(page.getByTestId('plugin-updates-check-now')).toHaveCount(0)
      expect((await page.locator('.plugin-store-updates-head').innerText()).replace(/\s+/g, ' ').trim()).toBe('Could not check Retry')
      await showPlugin(page, 'acme-tracker')
      const chip = page.getByTestId('update-chip-acme-tracker')
      await expect(chip).toBeVisible()
      expect(['pending', 'unchecked']).toContain(await chip.getAttribute('data-update-kind'))
      await expect(page.getByTestId('plugin-row-acme-tracker')).toBeVisible()
    } finally {
      await page.unroute('**/api/plugin-updates*')
    }
    await showGrid(page)
    await page.getByTestId('plugin-updates-retry').click()
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /, { timeout: 30_000 })
    await expect(page.getByTestId('plugin-updates-retry')).toHaveCount(0)
    await showPlugin(page, 'acme-tracker')
    await expect(page.getByTestId('update-chip-acme-tracker')).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
  })

  test('(n) Tab order follows the DOM: the switch, then the chip, Check again, then Remove', async ({ page, browserName }) => {
    // Safari reaches buttons with Option+Tab (plain Tab walks text fields only).
    const tabKey = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'walnut-demo')
    const chip = page.getByTestId('update-chip-walnut-demo')
    await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    const detail = page.getByTestId('plugin-detail')
    const focusable = await detail.evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]'))
      .filter((node) => !node.hasAttribute('disabled') && node.tabIndex >= 0 && node.getClientRects().length > 0)
      .map((node) => node.dataset.testid || node.id || node.textContent?.trim() || ''))
    // The switch sits in the header, before every update control.
    expect(focusable.indexOf('plugin-toggle-walnut-demo')).toBeGreaterThanOrEqual(0)
    expect(focusable.indexOf('plugin-toggle-walnut-demo')).toBeLessThan(focusable.indexOf('update-chip-walnut-demo'))
    // From the chip: Check again, then Remove, the last section on the page.
    const expected = focusable.slice(focusable.indexOf('update-chip-walnut-demo'), focusable.indexOf('plugin-remove-walnut-demo') + 1)
    expect(expected[0]).toBe('update-chip-walnut-demo')
    expect(expected[1]).toBe('plugin-check-walnut-demo')
    expect(expected[expected.length - 1]).toBe('plugin-remove-walnut-demo')
    await chip.focus()
    const seen: string[] = []
    for (let i = 0; i < expected.length; i += 1) {
      seen.push(await page.evaluate(() => {
        const node = document.activeElement as HTMLElement | null
        return node?.dataset.testid || node?.id || node?.textContent?.trim() || ''
      }))
      await page.keyboard.press(tabKey)
    }
    expect(seen).toEqual(expected)
    // Enter and Space on the header button work like a click (it goes busy, then settles).
    await showGrid(page)
    const checkNow = page.getByTestId('plugin-updates-check-now')
    await checkNow.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(CHECKED_AT, { timeout: 30_000 })
  })

  test('(e)(C34)(C35) light, dark and 960px: screenshots, contrast, one-line actions', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      await expect(page.getByTestId(`update-chip-${id}`)).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    }
    await fs.mkdir(UPDATE_SHOT_DIR, { recursive: true })
    const installed = page.getByTestId('plugin-store-installed')
    // A MIX of chip kinds for the shots and the contrast pass, not three "Up to date": the git
    // source goes behind (available, blue) and the linked checkout gets a scratch file (dirty,
    // amber), so the colours that failed 4.5:1 on the light card are the ones measured (C34, N5).
    const origin = path.join(fixtureHome, 'native-plugin-repo')
    await fs.writeFile(path.join(origin, 'FIXTURE-NOTES.md'), 'A shot-time upstream change.\n')
    await commitAll(origin, 'Upstream change for the shots')
    const scratch = path.join(fixtureHome, 'linked-work', 'acme-notes', 'scratch.txt')
    await fs.writeFile(scratch, 'uncommitted for the shots\n')
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /, { timeout: 30_000 })
    const expectedKind: Record<string, string> = { 'walnut-demo': 'available', 'acme-tracker': 'dirty', 'acme-notes': 'dirty' }
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      await expect(page.getByTestId(`update-chip-${id}`)).toHaveAttribute('data-update-kind', expectedKind[id], { timeout: 30_000 })
    }
    // Every chip, each on its own plugin's page.
    const contrastAll = async (theme: string) => {
      const kinds = new Set<string>()
      for (const [i, id] of UPDATABLE.entries()) {
        await showPlugin(page, id)
        const chip = page.getByTestId(`update-chip-${id}`)
        const kind = (await chip.getAttribute('data-update-kind')) ?? ''
        kinds.add(kind)
        // Soft, so every chip in both themes is measured and reported in one run.
        expect.soft(await contrastAgainstCard(chip), `${theme} chip ${i} (${kind}) contrast`).toBeGreaterThanOrEqual(4.5)
        // The one badge, its tone by what it says: an update is the accent, local changes amber.
        await expect(chip).toHaveClass(kind === 'available' ? /\bbadge-accent\b/ : /\bbadge-warning\b/)
      }
      expect([...kinds].sort()).toEqual(['available', 'dirty'])
      // The 12px header time reads at 4.5:1 too (N20).
      await showGrid(page)
      expect.soft(await contrastAgainstCard(page.getByTestId('plugin-updates-checked-at')), `${theme} header contrast`).toBeGreaterThanOrEqual(4.5)
    }
    // Viewport shots (the grid scrolls inside the Apps page, so an element shot would only
    // show the part on screen anyway); the installed group's head is scrolled to the top.
    const shoot = async (name: string) => {
      await showGrid(page)
      // Picking a theme scrolls the pane to the theme picker; wait until the group's head
      // is actually on screen (WebKit finishes the scroll a frame late) before shooting.
      // The nav click's own smooth scroll can land AFTER an instant scroll here (WebKit), so
      // scroll, let a few frames pass, and repeat until the head stays put near the top.
      const head = installed.locator('.apps-plugins-bar')
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await installed.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior }))
        await page.waitForTimeout(200)
        const top = (await head.boundingBox())?.y ?? -1
        if (top >= 0 && top < 160) break
      }
      await expect(head).toBeInViewport()
      await page.screenshot({ path: path.join(UPDATE_SHOT_DIR, name) })
      // And the page that holds the update controls, from its top.
      await showPlugin(page, 'walnut-demo')
      await expect(page.getByTestId('plugin-detail-back')).toBeInViewport()
      await page.screenshot({ path: path.join(UPDATE_SHOT_DIR, name.replace('installed-', 'detail-')) })
    }
    await shoot('installed-light.png')
    await contrastAll('light')
    await pickTheme(page, 'Dark')
    await shoot('installed-dark.png')
    await contrastAll('dark')
    await pickTheme(page, 'Light')

    await page.setViewportSize({ width: 960, height: 800 })
    await showGrid(page)
    await expect(page.getByTestId('plugin-updates-check-now')).toBeVisible()
    // Nothing scrolls sideways at 960px, on the grid or on a plugin's page (N6). On failure
    // the message names the descendants that stick out.
    const noSideways = async (selectors: string[]) => {
      for (const selector of selectors) {
        const measured = await page.locator(selector).evaluate((el) => {
          const box = el.getBoundingClientRect()
          const out: string[] = []
          for (const node of Array.from(el.querySelectorAll<HTMLElement>('*'))) {
            const r = node.getBoundingClientRect()
            if (r.width > 0 && r.right > box.right + 1) {
              const section = node.closest('[data-testid]')?.getAttribute('data-testid') ?? '?'
              out.push(`[${section}] ${node.tagName.toLowerCase()}#${node.id}.${String(node.className).split(' ').slice(0, 2).join('.')} right=${Math.round(r.right)} (box ${Math.round(box.right)})`)
            }
          }
          return { scroll: el.scrollWidth, client: el.clientWidth, out: out.slice(0, 8) }
        })
        expect(measured.scroll, `${selector} overflows: ${measured.out.join('; ')}`).toBeLessThanOrEqual(measured.client)
      }
    }
    await noSideways(['[data-testid="plugin-store-installed"]', '.apps-page'])
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      // The Version section's rows keep their controls on one line, inside the row.
      const rows = page.getByTestId(`plugin-version-${id}`).locator('.settings-row')
      for (let i = 0; i < await rows.count(); i += 1) {
        const row = rows.nth(i)
        const measured = await row.evaluate((el) => {
          const actions = el.querySelector('.settings-row-actions')
          const rowRect = el.getBoundingClientRect()
          const kids = actions ? Array.from(actions.children) as HTMLElement[] : []
          return {
            tops: kids.map((k) => k.getBoundingClientRect().top),
            bottoms: kids.map((k) => k.getBoundingClientRect().bottom),
            rights: kids.map((k) => k.getBoundingClientRect().right),
            rowRight: rowRect.right,
            scroll: el.scrollWidth,
            client: el.clientWidth,
          }
        })
        // One line: every control overlaps every other vertically (a centred switch is
        // shorter than a button, so identical tops would be the wrong test).
        if (measured.tops.length > 1) {
          expect(Math.max(...measured.tops), `${id} version row ${i} actions on one line`).toBeLessThan(Math.min(...measured.bottoms))
        }
        for (const right of measured.rights) expect(right).toBeLessThanOrEqual(measured.rowRight + 1)
        expect(measured.scroll).toBeLessThanOrEqual(measured.client + 1)
      }
      // The chip stays whole: one line tall, wherever its row wrapped it.
      const height = await page.getByTestId(`update-chip-${id}`).evaluate((el) => el.clientHeight)
      expect(height).toBeLessThanOrEqual(26)
      await noSideways(['[data-testid="plugin-detail"]', '.apps-page'])
    }
    await shoot('installed-narrow.png')
    // Where a plugin comes from is still whole at 960px wide: its facts stay inside the page.
    await showPlugin(page, 'acme-notes')
    const source = page.getByTestId('plugin-source-acme-notes')
    await source.scrollIntoViewIfNeeded()
    const rect = (await source.boundingBox())!
    expect(rect.x).toBeGreaterThanOrEqual(0)
    expect(rect.x + rect.width).toBeLessThanOrEqual(960)
    await noSideways(['[data-testid="plugin-source-acme-notes"]'])
    await page.setViewportSize({ width: 1280, height: 800 })
    // Back to a clean fixture for the tests after this one: take the source update, drop the
    // scratch file and re-check the checkout.
    await fs.rm(scratch, { force: true })
    await showPlugin(page, 'walnut-demo')
    await page.getByTestId('plugin-update-walnut-demo').click()
    await expect(page.getByTestId('plugin-update-feedback-walnut-demo')).toContainText('Updated to', { timeout: 60_000 })
    await showPlugin(page, 'acme-tracker')
    await page.getByTestId('update-chip-acme-tracker').click()
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      await expect(page.getByTestId(`update-chip-${id}`)).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    }
  })

  test('(N1)(N2) a failed Update is one sentence with the raw text behind Details; the stale chip keeps its count', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'acme-tracker')
    const tracker = page.getByTestId('update-chip-acme-tracker')
    await expect(tracker).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    const publisher = path.join(fixtureHome, 'linked-publisher')
    await fs.writeFile(path.join(publisher, 'acme-tracker', 'CHANGES.md'), 'upstream for the failure test\n')
    await commitAll(publisher, 'Publisher change for the failure test')
    await git(publisher, 'push', 'origin', 'main')
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await showPlugin(page, 'acme-tracker')
    await expect(tracker).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await expect(tracker).toContainText('1 commit behind')
    const origin = path.join(fixtureHome, 'linked-origin.git')
    await fs.rename(origin, `${origin}.away`)
    try {
      // Update against a remote that is gone: the page says ONE sentence, never git's own words.
      await page.getByTestId('plugin-update-acme-tracker').click()
      const feedback = page.getByTestId('plugin-update-feedback-acme-tracker')
      await expect(feedback).toContainText('Could not update:', { timeout: 60_000 })
      const line = await feedback.locator('.plugin-update-feedback-text').innerText()
      expect(line).toMatch(/^Could not update: /)
      expect(line).not.toMatch(/(^|[\s'"])\/(Users|home|private|var|tmp|opt)\//)
      expect(line).not.toMatch(/fatal:|git exited|error:/)
      expect(line).not.toMatch(/linked-work|linked-publisher/)
      expect(line.length).toBeLessThanOrEqual(160)
      // The raw text is one click away, and only there.
      const details = feedback.getByRole('button', { name: 'Details' })
      await expect(details).toBeVisible()
      await details.click()
      const detail = feedback.locator('.plugin-update-detail')
      await expect(detail).toBeVisible()
      expect(await detail.innerText()).toMatch(/fatal:|does not appear to be a git repository|linked-origin/)
      // A re-check while the remote is gone keeps the count it knew (N2): 1 COMMIT BEHIND, stale,
      // never a vaguer UPDATE AVAILABLE; the tooltip is scrubbed and ends in whole words.
      await tracker.click()
      await expect(tracker).toHaveAttribute('data-update-kind', 'unreachable', { timeout: 30_000 })
      await expect(tracker).toHaveClass(/plugin-update-chip--stale/)
      await expect(tracker).toContainText('1 commit behind')
      await expect(tracker).not.toContainText('Update available')
      const title = (await tracker.getAttribute('title')) ?? ''
      expect(title).toContain('Last checked')
      expect(title).not.toMatch(/(^|[\s'"])\/(Users|home|private|var|tmp|opt)\//)
      expect(title).not.toMatch(/fatal:|git exited/)
      expect(title).toMatch(/(does not appear to be a git repository\.|\.\.\.) Click to check again\.$/)
      expect(title.length).toBeLessThanOrEqual(120 + 'Could not reach the remote just now. Last checked 59 minutes ago.  Click to check again.'.length)
      // The Update stays for the last known available, disabled with the offline reason.
      await expect(page.getByTestId('plugin-update-acme-tracker')).toBeDisabled()
      await expect(page.getByTestId('plugin-update-wrap-acme-tracker')).toHaveAttribute('title', /Could not reach the remote/)
      // The sibling shares the checkout, so it keeps the same count.
      await showPlugin(page, 'acme-notes')
      await expect(page.getByTestId('update-chip-acme-notes')).toContainText('1 commit behind')
    } finally {
      await fs.rename(`${origin}.away`, origin)
    }
    await showPlugin(page, 'acme-tracker')
    await tracker.click()
    await expect(tracker).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    await page.getByTestId('plugin-update-acme-tracker').click()
    await expect(page.getByTestId('plugin-update-feedback-acme-tracker')).toContainText('Updated to', { timeout: 60_000 })
    await expect(tracker).toHaveAttribute('data-update-kind', 'current', { timeout: 5_000 })
  })

  test('(N3) coming back to the window re-reads status: a fix made outside Walnut shows without a click', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'acme-tracker')
    const tracker = page.getByTestId('update-chip-acme-tracker')
    await expect(tracker).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    const publisher = path.join(fixtureHome, 'linked-publisher')
    await fs.writeFile(path.join(publisher, 'acme-tracker', 'CHANGES.md'), 'upstream for the focus test\n')
    await commitAll(publisher, 'Publisher change for the focus test')
    await git(publisher, 'push', 'origin', 'main')
    await showGrid(page)
    await page.getByTestId('plugin-updates-check-now').click()
    await showPlugin(page, 'acme-tracker')
    await expect(tracker).toHaveAttribute('data-update-kind', 'available', { timeout: 30_000 })
    // The batch is over (no poll in flight) before the passive reads are counted.
    await expect(page.getByTestId('plugin-updates-checked-at')).toHaveText(/^Checked /)
    await expect(page.getByTestId('plugin-updates-check-now')).toBeEnabled()
    const gets: string[] = []
    const posts: string[] = []
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (req.method() === 'GET' && url.pathname === '/api/plugin-updates') gets.push(url.search)
      if (req.method() === 'POST' && /\/(linked\/check|plugin-sources\/[^/]+\/check)$/.test(url.pathname)) posts.push(url.pathname)
    })
    // The user pulls in a terminal. Walnut did not do it, so only a fresh read can know.
    await git(path.join(fixtureHome, 'linked-work'), 'pull', '--ff-only')
    // A window switch minutes after a check asks nothing (C60): the check is fresh.
    await page.waitForTimeout(1_100)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForTimeout(1_500)
    expect(gets, 'a fresh check gates the focus re-read').toEqual([])
    // Eleven minutes later (page clock only; the server keeps real time and so serves its
    // cache without fetching) the same focus is one passive GET.
    await page.clock.setSystemTime(Date.now() + 11 * 60_000)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => gets.length, { timeout: 10_000 }).toBe(1)
    await expect(tracker).toHaveAttribute('data-update-kind', 'current', { timeout: 15_000 })
    // The sibling's page reads the same fresh answer.
    await showPlugin(page, 'acme-notes')
    await expect(page.getByTestId('update-chip-acme-notes')).toHaveAttribute('data-update-kind', 'current')
    expect(posts).toEqual([])
    // A passive read never fetches: the header time is the last real check, not "just now"
    // (the server keeps its own 10 min gate), and the GET carried no refresh flag.
    expect(gets[0]).not.toContain('refresh=1')
    // Coming back through visibility does the same, once per return, not once per event.
    // Two passive reads closer than PASSIVE_DEBOUNCE_MS (5 s) collapse, so wait it out first.
    await page.waitForTimeout(5_500)
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    await expect.poll(() => gets.length, { timeout: 10_000 }).toBe(2)
    await page.waitForTimeout(1_500)
    expect(gets.length).toBe(2)
  })

  test('(N4) a source added through the form gets its chip without a click; Remove re-reads too', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    await showPlugin(page, 'walnut-demo')
    await expect(page.getByTestId('update-chip-walnut-demo')).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    // A second git source with one plugin, made here under the fixture home.
    const repo = path.join(fixtureHome, 'second-source-repo')
    await fs.mkdir(path.join(repo, 'sample-second'), { recursive: true })
    await fs.writeFile(path.join(repo, 'sample-second', 'manifest.json'), JSON.stringify({
      id: 'sample-second',
      name: 'Sample Second',
      description: 'A second source for the update tests',
      version: '0.1.0',
      apiVersion: 1,
      engines: { walnut: '>=0.3.2' },
      server: 'server.mjs',
    }, null, 2))
    await fs.writeFile(path.join(repo, 'sample-second', 'server.mjs'), 'export function activate() {}\n')
    await git(repo, 'init', '--initial-branch=main')
    await commitAll(repo, 'Add the second source fixture')
    const gets: string[] = []
    const posts: string[] = []
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (req.method() === 'GET' && url.pathname === '/api/plugin-updates') gets.push(url.search)
      if (req.method() === 'POST' && /\/(linked\/check|plugin-sources\/[^/]+\/check)$/.test(url.pathname)) posts.push(url.pathname)
    })
    await openAddForm(page)
    const pluginStore = page.locator('#plugin-store')
    await pluginStore.locator('#plugin-source-url').fill(pathToFileURL(repo).href)
    await pluginStore.getByRole('button', { name: 'Install', exact: true }).click()
    await expect(page.getByTestId('plugin-card-sample-second')).toBeVisible({ timeout: 30_000 })
    // Remove the source later: its card goes, and status is re-read for what is left. The
    // plugin's page owns Remove while the plugin is loaded; the source card has none (N3-17).
    const card = page.getByTestId('plugin-source-second-source-repo')
    await expect(card).toBeVisible()
    await expect(card.getByRole('button', { name: 'Remove' })).toHaveCount(0)
    await openPluginDetail(page, 'sample-second')
    // Settles to Up to date on its own: no chip click, no per-row POST, no reload.
    const chip = page.getByTestId('update-chip-sample-second')
    await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
    await expect(chip).toContainText('Up to date')
    await expect(page.getByTestId('update-chip-source-second-source-repo')).toHaveAttribute('data-update-kind', 'current')
    expect(posts).toEqual([])
    expect(gets.length).toBeGreaterThanOrEqual(1)
    // Remove the source: its card goes, and status is re-read for what is left. (The loaded
    // plugin itself stays in memory until a restart; the page says so in its banner.)
    const before = gets.length
    // One Remove on the plugin's page, and it names what it removes (`Remove Sample Second`).
    await expect(page.getByTestId('plugin-detail').getByRole('button', { name: /^Remove / })).toHaveCount(1)
    const remove = page.getByTestId('plugin-remove-sample-second')
    await expect(remove).toHaveAccessibleName('Remove Sample Second')
    // Two steps in place: the first click arms, the second removes.
    await remove.click()
    await expect(remove).toHaveText('Confirm remove')
    await remove.click()
    // A removed plugin's page goes back to the grid.
    await expect(page.getByTestId('plugin-detail')).toHaveCount(0, { timeout: 30_000 })
    await expect(card).toHaveCount(0, { timeout: 30_000 })
    await expect.poll(() => gets.length, { timeout: 10_000 }).toBeGreaterThan(before)
    await showPlugin(page, 'walnut-demo')
    await expect(page.getByTestId('update-chip-walnut-demo')).toHaveAttribute('data-update-kind', 'current')
  })

  test('(k)(C20)(C21)(C22) where it comes from: the facts, ~ path, full-path copy; the source card flyout in viewport, Esc closes', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${fixturePort}/`)
    await openPlugins(page)
    await ensureSourceInstalled(page)
    // No text glyphs anywhere in a chip; its icon is drawn, in the text colour.
    for (const id of UPDATABLE) {
      await showPlugin(page, id)
      const chip = page.getByTestId(`update-chip-${id}`)
      await expect(chip).toHaveAttribute('data-update-kind', 'current', { timeout: 30_000 })
      expect(await chip.textContent()).not.toMatch(BANNED_GLYPHS)
      expect(await page.getByTestId(`plugin-source-${id}`).textContent()).not.toMatch(BANNED_GLYPHS)
      expect(await chip.locator('svg[stroke="currentColor"]').count()).toBeGreaterThan(0)
    }
    // A linked checkout's page says where it runs from, the checkout, the remote and the
    // branch at its commit, each a row of its own (the old provenance flyout, inline now).
    await showPlugin(page, 'acme-tracker')
    const source = page.getByTestId('plugin-source-acme-tracker')
    const fact = (label: string) => source.locator(`[data-fact="${label}"]`)
    for (const label of ['Comes from', 'Its code', 'Repository', 'Remote', 'Branch']) await expect(fact(label)).toHaveCount(1)
    const repoValue = (await fact('Repository').locator('.apps-fact-value code').innerText()).trim()
    // Needs the server's homeDir on /registry (or a checkoutDisplay per row): the client only folds.
    expect.soft(repoValue, 'Repository is shown relative to the home directory').toMatch(/^~\//)
    expect.soft(repoValue).not.toMatch(/^\/(Users|home|private|var)/)
    const branch = await fact('Branch').locator('.apps-fact-value').innerText()
    expect(branch).toContain('main')
    expect(branch).toMatch(/[0-9a-f]{7}/)
    expect(await fact('Remote').locator('.apps-fact-value').innerText()).not.toMatch(/^(file|https?|ssh):\/\//)
    await page.evaluate(() => {
      document.addEventListener('copy', (e) => {
        (window as unknown as { __copied?: string }).__copied = e.clipboardData?.getData('text/plain') ?? ''
      })
    })
    // Copy takes the full path, never the folded one.
    // The shared Copy key names itself "Copied" while it says so: the name matches both.
    const copy = fact('Repository').getByRole('button', { name: /Copy repository|Copied/ })
    await copy.click()
    await expect(copy).toHaveText('Copied')
    const copied = await page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? '')
    expect(copied).toMatch(/^\//)
    expect(copied.endsWith('linked-work')).toBe(true)
    // The facts stay inside the viewport's width.
    const viewport = page.viewportSize()!
    const rect = (await source.boundingBox())!
    expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width)
    await showGrid(page)
    // The source card sits at the bottom of the page: its flyout still lands in the viewport.
    const sourceTrigger = page.getByTestId('provenance-trigger-source-native-plugin-repo')
    await sourceTrigger.scrollIntoViewIfNeeded()
    expect(await sourceTrigger.textContent()).not.toMatch(BANNED_GLYPHS)
    // The trigger is a real 24px target.
    const box = (await sourceTrigger.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
    await sourceTrigger.click()
    const sourceFlyout = page.getByTestId('provenance-flyout-source-native-plugin-repo')
    await expect(sourceFlyout).toBeVisible()
    await expect(sourceFlyout).toHaveAttribute('role', 'dialog')
    // Clicking inside keeps it open; an outside click closes it.
    await sourceFlyout.locator('dt').first().click()
    await expect(sourceFlyout).toBeVisible()
    await page.getByTestId('apps-plugins-count').click({ position: { x: 4, y: 4 } })
    await expect(sourceFlyout).toHaveCount(0)
    await sourceTrigger.scrollIntoViewIfNeeded()
    await sourceTrigger.click()
    await expect(sourceFlyout).toBeVisible()
    expect(await sourceFlyout.locator('dt').allTextContents()).toEqual(['Source', 'Installed at', 'Id'])
    await expect(sourceFlyout.locator('dd').first()).toContainText('file://')
    await expect(sourceFlyout.getByRole('button', { name: 'Copy URL' })).toBeVisible()
    const sourceRect = (await sourceFlyout.boundingBox())!
    expect(sourceRect.y + sourceRect.height).toBeLessThanOrEqual(viewport.height)
    expect(sourceRect.y).toBeGreaterThanOrEqual(0)
    // Esc (with focus in the dialog) closes and returns focus to the trigger.
    await sourceFlyout.getByRole('button', { name: /Copy URL|Copied/ }).focus()
    await page.keyboard.press('Escape')
    await expect(sourceFlyout).toHaveCount(0)
    expect(await sourceTrigger.evaluate((el) => el === document.activeElement)).toBe(true)
  })
})

test('reloads, isolates a render crash, restores, adapts to mobile, and disables cleanly', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  // The Ask Walnut composer is used below, and it starts hidden until opened.
  await openChatOnLoad(page)
  await page.goto(`http://127.0.0.1:${fixturePort}/`)
  await openDemo(page)

  const installedBundle = path.join(
    fixtureHome,
    'plugin-stores',
    'native-plugin-repo',
    'dist',
    'web.mjs',
  )
  const originalBundle = await fs.readFile(installedBundle, 'utf8')
  expect(originalBundle).toContain('Native plugin app')
  await fs.writeFile(installedBundle, originalBundle.replace('Native plugin app', 'Native plugin app reloaded'))
  const reload = await page.request.post(`http://127.0.0.1:${fixturePort}/api/plugin-runtime/walnut-demo/reload`)
  expect(reload.ok(), await reload.text()).toBe(true)
  await openDemo(page)
  await expect(page.getByText('Native plugin app reloaded', { exact: true })).toBeVisible({ timeout: 30_000 })

  const crashBundle = `
export async function activate(walnut) {
  function CrashApp() { throw new Error('Plugin App fixture crash'); }
  walnut.ui.app({ id: 'main', title: 'Plugin Demo', component: CrashApp, placement: 'sidebar' });
}
`
  await fs.writeFile(installedBundle, crashBundle)
  try {
    const crashReload = await page.request.post(`http://127.0.0.1:${fixturePort}/api/plugin-runtime/walnut-demo/reload`)
    expect(crashReload.ok(), await crashReload.text()).toBe(true)
    await expandSidebar(page)
    await page.getByTestId('sidebar-app-walnut-demo:main').click()
    await expect(page).toHaveURL(/\/apps\/walnut-demo~main$/)
    await expect(page.getByText('Walnut Plugin Demo failed to render')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('Plugin App fixture crash')).toBeVisible()
    await expect(page.locator('.sidebar')).toBeVisible()
  } finally {
    await fs.writeFile(installedBundle, originalBundle)
    const recoveryReload = await page.request.post(`http://127.0.0.1:${fixturePort}/api/plugin-runtime/walnut-demo/reload`)
    if (!recoveryReload.ok()) {
      throw new Error(`Plugin recovery reload failed: ${await recoveryReload.text()}`)
    }
  }
  await openDemo(page)
  await expect(page.getByTestId('plugin-demo-app')).toBeVisible({ timeout: 30_000 })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.sidebar-toggle').click()
  await page.getByTestId('sidebar-app-walnut-demo:main').click()
  await expect(page.locator('.sidebar.open')).toHaveCount(0)
  await expect(page.getByTestId('plugin-demo-layout-mode')).toContainText('compact')
  expect(await page.getByTestId('plugin-demo-app').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  const [toggleBounds, kickerBounds] = await Promise.all([
    page.locator('.sidebar-toggle').boundingBox(),
    page.getByText('Native plugin app', { exact: true }).boundingBox(),
  ])
  expect(toggleBounds).not.toBeNull()
  expect(kickerBounds).not.toBeNull()
  expect(kickerBounds!.y).toBeGreaterThanOrEqual(toggleBounds!.y + toggleBounds!.height)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile.png'), fullPage: true })

  const disable = await page.request.post(`http://127.0.0.1:${fixturePort}/api/plugin-runtime/walnut-demo/disable`)
  expect(disable.ok(), await disable.text()).toBe(true)
  await expect(page.getByTestId('sidebar-app-walnut-demo:main')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator('style[data-walnut-plugin="walnut-demo"]')).toHaveCount(0)
  // Disabling the plugin while its App page is open does NOT teleport the reader
  // home. The page says the App is gone and offers the way back, which is what the
  // placement work deliberately replaced the silent bounce to `/` with — a reader
  // dropped on Home cannot tell a typo from a broken plugin.
  await expect(page.getByTestId('plugin-app-not-found')).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(new RegExp(`^http://127\\.0\\.0\\.1:${fixturePort}/apps/walnut-demo~main$`))
  const statsAfterDisable = await page.request.get(`http://127.0.0.1:${fixturePort}/api/plugins/walnut-demo/stats`)
  expect(statsAfterDisable.status()).toBe(404)

  await page.setViewportSize({ width: 1280, height: 800 })
  // And the way back works: the card's own link, clicked, is how the reader leaves.
  await page.getByRole('link', { name: 'Back to Walnut' }).click()
  await expect(page).toHaveURL(new RegExp(`^http://127\\.0\\.0\\.1:${fixturePort}/$`))
  const composer = page.locator('.main-page-chat .chat-input-textarea')
  await composer.click()
  // Typed, and anchored on an App that IS there: the palette renders nothing when
  // no command matches, so a bare absence assertion would pass even if the
  // palette never opened.
  await composer.pressSequentially('/app:', { delay: 15 })
  await expect(page.locator('.command-palette-item', { hasText: 'app:core:tasks' }))
    .toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.command-palette-item', { hasText: 'app:walnut-demo:main' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await composer.fill('')
  await openSettings(page)
  await expect(page.getByTestId('settings-nav-walnut-demo:demo')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})
