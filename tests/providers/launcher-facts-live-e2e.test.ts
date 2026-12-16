/**
 * host_get's launcher follows the host's launcher state file while the link stays up (2026-12-16: both
 * hosts' launchers committed the new build at 14:00Z and 14:02Z, and host_get still said probation and
 * trial with the old good build at 14:30Z, until the link happened to reconnect at 14:39Z).
 *
 * The real daemon (daemon-standalone.ts under bun) runs as a service under a launcher dir; a real
 * DaemonConnection links to it; the test then writes the launcher's state as the launcher would at
 * the end of a probation and reads the connection's facts, the ones host_get shows (fleet.ts
 * assembleCard -> fleetLauncher), with no reconnect.
 *
 * MACHINE SAFETY: temp HOME, daemon dir, state dir and launcher dir; no launcher script runs (the
 * test writes its state file); `claude` is a temp shim nothing starts; no network beyond loopback.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-launcher-facts-live'))

import { startDaemonTwin, type DaemonTwin } from '../helpers/daemon-twin.js'
import { testBun } from '../helpers/bun-runtime.js'
import { waitFor } from '../helpers/poll-wait.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { fleetLauncher } from '../../src/core/hosts/host-launcher.js'

const FAKE = path.resolve(__dirname, '../helpers/oneshot-fake-claude.cjs')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-launcher-live-')))
const home = path.join(tmp, 'home')
const stateDir = path.join(tmp, 'state')
const launcherDir = path.join(stateDir, 'launcher')
const NEW = path.join(stateDir, 'versions', 'walnut-daemon-newbuild0001', 'walnut-daemon')
const OLD = path.join(stateDir, 'versions', 'walnut-daemon-oldbuild0001', 'walnut-daemon')
let twin: DaemonTwin | undefined

/** The launcher's state file as service-launcher-script.ts writes it (written whole, as it does). */
function writeState(s: { current: string; good: string; phase: string; since: number; build: string; goodBuild: string }): void {
  const text = `current=${s.current}\ngood=${s.good}\nphase=${s.phase}\nsince=${s.since}\ncrashes=0\npin=\nbuild=${s.build}\ngood_build=${s.goodBuild}\nrequest=\nlauncher=1\n`
  fs.writeFileSync(path.join(launcherDir, 'state.t'), text)
  fs.renameSync(path.join(launcherDir, 'state.t'), path.join(launcherDir, 'state'))
}

beforeAll(async () => {
  if (!testBun()) return
  fs.mkdirSync(home, { recursive: true })
  // The service's state dir is private (daemon-service-handover.ts refuses another).
  fs.mkdirSync(launcherDir, { recursive: true, mode: 0o700 })
  fs.chmodSync(stateDir, 0o700)
  const since = Math.floor(Date.now() / 1000)
  writeState({ current: NEW, good: OLD, phase: 'probation', since, build: 'walnut-daemon-newbuild0001', goodBuild: 'walnut-daemon-oldbuild0001' })
  twin = await startDaemonTwin({ home, mockCli: FAKE, action: '--service', env: { WALNUT_DAEMON_STATE_DIR: stateDir, WALNUT_LAUNCHER_DIR: launcherDir } })
}, 60_000)

afterAll(async () => {
  await twin?.stop()
  fs.rmSync(tmp, { recursive: true, force: true })
}, 60_000)

describe.skipIf(!testBun())('the launcher\'s facts on a live link', () => {
  it('a probation that ends after hello reaches the connection (host_get) with no reconnect', async () => {
    const conn = new DaemonConnection('launcher-live-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    try {
      await conn.connectDirect(twin!.url)
      // The beat reads the state after its start: the hello, or the first change after it, says probation.
      await waitFor(() => conn.launcher?.phase === 'probation', 30_000, 'probation from the daemon')
      const instance = conn.daemonInstanceId
      const epoch = conn.connectionEpoch
      expect(fleetLauncher(conn.launcher)).toMatchObject({ phase: 'probation', good: 'build oldbuild0001' })

      writeState({ current: NEW, good: NEW, phase: 'committed', since: Math.floor(Date.now() / 1000), build: 'walnut-daemon-newbuild0001', goodBuild: 'walnut-daemon-newbuild0001' })
      // FACTS_MS (10 s) for the beat's read plus LAUNCHER_FACTS_WATCH_MS (5 s) for the watch.
      await waitFor(() => conn.launcher?.phase === 'committed', 25_000, 'committed after the state file changed')
      expect(fleetLauncher(conn.launcher)).toMatchObject({ phase: 'committed', current: 'build newbuild0001', good: 'build newbuild0001' })
      // The same link and the same daemon: no reconnect brought it.
      expect(conn.connectionEpoch).toBe(epoch)
      expect(conn.daemonInstanceId).toBe(instance)
    } finally {
      try { conn.disconnect() } catch { /* best effort */ }
    }
  }, 90_000)
})
