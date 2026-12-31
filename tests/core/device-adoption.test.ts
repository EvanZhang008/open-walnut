/**
 * Device adoption (src/core/device-adoption.ts): copying another box's pairing
 * hash into this registry, and revoking it by hash.
 *
 * The rules pinned here: the same hash twice changes nothing; a taken name gets
 * a suffix and the existing record is never touched; a phone cannot adopt; a
 * revoke by hash removes exactly that pairing and is heard like any revoke; one
 * that arrives before the copy it is meant for keeps that copy out.
 * auth.json lives in the mocked WALNUT_HOME, written fresh for every case.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-device-adoption'))

import { WALNUT_HOME } from '../../src/constants.js'
import {
  createDevice, getInstanceId, listDevices, onCredentialsRevoked, verifyDeviceToken, _resetDeviceAuthForTesting,
} from '../../src/core/device-auth.js'
import { withAuthLock } from '../../src/core/device-store.js'
import { AdoptionError, adoptDeviceRecord, revokeAdopted, revokeAdoptedByHash } from '../../src/core/device-adoption.js'

const sha = (t: string) => crypto.createHash('sha256').update(t, 'utf-8').digest('hex')
const tok = () => crypto.randomBytes(16).toString('hex')
const authFile = () => path.join(WALNUT_HOME, 'auth.json')
type Rec = Record<string, unknown>
const records = async () => (JSON.parse(await fs.readFile(authFile(), 'utf-8')) as { devices: Rec[]; instanceId?: string }).devices
const raw = async () => fs.readFile(authFile(), 'utf-8')

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetDeviceAuthForTesting()
})

/** The write that replaces auth.json fails, and no other: the auth lock is taken with a rename too. */
function authWritesFail(): { tried: () => number; restore: () => void } {
  const real = fs.rename.bind(fs)
  let tried = 0
  const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to) !== authFile()) return real(from, to)
    tried++
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  })
  return { tried: () => tried, restore: () => spy.mockRestore() }
}

async function seed(devices: Rec[]): Promise<void> {
  await fs.writeFile(authFile(), JSON.stringify({ devices }), { mode: 0o600 })
}

describe('adoptDeviceRecord', () => {
  it('a free name: a new record with the source\'s id, platform and report, marked adoptedFrom; the token now verifies here', async () => {
    const token = tok()
    const out = await adoptDeviceRecord({
      name: 'test-iphone', tokenHash: sha(token), id: 'd0123456789abcdef', platform: 'ios',
      info: { model: 'iPhone17,1', os: 'iOS 26.1', appVersion: '1.0 (84)', reportedAt: '2026-09-30T08:00:00.000Z', extra: 'dropped' },
      adoptedFrom: 'cloud',
    })
    expect(out).toEqual({ name: 'test-iphone', adopted: true })
    const [r] = await records()
    expect(r).toEqual({
      name: 'test-iphone', id: 'd0123456789abcdef', tokenHash: sha(token), createdAt: expect.any(String), platform: 'ios',
      info: { model: 'iPhone17,1', os: 'iOS 26.1', appVersion: '1.0 (84)', reportedAt: '2026-09-30T08:00:00.000Z' },
      adoptedFrom: 'cloud',
    })
    expect(r).not.toHaveProperty('kind')
    expect(await verifyDeviceToken(token)).toEqual({ name: 'test-iphone' })
    expect((await listDevices())[0]).toMatchObject({ name: 'test-iphone', adoptedFrom: 'cloud' })
  })

  it('the same hash again is a no-op: same answer, file untouched', async () => {
    const token = tok()
    await adoptDeviceRecord({ name: 'test-iphone', tokenHash: sha(token), adoptedFrom: 'primary' })
    const before = await raw()
    // Even under another requested name: the pairing is already here.
    expect(await adoptDeviceRecord({ name: 'renamed', tokenHash: sha(token), adoptedFrom: 'primary' })).toEqual({ name: 'test-iphone', adopted: false })
    expect(await raw()).toBe(before)
  })

  it('a name taken by another pairing: the copy gets name-2, name-3; the original keeps its hash and id', async () => {
    const original = { name: 'test-iphone', id: 'd00000000000000a1', tokenHash: sha(tok()), createdAt: '2026-09-01T00:00:00.000Z', platform: 'ios' }
    await seed([original, { name: 'test-iphone-2', id: 'd00000000000000a2', tokenHash: sha(tok()), createdAt: '2026-09-01T00:00:00.000Z' }])
    const h3 = sha(tok())
    expect(await adoptDeviceRecord({ name: 'test-iphone', tokenHash: h3, adoptedFrom: 'cloud' })).toEqual({ name: 'test-iphone-3', adopted: true })
    const all = await records()
    expect(all.find((d) => d.name === 'test-iphone')).toEqual(original)
    expect(all.find((d) => d.name === 'test-iphone-3')).toMatchObject({ tokenHash: h3, adoptedFrom: 'cloud' })
    expect(all).toHaveLength(3)
  })

  it('a suffix never breaks the 64-char name rule', async () => {
    const long = `a${'b'.repeat(63)}`
    await seed([{ name: long, id: 'd00000000000000a1', tokenHash: sha(tok()), createdAt: '2026-09-01T00:00:00.000Z' }])
    const out = await adoptDeviceRecord({ name: long, tokenHash: sha(tok()), adoptedFrom: 'cloud' })
    expect(out.name).toBe(`a${'b'.repeat(61)}-2`)
    expect(out.name).toHaveLength(64)
  })

  it('an id another record here already uses (as its own or as an owner) is replaced by a fresh one', async () => {
    await seed([
      { name: 'mac-primary', id: 'd00000000000000a1', tokenHash: sha(tok()), createdAt: '2026-09-01T00:00:00.000Z' },
      { name: 'bridge-local', id: 'd00000000000000b2', tokenHash: sha(tok()), createdAt: '2026-09-01T00:00:00.000Z', kind: 'machine', ownerId: 'd00000000000000c3' },
    ])
    for (const id of ['d00000000000000a1', 'd00000000000000c3', 'not-an-id']) {
      const hash = sha(tok())
      await adoptDeviceRecord({ name: `copy-${id.slice(-2)}`, tokenHash: hash, id, adoptedFrom: 'cloud' })
      const r = (await records()).find((d) => d.tokenHash === hash)!
      expect(r.id, id).not.toBe(id)
      expect(r.id).toMatch(/^d[0-9a-f]{16}$/)
    }
  })

  it('a phone without a recorded platform stays a phone here (its report says so)', async () => {
    await adoptDeviceRecord({ name: 'old-phone', tokenHash: sha(tok()), info: { model: 'iPhone15,2', os: 'iOS 18.0' }, adoptedFrom: 'cloud' })
    expect((await records())[0].platform).toBe('ios')
  })

  it('refuses a malformed hash or name, and never writes', async () => {
    for (const tokenHash of ['', 'ABC', 'A'.repeat(64), 'g'.repeat(64), sha('x').slice(1), 42, null]) {
      await expect(adoptDeviceRecord({ name: 'ok-name', tokenHash, adoptedFrom: 'cloud' })).rejects.toBeInstanceOf(AdoptionError)
    }
    for (const name of ['', 'has space', 'alice (2)', '-leading-dash', 'x'.repeat(65), 7]) {
      await expect(adoptDeviceRecord({ name, tokenHash: sha(tok()), adoptedFrom: 'cloud' })).rejects.toThrow(/Invalid device name/)
    }
    // A console-<machine> name is the old leader's console's alone (device-store.ts): never adopted from elsewhere.
    await expect(adoptDeviceRecord({ name: 'console-machine-a', tokenHash: sha(tok()), adoptedFrom: 'cloud' })).rejects.toThrow(/kept for the old leader's console/)
    await expect(fs.access(authFile())).rejects.toThrow()
  })

  it('a phone may not adopt (phone_cannot_pair), nor an API key (api_key_cannot_pair); the Mac\'s token may', async () => {
    const phoneTok = tok()
    const macTok = tok()
    await seed([
      { name: 'my-phone', id: 'd00000000000000c3', tokenHash: sha(phoneTok), createdAt: '2026-09-01T00:00:00.000Z', platform: 'ios' },
      { name: 'mac-primary', id: 'd00000000000000a1', tokenHash: sha(macTok), createdAt: '2026-09-01T00:00:00.000Z' },
    ])
    await expect(adoptDeviceRecord({ name: 'laundered', tokenHash: sha(tok()), adoptedFrom: 'primary' }, { by: { token: phoneTok } }))
      .rejects.toMatchObject({ status: 403, code: 'phone_cannot_pair' })
    expect(await adoptDeviceRecord({ name: 'via-mac', tokenHash: sha(tok()), adoptedFrom: 'primary' }, { by: { token: macTok } })).toMatchObject({ adopted: true })
    // An API key is no device (any paired device may mint one): adopting is pairing, so it may not.
    await expect(adoptDeviceRecord({ name: 'via-key', tokenHash: sha(tok()), adoptedFrom: 'primary' }, { by: { apiKey: 'script' } }))
      .rejects.toMatchObject({ status: 403, code: 'api_key_cannot_pair' })
    expect((await records()).map((d) => d.name).sort()).toEqual(['mac-primary', 'my-phone', 'via-mac'])
  })

  it('concurrent adoptions of one hash leave exactly one record', async () => {
    const hash = sha(tok())
    const outs = await Promise.all(Array.from({ length: 5 }, () => adoptDeviceRecord({ name: 'racer', tokenHash: hash, adoptedFrom: 'cloud' })))
    expect(outs.filter((o) => o.adopted)).toHaveLength(1)
    expect(outs.every((o) => o.name === 'racer')).toBe(true)
    expect(await records()).toHaveLength(1)
  })
})

describe('revokeAdoptedByHash', () => {
  it('removes exactly the record with that hash and is heard by revoke listeners', async () => {
    const keep = await createDevice('test-iphone')
    const token = tok()
    await adoptDeviceRecord({ name: 'test-iphone', tokenHash: sha(token), adoptedFrom: 'cloud' }) // lands as test-iphone-2
    const heard: string[][] = []
    const off = onCredentialsRevoked((names) => heard.push(names))
    try {
      expect(await revokeAdoptedByHash(sha(token))).toBe('test-iphone-2')
    } finally {
      off()
    }
    expect(heard).toEqual([['test-iphone-2']])
    expect((await records()).map((d) => d.name)).toEqual(['test-iphone'])
    expect(await verifyDeviceToken(token)).toBeNull()
    expect(await verifyDeviceToken(keep.token)).toEqual({ name: 'test-iphone' })
    // Already gone: done (not refused), and nothing else moves.
    expect(await revokeAdopted(sha(token))).toMatchObject({ name: null, refused: false })
  })

  it('on the Mac, the pairing a companion took for its owner is removed like any other (F-B: the oldest Mac record is no owner here)', async () => {
    // auth.json exactly as a build without owners writes it: the LAN Mac paired first, then a phone.
    const lanMacTok = tok()
    const phoneTok = tok()
    await fs.writeFile(authFile(), JSON.stringify({ devices: [
      { name: 'lan-mac', tokenHash: sha(lanMacTok), createdAt: '2026-09-01T00:00:00.000Z', info: { model: 'Mac15,3', os: 'macOS 26.0' } },
      { name: 'my-phone', tokenHash: sha(phoneTok), createdAt: '2026-09-02T00:00:00.000Z', info: { model: 'iPhone17,1', os: 'iOS 26.1' } },
    ] }, null, 2) + '\n', { mode: 0o600 })
    expect(await verifyDeviceToken(lanMacTok)).toEqual({ name: 'lan-mac' })
    expect(await revokeAdopted(sha(lanMacTok))).toMatchObject({ name: 'lan-mac', refused: false })
    expect(await verifyDeviceToken(lanMacTok)).toBeNull()
    expect((await records()).map((d) => d.name)).toEqual(['my-phone'])
  })

  it('on the Mac a recorded owner means nothing for a twin removal either (`walnut device owner` run there by mistake writes one)', async () => {
    const macTok = tok()
    await fs.writeFile(authFile(), JSON.stringify({ devices: [
      { name: 'lan-mac', id: 'd00000000000000c1', tokenHash: sha(macTok), createdAt: '2026-09-01T00:00:00.000Z', platform: 'other' },
      { name: 'my-phone', id: 'd00000000000000c2', tokenHash: sha(tok()), createdAt: '2026-09-02T00:00:00.000Z', platform: 'ios' },
    ], owner: { id: 'd00000000000000c1', via: 'operator' } }, null, 2) + '\n', { mode: 0o600 })
    expect(await revokeAdopted(sha(macTok))).toMatchObject({ name: 'lan-mac', refused: false })
    expect(await verifyDeviceToken(macTok)).toBeNull()
    expect((await records()).map((d) => d.name)).toEqual(['my-phone'])
  })

  it('never removes the pairing that owns this box\'s machine credentials (the Mac on a companion)', async () => {
    const macTok = tok()
    await seed([
      { name: 'mac-primary', id: 'd00000000000000a1', tokenHash: sha(macTok), createdAt: '2026-09-01T00:00:00.000Z' },
      { name: 'bridge-local', id: 'd00000000000000b2', tokenHash: sha(tok()), createdAt: '2026-09-01T00:00:00.000Z', kind: 'machine', ownerId: 'd00000000000000a1' },
    ])
    // Refused, and said so: the other box must not count the copy as removed.
    expect(await revokeAdopted(sha(macTok))).toMatchObject({ name: null, refused: true })
    expect((await records()).map((d) => d.name)).toEqual(['mac-primary', 'bridge-local'])
  })

  it('never removes a machine credential, and refuses a malformed hash', async () => {
    const machineTok = tok()
    await seed([{ name: 'bridge-local', id: 'd00000000000000b2', tokenHash: sha(machineTok), createdAt: '2026-09-01T00:00:00.000Z', kind: 'machine' }])
    expect(await revokeAdopted(sha(machineTok))).toMatchObject({ name: null, refused: true })
    expect(await records()).toHaveLength(1)
    await expect(revokeAdoptedByHash('nope')).rejects.toBeInstanceOf(AdoptionError)
  })
})

describe('a revoke by hash of a copy that is here, when auth.json fails under it', () => {
  const ASK_AGAIN = { name: null, refused: true, push: null }
  async function copyHere(): Promise<string> {
    const token = tok()
    await adoptDeviceRecord({ name: 'my-phone', tokenHash: sha(token), adoptedFrom: 'cloud' })
    return token
  }
  /** Asked again on a healthy file, the copy goes. */
  async function goesNextTime(token: string): Promise<void> {
    expect(await verifyDeviceToken(token)).toMatchObject({ name: 'my-phone' }) // it does still work here
    expect(await revokeAdopted(sha(token))).toMatchObject({ name: 'my-phone', refused: false })
    expect(await verifyDeviceToken(token)).toBeNull()
  }

  it('a removal that cannot be written is not done: refused, so the other box asks again', async () => {
    const token = await copyHere()
    const disk = authWritesFail()
    try {
      expect(await revokeAdopted(sha(token))).toEqual(ASK_AGAIN)
      expect(disk.tried()).toBe(1)
    } finally {
      disk.restore()
    }
    await goesNextTime(token)
  })

  it('a copy seen first, and an auth.json that no longer reads under the lock: not taken for gone', async () => {
    const token = await copyHere()
    const good = await raw()
    const read = vi.spyOn(fs, 'readFile')
    let revoking!: ReturnType<typeof revokeAdopted>
    try {
      await withAuthLock(async () => {
        read.mockClear()
        revoking = revokeAdopted(sha(token))
        // It has seen the copy; now it waits for the lock, and the file breaks first.
        await read.mock.results[0].value
        await fs.rm(`${authFile()}.bak`, { force: true })
        await fs.writeFile(authFile(), '{ not json', { mode: 0o600 })
      })
      expect(await revoking).toEqual(ASK_AGAIN)
    } finally {
      read.mockRestore()
    }
    expect(await raw()).toBe('{ not json') // left for the operator
    await fs.writeFile(authFile(), good, { mode: 0o600 })
    await goesNextTime(token)
  })
})

describe('a revoke by hash that arrives before the copy it is meant for', () => {
  const NOT_HERE = { name: null, refused: false, push: null }
  const onDisk = async () => JSON.parse(await raw()) as { devices: Rec[]; revokedHashes?: string[] }

  for (const adoptedFrom of ['cloud', 'primary'] as const) {
    it(`the late copy from the ${adoptedFrom} is refused, for good, and its token never works here`, async () => {
      const keep = await createDevice('keep-phone')
      const token = tok()
      expect(await revokeAdopted(sha(token))).toEqual(NOT_HERE)
      const late = { name: 'my-phone', tokenHash: sha(token), adoptedFrom }
      await expect(adoptDeviceRecord(late)).rejects.toThrow(/revoked here/)
      _resetDeviceAuthForTesting() // a restart: the answer is on disk
      await expect(adoptDeviceRecord(late)).rejects.toBeInstanceOf(AdoptionError)
      expect(await verifyDeviceToken(token)).toBeNull()
      expect((await records()).map((d) => d.name)).toEqual(['keep-phone'])
      // Nobody else pays for it.
      expect(await verifyDeviceToken(keep.token)).toEqual({ name: 'keep-phone' })
      expect(await adoptDeviceRecord({ ...late, tokenHash: sha(tok()) })).toEqual({ name: 'my-phone', adopted: true })
    })
  }

  it('on a box with no pairing at all; asked again it writes nothing', async () => {
    const token = tok()
    expect(await revokeAdopted(sha(token))).toEqual(NOT_HERE)
    expect(await onDisk()).toMatchObject({ devices: [], revokedHashes: [sha(token)] })
    const before = await raw()
    expect(await revokeAdopted(sha(token))).toEqual(NOT_HERE)
    expect(await raw()).toBe(before)
  })

  it('a copy that lands while the revoke is looking is removed, not left', async () => {
    await createDevice('keep-phone')
    const token = tok()
    const read = vi.spyOn(fs, 'readFile')
    let revoking!: ReturnType<typeof revokeAdopted>
    try {
      await withAuthLock(async () => {
        const auth = await onDisk()
        read.mockClear()
        revoking = revokeAdopted(sha(token))
        // It has looked and found nothing; now it waits for the lock, and the copy lands first.
        await read.mock.results[0].value
        auth.devices.push({ name: 'my-phone', id: 'd00000000000000c3', tokenHash: sha(token), createdAt: new Date().toISOString(), adoptedFrom: 'cloud' })
        await fs.writeFile(`${authFile()}.new`, JSON.stringify(auth), { mode: 0o600 })
        await fs.rename(`${authFile()}.new`, authFile())
      })
      expect(await revoking).toMatchObject({ name: 'my-phone', refused: false })
    } finally {
      read.mockRestore()
    }
    expect(await verifyDeviceToken(token)).toBeNull()
    expect((await records()).map((d) => d.name)).toEqual(['keep-phone'])
  })

  it('what cannot be recorded is not done: refused, so the other box asks again', async () => {
    await createDevice('keep-phone')
    const token = tok()
    const disk = authWritesFail()
    try {
      expect(await revokeAdopted(sha(token))).toMatchObject({ name: null, refused: true })
      expect(disk.tried()).toBe(1)
    } finally {
      disk.restore()
    }
    expect(await revokeAdopted(sha(token))).toEqual(NOT_HERE)
    await expect(adoptDeviceRecord({ name: 'my-phone', tokenHash: sha(token), adoptedFrom: 'cloud' })).rejects.toThrow(/revoked here/)
  })

  it('an auth.json that does not parse: not known to be absent, so refused, and the file is left for the operator', async () => {
    await createDevice('keep-phone')
    const backup = await fs.readFile(`${authFile()}.bak`, 'utf-8')
    await fs.writeFile(authFile(), '{ not json', { mode: 0o600 })
    expect(await revokeAdopted(sha(tok()))).toMatchObject({ name: null, refused: true }) // only the .bak reads
    await fs.rm(`${authFile()}.bak`)
    expect(await revokeAdopted(sha(tok()))).toMatchObject({ name: null, refused: true }) // nothing reads
    expect(await raw()).toBe('{ not json')
    expect((await fs.readdir(WALNUT_HOME)).filter((n) => n.includes('unreadable'))).toEqual([])
    expect(backup).toContain('keep-phone')
  })
})

describe('getInstanceId', () => {
  it('mints 16 random bytes in hex once, keeps it across reads and every later write', async () => {
    const id = await getInstanceId()
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(await getInstanceId()).toBe(id)
    await createDevice('later-phone')
    await adoptDeviceRecord({ name: 'later-copy', tokenHash: sha(tok()), adoptedFrom: 'cloud' })
    expect(JSON.parse(await raw()).instanceId).toBe(id)
    expect(await getInstanceId()).toBe(id)
  })

  it('concurrent first reads agree on one id', async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => getInstanceId()))
    expect(new Set(ids).size).toBe(1)
    expect(JSON.parse(await raw()).instanceId).toBe(ids[0])
  })

  it('a corrupt auth.json is left alone (and its .bak): the id is kept in memory instead', async () => {
    await fs.writeFile(authFile(), '{ not json', { mode: 0o600 })
    await fs.writeFile(`${authFile()}.bak`, JSON.stringify({ devices: [{ name: 'kept', tokenHash: sha('t'), createdAt: 'x' }] }), { mode: 0o600 })
    const id = await getInstanceId()
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(await getInstanceId()).toBe(id)
    expect(await raw()).toBe('{ not json')
    expect(JSON.parse(await fs.readFile(`${authFile()}.bak`, 'utf-8')).devices[0].name).toBe('kept')
  })

  it('a lost auth.json recovered from its .bak keeps the id the backup carried', async () => {
    const id = await getInstanceId()
    await createDevice('phone') // mirrors to .bak with the id
    await fs.rm(authFile())
    expect(await getInstanceId()).toBe(id)
  })
})
