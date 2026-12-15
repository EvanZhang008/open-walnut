/**
 * A host replica reads the switch from its leader's config copy only (switch.ts configNow): with no
 * copy yet it reads off, though the experiment's registry default is on, so a host whose leader
 * stored `host_runs_sessions: false` never starts a session side in the moments after its boot.
 *
 * The one exception is the leader switch's own word: the old leader's host service gets no copy
 * (the new leader may not reach its daemon), and the spec the switch gives it says `dialLeaderDoor`
 * in its settings (host-follow.ts oldMachineHostServiceSpec). With no copy that word turns the side
 * on (and with it the routes and the door dialer, which ask the same question), with no environment
 * variable; a copy, once there, decides. The replica front hands every view's settings to it
 * (replica/leader-switch-settings.ts), and the following starts the side the moment the word comes
 * (host-switch-follow.ts followHostSwitch).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-switch-host-copy', { CLOUD_MODE: false }))

let copy: Record<string, unknown> | null = null
const copyVersions = new WeakMap<object, number>()
let copiesSeen = 0
const copyVersion = (c: object | null): number => {
  if (!c) return 0
  if (!copyVersions.has(c)) copyVersions.set(c, ++copiesSeen)
  return copyVersions.get(c)!
}
vi.mock('../../../src/core/replication/kinds/config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/replication/kinds/config.js')>()),
  readConfigCopy: async () => copy,
  // A new copy is a new version, as a round makes one (getConfig keeps what it built per version).
  configCopyVersion: () => copyVersion(copy),
}))

// The session side itself is host-boot.ts's (its own tests): here only whether the following starts it.
const side = { up: false, starts: 0 }
vi.mock('../../../src/core/session-channel/host-boot.js', () => ({
  startHostSessions: async () => { side.starts++; side.up = true; return {} },
  hostSessionsRunning: () => (side.up ? {} : null),
  stopHostSessions: async () => { side.up = false },
}))

import { _resetServerRoleForTesting, isHostReplicaProgram } from '../../../src/core/server-role.js'
import { _resetServiceWordForTesting, hostRunsSessionsAnyNow, hostSwitchNow, noteServiceSettings, onServiceWordChanged, serviceSaysDialLeaderDoor } from '../../../src/core/session-channel/switch.js'
import { oldMachineHostServiceSpec } from '../../../src/core/leader/switch/host-follow.js'
import { followLeaderSwitchSettings } from '../../../src/replica/leader-switch-settings.js'
import { followHostSwitch } from '../../../src/core/session-channel/host-switch-follow.js'

const KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY', 'WALNUT_HOST_RUNS_SESSIONS'] as const
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))

beforeAll(() => {
  for (const k of KEYS) delete process.env[k]
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = 'devbox'
  _resetServerRoleForTesting()
})
afterAll(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  _resetServerRoleForTesting()
})
beforeEach(() => { copy = null; _resetServiceWordForTesting(); side.up = false; side.starts = 0 })

describe('a host replica reads the switch from its leader\'s copy only', () => {
  it('no copy yet: off, whatever the registry default says', async () => {
    expect(isHostReplicaProgram()).toBe(true)
    expect(await hostRunsSessionsAnyNow()).toBe(false)
  })

  it('a copy with nothing stored: on by the default', async () => {
    copy = { version: 1, experimental: {} }
    expect(await hostRunsSessionsAnyNow()).toBe(true)
    copy = { version: 1 }
    expect(await hostRunsSessionsAnyNow()).toBe(true)
  })

  it('a copy that says the leader turned it off: off, unless the copy-only row names a host', async () => {
    copy = { version: 1, experimental: { host_runs_sessions: false } }
    expect(await hostRunsSessionsAnyNow()).toBe(false)
    copy = { version: 1, experimental: { host_runs_sessions: false }, hosts_run_sessions: ['devbox'] }
    expect(await hostRunsSessionsAnyNow()).toBe(true)
  })
})

/** The settings the switch gives the old machine's host service, from its real spec (`dial`: the new leader opens its door). */
async function switchSettings(dial = true): Promise<Record<string, unknown>> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-word-'))
  const dirs = { dataDir: path.join(base, 'data'), logFile: path.join(base, 'logs', 'server.log'), runDir: path.join(base, 'run') }
  const spec = await oldMachineHostServiceSpec({ home: path.join(base, 'home'), walnutId: 'feedbeef'.repeat(4), hostKey: 'devbox', port: 41_001, dirs, program: { command: '/bin/true', prefix: [] }, dialLeaderDoor: dial })
  fs.rmSync(base, { recursive: true, force: true })
  return spec.settings as Record<string, unknown>
}

describe('a host replica with no copy follows the leader switch\'s word in its own settings', () => {
  it('the spec the switch gives the old machine says it, and with no copy it turns the switch on, with no environment variable', async () => {
    expect(process.env.WALNUT_HOST_RUNS_SESSIONS).toBeUndefined()
    const settings = await switchSettings()
    expect(settings).toMatchObject({ dialLeaderDoor: true, leaderRelay: true })
    expect(await hostRunsSessionsAnyNow()).toBe(false)
    noteServiceSettings(settings)
    expect(serviceSaysDialLeaderDoor()).toBe(true)
    expect(await hostRunsSessionsAnyNow()).toBe(true)
    // Settings without the word (a manager's spec replaced the switch's): off again.
    noteServiceSettings({ ...settings, dialLeaderDoor: undefined })
    expect(await hostRunsSessionsAnyNow()).toBe(false)
    noteServiceSettings({ dialLeaderDoor: 'yes' })
    expect(await hostRunsSessionsAnyNow()).toBe(false)
  })

  it('a view with no settings at all keeps the last word (a link that dropped); only settings without it turn it off', async () => {
    let heard = 0
    const off = onServiceWordChanged(() => { heard++ })
    noteServiceSettings(await switchSettings())
    for (const none of [undefined, null, 'settings', 42, ['dialLeaderDoor']]) noteServiceSettings(none)
    expect(serviceSaysDialLeaderDoor()).toBe(true)
    expect(await hostRunsSessionsAnyNow()).toBe(true)
    expect(heard).toBe(1)
    noteServiceSettings({ expose: null })
    expect(serviceSaysDialLeaderDoor()).toBe(false)
    expect(heard).toBe(2)
    off()
  })

  it('a copy, once there, decides: one that says off stays off whatever the word', async () => {
    noteServiceSettings(await switchSettings())
    copy = { version: 1, experimental: { host_runs_sessions: false } }
    expect(await hostRunsSessionsAnyNow()).toBe(false)
    copy = { version: 1 }
    expect(await hostRunsSessionsAnyNow()).toBe(true)
  })

  it('the leader\'s per-host start decision never reads it', async () => {
    noteServiceSettings(await switchSettings())
    expect((await hostSwitchNow())('devbox')).toBe(false)
  })

  it('listeners hear each change once, never a view that says the same again', async () => {
    let heard = 0
    const off = onServiceWordChanged(() => { heard++ })
    const settings = await switchSettings()
    noteServiceSettings(settings)
    noteServiceSettings(settings)
    noteServiceSettings({})
    off()
    noteServiceSettings(settings)
    expect(heard).toBe(2)
  })

  it('the replica front hands every view\'s settings to it (replica/leader-switch-settings.ts)', async () => {
    const link = { view: () => null, openStream: async () => { throw new Error('not here') }, linkState: () => 'following' as const }
    const words = followLeaderSwitchSettings({ env: { label: 'devbox' }, link: link as never })
    words.onView(await switchSettings())
    expect(serviceSaysDialLeaderDoor()).toBe(true)
    words.onView({ expose: null })
    expect(serviceSaysDialLeaderDoor()).toBe(false)
    await words.stop()
    const front = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/replica/front.ts'), 'utf8')
    expect(front).toMatch(/link\.on\('view', \(view\) => \{[^]*?switchSettings\.onView\(settings\)/)
  })
})

describe('the session side starts the moment the word comes (host-switch-follow.ts followHostSwitch)', () => {
  let stateDir = ''
  beforeEach(() => { stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-word-state-')) })
  afterEach(() => { fs.rmSync(stateDir, { recursive: true, force: true }) })

  it('no copy and no word: not started; the switch\'s word in a later view starts it, with no restart', async () => {
    const stop = await followHostSwitch({ walnutId: 'feedbeef'.repeat(4), hostKey: 'devbox', stateDir })
    expect(side.starts).toBe(0)
    noteServiceSettings(await switchSettings())
    await vi.waitFor(() => expect(side.starts).toBe(1))
    // Up once: a view that says it again starts nothing more.
    noteServiceSettings({})
    noteServiceSettings(await switchSettings())
    await new Promise((r) => setTimeout(r, 20))
    expect(side.starts).toBe(1)
    await stop()
    expect(side.up).toBe(false)
  })

  it('the word heard before the following looks (a restart where the view came first): started at once', async () => {
    noteServiceSettings(await switchSettings())
    const stop = await followHostSwitch({ walnutId: 'feedbeef'.repeat(4), hostKey: 'devbox', stateDir })
    expect(side.starts).toBe(1)
    await stop()
  })

  it('a word withdrawn (the new leader\'s door closed) leaves the side off at the next start, though this host ran sessions before', async () => {
    const walnutId = 'feedbeef'.repeat(4)
    // This host ran sessions once (its fact log): with a copy that is what keeps the side on.
    fs.mkdirSync(path.join(stateDir, 'session-channel'), { recursive: true })
    fs.writeFileSync(path.join(stateDir, 'session-channel', `facts-${walnutId}.ndjson`), '')
    // The switch did not tell this service to dial (its door closed): no copy here, so the word alone decides.
    expect(await switchSettings(false)).not.toHaveProperty('dialLeaderDoor')
    noteServiceSettings(await switchSettings(false))
    const stop = await followHostSwitch({ walnutId, hostKey: 'devbox', stateDir })
    await new Promise((r) => setTimeout(r, 20))
    expect(side.starts).toBe(0)
    await stop()
    // A host with a copy that says off keeps the side its fact log says it ran, as before.
    copy = { version: 1, experimental: { host_runs_sessions: false } }
    const again = await followHostSwitch({ walnutId, hostKey: 'devbox', stateDir })
    expect(side.starts).toBe(1)
    await again()
  })
})
