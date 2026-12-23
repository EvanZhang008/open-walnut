import { expect, test, type ElectronApplication } from '@playwright/test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { clickMenu, consolePage, electronBinary, launchElectron, listen, opened, windows } from './electron-helpers'

/**
 * The Mac app on Chromium (desktop/electron): the real program, in a window nobody sees, on the
 * fixture server's console. What a page cannot check from a browser: the names the page finds, where
 * links and new windows go, a page process that dies, a server that is not there yet.
 * Needs Electron's own binary: `bun install && bun x install-electron && bun run build` there.
 * The quick bar's panel, links, and the page's own care: electron-parts.spec.ts.
 */

test.skip(process.platform !== 'linux' || !electronBinary(), 'Electron is not installed in desktop/electron')
test.setTimeout(120_000)

let app: ElectronApplication | null = null
let data = ''

async function launch(ports: string): Promise<ElectronApplication> {
  ({ app, data } = await launchElectron(ports))
  return app
}

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = null
  fs.rmSync(data, { recursive: true, force: true })
})

test('the console runs in the app: its handlers, its windows and its links', async ({ baseURL }) => {
  const port = new URL(baseURL!).port
  const a = await launch(port)
  const page = await consolePage(a)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await test.step('the page finds the Mac app, and only the parts this one has', async () => {
    expect(await page.evaluate(() => Object.keys((window as unknown as { webkit: { messageHandlers: object } }).webkit.messageHandlers).sort()))
      .toEqual(['walnutChrome', 'walnutClipboard', 'walnutNotify', 'walnutPreview', 'walnutQuickBar'])
    expect(await page.evaluate(() => (window as unknown as { webkit: { messageHandlers: { walnutNotify: { postMessage(b: unknown): Promise<unknown> } } } }).webkit.messageHandlers.walnutNotify.postMessage({ op: 'take' }))).toEqual({})
  })

  await test.step('every log line the page sends names this app', async () => {
    const { entries } = await page.evaluate(async () => {
      // Playwright shows no body of a beacon.
      const sent = new Promise<string>((done) => { navigator.sendBeacon = (_url, body) => { void (body as Blob).text().then(done); return true } })
      console.warn('which app is this')
      window.dispatchEvent(new PageTransitionEvent('pagehide'))
      const report = JSON.parse(await sent) as { entries: Array<{ message: string; client?: string; shell?: string }> }
      delete (navigator as { sendBeacon?: unknown }).sendBeacon
      return report
    })
    expect(entries.find((e) => e.message.includes('which app is this'))).toMatchObject({ client: 'mac-app', shell: 'electron-preview' })
  })

  await test.step('the window takes the page background, and copying reaches the clipboard', async () => {
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toUpperCase())
    await expect.poll(() => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toUpperCase())).toBe(bg)
    await page.evaluate(() => (window as unknown as { webkit: { messageHandlers: { walnutClipboard: { postMessage(t: string): void } } } }).webkit.messageHandlers.walnutClipboard.postMessage('copied from the page'))
    await expect.poll(() => a.evaluate(({ clipboard }) => clipboard.readText())).toBe('copied from the page')
  })

  await test.step('an app opened in a new window gets one window, however often it is asked', async () => {
    const openNotes = async (): Promise<void> => {
      await page.getByTestId('sidebar-core-app-notes').click({ button: 'right' })
      await page.getByTestId('sidebar-app-ctx-menu').getByRole('menuitem').first().click()
      await expect(page.getByTestId('sidebar-app-ctx-menu')).toHaveCount(0)
    }
    await openNotes()
    await expect.poll(async () => (await windows(a)).filter((u) => u.includes('/popout')).length).toBe(1)
    await openNotes()
    // The page's window.open waits for the app's answer, so a second window would be here by now.
    expect((await windows(a)).length).toBe(2)
    const popout = a.windows().find((w) => w.url().includes('/popout'))!
    await popout.waitForLoadState('domcontentloaded')
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/popout'))!.close())
    await expect.poll(async () => (await windows(a)).length).toBe(1)
  })

  await test.step('a link elsewhere goes to the browser, and the console stays', async () => {
    const before = page.url()
    await page.evaluate(() => {
      for (const [id, target] of [['out-new', '_blank'], ['out-here', '']]) {
        const link = Object.assign(document.createElement('a'), { id, target, href: `https://example.com/${id}`, textContent: id })
        Object.assign(link.style, { position: 'fixed', top: id === 'out-new' ? '0' : '40px', left: '0', zIndex: '99999', background: 'white' })
        document.body.append(link)
      }
    })
    await page.locator('#out-new').click({ noWaitAfter: true })
    await page.locator('#out-here').click({ noWaitAfter: true })
    await expect.poll(() => opened(a)).toEqual(['https://example.com/out-new', 'https://example.com/out-here'])
    expect(page.url()).toBe(before)
    expect((await windows(a)).length).toBe(1)
  })

  await test.step('zoom from the menu, kept for the next launch', async () => {
    const zoom = (): Promise<number> => a.evaluate(({ BrowserWindow }) => Math.round(BrowserWindow.getAllWindows()[0].webContents.getZoomFactor() * 100))
    await clickMenu(a, 'View', 'Zoom In')
    await expect.poll(zoom).toBe(110)
    expect(JSON.parse(fs.readFileSync(path.join(data, 'window.json'), 'utf8')).zoom).toBe(1.1)
    await clickMenu(a, 'View', 'Actual Size')
    await expect.poll(zoom).toBe(100)
  })

  await test.step('a page process that dies comes back by itself', async () => {
    expect(errors).toEqual([])
    await a.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer() })
    // A question to a page that is gone never comes back, so each one has a second to answer.
    await expect.poll(() => a.evaluate(({ BrowserWindow }) => Promise.race([
      BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(`!!document.querySelector('[data-testid="sidebar-core-app-notes"]')`).catch(() => false),
      new Promise((r) => setTimeout(() => r(false), 1000)),
    ])), { timeout: 60_000 }).toBe(true)
    expect(fs.readFileSync(path.join(data, 'desktop.log'), 'utf8')).toContain('page_process_gone')
  })
})

test('a console left open is never loaded again, however often its window goes to the back, hides or the Mac wakes', async ({ baseURL }) => {
  // WALNUT_OPEN_MINUTES=30 leaves it open as long as a person does.
  const minutes = Number(process.env.WALNUT_OPEN_MINUTES || 0.3)
  test.setTimeout((minutes + 3) * 60_000)
  const a = await launch(new URL(baseURL!).port)
  const page = await consolePage(a)
  await page.evaluate(() => { Object.assign(window, { sinceOpen: true }) })
  const loads = (): string[] => fs.readFileSync(path.join(data, 'desktop.log'), 'utf8').split('\n').filter((l) => l.includes('"page_load"'))
  const rounds = 6
  for (let i = 0; i < rounds; i++) {
    await a.evaluate(async ({ BrowserWindow, powerMonitor }, half) => {
      const [win] = BrowserWindow.getAllWindows()
      const rest = (): Promise<void> => new Promise((r) => setTimeout(r, half))
      win.blur(); win.hide()
      await rest()
      powerMonitor.emit('suspend'); powerMonitor.emit('resume')
      win.showInactive(); win.minimize(); win.restore(); win.focus()
      await rest()
    }, minutes * 60_000 / rounds / 2)
    expect(await page.evaluate(() => 'sinceOpen' in window)).toBe(true)
  }
  expect(loads()).toEqual([expect.stringContaining('"why":"console_opened"')])
})

test('with no server the window waits, then opens the console by itself; another program on the port is not it', async () => {
  let title = 'Something else'
  const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<title>${title}</title><p id="here">${title}</p>`) })
  const port = await listen(server)
  try {
    const a = await launch(String(port))
    const page = await a.firstWindow()
    await expect(page.getByText('Waiting for Walnut on this Mac')).toBeVisible()
    title = 'Walnut'
    await expect(page.locator('#here')).toHaveText('Walnut', { timeout: 20_000 })
    expect(await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  } finally { server.close() }
})

test('a file served from the console address is not the console; a link that downloads leaves no window; a page that redirects itself opens no browser', async () => {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html')
    if (q.url === '/doc') {
      // How Walnut serves an HTML file an agent wrote (src/web/untrusted-doc.ts): its own origin.
      r.setHeader('content-security-policy', 'sandbox allow-scripts allow-popups')
      return r.end('<title>Doc</title><p>doc</p>')
    }
    if (q.url === '/file') { r.setHeader('content-disposition', 'attachment; filename="a.txt"'); return r.end('text') }
    if (q.url === '/redirects') return r.end('<script>location.href = "https://example.com/by-itself"</script>')
    return r.end(`<title>Walnut</title><p id="here">console</p><iframe src="/redirects"></iframe>
      <iframe id="letter" sandbox="allow-scripts" srcdoc="<a href='https://example.com/in-a-frame'>go</a>"></iframe>`)
  })
  const port = await listen(server)
  try {
    const a = await launch(String(port))
    const page = await a.firstWindow()
    await expect(page.locator('#here')).toBeVisible()
    await a.evaluate(({ session, clipboard }, to) => {
      void clipboard.writeText('mine')
      session.defaultSession.on('will-download', (_e, item) => { item.setSavePath(to); item.once('done', () => Object.assign(globalThis, { downloaded: true })) })
    }, path.join(data, 'a.txt'))

    await page.evaluate(() => { window.open('/file') })
    await expect.poll(() => a.evaluate(() => (globalThis as unknown as { downloaded?: boolean }).downloaded === true)).toBe(true)
    await expect.poll(async () => (await windows(a)).length).toBe(1)

    await page.evaluate(() => { window.open('/doc') })
    await expect.poll(() => a.windows().some((w) => w.url().endsWith('/doc'))).toBe(true)
    const doc = a.windows().find((w) => w.url().endsWith('/doc'))!
    await expect(doc.getByText('doc', { exact: true })).toBeVisible()
    expect(await doc.evaluate(() => [self.origin, 'webkit' in window])).toEqual(['null', false])
    expect(await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.mainFrame.origin).filter((o) => o === 'null').length)).toBe(1)
    expect(await doc.evaluate(() => navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', (e: Error) => e.name) : 'none')).not.toBe('given')

    expect(await opened(a)).toEqual([])
    await page.frameLocator('#letter').getByText('go').click({ noWaitAfter: true })
    await expect.poll(() => opened(a)).toEqual(['https://example.com/in-a-frame'])
  } finally { server.close() }
})

test('unsaved work is asked about before a window closes or the app quits, and an answer of Keep Open keeps both', async () => {
  const server = http.createServer((_q, r) => {
    r.setHeader('content-type', 'text/html')
    r.end('<title>Walnut</title><p id="here">console</p><script>window.__walnutDesktop = { hasUnsavedWork: () => !window.guarded }; addEventListener("beforeunload", (e) => { if (window.guarded) e.preventDefault() })</script>')
  })
  const port = await listen(server)
  try {
    const a = await launch(String(port))
    const page = await a.firstWindow()
    await expect(page.locator('#here')).toBeVisible()
    await a.evaluate(({ dialog }) => {
      const asked: string[] = []
      Object.assign(globalThis, { asked, answer: 0 })
      dialog.showMessageBoxSync = ((_w: unknown, o: { message: string }) => { asked.push(o.message); return 0 }) as never
      dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => { asked.push(o.message); return { response: (globalThis as unknown as { answer: number }).answer, checkboxChecked: false } }) as never
    })
    const asked = (): Promise<string[]> => a.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)
    const opening = a.waitForEvent('window')
    await page.evaluate(() => { window.open('/popout?view=note&id=a') })
    await expect((await opening).locator('#here')).toBeVisible()

    await a.evaluate(({ app }) => { app.quit() })
    await expect.poll(asked).toEqual(['Quit and discard unsaved work?'])
    // A quit that was called off leaves every window asking, as before.
    const closePopout = (): Promise<void> => a.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/popout'))!.close() })
    await closePopout()
    await expect.poll(async () => (await asked()).length).toBe(2)
    expect((await windows(a)).length).toBe(2)
    await a.evaluate(() => { Object.assign(globalThis, { answer: 1 }) })
    await closePopout()
    await expect.poll(async () => (await windows(a)).length).toBe(1)

    // The app answers the page's guard itself; Playwright, with nobody listening, would answer too.
    page.on('dialog', () => {})
    // Work only the page's own guard knows of (a new recovery kit) is asked about on a quit too.
    await page.evaluate(() => { Object.assign(window, { guarded: true }); document.body.insertAdjacentHTML('beforeend', '<input id="touch">') })
    await page.locator('#touch').fill('a page guards itself only once it was used')
    await a.evaluate(({ app }) => { app.quit() })
    await expect.poll(async () => (await asked()).at(-1)).toBe('Leave this page and discard unsaved work?')
    expect((await windows(a)).length).toBe(1)
    await a.evaluate(({ dialog }) => { dialog.showMessageBoxSync = (() => 1) as never })
  } finally { server.close() }
})

test('a second start hands over to the app that runs, and ends without an error', async ({ baseURL }) => {
  const a = await launch(new URL(baseURL!).port)
  await consolePage(a)
  const [program, ...args] = a.process().spawnargs
  const second = spawn(program!, args.filter((s) => !/^--(inspect|remote-debugging)/.test(s)), { env: { ...process.env, WALNUT_DESKTOP_USER_DATA: data } })
  let said = ''
  for (const out of [second.stdout, second.stderr]) out.on('data', (d) => { said += String(d) })
  const code = await new Promise((ends) => { second.once('exit', ends); setTimeout(() => { second.kill(); ends('still there') }, 20_000) })
  expect(said).not.toMatch(/JavaScript error|Session can only|UnhandledPromise/)
  expect(code).toBe(0)
  expect((await windows(a)).length).toBe(1)
})
