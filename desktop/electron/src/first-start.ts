/**
 * The first line of main.ts, so that it is there before any other file of this app runs: the app's name
 * and data folder, and what happens when a new version cannot start.
 *
 * An update keeps the version before it until this one shows a window (desktop/apply-update.sh). Electron
 * goes on after an error in the main process, with nothing on the screen: that would look like an app
 * that starts slowly. So the first start of a version ends at any error, and the update goes back at
 * once. A version that started here before keeps Electron's own ways: an error it survives is no reason to end it.
 */
import { app, systemPreferences } from 'electron'
import path from 'node:path'
import { APP_NAME, REPLACES_INSTALLED_APP, VERSION } from './flavor'
import { log, readState, saveState } from './shell-state'

app.setName(APP_NAME)
app.setPath('userData', process.env.WALNUT_DESKTOP_USER_DATA || path.join(app.getPath('appData'), APP_NAME))

let unproven = REPLACES_INSTALLED_APP && readState().startedVersion !== VERSION

function failed(err: unknown): void {
  log('start_failed', { version: VERSION, error: err instanceof Error ? err.stack ?? err.message : String(err) })
  app.exit(1)
}
if (unproven) for (const event of ['uncaughtException', 'unhandledRejection'] as const) process.on(event, failed)

/** The first window is on the screen, or the person quits before it is. */
export function versionStarted(): void {
  if (!unproven) return
  unproven = false
  for (const event of ['uncaughtException', 'unhandledRejection'] as const) process.off(event, failed)
  saveState({ startedVersion: VERSION })
}

/**
 * The text size and View > Reduce Transparency as the Swift app kept them (walnutPageZoom and
 * walnutReduceGlass in its defaults, which are this app's too), while this one has none of its own.
 */
export function takeOldChoices(read: (key: string, type: 'double' | 'boolean') => unknown = (key, type) => systemPreferences.getUserDefault(key, type)): void {
  const state = readState()
  const zoom = state.zoom === undefined ? Number(read('walnutPageZoom', 'double')) : 0
  const reduceGlass = state.reduceGlass === undefined && read('walnutReduceGlass', 'boolean') === true
  if (zoom >= 0.5 && zoom <= 3) saveState({ zoom })
  if (reduceGlass) saveState({ reduceGlass })
}
