/**
 * A session the primary started on the companion's machine a moment before it left stays listed, read and written to
 * after the companion restarts, however long ago that was (daemon-spawn-journal.ts startedSince, leader/own-started.ts).
 *
 * Real: two servers, their stores and journals, the process manager, the mock CLI's processes, and the restart.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-after-absence'))

import { addTask } from '../../src/core/task-manager.js'
import { macAndCompanion, sleep, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

const mac = async (method: string, p: string, body?: unknown): Promise<any> => {
  const r = await fetch(`http://127.0.0.1:${w.macPort}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return r.json()
}
const listed = async (sid: string): Promise<boolean> => ((await w.phone('GET', '/api/v1/sessions')).body.sessions ?? []).some((s: any) => s.id === sid)
const gardenTask = async (title: string): Promise<string> => {
  const id = (await addTask({ title, project: 'Garden' })).task.id
  await w.waitFor(() => w.boxHolds(id), 60_000, 'the companion\'s copy of the task')
  return id
}

describe('the companion\'s machine around an absence', () => {
  it('both are up, and the copies are whole', async () => { await w.ready() }, 400_000)

  it('a session started as the primary left is still there after the companion restarts', async () => {
    const id = await gardenTask('Weed bed five')
    const end = path.join(w.replica.box.projects, 'weeding-done')
    const sid = (await mac('POST', `/api/v1/tasks/${id}/start`, { message: `snapshot-long-turn:900000 until:${end}` })).sessionId as string
    await sleep(300)
    w.macLeaves()
    const startedAt = Date.now()
    await w.waitFor(w.leads, 90_000, 'the companion to lead its machine')
    await w.waitFor(() => listed(sid), 20_000, 'the session in the list')
    // Past the minute a list without the companion's own word of its copy goes back.
    await w.waitFor(() => Date.now() - startedAt > 75_000, 90_000, 'the start to be over a minute ago')
    await w.replica.restart()
    await w.waitFor(w.leads, 90_000, 'the companion to lead its machine again')
    await w.waitFor(() => listed(sid), 20_000, 'the session in the list after the restart')
    expect((await w.phone('GET', `/api/v1/sessions/${sid}`)).status).toBe(200)
    expect((await w.phone('POST', `/api/v1/sessions/${sid}/messages`, { messageId: 'qm-mobile-bed-5', text: 'snapshot-clean-turn:watered' })).status).toBe(202)
    fs.writeFileSync(end, '')
    await w.waitFor(() => w.stream(sid).includes('"result":"watered"'), 30_000, 'the answer to the message')
  }, 400_000)
})
