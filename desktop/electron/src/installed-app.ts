/**
 * Whether the installed Walnut.app runs now. This version is tried beside it, so what only one
 * program can have (the system-wide keys, the microphone for dictation) is this app's only while
 * that one is closed. Until something says otherwise it counts as running: the keys stay off.
 *
 * On a Mac macOS says so, with no process of ours and no polling: Electron passes on the notices of
 * apps that start and end, native/workspace.mm says which run at the start.
 */
import { app, systemPreferences } from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'
import { log } from './shell-state'

/** WALNUT_DESKTOP_INSTALLED_ID: a test watches an app of its own instead of the person's. */
export const INSTALLED_APP_ID = process.env.WALNUT_DESKTOP_INSTALLED_ID || 'com.local.walnut-desktop'

type Listener = (running: boolean) => void
/** Calls `tell` now and at every change. */
export type InstalledAppSource = (tell: Listener) => void

const listeners: Listener[] = []
let running = true
let source: InstalledAppSource | null = null

export function setInstalledAppSource(next: InstalledAppSource): void {
  source = next
  next((now) => {
    if (source !== next || now === running) return
    running = now
    log('installed_app', { running: now })
    for (const cb of listeners) cb(now)
  })
}

/** `cb` hears it now and at every change. */
export function onInstalledApp(cb: Listener): void {
  listeners.push(cb)
  cb(running)
}

/** The real source; a Mac only, once the app is ready. */
export function watchInstalledApp(): void {
  if (process.platform !== 'darwin' || !app.isPackaged) return
  let pids: (bundleId: string) => number[]
  try { ({ pids } = createRequire(__filename)(path.join(process.resourcesPath, 'workspace.node')) as { pids: typeof pids }) }
  catch (err) { return log('installed_app_unknown', { error: (err as Error).message }) }
  setInstalledAppSource((tell) => {
    // The app that takes the installed one's place has its bundle id: this process is never the other one.
    // An app that just ended may still be in macOS's list for a moment: its pid says it is gone.
    const look = (ended?: number): void => tell(pids(INSTALLED_APP_ID).some((pid) => pid !== ended && pid !== process.pid))
    const mine = (info: Record<string, unknown>): boolean => info.NSApplicationBundleIdentifier === INSTALLED_APP_ID && Number(info.NSApplicationProcessIdentifier) !== process.pid
    // One that is about to start has the keys from now on, whatever the list says yet; one that then
    // did not start gives them back.
    systemPreferences.subscribeWorkspaceNotification('NSWorkspaceWillLaunchApplicationNotification', (_e, info) => { if (mine(info)) { tell(true); setTimeout(look, 20_000) } })
    systemPreferences.subscribeWorkspaceNotification('NSWorkspaceDidLaunchApplicationNotification', (_e, info) => { if (mine(info)) tell(true) })
    systemPreferences.subscribeWorkspaceNotification('NSWorkspaceDidTerminateApplicationNotification', (_e, info) => {
      if (mine(info)) look(Number(info.NSApplicationProcessIdentifier))
    })
    look()
  })
}
