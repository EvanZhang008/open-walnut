/**
 * A press for work the companion starts on its own machine, cut by a restart of the companion while it was still in hand,
 * and sent again under the same id (core/leader/start-doors.ts, start-here.ts, offline-merge/ledger.ts). The phone is told
 * what became of it: the session the start made, or the start is made now, once. Never "a part of it may have been saved"
 * for good (409), which it was when the restart came in the seconds the companion waited for its machine.
 *
 * Real: two servers, their stores and journals, the process manager, the mock CLI's processes, and the restarts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-start-cut'))

import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { macAndCompanion, sleep, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

interface Press { words: string; op: string; taskId?: string }
const send = (p: Press) => {
  const message = `snapshot-clean-turn:${p.words}`, op = { 'x-walnut-op-id': p.op }
  return p.taskId
    ? w.phone('POST', `/api/v1/tasks/${p.taskId}/start`, { message }, op)
    : w.phone('POST', '/api/v1/sessions', { host: CLOUD_BOX_HOST_ALIAS, cwd: path.join(w.replica.box.projects, 'alpha'), project: 'Garden', message, sessionIdOptional: true }, op)
}

/** The press again under its id, until it is answered with a session: every answer on the way. */
async function again(p: Press): Promise<{ sid: string; statuses: number[] }> {
  const statuses: number[] = []
  const sid = await w.waitFor(async () => {
    const r = await send(p)
    statuses.push(r.status)
    if (r.status === 409) throw new Error(`409 ${JSON.stringify(r.body)}`)
    return r.status < 300 ? r.body.sessionId as string : undefined
  }, 60_000, `the press for ${p.words}`)
  return { sid, statuses }
}

describe('a press the companion\'s restart cut', () => {
  it('both are up, and the copies are whole', async () => { await w.ready() }, 400_000)

  it('while it waited for its machine: asked again under its id, each is its session, made once', async () => {
    await w.away()
    const bed = await w.task('Count bed four')
    // The companion is up and does not reach its own machine yet, as in the first seconds of every start of it.
    w.links.ownLate = true
    await w.replica.restart()
    const presses: Press[] = [{ words: 'bed-four', op: crypto.randomUUID(), taskId: bed }, { words: 'new-row', op: crypto.randomUUID() }]
    const cut = presses.map((p) => send(p).catch(() => null))
    await w.waitFor(() => w.owed(bed), 20_000, 'the start of the task to be in the book')
    await sleep(500)
    await w.replica.restartAtOnce()
    await Promise.all(cut)
    w.links.ownLate = false
    const answers = await Promise.all(presses.map(again))
    for (const [i, { sid, statuses }] of answers.entries()) {
      expect(statuses).not.toContain(409)
      await w.waitFor(() => w.ranWith(presses[i]!.words).length > 0, 30_000, `the turn of ${presses[i]!.words}`)
      expect(w.ranWith(presses[i]!.words)).toEqual([[sid, 1]])
      // Once more: the same answer.
      expect((await again(presses[i]!)).sid).toBe(sid)
    }
  }, 300_000)
})
