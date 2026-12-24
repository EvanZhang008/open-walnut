import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { clickMenu, consolePage, electronBinary, launchElectron, opened, pageServer, windows } from './electron-helpers'

/**
 * The parts of the Mac app on Chromium beside its window: the quick bar's panel with the console's
 * real /quickbar page, `open-walnut://` links, Reduce Transparency, and when a page that stays open
 * is loaded again. The system-wide key is never registered in a test copy: a press is an event here.
 */
test.skip(process.platform !== 'linux' || !electronBinary(), 'Electron is not installed in desktop/electron')
test.setTimeout(120_000)

let app: ElectronApplication | null = null
let data = ''
const launch = async (ports: string, env?: Record<string, string>): Promise<ElectronApplication> => {
  ({ app, data } = await launchElectron(ports, env))
  // Headless Electron has no screen, and the panel is placed by its size.
  await app.evaluate(({ screen }) => { screen.getDisplayNearestPoint = (() => ({ workArea: { x: 0, y: 25, width: 1440, height: 900 } })) as never })
  return app
}
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = null
  fs.rmSync(data, { recursive: true, force: true })
})

type Handlers = { webkit: { messageHandlers: { walnutQuickBar: { postMessage(m: unknown): void } } } }
const post = (page: Page, message: Record<string, unknown>): Promise<void> => page.evaluate((m) => (window as unknown as Handlers).webkit.messageHandlers.walnutQuickBar.postMessage(m), message)
const press = (a: ElectronApplication): Promise<void> => a.evaluate(({ app: main }) => { (main as unknown as NodeJS.EventEmitter).emit('walnut-quick-bar-press') })
const panel = (a: ElectronApplication): Promise<{ visible: boolean; width: number; height: number } | null> => a.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/quickbar'))
  return w ? { visible: w.isVisible(), width: w.getBounds().width, height: w.getBounds().height } : null
})
const openLink = (a: ElectronApplication, url: string): Promise<void> => a.evaluate(({ app: main }, u) => { main.emit('open-url', { preventDefault() {} } as never, u) }, url)
const log = (): string => fs.readFileSync(path.join(data, 'desktop.log'), 'utf8')

test('the quick bar: a press opens the real bar in a panel of its own, which goes, comes back, takes a picture and opens a page', async ({ baseURL }) => {
  const a = await launch(new URL(baseURL!).port)
  const page = await consolePage(a)

  await test.step('nothing while the experiment is off, and never the system-wide key in a test copy', async () => {
    await press(a)
    expect(await panel(a)).toBeNull()
    await post(page, { type: 'flag', on: true })
    await expect.poll(async () => { await press(a); return (await windows(a)).length }).toBe(2)
    expect(await a.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+Command+Space'))).toBe(false)
  })

  await expect.poll(() => a.windows().some((w) => w.url().endsWith('/quickbar'))).toBe(true)
  const bar = a.windows().find((w) => w.url().endsWith('/quickbar'))!
  await test.step('the page says it is a bar, and the panel takes its size', async () => {
    await expect(bar.locator('.qb-panel-bar .qb-bar')).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await panel(a))?.visible).toBe(true)
    const height = await bar.locator('.qb-panel').evaluate((el) => Math.ceil(el.getBoundingClientRect().height))
    await expect.poll(() => panel(a)).toEqual({ visible: true, width: 680, height: Math.max(56, height) })
    // The installed app's panel has this one handler, and paints no background over the glass.
    expect(await bar.evaluate(() => Object.keys((window as unknown as Handlers).webkit.messageHandlers))).toEqual(['walnutQuickBar'])
    expect(await bar.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
  })

  await test.step('the console\'s zoom leaves the panel as it is', async () => {
    await clickMenu(a, 'View', 'Zoom In')
    const factors = (): Promise<number[]> => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => Math.round(w.webContents.getZoomFactor() * 100)).sort())
    await expect.poll(factors).toEqual([100, 110])
    await clickMenu(a, 'View', 'Actual Size')
  })

  await test.step('a screenshot joins the bar, which was away for it and not closed', async () => {
    await a.evaluate(() => {
      const cp = process.getBuiltinModule('node:child_process')
      cp.execFile = ((file: string, args: string[], done: (e: null) => void) => {
        Object.assign(globalThis, { captured: [file, ...args.slice(0, 2)] })
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
        setTimeout(() => { process.getBuiltinModule('node:fs').writeFileSync(args[2], Buffer.from(png, 'base64')); done(null) }, 300)
      }) as never
    })
    await post(bar, { type: 'capture' })
    await expect.poll(async () => (await panel(a))?.visible).toBe(false)
    await expect(bar.locator('.qb-bar .chat-image-preview img')).toHaveCount(1)
    await expect.poll(async () => (await panel(a))?.visible).toBe(true)
    expect(await a.evaluate(() => (globalThis as unknown as { captured: string[] }).captured)).toEqual(['/usr/sbin/screencapture', '-i', '-x'])
  })

  await test.step('Escape puts the panel away and the next press brings the same page back', async () => {
    await bar.locator('.qb-bar textarea').first().focus()
    await expect(async () => {
      await bar.keyboard.press('Escape')
      expect((await panel(a))?.visible).toBe(false)
    }).toPass({ timeout: 10_000 })
    await press(a)
    await expect.poll(async () => (await panel(a))?.visible).toBe(true)
    expect((await windows(a)).length).toBe(2)
  })

  await test.step('what the bar opens goes to Walnut\'s window, with no browser asked', async () => {
    await post(bar, { type: 'open', to: '/settings' })
    await expect.poll(() => new URL(page.url()).pathname).toBe('/settings')
    expect(await opened(a)).toEqual([])
    expect(log()).toContain('"via":"taken"')
  })

  await test.step('the panel alone does not keep the app alive', async () => {
    const ended = a.waitForEvent('close')
    await a.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('/quickbar'))!.close() })
    await ended
    app = null
  })
})

test('the quick bar lets its page go when unused, goes with the switch, and hears only its own page', async () => {
  const server = await pageServer((url) => url === '/quickbar'
    ? '<title>Bar</title><p>bar</p><script>window.calls = []; const say = (mode, height) => webkit.messageHandlers.walnutQuickBar.postMessage({ type: "layout", mode, height }); window.__walnutQuickBar = { open() { calls.push("open"); say("bar", 90) }, hotkey() { calls.push("hotkey") }, close() { calls.push("close"); say("hidden", 0) } }; say("hidden", 0)</script>'
    : '<title>Walnut</title><p id="here">console</p>')
  try {
    const a = await launch(server.port, { WALNUT_DESKTOP_QUICKBAR_RELEASE_MS: '1500' })
    const page = await a.firstWindow()
    await expect(page.locator('#here')).toBeVisible()
    await post(page, { type: 'flag', on: true })
    await expect.poll(async () => { await press(a); return (await panel(a))?.visible }).toBe(true)
    expect((await panel(a))?.height).toBe(90)
    // The console's own window cannot place the panel, nor can another window turn the bar off.
    await post(page, { type: 'layout', mode: 'hidden', height: 0 })
    const bar = a.windows().find((w) => w.url().endsWith('/quickbar'))!
    await post(bar, { type: 'flag', on: false })
    await press(a)
    await expect.poll(() => bar.evaluate(() => (window as unknown as { calls: string[] }).calls.at(-1))).toBe('hotkey')
    expect((await panel(a))?.visible).toBe(true)
    // The receipts are the narrow card in the corner, and a click elsewhere leaves them there.
    const blur = (): Promise<void> => a.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/quickbar'))!.emit('blur') })
    await post(bar, { type: 'layout', mode: 'receipts', width: 360, height: 120 })
    await expect.poll(() => panel(a)).toEqual({ visible: true, width: 360, height: 120 })
    await blur()
    await press(a)
    await expect.poll(() => panel(a)).toEqual({ visible: true, width: 680, height: 90 })
    expect(await bar.evaluate(() => (window as unknown as { calls: string[] }).calls.slice(-2))).toEqual(['hotkey', 'open'])
    // Command-W is about the bar while the bar has the keyboard, then about the console again.
    const calls = (): Promise<string[]> => bar.evaluate(() => (window as unknown as { calls: string[] }).calls)
    const focused = (on: boolean): Promise<void> => a.evaluate(({ BrowserWindow }, f) => { BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/quickbar'))!.isFocused = () => f }, on)
    await focused(true)
    await clickMenu(a, 'File', 'Close Column')
    await expect.poll(async () => (await calls()).at(-1)).toBe('close')
    await focused(false)
    await press(a)
    await expect.poll(async () => (await panel(a))?.visible).toBe(true)
    // A click elsewhere takes the keyboard: the bar closes, and later its page goes.
    await blur()
    await expect.poll(async () => (await panel(a))?.visible ?? null).toBe(false)
    await expect.poll(() => panel(a), { timeout: 10_000 }).toBeNull()
    expect(log()).toContain('quickbar_panel_released')
    await press(a)
    await expect.poll(async () => (await panel(a))?.visible).toBe(true)
    // Its page may load itself again (a new build); a press after that reaches the new page.
    const again = a.windows().find((w) => w.url().endsWith('/quickbar'))!
    await again.evaluate(() => { (window as unknown as { calls: string[] }).calls.push('before'); location.reload() }).catch(() => {})
    await expect.poll(() => again.evaluate(() => (window as unknown as { calls?: string[] }).calls?.includes('before')).catch(() => true)).toBe(false)
    await expect.poll(async () => (await panel(a))?.visible).toBe(false)
    await press(a)
    await expect.poll(async () => (await panel(a))?.visible).toBe(true)
    expect(await again.evaluate(() => (window as unknown as { calls: string[] }).calls)).toEqual(['open'])
    await post(page, { type: 'flag', on: false })
    await expect.poll(() => panel(a)).toBeNull()
  } finally { server.close() }
})

test('a link waits for the console, goes to its page as it is, and one clicked on a page stays in the app', async () => {
  let up = false
  const server = await pageServer(() => `<title>${up ? 'Walnut' : 'Not yet'}</title><p id="here">console</p><a href="open-walnut://open?to=/tasks/c">c</a><script>window.took = []; if (!location.search) window.__walnutDesktop = { openLink: (l) => { took.push(l); return true } }</script>`)
  try {
    const a = await launch(server.port)
    const page = await a.firstWindow()
    await expect(page.getByText('Waiting for Walnut on this Mac')).toBeVisible()
    await openLink(a, 'open-walnut://open?to=/tasks/a')
    await openLink(a, 'https://example.com/not-ours')
    up = true
    const took = (): Promise<string[]> => page.evaluate(() => (window as unknown as { took?: string[] }).took ?? [])
    await expect(page.locator('#here')).toBeVisible({ timeout: 20_000 })
    await expect.poll(took).toEqual(['open-walnut://open?to=/tasks/a'])
    await openLink(a, 'open-walnut://open?to=/tasks/b')
    await page.getByText('c', { exact: true }).click({ noWaitAfter: true })
    await expect.poll(took).toEqual(['open-walnut://open?to=/tasks/a', 'open-walnut://open?to=/tasks/b', 'open-walnut://open?to=/tasks/c'])
    expect(await opened(a)).toEqual([])
    // An older console has no call for it and reads its address.
    await page.evaluate(() => { location.href = '/?older' })
    await expect.poll(() => page.evaluate(() => location.search + String('__walnutDesktop' in window)).catch(() => '')).toBe('?olderfalse')
    await openLink(a, 'open-walnut://open?to=/tasks/d')
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#open-link=${encodeURIComponent('open-walnut://open?to=/tasks/d')}`)
  } finally { server.close() }
})

test('Reduce Transparency takes the blur from every page at once, and is kept', async () => {
  const server = await pageServer(() => '<title>Walnut</title><style>p.glass { backdrop-filter: blur(9px) !important }</style><p id="here" class="glass">console</p>')
  try {
    const a = await launch(server.port)
    const page = await a.firstWindow()
    const blur = (): Promise<string> => page.locator('#here').evaluate((el) => getComputedStyle(el).backdropFilter)
    await expect(page.locator('#here')).toBeVisible()
    expect(await blur()).toBe('blur(9px)')
    await clickMenu(a, 'View', 'Reduce Transparency')
    await expect.poll(blur).toBe('none')
    await page.reload()
    await expect.poll(blur).toBe('none')
    expect(JSON.parse(fs.readFileSync(path.join(data, 'window.json'), 'utf8')).reduceGlass).toBe(true)
    await clickMenu(a, 'View', 'Reduce Transparency')
    await expect.poll(blur).toBe('blur(9px)')
  } finally { server.close() }
})

test('a newer build of the console never loads by itself: the page stays as it is, and the log names both builds', async () => {
  let build = 'aaa'
  const server = await pageServer(() => `<title>Walnut</title><p id="here">${build}</p><script src="/assets/index-${build}.js"></script><script>window.__walnutDesktop = { hasUnsavedWork: () => false }</script>`)
  try {
    // Nobody at the Mac (awayMs 0) and nothing typed: all the old rule waited for.
    const a = await launch(server.port, { WALNUT_DESKTOP_PAGE_RULES: JSON.stringify({ sampleMs: 300, minAgeMs: 0, awayMs: 0 }) })
    const page = await a.firstWindow()
    await expect(page.locator('#here')).toHaveText('aaa')
    await page.evaluate(() => { Object.assign(window, { mine: 'kept' }) })
    build = 'bbb'
    // The shell saw the newer build, over several of its looks at the page.
    await expect.poll(() => log().match(/"bundle":"aaa","servedBundle":"bbb"/g)?.length ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    await expect(page.locator('#here')).toHaveText('aaa')
    expect(await page.evaluate(() => (window as unknown as { mine?: string }).mine)).toBe('kept')
    // Every whole load of a page names its reason: there was the first one only.
    expect(log().split('\n').filter((l) => l.includes('page_load')).map((l) => /"why":"(\w+)"/.exec(l)?.[1])).toEqual(['console_opened'])
    expect(log()).not.toContain('webcontent_recycled')
  } finally { server.close() }
})

test('a page that holds too much memory and unsaved text says so on a card; its button names the text, then gives the page a new process', async () => {
  const server = await pageServer(() => '<title>Walnut</title><p id="here">console</p><div data-testid="corner-stack"></div><script>window.__walnutDesktop = { hasUnsavedWork: () => true, listUnsavedWork: () => [{ what: "A note", where: "Notes" }] }</script>')
  try {
    const a = await launch(server.port, { WALNUT_DESKTOP_PAGE_RULES: JSON.stringify({ sampleMs: 300, minAgeMs: 0, awayMs: 0, warnMB: 1, recycleMB: 1, forceMB: 100_000, spikeMs: 0, quietMs: 0 }) })
    const page = await a.firstWindow()
    await expect(page.locator('#here')).toBeVisible()
    await a.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async (_w: unknown, o: { detail: string }) => { Object.assign(globalThis, { asked: o.detail }); return { response: 1, checkboxChecked: false } }) as never
    })
    // On a screen a page of this size only waits to leave it; this one has been put away.
    const pid = await a.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.isMinimized = () => true; return w.webContents.getOSProcessId() })
    const card = (): Promise<string> => a.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getURL().includes('notice.html'))?.executeJavaScript('document.body.innerText') ?? '')
    await expect.poll(card, { timeout: 15_000 }).toMatch(/Using \d+ MB of memory[\s\S]*Reload Page/)
    expect(await page.getByTestId('corner-stack').evaluate((el) => el.style.marginBottom)).toBe('100px')
    await a.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getURL().includes('notice.html'))!.executeJavaScript(`document.getElementById('reload').click()`))
    await expect.poll(() => a.evaluate(() => (globalThis as unknown as { asked?: string }).asked)).toContain('A note \u00b7 Notes')
    await expect.poll(() => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId())).not.toBe(pid)
    await expect.poll(() => a.evaluate(({ BrowserWindow }) => Promise.race([BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(`!!document.getElementById('here')`).catch(() => false), new Promise((r) => setTimeout(() => r(false), 1000))]))).toBe(true)
  } finally { server.close() }
})
