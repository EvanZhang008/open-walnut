/**
 * The launch mode of a host replica's own sessions comes from its own disk.
 *
 * 2026-12-16 review: the spawn on a host replica read the engine settings as '__local__', which the
 * replica's link refuses at once (other_hosts_need_mac), so every spawn with no named mode lost the
 * host's permissions.defaultMode. Its follower link is no fix either: it answers the engine's config
 * dir as not found (no session's cwd), which reads as "no setting". So the replica reads its own
 * disk (core/local-file-reads.ts), and any read through the daemon link here fails the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

const role = vi.hoisted(() => ({ replica: true, daemonReads: 0 }))
vi.mock('../../src/constants.js', () => createMockConstants('walnut-launch-mode-replica'))
vi.mock('../../src/core/server-role.js', async (orig) => ({
  ...(await orig<object>()),
  isHostReplica: () => role.replica,
  isHostReplicaProgram: () => role.replica,
}))
vi.mock('../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class {
    constructor(readonly host: string) {}
    async readFileBytes(): Promise<never> { role.daemonReads++; throw new Error('other_hosts_need_mac') }
    async stat(): Promise<never> { role.daemonReads++; throw new Error('other_hosts_need_mac') }
  },
}))

// This machine's version probe that never comes back; what it found earlier stays known.
vi.mock('../../src/core/hosts/local-readiness.js', async (orig) => ({
  ...(await orig<object>()),
  refreshLocalClaude: () => new Promise(() => {}),
  getLocalClaude: () => ({ claude: { version: '2.1.330' } }),
}))

import { knownAutoLimit, resolveClaudeLaunchMode } from '../../src/providers/claude-launch-mode.js'

let dir = ''
const configBefore = process.env.CLAUDE_CONFIG_DIR
const keyBefore = process.env.WALNUT_HOST_KEY
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wlm-'))
  process.env.CLAUDE_CONFIG_DIR = dir
  process.env.WALNUT_HOST_KEY = 'devbox'
  role.replica = true
  role.daemonReads = 0
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  if (configBefore === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = configBefore
  if (keyBefore === undefined) delete process.env.WALNUT_HOST_KEY
  else process.env.WALNUT_HOST_KEY = keyBefore
})

describe('resolveClaudeLaunchMode on a host replica', () => {
  it.each([[undefined], ['__local__'], ['devbox']])('this machine (%s): the host\'s own settings name the mode, read from its disk', async (host) => {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }))
    expect(await resolveClaudeLaunchMode(host, '/srv/fixture/repo')).toEqual({ mode: 'plan', source: 'settings' })
    expect(role.daemonReads).toBe(0)
  })

  it('an Auto the settings name never waits on the version probe; its limit comes from what is known', async () => {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }))
    expect(await resolveClaudeLaunchMode('devbox', '/srv/fixture/repo', undefined)).toEqual({ mode: 'auto', source: 'settings' })
    expect(await knownAutoLimit('devbox', undefined)).toMatchObject({ reason: 'cli_too_old', version: '2.1.330' })
    expect(await knownAutoLimit('devbox', 'gpt-6.2-sol')).toMatchObject({ reason: 'other_model' })
  })

  it('another host is still read through its link', async () => {
    expect((await resolveClaudeLaunchMode('otherbox', '/srv/fixture/repo')).mode).toBe('default')
    expect(role.daemonReads).toBeGreaterThan(0)
  })

  it('on a leader, this machine is read through its own process manager as before', async () => {
    role.replica = false
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }))
    expect((await resolveClaudeLaunchMode(undefined, '/srv/fixture/repo')).mode).toBe('default')
    expect(role.daemonReads).toBeGreaterThan(0)
  })
})
