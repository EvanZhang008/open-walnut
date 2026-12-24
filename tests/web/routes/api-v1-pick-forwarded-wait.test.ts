/**
 * A model or effort pick the cloud companion forwarded to this server (the phone's usual route
 * while the Mac answers: web/v1-forward/target.ts makes the call on this machine, marked with its
 * origin header) waits for the host that runs the session less than the forward waits for this
 * server. Then the phone hears the host's own answer ("not confirmed by the host"), never the
 * forward's "your Mac did not answer in time" about a Mac that was waiting for the host. A pick
 * made on this machine keeps the control's own wait.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-pick-wait'))

const m = vi.hoisted(() => ({ calls: [] as unknown[][] }))
vi.mock('../../../src/core/sessions/session-controls.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/session-controls.js')>()),
  applySessionModelChange: async (...args: unknown[]) => { m.calls.push(['model', ...args]); return { model: 'sonnet', cliModel: 'sonnet', appliedLive: true } },
  applySessionEffortChange: async (...args: unknown[]) => { m.calls.push(['effort', ...args]); return { effort: 'low', appliedLive: true, overridden: false } },
}))
// Who picked is another test's (model-restore): a person here.
vi.mock('../../../src/core/sessions/model-restore.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/model-restore.js')>()),
  modelChoiceOf: async () => 'person',
}))

import express from 'express'
import request from 'supertest'
import { sessionControlV1Router } from '../../../src/web/routes/session-control-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { ORIGIN_HEADER, REMOTE_HTTP_ORIGIN } from '../../../src/lib/caller-origin.js'
import { PICK_VIA_COMPANION_WAIT_MS } from '../../../src/core/sessions/host-judged-controls.js'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/v1', sessionControlV1Router)
  app.use(errorHandler)
  return app
}

describe('how long a pick on /api/v1 waits for the host that runs the session', () => {
  beforeEach(() => { m.calls = [] })

  it('a pick the companion forwarded here waits less than the forward does', async () => {
    const app = createApp()
    await request(app).post('/api/v1/sessions/s1/model').set(ORIGIN_HEADER, REMOTE_HTTP_ORIGIN).send({ model: 'sonnet' }).expect(200)
    await request(app).post('/api/v1/sessions/s1/effort').set(ORIGIN_HEADER, REMOTE_HTTP_ORIGIN).send({ effort: 'low' }).expect(200)
    expect(m.calls).toEqual([
      ['model', 's1', 'sonnet', { choice: 'person', hostWaitMs: PICK_VIA_COMPANION_WAIT_MS }],
      ['effort', 's1', 'low', { hostWaitMs: PICK_VIA_COMPANION_WAIT_MS }],
    ])
  })

  it('a pick made on this machine keeps the control\'s own wait', async () => {
    const app = createApp()
    await request(app).post('/api/v1/sessions/s1/model').send({ model: 'sonnet' }).expect(200)
    await request(app).post('/api/v1/sessions/s1/effort').send({ effort: 'low' }).expect(200)
    expect(m.calls).toEqual([['model', 's1', 'sonnet', { choice: 'person' }], ['effort', 's1', 'low', {}]])
  })
})
