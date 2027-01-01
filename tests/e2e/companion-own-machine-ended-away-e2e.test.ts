/**
 * A session that started on the companion's machine while the primary was away, ended its turn and left by itself: from
 * the moment the primary has it, it reads as a finished turn, never as one that stopped and that nothing will wake. The
 * host's own record says how the turn ended (core/offline-merge/adopted-state.ts, daemon-connection.ts applyHostRecord).
 *
 * Real: two servers, their stores and journals, the process manager, and the mock CLI's processes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-ended-away'))

import { getTask } from '../../src/core/task-manager.js'
import { macAndCompanion, sleep, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

const statusOf = async (id: string): Promise<any> => (await (await fetch(`http://127.0.0.1:${w.macPort}/api/v1/tasks/${id}`)).json()).task?.user_status

describe('sessions that ended on the companion\'s machine while the primary was away', () => {
  it('both are up, and the copies are whole', async () => { await w.ready() }, 400_000)

  it('read as finished turns as soon as the primary has them', async () => {
    await w.away()
    const rows: Array<{ id: string; sid: string }> = []
    for (const name of ['one', 'two', 'three', 'four']) {
      const id = await w.task(`Count row ${name}`)
      const sid = (await w.phone('POST', `/api/v1/tasks/${id}/start`, { message: `count row ${name}` })).body.sessionId as string
      rows.push({ id, sid })
      await w.waitFor(() => w.stream(sid).includes('"type":"result"'), 30_000, 'its answer')
    }
    // The processes are gone: their turn is over and nothing holds them.
    await sleep(3_000)
    w.macReturns()
    const shown = new Map<string, string[]>(rows.map((r) => [r.id, []]))
    const hadAt = new Map<string, number>(), doneAt = new Map<string, number>()
    await w.waitFor(async () => {
      for (const { id, sid } of rows) {
        const task = await getTask(id).catch(() => null)
        if (task?.session_id !== sid) continue
        if (!hadAt.has(id)) hadAt.set(id, Date.now())
        const status = await statusOf(id)
        shown.get(id)!.push(status?.kind)
        if (task.phase === 'NEED_ACTION' && status?.kind !== 'working' && !doneAt.has(id)) doneAt.set(id, Date.now())
      }
      return doneAt.size === rows.length
    }, 180_000, 'every one of them to read as a finished turn')
    for (const { id } of rows) {
      expect(shown.get(id)).not.toContain('stuck')
      expect(doneAt.get(id)! - hadAt.get(id)!).toBeLessThan(5_000)
    }
  }, 500_000)
})
