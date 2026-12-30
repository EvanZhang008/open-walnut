/**
 * The Walnut Mac app's window on Chromium: it shows the console a Walnut server on this Mac
 * already serves (http://localhost:3456). While it is the version tried beside the installed
 * Walnut.app (desktop/main.swift, src/flavor.ts) it has its own name, bundle id and data, and never
 * starts, stops or updates a server; in that app's place it does (server/installed.ts).
 */
import { shareChoice, takeOldChoices, versionStarted } from './first-start'
import './quit-ends'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, screen, session, shell, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import path from 'node:path'
import { CONSOLE_PERMISSIONS } from '../../../desktop-windows/src/model'
import { acceptsLink, LINK_SCHEME, LinkQueue } from './app-link'
import { sendToDemo } from './demo'
import { APP_NAME as NAME, BUNDLE_ID, REPLACES_INSTALLED_APP, VERSION } from './flavor'
import { dressPage, setGlass } from './glass'
import { dictationMenu, setDictationPort, startDictation } from './dictation'
import { watchInstalledApp } from './installed-app'
import { consoleOpens, startKeepingWords } from './move/keep-words'
import { beforeConsole, moveDraftsIn, stopMove, tell } from './move/move-in'
import { installMenuBar, showContextMenu } from './menus'
import { answerNotice } from './notices'
import { because, noteLoads } from './page-loads'
import { careForPage } from './page-care'
import { isAgentReference, isAppOrigin, isLoopback, isOwnPage, isSameWindowTarget, linkVerdict, reloadDelay, usableBounds, windowColor, zoomStep } from './policy'
import { QuickBar } from './quickbar'
import { startInstalled, type Installed } from './server/installed'
import { openConsole } from './server/opening'
import { BACKGROUND, log, PORTS, readState, saveState } from './shell-state'
import { nativeWindow } from './titlebar'

const LOADING = path.join(__dirname, '..', 'ui', 'loading.html')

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
/** False while the old app's drafts are moved in: the console's code must not run beside that. */
let ready = false
/** The server, the setup and the update of the app that takes the installed one's place; null beside it. */
let installed: Installed | null = null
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
/** The menu acts on the console's window in front, never on the quick bar's panel. */
const front = (): BrowserWindow | null => { const w = BrowserWindow.getFocusedWindow(); return w && !quickBar.owns(w) ? w : main }
/** The port a console answers on; null while the window still waits for one. */
const livePort = (): number | null => (waiting ? null : installed ? installed.port : port)

const quickBar = new QuickBar({
  port: livePort,
  isMain: (wc) => wc === main?.webContents,
  openLink: (link) => openAppLink(link),
  leaving: () => quitting || shutdown,
})
const links = new LinkQueue((script) => main ? main.webContents.executeJavaScript(script) : Promise.reject(new Error('no window')), log)

/** An `open-walnut://` link: Walnut's window comes up, and the console takes it from there. */
function openAppLink(url: string): void {
  if (links.add(url) && app.isReady()) showMain()
}

function bringForward(win: BrowserWindow): void {
  if (BACKGROUND) return
  if (win.isMinimized()) win.restore()
  win.show()
  app.focus({ steal: true })
}

/** The window and its title bar in one colour. */
function paint(win: BrowserWindow, [red, green, blue]: [number, number, number]): void {
  win.setBackgroundColor(`#${[red, green, blue].map((n) => n.toString(16).padStart(2, '0')).join('')}`)
  nativeWindow?.blend(win.getNativeWindowHandle(), red, green, blue)
}

/** Hands a link to macOS: the default browser, or the app of its scheme. */
function openOutside(url: string): void {
  // A link of ours on one of our own pages: this window is Walnut already.
  if (acceptsLink(url)) return openAppLink(url)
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
  because(win.webContents, 'opened')
  void win.loadURL(url).catch(() => {})
}

/** A page that is gone, or not the console, holds nothing; one too busy to answer might. */
async function holdsUnsaved(wc: WebContents, scope: 'reload' | 'leave'): Promise<boolean | 'stuck'> {
  return Promise.race([
    wc.isCrashed() || !wc.getURL() ? false : wc.executeJavaScript(`window.__walnutDesktop?.hasUnsavedWork(${JSON.stringify(scope)}) === true`).then((v) => v === true, () => false),
    new Promise<'stuck'>((r) => setTimeout(() => r('stuck'), 3000)),
  ])
}

/** The page again, in a new process: render-process-gone loads it. */
function restartPage(win: BrowserWindow): void {
  log('page_process_restarted')
  const wc = win.webContents
  because(wc, 'menu_restart')
  deaths.delete(wc)
  // It gets no unload of its own: its last saves run now, with a moment to leave the process.
  const saves = wc.executeJavaScript(`window.dispatchEvent(new PageTransitionEvent('pagehide'))`).then(() => new Promise((r) => setTimeout(r, 200)))
  void Promise.race([saves, new Promise((r) => setTimeout(r, 1500))]).catch(() => {}).finally(() => { if (!win.isDestroyed()) wc.forcefullyCrashRenderer() })
}

/**
 * `keep`: the person wants the window as it is. `go`: nothing typed would be lost, or they said to
 * discard it. `stuck`: the same, for a page that did not answer and will not answer a close either.
 */
async function mayDiscard(win: BrowserWindow, message: string, go: string, scope: 'reload' | 'leave' = 'leave'): Promise<'keep' | 'go' | 'stuck'> {
  const unsaved = await holdsUnsaved(win.webContents, scope)
  if (!unsaved || win.isDestroyed()) return 'go'
  bringForward(win)
  const r = await dialog.showMessageBox(win, { type: 'warning', message, buttons: ['Keep Open', go], defaultId: 0, cancelId: 0 })
  if (r.response !== 1) return 'keep'
  discarded.add(win)
  return unsaved === 'stuck' ? 'stuck' : 'go'
}

/** Once, by the first window or a quit before it: apply-update.sh keeps this version from then on. */
function started(): void {
  versionStarted()
  installed?.started()
}

/** A window with something to show for the first time. */
function reveal(win: BrowserWindow): void {
  if (shown.has(win)) return
  shown.add(win)
  if (BACKGROUND) win.showInactive()
  else win.show()
  started()
}

function makeWindow(place: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const win = new BrowserWindow({
    minWidth: 400, minHeight: 300, title: NAME, show: false,
    ...(BACKGROUND && process.platform === 'darwin' ? { type: 'desktop', focusable: false } : {}),
    ...place,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: !BACKGROUND, additionalArguments: REPLACES_INSTALLED_APP ? ['--walnut-replaces'] : [] },
  })
  // Until the page reports its own.
  paint(win, nativeTheme.shouldUseDarkColors ? [0, 0, 0] : [255, 255, 255])
  nativeWindow?.quiet(win.getNativeWindowHandle())
  careForPage(win, { port: livePort, showsConsole: (w) => isOwnPage(w.webContents.getURL(), true, port), unsaved: holdsUnsaved, restart: restartPage })
  win.once('ready-to-show', () => reveal(win))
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
  noteLoads(wc, main ? 'popout' : 'main')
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
    if (shutdown) return e.preventDefault()
    if (discarded.has(win)) return e.preventDefault()
    const go = dialog.showMessageBoxSync(win, { type: 'warning', message: 'Leave this page and discard unsaved work?', buttons: ['Stay', 'Discard'], defaultId: 0, cancelId: 0 })
    if (go === 1) return e.preventDefault()
    quitting = false
    closing.delete(win)
  })
  // What the person gave up was the page before this one.
  wc.on('did-navigate', () => { discarded.delete(win); wc.setZoomFactor(readState().zoom ?? 1); dressPage(wc) })
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !isOwnPage(url, true, port)) return
    log('console_load_failed', { code, description })
    if (win === main) void showConsole(url)
    else setTimeout(() => { if (win.isDestroyed()) return; because(wc, 'load_failed'); void wc.loadURL(url).catch(() => {}) }, 2000)
  })
  wc.on('did-finish-load', () => { if (isOwnPage(wc.getURL(), true, port)) installed?.pageLoaded(wc, win === main) })
  wc.on('unresponsive', () => log('page_unresponsive'))
  wc.on('responsive', () => log('page_responsive'))
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return
    const now = Date.now()
    const lately = [...(deaths.get(wc) ?? []).filter((t) => now - t < 600_000), now]
    deaths.set(wc, lately)
    const wait = reloadDelay(lately.length)
    because(wc, 'page_process_gone')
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
    let found = installed ? await installed.server() : await findServer()
    if (found === null) {
      log('server_waited_for', { ports: PORTS })
      setDictationPort(null)
      await main?.loadFile(LOADING).catch(() => {})
      while (found === null && main) {
        await new Promise((r) => setTimeout(r, 1500))
        found = await findServer()
      }
    }
    if (found !== null) await beforeConsole(found, () => main)
    if (found === null || !main) return
    port = found
    setDictationPort(found)
    log('console_opened', { port })
    consoleOpens(port)
    because(main.webContents, 'console_opened')
    main.setTitle(`${NAME} \u2014 localhost:${port}`)
  } finally { waiting = false }
  const page = wanted && isOwnPage(wanted, true, port) ? wanted : home()
  wanted = undefined
  if (installed && page === home()) await openConsole(main.webContents, page, port)
  else await main.loadURL(page).catch(() => { /* did-fail-load has it */ })
}

function createMain(): void {
  const kept = usableBounds(readState().bounds, screen.getAllDisplays().map((d) => d.workArea))
  main = makeWindow(kept ?? { width: 1200, height: 800 })
  main.on('page-title-updated', (e) => e.preventDefault())
  const keep = (): void => { if (main && !main.isFullScreen() && !main.isMinimized() && !BACKGROUND) saveState({ bounds: main.getBounds() }) }
  main.on('resized', keep)
  main.on('moved', keep)
  main.on('closed', () => { main = null; links.pageLeft() })
  installed?.window(main)
  const wc = main.webContents
  wc.on('did-navigate', () => links.pageLeft())
  wc.on('dom-ready', () => { if (isOwnPage(wc.getURL(), true, port)) installed?.shown() })
  wc.on('render-process-gone', () => links.pageLeft())
  wc.on('did-finish-load', () => { if (isOwnPage(wc.getURL(), true, port)) links.pageLoaded() })
  void showConsole()
}

function showMain(): void {
  if (!ready) return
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

ipcMain.on('walnutQuickBar', (e, body: unknown) => { if (fromConsole(e)) quickBar.received(e.sender, body) })
ipcMain.on('walnutQuickBarChooser', (e, open: unknown) => { if (fromConsole(e)) quickBar.chooser(e.sender, open === true) })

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
    dictation: dictationMenu(),
    installed: installed?.menu() ?? { update: [], setup: [] },
    settings: () => {
      showMain()
      if (waiting || !main?.webContents.getURL().startsWith('http')) void showConsole(home() + 'settings')
      else {
        const win = main
        void mayDiscard(win, 'Open Settings and discard unsaved work?', 'Open Settings').then((answer) => { if (answer === 'keep' || win.isDestroyed()) return; because(win.webContents, 'menu_settings'); void win.loadURL(home() + 'settings').catch(() => {}) })
      }
    },
    closeColumn: page((wc, win) => {
      if (quickBar.closeIfFocused()) return
      void wc.executeJavaScript(`window.__walnutDesktop?.menuChord?.('Cmd+W') === true`).catch(() => false)
        .then((used) => { if (used !== true && win !== main && !win.isDestroyed()) win.close() })
    }),
    reload: page((wc, win) => {
      if (win === main && !isOwnPage(wc.getURL(), true, port)) void showConsole()
      // Asked first even when nothing would be lost: the page saves the last words typed as it answers.
      else void mayDiscard(win, 'Reload and discard unsaved work?', 'Reload', 'reload').then((answer) => { if (answer === 'keep' || win.isDestroyed()) return; because(wc, 'menu_reload'); wc.reload() })
    }),
    restartPage: page((_wc, win) => {
      void mayDiscard(win, 'Restart the page and discard unsaved work?', 'Restart', 'reload').then((answer) => {
        if (answer === 'keep' || win.isDestroyed()) return
        discarded.delete(win)
        restartPage(win)
      })
    }),
    openInBrowser: () => openOutside(home()),
    zoom: (step) => {
      const wc = front()?.webContents
      if (!wc) return
      const zoom = step === 'reset' ? 1 : zoomStep(wc.getZoomFactor(), step)
      wc.setZoomFactor(zoom)
      shareChoice({ zoom })
    },
    reducesGlass: () => readState().reduceGlass === true,
    reduceGlass: (on) => {
      shareChoice({ reduceGlass: on })
      for (const w of BrowserWindow.getAllWindows()) if (!quickBar.owns(w)) setGlass(w.webContents, on)
    },
    demo: (what) => {
      void sendToDemo(what, path.resolve(process.execPath, '../../..')).then((failed) => {
        if (failed && main) void dialog.showMessageBox(main, { type: 'warning', message: 'Walnut Demo could not open', detail: failed })
      })
    },
  })
}

function startServerSide(): void {
  installed = startInstalled({
    main: () => main,
    front,
    consoleWindows: () => BrowserWindow.getAllWindows().filter((w) => !quickBar.owns(w) && isOwnPage(w.webContents.getURL(), true, port)),
    reveal, bringForward, fromConsole, unsaved: holdsUnsaved, menuChanged: menu,
    reopen: () => void showConsole(),
    portChanged: setDictationPort,
    quitNow: () => { shutdown = true; app.quit() },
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
  // Comes only once macOS knows this app for the scheme (flavor.ts).
  app.on('open-url', (e, url) => { e.preventDefault(); openAppLink(url) })
  // The Dock icon: with a window in view, macOS brings that one forward by itself.
  // The quick bar's receipts are no such window.
  app.on('activate', () => { if (!main || !BrowserWindow.getAllWindows().some((w) => !quickBar.owns(w) && w.isVisible())) showMain() })
  app.on('before-quit', (e) => {
    if (installed?.beingUpdated()) shutdown = true
    // No console yet, so nothing to ask about: only the move is stopped.
    if (!ready) { quitting = true; stopMove(); started(); return }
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
  app.on('window-all-closed', () => { if (ready) app.quit() })
  void app.whenReady().then(async () => {
    log('app_launched', { version: VERSION, chrome: process.versions.chrome, pid: process.pid })
    if (BACKGROUND && process.platform === 'darwin') app.setActivationPolicy('accessory')
    if (REPLACES_INSTALLED_APP && app.isPackaged && !BACKGROUND) app.setAsDefaultProtocolClient(LINK_SCHEME)
    permissions()
    if (REPLACES_INSTALLED_APP && process.platform === 'darwin') takeOldChoices()
    // Before the move, which can take minutes: only the console's page waits for that, not its server.
    if (REPLACES_INSTALLED_APP) startServerSide()
    menu()
    const moved = await moveDraftsIn(REPLACES_INSTALLED_APP)
    if (quitting) return
    ready = true
    // After the move: what reads the old store runs under the installed app's bundle id.
    watchInstalledApp()
    startDictation({ fromConsole, menuChanged: menu })
    menu()
    createMain()
    startKeepingWords({ page: () => (main && isOwnPage(main.webContents.getURL(), true, port) ? main : null), port: () => port })
    tell(moved, main)
    // Another app can still call a logout off: then the questions come back.
    powerMonitor.on('shutdown', () => { shutdown = true; setTimeout(() => { shutdown = false }, 60_000) })
    setInterval(logMemory, 600_000)
  })
}
