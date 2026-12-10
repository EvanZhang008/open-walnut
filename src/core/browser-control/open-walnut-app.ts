/**
 * The pill on an agent's tab (the extension's content.ts) has "Walnut": the person's own click goes
 * back to the task that holds the tab (holderPath, open-target-link.ts). The extension picks where:
 * a Walnut tab already open in that browser, else the Mac app when Walnut.app is installed on this
 * machine and the browser runs here too (its server address is a loopback one), else a new tab
 * (packages/browser-extension/src/pill-walnut.ts). This is the Mac app's part: it is opened with its own link
 * (`open-walnut://open?to=…`), which brings it forward on that place.
 */

import { execFile } from '../../lib/spawn-off-thread.js'
import { access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { IS_DEMO, IS_EPHEMERAL } from '../../constants.js'
import { buildOpenTargetLink, parseOpenTargetLink } from '../open-target-link.js'
import { appLaunchEnv } from '../../providers/session-env.js'

export interface AppDeps {
  platform?: NodeJS.Platform
  home?: string
  exists?: (p: string) => Promise<boolean>
  open?: (link: string) => Promise<void>
}

/** Opens `to` in the Mac app when this machine has it; false when it has none (or the place is not one of the console's). */
export async function openInWalnutApp(to: string, deps: AppDeps = {}): Promise<boolean> {
  if ((deps.platform ?? process.platform) !== 'darwin') return false
  // A test or demo server never brings the person's own app forward (a test names its own `open`).
  if (!deps.open && (IS_EPHEMERAL || IS_DEMO || process.env.VITEST)) return false
  const link = buildOpenTargetLink(to)
  if (parseOpenTargetLink(link) !== to) return false
  const exists = deps.exists ?? ((p: string) => access(p).then(() => true, () => false))
  const home = deps.home ?? os.homedir()
  if (!(await exists('/Applications/Walnut.app')) && !(await exists(path.join(home, 'Applications', 'Walnut.app')))) return false
  const open = deps.open ?? ((l: string) => new Promise<void>((resolve, reject) => {
    execFile('/usr/bin/open', [l], { timeout: 10_000, env: appLaunchEnv(process.env) }, (err) => (err ? reject(err) : resolve()))
  }))
  await open(link)
  return true
}
