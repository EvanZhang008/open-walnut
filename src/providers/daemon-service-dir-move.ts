/**
 * A login service set up before 2026-11-26 names /tmp/open-walnut in its config, and every reboot and
 * update kept it there. At its first start after a boot it moves to $HOME/.cache/open-walnut (the rule:
 * lib/daemon-dir.ts serviceStartDir), and its config is changed to say so.
 *
 * The config is what an older Walnut goes by: with it still naming /tmp/open-walnut, going back to
 * 0.6.53 waited for the service in the home dir while that release ran it in /tmp, and reported a
 * failed update (2026-12-30, tried with the two real releases). It is written as `walnut daemon` writes
 * it, under the same lock and with its ownership record. A config this account may not write (a system
 * unit) or that was edited by hand stays as it is: the service moves all the same.
 */
import { SHARED_DAEMON_DIR, serviceStartDir } from '../lib/daemon-dir.js'
import {
  daemonInstallRoot, daemonServiceConfigFiles, readDaemonServiceDir, replaceDaemonServiceDir, type DaemonServicePlatform,
} from './daemon-service-config.js'
import { withDaemonServiceFiles } from './daemon-service-files.js'

type Env = Record<string, string | undefined>

/** Every config of this account's service that names /tmp/open-walnut names `dir` from now on. Returns those it changed. */
export async function recordServiceDir(home: string, dir: string, platform: DaemonServicePlatform, uid: number): Promise<string[]> {
  return withDaemonServiceFiles({ root: daemonInstallRoot(platform, home), uid }, async (files) => {
    const changed: string[] = []
    for (const file of daemonServiceConfigFiles(platform, home)) {
      if (!(await files.inspectConfig(file)).owned) continue
      const text = await files.readConfig(file)
      if (text === null || readDaemonServiceDir(platform, text) !== SHARED_DAEMON_DIR) continue
      await files.writeConfig(file, replaceDaemonServiceDir(platform, text, dir))
      changed.push(file)
    }
    return changed
  })
}

/**
 * The start of a login service: its env names the dir it runs from, for everything it starts. The config
 * is written behind it, never waited for: an update that is starting this very service holds the lock.
 */
export function applyServiceStartDir(env: Env): void {
  const dir = serviceStartDir(env)
  if (!dir) return
  const say = (what: string): void => { process.stderr.write(`walnut --service: ${what}\n`) }
  say(`runs from ${dir}, not ${env.WALNUT_DAEMON_DIR}, which the system's temp cleanup empties`)
  env.WALNUT_DAEMON_DIR = dir
  const { platform } = process
  if ((platform !== 'linux' && platform !== 'darwin') || !env.HOME || !process.getuid) return
  void recordServiceDir(env.HOME, dir, platform, process.getuid()).then(
    (changed) => { for (const file of changed) say(`${file} names ${dir} now`) },
    (error: unknown) => say(`its config still names ${SHARED_DAEMON_DIR}: ${error instanceof Error ? error.message : String(error)}`),
  )
}
