/**
 * Which cards a settled close quiets (owed-waits.ts quietSettledThreads): those that asked what it settled,
 * known by their place, by their own decision, or by the task's question they point at. Any other card of the
 * task goes on asking. A real thread store in a temp home. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-settled-threads-quiet'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { quietSettledThreads } from '../../../src/core/sessions/owed-waits.js'

const NODE = 'node-settled-quiet', TASK = 'task-fence'
const ASKED = 'ask-aaaaaaaa', OTHER = 'ask-bbbbbbbb'
const at = new Date(Date.now() - 3600_000).toISOString()
const card = (n: number, more: object) => ({
  id: `th-0000000e000${n}`, title: `Fence ${n}`, titled: true, createdAt: at, updatedAt: at, state: 'needs', tasks: [TASK], ask: 'Which wood for the posts?', needsAt: at,
  messages: [{ id: `tm-e0000${n}`, at, text: 'Look at the fence.', via: 'chat' }], ...more,
})

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  const file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, taskId: NODE, threads: [
    // Points at the task's question; its own decision has another id, or it has none.
    card(1, { askOwner: { task: TASK, decision: ASKED, at, by: 'human' }, askId: OTHER }),
    card(2, { askOwner: { task: TASK, decision: ASKED, at, by: 'human' } }),
    // Points at another question of the task, or at another task's.
    card(3, { askOwner: { task: TASK, decision: OTHER, at, by: 'human' } }),
    card(4, { askOwner: { task: 'task-shed', decision: ASKED, at, by: 'human' } }),
  ] }))
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const asking = async () => (await readThreads(NODE)).threads.filter((t) => t.state === 'needs').map((t) => t.title)

describe('the cards a settled close quiets', () => {
  it('a card that points at the settled question goes quiet; one that points at another goes on asking', async () => {
    expect(await quietSettledThreads(TASK, [{ id: ASKED }], 'human')).toBe(2)
    expect(await asking()).toEqual(['Fence 3', 'Fence 4'])
  })

  it('a card is found by the decision an item stands for, or by its place; a settle that names neither quiets none', async () => {
    expect(await quietSettledThreads(TASK, [{}], 'human')).toBe(0)
    expect(await quietSettledThreads(TASK, [{ asked: { id: ASKED } }], 'human')).toBe(2)
    expect(await quietSettledThreads(TASK, [{ threads: [`${NODE}/th-0000000e0003`] }], 'human')).toBe(1)
    expect(await asking()).toEqual(['Fence 4'])
  })
})
