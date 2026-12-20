/**
 * The switch brief_off on a replica (the cloud companion while the Mac is away), on the real Brief
 * routes (src/web/routes/brief-v1.ts): GET and PUT read it, and its note, from ONE source, the
 * box's copy of the Mac's settings, so a read and a write never disagree on one box when the two
 * configs differ. With no copy, the PUT takes nothing (503 needs_leader) and the GET answers by
 * the box's own config. 2026-12 review: the PUT read the copy and the GET the box's own config.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-brief-off-replica-source'))

const box = vi.hoisted(() => ({ replica: false, copy: null as Record<string, unknown> | null }))
vi.mock('../../../src/core/server-role.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/server-role.js')>()
  return { ...real, role: () => (box.replica ? 'replica' : real.role()) }
})
vi.mock('../../../src/core/replication/kinds/config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/replication/kinds/config.js')>()),
  readConfigCopy: async () => box.copy,
}))
vi.mock('../../../src/core/companion-journal.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/companion-journal.js')>()),
  macMergesCompanionFields: () => true,
}))

import express from 'express'
import request from 'supertest'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { BRIEF_OFF_KEPT_NOTE, BRIEF_OFF_NOTE } from '../../../src/core/org/brief-off.js'
import { closeDb } from '../../../src/core/task-db.js'
import { briefV1Router } from '../../../src/web/routes/brief-v1.js'

let app: express.Express
let lead = ''
const SID = '11111111-2222-4333-8444-555555555777'

beforeAll(async () => {
  lead = (await addTask({ title: 'Docs lead', project: 'Acme' })).task.id
  await updateTaskRaw(lead, { org_role: 'lead' } as never)
  app = express()
  app.use(express.json())
  app.use('/api/v1', briefV1Router)
  box.replica = true
}, 60_000)

afterAll(async () => {
  box.replica = false
  try { closeDb() } catch { /* never opened */ }
})

describe('brief_off on a replica: one source for the read and the write', () => {
  it('the Mac\'s copy turns it off (its own config does not): both say off, with the note the copy\'s settings pick', async () => {
    // threads_kept_by_walnut is a part of the Threads set: on with Threads unless the copy says false.
    box.copy = { experimental: { threads: true, brief_off: true, threads_kept_by_walnut: false } }
    const read = await request(app).get(`/api/v1/tasks/${lead}/brief`).set('x-walnut-caller-sid', SID)
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ off: true, note: BRIEF_OFF_NOTE })
    const write = await request(app).put(`/api/v1/tasks/${lead}/brief`).send({ content: '## Needs you\nNone' })
    expect(write.body).toMatchObject({ off: true, written: false, note: BRIEF_OFF_NOTE })

    box.copy = { experimental: { threads: true, brief_off: true } }
    expect((await request(app).get(`/api/v1/tasks/${lead}/brief`).set('x-walnut-caller-sid', SID)).body).toMatchObject({ off: true, note: BRIEF_OFF_KEPT_NOTE })
    expect((await request(app).put(`/api/v1/tasks/${lead}/brief`).send({ content: '## Needs you\nNone' })).body).toMatchObject({ off: true, note: BRIEF_OFF_KEPT_NOTE })
  })

  it('no copy: the write takes nothing (needs_leader), the read answers by the box\'s own config', async () => {
    box.copy = null
    const write = await request(app).put(`/api/v1/tasks/${lead}/brief`).send({ content: '## Needs you\nNone' })
    expect(write.status).toBe(503)
    expect(write.body.error?.code ?? write.body.code).toBe('needs_leader')
    const read = await request(app).get(`/api/v1/tasks/${lead}/brief`).set('x-walnut-caller-sid', SID)
    expect(read.body.off).toBeUndefined()
  })
})
