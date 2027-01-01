/**
 * task_create with an idempotency_key, sent again under its own call id: the op over the real op-id
 * middleware and applied-ops ledger, the start's route made up. Its create is answered from the ledger;
 * what that answer says decides whether the op starts the task (`reused`: no start is issued).
 *
 *   - the start never came (it was answered that the server restarts): the second call starts it;
 *   - the task has its session: `reused`, and no start is asked for;
 *   - two such calls at once start one session.
 */
import { afterAll, expect, it, vi } from 'vitest'
import express from 'express'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-create-called-again'))

import { opIdMiddleware, stampArrival } from '../../src/web/middleware/op-id.js'
import { addTaskIdempotently } from '../../src/core/task-create-idempotency.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/executor.js'
import '../../src/ops/index.js'
import { _resetOpCallsForTesting } from '../../src/ops/op-calls.js'
import { closeDb } from '../../src/core/task-db.js'

afterAll(() => closeDb())

let n = 0

/** A server that answers the first start with "restarting", starting nothing, and starts a session for any other. */
async function server() {
  const app = express()
  let starts = 0
  let sessions = 0
  app.use(stampArrival())
  app.use(express.json())
  app.use('/api', opIdMiddleware())
  app.post('/api/v1/tasks', async (req, res) => {
    const { task, reused } = await addTaskIdempotently({ title: req.body.title, source: 'local' }, req.body.idempotency_key, req.body)
    const shown = { id: task.id, title: task.title }
    if (reused) res.json({ task: shown, reused }); else res.status(201).json({ task: shown })
  })
  app.post('/api/v1/tasks/:id/start', async (req, res) => {
    if (++starts === 1) return void res.status(503).json({ error: { code: 'server_restarting', message: 'restarting' } })
    const sid = `dddddddd-5555-4555-8555-${(++sessions).toString().padStart(4, '0')}${n.toString().padStart(8, '0')}`
    await createSessionRecord(sid, String(req.params.id), 'Garden beds', '/srv/garden', { host: 'devbox' })
    res.json({ sessionId: sid, taskId: req.params.id, started: true })
  })
  app.use((_req, res) => { res.status(404).json({ error: { code: 'not_found', message: 'none' } }) })
  const srv = app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => srv.once('listening', () => r()))
  const apiBase = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  n++
  const args = { title: `Water bed ${n}`, message: 'water it', idempotency_key: `garden:bed-${n}`, _call_id: `oc-gardenbed${n}aaaaaaaa` }
  return {
    /** As another process sends it: what this one remembers of the call is forgotten, the ledger is not. */
    call: () => {
      _resetOpCallsForTesting()
      return executeOp('task_create', { ...args }, { apiBase, origin: '__local__' } as never) as Promise<any>
    },
    counts: () => ({ starts, sessions }),
    close: () => { srv.closeAllConnections(); srv.close() },
  }
}

it('its start never came: sent again, the task is started, and once it has its session it is reused', async () => {
  const s = await server()
  try {
    const one = await s.call()
    expect(s.counts()).toEqual({ starts: 1, sessions: 0 })
    const two = await s.call()
    expect(two, JSON.stringify(two)).toMatchObject({ ok: true, result: { id: one.result.id, started: true } })
    expect(two.result).not.toHaveProperty('reused')
    expect(s.counts()).toEqual({ starts: 2, sessions: 1 })
    // The task has its session now: it was there already, and nothing is started.
    expect(await s.call()).toMatchObject({ ok: true, result: { reused: true } })
    expect(s.counts()).toEqual({ starts: 2, sessions: 1 })
  } finally { s.close() }
})

it('two such calls at once start one session', async () => {
  const s = await server()
  try {
    await s.call()
    const both = await Promise.all([s.call(), s.call()])
    expect(both.map((x) => x.ok), JSON.stringify(both)).toEqual([true, true])
    expect(s.counts()).toEqual({ starts: 2, sessions: 1 })
  } finally { s.close() }
})
