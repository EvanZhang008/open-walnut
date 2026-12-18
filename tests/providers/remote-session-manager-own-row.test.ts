/**
 * What is pinned for a session on the leading machine's own row (hosts/own-host-row.ts), as of this commit.
 *
 * A session never keeps the row's name. A start addressed to the row (task-launch-plan.ts, handleStart), a resume, a
 * reinitialize and an attach of a record on it all run on this machine's own daemon: they pass no host, so their manager is
 * `__local__`'s (tests/providers/start-own-row.test.ts, tests/core/sessions/launch-plan-own-row.test.ts). The reason is
 * the pool: it holds this machine's daemon under `__local__` only, so a reader that asks it by the row's name
 * (`getConnectedDaemonConnection('cloud-box')`) finds nothing, and about 86 readers ask by a session's host name.
 *
 * What stays true below the start paths: a manager someone does make for the row's name still asks `link(<row>)`, which
 * answers the own row with `__local__` (tests/core/hosts/link-dial-gate.test.ts), so it reaches this machine's daemon.
 */
import { describe, expect, it, vi } from 'vitest'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { getConnectedDaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'

describe('a session manager made for the own row', () => {
  it('a manager made for the row\'s name directly still asks link() for the row, which answers with this machine\'s daemon', async () => {
    const mgr = new RemoteSessionManager('sid-own-row', 'cloud-box', { hostname: 'cloud-box.invalid' })
    expect(mgr.host).toBe('cloud-box')
    expect(mgr.isRemote).toBe(true)
    const link = vi.fn(async () => ({ connected: true, hostKey: '__local__' }))
    vi.doMock('../../src/core/hosts/link.js', () => ({ link }))
    vi.resetModules()
    const { RemoteSessionManager: Fresh } = await import('../../src/providers/remote-session-manager.js')
    const fresh = new Fresh('sid-own-row-2', 'cloud-box', { hostname: 'cloud-box.invalid' })
    await (fresh as unknown as { ensureConnected(): Promise<unknown> }).ensureConnected()
    expect(link.mock.calls).toEqual([['cloud-box', { waitOutSwap: false }]])
    vi.doUnmock('../../src/core/hosts/link.js')
  })

  it('the pool holds this machine\'s daemon under `__local__` only: a lookup by the row\'s name finds none', () => {
    const conn = { connected: true, host: '__local__' } as never
    setPooledConnectionForTest('__local__', conn)
    try {
      expect(getConnectedDaemonConnection('__local__')).toBe(conn)
      expect(getConnectedDaemonConnection('cloud-box')).toBeNull()
    } finally { setPooledConnectionForTest('__local__', null) }
  })
})
