/**
 * A companion pairing that could not be read is never "no companion" (2026-11-28: on a
 * loaded Mac the pairing's git read timed out; the endpoint lookup took the error for
 * "not set up" and kept that answer, so the companion's journal of writes made while it
 * led waited a median 44 minutes, at most 177, for the Mac that had come back).
 *
 * Pinned, against a loopback server standing in for the companion:
 *   - companion-endpoint.ts: "none" is kept a minute; a failed read is never "none"
 *     (reads rest 10 s, then the next caller reads again); an address found before
 *     stands in for a failed git read and a lane uses it; a refused credential forgets
 *     it; with no machine token nothing stands in and reads rest a minute; a forget
 *     while a read is out keeps nothing that read found;
 *   - every lane of cloud-ingest.ts that needs the endpoint answers a failed read with
 *     its "failed for now" answer and sends nothing; the table below is the list of
 *     those lanes, read from the source, so a new lane fails here until it is added;
 *   - outside cloud-ingest.ts, only the known callers take the session endpoint, and
 *     none of them turns its failure into "no companion".
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pairing-unreadable'))

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
let cfgError: Error | null = null
let cfgCalls = 0
vi.mock('../../src/integrations/git-sync.js', () => ({
  getCloudRemoteCredentialsAsync: async () => ({ domain: 'companion.example', token: 'owner-token', secure: true }),
}))
vi.mock('../../src/integrations/cloud-bridge-config.js', () => ({
  recoverMachineToken: async () => 'failed',
  getBridgeConfigForHost: async () => {
    cfgCalls++
    if (cfgError) throw cfgError
    return bridgeCfg
  },
}))
import { getBridgeConfigForHost as warmMock } from '../../src/integrations/cloud-bridge-config.js'
void warmMock

import * as ingest from '../../src/core/cloud-ingest.js'
import {
  BridgeCredentialUnavailable, CompanionPairingUnreadable, forgetCompanionEndpoint, resolveCompanionEndpoint,
} from '../../src/core/companion-endpoint.js'

const REPO = path.resolve(__dirname, '../..')
const gitTimeout = (): Error => new Error('git timed out after 30000ms (process group killed): git remote')

const seen: string[] = []
const auths: string[] = []
let status = 200
const companion = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    seen.push(req.url ?? '')
    auths.push(req.headers.authorization ?? '')
    res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' })
    res.end(req.url?.endsWith('/journal') ? '{"ok":true,"records":[]}' : '{"ok":true}')
  })
})
let port = 0
const point = (): void => { bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: 'machine-token-local' } }

beforeAll(async () => {
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', r))
  port = (companion.address() as AddressInfo).port
})
afterAll(async () => {
  companion.closeAllConnections()
  await new Promise<void>((r) => companion.close(() => r()))
})
afterEach(() => {
  vi.useRealTimers()
  companion.closeAllConnections()
  ingest._resetCloudIngestForTesting()
  bridgeCfg = { enabled: false }; cfgError = null; cfgCalls = 0; seen.length = 0; auths.length = 0; status = 200
})

describe('the endpoint lookup (companion-endpoint.ts)', () => {
  it('"none" is kept a minute; a failed read is never "none": reads rest 10 s, then the next caller reads again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    expect(await resolveCompanionEndpoint()).toBeNull()
    expect(await resolveCompanionEndpoint()).toBeNull()
    expect(cfgCalls).toBe(1)
    ingest._resetCloudIngestForTesting()
    cfgCalls = 0
    cfgError = gitTimeout()
    await expect(resolveCompanionEndpoint()).rejects.toBeInstanceOf(CompanionPairingUnreadable)
    await expect(resolveCompanionEndpoint()).rejects.toThrow(/could not read this Mac's companion pairing: git timed out/)
    expect(cfgCalls).toBe(1) // resting: no git spawn per caller on a loaded machine
    // The read works again: 10 s on (the companion asks every 60 s), the next caller has it.
    cfgError = null
    point()
    vi.setSystemTime(Date.now() + 10_001)
    expect(await resolveCompanionEndpoint()).toMatchObject({ url: `http://127.0.0.1:${port}/bridge/ingest` })
    expect(cfgCalls).toBe(2)
  })

  it('an address found before stands in for a git read that fails, and a lane uses it; a refused credential forgets it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    point()
    const found = await resolveCompanionEndpoint()
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1_000) // past the 10 minutes it is kept
    cfgError = gitTimeout()
    expect(await resolveCompanionEndpoint()).toEqual(found)
    expect(await ingest.postToCloudJournal('offline.drain')).toMatchObject({ ok: true })
    expect(auths).toEqual(['Bearer machine-token-local'])
    // The companion refuses that token: forgotten, never sent again, though the read still fails.
    status = 401
    await expect(ingest.postToCloudJournal('offline.drain')).rejects.toThrow(/refused this Mac's credential/)
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1_000) // past the lane's 10-minute rest after a refusal
    cfgError = gitTimeout()
    await expect(ingest.postToCloudJournal('offline.drain')).rejects.toBeInstanceOf(CompanionPairingUnreadable)
    expect(auths).toHaveLength(2)
    forgetCompanionEndpoint()
    await expect(resolveCompanionEndpoint()).rejects.toBeInstanceOf(CompanionPairingUnreadable)
  })

  it('no machine token (a refused one dropped, a mint refused): nothing stands in, and reads rest a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    point()
    await resolveCompanionEndpoint()
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1_000)
    cfgError = new BridgeCredentialUnavailable()
    cfgCalls = 0
    await expect(resolveCompanionEndpoint()).rejects.toThrow(/no companion machine token right now/)
    vi.setSystemTime(Date.now() + 30_000)
    await expect(resolveCompanionEndpoint()).rejects.toBeInstanceOf(CompanionPairingUnreadable)
    expect(cfgCalls).toBe(1) // no mint request every 10 s
    cfgError = null
    vi.setSystemTime(Date.now() + 30_001)
    expect(await resolveCompanionEndpoint()).toMatchObject({ token: 'machine-token-local' })
  })

  it('a token dropped while a read is out: the read is joined, what it found is not kept', async () => {
    point()
    let release!: () => void
    cfgError = null
    const gate = new Promise<void>((r) => { release = r })
    const slow = vi.fn(async () => { await gate; return bridgeCfg })
    const cfg = await import('../../src/integrations/cloud-bridge-config.js')
    const spy = vi.spyOn(cfg, 'getBridgeConfigForHost').mockImplementation(slow as never)
    try {
      const first = resolveCompanionEndpoint()
      forgetCompanionEndpoint()
      const joined = resolveCompanionEndpoint()
      release()
      expect(await first).toMatchObject({ token: 'machine-token-local' })
      expect(await joined).toMatchObject({ token: 'machine-token-local' })
      expect(slow).toHaveBeenCalledTimes(1) // one read, never two mints at once
      await resolveCompanionEndpoint()
      expect(slow).toHaveBeenCalledTimes(2) // what the first found was not kept
    } finally { spy.mockRestore() }
  })
})

/** Each lane that needs the endpoint, run with a pairing that cannot be read: its "failed for now" answer. */
const LANES: Record<string, () => Promise<void>> = {
  postToCloudIngest: async () => { expect(await ingest.postToCloudIngest('projection-upsert', '{}')).toBe('failed') },
  // Skipped for now (no manifest built for a post that would fail); a found address stands in when there is one.
  cloudReplicaAvailable: async () => { expect(await ingest.cloudReplicaAvailable()).toBe(false) },
  postToCloudReplica: async () => {
    expect(await ingest.postToCloudReplica({ op: 'sync' })).toMatchObject({ ok: false, outcome: 'failed', error: expect.stringMatching(/companion pairing/) })
  },
  postToCloudJournal: async () => {
    const err = await ingest.postToCloudJournal('offline.drain').then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toMatch(/could not read this Mac's companion pairing/)
    expect(err?.message).not.toMatch(/no cloud companion is set up/)
  },
  // The relay of a led ask: nothing left this machine, said as such (the asker reads again), never "no companion".
  postToCloudApprovals: async () => {
    const r = await ingest.postToCloudApprovals({ op: 'wait', id: 'apr-C1Ab3_xYz09-QwErTy' }, { timeoutMs: 1_000 })
    expect(r).toMatchObject({ sent: false, why: expect.stringMatching(/companion pairing/) })
  },
  cloudHostReplicaAvailable: async () => { expect(await ingest.cloudHostReplicaAvailable()).toBe(false) },
  postToCloudHostReplica: async () => {
    const r = await ingest.postToCloudHostReplica('replica.status')
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/companion pairing/) })
    expect(r.errorKind).toBeUndefined() // never 'unsupported': that rests the lane as an older companion
  },
  cloudSessionEndpoint: async () => { await expect(ingest.cloudSessionEndpoint()).rejects.toBeInstanceOf(CompanionPairingUnreadable) },
  postToCloudSessionSend: async () => {
    // Nothing was sent: the proven not-sent answer.
    expect(await ingest.postToCloudSessionSend({ host: 'h', sessionId: 's', message: 'm', uuid: 'u', markers: [], stopFence: null })).toBeNull()
  },
  postToCloudSessionPermission: async () => {
    expect(await ingest.postToCloudSessionPermission({ host: 'h', sessionId: 's', requestId: 'r', allow: true })).toBeNull()
  },
}

/** The exported functions of cloud-ingest.ts that reach the endpoint, read from the source. */
function lanesInSource(): string[] {
  const src = fs.readFileSync(path.join(REPO, 'src/core/cloud-ingest.ts'), 'utf8')
  const starts = [...src.matchAll(/^(export )?(async )?function (\w+)/gm)].map((m) => ({ name: m[3], exported: !!m[1], at: m.index! }))
  const reaching = new Set<string>()
  const direct = (name: string) => {
    const i = starts.findIndex((s) => s.name === name)
    return src.slice(starts[i].at, starts[i + 1]?.at ?? src.length)
  }
  // A function reaches it through endpointOrWhy, or through another function that does.
  let grew = true
  while (grew) {
    grew = false
    for (const s of starts) {
      if (reaching.has(s.name) || s.name === 'endpointOrWhy') continue
      const body = direct(s.name).split('\n').slice(1).join('\n')
      if (/endpointOrWhy\(/.test(body) || [...reaching].some((r) => new RegExp(`\\b${r}\\(`).test(body))) { reaching.add(s.name); grew = true }
    }
  }
  return starts.filter((s) => s.exported && reaching.has(s.name)).map((s) => s.name).sort()
}

describe('every lane that needs the endpoint', () => {
  it('the table names every such lane of cloud-ingest.ts (a new one is added here with its answer)', () => {
    expect(lanesInSource()).toEqual(Object.keys(LANES).sort())
  })

  it.each(Object.keys(LANES))('%s: a pairing that cannot be read is "failed for now", never "no companion", and sends nothing', async (lane) => {
    cfgError = gitTimeout()
    await LANES[lane]()
    expect(seen).toEqual([])
  })

  it('the journal drain works on the companion\'s next ask once the pairing reads again, no minute to wait out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    cfgError = gitTimeout()
    await expect(ingest.postToCloudJournal('offline.drain')).rejects.toBeInstanceOf(CompanionPairingUnreadable)
    cfgError = null
    point()
    vi.setSystemTime(Date.now() + 10_001)
    expect(await ingest.postToCloudJournal('offline.drain')).toMatchObject({ ok: true })
    expect(seen).toEqual(['/bridge/journal'])
  })
})

describe('callers of the session endpoint outside cloud-ingest.ts', () => {
  const KNOWN = [
    'src/core/companion-build/mac.ts',
    // The leader setup's companion witness place: an unread pairing is said as unread, never "not paired".
    'src/core/leader/switch/setup-facts.ts',
    'src/core/leader/switch/witness-direct.ts',
    // Whether a companion may hold what a kept record waits for: an unread pairing counts as one.
    'src/core/offline-merge/companion-read.ts',
    'src/providers/cloud-session-link.ts',
  ]
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })
  const files = walk(path.join(REPO, 'src')).map((f) => path.relative(REPO, f))

  it('a dropped machine token and a re-pair forget the kept address (its stand-in would be the dead one)', () => {
    const body = (file: string, fn: RegExp): string => {
      const src = fs.readFileSync(path.join(REPO, file), 'utf8')
      const at = src.search(fn)
      expect(at, `${file} ${fn}`).toBeGreaterThan(-1)
      const next = src.slice(at + 1).search(/\n(export )?(async )?function /)
      return src.slice(at, next < 0 ? undefined : at + 1 + next)
    }
    expect(body('src/integrations/cloud-bridge-config.ts', /export async function recoverMachineToken\(/)).toMatch(/=== deadToken\) \{\s*(\/\/[^\n]*\s*)*forgetCompanionEndpoint\(\)/)
    expect(body('src/integrations/git-sync.ts', /export function setRemote\(/)).toMatch(/forgetCompanionEndpoint\(\)/)
  })

  it('only cloud-ingest.ts reads the endpoint itself', () => {
    const readers = files.filter((f) => /resolveCompanionEndpoint/.test(fs.readFileSync(path.join(REPO, f), 'utf8')))
    expect(readers.sort()).toEqual(['src/core/cloud-ingest.ts', 'src/core/companion-endpoint.ts'])
  })

  it('the known callers, and none turns a failed read into "no companion"', () => {
    const callers = files.filter((f) => f !== 'src/core/cloud-ingest.ts' && /cloudSessionEndpoint\(\)/.test(fs.readFileSync(path.join(REPO, f), 'utf8')))
    expect(callers.sort()).toEqual(KNOWN)
    for (const f of KNOWN) {
      const src = fs.readFileSync(path.join(REPO, f), 'utf8')
      expect(src, f).not.toMatch(/(cloudSessionEndpoint|lane)\(\)\.catch\(\(\) => null\)/)
    }
  })
})
