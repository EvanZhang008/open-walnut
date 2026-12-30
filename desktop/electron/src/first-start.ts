/**
 * The first line of main.ts, so that it is there before any other file of this app runs: the app's name
 * and data folder, and what happens when a new version cannot start.
 *
 * An update keeps the version before it until this one shows a window (desktop/apply-update.sh). Electron
 * goes on after an error in the main process, with nothing on the screen: that would look like an app
 * that starts slowly. So the first start of a version ends at any error, and the update goes back at
 * once. A version that started here before keeps Electron's own ways: an error it survives is no reason to end it.
 * That one counts as new again right after it was put in place: something else ran here since.
 */
import { app, systemPreferences } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { APP_NAME, REPLACES_INSTALLED_APP, VERSION } from './flavor'
import { log, readState, saveState } from './shell-state'

app.setName(APP_NAME)
app.setPath('userData', process.env.WALNUT_DESKTOP_USER_DATA || path.join(app.getPath('appData'), APP_NAME))

/** apply-update.sh waits for this app's word: its file is there until `started` (AppUpdateStarts.mark). */
const awaited = (): boolean => fs.existsSync(path.join(app.getPath('appData'), '..', 'Caches', 'Walnut', 'Updates', 'starting'))
let unproven = REPLACES_INSTALLED_APP && (readState().startedVersion !== VERSION || awaited())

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
 * The text size and View > Reduce Transparency are one choice in both Mac apps. The Swift app keeps them in its
 * defaults, which are this app's too (one bundle id), so this one writes every change there as well (shareChoice)
 * and starts with what it finds. Up to a version that did not write them there, what was chosen here is the newer.
 */
interface Defaults {
  read(key: string, type: 'double' | 'boolean'): unknown
  write(key: string, type: 'double' | 'boolean', value: number | boolean): void
}
const MAC: Defaults = {
  read: (key, type) => systemPreferences.getUserDefault(key, type),
  write: (key, type, value) => systemPreferences.setUserDefault(key, type, value as never),
}
const shares = (): boolean => REPLACES_INSTALLED_APP && process.platform === 'darwin'

export function takeOldChoices(d: Defaults = MAC): void {
  const { zoom, reduceGlass, choicesShared } = readState()
  if (!choicesShared && zoom !== undefined) d.write('walnutPageZoom', 'double', zoom)
  if (!choicesShared && reduceGlass !== undefined) d.write('walnutReduceGlass', 'boolean', reduceGlass)
  // Never set there: macOS answers 0 and false.
  const there = Number(d.read('walnutPageZoom', 'double'))
  saveState({ choicesShared: true, zoom: there >= 0.5 && there <= 3 ? there : zoom, reduceGlass: d.read('walnutReduceGlass', 'boolean') === true || undefined })
}

/** The person chose one of them here. */
export function shareChoice(change: { zoom: number } | { reduceGlass: boolean }, d: Defaults | null = shares() ? MAC : null): void {
  saveState(change)
  if ('zoom' in change) d?.write('walnutPageZoom', 'double', change.zoom)
  else d?.write('walnutReduceGlass', 'boolean', change.reduceGlass)
}
