/**
 * A setting changed on the cloud companion (src/core/settings-writes.ts), no experiment on, the primary there or
 * not: what its own page saves reads back from its own file, and what it takes from the primary's copy is
 * refused with that reason, never saved as if it had changed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import yaml from 'js-yaml'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-companion-settings', { CLOUD_MODE: true }))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { configRouter } from '../../../src/web/routes/config.js'
import { orderingRouter } from '../../../src/web/routes/ordering.js'
import { projectsV1Router } from '../../../src/web/routes/projects-v1.js'
import { consoleV1Router } from '../../../src/web/routes/console-v1.js'
import { healthMonitorV1Router } from '../../../src/web/routes/health-monitor-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { _resetWriteLockForTest } from '../../../src/core/config-manager.js'

const app = express()
app.use(express.json())
app.use('/api/config', configRouter)
app.use('/api/ordering', orderingRouter)
for (const r of [projectsV1Router, consoleV1Router, healthMonitorV1Router]) app.use('/api/v1', r)
app.use(errorHandler)

const stored = async () => (yaml.load(await fs.readFile(CONFIG_FILE, 'utf8').catch(() => '{}')) ?? {}) as Record<string, any>
const NEEDS_MAC = { code: 'needs_leader', why: 'config_writes_need_mac', message: expect.stringContaining('Nothing was changed') }

beforeEach(async () => {
  _resetWriteLockForTest()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

describe('the companion\'s own page', () => {
  it('a display setting, an experiment of its own and the order of its projects are saved and read back', async () => {
    expect((await request(app).put('/api/config').send({ ui: { session_panels: '3' }, experimental: { threads_one_card: true } })).status).toBe(200)
    expect((await request(app).get('/api/config')).body.config).toMatchObject({ ui: { session_panels: '3' }, experimental: { threads_one_card: true } })
    expect((await request(app).put('/api/ordering/projects').send({ order: ['Dock', 'Sails'] })).status).toBe(200)
    expect((await request(app).put('/api/ordering/separators').send({ separators: [{ id: 'sep_1', tier: 'focus', mode: 'project', afterProject: 'Dock' }] })).status).toBe(200)
    expect((await request(app).get('/api/ordering')).body).toMatchObject({ projects: ['Dock', 'Sails'], separators: [{ id: 'sep_1' }] })
  })

  it('what the companion does in the primary\'s place is refused, with everything else of that save', async () => {
    const r = await request(app).put('/api/config').send({ ui: { session_panels: '3' }, experimental: { companion_own_machine: false } })
    expect([r.status, r.body.error]).toEqual([503, expect.objectContaining(NEEDS_MAC)])
    expect((await request(app).put('/api/config').send({ session_limits: { __cloudbox__: 9 } })).status).toBe(503)
    expect(await stored()).toEqual({})
  })

  it('a section saved back with such a setting unchanged in it is saved', async () => {
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { replica_takeover: true } }))
    expect((await request(app).put('/api/config').send({ experimental: { replica_takeover: true, threads_one_card: true } })).status).toBe(200)
    expect((await stored()).experimental).toEqual({ replica_takeover: true, threads_one_card: true })
  })
})

describe('the phone', () => {
  it('hears that the order of projects, its switches and the health monitor\'s setting need the primary', async () => {
    for (const [path, body] of [['/api/v1/ordering/projects', { order: ['Dock'] }], ['/api/v1/config/ui', { show_hidden_lines: true }], ['/api/v1/health-monitor/settings', { fix_tasks: 'off' }]] as const) {
      const r = await request(app).put(path).send(body)
      expect([path, r.status, r.body.error]).toEqual([path, 503, expect.objectContaining(NEEDS_MAC)])
    }
    expect(await stored()).toEqual({})
  })
})
