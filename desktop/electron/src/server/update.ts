/**
 * The app's own update, as the person meets it: the page's `walnutUpdate` requests and its
 * `walnut:app-update` events, the app menu's item, and the questions before a restart
 * (desktop/AppUpdateBridge.swift). The updater itself is that app's AppUpdater.swift, in core.ts's
 * program; a new app is verified against this one's signature there, and swapped in by
 * apply-update.sh once this app has quit.
 */
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { BACKGROUND, log } from '../shell-state'
import { keepWords } from '../move/keep-words'
import { startChange } from './change'
import type { Core, UpdateAnswer, UpdateOp, UpdateState } from './core'

export interface UpdateDeps {
  core: Core
  /** Only the console's own page may ask. */
  fromConsole(e: IpcMainInvokeEvent): boolean
  /** Every window that shows a page of the console. */
  windows(): BrowserWindow[]
  main(): BrowserWindow | null
  front(): BrowserWindow | null
  bringForward(win: BrowserWindow): void
  unsaved(wc: WebContents, scope: 'leave'): Promise<boolean | 'stuck'>
  dataHome(): string | null
  menuChanged(): void
}

const UNSAVED = 'Save edits and send or clear unsent messages in every Walnut window'
const PAGE_ANSWERS_MS = 3000
/** scripts/desktop-update-e2e.mjs: the page's own update item is clicked, and the question answers yes. */
const CLICKS = BACKGROUND && process.env.WALNUT_DESKTOP_E2E_UPDATE_CLICKS === '1'

export interface AppUpdate {
  menu(): MenuItemConstructorOptions[]
  changed(state: UpdateState): void
  /** A console page finished loading: it hears the state now. */
  pageLoaded(wc: WebContents): void
}

export function startUpdate(deps: UpdateDeps): AppUpdate {
  let state: UpdateState | null = null
  let installable = false
  let confirming = false
  const run = async (op: UpdateOp): Promise<Omit<UpdateAnswer, 'installable'>> => {
    const { installable: may, ...answer } = await deps.core.update(op, deps.dataHome())
    installable = may
    return answer
  }
  const say = (title: string, detail: string, win = asking() ?? deps.main()): void => {
    const box = { type: 'info' as const, message: title, detail, buttons: ['OK'] }
    void (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
  }
  const send = (wc: WebContents, next: UpdateState): void => {
    void wc.executeJavaScript(`window.dispatchEvent(new CustomEvent('walnut:app-update', { detail: ${JSON.stringify(next)} }))`).catch(() => {})
  }

  /** The console's window in front, a pop-out too when the main one is closed. */
  const asking = (): BrowserWindow | null => {
    const all = deps.windows()
    return all.find((w) => w === deps.front()) ?? all[0] ?? null
  }

  const change = startChange({
    run, state: () => state, windows: deps.windows, asking: () => asking() ?? deps.main(), unsaved: deps.unsaved, keepWords, releasePage: (v) => deps.core.releasePage(v), yes: CLICKS,
    pressFile: BACKGROUND ? process.env.WALNUT_DESKTOP_E2E_GO_BACK : undefined,
  })

  /** checkUpdateWindows: every window answered that a restart loses nothing, and none came or went meanwhile. */
  async function clean(): Promise<boolean> {
    const before = deps.windows()
    if (!before.length) return false
    const answers = await Promise.all(before.map((w) => deps.unsaved(w.webContents, 'leave')))
    const after = deps.windows()
    return answers.every((a) => a === false) && after.length === before.length && before.every((w) => after.includes(w))
  }

  /** listUnsavedWindows: `items` is null for a window that cannot be asked. */
  async function unsavedWindows(source: WebContents): Promise<unknown[]> {
    return Promise.all(deps.windows().map(async (win) => {
      const wc = win.webContents
      const base = { id: String(win.id), title: win.getTitle(), isSource: wc === source }
      const list: unknown = await Promise.race([
        wc.executeJavaScript(`(() => { try { const b = window.__walnutDesktop; return b && typeof b.listUnsavedWork === 'function' ? b.listUnsavedWork().map((i) => ({ ...i })) : null } catch { return null } })()`).catch(() => null),
        new Promise((r) => setTimeout(() => r(undefined), PAGE_ANSWERS_MS)),
      ])
      if (Array.isArray(list)) return { ...base, items: list }
      if (list === undefined) return { ...base, items: null }
      const holds = await deps.unsaved(wc, 'leave')
      return { ...base, items: holds === 'stuck' ? null : holds ? [{ what: 'Unsaved work', where: '' }] : [] }
    }))
  }

  function reveal(id: string, index: number): boolean {
    const win = deps.windows().find((w) => String(w.id) === id)
    if (!win) return false
    deps.bringForward(win)
    if (index >= 0) void win.webContents.executeJavaScript(`!!window.__walnutDesktop?.revealUnsavedWork?.(${index})`).catch(() => {})
    return true
  }

  /** confirmInstall: asked before and after the question, since typing goes on beside it. */
  async function confirm(win: BrowserWindow | null): Promise<boolean> {
    const version = state?.downloadedVersion ?? state?.availableVersion
    if (confirming || !win || !version || !deps.windows().includes(win)) return false
    confirming = true
    try {
      if (!await clean()) return say('Save your work before restarting', `${UNSAVED}, then try again.`, win), false
      if (!CLICKS) {
        const r = await dialog.showMessageBox(win, {
          message: `Install Walnut ${version} and restart?`, detail: 'Walnut closes for a few seconds and opens again. Running sessions keep going.',
          buttons: ['Restart to Update', 'Cancel'], defaultId: 0, cancelId: 1,
        })
        if (r.response !== 0) return false
      }
      if (win.isDestroyed() || (state?.downloadedVersion ?? state?.availableVersion) !== version) return false
      if (await clean()) return true
      say('Save your work before restarting', `New unsaved work was found. ${UNSAVED}, then try again.`, win)
      return false
    } finally { confirming = false }
  }

  async function take(e: IpcMainInvokeEvent, body: Record<string, unknown>): Promise<unknown> {
    const win = deps.windows().find((w) => w.webContents === e.sender) ?? null
    switch (body.op) {
      case 'getState': case 'check': case 'download': case 'downloadEdition': return run(body.op)
      case 'confirmInstall': return confirm(win)
      case 'install': case 'changeEdition':
        // `force`: the page listed every window's unsent work, and the person chose to restart anyway.
        if (!win || (body.force !== true && !await clean())) throw new Error(`${UNSAVED} before restarting.`)
        return body.op === 'install' ? run('install') : change.swap()
      case 'unsavedWindows': return { windows: await unsavedWindows(e.sender) }
      case 'revealUnsaved': return reveal(String(body.window ?? ''), Number.isInteger(body.index) ? body.index as number : -1)
      case 'openRelease': {
        const page = await deps.core.releasePage(String(body.version ?? ''))
        if (!page || !/^https?:/.test(page)) return false
        await shell.openExternal(page)
        return true
      }
      default: throw new Error(`unknown op ${String(body.op)}`)
    }
  }

  ipcMain.handle('walnutUpdate', async (e, body: unknown) => {
    if (!deps.fromConsole(e)) return { error: 'Only the Walnut console page may ask for this.' }
    try { return { value: await take(e, body && typeof body === 'object' ? body as Record<string, unknown> : {}) } } catch (err) { return { error: (err as Error).message } }
  })
  void run('getState').then((a) => changed(a.state)).catch((err: Error) => log('app_update_unknown', { error: err.message }))

  function changed(next: UpdateState): void {
    state = next
    installable = !!next.downloadedVersion && (next.status === 'downloaded' || (next.status === 'error' && (next.errorContext === null || next.errorContext === 'install')))
    for (const win of deps.windows()) send(win.webContents, next)
    change.changed(next)
    deps.menuChanged()
  }

  /** updateMenuAction: one item for each next step; a check from the menu answers, as a Mac app's does. */
  async function fromMenu(): Promise<void> {
    if (!state?.enabled) return
    if (installable) { if (await confirm(asking())) await run('install'); return }
    if (state.status === 'available') { await run('download'); return }
    const { checked, state: now } = await run('check')
    if (!checked) return
    if (now.status === 'up-to-date') return say('You\u2019re up to date', `Walnut ${now.currentVersion} is the newest version.`)
    if (now.status === 'error') return say('Could not check for updates', now.message ?? '')
    const win = asking() ?? deps.main()
    if (now.status !== 'available' || !win) return
    const r = await dialog.showMessageBox(win, {
      message: `Walnut ${now.availableVersion ?? ''} is available`, detail: `You have ${now.currentVersion}. Download it now? Walnut keeps running while it downloads.`,
      buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1,
    })
    if (r.response === 0) await run('download')
  }

  return {
    changed,
    pageLoaded(wc) {
      if (state) send(wc, state)
      if (CLICKS) void wc.executeJavaScript(CLICKER).catch(() => {})
    },
    menu() {
      if (state && !state.enabled) return change.menu() // Settings > General says why.
      const [label, enabled] = ((): [string, boolean] => {
        if (state && installable) return [`Restart to Update to ${state.downloadedVersion ?? ''}\u2026`, true]
        switch (state?.status) {
          case 'checking': return ['Checking for Updates\u2026', false]
          case 'available': return [`Download Walnut ${state.availableVersion ?? ''}\u2026`, true]
          case 'downloading': return [`Downloading Update\u2026${state.downloadPercent === null ? '' : ` ${Math.floor(state.downloadPercent)}%`}`, false]
          default: return ['Check for Updates\u2026', true]
        }
      })()
      return [{ label, enabled, click: () => void fromMenu().catch((err: Error) => log('app_update_menu_failed', { error: err.message })) }, ...change.menu()]
    },
  }
}

/** addAppUpdateTestScript: clicks once per arrival at a step, so a download that failed is tried once more. */
const CLICKER = `(() => {
  if (window.__walnutUpdateClicks) return
  window.__walnutUpdateClicks = true
  let last = null
  setInterval(() => {
    const el = document.querySelector('.stale-build-pill-action')
    const status = el ? el.getAttribute('data-status') : null
    if (el && status !== last && (status === 'available' || status === 'downloaded')) setTimeout(() => el.click(), status === 'downloaded' ? 4000 : 1500)
    last = status
  }, 300)
  addEventListener('walnut:app-update', (e) => { const s = e.detail?.status; if (s && s !== 'available' && s !== 'downloaded') last = s })
})()`
