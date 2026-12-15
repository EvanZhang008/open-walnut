/**
 * A push round whose copy nothing changed builds nothing and sends nothing
 * (src/core/host-slice.ts buildChangedHostSlice answers null; DaemonConnection.pushHostSlice).
 *
 * 2026-12-14, the Mac: every round built every connected host's copy whole and compared its hash
 * with the one the daemon held, ~95% of them the same. Now the build says "unchanged" first: the
 * link sends nothing, and keeps every mark of the copy it sent (its hash, its sessions, its pace).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const build = vi.hoisted(() => ({ changed: vi.fn() }))
vi.mock('../../src/core/host-slice.js', () => ({
  ensureHostSliceSync: () => {},
  hostSliceJson: (slice: unknown) => JSON.stringify(slice),
  buildHostSlice: async () => { throw new Error('a push round builds through buildChangedHostSlice') },
  buildChangedHostSlice: build.changed,
}))
vi.mock('../../src/core/hosts/same-daemon-record.js', () => ({
  recordedSameDaemon: async () => [], rememberSameDaemon: async () => {}, forgetSameDaemon: async () => {},
  targetIdentityOf: async () => null, configuredIdentityOf: async () => null,
}))
vi.mock('../../src/core/offline-handover.js', () => ({ runOfflineHandover: async () => {} }))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'

const copy = { v: 1, home: '/home', host: 'devbox', sessions: [{ sid: 'sid-a' }], tasks: [{ id: 't' }], requests: [], boards: [], boardOf: {}, hash: 'h1', asOf: 1 }

function connected(host: string): { conn: DaemonConnection; send: ReturnType<typeof vi.fn> } {
  const conn = new DaemonConnection(host, { hostname: host })
  const c = conn as unknown as Record<string, unknown>
  c._capabilities = ['offline-host-v1']
  c._connected = true
  const send = vi.fn(async () => ({ ok: true, changed: true }))
  ;(conn as unknown as { send: unknown }).send = send
  return { conn, send }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
}

/** What the link keeps of the copy it sent. */
const marks = (conn: DaemonConnection) => {
  const c = conn as unknown as Record<string, unknown>
  return {
    hash: c.lastHostSlicePushHash, sids: [...(c.hostSliceSids as Set<string>)], sentAt: c.hostSliceSentAt, sentBytes: c.hostSliceSentBytes,
    builtAt: c.hostSliceBuiltAt, paceTimer: c.hostSlicePaceTimer, keys: c.sliceKeysHeld,
  }
}

describe('a push round with nothing changed', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); build.changed.mockReset() })
  afterEach(() => { vi.useRealTimers() })

  for (const host of ['devbox', '__local__']) {
    it(`${host}: sends nothing and keeps every mark of the copy sent, asking with the held hash`, async () => {
      const { conn, send } = connected(host)
      build.changed.mockResolvedValueOnce(copy)
      conn.pushHostSlice()
      await settle()
      expect(send.mock.calls.filter((c) => c[0] === 'host.slice')).toHaveLength(1)
      expect(build.changed.mock.calls[0]![1]).toBeNull()
      const before = marks(conn)
      expect(before.hash).toBe('h1')

      await vi.advanceTimersByTimeAsync(5_000)
      build.changed.mockResolvedValue(null)
      conn.pushHostSliceOnChange()
      await settle()
      conn.pushHostSlice()
      await settle()
      expect(build.changed).toHaveBeenCalledTimes(3)
      expect(build.changed.mock.calls[1]![1], 'asks with the hash the daemon holds').toBe('h1')
      expect(send.mock.calls.filter((c) => c[0] === 'host.slice'), 'no copy sent').toHaveLength(1)
      expect(marks(conn)).toEqual(before)
    })
  }
})
