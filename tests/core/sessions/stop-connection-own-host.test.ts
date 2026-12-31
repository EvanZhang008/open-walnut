/**
 * Where a stop goes (session-stop.ts stopConnectionOf): a host's own session, the row naming this
 * host's key, is in no daemon pool under that name, so its stop goes over the session's own link,
 * else this host's follower link; every other host's stop reads the pool as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  here: '',
  pool: new Map<string, unknown>(),
  managers: new Map<string, unknown>(),
  self: null as unknown,
  rows: new Map<string, unknown>(),
  dial: null as null | (() => Promise<unknown>),
}))

vi.mock('../../../src/core/sessions/session-row-owner.js', async (orig) => ({ ...(await orig<object>()), thisHostKey: () => m.here }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: (h: string) => m.pool.get(h) ?? null }))
vi.mock('../../../src/providers/session-manager.js', () => ({ getRegisteredSessionManager: (sid: string) => m.managers.get(sid) }))
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => m.rows.get(sid) ?? null }))
vi.mock('../../../src/replica/self-host.js', () => ({ selfHostConnection: (h: string) => (h === m.here ? m.self : null) }))

vi.mock('../../../src/providers/local-daemon-dial.js', () => ({ getLocalDaemonConnection: () => m.dial!() }))

import { stopConnectionOf } from '../../../src/core/sessions/session-stop.js'
import { stopAcpThroughOwner } from '../../../src/core/sessions/owner-stop.js'

const conn = (name: string) => ({ name, connected: true, send: async () => ({ ok: true }) })

describe('stopConnectionOf', () => {
  beforeEach(() => {
    m.here = ''
    m.pool.clear()
    m.managers.clear()
    m.self = null
    m.rows.clear()
    m.dial = () => { throw new Error('nothing is dialed here') }
    // This host's own rows (judge 'host', its key).
    for (const sid of ['s1', 's2']) m.rows.set(sid, { claudeSessionId: sid, host: 'devbox', judge: 'host' })
  })

  it('reads the pool for another host and on the leader', async () => {
    const devbox = conn('pool devbox')
    m.pool.set('devbox', devbox)
    m.managers.set('s1', { liveConnection: conn('session link') })
    expect(await stopConnectionOf('devbox', 's1')).toBe(devbox)
    m.here = 'other'
    expect(await stopConnectionOf('devbox', 's1')).toBe(devbox)
  })

  it('takes the session\'s own link for this host\'s own session', async () => {
    m.here = 'devbox'
    const link = conn('session link')
    m.managers.set('s1', { liveConnection: link })
    m.self = conn('follower link')
    expect(await stopConnectionOf('devbox', 's1')).toBe(link)
  })

  it('finds no link on this host for a copied row naming it (a session the leader runs here)', async () => {
    m.here = 'devbox'
    m.rows.set('copied', { claudeSessionId: 'copied', host: 'devbox' })
    m.managers.set('copied', { liveConnection: conn('session link') })
    m.self = conn('follower link')
    m.pool.set('devbox', conn('pool devbox'))
    expect(await stopConnectionOf('devbox', 'copied')).toBeNull()
    expect(await stopConnectionOf('devbox', 'no-row')).toBeNull()
  })

  // 2026-12-30: right after a host's restart, a switch's stop of a session there was told "Host unavailable" for as long as it asked.
  it('opens this host\'s own link for a session of its own when nothing has since its restart', async () => {
    m.here = 'devbox'
    const own = conn('own link')
    m.dial = async () => own
    expect(await stopConnectionOf('__local__', 's1')).toBe(own)
    m.dial = async () => { throw new Error('refused') }
    expect(await stopConnectionOf('__local__', 's1')).toBeNull()
    // One that is up is taken as it is.
    m.pool.set('__local__', own)
    m.dial = () => { throw new Error('nothing is dialed here') }
    expect(await stopConnectionOf('__local__', 's1')).toBe(own)
  })

  it('opens it for a Codex or OpenCode worker of its own too, never on the leader', async () => {
    const asked: unknown[] = []
    const own = { ...conn('own link'), hasCapability: () => true, send: async (cmd: string, args: unknown) => { asked.push([cmd, args]); return { ok: true, stopped: true } } }
    const row = { claudeSessionId: 's1', acpRuntimeId: 'rt-1', engine: 'codex' } as never
    expect(await stopAcpThroughOwner(row, 'session_replaced', {}, { ephemeral: false })).toBe('unreachable')
    m.here = 'devbox'
    m.dial = async () => own
    expect(await stopAcpThroughOwner(row, 'session_replaced', {}, { ephemeral: false })).toBe('stopped')
    expect(asked).toEqual([['acpStop', { sid: 'rt-1' }]])
  })

  it('opens no link on the leader, whose own reconnect sends the stop', async () => {
    expect(await stopConnectionOf('__local__', 's1')).toBeNull()
  })

  it('falls back to the follower link, then the pool, when the session has no live link', async () => {
    m.here = 'devbox'
    m.managers.set('s1', { liveConnection: null })
    const follower = conn('follower link')
    m.self = follower
    expect(await stopConnectionOf('devbox', 's1')).toBe(follower)
    m.self = null
    expect(await stopConnectionOf('devbox', 's1')).toBeNull()
    const pooled = conn('pool devbox')
    m.pool.set('devbox', pooled)
    expect(await stopConnectionOf('devbox', 's2')).toBe(pooled)
  })
})
