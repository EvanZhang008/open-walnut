/**
 * Which connection of the link a daemon answer came on, through the real host-server manager (host-server/manager.ts
 * refreshStatus stamps each answer with it) and the leader's real runner: the view keeps its last answer across a drop and
 * a reconnect, and a reconcile that fails after it starts no polls again, while the daemon may have started the server
 * again. Only an answer asked on the connection up now lets the leader's silence clock run while the link is up (review
 * round 1, finding 2). Each read of the view is a deep copy, so nothing rests on an object kept between reads (review
 * round 2, finding 2). A fake host, a fake plugin.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHostServerManager, type HostServerSettings, type ManagerDeps } from '../../../src/core/host-server/manager.js'
import type { HostFileSource } from '../../../src/core/host-server/host-file.js'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { _forgetBackendRecordForTesting, noteBackendHostAsks, noteBackendNamed } from '../../../src/core/plugins/backend-record.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS } from '../../../src/lib/plugin-backend-names.js'
import { fakeHost, type FakeHost } from '../../helpers/host-server-fake-host.js'

const SECOND = 1_000
const LEASE = INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS
let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-epoch-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

function deps(): ManagerDeps {
  const settings: HostServerSettings = { enabled: true, expose: { enabled: false, provider: null, options: {} } }
  const files: HostFileSource = {
    buildId: async () => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234' }),
    file: async (target) => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234', target, gz: Buffer.alloc(16), sha256: 'c'.repeat(64), gzSha256: 'd'.repeat(64) }),
  }
  return {
    settingsOf: async () => settings, label: async () => 'Home PC', walnutId: async () => 'wmac01', home: '/Users/me/.open-walnut',
    holdTunnelPort: async () => 5555, releaseTunnelPort: async () => {}, hostFile: files, stateFile: path.join(dir, 'host-servers.json'),
    now: Date.now, installPollMs: 1, pollMs: 5, servingSince: 0,
  }
}

/** A replica host whose link's connection is `epoch` (DaemonConnection.connectionEpoch). */
function replicaHost(): FakeHost & { connectionEpoch: number } {
  const host = fakeHost({ followerPort: () => 1 }) as FakeHost & { connectionEpoch: number }
  host.caps.add('replica-host-v1')
  host.caps.add('follower-gateway-v1')
  host.connectionEpoch = 1
  return host
}

/** When the leader runs the plugin after the look that began it (ms), looking every second for `ms`; -1: never. */
async function takesOverAt(view: () => BackendHostView | undefined, link: () => { open: true; epoch: number }, ms = 300_000): Promise<number> {
  _forgetBackendRecordForTesting()
  const home = fs.mkdtempSync(path.join(dir, 'home-'))
  // An earlier report of that machine said it asks before it starts a plugin again (the record keeps it): only the link decides here.
  noteBackendNamed('p', 'devbox', home)
  noteBackendHostAsks('devbox', true, home)
  const t = { now: Date.now() }
  const start = t.now
  const runs = new Set<string>()
  const runner = createLeaderBackendRunner({
    home, placed: async () => new Map([['p', 'devbox']]), now: () => t.now, strict: () => true, log: () => {},
    // A deep copy at every read: what a cache or a JSON round trip of the views would hand over.
    view: () => { const v = view(); return v ? JSON.parse(JSON.stringify(v)) as BackendHostView : undefined },
    settle: async (id) => { runs[runner.elsewhere(id) ? 'delete' : 'add'](id) },
    linkOf: () => link(),
  })
  for (let at = 0; at <= ms; at += SECOND) {
    t.now = start + at
    await runner.look()
    if (runs.has('p')) return at
  }
  return -1
}

describe('a daemon answer and the connection it came on, through the real manager\'s views', () => {
  it('each answer carries the connection it was asked on; one kept from before a reconnect never lets the clock run', async () => {
    const m = createHostServerManager(deps())
    const host = replicaHost()
    try {
      await m.connected(host)
      expect(m.view('devbox')).toMatchObject({ phase: 'running', daemonEpoch: 1 })
      // The server there stops; a poll on connection 1 says so.
      host.reports = false
      host.daemonState = 'retrying'
      await expect.poll(() => m.view('devbox').phase, { timeout: 5_000, interval: 5 }).toBe('error')
      expect(m.view('devbox').daemon).toMatchObject({ state: 'retrying' })
      // The link drops and comes back (connection 3), and nothing polls since: the view keeps connection 1's answer.
      host.connected = false
      host.connectionEpoch = 3
      await new Promise((r) => setTimeout(r, 30))
      expect(m.view('devbox').daemonEpoch).toBe(1)
      expect(await takesOverAt(() => m.view('devbox') as BackendHostView, () => ({ open: true, epoch: 3 }))).toBe(-1)
      // A poll on the connection up now says it again: the lease and margin from there.
      host.connected = true
      await expect.poll(() => m.view('devbox').daemonEpoch, { timeout: 5_000, interval: 5 }).toBe(3)
      expect(await takesOverAt(() => m.view('devbox') as BackendHostView, () => ({ open: true, epoch: 3 }))).toBe(LEASE)
    } finally {
      m.stop()
    }
  })
})
