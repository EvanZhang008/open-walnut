/**
 * A quit ends the process, however busy the Mac is. After this app's last line Chromium still waits:
 * 10 seconds for its network process, then without a limit for file work it gave to a thread that
 * macOS runs last (measured 2026-12-23 on Electron 44.10.1 at a load of 150: over a minute; the
 * second one is likely electron/electron#56033). The windows are gone by then, but this process still holds
 * the app: opening it does nothing, and an update waits for it for a minute and then gives up.
 *
 * So the pages' storage is told to write at once, and a process still there after ten seconds ends
 * itself and Electron's helpers of it (native/workspace.mm). Those writes do not run on the thread that waits, and the update
 * still has most of its minute.
 */
import { app, session } from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'
import { log } from './shell-state'

const LONGEST_MS = 10_000

app.on('will-quit', () => {
  // A second start of an app that already runs quits before it has any session.
  if (!app.isReady()) return
  // Every page is closed, so this has what each of them wrote as it closed.
  session.defaultSession.flushStorageData()
  void session.defaultSession.cookies.flushStore().catch(() => {})
})
app.on('quit', (_e, code) => {
  log('app_quit')
  if (process.platform !== 'darwin' || !app.isPackaged) return
  try { (createRequire(__filename)(path.join(process.resourcesPath, 'workspace.node')) as { endIn(ms: number, code: number): void }).endIn(LONGEST_MS, code) }
  catch (err) { log('quit_not_timed', { error: (err as Error).message }) }
})
