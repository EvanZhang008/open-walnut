/**
 * host_daemon_update (src/core/hosts/host-daemon-update.ts): a task's session asks under
 * the same grant rules as host_exec (the grant, its letter, a closed host), the person at
 * this computer needs none, and a host of a kind that updates another way says so.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-daemon-update-unit'))

const gate = vi.hoisted(() => ({
  grant: null as null | { status: number; code: string },
  /** The grant's state when it is read again after the dial: null = still live. */
  recheck: null as null | { status: number; code: string },
  rechecked: [] as Array<{ taskId: string; host: string; grantId: string }>,
  asked: [] as Array<{ host: string; preview: string | null }>,
  dialed: [] as string[],
  kind: 'net' as string,
  requests: 0,
  hints: [] as Array<string | null | undefined>,
  /** The gate the update was handed, and what the grant reads like when the updater asks it later. */
  handed: null as null | (() => void),
  /** What the asker said, as the connection was handed it. */
  said: null as null | { overBusy?: boolean },
  later: null as null | { status: number; code: string },
}))

vi.mock('../../../src/core/hosts/host-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/hosts/host-exec.js')>()
  return {
    ...real,
    callerOf: async () => ({ sid: 's1', taskId: 'task-1', taskTitle: 'Ship it', host: 'devbox' }),
    targetHost: async (raw: string, _caller: unknown, sameHostHint?: string | null) => { gate.hints.push(sameHostHint); return raw },
    hostName: async (host: string) => host,
  }
})
// host-exec.js re-exports this module, so its mock must not import host-exec.js (a cycle that never settles).
vi.mock('../../../src/core/hosts/host-exec-grant.js', () => ({
  grantFor: async (_c: unknown, host: string, preview: string | null) => {
    gate.asked.push({ host, preview })
    if (gate.grant) throw Object.assign(new Error('This task may not use it yet: a letter asks the user'), gate.grant)
    return 'g-1'
  },
  isOwnHost: async () => true,
  assertStillGranted: async (taskId: string, host: string, grantId: string) => {
    gate.rechecked.push({ taskId, host, grantId })
    if (gate.recheck) throw Object.assign(new Error('This task\'s grant was revoked while this call waited; nothing ran there.'), gate.recheck)
    return grantId
  },
  grantRefusal: () => (gate.later ? Object.assign(new Error('This task\'s grant was revoked while this call waited; nothing ran there.'), gate.later) : null),
}))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: { 'studio-mac': { transport: 'net' }, devbox: {} } }) }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async (host: string) => {
    gate.dialed.push(host)
    return {
      linkKind: gate.kind,
      requestDaemonUpdate: (g?: () => void, said?: { overBusy?: boolean }) => {
        if (gate.kind !== 'net' && gate.kind !== 'ssh') return null
        gate.requests += 1
        gate.handed = g ?? null
        gate.said = said ?? null
        return Promise.resolve({ phase: 'running', host, running: 'walnut-daemon-a', expected: 'walnut-daemon-b', message: 'uploading', at: 1 })
      },
    }
  },
}))

import { requestHostDaemonUpdate } from '../../../src/core/hosts/host-daemon-update.js'

beforeEach(() => {
  gate.grant = null
  gate.recheck = null
  gate.rechecked = []
  gate.asked = []
  gate.dialed = []
  gate.kind = 'net'
  gate.requests = 0
  gate.hints = []
  gate.handed = null
  gate.said = null
  gate.later = null
})

describe('host_daemon_update', () => {
  it('a session with the grant starts the update on a host network machine', async () => {
    expect(await requestHostDaemonUpdate('studio-mac', 's1')).toMatchObject({ host: 'studio-mac', phase: 'running', expected: 'walnut-daemon-b' })
    expect(gate.asked).toEqual([{ host: 'studio-mac', preview: expect.stringContaining('Walnut update (to this server') }])
    expect(gate.requests).toBe(1)
    expect(gate.rechecked).toEqual([{ taskId: 'task-1', host: 'studio-mac', grantId: 'g-1' }])
  })

  it('a session updates its own host as it does another, under the same grant', async () => {
    expect(await requestHostDaemonUpdate('devbox', 's1')).toMatchObject({ host: 'devbox', phase: 'running' })
    expect(gate.hints).toEqual([null])
    expect(gate.asked.map((a) => a.host)).toEqual(['devbox'])
  })

  it('only a caller that says so may name its own host; an unknown one is refused either way', async () => {
    const { targetHost } = await import('../../../src/core/hosts/host-exec-target.js')
    const caller = { sid: 's1', taskId: 'task-1', taskTitle: 'Ship it', host: 'devbox' }
    await expect(targetHost('devbox', caller)).rejects.toMatchObject({ code: 'same_host' })
    expect(await targetHost('devbox', caller, null)).toBe('devbox')
    expect(await targetHost('studio-mac', caller, null)).toBe('studio-mac')
    await expect(targetHost('nowhere', caller, null)).rejects.toMatchObject({ code: 'unknown_host' })
  })

  it('the update is handed a gate that refuses once the grant is gone; the user\'s own ask has none', async () => {
    await requestHostDaemonUpdate('studio-mac', 's1')
    expect(gate.handed).toBeTypeOf('function')
    expect(() => gate.handed!()).not.toThrow()
    gate.later = { status: 403, code: 'exec_grant_revoked' }
    expect(() => gate.handed!()).toThrow(/was revoked while this call waited/)
    await requestHostDaemonUpdate('studio-mac', undefined)
    expect(gate.handed).toBeNull()
  })

  it('a grant revoked while Walnut dials the host starts no update', async () => {
    gate.recheck = { status: 403, code: 'exec_grant_revoked' }
    await expect(requestHostDaemonUpdate('studio-mac', 's1')).rejects.toMatchObject({ code: 'exec_grant_revoked' })
    expect(gate.dialed).toEqual(['studio-mac'])
    expect(gate.requests).toBe(0)
  })

  it('a session without the grant asks the user and changes nothing', async () => {
    gate.grant = { status: 403, code: 'exec_grant_required' }
    await expect(requestHostDaemonUpdate('studio-mac', 's1')).rejects.toMatchObject({ status: 403, code: 'exec_grant_required' })
    gate.grant = { status: 403, code: 'exec_host_closed' }
    await expect(requestHostDaemonUpdate('studio-mac', 's1')).rejects.toMatchObject({ code: 'exec_host_closed' })
    expect(gate.dialed).toEqual([])
    expect(gate.requests).toBe(0)
  })

  it('the person at this computer needs no grant, only a host Walnut knows', async () => {
    expect(await requestHostDaemonUpdate('studio-mac', undefined)).toMatchObject({ phase: 'running' })
    expect(gate.asked).toEqual([])
    await expect(requestHostDaemonUpdate('nowhere', undefined)).rejects.toMatchObject({ status: 404, code: 'unknown_host' })
  })

  it('an SSH host is asked the same way, and the answer names the builds and the kind', async () => {
    gate.kind = 'ssh'
    expect(await requestHostDaemonUpdate('devbox', 's1')).toMatchObject({ host: 'devbox', kind: 'ssh', phase: 'running', running: 'walnut-daemon-a', expected: 'walnut-daemon-b' })
    expect(gate.requests).toBe(1)
    expect(gate.handed).toBeTypeOf('function')
  })

  it('over_busy reaches the connection on either path, and the grant\'s letter says it goes over the work', async () => {
    for (const kind of ['net', 'ssh']) {
      gate.kind = kind
      gate.asked = []
      await requestHostDaemonUpdate('devbox', 's1', { overBusy: true })
      expect(gate.said, kind).toEqual({ overBusy: true })
      expect(gate.asked[0]?.preview, kind).toContain('over the work in progress there')
      await requestHostDaemonUpdate('devbox', 's1')
      expect(gate.said, kind).toEqual({})
      expect(gate.asked[1]?.preview, kind).not.toContain('over the work')
    }
  })

  it('a host that updates another way says so', async () => {
    gate.kind = 'local'
    await expect(requestHostDaemonUpdate('devbox', undefined)).rejects.toMatchObject({ status: 409, code: 'updates_itself', message: expect.stringContaining('restart Walnut') })
    gate.kind = 'cloud-tunnel'
    await expect(requestHostDaemonUpdate('devbox', undefined)).rejects.toMatchObject({ code: 'updates_itself', message: expect.stringContaining('companion') })
  })
})
