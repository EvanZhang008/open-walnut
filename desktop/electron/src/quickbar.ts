/**
 * The quick bar from any app (experiment `quick_bar`), as desktop/QuickBarPanel.swift has it:
 * Control-Option-Command-Space opens a floating panel over whatever app is in front and never brings
 * Walnut forward. The panel holds the console's /quickbar page, which says its mode and height; the
 * app only places it. A panel unused for ten minutes lets its page go, and the next press loads it.
 * The key is on only while the console says the experiment is on and the installed Walnut.app, which
 * has the same key, does not run (installed-app.ts).
 */
import { app, BrowserWindow, globalShortcut, screen, type WebContents } from 'electron'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { onInstalledApp } from './installed-app'
import { BAR_WIDTH, openLinkOf, panelMode, panelRect, type PanelMode } from './quickbar-rules'
import { BACKGROUND, log } from './shell-state'
import { nativeWindow } from './titlebar'

const KEY = 'Control+Alt+Command+Space'
const MAC = process.platform === 'darwin'
/** On a person's Mac a test copy never takes the keyboard, nor starts a capture. */
const QUIET = BACKGROUND && MAC
const RELEASE_AFTER = (BACKGROUND && Number(process.env.WALNUT_DESKTOP_QUICKBAR_RELEASE_MS)) || 600_000

interface Host {
  /** The console's port; null while no server answers. */
  port(): number | null
  isMain(wc: WebContents): boolean
  openLink(link: string): void
  /** The app is on its way out: no window holds that back. */
  leaving(): boolean
}

export class QuickBar {
  private win: BrowserWindow | null = null
  private port = 0
  private mode: PanelMode = 'hidden'
  /** The page has said its first layout; calls made before that wait. */
  private ready = false
  private pending: string[] = []
  private release: NodeJS.Timeout | undefined
  /** A screenshot is being dragged out or a file chosen: the bar is out of the way, not closed. */
  private aside = false
  private on = false
  private registered = false
  private installedRuns = true

  constructor(private readonly host: Host) {
    onInstalledApp((runs) => { this.installedRuns = runs; this.syncKey() })
    // Spotlight's kind of window never keeps an app alive: with the last other one goes the panel.
    app.on('browser-window-created', (_e, win) => win.once('closed', () => {
      if (this.win && this.win !== win && BrowserWindow.getAllWindows().every((w) => w === this.win || w === win)) this.tearDown()
    }))
    // A test copy never registers the key; its test presses here.
    if (BACKGROUND) app.on('walnut-quick-bar-press' as never, () => { if (this.on) this.pressed() })
  }

  owns(win: BrowserWindow | null): boolean { return !!win && win === this.win }

  /** Command-W while the bar has the keyboard is about the bar, not about the window behind it. */
  closeIfFocused(): boolean {
    if (!this.win?.isFocused()) return false
    this.call('close()')
    return true
  }

  /** The page's messages; the caller has checked they come from the console's own page. */
  received(from: WebContents, body: unknown): void {
    if (!body || typeof body !== 'object') return
    const msg = body as Record<string, unknown>
    if (msg.type === 'flag') {
      // The main window's page has the say; a console page in its own window does not.
      if (!this.host.isMain(from)) return
      this.on = msg.on === true
      this.syncKey()
      if (!this.on) this.tearDown()
      return
    }
    if (from !== this.win?.webContents) return
    if (msg.type === 'layout') {
      if (!this.ready) {
        this.ready = true
        for (const js of this.pending.splice(0)) this.call(js)
      }
      this.place(panelMode(msg.mode), msg.height)
    } else if (msg.type === 'open') {
      const link = openLinkOf(msg)
      if (link) this.host.openLink(link)
    } else if (msg.type === 'capture') void this.capture()
  }

  /** The page opened a file chooser, which takes the keyboard, or that one is over. */
  chooser(from: WebContents, open: boolean): void {
    if (from !== this.win?.webContents) return
    if (open) this.aside = true
    else this.comeBack()
  }

  // Asked again at every page load and switch, so a key another app held comes once it is free.
  private syncKey(): void {
    const wanted = this.on && !this.installedRuns && !BACKGROUND
    if (wanted === this.registered) return
    if (wanted) {
      this.registered = globalShortcut.register(KEY, () => this.pressed())
      log(this.registered ? 'quickbar_hotkey_registered' : 'quickbar_hotkey_failed')
    } else {
      globalShortcut.unregister(KEY)
      this.registered = false
      log('quickbar_hotkey_released')
    }
  }

  private pressed(): void {
    const port = this.host.port()
    if (port === null) return log('quickbar_press_before_server')
    if (!this.win || this.port !== port) this.build(port)
    this.call(this.mode === 'bar' ? 'hotkey()' : 'open()')
  }

  private build(port: number): void {
    this.tearDown()
    const win = new BrowserWindow({
      width: BAR_WIDTH, height: 72, show: false, frame: false, transparent: true, hasShadow: true,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, acceptFirstMouse: true, title: 'Walnut Quick Bar',
      // A panel takes the keyboard while the app in front stays in front.
      ...(MAC ? { type: 'panel', vibrancy: 'popover' as const, visualEffectState: 'active' as const } : {}),
      ...(QUIET ? { focusable: false } : {}),
      webPreferences: { preload: path.join(__dirname, 'quickbar-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    })
    this.win = win
    this.port = port
    // A test copy stays under the person's windows.
    if (!QUIET) win.setAlwaysOnTop(true, 'floating')
    else win.setAlwaysOnTop(false)
    if (MAC) {
      // Over a full-screen app too. The type stays: switching it would take the Dock icon away.
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      win.setHiddenInMissionControl(true)
      nativeWindow?.quiet(win.getNativeWindowHandle())
    }
    // A click in another app closes the open bar, as Spotlight does; the words stay in the page.
    win.on('blur', () => { if (this.mode === 'bar' && !this.aside) this.call('close()') })
    win.on('focus', () => { this.aside = false })
    win.on('close', (e) => {
      if (this.host.leaving()) return
      e.preventDefault()
      this.call('close()')
    })
    // A quit the person called off may have closed it already.
    win.on('closed', () => { if (this.win === win) this.tearDown() })
    const wc = win.webContents
    // The console's zoom is its own: the panel's size is counted in the page's plain pixels.
    wc.setZoomMode('isolated')
    wc.on('did-navigate', () => wc.setZoomFactor(1))
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Its own reload only (a chunk of its build that is gone, the error screen's button); it says again when it is ready.
    const own = `http://localhost:${port}/quickbar`
    wc.on('will-navigate', (e) => { if (e.url.split(/[?#]/)[0] !== own) e.preventDefault() })
    wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument && this.win === win) this.ready = false })
    const gone = (why: string) => (): void => {
      log('quickbar_page_lost', { why })
      // Not in the page's own event; and the next press loads a new one.
      setImmediate(() => { if (this.win === win) this.tearDown() })
    }
    wc.on('did-fail-load', (_e, code, _d, _u, isMainFrame) => { if (isMainFrame && code !== -3) gone('load_failed')() })
    wc.on('render-process-gone', gone('process_gone'))
    void win.loadURL(own).catch(() => { /* did-fail-load has it */ })
    log('quickbar_panel_built', { port })
  }

  private tearDown(): void {
    clearTimeout(this.release)
    const win = this.win
    this.win = null
    this.ready = false
    this.aside = false
    this.pending = []
    this.mode = 'hidden'
    if (win && !win.isDestroyed()) win.destroy()
  }

  private call(js: string): void {
    if (!this.win) return
    if (!this.ready) { this.pending.push(js); return }
    // Nothing comes back: what the page's function returns may be no plain value.
    void this.win.webContents.executeJavaScript(`void window.__walnutQuickBar?.${js}`).catch(() => {})
  }

  private place(next: PanelMode, height: unknown): void {
    const win = this.win
    if (!win) return
    const was = this.mode
    this.mode = next
    clearTimeout(this.release)
    if (next === 'hidden') {
      win.hide()
      this.release = setTimeout(() => { log('quickbar_panel_released'); this.tearDown() }, RELEASE_AFTER)
      return
    }
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const [x, y] = win.getPosition()
    const bounds = panelRect(next, height, workArea, was === 'bar' && next === 'bar' ? { x, y } : undefined)
    if (next === 'receipts' && (was === 'bar' || win.isFocused())) {
      // The keyboard goes back to the app in front: out, then in again unable to take it.
      win.hide()
    }
    if (MAC && !QUIET && was !== next) win.setFocusable(next === 'bar')
    if (MAC && was !== next) win.setVibrancy(next === 'bar' ? 'popover' : 'menu')
    win.setBounds(bounds)
    // The corners of the installed app: 18 for the bar, the notice card's 14 and its hairline for the receipts.
    nativeWindow?.round(win.getNativeWindowHandle(), next === 'bar' ? 18 : 14, next === 'receipts')
    if (next === 'receipts') win.showInactive()
    else if (!this.aside && !(win.isVisible() && win.isFocused())) this.takeKeyboard()
  }

  private takeKeyboard(): void {
    if (!this.win) return
    if (QUIET) return this.win.showInactive()
    this.win.show()
    this.win.webContents.focus()
  }

  /** The area is taken, the file chosen, or the person pressed Esc: the bar has the keyboard again. */
  private comeBack(): void {
    this.aside = false
    if (this.mode === 'bar') this.takeKeyboard()
  }

  /** The person drags out an area with macOS's own crosshair, silent with -x; the picture joins the bar. */
  private async capture(): Promise<void> {
    const win = this.win
    if (!win || this.aside) return
    this.aside = true
    win.hide()
    const file = path.join(app.getPath('temp'), `walnut-quickbar-${randomUUID()}.png`)
    if (!QUIET) {
      await new Promise<void>((done) => childProcess.execFile('/usr/sbin/screencapture', ['-i', '-x', file], (err) => {
        // Esc ends it with an error and no file, which is an answer.
        if (err && typeof err.code === 'string') log('quickbar_capture_failed', { error: err.code })
        done()
      }))
    }
    const picture = await fs.readFile(file).catch(() => null)
    await fs.rm(file, { force: true }).catch(() => {})
    if (this.win !== win) return
    this.comeBack()
    if (picture?.length) this.call(`attach(${JSON.stringify(picture.toString('base64'))})`)
  }
}
