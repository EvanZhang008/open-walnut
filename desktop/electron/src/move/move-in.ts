/**
 * The unsent words of the installed Mac app, carried into this one, before the console's own code
 * runs. They live in that app's WebKit store on this Mac, and for many of them nowhere else.
 *
 *   native/old-app-store ──> moved-in/export.jsonl ──> an empty page of the console's address ──> read back
 *
 * The export only reads: the old app finds everything as it left it, and what is typed there later is
 * moved at the next start of this one. What was moved is in one record (record.ts), and is not
 * moved again. Chromium puts localStorage on the disk some seconds late, so each batch leaves a mark
 * after its words, which the next start looks for. The steps are in steps.ts; here is what they need
 * of Electron.
 */
import { app, BrowserWindow, dialog, session, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { BACKGROUND, log } from '../shell-state'
import { exportOldStore, folder, storeSign } from './file'
import { failedStart, runMove, type Host, type MovePage, type Notice } from './steps'

const oldStore = (): string => path.join(app.getPath('home'), 'Library/WebKit/com.local.walnut-desktop')
/** A page that hangs must not keep the console from opening. */
const DEADLINE_MS = 180_000

const script = (): string => path.join(__dirname, 'move-page.js')

let open: MovePage | null = null
/** Past the deadline, or the person quits: nothing more is written. */
const stop = new AbortController()

/** An empty page at `origin`, which no server is asked for: the store is the origin's, the code is ours. */
async function openPage(origin: string): Promise<MovePage> {
  if (stop.signal.aborted) throw new Error('stopped')
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  const close = (): void => { if (!win.isDestroyed()) win.destroy() }
  const gone = new Promise<never>((_yes, no) => {
    win.webContents.once('render-process-gone', () => no(new Error('the page stopped')))
    win.once('closed', () => no(new Error('the page was closed')))
  })
  gone.catch(() => {})
  const call = <T>(js: string): Promise<T> => Promise.race([win.webContents.executeJavaScript(js) as Promise<T>, gone])
  open = { call, close }
  try {
    await Promise.race([win.loadURL(`${origin}/walnut-move-in`), gone])
    if (await call('document.title') !== 'walnut-move-in') throw new Error('another page answered')
    await call(fs.readFileSync(script(), 'utf8') + ';0')
    return open
  } catch (err) { close(); throw err }
}

/**
 * Runs before the first window. Never throws and never holds the console back for long; what could
 * not be done is tried again at the next start. Returns what to tell the person. `replaces`: this
 * app took the old one's place, so it asks for that one's store; beside it, it only moves an export
 * that was put into its folder by hand.
 */
export async function moveDraftsIn(replaces: boolean): Promise<Notice> {
  const dir = folder(app.getPath('userData'))
  if (!(replaces && fs.existsSync(oldStore())) && !fs.existsSync(dir)) return null
  const host: Host = {
    dir, store: replaces ? oldStore() : null, openPage, log, sign: () => storeSign(oldStore()), stopped: () => stop.signal.aborted, flush: () => session.defaultSession.flushStorageData(),
    // The tool cannot look into the app's archive, so the page's code is also a file beside it.
    exportStore: () => exportOldStore(path.join(process.resourcesPath, 'old-app-store'), dir, path.join(process.resourcesPath, 'move-page.js'), stop.signal),
  }
  const { protocol } = session.defaultSession
  // The console's address answers with an empty page, whatever server runs there.
  protocol.handle('http', (r) => (new URL(r.url).pathname === '/walnut-move-in'
    ? new Response('<!doctype html><title>walnut-move-in</title>', { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } })
    : new Response(null, { status: 404 })))
  let timer: NodeJS.Timeout | undefined
  let begun = false
  try {
    const stopped = new Promise<never>((_yes, no) => {
      stop.signal.addEventListener('abort', () => { open?.close(); no(new Error(String(stop.signal.reason))) })
      timer = setTimeout(() => stop.abort('took too long'), DEADLINE_MS)
    })
    return said(await Promise.race([runMove(host, () => { begun = true }), stopped]))
  } catch (err) {
    log('drafts_not_moved', { error: (err as Error).message })
    // A quit is no failure: the next start goes on.
    return stop.signal.reason === QUIT ? null : said(failedStart(host, begun))
  } finally {
    clearTimeout(timer)
    protocol.unhandle('http')
  }
}
function said(notice: Notice): Notice {
  if (notice) log('drafts_notice', { kind: notice.kind })
  return notice
}

const QUIT = 'the app quits'
/** The person quits while it runs. What is recorded stays moved; the next start goes on from there. */
export const stopMove = (): void => stop.abort(QUIT)

/** Until they answered, the next start says it again. */
export function tell(notice: Notice, win: BrowserWindow | null): void {
  if (!notice || !win) return
  const { message, detail, show, seen } = notice
  if (BACKGROUND) return seen?.()
  void dialog.showMessageBox(win, { type: 'info', message, detail, buttons: show ? ['OK', 'Show Files'] : ['OK'], defaultId: 0, cancelId: 0 })
    .then((r) => {
      seen?.()
      if (show && r.response === 1) void shell.openPath(show)
    })
}
