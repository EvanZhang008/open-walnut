/**
 * A start addressed to the leading machine's own host row (leader/switch/own-host-row.ts) runs on this machine as a start with
 * no host: the same as `__local__`. Nothing keeps the row's name on the new session, because every reader that finds the
 * session's daemon by name (the pool is keyed `__local__` for this machine) would find none. Tested against the REAL
 * handleStart with send() stubbed (nothing spawns), and against the manager a start with no host makes.
 *
 * With the experiment off the row is an ordinary host and the start keeps its name and its ssh target.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-start-own-row'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionManager } from '../../src/providers/session-manager.js'
import { getConnectedDaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { MockDaemon } from '../helpers/mock-daemon.js'
import { OWN_ROW_ON, asMachine } from '../helpers/own-row-machine.js'

const runner = sessionRunner as unknown as { handleStart(data: Record<string, unknown>): Promise<void> }
const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid', user: 'alice' }, devbox: { hostname: 'dev.invalid', user: 'bob' } }
let sendCalls: unknown[][] = []

beforeEach(async () => {
  sendCalls = []
  vi.spyOn(ClaudeCodeSession.prototype, 'send').mockImplementation(function (...args: unknown[]) { sendCalls.push(args) } as never)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const [sessionDb, sessionTracker] = await Promise.all([import('../../src/core/session-db.js'), import('../../src/core/session-tracker.js')])
  sessionDb.closeDb()
  sessionTracker._resetSessionTrackerForTesting()
  await updateConfig({ hosts: HOSTS, ...OWN_ROW_ON } as never)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** send()'s host and ssh target arguments of the one spawn. */
const spawnPlace = () => ({ host: sendCalls[0]![6], sshTarget: sendCalls[0]![7] })
const start = (host: string) => runner.handleStart({ taskId: '', message: 'hello', cwd: '/repo/walnut', project: 'proj', host })

describe('a start addressed to the own row', () => {
  it('runs here: no host and no ssh target reach the spawn', async () => {
    await asMachine('machine-b', () => start('cloud-box'))
    expect(sendCalls).toHaveLength(1)
    expect(spawnPlace().host || undefined).toBeUndefined()
    expect(spawnPlace().sshTarget).toBeUndefined()
  })

  it('any other row, the row on the other machine, and the row with the experiment off keep the host and its ssh target', async () => {
    await asMachine('machine-b', () => start('devbox'))
    expect(spawnPlace().host).toBe('devbox')
    expect(spawnPlace().sshTarget).toBeTruthy()
    sendCalls = []
    await asMachine('machine-a', () => start('cloud-box'))
    expect(spawnPlace().host).toBe('cloud-box')
    sendCalls = []
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    await asMachine('machine-b', () => start('cloud-box'))
    expect(spawnPlace().host).toBe('cloud-box')
    expect(spawnPlace().sshTarget).toBeTruthy()
  })
})

describe('the manager a start with no host makes', () => {
  it('is this machine\'s own (not a remote one), and the pool answers a lookup by `__local__`', async () => {
    const daemon = new MockDaemon()
    await daemon.start()
    try {
      const mgr = createSessionManager('sid-own-row-start', undefined, undefined, undefined, undefined, `ws://127.0.0.1:${daemon.port}`) as unknown as {
        host: string | null; isRemote: boolean; outputFile: string | null; ensureConnected(): Promise<unknown>
      }
      expect(mgr.host).toBeNull()
      expect(mgr.isRemote).toBe(false)
      await mgr.ensureConnected()
      const conn = getConnectedDaemonConnection('__local__')
      expect(conn).not.toBeNull()
    } finally {
      setPooledConnectionForTest('__local__', null)
      await daemon.stop()
    }
  })
})
