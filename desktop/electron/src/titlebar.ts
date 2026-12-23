/** native/titlebar.mm: what Electron has no option for. Absent on Linux and in a build finish-mac.sh did not finish. */
import { app } from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'
import { log } from './shell-state'

interface NativeWindow {
  blend(handle: Buffer, red: number, green: number, blue: number): void
  quiet(handle: Buffer): void
  round(handle: Buffer, radius: number, hairline: boolean): void
  sheet(handle: Buffer): boolean
}

export const nativeWindow = ((): NativeWindow | null => {
  if (process.platform !== 'darwin' || !app.isPackaged) return null
  try { return createRequire(__filename)(path.join(process.resourcesPath, 'titlebar.node')) as NativeWindow }
  catch (err) { log('titlebar_plain', { error: (err as Error).message }); return null }
})()
