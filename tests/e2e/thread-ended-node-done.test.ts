/**
 * A card on a node whose own task is complete closes, on a real server (src/core/org/thread-ended.ts
 * node_done; 2026-12-02: five working cards, summaries five to eight days old, sat on four completed
 * nodes and the six-hourly sweep never looked at a working card).
 *
 *   Bakery task (complete) ─ "Proof the dough" (working, opened by the node)
 *                          ─ "Shape the loaves" (working, a question of his the node never answered)
 *   Oven task (still running) ─ "Preheat" (working, opened by the node)
 *
 *   1. three days after the node's task completed (the sweep's clock), the bare working card closes;
 *   2. the card with his open word stays, and so does the card of the node still running;
 *   3. just before the three days nothing closes.
 *
 * What's real: server, task store, threads store, the sweep. Mocked: constants, the daemon file reader.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-ended-node-done'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, completeTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { closeEndedThreads, ENDED_MS } from '../../src/core/org/thread-ended.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const DAY = 24 * 3600_000
let bakery = ''
let oven = ''

function working(id: string, node: string, over: Partial<OrgThread> = {}): OrgThread {
  const at = new Date(Date.now() - 8 * DAY).toISOString()
  return {
    id, title: `Card ${id}`, titled: true, state: 'working', messages: [],
    // Words that only tell how the work goes: nothing on it is his to read.
    opener: { text: 'Working on it.', at, from: 'node', by: `task:${node}`, req: 1, round: 'A', replies: [{ name: 'A1', text: 'Working on it.', at, filedAt: at, kind: 'update', told: true, acted: { at, how: 'told' }, from: 'opener' }] } as never,
    reply: 'Working on it.', replyAt: at, createdAt: at, updatedAt: at, by: `task:${node}`, ...over,
  } as OrgThread
}

const seed = (node: string, threads: OrgThread[]) =>
  writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))
const stateOf = async (node: string, id: string) => (await readThreads(node)).threads.find((t) => t.id === id)!

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await startServer({ port: 0, dev: true })
  bakery = (await addTask({ title: 'Bakery', project: 'Bakery' })).task.id
  oven = (await addTask({ title: 'Oven', project: 'Bakery' })).task.id
  await updateTaskRaw(oven, { phase: 'IN_PROGRESS' }, { source: 'test' })
  await completeTask(bakery)
  await seed(bakery, [
    working('th-dough01', bakery),
    working('th-crust01', bakery, { opener: { text: 'The crust recipe is ready.', at: new Date(Date.now() - 8 * DAY).toISOString(), from: 'node', by: `task:${bakery}` }, reply: 'The crust recipe is ready.' } as never),
    working('th-loaf01', bakery, { messages: [{ id: 'tm-loaf0101', at: new Date(Date.now() - 6 * DAY).toISOString(), text: 'how many loaves fit?', via: 'chat' }] as never }),
  ])
  await seed(oven, [working('th-heat01', oven)])
}, 40_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the sweep on a node whose own task is complete', () => {
  it('closes nothing before the three days are over', async () => {
    expect(await closeEndedThreads(Date.now() + ENDED_MS - 3600_000)).toBe(0)
    expect((await stateOf(bakery, 'th-dough01')).closed).toBeUndefined()
  })

  it('closes the bare working card, keeps the one with news he has not read, the one with his open word and the card of a running node', async () => {
    expect(await closeEndedThreads(Date.now() + ENDED_MS + 3600_000)).toBe(1)
    expect((await stateOf(bakery, 'th-dough01')).closed).toMatchObject({ how: 'dropped', by: 'agent' })
    expect((await stateOf(bakery, 'th-crust01')).closed).toBeUndefined()
    expect((await stateOf(bakery, 'th-loaf01')).closed).toBeUndefined()
    expect((await stateOf(oven, 'th-heat01')).closed).toBeUndefined()
  })
})
