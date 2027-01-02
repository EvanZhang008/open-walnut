/**
 * The switch for windows that move to a newer build by themselves (src/web/self-move-switch.ts), as GET /api/config
 * says it. Only a person's hand on the server writes it: what a browser can send (its prefs merged from an old copy,
 * its prefs cleared after a crash, a whole config saved) leaves it as it is. And `off` is the answer to any doubt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
const role = vi.hoisted(() => ({ follower: false }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/server-role.js')>()), isFollower: () => role.follower }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { selfMoveSwitch } from '../../../src/web/self-move-switch.js'
import { configRouter } from '../../../src/web/routes/config.js'
import { uiPrefsRouter } from '../../../src/web/routes/ui-prefs.js'
import { _resetWriteLockForTest } from '../../../src/core/config-manager.js'

const FILE = path.join(WALNUT_HOME, 'self-move')
const app = express().use(express.json()).use('/api/config', configRouter).use('/api/ui-prefs', uiPrefsRouter)
const said = async (): Promise<unknown> => (await request(app).get('/api/config')).body.selfMove

beforeEach(async () => {
  _resetWriteLockForTest()
  role.follower = false
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('the switch for a move to a newer build', () => {
  it('on, off, and never set are three answers, read anew each time', async () => {
    expect(await said()).toBe('unset')
    await fs.writeFile(FILE, 'on\n')
    expect(await said()).toBe('on')
    await fs.writeFile(FILE, 'off\n')
    expect(await said()).toBe('off')
    await fs.rm(FILE)
    expect(await said()).toBe('unset')
  })

  it.each(['', 'yes', 'ON', 'on off', '<<<<<<< HEAD\non\n'])('any other word is off: %j', async (word) => {
    await fs.writeFile(FILE, word)
    expect(await selfMoveSwitch()).toBe('off')
  })

  it('a file that is there and cannot be read is off', async () => {
    await fs.mkdir(FILE)
    expect(await said()).toBe('off')
  })

  it('a follower that answers for itself is off, whatever file its own home holds', async () => {
    role.follower = true
    expect(await selfMoveSwitch()).toBe('off')
    await fs.writeFile(FILE, 'on')
    expect(await said()).toBe('off')
    role.follower = false
    expect(await said()).toBe('on')
  })

  it('nothing a browser sends turns it: an old copy, prefs cleared by a crash recovery, a config saved whole', async () => {
    await fs.writeFile(FILE, 'off')
    const ts = Date.now() + 60_000
    for (const v of ['on', null]) {
      for (const key of ['open-walnut-self-move', 'self-move', 'selfMove']) expect((await request(app).put('/api/ui-prefs').send({ prefs: { [key]: { v, ts } } })).status).toBeLessThan(500)
      expect(await said(), `prefs: ${v}`).toBe('off')
    }
    await request(app).put('/api/config').send({ version: 1, selfMove: 'on', 'self-move': 'on', experimental: { selfMove: true } })
    expect(await said()).toBe('off')
    expect(await fs.readFile(FILE, 'utf8')).toBe('off')
  })
})
