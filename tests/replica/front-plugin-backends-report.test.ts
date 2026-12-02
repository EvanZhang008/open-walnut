/**
 * The report a host replica's front gives its leader (server.status) carries `pluginBackends` only
 * while the replica runs plugin backends for it (capability plugin-backends) and names some:
 * otherwise the report is what it was (src/replica/front.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startReplicaFront, type ReplicaFront } from '../../src/replica/front.js'
import { createLinkEvents } from '../../src/core/link/link.js'
import type { FollowerLink } from '../../src/core/link/follower-link.js'
import type { FollowerView } from '../../src/host-server/daemon-link.js'
import type { DeviceCopy } from '../../src/host-server/device-copy.js'

const fronts: ReplicaFront[] = []
const dirs: string[] = []

function fakeLink(): FollowerLink {
  const events = createLinkEvents()
  const view = {
    walnutId: 'w-acme', home: '/acme', epoch: 1, holder: 'primary', backup: false,
    primaryConnected: true, primaryHeardAgoMs: 0, takeoverMs: 30_000, quietMs: 30_000, drainablePending: 0,
    bridge: { connected: false, companion: null }, settings: { pluginBackends: ['jira'] },
  } as unknown as FollowerView
  return {
    peer: { host: 'marina', walnutId: 'w-acme' },
    state: () => 'up', heard: () => 0,
    request: async () => ({ ok: false }),
    on: (event, cb) => events.on(event, cb),
    openStream: () => Promise.reject(new Error('no leader stream in this test')),
    start: () => {}, stop: () => {},
    view: () => ({ view, at: Date.now() }),
    linkState: () => 'following', lastError: () => null, report: () => {},
    capabilities: () => ['replica-ops-v1'],
  } as unknown as FollowerLink
}

function front(pluginBackends?: () => Record<string, unknown> | null, installedPlugins?: () => string[] | null): ReplicaFront {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-pb-'))
  dirs.push(dir)
  const f = startReplicaFront({
    env: { publicPort: 0, daemonDir: dir, leaderHome: '/acme', walnutId: 'w-acme', followerToken: 'tok-acme', label: 'marina' },
    devices: { hash: () => '' } as unknown as DeviceCopy,
    acceptFromLeader: (stream) => { stream.destroy() },
    link: fakeLink(),
    ...(pluginBackends ? { pluginBackends } : {}),
    ...(installedPlugins ? { installedPlugins } : {}),
  })
  fronts.push(f)
  return f
}

afterEach(async () => {
  for (const f of fronts.splice(0)) await f.stop()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('the replica report and plugin backends', () => {
  it('has no such field without the capability, or while none is named', () => {
    expect('pluginBackends' in front().status()).toBe(false)
    expect('pluginBackends' in front(() => null).status()).toBe(false)
  })

  // A leader with no leader switch places a built-in plugin only on a machine that says its Walnut stops it at the lease (an older build does not).
  it('says that it stops a leased built-in plugin at its lease whenever it runs plugin backends, and says nothing of it otherwise', () => {
    expect(front().status().pluginBackendsLeasesBuiltins).toBeUndefined()
    expect(front(() => null).status().pluginBackendsLeasesBuiltins).toBe(true)
    expect(front(() => ({ jira: { state: 'live' } })).status().pluginBackendsLeasesBuiltins).toBe(true)
  })

  // Review round 1, finding 3: a plugin whose handover never overlaps goes only to a machine that asks before it starts one again.
  it('says that it asks the leader before it starts a plugin again whenever it runs plugin backends, and says nothing of it otherwise', () => {
    expect(front().status().pluginBackendsAsksPlacement).toBeUndefined()
    expect(front(() => null).status().pluginBackendsAsksPlacement).toBe(true)
  })

  it('says per named plugin whether it runs here', () => {
    const report = { jira: { state: 'live' }, calendar: { state: 'not-loaded', why: 'no settings for it in the handed-over home' } }
    expect(front(() => report).status().pluginBackends).toEqual(report)
  })

  // Which installed plugins' code is here: sent only while the leader asks, so an older leader's report and a
  // replica nobody asked are byte for byte what they were; an empty list is an answer (none held), null is not.
  it('says which installed plugins\' code it holds only when it has the list, and an empty list is an answer', () => {
    expect('installedPlugins' in front().status()).toBe(false)
    expect('installedPlugins' in front(undefined, () => null).status()).toBe(false)
    expect(front(undefined, () => ['acme-relay']).status().installedPlugins).toEqual(['acme-relay'])
    expect(front(undefined, () => []).status().installedPlugins).toEqual([])
  })
})
