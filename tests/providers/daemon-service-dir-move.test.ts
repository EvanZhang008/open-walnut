/**
 * A login service that leaves /tmp/open-walnut takes its config along, so an older Walnut that goes by
 * the config finds it (daemon-service-dir-move.ts). Real files in a temp home; no service is touched.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { renderDaemonBootScript } from '../../src/providers/daemon-service-boot-script.js'
import {
  daemonInstallRoot, daemonServiceConfigFiles, readDaemonServiceDir, renderDaemonLaunchAgent, renderDaemonSystemdUnit, type DaemonServicePlatform,
} from '../../src/providers/daemon-service-config.js'
import { recordServiceDir, throughHeldLock } from '../../src/providers/daemon-service-dir-move.js'
import { FileLockTimeoutError } from '../../src/utils/file-lock.js'
import { openDaemonServiceFiles, withDaemonServiceFiles } from '../../src/providers/daemon-service-files.js'

const UID = os.userInfo().uid
const SHARED = '/tmp/open-walnut'
let home = ''
const cache = (): string => path.join(home, '.cache', 'open-walnut')

beforeEach(async () => { home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-dir-move-'))) })
afterEach(async () => { await fs.rm(home, { recursive: true, force: true }) })

/** Each kind of config a user's own install leaves: where it is, and what `walnut daemon install` writes there. */
const KINDS: Array<[string, DaemonServicePlatform, number, (runtimeDir: string) => string]> = [
  ['a LaunchAgent', 'darwin', 0, (dir) => renderDaemonLaunchAgent(config('darwin', dir))],
  ['a systemd user unit', 'linux', 0, (dir) => renderDaemonSystemdUnit(config('linux', dir), 'user')],
  ['a cron boot script', 'linux', 2, (dir) => renderDaemonBootScript(config('linux', dir))],
]
const config = (platform: DaemonServicePlatform, runtimeDir: string) => ({
  platform, home, runtimeDir, executable: '/opt/walnut/daemon', args: ['--service'], path: '/usr/bin:/bin', stateDir: daemonInstallRoot(platform, home), user: 'walnut',
})

describe('recordServiceDir', () => {
  it.each(KINDS)('%s names the home dir from then on, and still counts as written by Walnut', async (_kind, platform, at, render) => {
    const file = daemonServiceConfigFiles(platform, home)[at]!
    const where = { root: daemonInstallRoot(platform, home), uid: UID }
    await withDaemonServiceFiles(where, (files) => files.writeConfig(file, render(SHARED)))
    expect(await recordServiceDir(home, cache(), platform, UID)).toEqual([file])
    expect(await fs.readFile(file, 'utf8')).toBe(render(cache()))
    expect(await (await openDaemonServiceFiles(where)).inspectConfig(file)).toEqual({ present: true, owned: true })
    expect(await recordServiceDir(home, cache(), platform, UID)).toEqual([])
  })

  it.each(KINDS)('%s edited by hand, or naming a dir of the user\'s own, is left alone', async (_kind, platform, at, render) => {
    const file = daemonServiceConfigFiles(platform, home)[at]!
    const where = { root: daemonInstallRoot(platform, home), uid: UID }
    await withDaemonServiceFiles(where, (files) => files.writeConfig(file, render('/srv/walnut')))
    expect(await recordServiceDir(home, cache(), platform, UID)).toEqual([])
    await fs.writeFile(file, `${render(SHARED)}\n# mine\n`)
    expect(await recordServiceDir(home, cache(), platform, UID)).toEqual([])
    expect(readDaemonServiceDir(platform, await fs.readFile(file, 'utf8'))).toBe(SHARED)
  })
})

describe('throughHeldLock', () => {
  it('tries again while an update holds the lock, and gives up at once on anything else', async () => {
    let calls = 0
    const heldTwice = async (): Promise<string> => { if (++calls < 3) throw new FileLockTimeoutError('/x.lock', 10); return 'written' }
    expect(await throughHeldLock(heldTwice, 1)).toBe('written')
    calls = 0
    await expect(throughHeldLock(async () => { calls++; throw new Error('not ours') }, 1)).rejects.toThrow('not ours')
    expect(calls).toBe(1)
    await expect(throughHeldLock(async () => { throw new FileLockTimeoutError('/x.lock', 10) }, 1, 2)).rejects.toThrow('File lock timeout')
  })
})
