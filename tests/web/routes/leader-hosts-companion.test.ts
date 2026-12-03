/**
 * /api/leader-hosts on the cloud companion (src/web/routes/leader-hosts.ts): the companion serves the console itself,
 * so the Hosts page's read is the main Walnut's own while it answers, carried by the console forward
 * (core/companion-forward.ts forwardUnkept; the Mac runs it as a caller off it), and the standby watch's reading at the
 * companion's witness when it does not; with the leader's experiment off (its config copy), `{ on: false }` as before.
 * The forward itself is v1-forward-not-kept.test.ts's; here it is a stand-in that either answers as the Mac or not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-hosts-companion', { CLOUD_MODE: true }))

/** Whether the Mac takes the forwarded read (else the forward calls `here`), and what was carried. */
let macAnswers = true
const carried: string[] = []
vi.mock('../../../src/web/v1-forward/proxy.js', () => ({
  getV1Forward: () => ({
    consoleCopy: (req: import('express').Request, res: import('express').Response, here: () => void) => {
      if (!macAnswers) { here(); return }
      carried.push(`${req.method} ${req.originalUrl}`)
      res.json({ on: true, canAct: false, fromMac: true })
    },
  }),
}))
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
  macAnswers = true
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

  it('when it does not, the standby watch\'s note at the companion\'s witness, read only', async () => {
    macAnswers = false
    const dir = path.join(WALNUT_HOME, 'machine', 'leader-witness', '0123456789abcdef0123456789abcdef', 'w-k')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'permit-record.json'), '{}')
    const at = new Date(Date.now() - 10_000).toISOString()
    fs.writeFileSync(path.join(dir, 'switch-notes.json'), JSON.stringify({ notes: [{ switchId: 'watch', machine: 'machine-b', step: 'gone', at, leader: 'machine-a', gone: true, answered: 2, of: 3, needed: 2, goneForMs: 20_000 }] }))
    const r = await request(app()).get('/api/leader-hosts')
    expect(r.body).toMatchObject({ on: true, canAct: false, away: { keeps: true, stale: false, watch: { machine: 'machine-b', state: 'gone', leader: 'machine-a', goneForMs: 20_000 } } })
    expect(carried).toEqual([])
  })

  it('the leader\'s experiment off: as before it, `{ on: false }` from the companion\'s own config, nothing carried', async () => {
    copyFlags = { switchable_leader: false }
    expect((await request(app()).get('/api/leader-hosts')).body).toEqual({ on: false })
    macAnswers = false
    copyFlags = null
    expect((await request(app()).get('/api/leader-hosts')).body).toEqual({ on: false })
    expect(carried).toEqual([])
  })
})
