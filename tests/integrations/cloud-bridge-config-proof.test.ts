/**
 * The Mac's side of companion ownership (src/integrations/cloud-bridge-config.ts):
 * it proves it is the Mac a companion from before owners were recorded belongs
 * to, with the first `bridge-local` token only its own daemon ever held.
 *
 *  - every mint (and the DELETE of a lost cache) carries that proof;
 *  - once per start, a cache hit offers it on its own (POST .../adopt);
 *  - the console relay asks for it too (machineProofHeaders);
 *  - a refusal by the companion's ownership rules (403/409) ends the attempt:
 *    no DELETE and re-mint loop, the code and sentence kept for the host card,
 *    and nothing ever says "Another Mac" unless the companion did.
 *
 * A fake companion on loopback records every request; only the git remote read
 * (where the pairing lives) is pointed at it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-bridge-proof'))

const remote = vi.hoisted(() => ({ domain: '', token: 'mac-own-companion-token' }))
vi.mock('../../src/integrations/git-sync.js', async (orig) => {
  const creds = () => (remote.domain ? { domain: remote.domain, token: remote.token, secure: false } : null)
  return {
    ...(await orig<typeof import('../../src/integrations/git-sync.js')>()),
    getCloudRemoteCredentials: creds,
    getCloudRemoteCredentialsAsync: async () => creds(),
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import {
  getBridgeConfigForHost, adoptionsSettledForTesting, machineProofHeaders, machineTokenRefusal, resetMachineTokenStateForTest, TOKEN_CACHE_HEALTH_KEY,
} from '../../src/integrations/cloud-bridge-config.js'
import { findNotification } from '../../src/core/notifications/store.js'
import { MACHINE_PROOF_HEADER } from '../../src/core/machine-credentials.js'

type Seen = { method: string; url: string; proof?: string; auth?: string }
/** What the fake companion answers, per request; the default is a plain success. */
const box = {
  seen: [] as Seen[],
  answer: (_s: Seen, _body: Record<string, unknown>): { status: number; body: Record<string, unknown> } | null => null,
  minted: 0,
  /** How long the companion takes to answer a request (default at once): answers out of the order asked. */
  delay: (_s: Seen, _body: Record<string, unknown>): number => 0,
}
const companion = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', proof: req.headers[MACHINE_PROOF_HEADER] as string | undefined, auth: req.headers.authorization }
    box.seen.push(s)
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    const custom = box.answer(s, body)
    const send = (status: number, b: Record<string, unknown>) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b))
    setTimeout(() => {
      if (custom) return send(custom.status, custom.body)
      if (s.method === 'POST' && s.url === '/api/devices') return send(201, { name: body.name, token: `minted-${++box.minted}`, createdAt: 'now' })
      if (s.method === 'POST' && s.url.endsWith('/adopt')) return send(200, { ok: true, outcome: 'adopted' })
      if (s.method === 'DELETE') return send(200, { ok: true })
      send(404, {})
    }, box.delay(s, body))
  })
})

const cacheFile = () => path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json')
async function writeCache(cache: Record<string, string>): Promise<void> {
  await fs.mkdir(path.dirname(cacheFile()), { recursive: true })
  await fs.writeFile(cacheFile(), JSON.stringify(cache))
}

beforeAll(async () => {
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', () => r()))
  remote.domain = `127.0.0.1:${(companion.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((r) => companion.close(() => r()))
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
beforeEach(async () => {
  box.seen = []
  box.answer = () => null
  box.delay = () => 0
  await fs.rm(cacheFile(), { force: true })
  resetMachineTokenStateForTest()
})

describe('the Mac proves it owns its companion', () => {
  it('a failed token mint leaves the daemon configuration unchanged until a retry succeeds', async () => {
    box.answer = () => ({ status: 503, body: { error: 'Temporarily unavailable' } })
    await expect(getBridgeConfigForHost('devbox')).rejects.toThrow('Bridge credential unavailable')
    box.answer = () => null
    expect(await getBridgeConfigForHost('devbox')).toMatchObject({ enabled: true })
  })

  it('a new host\'s mint carries the bridge-local proof; a cache hit offers adoption once per start', async () => {
    await writeCache({ 'bridge-local': 'the-local-token' })
    expect(await machineProofHeaders()).toEqual({ [MACHINE_PROOF_HEADER]: 'the-local-token' })
    const devbox = await getBridgeConfigForHost('devbox')
    expect(devbox).toMatchObject({ enabled: true, token: expect.stringMatching(/^minted-/) })
    for (let i = 0; i < 3; i++) expect(await getBridgeConfigForHost('__local__')).toMatchObject({ enabled: true, token: 'the-local-token' })
    await adoptionsSettledForTesting()
    expect(box.seen.map((s) => `${s.method} ${s.url} proof=${s.proof ?? '-'}`)).toEqual([
      'POST /api/devices proof=the-local-token',
      'POST /api/devices/bridge-local/adopt proof=the-local-token',
    ])
    expect(box.seen.every((s) => s.auth === `Bearer ${remote.token}`)).toBe(true)
  })

  it('a lost cache: POST, "already exists", DELETE, POST, with no proof to send (the companion knows its owner)', async () => {
    let first = true
    box.answer = (s) => (s.method === 'POST' && first ? ((first = false), { status: 400, body: { error: 'Device "bridge-local" already exists' } }) : null)
    expect(await machineProofHeaders()).toEqual({})
    expect(await getBridgeConfigForHost('__local__')).toMatchObject({ enabled: true, token: expect.stringMatching(/^minted-/) })
    expect(box.seen.map((s) => `${s.method} ${s.url} proof=${s.proof ?? '-'}`)).toEqual([
      'POST /api/devices proof=-',
      'DELETE /api/devices/bridge-local proof=-',
      'POST /api/devices proof=-',
    ])
    expect(machineTokenRefusal('__local__')).toBeUndefined()
  })

  it('a refusal ends the attempt and is kept with the companion\'s own words: no DELETE, no second POST', async () => {
    for (const refusal of [
      { status: 409, body: { code: 'other_mac_connected', error: 'Another Mac is connected to this cloud companion. Disconnect it there first.' } },
      { status: 409, body: { code: 'not_companion_owner', error: 'Only the Mac this cloud companion belongs to can connect computers to it.' } },
      { status: 403, body: { code: 'phone_cannot_mint', error: 'Only the Mac this cloud companion belongs to can connect computers to it.' } },
    ]) {
      box.seen = []
      box.answer = () => refusal
      await expect(getBridgeConfigForHost('devbox')).rejects.toThrow('Bridge credential unavailable')
      expect(box.seen.map((s) => s.method)).toEqual(['POST'])
      expect(machineTokenRefusal('devbox')).toEqual({ status: refusal.status, code: refusal.body.code, error: refusal.body.error })
    }
    // The next mint that works clears it.
    box.answer = () => null
    expect(await getBridgeConfigForHost('devbox')).toMatchObject({ enabled: true })
    expect(machineTokenRefusal('devbox')).toBeUndefined()
  })

  it('a lost cache the companion will not let this Mac replace: the DELETE\'s refusal is the answer', async () => {
    box.answer = (s) => (s.method === 'POST'
      ? { status: 400, body: { error: 'Device "bridge-local" already exists' } }
      : { status: 409, body: { code: 'not_companion_owner', error: 'Only the Mac this cloud companion belongs to can connect computers to it.' } })
    await expect(getBridgeConfigForHost('__local__')).rejects.toThrow('Bridge credential unavailable')
    expect(box.seen.map((s) => s.method)).toEqual(['POST', 'DELETE'])
    expect(machineTokenRefusal('__local__')).toMatchObject({ status: 409, code: 'not_companion_owner' })
  })

  it('an adoption the companion refuses changes nothing, and is not sent again this start', async () => {
    await writeCache({ 'bridge-local': 'the-local-token' })
    box.answer = (s) => (s.url.endsWith('/adopt') ? { status: 409, body: { code: 'other_mac_connected', error: 'x' } } : null)
    expect(await getBridgeConfigForHost('__local__')).toMatchObject({ enabled: true, token: 'the-local-token' })
    expect(await getBridgeConfigForHost('__local__')).toMatchObject({ enabled: true, token: 'the-local-token' })
    await adoptionsSettledForTesting()
    expect(box.seen.filter((s) => s.url.endsWith('/adopt'))).toHaveLength(1)
  })

  it('without the write permission (leader switch doors) no device is created, revoked or adopted, and the re-mint window is not spent', async () => {
    const doors = await import('../../src/core/leader/switch/doors.js')
    const asked: string[] = []
    let open = false
    doors.setOutwardDoorChecker((kind, opId) => {
      asked.push(`${kind} ${opId}`)
      if (!open) throw Object.assign(new Error('not the leader'), { name: 'PermitNotHeld' })
    }, () => open)
    try {
      await expect(getBridgeConfigForHost('devbox')).rejects.toThrow('Bridge credential unavailable')
      await writeCache({ 'bridge-local': 'the-local-token' })
      expect(await getBridgeConfigForHost('__local__')).toMatchObject({ enabled: true, token: 'the-local-token' })
      await adoptionsSettledForTesting()
      expect(box.seen).toEqual([])
      expect(asked).toEqual(['companion-upload bridge-token:bridge-devbox', 'companion-upload bridge-adopt:bridge-local'])
      // The permission arrives: the same calls mint and offer, once each.
      open = true
      expect(await getBridgeConfigForHost('devbox')).toMatchObject({ enabled: true, token: expect.stringMatching(/^minted-/) })
      expect(await getBridgeConfigForHost('__local__')).toMatchObject({ enabled: true, token: 'the-local-token' })
      await adoptionsSettledForTesting()
      expect(box.seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /api/devices', 'POST /api/devices/bridge-local/adopt'])
    } finally {
      doors.setOutwardDoorChecker(null)
    }
  })
})

describe('the token cache keeps every host\'s token', () => {
  it('the mints of several hosts at once (a server that just got the write permission), answered out of order: each token is kept, none minted again', async () => {
    // The first asked is answered last: before, its write of the cache it read at the start dropped the others.
    const slow: Record<string, number> = { 'bridge-machine-h': 300, 'bridge-machine-b': 150, 'bridge-machine-a': 0 }
    box.delay = (s, body) => (s.method === 'POST' && s.url === '/api/devices' ? slow[String(body.name)] ?? 0 : 0)
    const hosts = ['machine-h', 'machine-b', 'machine-a']
    const got = await Promise.all(hosts.map((h) => getBridgeConfigForHost(h)))
    const cache = JSON.parse(await fs.readFile(cacheFile(), 'utf8')) as Record<string, string>
    for (const [i, h] of hosts.entries()) expect(cache[`bridge-${h}`]).toBe((got[i] as { token?: string }).token)
    // The next push of each finds its token: no second mint, and so no DELETE of a token a host dials with.
    box.seen = []
    for (const h of hosts) await getBridgeConfigForHost(h)
    expect(box.seen.filter((s) => s.url === '/api/devices' || s.method === 'DELETE')).toEqual([])
  })

  it('eight hosts answered at the same moment: their writes meet at the lock, and every token is kept', async () => {
    const hosts = Array.from({ length: 8 }, (_, i) => `box-${i}`)
    box.delay = () => 0
    const got = await Promise.all(hosts.map((h) => getBridgeConfigForHost(h)))
    const cache = JSON.parse(await fs.readFile(cacheFile(), 'utf8')) as Record<string, string>
    expect(Object.keys(cache).sort()).toEqual(hosts.map((h) => `bridge-${h}`).sort())
    for (const [i, h] of hosts.entries()) expect(cache[`bridge-${h}`]).toBe((got[i] as { token?: string }).token)
  })

  it('a cache an older Walnut left cut short or damaged heals with no hand: removed, its host minted again, and the next push finds the new token', async () => {
    for (const damaged of ['{"bridge-machine-h": "tok', '[]']) {
      await fs.mkdir(path.dirname(cacheFile()), { recursive: true })
      await fs.writeFile(cacheFile(), damaged)
      const got = await getBridgeConfigForHost('machine-h')
      expect(got).toMatchObject({ enabled: true, token: expect.stringMatching(/^minted-/) })
      expect(JSON.parse(await fs.readFile(cacheFile(), 'utf8'))).toEqual({ 'bridge-machine-h': (got as { token?: string }).token })
      // No copy of the old tokens is left where the credential rules do not look.
      expect((await fs.readdir(path.dirname(cacheFile()))).filter((n) => n !== 'bridge-tokens.json' && !n.endsWith('.lock'))).toEqual([])
      box.seen = []
      expect(await getBridgeConfigForHost('machine-h')).toMatchObject({ token: (got as { token?: string }).token })
      expect(box.seen.filter((s) => s.url === '/api/devices' || s.method === 'DELETE')).toEqual([])
    }
  })

  it('a read of the cache that fails for a passing reason (EMFILE) is never taken for an empty or damaged cache: no token dropped, no live one revoked', async () => {
    await writeCache({ 'bridge-machine-a': 'tok-a', 'bridge-machine-b': 'tok-b' })
    // The n-th read of the cache file fails with EMFILE, once.
    const failRead = (n: number) => {
      const real = fs.readFile.bind(fs)
      let seen = 0
      const spy = vi.spyOn(fs, 'readFile').mockImplementation((async (p: unknown, ...rest: unknown[]) => {
        if (String(p) === cacheFile() && ++seen === n) {
          spy.mockRestore()
          throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
        }
        return (real as (...a: unknown[]) => Promise<unknown>)(p, ...rest)
      }) as typeof fs.readFile)
      return spy
    }
    // Inside the write's lock (a mint of machine-z): nothing is written, a and b stay.
    failRead(2)
    expect(await getBridgeConfigForHost('machine-z')).toMatchObject({ enabled: true, token: expect.stringMatching(/^minted-/) })
    vi.restoreAllMocks()
    expect(JSON.parse(await fs.readFile(cacheFile(), 'utf8'))).toMatchObject({ 'bridge-machine-a': 'tok-a', 'bridge-machine-b': 'tok-b' })
    // The first read of a push (machine-a): no mint, so no DELETE of a's live credential; the next push finds it.
    box.seen = []
    failRead(1)
    await expect(getBridgeConfigForHost('machine-a')).rejects.toThrow('Bridge credential unavailable')
    vi.restoreAllMocks()
    expect(await getBridgeConfigForHost('machine-a')).toMatchObject({ token: 'tok-a' })
    expect(box.seen.filter((s) => s.url === '/api/devices' || s.method === 'DELETE')).toEqual([])
    // A passing failure raises nothing in Walnut Health: the next push already tried again.
    expect(await findNotification(TOKEN_CACHE_HEALTH_KEY)).toBeFalsy()
  })

  it('a cache that cannot be read for a lasting cause (a folder in its place) is a Walnut Health condition, recovered by the next read that works', async () => {
    await fs.rm(cacheFile(), { force: true })
    await fs.mkdir(cacheFile(), { recursive: true })
    box.seen = []
    await expect(getBridgeConfigForHost('machine-a')).rejects.toThrow('Bridge credential unavailable')
    expect(box.seen.filter((s) => s.url === '/api/devices' || s.method === 'DELETE')).toEqual([])
    await vi.waitFor(async () => expect(await findNotification(TOKEN_CACHE_HEALTH_KEY)).toMatchObject({
      kind: 'operation-error', title: 'Hosts cannot get their bridge tokens', body: expect.stringContaining('EISDIR'),
    }), { timeout: 5_000 })
    expect((await findNotification(TOKEN_CACHE_HEALTH_KEY))?.resolved).toBeFalsy()
    // The person removes the folder: the next push mints, keeps the token, and the condition is recovered.
    await fs.rm(cacheFile(), { recursive: true, force: true })
    expect(await getBridgeConfigForHost('machine-a')).toMatchObject({ token: expect.stringMatching(/^minted-/) })
    await vi.waitFor(async () => expect((await findNotification(TOKEN_CACHE_HEALTH_KEY))?.resolved).toBeTruthy(), { timeout: 5_000 })
    expect(JSON.parse(await fs.readFile(cacheFile(), 'utf8'))).toHaveProperty('bridge-machine-a')
  })

  it('every write of the cache goes through its one queue (a read-modify-write of the file as it is now)', async () => {
    const src = await fs.readFile(path.join(process.cwd(), 'src/integrations/cloud-bridge-config.ts'), 'utf8')
    const body = src.slice(src.indexOf('function updateTokenCache('), src.indexOf('\n}\n', src.indexOf('function updateTokenCache(')))
    // Writes of files in this module: only inside updateTokenCache (its whole write and its set-aside).
    const WRITE = /\bfs\.(writeFile|rename|appendFile|rm|unlink|copyFile)\(|\bwrite(Json|Text)File\(|\bupdateJsonFile\(/g
    expect([...src.matchAll(WRITE)].length).toBe([...body.matchAll(WRITE)].length)
    expect([...body.matchAll(WRITE)].length).toBeGreaterThan(0)
    expect(src).not.toMatch(/writeTokenCache/)
  })
})
