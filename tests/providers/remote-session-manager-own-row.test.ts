/**
 * What is pinned for a session recorded on the leading machine's own row (leader/switch/own-host-row.ts), as of this commit.
 *
 * Its RemoteSessionManager is registered under the ROW's name (`host` is `cloud-box`, the output sentinel `remote://cloud-box/<sid>`,
 * `isRemote` true): the constructor takes the name the start gave. Its connection is this machine's own daemon, because
 * `ensureConnected` asks `link(<row>)` each time and link() answers the own row with `__local__` (tests/core/hosts/link-dial-gate.test.ts).
 * The pool, though, holds that connection under `__local__` only: a reader that asks the pool by the session's host name
 * (`getConnectedDaemonConnection('cloud-box')`) finds nothing. A new start addressed to the row therefore keeps the row's name on
 * its record; the switch itself moves the rows that exist at the switch to the local one (session-hosts.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { getConnectedDaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'

describe('a session manager made for the own row', () => {
  it('is registered under the row\'s name, and asks link() for the row, which answers with this machine\'s daemon', async () => {
    const mgr = new RemoteSessionManager('sid-own-row', 'cloud-box', { hostname: 'cloud-box.invalid' })
    expect(mgr.host).toBe('cloud-box')
    expect(mgr.isRemote).toBe(true)
    const link = vi.fn(async () => ({ connected: true, hostKey: '__local__' }))
    vi.doMock('../../src/core/hosts/link.js', () => ({ link }))
    vi.resetModules()
    const { RemoteSessionManager: Fresh } = await import('../../src/providers/remote-session-manager.js')
    const fresh = new Fresh('sid-own-row-2', 'cloud-box', { hostname: 'cloud-box.invalid' })
    await (fresh as unknown as { ensureConnected(): Promise<unknown> }).ensureConnected()
    expect(link.mock.calls).toEqual([['cloud-box']])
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
