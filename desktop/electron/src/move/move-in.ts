/**
 * The unsent words of the installed Mac app, carried into this one, before the console's own code
 * runs. They live in that app's WebKit store on this Mac, and for many of them nowhere else.
 *
 *   native/old-app-store ──> moved-in/export.jsonl ──> an empty page of the console's address ──> read back
 *
 * The export only reads: the old app finds everything as it left it, and what is typed there later is
 * moved at the next start of this one, and what is typed here goes back to it (keep-words.ts). What was moved is in one record (record.ts), and is not
 * moved again. Chromium puts localStorage on the disk some seconds late, so each batch leaves a mark
 * after its words, which the next start looks for. The steps are in steps.ts, and the look at the
 * server's drafts right before the console loads in server-check.ts; here is what they need of Electron.
 */
import { app, dialog, session, shell, type BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND, log } from '../shell-state'
import { openEmptyPage, withEmptyPages } from './empty-page'
import { backFolder, exportFile, folder } from './file'
import type { Notice } from './notice'
import { exportOldStore, storeSign } from './old-store'
import type { ServerDrafts } from './server-check'
import { Start } from './start'
import type { Host } from './steps'

const oldStore = (): string => path.join(app.getPath('home'), 'Library/WebKit/com.local.walnut-desktop')
/** The Mac was started after this file was written, and after `then`. */
const startedSince = (file: string, then: number): boolean => { try { return Math.max(then, fs.statSync(file).mtimeMs) < Date.now() - os.uptime() * 1000 } catch { return false } }
/** A page that hangs must not keep the console from opening. */
const DEADLINE_MS = 180_000
/** The window waits this long for the server's drafts, once after each move. */
const SERVER_MS = 4000

/** Past the deadline, or the person quits: nothing more is written. */
const stop = new AbortController()

let start: Start | null = null

/**
 * Runs before the first window. Never throws and never holds the console back for long; what could
 * not be done is tried again at the next start. Returns what to tell the person, or null when
 * beforeConsole will tell them. `replaces`: this app took the old one's place, so it asks for that
 * one's store; beside it, it only moves an export that was put into its folder by hand.
 */
export async function moveDraftsIn(replaces: boolean): Promise<Notice> {
  const userData = app.getPath('userData')
  const dir = folder(userData)
  if (!(replaces && fs.existsSync(oldStore())) && !fs.existsSync(dir)) return null
  const h: Host = {
    dir, other: replaces ? backFolder(userData) : null, own: replaces ? exportFile(backFolder(userData)) : null, rebooted: (setAside) => startedSince(exportFile(backFolder(userData)), setAside), from: 'swift', store: replaces ? oldStore() : null, openPage: (origin) => openEmptyPage(origin, stop.signal), log, sign: () => storeSign(oldStore()), stopped: () => stop.signal.aborted, flush: () => session.defaultSession.flushStorageData(),
    // The tool cannot look into the app's archive, so the page's code is also a file beside it.
    exportStore: () => exportOldStore(path.join(process.resourcesPath, 'old-app-store'), dir, path.join(process.resourcesPath, 'move-page.js'), stop.signal),
  }
  const begun = start = new Start(h)
  let timer: NodeJS.Timeout | undefined
  const stopped = new Promise<never>((_yes, no) => {
    stop.signal.addEventListener('abort', () => no(new Error(String(stop.signal.reason))))
    timer = setTimeout(() => stop.abort('took too long'), DEADLINE_MS)
  })
  stopped.catch(() => {})
  try { return await withEmptyPages(() => begun.run(stopped, () => stop.signal.reason === QUIT)) } finally { clearTimeout(timer) }
}

/** The server's drafts as the console will read them (src/web/routes/drafts.ts: this Mac needs no token); null when it does not say. */
async function serverDrafts(port: number): Promise<ServerDrafts | null> {
  try {
    const r = await fetch(`http://localhost:${port}/api/drafts`, { signal: AbortSignal.timeout(SERVER_MS) })
    const { drafts } = await r.json() as { drafts?: ServerDrafts }
    return r.ok && drafts && typeof drafts === 'object' ? drafts : null
  } catch { return null }
}

/** A server answers at `port` and its console is about to load: what that would wipe is a file first. Never throws. */
export async function beforeConsole(port: number, win: () => BrowserWindow | null): Promise<void> {
  if (start?.holds) tell(await start.beforeConsole(port, () => serverDrafts(port)), win())
}

const QUIT = 'the app quits'
/** The person quits while it runs. What is recorded stays moved; the next start goes on from there. */
export const stopMove = (): void => stop.abort(QUIT)

/** Until they answered, the next start says it again. */
export function tell(notice: Notice, win: BrowserWindow | null): void {
  if (!notice || !win) return
  const { kind, message, detail, show, seen } = notice
  log('drafts_notice', { kind })
  // Nobody sees a dialog there: an installed app says it at its next start.
  if (BACKGROUND) return app.isPackaged ? undefined : seen?.()
  void dialog.showMessageBox(win, { type: 'info', message, detail, buttons: show ? ['OK', 'Show Files'] : ['OK'], defaultId: 0, cancelId: 0 })
    .then((r) => {
      seen?.()
      if (show && r.response === 1) void shell.openPath(show)
    })
}
