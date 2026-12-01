/**
 * A host replica's outward sends for the plugins placed on it (replica/leader-sends.ts,
 * core/plugins/outward-send.ts): each send asks the leader's write permission under its send id, so
 * it goes once across a retry; while the leader is away it sends nothing and says so; the plugin's
 * own network writes (the network guard) go only inside a counted send; and with the sender not
 * installed every door behaves as before. The leader's side is the real route module on a fake
 * permit runtime, reached through the backend door's own answer function.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-replica-leader-sends'))

const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { openSendJournal, sendJournalFile } = await import('../../src/replica/send-journal.js')
/** A journal of this test's own: none of an earlier test's sends is left over in it. */
let journalSeq = 0
const freshJournal = () => openSendJournal(`${sendJournalFile()}.${process.pid}.${++journalSeq}`)
const { LeaderAway, createBackendLeaderClient } = await import('../../src/replica/backend-leader-client.js')
const outward = await import('../../src/core/plugins/outward-send.js')
const guard = await import('../../src/core/plugins/copy-network-guard.js')
const { BACKEND_LEADER_PREFIX } = await import('../../src/lib/plugin-backend-names.js')
type SendPermit = import('../../src/core/plugins/backend-leader-sends.js').SendPermit

const FROM = { hostKey: 'host-a', machineId: 'machine-a' }
const realFetch = globalThis.fetch
const leaves: string[] = []
// What leaves is recorded instead of sent: the guard wraps this when the sender is installed.
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  leaves.push(`${init?.method ?? 'GET'} ${String(input)}`)
  return new Response('{}')
}) as typeof fetch

const states = new Map<string, string>()
const reports: Array<[string, string]> = []
const permit: SendPermit = {
  trial: false,
  runtime: {
    async beginSend(_kind, opId) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      states.set(opId, 'sending')
    },
    reportSend(opId, outcome) { reports.push([opId, outcome]); states.set(opId, outcome) },
    sendStatus(opId) { return (states.get(opId) ?? 'free') as never },
  },
}

let away = false
let failReports = 0
let calls: string[] = []
const client = {
  async call(route: string, body: Record<string, unknown>) {
    calls.push(route)
    if (away) throw new LeaderAway('no link')
    if (route === 'send/report' && failReports > 0) { failReports -= 1; throw new LeaderAway('cut') }
    const a = await answerBackendLeader(FROM, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends> | null = null

function install(): void {
  replica = installReplicaLeaderSends(client, { retryMs: [0, 0], journal: freshJournal() })
}

beforeEach(() => {
  states.clear(); reports.length = 0; leaves.length = 0; calls = []; away = false; failReports = 0
  outward._forgetPlacedAccountHostsForTesting()
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'acme' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
})
afterEach(() => {
  replica?.uninstall(); replica = null
  removeRoutes(); setPluginBackendAnswers(null)
  doors.holdAccountDoorsUntilLeader(null)
  doors.closeAccountDoors(null)
})
afterAll(() => { globalThis.fetch = realFetch })

describe('the doors before and after the sender is installed', () => {
  it('the hold refuses every account kind until the sender lifts it, and the hold stays the state until then', async () => {
    doors.holdAccountDoorsUntilLeader('its plugins run here for the leader')
    expect(() => doors.assertOutwardDoor('plugin-fetch', 'acme:POST')).toThrow(/does not change your accounts yet/)
    await expect(doors.beginOutwardSend('plugin-fetch', 'x')).rejects.toThrow(/does not change your accounts yet/)
    install()
    expect(doors.replicaSendPathInstalled()).toBe(true)
    // The hold is gone: the sync door now says a send needs an id, never the hold's words.
    expect(() => doors.assertOutwardDoor('plugin-fetch', 'acme:POST')).toThrow(/counts each send under a send id/)
    expect(doors.accountDoorsGuarded()).toBe(true)
  })

  it('every account kind refuses at the sync door on such a replica; every walnut kind still goes', () => {
    install()
    for (const [kind, reach] of Object.entries(doors.DOOR_REACH)) {
      const call = () => doors.assertOutwardDoor(kind as never, 'op')
      if (reach === 'account') expect(call, kind).toThrow(/send id/)
      else expect(call, kind).not.toThrow()
    }
  })

  it('a refusal is the permit kind, so each door does what its onRefusal says', () => {
    install()
    try { doors.assertOutwardDoor('mail-send', 'k') } catch (err) {
      expect(doors.isPermitRefusal(err)).toBe(true)
      expect(doors.doorRefusalMessage(err)).toMatch(/send id/)
    }
  })

  it('with no sender installed nothing changes: the hold alone does not count, a send runs as it is', async () => {
    expect(doors.replicaSendPathInstalled()).toBe(false)
    expect(() => doors.assertOutwardDoor('plugin-fetch', 'acme:POST')).not.toThrow()
    await expect(doors.beginOutwardSend('plugin-fetch', 'x')).resolves.toBeUndefined()
    const send = vi.fn(async () => 'ok')
    await expect(outward.withOutwardSend('k', send, { pluginId: 'acme' })).resolves.toBe('ok')
    expect(send).toHaveBeenCalledOnce()
    expect(calls).toEqual([])
    expect(doors.accountDoorsClosedWhy()).toBeNull()
  })

  it('removing the sender fails closed: the hold comes back, every account kind refuses at both doors, walnut kinds still go', async () => {
    install()
    replica!.uninstall(); replica = null
    expect(doors.replicaSendPathInstalled()).toBe(false)
    expect(doors.accountDoorsGuarded()).toBe(true)
    for (const [kind, reach] of Object.entries(doors.DOOR_REACH)) {
      const call = () => doors.assertOutwardDoor(kind as never, 'op')
      if (reach === 'account') {
        expect(call, kind).toThrow(/does not change your accounts yet \(its path to the leader's write permission was removed\)/)
        await expect(doors.beginOutwardSend(kind as never, 'op'), kind).rejects.toThrow(/does not change your accounts yet/)
      } else expect(call, kind).not.toThrow()
    }
    expect(calls).toEqual([])
    // Removed again after a hold was set: still closed, and only an explicit null opens the doors.
    doors.holdAccountDoorsUntilLeader('its plugins run here for the leader')
    install(); replica!.uninstall(); replica = null
    expect(() => doors.assertOutwardDoor('mail-send', 'k')).toThrow(/its path to the leader's write permission was removed/)
    doors.holdAccountDoorsUntilLeader(null)
    expect(() => doors.assertOutwardDoor('mail-send', 'k')).not.toThrow()
  })

  it('accountDoorsClosedWhy stays null under the hold and under the sender (it picks CLI arguments)', () => {
    doors.holdAccountDoorsUntilLeader('why')
    expect(doors.accountDoorsClosedWhy()).toBeNull()
    install()
    expect(doors.accountDoorsClosedWhy()).toBeNull()
  })
})

describe('a send asks the leader and goes once', () => {
  it('begins with the leader, sends, reports sent', async () => {
    install()
    const send = vi.fn(async () => { await globalThis.fetch('https://api.example.invalid/issue', { method: 'POST' }); return 'created' })
    await expect(outward.withOutwardSend('create:t1', send, { pluginId: 'acme' })).resolves.toBe('created')
    await replica!.settled()
    expect(send).toHaveBeenCalledOnce()
    expect(calls).toEqual(['send/begin', 'send/report'])
    expect(reports).toEqual([['plugin-backend:acme:create:t1', 'sent']])
    expect(leaves).toEqual(['POST https://api.example.invalid/issue'])
  })

  it('a repeat of the same send id is not sent, and says it was counted before', async () => {
    install()
    const send = vi.fn(async () => { await globalThis.fetch('https://api.example.invalid/issue', { method: 'POST' }); return 1 })
    await outward.withOutwardSend('create:t1', send, { pluginId: 'acme' })
    await replica!.settled()
    const err = await outward.withOutwardSend('create:t1', send, { pluginId: 'acme' }).catch((e) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/sent already.*never sent again/)
    expect(doors.knownOpState(err)).toBe('sent')
    expect(send).toHaveBeenCalledOnce()
    expect(leaves).toHaveLength(1)
  })

  it('a send that failed after it left is never sent again; one a service rejected (4xx) may be tried again', async () => {
    install()
    const left = vi.fn(async () => { await globalThis.fetch('https://api.example.invalid/a', { method: 'POST' }); throw Object.assign(new Error('boom'), { statusCode: 502 }) })
    await expect(outward.withOutwardSend('k-left', left, { pluginId: 'acme' })).rejects.toThrow('boom')
    await replica!.settled()
    expect(states.get('plugin-backend:acme:k-left')).toBe('unknown')
    await expect(outward.withOutwardSend('k-left', left, { pluginId: 'acme' })).rejects.toThrow(/never sent again/)
    expect(left).toHaveBeenCalledOnce()

    let n = 0
    const rejected = vi.fn(async () => {
      n += 1
      await globalThis.fetch('https://api.example.invalid/b', { method: 'POST' })
      if (n === 1) throw Object.assign(new Error('bad request'), { statusCode: 400 })
      return 'ok'
    })
    await expect(outward.withOutwardSend('k-bad', rejected, { pluginId: 'acme' })).rejects.toThrow('bad request')
    await replica!.settled()
    expect(states.get('plugin-backend:acme:k-bad')).toBe('not-sent')
    await expect(outward.withOutwardSend('k-bad', rejected, { pluginId: 'acme' })).resolves.toBe('ok')
    expect(states.get('plugin-backend:acme:k-bad#2')).toBe('sent')
  })

  it('a send with no write leaving reports not-sent', async () => {
    install()
    await outward.withOutwardSend('k-none', async () => 'nothing', { pluginId: 'acme' })
    await replica!.settled()
    expect(reports).toEqual([['plugin-backend:acme:k-none', 'not-sent']])
  })

  it('a report the leader missed is tried again; its outcome then stands', async () => {
    install()
    failReports = 1
    await outward.withOutwardSend('k-r', async () => { await globalThis.fetch('https://api.example.invalid/c', { method: 'POST' }) }, { pluginId: 'acme' })
    await replica!.settled()
    expect(calls).toEqual(['send/begin', 'send/report', 'send/report'])
    expect(reports).toEqual([['plugin-backend:acme:k-r', 'sent']])
  })
})

describe('the plugin moved back to the leader while a send of the old machine was open', () => {
  // 2026-11-29, the sends fork: the door took a call only from the host the plugin runs on now, so a
  // report or a status read the old machine owed after a move back was refused and the op stayed open.
  it('the machine the record says it ran on may still report and read it; it may begin nothing', async () => {
    const { noteBackendHeld, backendRecordFile, _forgetBackendRecordForTesting } = await import('../../src/core/plugins/backend-record.js')
    const ask = (route: string, body: Record<string, unknown>) => answerBackendLeader(FROM, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'create:moved' })).status).toBe(200)
    // It moves back: no host holds it now.
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: () => null })
    expect(await ask('send/report', { pluginId: 'acme', opId: 'create:moved', outcome: 'sent' })).toMatchObject({ status: 403 })
    noteBackendHeld('acme', FROM.hostKey)
    try {
      expect(await ask('send/status', { pluginId: 'acme', opId: 'create:moved' })).toMatchObject({ status: 200, json: { state: 'sending' } })
      expect(await ask('send/report', { pluginId: 'acme', opId: 'create:moved', outcome: 'sent' })).toMatchObject({ status: 200 })
      expect(states.get('plugin-backend:acme:create:moved')).toBe('sent')
      expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'create:other' })).status).toBe(403)
      // Another host never may.
      const other = await answerBackendLeader({ hostKey: 'host-b', machineId: null }, 'POST', `${BACKEND_LEADER_PREFIX}send/report`, async () => ({ pluginId: 'acme', opId: 'create:moved', outcome: 'not-sent' }))
      expect(other.status).toBe(403)
    } finally {
      (await import('node:fs')).default.rmSync(backendRecordFile(), { force: true })
      _forgetBackendRecordForTesting()
    }
  })
})

describe('the leader away', () => {
  it('sends nothing and says the leader is away', async () => {
    install()
    away = true
    const send = vi.fn(async () => { await globalThis.fetch('https://api.example.invalid/d', { method: 'POST' }) })
    const err = await outward.withOutwardSend('k-away', send, { pluginId: 'acme' }).catch((e) => e as Error)
    expect((err as Error).message).toMatch(/leader is away.*nothing was sent/i)
    expect(doors.isPermitRefusal(err)).toBe(true)
    expect(send).not.toHaveBeenCalled()
    expect(leaves).toEqual([])
    // Back again: the same send id was never counted, so it goes now.
    away = false
    await expect(outward.withOutwardSend('k-away', send, { pluginId: 'acme' })).resolves.toBeUndefined()
    expect(leaves).toHaveLength(1)
  })

  it('a server on a copy of the data (its account doors closed) refuses with its own words, and nothing leaves', async () => {
    install()
    removeRoutes()
    removeRoutes = installBackendLeaderSends({ permit: async () => null })
    doors.closeAccountDoors('a copy of the data')
    const send = vi.fn(async () => 1)
    await expect(outward.withOutwardSend('k-np', send, { pluginId: 'acme' })).rejects.toThrow(/isolated test server.*never changes your real accounts/s)
    expect(send).not.toHaveBeenCalled()
  })

  it('a real leader whose counter is not there for a moment (its permit starting or stopping) says it waits, never "a test copy"', async () => {
    install()
    removeRoutes()
    removeRoutes = installBackendLeaderSends({ permit: async () => null })
    const send = vi.fn(async () => 1)
    await expect(outward.withOutwardSend('k-np2', send, { pluginId: 'acme' })).rejects.toThrow(/Waiting for Walnut.*Nothing was sent\./)
    expect(send).not.toHaveBeenCalled()
  })

  it('beginOutwardSend directly: a plugin scope names the plugin, and no scope fails closed', async () => {
    install()
    await expect(doors.beginOutwardSend('mail-send', 'k:1')).rejects.toThrow(/names none/)
    await outward.runAsPlugin('acme', () => doors.beginOutwardSend('mail-send', 'k:1'))
    expect(states.get('plugin-backend:acme:k:1')).toBe('sending')
    doors.reportOutwardSend('k:1', 'sent')
    await replica!.settled()
    expect(states.get('plugin-backend:acme:k:1')).toBe('sent')
  })
})

describe('refusals before the leader is asked', () => {
  it('a write with no send id is refused with words that say so, and the leader is not asked', async () => {
    install()
    const send = vi.fn(async () => 1)
    await expect(outward.withOutwardSend('', send, { pluginId: 'acme' })).rejects.toThrow(/no send id/)
    expect(send).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it('a send for no known plugin fails closed', async () => {
    install()
    await expect(outward.withOutwardSend('k', async () => 1)).rejects.toThrow(/no plugin named/)
    expect(calls).toEqual([])
  })
})

describe("a placed plugin's own network writes (the guard)", () => {
  it('refuses a write with no counted send and lets it through only inside one', async () => {
    install()
    const post = () => globalThis.fetch('https://api.example.invalid/e', { method: 'POST' })
    await expect(outward.runAsPlugin('acme', post)).rejects.toThrow(/wrote to an account with no send id/)
    expect(leaves).toEqual([])
    // Inside a counted send, the same write goes: only after the leader said yes.
    await outward.runAsPlugin('acme', () => outward.withOutwardSend('k-g', async () => { expect(states.get('plugin-backend:acme:k-g')).toBe('sending'); await post() }))
    expect(leaves).toEqual(['POST https://api.example.invalid/e'])
  })

  it('a leader that refused leaves the plugin\'s own write with no way out', async () => {
    install()
    away = true
    const post = () => globalThis.fetch('https://api.example.invalid/f', { method: 'POST' })
    await expect(outward.runAsPlugin('acme', () => outward.withOutwardSend('k-g2', post))).rejects.toThrow(/leader is away/)
    expect(leaves).toEqual([])
  })

  it('refuses a node:https write the same way, and leaves reads, local hosts and Walnut\'s own code alone', async () => {
    install()
    const https = (await import('node:https')).default
    expect(() => outward.runAsPlugin('acme', () => https.request({ hostname: 'api.example.invalid', method: 'PATCH', path: '/x' }))).toThrow(/no send id/)
    await outward.runAsPlugin('acme', () => globalThis.fetch('https://api.example.invalid/read'))
    await outward.runAsPlugin('acme', () => globalThis.fetch('http://127.0.0.1:9/x', { method: 'POST' }))
    // Walnut's own call, inside asWalnut, is not this door's even inside a plugin's scope.
    await outward.runAsPlugin('acme', () => outward.asWalnut(() => globalThis.fetch('https://api.example.invalid/walnut', { method: 'POST' })))
    expect(leaves).toEqual(['GET https://api.example.invalid/read', 'POST http://127.0.0.1:9/x', 'POST https://api.example.invalid/walnut'])
  })

  // 2026-11-29, review round 2 (N3): a push's list lookup, which Walnut runs for To-Do outside the
  // plugin's scope, made a list with a POST that no send counted (a built-in plugin has no frame of its
  // own to be judged by). On such a replica a write to an account outside every scope fails closed.
  // Review round 3: only to the hosts a placed plugin's accounts use. Walnut's own posts elsewhere (a
  // model service at the person's own base URL) go as before.
  it('a write to a placed plugin\'s account host outside every plugin scope is refused there; Walnut\'s own posts, reads, local hosts and asWalnut still go', async () => {
    install()
    const https = (await import('node:https')).default
    // The built-in plugins' own services, from the start.
    await expect(globalThis.fetch('https://graph.microsoft.com/v1.0/me/todo/lists', { method: 'POST' }))
      .rejects.toThrow(/A write to graph\.microsoft\.com \(POST\) was made outside any plugin's counted send: .*so nothing was sent/)
    // A host a placed plugin's own code wrote to here (a tracker's server), from then on too.
    await outward.runAsPlugin('acme', () => outward.withOutwardSend('k-learn', () => globalThis.fetch('https://graph.example.invalid/me/todo/lists', { method: 'POST' })))
    await expect(globalThis.fetch('https://graph.example.invalid/me/todo/lists', { method: 'POST' })).rejects.toThrow(/outside any plugin's counted send/)
    expect(() => https.request({ hostname: 'graph.example.invalid', method: 'DELETE', path: '/x' })).toThrow(/outside any plugin's counted send/)
    await globalThis.fetch('https://graph.example.invalid/me/todo/lists')
    await globalThis.fetch('http://127.0.0.1:9/no-scope', { method: 'POST' })
    await outward.asWalnut(() => globalThis.fetch('https://api.example.invalid/walnut-own', { method: 'POST' }))
    // Walnut's own model calls are no account write: a known service, and one at the person's own base URL.
    await globalThis.fetch('https://api.anthropic.com/v1/messages', { method: 'POST' })
    await globalThis.fetch('https://llm.example.invalid/v1/chat/completions', { method: 'POST' })
    expect(leaves).toEqual([
      'POST https://graph.example.invalid/me/todo/lists',
      'GET https://graph.example.invalid/me/todo/lists', 'POST http://127.0.0.1:9/no-scope',
      'POST https://api.example.invalid/walnut-own', 'POST https://api.anthropic.com/v1/messages',
      'POST https://llm.example.invalid/v1/chat/completions',
    ])
    // With the sender removed, nothing of this machine's own changes: the same write goes as before.
    replica?.uninstall(); replica = null
    await globalThis.fetch('https://graph.example.invalid/me/todo/lists', { method: 'POST' })
    expect(leaves.at(-1)).toBe('POST https://graph.example.invalid/me/todo/lists')
  })

  // 2026-11-29, the sends fork: a placed calendar or To-Do lost its sign-in within the hour, since a
  // token refresh is a POST and the calendar's CalDAV reads are PROPFIND and REPORT, all refused here.
  it('a read its service takes as a write goes as a read (a token refresh, a CalDAV REPORT), and a PUT is still refused', async () => {
    install()
    const { refreshAccessToken } = await import('../../src/core/oauth/desktop-oauth.js')
    const { davRequest } = await import('../../src/integrations/calendar/caldav/dav.js')
    const provider = { name: 'Acme ID', what: 'the Acme calendar', again: 'Sign in again.', scopes: ['read'], endpoints: () => ({ auth: 'https://id.example.invalid/auth', token: 'https://id.example.invalid/token' }) }
    const tokens = { access_token: 'fake-access', refresh_token: 'fake-refresh', expires_at: 0, client_id: 'c', scope: 'read', connected_at: 'x' }
    // The stand-in answers {} with no access token: the refresh fails after it left, never at the guard.
    await expect(outward.runAsPlugin('acme', () => refreshAccessToken(provider, { clientId: 'c', source: 'custom' }, tokens))).rejects.toThrow(/Acme ID sign-in failed/)
    await outward.runAsPlugin('acme', () => davRequest(null, { method: 'REPORT', url: 'https://dav.example.invalid/cal/', depth: '1', body: '<x/>' }))
    await expect(outward.runAsPlugin('acme', () => davRequest(null, { method: 'PUT', url: 'https://dav.example.invalid/cal/e.ics', body: 'x' }))).rejects.toThrow(/no send id/)
    expect(leaves).toEqual(['POST https://id.example.invalid/token', 'REPORT https://dav.example.invalid/cal/'])
    // Inside a counted send, the read counts as none of its writes; outside a plugin it is the call itself.
    const tokenRead = { method: 'POST', host: 'id.example.invalid' }
    await outward.runAsPlugin('acme', () => outward.withOutwardSend('k-read', async () => { await outward.asAccountRead(tokenRead, () => globalThis.fetch('https://id.example.invalid/token', { method: 'POST' })) }))
    await vi.waitFor(() => expect(reports).toContainEqual(['plugin-backend:acme:k-read', 'not-sent']))
    expect(outward.asAccountRead(tokenRead, () => 7)).toBe(7)
    // Still the plugin's own code: a child process in it is refused as ever.
    const cp = (await import('node:child_process')).default
    expect(() => outward.runAsPlugin('acme', () => outward.asAccountRead(tokenRead, () => cp.spawnSync('true')))).toThrow(/child process/)
  })

  // 2026-11-29, review round 2 (item 3): inside a read's scope every write passed, whatever its host
  // and method, and a timer or promise made in it kept that pass.
  it('a read passes only the method and host it named when it opened; any other write in it is refused', async () => {
    install()
    const https = (await import('node:https')).default
    const tokenRead = { method: 'post', host: 'ID.example.invalid' }
    const inRead = <T>(fn: () => T) => outward.runAsPlugin('acme', () => outward.asAccountRead(tokenRead, fn))
    await inRead(() => globalThis.fetch('https://id.example.invalid/token', { method: 'POST' }))
    // Another host, or another method to the same host: refused, with the read named.
    await expect(inRead(() => globalThis.fetch('https://graph.example.invalid/me/todo/lists', { method: 'POST' })))
      .rejects.toThrow(/acme wrote to graph\.example\.invalid inside a read of POST id\.example\.invalid: only that request goes as a read/)
    await expect(inRead(() => globalThis.fetch('https://id.example.invalid/account', { method: 'DELETE' }))).rejects.toThrow(/inside a read of POST/)
    expect(() => inRead(() => https.request({ hostname: 'graph.example.invalid', method: 'PATCH', path: '/x' }))).toThrow(/inside a read of POST/)
    // A timer the read's code leaves behind keeps only the read's own pass.
    const later = await inRead(() => new Promise<unknown>((resolve) => {
      setTimeout(() => { globalThis.fetch('https://graph.example.invalid/later', { method: 'PUT' }).then(() => resolve(null), resolve) }, 0)
    }))
    expect(String(later)).toMatch(/inside a read of POST/)
    // Reads and local hosts in it still go; the walnut scope is not narrowed.
    await inRead(() => globalThis.fetch('https://graph.example.invalid/me'))
    await inRead(() => globalThis.fetch('http://127.0.0.1:9/local', { method: 'POST' }))
    await outward.asWalnut(() => outward.asAccountRead(tokenRead, () => globalThis.fetch('https://api.example.invalid/w', { method: 'POST' })))
    expect(leaves).toEqual(['POST https://id.example.invalid/token', 'GET https://graph.example.invalid/me', 'POST http://127.0.0.1:9/local', 'POST https://api.example.invalid/w'])
  })

  it('every token renewal in the source and every CalDAV read go as a read (a new one fails here)', async () => {
    const fs = (await import('node:fs')).default
    const path = (await import('node:path')).default
    const root = path.resolve(__dirname, '../../src')
    const files: string[] = []
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p) } }
    walk(root)
    const unwrapped: string[] = []
    const renewals = /acquireTokenSilent\(|acquireTokenByRefreshToken\(|grant_type: 'refresh_token'/g
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      for (const m of text.matchAll(renewals)) {
        if (!text.slice(Math.max(0, m.index! - 240), m.index).includes('asAccountRead(')) unwrapped.push(`${path.relative(root, file)}: ${m[0]}`)
      }
    }
    expect(unwrapped).toEqual([])
    // The CalDAV read names its own method and host, so nothing else in it goes as a read.
    expect(fs.readFileSync(path.join(root, 'integrations/calendar/caldav/dav.ts'), 'utf8'))
      .toMatch(/READS\.has\(req\.method\) \? asAccountRead\(\{ method: req\.method, host: url\.hostname \}, send\)/)
  })

  // 2026-11-29, the plugin backend rehearsal: the real client's own HTTP request to the leader, made
  // while the plugin's code awaited it, was refused by the guard as the plugin's write with no send id
  // (the fakes above answer without HTTP), so no send and no task write ever reached the leader.
  it('Walnut\'s own request to the leader, which the plugin\'s code awaits, is never taken for the plugin\'s write', async () => {
    const http = (await import('node:http')).default
    const net = (await import('node:net')).default
    const door = http.createServer((req, res) => {
      let text = ''
      req.on('data', (c) => { text += String(c) })
      req.on('end', async () => {
        const a = await answerBackendLeader(FROM, req.method ?? 'POST', req.url ?? '/', async () => JSON.parse(text || '{}'))
        res.writeHead(a.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(a.json))
      })
    })
    await new Promise<void>((r) => door.listen(0, '127.0.0.1', () => r()))
    const port = (door.address() as import('node:net').AddressInfo).port
    try {
      const real = createBackendLeaderClient({ open: async () => net.connect(port, '127.0.0.1'), linked: () => true })
      replica = installReplicaLeaderSends(real, { retryMs: [0, 0], journal: freshJournal() })
      const post = () => globalThis.fetch('https://api.example.invalid/real', { method: 'POST' })
      await outward.runAsPlugin('acme', () => outward.withOutwardSend('k-real', post))
      await replica.settled()
      expect(leaves).toEqual(['POST https://api.example.invalid/real'])
      expect(reports).toEqual([['plugin-backend:acme:k-real', 'sent']])
    } finally {
      await new Promise<void>((r) => { door.closeAllConnections(); door.close(() => r()) })
    }
  })

  it('every function a placed plugin hands over runs as that plugin, awaits and timers included', async () => {
    install()
    const seen: Array<string | null> = []
    const api = {
      tool(spec: { execute: () => Promise<void> }) { void spec },
      timers: { timeout(handler: () => void) { setTimeout(handler, 0) } },
    }
    const marked = guard.markPluginCallbacks(api, 'acme')
    const done = new Promise<void>((resolve) => {
      marked.timers.timeout(async () => { await null; await new Promise((r) => setTimeout(r, 1)); seen.push(outward.currentPluginId()); resolve() })
    })
    await done
    expect(seen).toEqual(['acme'])
    expect(outward.currentPluginId()).toBeNull()
  })
})
