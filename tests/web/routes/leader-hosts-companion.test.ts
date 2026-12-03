/**
 * /api/leader-hosts on the cloud companion (src/web/routes/leader-hosts.ts): the companion serves the console itself,
 * so the Hosts page's read is the main Walnut's own while it answers, carried by the console forward
 * (core/companion-forward.ts forwardUnkept; the Mac runs it as a caller off it), and the standby watch's reading at the
 * companion's witness when it does not; with the leader's experiment off (its config copy), `{ on: false }` as before.
 * The forward is the real one (v1-forward/proxy.ts createV1Forward): only its view of the Mac (`primary`) and its call
 * to the Mac's door (`call`, which v1-forward-not-kept.test.ts runs on the Mac's side) are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import type { PrimarySnapshot } from '../../../src/web/v1-forward/proxy.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-hosts-companion', { CLOUD_MODE: true }))

/** The Mac as the companion's forward sees it; null is a companion with no backup leader (it knows no Mac). */
let primary: PrimarySnapshot | null = null
const fresh = (over: Partial<PrimarySnapshot> = {}): PrimarySnapshot => ({
  bridge: true, heard: true, lastSeenAt: Date.now() - 1_000, leading: 0, backupAllowed: true, takeoverMs: 60_000, ...over,
})
/** What the forward carried to the Mac's door. */
const carried: string[] = []
vi.mock('../../../src/web/v1-forward/proxy.js', async (orig) => {
  const real = await orig<typeof import('../../../src/web/v1-forward/proxy.js')>()
  let fwd: ReturnType<typeof real.createV1Forward> | null = null
  return {
    ...real,
    getV1Forward: () => (fwd ??= real.createV1Forward({
      now: () => Date.now(),
      enabled: () => true,
      primary: async () => primary,
      call: async (params) => {
        carried.push(`${String(params.method)} ${String(params.url)}`)
        const buf = Buffer.from(JSON.stringify({ on: true, canAct: false, fromMac: true }))
        return { ok: true, result: { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, size: buf.byteLength, data: buf.toString('base64') } }
      },
    })),
  }
})
let copyFlags: Record<string, boolean> | null = null
vi.mock('../../../src/core/replication/kinds/config.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConfigCopy: async () => (copyFlags ? { experimental: copyFlags } : null),
}))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { leaderHostsRouter } from '../../../src/web/routes/leader-hosts.js'

function app() {
  const a = express()
  a.use('/api/leader-hosts', leaderHostsRouter)
  return a
}

beforeEach(() => {
  primary = fresh()
  carried.length = 0
  copyFlags = { switchable_leader: true }
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  vi.stubEnv('WALNUT_MACHINE_ID_FILE', path.join(WALNUT_HOME, 'machine', 'machine-id'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('/api/leader-hosts on the companion', () => {
  it('while the main Walnut answers, its own page, carried to it', async () => {
    const r = await request(app()).get('/api/leader-hosts')
    expect(r.body).toEqual({ on: true, canAct: false, fromMac: true })
    expect(carried).toEqual(['GET /api/leader-hosts'])
  })

  it('when it does not (gone, no backup leader here, not allowed to stand in), the standby watch\'s note at the companion\'s witness, read only', async () => {
    const dir = path.join(WALNUT_HOME, 'machine', 'leader-witness', '0123456789abcdef0123456789abcdef', 'w-k')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'permit-record.json'), '{}')
    const at = new Date(Date.now() - 10_000).toISOString()
    fs.writeFileSync(path.join(dir, 'switch-notes.json'), JSON.stringify({ notes: [{ switchId: 'watch', machine: 'machine-b', step: 'gone', at, leader: 'machine-a', gone: true, answered: 2, of: 3, needed: 2, goneForMs: 20_000 }] }))
    for (const [why, view] of [['gone', fresh({ bridge: false })], ['no backup leader', null], ['not allowed', fresh({ backupAllowed: false })]] as const) {
      primary = view
      const r = await request(app()).get('/api/leader-hosts')
      expect([why, r.headers['x-walnut-answered-by']]).toEqual([why, 'companion'])
      expect([why, r.body]).toMatchObject([why, { on: true, canAct: false, away: { keeps: true, stale: false, watch: { machine: 'machine-b', state: 'gone', leader: 'machine-a', goneForMs: 20_000 } } }])
    }
    expect(carried).toEqual([])
  })

  it('the leader\'s experiment off: as before it, `{ on: false }` from the companion\'s own config, nothing carried', async () => {
    copyFlags = { switchable_leader: false }
    expect((await request(app()).get('/api/leader-hosts')).body).toEqual({ on: false })
    primary = fresh({ bridge: false })
    copyFlags = null
    expect((await request(app()).get('/api/leader-hosts')).body).toEqual({ on: false })
    expect(carried).toEqual([])
  })
})
