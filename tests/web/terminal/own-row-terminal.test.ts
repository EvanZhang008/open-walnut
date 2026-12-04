/**
 * A session whose recorded host is the leading machine's own row (leader/switch/own-host-row.ts: after a switch the new
 * leader's config keeps `hosts.<its host_key>` for the switch back) opens its terminal on this machine, as a `__local__`
 * session does: no ssh target is built for the row (terminal-route.ts), no remote dtach is looked for, and the dtach socket
 * is the local one, so the terminal lifecycle (probe, reattach, end) reads the same place the spawn made it. With the
 * experiment off the row is an ordinary host and the terminal goes over ssh as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { SessionRecord } from '../../../src/core/types.js'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-own-row-terminal'))
vi.mock('../../../src/lib/pty.js', () => ({ loadPty: vi.fn() }))
vi.mock('../../../src/web/terminal/dtach-provision.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/terminal/dtach-provision.js')>()),
  localDtachPath: vi.fn(),
  remoteDtachPath: vi.fn(),
  resolveLocalDtach: vi.fn(),
  resolveRemoteDtach: vi.fn(),
}))
vi.mock('../../../src/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/config-manager.js')>()),
  getConfig: vi.fn(),
}))

import { resolveSpawnForSession } from '../../../src/web/terminal/spawn.js'
import { probeTerminalMode } from '../../../src/web/terminal/dtach-check.js'
import { loadPty } from '../../../src/lib/pty.js'
import { localDtachPath, remoteDtachPath, resolveLocalDtach, resolveRemoteDtach } from '../../../src/web/terminal/dtach-provision.js'
import { getConfig } from '../../../src/core/config-manager.js'

const LOCAL_DTACH = '/opt/fake/bin/walnut-dtach'
const REMOTE_DTACH = '/home/u/.local/bin/walnut-dtach'
const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid', user: 'alice' }, devbox: { hostname: 'dev.invalid', user: 'alice' } }
const ptySpawn = vi.fn(() => ({ fake: 'pty' }))
const mocked = {
  loadPty: loadPty as unknown as Mock,
  getConfig: getConfig as unknown as Mock,
  localDtachPath: localDtachPath as unknown as Mock,
  remoteDtachPath: remoteDtachPath as unknown as Mock,
  resolveLocalDtach: resolveLocalDtach as unknown as Mock,
  resolveRemoteDtach: resolveRemoteDtach as unknown as Mock,
}

const PROJ = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'walnut-own-row-proj-'))
afterAll(() => fs.rmSync(PROJ, { recursive: true, force: true }))
const record = (host?: string): SessionRecord =>
  ({ claudeSessionId: '7b370f7c-c1bd-4961-b7cf-2a69d34d5854', cwd: PROJ, ...(host ? { host } : {}) }) as unknown as SessionRecord

function config(extra: Record<string, unknown>) { mocked.getConfig.mockResolvedValue({ hosts: HOSTS, ...extra }) }

beforeEach(() => {
  ptySpawn.mockClear()
  mocked.loadPty.mockReset().mockResolvedValue({ spawn: ptySpawn })
  mocked.localDtachPath.mockReset().mockResolvedValue(LOCAL_DTACH)
  mocked.remoteDtachPath.mockReset().mockResolvedValue(REMOTE_DTACH)
  mocked.resolveLocalDtach.mockReset().mockResolvedValue({ kind: 'ok', path: LOCAL_DTACH, source: 'walnut' })
  mocked.resolveRemoteDtach.mockReset().mockResolvedValue({ kind: 'ok', path: REMOTE_DTACH, source: 'walnut', os: 'linux' })
  config(OWN_ROW_ON)
})

describe('a terminal of a session recorded on the own row', () => {
  it('persistent: local dtach on this machine, no ssh, no remote dtach, and the spawn names no remote host', async () => {
    const r = await asMachine('machine-b', () => resolveSpawnForSession(record('cloud-box'), 80, 24))
    expect(ptySpawn).toHaveBeenCalledTimes(1)
    expect((ptySpawn.mock.calls[0] as unknown[])[0]).toBe(LOCAL_DTACH)
    expect(mocked.remoteDtachPath).not.toHaveBeenCalled()
    expect(r.host).toBeUndefined()
  })

  it('plain (no dtach): this machine\'s login shell, not ssh', async () => {
    const r = await asMachine('machine-b', () => resolveSpawnForSession(record('cloud-box'), 80, 24, { persistent: false }))
    expect((ptySpawn.mock.calls[0] as unknown[])[0]).not.toBe('ssh')
    expect(r.host).toBeUndefined()
  })

  it('the dtach probe asks this machine, never the row over ssh', async () => {
    const d = await asMachine('machine-b', () => probeTerminalMode(record('cloud-box'), { fresh: true }))
    expect(mocked.resolveLocalDtach).toHaveBeenCalledTimes(1)
    expect(mocked.resolveRemoteDtach).not.toHaveBeenCalled()
    expect(d.ok).toBe(true)
  })

  it('any other row, the same row on another machine, and the same row with the experiment off all go over ssh as before', async () => {
    await asMachine('machine-b', () => resolveSpawnForSession(record('devbox'), 80, 24))
    await asMachine('machine-a', () => resolveSpawnForSession(record('cloud-box'), 80, 24))
    config({ ...OWN_ROW_ON, experimental: { switchable_leader: false } })
    await asMachine('machine-b', () => resolveSpawnForSession(record('cloud-box'), 80, 24))
    expect(ptySpawn.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['ssh', 'ssh', 'ssh'])
    expect(mocked.remoteDtachPath).toHaveBeenCalledTimes(3)
    await asMachine('machine-b', () => probeTerminalMode(record('devbox')))
    expect(mocked.resolveRemoteDtach).toHaveBeenCalledWith('devbox', expect.anything())
  })
})
