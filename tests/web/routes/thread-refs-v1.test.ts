/**
 * GET /api/v1/thread-refs: where several threads live, in one request (src/web/routes/thread-refs-v1.ts;
 * experiment threads_ref_cards), on a real Threads store (JSON files of made-up garden threads).
 * Found threads of two tasks, a merged one under the id it went into, an unknown id, a deleted task's,
 * `below` for the task above, bad requests, and a replica.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-refs'))

const probe = vi.hoisted(() => ({ follower: false, slow: false }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isFollower: () => probe.follower,
}))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listTasksByIds: async (ids: string[]) => ids.filter((id) => id !== 'task-gone').map((id) => ({ id })),
}))
vi.mock('../../../src/core/org/thread-popup.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  viewerIdsOf: async (owner: string) => (owner === 'task-child' ? ['task-lead'] : []),
}))

vi.mock('../../../src/core/org/thread-holder-find.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/org/thread-holder-find.js')>()
  return { ...real, findThreadHolders: (...a: Parameters<typeof real.findThreadHolders>) => (probe.slow ? new Promise<never>(() => {}) : real.findThreadHolders(...a)) }
})

const { emptyThreads, fileMessage } = await import('../../../src/core/org/threads-model.js')
const { threadsJsonFile } = await import('../../../src/core/org/threads-sync.js')
const { threadRefsV1Router, MAX_IDS } = await import('../../../src/web/routes/thread-refs-v1.js')
const { useThreadsDb } = await import('../../../src/core/org/threads-backend.js')
const { mergeThread } = await import('../../../src/core/org/threads-store.js')
// The route imports its readers on first use; loaded here so a busy test host does not spend the
// route's 3 s deadline on transforming them.
for (const load of [() => import('../../../src/core/org/thread-holder-find.js'), () => import('../../../src/core/task-manager.js'), () => import('../../../src/core/org/threads-store.js'), () => import('../../../src/core/org/thread-popup.js')]) await load()
const app = express().use('/api/v1', threadRefsV1Router)

const ids: Record<string, string> = {}

function seed(node: string, texts: string[]): string[] {
  let f = emptyThreads(node)
  texts.forEach((text, k) => { f = fileMessage(f, { text, images: [], via: 'follow-up', at: `2026-12-01T00:0${k}:00.000Z`, key: `k-${node}-${k}` } as never).file })
  const file = threadsJsonFile(node)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(f))
  return f.threads.map((t) => t.id)
}

beforeAll(async () => {
  const [bed, seeds] = seed('task-child', ['Which bed should tray 1 go to?', 'When do the seeds arrive?'])
  const [water] = seed('task-lead', ['How often do we water?'])
  const [old] = seed('task-gone', ['Is the frost cloth folded?'])
  Object.assign(ids, { bed, seeds, water, old })
  await useThreadsDb()
}, 60_000)

const get = (q: string) => request(app).get(`/api/v1/thread-refs?${q}`)

describe('several thread ids looked up at once', () => {
  it('answers each in the order asked, `below` only for the task above', async () => {
    const res = await get(`ids=${ids.bed},${ids.water},th-0000000bad00,${ids.old},${ids.bed}&viewer=task-lead`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.refs).toEqual([
      { id: ids.bed, task_id: 'task-child', thread_id: ids.bed, below: true },
      { id: ids.water, task_id: 'task-lead', thread_id: ids.water },
      { id: 'th-0000000bad00' },
      { id: ids.old, gone: true },
    ])
  })

  it('a merged thread answers the id it went into', async () => {
    await mergeThread('task-child', ids.seeds, ids.bed, 'human')
    const res = await get(`ids=${ids.seeds}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.refs).toEqual([{ id: ids.seeds, task_id: 'task-child', thread_id: ids.bed }])
  })

  it('refuses no ids, a bad one and too many, and a replica says to ask the primary', async () => {
    expect((await get('ids=')).status).toBe(400)
    expect((await get('ids=th-nope')).status).toBe(400)
    const many = Array.from({ length: MAX_IDS + 1 }, (_, i) => `th-${String(i).padStart(12, '0')}`)
    expect((await get(`ids=${many.join(',')}`)).status).toBe(400)
    probe.follower = true
    const res = await get(`ids=${ids.bed}`)
    probe.follower = false
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('primary_only')
  })

  it('a lookup past its deadline answers busy, never hangs', async () => {
    probe.slow = true
    const res = await get(`ids=${ids.bed}`)
    probe.slow = false
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('busy')
  })
})
