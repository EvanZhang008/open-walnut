/**
 * The Walnut Mac app's window on Chromium: it shows the console a Walnut server on this Mac
 * already serves (http://localhost:3456). This is the version tried beside the installed Walnut.app
 * (desktop/main.swift): its own name, bundle id and data, and it never starts, stops or updates a
 * server. What it does not have yet, and where that will come from: desktop/electron/README.md.
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, screen, session, shell, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'
import { CONSOLE_PERMISSIONS } from '../../../desktop-windows/src/model'
import { installMenuBar, showContextMenu } from './menus'
import { answerNotice } from './notices'
import { isAgentReference, isAppOrigin, isLoopback, isOwnPage, isSameWindowTarget, linkVerdict, reloadDelay, usableBounds, windowColor, zoomStep } from './policy'
import { BACKGROUND, log, PORTS, readState, saveState } from './shell-state'

const NAME = 'Walnut Preview'
const BUNDLE_ID = 'dev.openwalnut.walnut-preview'
const LOADING = path.join(__dirname, '..', 'ui', 'loading.html')

app.setName(NAME)
app.setPath('userData', process.env.WALNUT_DESKTOP_USER_DATA || path.join(app.getPath('appData'), NAME))
if (BACKGROUND) {
  // Covered by every other window, the page still runs and draws as if in front.
  for (const s of ['disable-renderer-backgrounding', 'disable-background-timer-throttling', 'disable-backgrounding-occluded-windows', 'mute-audio']) app.commandLine.appendSwitch(s)
}

let main: BrowserWindow | null = null
let port = PORTS[0] ?? 3456
/** Set while the main window waits for a server; a second wait would load the page twice. */
let waiting = false
/** The page to open once a server answers, when one was asked for meanwhile (Settings). */
let wanted: string | undefined
let quitting = false
/** The Mac is logging out or shutting down: no question holds it back. */
let shutdown = false
/** Windows asked about and on their way out. */
const closing = new WeakSet<BrowserWindow>()
/** Windows whose person said to discard; the page's own guard (beforeunload) is not asked again. */
const discarded = new WeakSet<BrowserWindow>()
/** Windows that have shown a page; one opened for a download never does. */
const shown = new WeakSet<BrowserWindow>()
const popouts = new Set<BrowserWindow>()
const deaths = new WeakMap<WebContents, number[]>()

const home = (): string => `http://localhost:${port}/`
const windowOf = (wc: WebContents): BrowserWindow | null => BrowserWindow.fromWebContents(wc)
const front = (): BrowserWindow | null => BrowserWindow.getFocusedWindow() ?? main

function bringForward(win: BrowserWindow): void {
  if (BACKGROUND) return
  if (win.isMinimized()) win.restore()
  win.show()
  app.focus({ steal: true })
}

type Titlebar = { blend(handle: Buffer, red: number, green: number, blue: number): void }
const titlebar = ((): Titlebar | null => {
  if (process.platform !== 'darwin' || !app.isPackaged) return null
  try { return createRequire(__filename)(path.join(process.resourcesPath, 'titlebar.node')) as Titlebar }
  catch (err) { log('titlebar_plain', { error: (err as Error).message }); return null }
})()

/** The window and its title bar in one colour. */
function paint(win: BrowserWindow, [red, green, blue]: [number, number, number]): void {
  win.setBackgroundColor(`#${[red, green, blue].map((n) => n.toString(16).padStart(2, '0')).join('')}`)
  titlebar?.blend(win.getNativeWindowHandle(), red, green, blue)
}

/** Hands a link to macOS: the default browser, or the app of its scheme. */
function openOutside(url: string): void {
  log('link_opened_outside', { scheme: url.split(':')[0] })
  void shell.openExternal(url).catch((err: Error) => log('link_not_opened', { error: err.message }))
}

/** `window.open`, `target="_blank"` and the right-click menu. */
function openWindow(from: WebContents, url: string): void {
  if (isAgentReference(url, port)) {
    void from.executeJavaScript(`window.__walnutDesktop?.openAgentRef(${JSON.stringify(url)}) === true`)
      .catch(() => false).then((taken) => { if (taken !== true) openOutside(url) })
    return
  }
  const verdict = linkVerdict({ url, isLinkClick: true, newWindow: true, isMainFrame: true }, port)
  if (verdict === 'external') return openOutside(url)
  if (verdict !== 'app-window') return
  const open = [...popouts].find((w) => isSameWindowTarget(w.webContents.getURL(), url, port))
  if (open) return bringForward(open)
  // A page of its own, not a child of the opener: each window keeps its own process.
  const at = windowOf(from)?.getBounds()
  const win = makeWindow({ width: 1000, height: 760, ...(at ? { x: at.x + 24, y: at.y + 24 } : {}) })
  popouts.add(win)
  win.on('closed', () => popouts.delete(win))
  void win.loadURL(url).catch(() => {})
}

/**
 * `keep`: the person wants the window as it is. `go`: nothing typed would be lost, or they said to
 * discard it. `stuck`: the same, for a page that did not answer and will not answer a close either.
 */
async function mayDiscard(win: BrowserWindow, message: string, go: string, scope: 'reload' | 'leave' = 'leave'): Promise<'keep' | 'go' | 'stuck'> {
  // A page that is gone, or not the console, holds nothing; one too busy to answer might.
  const unsaved: unknown = await Promise.race([
    win.webContents.isCrashed() ? false : win.webContents.executeJavaScript(`window.__walnutDesktop?.hasUnsavedWork(${JSON.stringify(scope)}) === true`).catch(() => false),
    new Promise((r) => setTimeout(() => r('stuck'), 3000)),
  ])
  if (!unsaved || win.isDestroyed()) return 'go'
  bringForward(win)
  const r = await dialog.showMessageBox(win, { type: 'warning', message, buttons: ['Keep Open', go], defaultId: 0, cancelId: 0 })
  if (r.response !== 1) return 'keep'
  discarded.add(win)
  return unsaved === 'stuck' ? 'stuck' : 'go'
}

function makeWindow(place: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const win = new BrowserWindow({
    minWidth: 400, minHeight: 300, title: NAME, show: false,
    ...(BACKGROUND && process.platform === 'darwin' ? { type: 'desktop', focusable: false } : {}),
    ...place,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: !BACKGROUND },
  })
  // Until the page reports its own.
  paint(win, nativeTheme.shouldUseDarkColors ? [0, 0, 0] : [255, 255, 255])
  win.once('ready-to-show', () => { shown.add(win); if (BACKGROUND) win.showInactive(); else win.show() })
  win.on('close', (e) => {
    if (quitting || shutdown || closing.has(win)) return
    e.preventDefault()
    void mayDiscard(win, 'Close this window and discard unsaved work?', 'Discard and Close').then((answer) => {
      if (answer === 'keep' || win.isDestroyed()) return
      if (answer === 'stuck') return win.destroy()
      closing.add(win)
      // Closed, not destroyed: the page's last saves run as it goes.
      win.close()
    })
  })
  const wc = win.webContents
  // These two hear a press in every frame; `input-event` only in the main one.
  let pressedAt = 0
  wc.on('before-mouse-event', (_e, mouse) => { if (mouse.type === 'mouseDown' || mouse.type === 'mouseUp') pressedAt = Date.now() })
  wc.on('before-input-event', (_e, key) => { if (key.type === 'keyDown') pressedAt = Date.now() })
  wc.setWindowOpenHandler(({ url }) => { openWindow(wc, url); return { action: 'deny' } })
  const guard = (d: { url: string; isMainFrame: boolean; own: boolean; preventDefault(): void }): void => {
    const verdict = linkVerdict({ url: d.url, isLinkClick: d.own, newWindow: false, isMainFrame: d.isMainFrame }, port)
    if (verdict === 'in-page') return
    d.preventDefault()
    if (verdict === 'external') openOutside(d.url)
  }
  // A frame that sends itself elsewhere right after a press is a link in it. One its parent sends,
  // or that redirects by itself, is a page being shown.
  wc.on('will-frame-navigate', (d) => guard({ url: d.url, isMainFrame: d.isMainFrame, own: d.isMainFrame || (!!d.initiator && d.initiator === d.frame && Date.now() - pressedAt < 1000), preventDefault: () => d.preventDefault() }))
  wc.on('will-redirect', (d) => { if (d.isMainFrame) guard({ url: d.url, isMainFrame: true, own: true, preventDefault: () => d.preventDefault() }) })
  wc.on('context-menu', (_e, p) => showContextMenu(win, wc, p, port, (url) => openWindow(wc, url)))
  // Chromium keeps a page that asks to be kept, and says nothing: ask the person.
  wc.on('will-prevent-unload', (e) => {
    if (shutdown || discarded.has(win)) return e.preventDefault()
    const go = dialog.showMessageBoxSync(win, { type: 'warning', message: 'Leave this page and discard unsaved work?', buttons: ['Stay', 'Discard'], defaultId: 0, cancelId: 0 })
    if (go === 1) return e.preventDefault()
    quitting = false
    closing.delete(win)
  })
  wc.on('did-navigate', () => wc.setZoomFactor(readState().zoom ?? 1))
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !isOwnPage(url, true, port)) return
    log('console_load_failed', { code, description })
    if (win === main) void showConsole(url)
    else setTimeout(() => { if (!win.isDestroyed()) void wc.loadURL(url).catch(() => {}) }, 2000)
  })
  wc.on('unresponsive', () => log('page_unresponsive'))
  wc.on('responsive', () => log('page_responsive'))
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return
    const now = Date.now()
    const lately = [...(deaths.get(wc) ?? []).filter((t) => now - t < 600_000), now]
    deaths.set(wc, lately)
    const wait = reloadDelay(lately.length)
    log('page_process_gone', { reason: d.reason, exitCode: d.exitCode, inTenMinutes: lately.length })
    if (wait === null) {
      void dialog.showMessageBox(win, { type: 'error', message: 'The Walnut page keeps stopping.', detail: 'Its process ended several times in ten minutes. Reload tries again.', buttons: ['Reload'] }).then(() => { if (!win.isDestroyed()) wc.reload() })
    } else setTimeout(() => { if (!win.isDestroyed()) wc.reload() }, wait)
  })
  return win
}

/** The first port a Walnut console answers on. Another program's page on that port is not one. */
async function findServer(): Promise<number | null> {
  for (const p of PORTS) {
    try {
      const r = await fetch(`http://localhost:${p}/`, { signal: AbortSignal.timeout(4000) })
      if (r.ok && /<title>[^<]*Walnut/i.test(await r.text())) return p
    } catch { /* not there */ }
  }
  return null
}

/** Shows the console, or a waiting page until a server answers. `at`: the page to come back to. */
async function showConsole(at?: string): Promise<void> {
  if (at) wanted = at
  if (waiting || !main) return
  waiting = true
  try {
    let found = await findServer()
    if (found === null) {
      log('server_waited_for', { ports: PORTS })
      await main?.loadFile(LOADING).catch(() => {})
      while (found === null && main) {
        await new Promise((r) => setTimeout(r, 1500))
        found = await findServer()
      }
    }
    if (found === null || !main) return
    port = found
    log('console_opened', { port })
  } finally { waiting = false }
  const page = wanted && isOwnPage(wanted, true, port) ? wanted : home()
  wanted = undefined
  await main.loadURL(page).catch(() => { /* did-fail-load has it */ })
}

function createMain(): void {
  const kept = usableBounds(readState().bounds, screen.getAllDisplays().map((d) => d.workArea))
  main = makeWindow(kept ?? { width: 1200, height: 800 })
  main.on('page-title-updated', (e) => e.preventDefault())
  const keep = (): void => { if (main && !main.isFullScreen() && !main.isMinimized() && !BACKGROUND) saveState({ bounds: main.getBounds() }) }
  main.on('resized', keep)
  main.on('moved', keep)
  main.on('closed', () => { main = null })
  void showConsole()
}

function showMain(): void {
  if (main) bringForward(main)
  else createMain()
}

/**
 * Only the console's own page asks the app for anything (LinkPolicy.isOwnPage in the Mac app). By
 * its origin, never its address: a file an agent wrote is served from the console's address too,
 * in an origin of its own ("null", src/web/untrusted-doc.ts).
 */
function fromConsole(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = e.senderFrame
  return !!frame && isOwnPage(frame.origin, frame.parent === null, port)
}

ipcMain.on('walnutClipboard', (e, text: unknown) => { if (fromConsole(e) && typeof text === 'string') void clipboard.writeText(text) })
ipcMain.on('walnutChrome', (e, css: unknown) => {
  const color = windowColor(css)
  const win = windowOf(e.sender)
  if (color && win && fromConsole(e)) paint(win, color)
})
ipcMain.handle('walnutNotify', (e, body: unknown) => {
  if (!fromConsole(e)) throw new Error('notifications are posted only from the Walnut console page')
  return answerNotice({ windowOf, bringForward, fallback: () => main, bundleId: BUNDLE_ID }, e.sender, body)
})

/** A site on this machine shown inside the console (an editor, a session's web service) may copy, paste and fill the screen. */
const FRAME_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'])

/** The console may have the microphone and the camera (macOS still asks once); no other page may. */
function permissions(): void {
  const allowed = (permission: string, wc: WebContents | null, isMainFrame: boolean, url: string): boolean => {
    if (!wc || wc.isDestroyed() || !isAppOrigin(wc.mainFrame.origin, port)) return false
    return isMainFrame ? CONSOLE_PERMISSIONS.has(permission) : FRAME_PERMISSIONS.has(permission) && isLoopback(url)
  }
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => allowed(permission, wc, details.isMainFrame, origin))
  session.defaultSession.setPermissionRequestHandler((wc, permission, answer, details) => {
    if (!allowed(permission, wc, details.isMainFrame, details.requestingUrl)) return answer(false)
    const kinds = permission === 'media' && 'mediaTypes' in details ? details.mediaTypes ?? [] : []
    if (process.platform !== 'darwin' || kinds.length === 0) return answer(true)
    void Promise.all(kinds.map((k) => systemPreferences.askForMediaAccess(k === 'video' ? 'camera' : 'microphone')))
      .then((yes) => { log('capture_asked', { kinds, allowed: yes }); answer(yes.every(Boolean)) }, () => answer(false))
  })
  // A link answered with a file opens a window that never gets a page to show.
  session.defaultSession.on('will-download', (_e, item, wc) => {
    const win = wc ? windowOf(wc) : null
    if (win && win !== main && !shown.has(win)) item.once('done', () => { if (!win.isDestroyed()) win.destroy() })
  })
}

function menu(): void {
  const page = (then: (wc: WebContents, win: BrowserWindow) => void) => (): void => { const w = front(); if (w) then(w.webContents, w) }
  installMenuBar(NAME, {
    settings: () => {
      showMain()
      if (waiting || !main?.webContents.getURL().startsWith('http')) void showConsole(home() + 'settings')
      else {
        const win = main
        void mayDiscard(win, 'Open Settings and discard unsaved work?', 'Open Settings').then((answer) => { if (answer !== 'keep' && !win.isDestroyed()) void win.loadURL(home() + 'settings').catch(() => {}) })
      }
    },
    closeColumn: page((wc, win) => {
      void wc.executeJavaScript(`window.__walnutDesktop?.menuChord?.('Cmd+W') === true`).catch(() => false)
        .then((used) => { if (used !== true && win !== main && !win.isDestroyed()) win.close() })
    }),
    reload: page((wc, win) => {
      if (win === main && !isOwnPage(wc.getURL(), true, port)) void showConsole()
      // Asked first even when nothing would be lost: the page saves the last words typed as it answers.
      else void mayDiscard(win, 'Reload and discard unsaved work?', 'Reload', 'reload').then((answer) => { if (answer !== 'keep' && !win.isDestroyed()) wc.reload() })
    }),
    restartPage: page((wc, win) => {
      void mayDiscard(win, 'Restart the page and discard unsaved work?', 'Restart', 'reload').then((answer) => {
        if (answer === 'keep' || win.isDestroyed()) return
        discarded.delete(win)
        log('page_process_restarted')
        deaths.delete(wc)
        // render-process-gone loads the page again, in a new process.
        wc.forcefullyCrashRenderer()
      })
    }),
    openInBrowser: () => openOutside(home()),
    zoom: (step) => {
      const wc = front()?.webContents
      if (!wc) return
      const zoom = step === 'reset' ? 1 : zoomStep(wc.getZoomFactor(), step)
      wc.setZoomFactor(zoom)
      saveState({ zoom })
    },
  })
}

/** What the app holds, every ten minutes: the number the old app's memory is compared with. */
function logMemory(): void {
  const all = app.getAppMetrics()
  const mb = (n: number): number => Math.round(n / 1024)
  log('memory', { totalMB: mb(all.reduce((n, m) => n + m.memory.workingSetSize, 0)), windows: BrowserWindow.getAllWindows().length, processes: all.map((m) => ({ type: m.type, mb: mb(m.memory.workingSetSize) })) })
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', showMain)
  // The Dock icon: with a window in view, macOS brings that one forward by itself.
  app.on('activate', (_e, visible) => { if (!main || !visible) showMain() })
  app.on('before-quit', (e) => {
    if (quitting || shutdown) return
    e.preventDefault()
    void (async () => {
      const stuck: BrowserWindow[] = []
      for (const win of BrowserWindow.getAllWindows().filter((w) => shown.has(w))) {
        const answer = await mayDiscard(win, 'Quit and discard unsaved work?', 'Quit')
        if (answer === 'keep') { for (const w of BrowserWindow.getAllWindows()) discarded.delete(w); return }
        if (answer === 'stuck') stuck.push(win)
      }
      quitting = true
      for (const win of stuck) if (!win.isDestroyed()) win.destroy()
      app.quit()
    })()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('quit', () => log('app_quit'))
  void app.whenReady().then(() => {
    log('app_launched', { version: app.getVersion(), chrome: process.versions.chrome, pid: process.pid })
    if (BACKGROUND && process.platform === 'darwin') app.setActivationPolicy('accessory')
    permissions()
    menu()
    createMain()
    // Another app can still call a logout off: then the questions come back.
    powerMonitor.on('shutdown', () => { shutdown = true; setTimeout(() => { shutdown = false }, 60_000) })
    setInterval(logMemory, 600_000)
  })
}
