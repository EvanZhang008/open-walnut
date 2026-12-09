/**
 * The server's relay for a session's servers (src/core/session-servers.ts): which
 * daemon it asks, which ids name the session, what stays out of reach, and how the
 * daemon's answers become HTTP statuses.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { log } from '../../src/logging/index.js'
import {
  listSessionServers,
  resetSessionServersCache,
  serverUrl,
  sessionProcessIds,
  stopSessionServer,
  SessionServerStopError,
} from '../../src/core/session-servers.js'
import type { SessionRecord } from '../../src/core/types.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const session = (over: Partial<SessionRecord> = {}): SessionRecord =>
  ({ claudeSessionId: 'sess-1', taskId: 't1', project: 'p', process_status: 'running', mode: 'default', ...over } as SessionRecord)

function fakeConn(reply: (cmd: string, params: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>, caps = ['ports-v1']) {
  const sent: Array<{ cmd: string; params: Record<string, unknown> }> = []
  return {
    sent,
    conn: {
      hasCapability: (c: string) => caps.includes(c),
      send: async (cmd: string, params: Record<string, unknown> = {}) => { sent.push({ cmd, params }); return { ok: true, ...(await reply(cmd, params)) } as { ok: boolean } },
    },
  }
}

const raw = (over: Record<string, unknown>) => ({
  sid: 'sess-1', port: 5173, addresses: ['127.0.0.1'], loopbackOnly: true, pid: 300, pgid: 300,
  name: 'node', command: 'node vite', ageSec: 5, via: 'env', kind: 'http', stopScope: 'group', ...over,
})

beforeEach(() => resetSessionServersCache())

describe('listSessionServers', () => {
  it('asks the session host\'s daemon and keeps only this session\'s servers', async () => {
    const { conn, sent } = fakeConn(() => ({ servers: [raw({}), raw({ sid: 'other', port: 8000 }), raw({ sid: 'rt-1', port: 9000 })] }))
    const hosts: string[] = []
    const res = await listSessionServers(session({ host: 'devbox' }), { connection: async (h) => { hosts.push(h); return conn } })
    expect(hosts).toEqual(['devbox'])
    expect(res.state).toBe('ok')
    expect(res.servers.map((s) => s.port)).toEqual([5173])
    expect(res.servers[0]!.url).toBe('http://localhost:5173/')
    expect(res.servers[0]!.title).toBeUndefined()
    // A remote host has no Walnut server pid to guard.
    expect(sent[0]).toEqual({ cmd: 'ports.list', params: { sids: ['sess-1'], guardPids: [] } })
  })

  it('passes a page title through, capped, and drops one that is not a string', async () => {
    const { conn } = fakeConn(() => ({ servers: [raw({ title: 'Acme storefront' }), raw({ port: 8000, title: 'y'.repeat(300) }), raw({ port: 8001, title: 7 })] }))
    const res = await listSessionServers(session(), { connection: async () => conn })
    expect(res.servers.map((s) => s.title?.length ?? null)).toEqual([15, 80, null])
  })

  it('on this machine it guards the server\'s own pid, and an ACP session matches its runtime id', async () => {
    const { conn, sent } = fakeConn(() => ({ servers: [raw({ sid: 'rt-1', port: 9000 }), raw({ sid: 'thread-1', port: 9001, via: 'terminal' })] }))
    const res = await listSessionServers(session({ claudeSessionId: 'thread-1', acpRuntimeId: 'rt-1' }), { connection: async () => conn, serverPid: 4321 })
    expect(res.servers.map((s) => s.port)).toEqual([9000, 9001])
    expect(sent[0]!.params).toEqual({ sids: ['rt-1', 'thread-1'], guardPids: [4321] })
  })

  // 2026-12-01 and 2026-12-02: "session servers list slow" ran past 30 an hour twice though every
  // panel poll got its answer within 1.2 s: a read held by the link, a look whose ps or lsof the
  // Mac's endpoint security agents held for seconds, or one that came back incomplete was logged
  // at warn though a good answer stood in for it. Warn is only for a poll that waited; every way a
  // read can be slow is told at info. A new kind of slow read joins `kinds`.
  describe('only a poll that waited logs "list slow"; a slow read nobody waited on is told at info', () => {
    // The threshold the test hands the code, and the held reads below are slowMs + 20 of it: both stretch
    // with the machine's load, so a poll a busy timer made late is still not "slow".
    const slowMs = loadScaled(40)
    const kinds: Array<[string, (n: number) => Record<string, unknown> | Promise<Record<string, unknown>>]> = [
      ['a read the link held', async () => { await new Promise((r) => setTimeout(r, slowMs + 20)); return {} }],
      ['a slow look, told once', () => ({ stale: true, staleWhy: 'running', slowLook: 'ps -A 5004ms failed; look 5100ms' })],
      ['an incomplete look', () => ({ stale: true, staleWhy: 'incomplete' })],
      ['a stale answer from a daemon older than staleWhy', () => ({ stale: true })],
      ['a host that failed slowly', async () => { await new Promise((r) => setTimeout(r, slowMs + 20)); throw new Error('timed out') }],
    ]
    for (const [name, reply] of kinds) {
      it(name, async () => {
        const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
        const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
        try {
          let n = 0
          let slow = false
          let open!: () => void
          const gate = new Promise<void>((r) => { open = r })
          const { conn } = fakeConn(async () => {
            if (slow) await gate
            return { servers: [raw({})], ...(slow ? await reply(n++) : {}) }
          })
          const deps = { connection: async () => conn, freshWaitMs: 5, slowListMs: slowMs }
          await listSessionServers(session(), deps)
          expect(warn).not.toHaveBeenCalled()
          // A good answer stands in: the poll does not wait, and the read is told at info.
          // The slow read is held until the poll has returned: a poll that waited on it would
          // never return. It returns the last good answer, aged.
          slow = true
          const res = await listSessionServers(session(), deps)
          expect(res.stale).toBe(true)
          open()
          await vi.waitFor(() => expect(info.mock.calls.some((c) => c[0] === 'session servers read slow')).toBe(true))
          expect(warn).not.toHaveBeenCalled()
        } finally {
          warn.mockRestore()
          info.mockRestore()
        }
      })
    }

    it('a poll with no good answer that waited on a slow read is logged at warn, with what held the read', async () => {
      const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
      const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
      try {
        const { conn } = fakeConn(async () => { await new Promise((r) => setTimeout(r, slowMs + 20)); return { servers: [], ms: 3, slowest: 'ss 3ms' } })
        await listSessionServers(session({ host: 'devbox' }), { connection: async () => conn, slowListMs: slowMs })
        expect(warn).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls[0]![0]).toBe('session servers list slow')
        expect(warn.mock.calls[0]![1]).toMatchObject({ host: 'devbox', state: 'ok', scanMs: 3, slowest: 'ss 3ms' })
        expect((warn.mock.calls[0]![1] as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(slowMs)
        // A fast answer with nothing slow is not logged at all.
        warn.mockClear()
        info.mockClear()
        resetSessionServersCache()
        const fast = fakeConn(() => ({ servers: [] }))
        await listSessionServers(session(), { connection: async () => fast.conn, slowListMs: slowMs })
        expect(warn).not.toHaveBeenCalled()
        expect(info.mock.calls.some((c) => c[0] === 'session servers read slow')).toBe(false)
      } finally {
        warn.mockRestore()
        info.mockRestore()
      }
    })
  })

  // 2026-12-02: reads of a dev host's servers took 4 to 20 s while its scan took 0.2 s: the reply
  // waited behind the link's other traffic, and every panel poll waited with it.
  it('a poll never waits on a slow read once a good answer exists: it takes that one, and the read answers the next', async () => {
    let release!: () => void
    let hold: Promise<void> | null = null
    const { conn, sent } = fakeConn(async () => { if (hold) await hold; return { servers: [raw({ ageSec: 5 })] } })
    const deps = { connection: async () => conn, freshWaitMs: 30 }
    const first = await listSessionServers(session({ host: 'devbox' }), deps)
    expect(first.stale).toBeUndefined()
    hold = new Promise<void>((r) => { release = r })
    // The read is held until both polls have returned: a poll that waited on it would never return.
    const [a, b] = await Promise.all([listSessionServers(session({ host: 'devbox' }), deps), listSessionServers(session({ host: 'devbox' }), deps)])
    expect(a.stale).toBe(true)
    expect(a.servers.map((x) => x.port)).toEqual([5173])
    expect(b.stale).toBe(true)
    // The two polls share one read.
    expect(sent).toHaveLength(2)
    hold = null
    release()
    await vi.waitFor(async () => expect((await listSessionServers(session({ host: 'devbox' }), deps)).stale).toBeUndefined())
  })

  it('without a good answer a poll waits for the read; a read that failed falls back, an offline host is said as it is', async () => {
    let release!: () => void
    const hold = new Promise<void>((r) => { release = r })
    const { conn } = fakeConn(async () => { await hold; return { servers: [raw({})] } })
    const pending = listSessionServers(session(), { connection: async () => conn, freshWaitMs: 10 })
    let settled = false
    void pending.then(() => { settled = true })
    await new Promise((r) => setTimeout(r, 60))
    expect(settled).toBe(false)
    release()
    expect((await pending).stale).toBeUndefined()
    const failing = { hasCapability: () => true, send: async () => { throw new Error('timed out') } }
    const fallback = await listSessionServers(session(), { connection: async () => failing, freshWaitMs: 10 })
    expect(fallback).toMatchObject({ state: 'ok', stale: true })
    expect((await listSessionServers(session(), { connection: async () => null, freshWaitMs: 10 })).state).toBe('offline')
  })

  // 2026-12-09: clouddev's link stalled. With no good answer at hand every poll waited out the
  // 15 s list timeout, and one waited 75 s for the link itself. Whatever holds the read (the
  // link, the daemon's reply, the scan), no poll waits past the poll wait.
  for (const [name, stuck] of [
    ['the reply never comes', (hold: Promise<void>) => ({ connection: async () => fakeConn(async () => { await hold; return { servers: [raw({})] } }).conn })],
    ['the link itself never comes up', (hold: Promise<void>) => ({ connection: async () => { await hold; return fakeConn(() => ({ servers: [raw({})] })).conn } })],
  ] as const) {
    it(`a poll never waits past the poll wait when ${name}: it answers pending, and the read answers a later poll`, async () => {
      let release!: () => void
      const hold = new Promise<void>((r) => { release = r })
      const deps = { ...stuck(hold), freshWaitMs: 10, pollWaitMs: 30 }
      const [a, b] = await Promise.all([listSessionServers(session({ host: 'devbox' }), deps), listSessionServers(session({ host: 'devbox' }), deps)])
      expect(a).toMatchObject({ state: 'error', pending: true, host: 'devbox', servers: [] })
      expect(b.pending).toBe(true)
      release()
      await vi.waitFor(async () => expect((await listSessionServers(session({ host: 'devbox' }), deps)).state).toBe('ok'))
    })
  }

  it('a poll after a Stop never waits past the poll wait for the read made after it', async () => {
    let hold: Promise<void> | null = null
    const { conn } = fakeConn(async (cmd) => {
      if (cmd === 'ports.stop') return { stopped: true, scope: 'group', signal: 'SIGTERM' }
      if (hold) await hold
      return { servers: [] }
    })
    const deps = { connection: async () => conn, freshWaitMs: 10, pollWaitMs: 30 }
    await listSessionServers(session(), deps)
    await stopSessionServer(session(), { pid: 300, port: 5173 }, deps)
    let release!: () => void
    hold = new Promise<void>((r) => { release = r })
    expect((await listSessionServers(session(), deps)).pending).toBe(true)
    release()
    // The read lands before the next test: it would leave a good answer behind.
    await vi.waitFor(async () => expect((await listSessionServers(session(), deps)).pending).toBeUndefined())
  })

  it('a Stop voids the good answer: the next poll waits for a read made after it', async () => {
    let release!: () => void
    let hold: Promise<void> | null = null
    const { conn } = fakeConn(async (cmd) => {
      if (cmd === 'ports.stop') return { stopped: true, scope: 'group', signal: 'SIGTERM' }
      if (hold) await hold
      return { servers: [] }
    })
    const deps = { connection: async () => conn, freshWaitMs: 10 }
    await listSessionServers(session(), deps)
    await stopSessionServer(session(), { pid: 300, port: 5173 }, deps)
    hold = new Promise<void>((r) => { release = r })
    const next = listSessionServers(session(), deps)
    let settled = false
    void next.then(() => { settled = true })
    await new Promise((r) => setTimeout(r, 60))
    expect(settled).toBe(false)
    release()
    expect((await next).stale).toBeUndefined()
  })

  it('says offline, unsupported or error instead of throwing', async () => {
    expect((await listSessionServers(session(), { connection: async () => null })).state).toBe('offline')
    const old = fakeConn(() => ({}), [])
    expect((await listSessionServers(session(), { connection: async () => old.conn })).state).toBe('unsupported')
    expect(old.sent).toEqual([])
    const broken = { hasCapability: () => true, send: async () => { throw new Error('socket closed') } }
    const res = await listSessionServers(session(), { connection: async () => broken })
    expect(res).toMatchObject({ state: 'error', error: 'socket closed', servers: [] })
  })

  it('an offline host and a daemon too old for the list each carry the sentence a surface shows instead', async () => {
    const away = await listSessionServers(session({ host: 'devbox' }), { connection: async () => null })
    expect(away).toMatchObject({ state: 'offline', host: 'devbox', servers: [] })
    expect(away.why).toMatch(/^devbox is not connected right now, so the servers this session started cannot be listed/)
    const old = fakeConn(() => ({}), [])
    const stale = await listSessionServers(session({ host: 'devbox' }), { connection: async () => old.conn })
    expect(stale.why).toBe('The Walnut server on devbox needs an update before it can list the servers this session started')
    // This machine is never named by its internal alias.
    const here = await listSessionServers(session(), { connection: async () => old.conn })
    expect(here.why).toContain('on this machine')
    expect(here.why).not.toContain('__local__')
  })

  it('a host that cannot read its sockets is an error, never "nothing listens"', async () => {
    const { conn } = fakeConn(() => ({ servers: [], source: 'none' }))
    const res = await listSessionServers(session(), { connection: async () => conn })
    expect(res.state).toBe('error')
    expect(res.servers).toEqual([])
  })
})

describe('stopSessionServer', () => {
  it('sends the session\'s ids, the pid and port, and the guard', async () => {
    const { conn, sent } = fakeConn(() => ({ stopped: true, scope: 'group', signal: 'SIGTERM', confirmed: true }))
    const res = await stopSessionServer(session({ claudeSessionId: 'thread-1', acpRuntimeId: 'rt-1' }), { pid: 300, port: 5173 }, { connection: async () => conn, serverPid: 4321 })
    expect(res).toEqual({ stopped: true, scope: 'group', signal: 'SIGTERM', confirmed: true })
    expect(sent[0]).toEqual({ cmd: 'ports.stop', params: { sids: ['rt-1', 'thread-1'], pid: 300, port: 5173, guardPids: [4321] } })
  })

  it('maps the daemon\'s refusals to statuses', async () => {
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ stopped: false, code: 'not_found', reason: 'gone' }, 404, 'not_found'],
      [{ stopped: false, code: 'not_stoppable', reason: 'agent group' }, 409, 'not_stoppable'],
      [{ stopped: false, code: 'signal_failed', reason: 'EPERM' }, 502, 'signal_failed'],
    ]
    for (const [reply, status, code] of cases) {
      const { conn } = fakeConn(() => reply)
      const err = await stopSessionServer(session(), { pid: 300, port: 5173 }, { connection: async () => conn }).catch((e) => e)
      expect(err).toBeInstanceOf(SessionServerStopError)
      expect([err.status, err.code]).toEqual([status, code])
    }
  })

  it('refuses a bad request before it reaches any daemon', async () => {
    let asked = false
    const connection = async () => { asked = true; return null }
    for (const req of [{ pid: 1, port: 80 }, { pid: 0, port: 80 }, { pid: -5, port: 80 }, { pid: 'x', port: 80 }, { pid: 300, port: 0 }, { pid: 300, port: 70000 }, {}]) {
      const err = await stopSessionServer(session(), req as { pid: unknown; port: unknown }, { connection }).catch((e) => e)
      expect(err.status).toBe(400)
    }
    expect(asked).toBe(false)
  })

  it('a test server\'s refusal for a session it did not start is 403', async () => {
    const conn = { hasCapability: () => true, send: async () => { throw Object.assign(new Error('inherited_session: ...'), { code: 'inherited_session' }) } }
    const err = await stopSessionServer(session(), { pid: 300, port: 5173 }, { connection: async () => conn }).catch((e) => e)
    expect([err.status, err.code]).toEqual([403, 'inherited_session'])
  })
})

describe('urls and ids', () => {
  it('opens loopback and wildcard listeners at localhost, a specific address as itself', () => {
    expect(serverUrl({ port: 80, addresses: ['0.0.0.0'], kind: 'http' })).toBe('http://localhost:80/')
    expect(serverUrl({ port: 443, addresses: ['::'], kind: 'https' })).toBe('https://localhost:443/')
    expect(serverUrl({ port: 8080, addresses: ['10.0.0.5'], kind: 'http' })).toBe('http://10.0.0.5:8080/')
    expect(serverUrl({ port: 8080, addresses: ['fe80::1'], kind: 'unknown' })).toBe('http://[fe80::1]:8080/')
  })

  it('names a native session by its id, an ACP one by runtime id first', () => {
    expect(sessionProcessIds({ claudeSessionId: 'a' })).toEqual(['a'])
    expect(sessionProcessIds({ claudeSessionId: 'thread', acpRuntimeId: 'rt' })).toEqual(['rt', 'thread'])
  })
})
